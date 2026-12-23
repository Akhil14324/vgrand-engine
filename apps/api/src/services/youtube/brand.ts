/**
 * Brand analyzer: reads one channel's public profile and recent videos through
 * the Data API (about 3 units, cached for 6 hours) and turns them into a brand
 * report (see brand-logic.ts). Works for the user's own channels and for any
 * public channel, such as a competitor.
 */
import type { YoutubeBrandDto, YoutubeBrandQuery } from "@catgpt/types";
import { badRequest } from "../../lib/errors.js";
import { api, ytJson, YoutubeApiError, type ChannelWithAccount } from "./api.js";
import { getChannelForUser } from "./channels.js";
import { analyzeBrand } from "./brand-logic.js";
import { parseChannelRefs, TtlCache } from "./insights-logic.js";
import { actingChannel } from "./insights.js";

const cache = new TtlCache<YoutubeBrandDto>(6 * 3_600_000, 200);
const CHANNEL_PART = "snippet,statistics,brandingSettings,contentDetails";
const SAMPLE = 50;

export async function brandAnalysis(userId: string, q: YoutubeBrandQuery): Promise<YoutubeBrandDto> {
  const key = JSON.stringify([userId, q.ref?.trim().toLowerCase() ?? null, q.channelId ?? null]);
  const hit = cache.get(key);
  if (hit) return { ...hit, cached: true, unitsSpent: 0 };

  // Any connected channel's access can read public data.
  const c: ChannelWithAccount = await actingChannel(userId, q.channelId);
  let units = 0;

  let channelParams: Record<string, string>;
  if (q.channelId) {
    const own = await getChannelForUser(userId, q.channelId);
    channelParams = { id: own.ytChannelId };
  } else {
    const refs = parseChannelRefs(q.ref, 1);
    if (refs.ids[0]) channelParams = { id: refs.ids[0] };
    else if (refs.handles[0]) channelParams = { forHandle: `@${refs.handles[0]}` };
    else throw badRequest("Paste a channel link (youtube.com/@name or /channel/UC...), an @handle or a UC channel id.");
  }

  const ch = await ytJson<{ items?: any[] }>(c, { method: "channels.list", url: api("channels", { part: CHANNEL_PART, ...channelParams }) });
  units += 1;
  const channel = ch.items?.[0];
  if (!channel) throw badRequest("No public YouTube channel found for that link or handle.");

  const uploads: string | undefined = channel.contentDetails?.relatedPlaylists?.uploads;
  let videos: any[] = [];
  let note: string | null = null;
  if (uploads) {
    const list = await ytJson<{ items?: any[] }>(c, { method: "playlistItems.list", url: api("playlistItems", { part: "contentDetails", playlistId: uploads, maxResults: SAMPLE }) }).catch((err) => {
      if (err instanceof YoutubeApiError && !err.retryable) return { items: [] as any[] };
      throw err;
    });
    units += 1;
    const ids = (list.items ?? []).map((i) => i.contentDetails?.videoId).filter((v): v is string => typeof v === "string");
    if (ids.length) {
      const d = await ytJson<{ items?: any[] }>(c, { method: "videos.list", url: api("videos", { part: "snippet,statistics,contentDetails", id: ids.join(",") }) });
      units += 1;
      videos = d.items ?? [];
    }
  }
  if (!videos.length) note = "This channel has no public videos to analyze yet, so only the profile is scored.";
  else if (videos.length < 10) note = `Only ${videos.length} public videos so far, so the numbers are rough.`;

  const report: YoutubeBrandDto = { ...analyzeBrand({ channel, videos }), unitsSpent: units, cached: false, note };
  cache.set(key, report);
  return report;
}
