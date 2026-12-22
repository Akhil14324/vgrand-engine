/**
 * Agent Team -> YouTube. SocialSync hands finished reels (Motion AI, rendered
 * by Reel Studio) here. Each becomes a YouTube upload of origin "agent":
 *  - scheduled directly only when the channel owner turned Auto Publish ON,
 *    approval OFF and automation is not paused (explicit authorization);
 *  - otherwise "awaiting_approval" in the YouTube dashboard and calendar.
 * Copy comes from Quill's post (no extra model call); posting limits,
 * duplicate checks and slots are the same rules a person gets.
 */
import { prisma } from "@catgpt/db";
import { metaFromCopy, type YoutubeSchedule } from "@catgpt/types";
import { HttpError } from "../../lib/errors.js";
import { createUpload } from "./uploads.js";

type Rec = Record<string, any>;

/** `yt:<channelId>:<slotISO>`: a campaign the YouTube autopilot started for one channel and slot. */
export function parseAutopilotKey(key: string | null | undefined): { channelId: string; slot: Date } | null {
  const m = /^yt:([0-9a-f-]{36}):(.+)$/.exec(key ?? "");
  if (!m) return null;
  const slot = new Date(m[2]!);
  return Number.isNaN(slot.getTime()) ? null : { channelId: m[1]!, slot };
}

export interface AgentReelInput {
  userId: string;
  brandId: string;
  campaignId: string | null;
  taskId: string;
  posts: Rec[];
  reels: { postIndex: number; id: string }[];
  slots: Rec[];
}

export async function youtubeFromAgentReels(input: AgentReelInput): Promise<{ created: Rec[]; skipped: Rec[]; handledPostIndexes: number[] }> {
  const created: Rec[] = [];
  const skipped: Rec[] = [];
  const handled: number[] = [];
  if (!input.reels.length) return { created, skipped, handledPostIndexes: handled };
  const campaign = input.campaignId ? await prisma.agentCampaign.findUnique({ where: { id: input.campaignId }, select: { requestKey: true } }) : null;
  const auto = parseAutopilotKey(campaign?.requestKey);
  const channels = await prisma.youtubeChannel.findMany({
    where: { brandId: input.brandId, status: "connected", ...(auto ? { id: auto.channelId } : {}) },
    orderBy: { createdAt: "asc" },
  });
  if (!channels.length) return { created, skipped, handledPostIndexes: handled };

  for (const reel of input.reels) {
    const post = input.posts.find((p) => Number(p.index) === reel.postIndex) ?? {};
    const target = String(post.channel ?? "").toLowerCase();
    // Reels meant for another platform stay with Reel Studio unless this campaign was started for YouTube.
    if (!auto && target && target !== "youtube") continue;
    const channel = channels[0]!;
    handled.push(reel.postIndex);
    const copy = metaFromCopy(post);
    const authorized = channel.autoPublish && !channel.requireApproval && !channel.paused;
    const slotDate = auto?.slot ?? (() => {
      const s = input.slots.find((x) => Number(x.index) === reel.postIndex);
      const d = s?.date ? new Date(String(s.date)) : null;
      return d && !Number.isNaN(d.getTime()) ? d : null;
    })();
    const schedules: YoutubeSchedule[] = [];
    if (slotDate && slotDate.getTime() > Date.now() + 20 * 60_000) schedules.push({ mode: "manual", publishAt: slotDate.toISOString(), timezone: channel.timezone });
    schedules.push({ mode: "smart", timezone: channel.timezone }, { mode: "draft" });
    let lastError = "";
    for (const schedule of schedules) {
      try {
        const u = await createUpload(
          input.userId,
          {
            channelId: channel.id,
            source: { type: "reel", reelId: reel.id },
            meta: {
              kind: "short",
              title: copy.title,
              description: copy.description,
              tags: copy.tags,
              categoryId: channel.defaultCategoryId,
              privacy: channel.defaultPrivacy as "public" | "unlisted" | "private",
              playlistIds: channel.defaultPlaylistId ? [channel.defaultPlaylistId] : [],
              madeForKids: channel.madeForKids,
              containsSyntheticMedia: channel.aiDisclosure,
              paidPromotion: false,
              notifySubscribers: true,
              defaultLanguage: channel.languages[0] ?? null,
            },
            schedule,
          },
          { origin: "agent", agentCampaignId: input.campaignId, agentTaskId: input.taskId, forceApproval: !authorized },
        );
        created.push({ postIndex: reel.postIndex, uploadId: u.id, channel: channel.title, status: u.status, publishAt: u.publishAt, title: u.title });
        lastError = "";
        break;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        // Only a slot problem is worth trying the next schedule for.
        if (!(err instanceof HttpError && ["SLOT_CONFLICT", "NO_SLOT"].includes(err.code ?? ""))) break;
      }
    }
    if (lastError) skipped.push({ index: reel.postIndex, reason: `YouTube: ${lastError}` });
  }
  return { created, skipped, handledPostIndexes: handled };
}
