/**
 * Which CatGPT events become notifications, who receives them and what they
 * say. Modules call one of these; each reads the settled record itself, never
 * throws, and uses a dedupe key so repeated calls for one event notify once.
 */
import { prisma, Prisma } from "@catgpt/db";
import { timeLabel } from "@catgpt/types";
import { clip } from "./logic.js";
import { notify } from "./service.js";

/** Text replies quicker than this were almost certainly watched as they streamed. */
export const SLOW_TURN_MS = 30_000;

const safe =
  <A extends unknown[]>(name: string, fn: (...args: A) => Promise<unknown>) =>
  async (...args: A): Promise<void> => {
    try {
      await fn(...args);
    } catch (err) {
      console.error(`[notifications] trigger ${name} failed:`, err instanceof Error ? err.message : err);
    }
  };

const quote = (text: string, max = 80) => `“${clip(text, max)}”`;
const chatUrl = (conversationId: string | null) => (conversationId ? `/?chat=${conversationId}` : "/library");
const nameOf = (u: { name: string | null; email: string } | null) =>
  u ? u.name?.trim() || u.email.split("@")[0]! : "Someone";

/* ------------------------------ chat and images --------------------------- */

export const notifyGenerationSettled = safe("generation", async (generationId: string) => {
  const g = await prisma.generation.findUnique({
    where: { id: generationId },
    select: { id: true, userId: true, kind: true, status: true, prompt: true, conversationId: true, metadata: true, createdAt: true },
  });
  if (!g || (g.status !== "completed" && g.status !== "failed")) return;
  // A carousel's slides are reported once, through the turn that hosts them.
  if (await prisma.carouselSlide.findFirst({ where: { generationId }, select: { id: true } })) return;

  const meta = (g.metadata ?? {}) as Record<string, unknown>;
  if (meta.campaignCreative && g.conversationId) return notifyCreativeBatch(g.userId, g.conversationId);

  const base = { userId: g.userId, module: "studio", recordId: g.id, url: chatUrl(g.conversationId), dedupeKey: `generation:${g.id}:${g.status}` };
  const what = meta.carouselHost === true ? "carousel" : g.kind === "image" ? "image" : "reply";
  if (g.status === "failed") {
    return notify({
      ...base,
      category: what === "carousel" ? "carousel" : "failures",
      type: "generation.failed",
      title: `Your ${what} could not be completed`,
      body: `${quote(g.prompt)} failed. Open the chat to try again.`,
    });
  }
  if (what === "reply" && Date.now() - g.createdAt.getTime() < SLOW_TURN_MS) return;
  return notify({
    ...base,
    category: what === "carousel" ? "carousel" : "ai_results",
    type: "generation.completed",
    title: `Your ${what} is ready`,
    body: quote(g.prompt, 120),
  });
});

/** Campaign creatives are generated several at a time: one summary when the last one settles. */
async function notifyCreativeBatch(userId: string, conversationId: string) {
  const recent = await prisma.generation.findMany({
    where: { userId, conversationId, metadata: { path: ["campaignCreative", "index"], gte: 1 } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 40,
    select: { id: true, status: true, metadata: true, createdAt: true },
  });
  const creative = (m: Prisma.JsonValue) => (m as { campaignCreative: { index: number; total: number } }).campaignCreative;
  // Newest first: the batch ends at its first creative (index 1).
  const end = recent.findIndex((r) => creative(r.metadata).index === 1);
  const batch = end < 0 ? recent : recent.slice(0, end + 1);
  const newest = batch[0];
  if (!newest || batch.some((r) => r.status === "pending" || r.status === "processing")) return;
  // Creatives are created one after another: wait for the rest unless spawning clearly stopped short.
  if (batch.length < creative(newest.metadata).total && Date.now() - newest.createdAt.getTime() < 60_000) return;
  const ok = batch.filter((r) => r.status === "completed").length;
  const failed = batch.length - ok;
  if (!ok && !failed) return;
  await notify({
    userId,
    category: ok ? "ai_results" : "failures",
    type: ok ? "campaign.creatives_ready" : "campaign.creatives_failed",
    title: ok ? "Campaign creatives are ready" : "Campaign creatives failed",
    body: failed ? `${ok} of ${batch.length} images were created; ${failed} failed.` : `All ${ok} images were created.`,
    module: "campaigns",
    recordId: conversationId,
    url: chatUrl(conversationId),
    dedupeKey: `creatives:${newest.id}`,
  });
}

export const notifyCampaignPostFailed = safe("campaign-post", async (postId: string) => {
  const p = await prisma.campaignPost.findUnique({ where: { id: postId }, include: { plan: true } });
  if (!p || p.status !== "failed") return;
  await notify({
    userId: p.plan.userId,
    category: "failures",
    type: "campaign.post_failed",
    title: "A scheduled campaign draft failed",
    body: `${quote(p.prompt)} could not be drafted. ${clip(p.error ?? "", 160)}`,
    module: "calendar",
    recordId: p.id,
    url: "/calendar",
    dedupeKey: `campaign-post:${p.id}:failed`,
  });
});

/* -------------------------------- documents -------------------------------- */

export const notifyDocumentSettled = safe("document", async (documentId: string) => {
  const d = await prisma.document.findUnique({ where: { id: documentId } });
  if (!d || (d.status !== "ready" && d.status !== "failed")) return;
  if (d.status === "ready" && Date.now() - d.createdAt.getTime() < SLOW_TURN_MS) return;
  const url = d.conversationId
    ? chatUrl(d.conversationId)
    : d.workspaceId
      ? `/workspaces?ws=${d.workspaceId}`
      : d.brandId
        ? `/brand?brand=${d.brandId}`
        : "/";
  const ready = d.status === "ready";
  await notify({
    userId: d.userId,
    category: ready ? "processing" : "failures",
    type: ready ? "document.ready" : "document.failed",
    title: ready ? "Your document is ready" : "A document could not be processed",
    body: ready ? `${d.filename} can now be used in chat.` : `${d.filename}: ${clip(d.error ?? "processing failed", 200)}`,
    module: "documents",
    recordId: d.id,
    url,
    dedupeKey: `document:${d.id}:${d.status}`,
  });
});

/* ----------------------------- social accounts ----------------------------- */

const PLATFORM: Record<string, string> = { instagram: "Instagram", facebook: "Facebook", x: "X", youtube: "YouTube" };
const platformName = (p: string) => PLATFORM[p] ?? p;

export const notifySocialPostSettled = safe("social-post", async (postId: string) => {
  const p = await prisma.socialPost.findUnique({ where: { id: postId }, include: { account: true, generation: { select: { conversationId: true } } } });
  if (!p || (p.status !== "posted" && p.status !== "failed")) return;
  // "Post now" is watched on screen; only scheduled posts announce success.
  if (p.status === "posted" && !p.scheduledFor) return;
  const ok = p.status === "posted";
  const where = platformName(p.account.platform);
  await notify({
    userId: p.userId,
    category: ok ? "processing" : "failures",
    type: ok ? "social.posted" : "social.failed",
    title: ok ? `Your scheduled ${where} post is live` : `Your ${where} post failed`,
    body: ok ? `Published${p.account.handle ? ` to ${p.account.handle}` : ""}.` : clip(p.error ?? "The post could not be published.", 200),
    module: "social",
    recordId: p.id,
    url: p.generation?.conversationId ? chatUrl(p.generation.conversationId) : "/calendar",
    dedupeKey: `social-post:${p.id}:${p.status}:${p.attemptCount}`,
  });
});

/* ---------------------------- daily posting tracker ------------------------ */

type PostingEvent = { accountKey: string; handle: string; date: string };

const postingNotice = (kind: "nudge" | "missed") =>
  safe(`posting-${kind}`, async (userId: string, e: PostingEvent) => {
    const day = new Date(`${e.date}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "short", timeZone: "UTC" });
    await notify({
      userId,
      category: "followups",
      type: `posting.${kind}`,
      title: kind === "nudge" ? `Today's post isn't up yet: @${e.handle}` : `Post missed: @${e.handle}`,
      body: kind === "nudge" ? "Nothing has been posted on Instagram today. Post before the day ends." : `Nothing was posted on ${day}.`,
      module: "social",
      url: "/calendar",
      dedupeKey: `posting-${kind}:${e.accountKey}:${e.date}`,
    });
  });

export const notifyPostingNudge = postingNotice("nudge");
export const notifyPostingMissed = postingNotice("missed");

export const notifySocialReauth = safe("social-reauth", async (accountId: string) => {
  const a = await prisma.socialAccount.findUnique({ where: { id: accountId } });
  if (!a || a.status !== "reauth_required") return;
  const where = platformName(a.platform);
  await notify({
    userId: a.userId,
    category: "security",
    type: "social.reauth_required",
    title: `Reconnect your ${where} account`,
    body: `CatGPT lost access to ${a.handle ?? a.displayName ?? "the account"}. Publishing and automations are paused until you reconnect.`,
    module: "social",
    recordId: a.id,
    url: a.platform === "instagram" ? "/instagram" : "/calendar",
    // At most once a day per account while it stays broken.
    dedupeKey: `social-reauth:${a.id}:${new Date().toISOString().slice(0, 10)}`,
  });
});

export const notifySocialConnected = safe("social-connected", async (accountId: string) => {
  const a = await prisma.socialAccount.findUnique({ where: { id: accountId } });
  if (!a) return;
  const where = platformName(a.platform);
  await notify({
    userId: a.userId,
    category: "security",
    type: "social.connected",
    title: `${where} account connected`,
    body: `${a.handle ?? a.displayName ?? where} can now be used from your CatGPT account. If this was not you, disconnect it and change your password.`,
    module: "social",
    recordId: a.id,
    url: a.platform === "instagram" ? "/instagram" : "/calendar",
    dedupeKey: `social-connected:${a.id}`,
  });
});

export const notifyIgEventFailed = safe("ig-automation", async (eventId: string) => {
  const e = await prisma.igAutomationEvent.findUnique({ where: { id: eventId }, include: { account: true } });
  if (!e || e.status !== "failed") return;
  await notify({
    userId: e.account.userId,
    category: "failures",
    type: "automation.failed",
    title: "An Instagram automation reply failed",
    body: clip(e.error ?? "A comment or message could not be answered.", 200),
    module: "automations",
    recordId: e.id,
    url: "/automations",
    // One notice per account per day, however many events fail.
    dedupeKey: `ig-failed:${e.accountId}:${new Date().toISOString().slice(0, 10)}`,
  });
});

/* --------------------------- brand strategist ------------------------------ */

export const notifyGuavaDiagnosis = safe("guava", async (id: string) => {
  const d = await prisma.guavaDiagnosis.findUnique({ where: { id }, include: { brand: { select: { name: true } } } });
  if (!d || (d.status !== "completed" && d.status !== "failed")) return;
  const ok = d.status === "completed";
  await notify({
    userId: d.userId,
    category: ok ? "ai_results" : "failures",
    type: ok ? "guava.diagnosis_ready" : "guava.diagnosis_failed",
    title: ok ? "Brand diagnosis ready" : "Brand diagnosis failed",
    body: ok ? `The diagnosis for ${d.brand.name} is ready to read.` : `The diagnosis for ${d.brand.name} could not be finished.`,
    module: "guava",
    recordId: d.id,
    url: `/guava?brand=${d.brandId}`,
    dedupeKey: `guava:${d.id}:${d.status}`,
  });
});

export const notifyGuavaAudit = safe("guava-audit", async (id: string) => {
  const a = await prisma.guavaContentAudit.findUnique({ where: { id }, include: { brand: { select: { name: true } } } });
  if (!a || (a.status !== "completed" && a.status !== "failed")) return;
  const ok = a.status === "completed";
  await notify({
    userId: a.userId,
    category: ok ? "ai_results" : "failures",
    type: ok ? "guava.review_ready" : "guava.review_failed",
    title: ok ? "Instagram content review ready" : "Instagram content review failed",
    body: ok ? `The review for ${a.brand.name} is ready.` : clip(a.error ?? `The review for ${a.brand.name} could not be finished.`, 200),
    module: "guava",
    recordId: a.id,
    url: `/guava?brand=${a.brandId}`,
    dedupeKey: `guava-audit:${a.id}:${a.status}`,
  });
});

/* ------------------------------ video studio ------------------------------- */

export const notifyVideoRenderSettled = safe("video-render", async (projectId: string) => {
  const v = await prisma.videoProject.findUnique({ where: { id: projectId } });
  if (!v || (v.status !== "review" && v.status !== "failed")) return;
  const ok = v.status === "review";
  const label = quote(v.title || "Untitled video");
  await notify({
    userId: v.userId,
    category: "video",
    type: ok ? "video.ready" : "video.failed",
    title: ok ? "Your video is ready to review" : "Your video could not be rendered",
    body: ok ? `${label} has finished rendering.` : clip(v.errorMessage ?? `${label} failed.`, 200),
    module: "video",
    recordId: v.id,
    url: "/reels",
    // A later re-render of the same project is a new event.
    dedupeKey: `video:${v.id}:${v.status}:${v.updatedAt.getTime()}`,
  });
});

/* --------------------------------- reels ----------------------------------- */

export const notifyReelSettled = safe("reel", async (reelId: string) => {
  const r = await prisma.shortsReel.findUnique({ where: { id: reelId } });
  if (!r || (r.status !== "completed" && r.status !== "failed")) return;
  const ok = r.status === "completed";
  const label = quote(r.title || r.topic || "Untitled reel");
  await notify({
    userId: r.userId,
    category: "video",
    type: ok ? "reel.ready" : "reel.failed",
    title: ok ? "Your reel is ready" : "Your reel could not be rendered",
    body: ok ? `${label} has finished rendering.` : `${label} failed. Open it to try again.`,
    module: "reels",
    recordId: r.id,
    url: `/shorts/reels/${r.id}`,
    dedupeKey: `reel:${r.id}:${r.status}:${r.renderCount}`,
  });
});

export const notifyShortsChannelReauth = safe("youtube-reauth", async (channelId: string) => {
  const c = await prisma.shortsChannel.findUnique({ where: { id: channelId } });
  if (!c || c.ytStatus !== "reauth_required") return;
  await notify({
    userId: c.userId,
    category: "security",
    type: "youtube.reauth_required",
    title: "Reconnect a YouTube channel",
    body: `CatGPT lost access to ${c.displayName}. Uploads are paused until you reconnect it.`,
    module: "shorts",
    recordId: c.id,
    url: "/shorts",
    dedupeKey: `youtube-reauth:${c.id}:${new Date().toISOString().slice(0, 10)}`,
  });
});

/* ------------------------------ team and approvals ------------------------- */

/** Everyone in a workspace (owner + members). */
async function workspacePeople(workspaceId: string) {
  const ws = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { name: true, userId: true, members: { select: { userId: true } } },
  });
  return ws ? { name: ws.name, ownerId: ws.userId, userIds: [...new Set([ws.userId, ...ws.members.map((m) => m.userId)])] } : null;
}

const TEAM_QUIET_MS = 10 * 60_000;

export const notifyTeamMessage = safe("team-message", async (messageId: string) => {
  const m = await prisma.teamMessage.findUnique({ where: { id: messageId }, include: { author: { select: { name: true, email: true } } } });
  if (!m || !m.authorId) return;
  const ws = await workspacePeople(m.workspaceId);
  if (!ws) return;
  // A busy chat notifies each person at most once per quiet window.
  const bucket = Math.floor(m.createdAt.getTime() / TEAM_QUIET_MS);
  for (const userId of ws.userIds.filter((id) => id !== m.authorId)) {
    await notify({
      userId,
      category: "messages",
      type: "team.message",
      title: `New message in ${ws.name}`,
      body: `${nameOf(m.author)}: ${clip(m.body, 140)}`,
      module: "workspaces",
      recordId: m.workspaceId,
      url: `/workspaces?ws=${m.workspaceId}&tab=team`,
      dedupeKey: `team:${m.workspaceId}:${bucket}`,
    });
  }
});

export const notifyMemberAdded = safe("member-added", async (workspaceId: string, userId: string) => {
  const ws = await workspacePeople(workspaceId);
  if (!ws) return;
  await notify({
    userId,
    category: "security",
    type: "workspace.added",
    title: `You were added to ${ws.name}`,
    body: "You can now see its shared chats, files and team conversation.",
    module: "workspaces",
    recordId: workspaceId,
    url: `/workspaces?ws=${workspaceId}`,
    dedupeKey: `ws-added:${workspaceId}:${Math.floor(Date.now() / 3600_000)}`,
  });
});

export const notifyMemberJoined = safe("member-joined", async (workspaceId: string, joinerId: string) => {
  const [ws, joiner] = await Promise.all([
    workspacePeople(workspaceId),
    prisma.user.findUnique({ where: { id: joinerId }, select: { name: true, email: true } }),
  ]);
  if (!ws) return;
  await notify({
    userId: ws.ownerId,
    category: "security",
    type: "workspace.joined",
    title: `${nameOf(joiner)} joined ${ws.name}`,
    body: "They joined with your invite link.",
    module: "workspaces",
    recordId: workspaceId,
    url: `/workspaces?ws=${workspaceId}&tab=team`,
    dedupeKey: `ws-joined:${workspaceId}:${joinerId}`,
  });
});

export const notifyMemberRemoved = safe("member-removed", async (workspaceId: string, userId: string) => {
  const ws = await workspacePeople(workspaceId);
  if (!ws) return;
  await notify({
    userId,
    category: "security",
    type: "workspace.removed",
    title: `You were removed from ${ws.name}`,
    body: "You no longer have access to that workspace.",
    module: "workspaces",
    recordId: workspaceId,
    url: "/workspaces",
    dedupeKey: `ws-removed:${workspaceId}:${Math.floor(Date.now() / 3600_000)}`,
  });
});

export const notifyApprovalResponse = safe("approval", async (linkId: string) => {
  const l = await prisma.approvalLink.findUnique({ where: { id: linkId }, include: { generation: true } });
  if (!l || l.status === "pending") return;
  const approved = l.status === "approved";
  await notify({
    userId: l.generation.userId,
    category: "messages",
    type: approved ? "approval.approved" : "approval.changes_requested",
    title: approved ? "Your client approved the creative" : "Your client asked for changes",
    body: `${l.reviewerName?.trim() || "The reviewer"} on ${quote(l.generation.prompt)}${l.comment ? `: ${clip(l.comment, 200)}` : ""}`,
    module: "approvals",
    recordId: l.id,
    url: chatUrl(l.generation.conversationId),
    dedupeKey: `approval:${l.id}:${l.respondedAt?.getTime() ?? 0}`,
  });
});

/** Execution Center: submissions go to whoever can approve; decisions go back to whoever submitted. */
export const notifyDeliverable = safe(
  "deliverable",
  async (deliverableId: string, action: "submit" | "approve" | "request_changes" | "reject", actorId: string) => {
    const d = await prisma.deliverable.findUnique({
      where: { id: deliverableId },
      include: { strategy: { select: { userId: true, brand: { select: { userId: true, workspace: { select: { userId: true } } } } } } },
    });
    if (!d) return;
    const managers = [d.strategy.brand.userId, d.strategy.brand.workspace?.userId];
    const recipients = action === "submit" ? managers : [d.submittedById];
    const titles = {
      submit: "Work is waiting for your approval",
      approve: "Your work was approved",
      request_changes: "Changes were requested",
      reject: "Your work was rejected",
    } as const;
    const stamp = (action === "submit" ? d.submittedAt : d.decidedAt)?.getTime() ?? 0;
    for (const userId of new Set(recipients)) {
      if (!userId || userId === actorId) continue;
      await notify({
        userId,
        category: "messages",
        type: `deliverable.${action}`,
        title: titles[action],
        body: `${quote(d.title)}${action !== "submit" && d.decisionNote ? `: ${clip(d.decisionNote, 200)}` : ""}`,
        module: "execution",
        recordId: d.id,
        url: `/execution?brand=${d.brandId}`,
        dedupeKey: `deliverable:${d.id}:${action}:${stamp}`,
      });
    }
  },
);

/* -------------------------------- CRM leads ------------------------------- */

const leadWho = (l: { name: string | null; igUsername: string | null; phone: string | null }) =>
  l.name?.trim() || (l.igUsername ? `@${l.igUsername}` : l.phone ? `+${l.phone}` : "a lead");

/** A promised call is coming up: "heads_up" two hours before, "call_now" ten minutes before. */
export const notifyCallReminder = safe("crm-call", async (leadId: string, userId: string, stage: "heads_up" | "call_now", day: string, time: string) => {
  const lead = await prisma.crmLead.findUnique({ where: { id: leadId }, include: { brand: { select: { name: true } } } });
  if (!lead) return;
  const at = timeLabel(time);
  await notify({
    userId,
    category: "followups",
    type: stage === "call_now" ? "crm.call_now" : "crm.call_heads_up",
    title: stage === "call_now" ? `Call ${leadWho(lead)} now (${at})` : `Call ${leadWho(lead)} at ${at}`,
    body: `${lead.brand.name}${lead.phone ? ` · +${lead.phone}` : ""}. ${stage === "call_now" ? "The promised call time is almost here." : "A call is promised in about 2 hours."}`,
    module: "crm",
    recordId: lead.id,
    url: `/crm?brand=${lead.brandId}&lead=${lead.id}`,
    dedupeKey: `crm-call:${lead.id}:${day} ${time}:${stage}`,
  });
});

export const notifyNewLead = safe("crm-new-lead", async (userId: string, leadId: string) => {
  const lead = await prisma.crmLead.findUnique({ where: { id: leadId }, include: { brand: { select: { name: true } } } });
  if (!lead) return;
  await notify({
    userId,
    category: "followups",
    type: "crm.new_lead",
    title: `New lead: ${leadWho(lead)}`,
    body: `${lead.brand.name}. From ${lead.source === "instagram" ? "Instagram" : lead.source.replace("_", " ")}${lead.phone ? ` · +${lead.phone}` : ""}.`,
    module: "crm",
    recordId: lead.id,
    url: `/crm?brand=${lead.brandId}&lead=${lead.id}`,
    dedupeKey: `crm-new-lead:${lead.id}`,
  });
});

export const notifyLeadFollowUpDue = safe("lead-followup", async (leadId: string, userId: string, day: string) => {
  const dedupeKey = `crm-followup:${leadId}:${day}`;
  if (await prisma.notification.findFirst({ where: { userId, dedupeKey }, select: { id: true } })) return;
  const lead = await prisma.crmLead.findUnique({ where: { id: leadId }, include: { brand: { select: { name: true } } } });
  if (!lead) return;
  const who = lead.name?.trim() || (lead.igUsername ? `@${lead.igUsername}` : lead.phone ? `+${lead.phone}` : "a lead");
  await notify({
    userId,
    category: "followups",
    type: "crm.followup_due",
    title: `Follow up today: ${who}`,
    body: `${lead.brand.name}${lead.phone ? ` · +${lead.phone}` : ""}. The follow-up date for this lead is today.`,
    module: "crm",
    recordId: lead.id,
    url: `/crm?brand=${lead.brandId}&lead=${lead.id}`,
    dedupeKey,
  });
});
