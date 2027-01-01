import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildPostingWeek, istDate, mondayOf, postingChecksDue, type PostingPostDto } from "@catgpt/types";

const db = vi.hoisted(() => ({
  postingTracker: { findMany: vi.fn(), update: vi.fn(), createMany: vi.fn() },
  socialAccount: { findMany: vi.fn() },
  socialPost: { findMany: vi.fn() },
  workspace: { findUnique: vi.fn() },
  youtubeChannel: { findUnique: vi.fn() },
  youtubeUpload: { findMany: vi.fn() },
}));
const sent = vi.hoisted(() => ({ nudge: vi.fn(), missed: vi.fn() }));

vi.mock("@catgpt/db", () => ({ prisma: db }));
vi.mock("./notifications/triggers.js", () => ({ notifyPostingNudge: sent.nudge, notifyPostingMissed: sent.missed }));
vi.mock("./shorts/jobs.js", () => ({ enqueueJob: vi.fn(), rearmJob: vi.fn(), registerJobHandler: vi.fn() }));
vi.mock("./social/accounts.js", () => ({ findUsableAccount: vi.fn() }));
vi.mock("./social/tokens.js", () => ({ ensureFreshToken: vi.fn(async () => ({ accessToken: "t" })) }));
const yt = vi.hoisted(() => ({ json: vi.fn() }));
vi.mock("./youtube/api.js", () => ({ ytJson: yt.json, api: (path: string) => path }));

const { sweepPostingTrackers } = await import("./posting-tracker.js");

const post = (at: string): PostingPostDto => ({ id: at, source: "instagram", at, caption: "", isVideo: false, thumbnailUrl: null, permalink: null });

describe("posting week", () => {
  it("counts days in India time", () => {
    // 20:00 UTC on the 14th is already the 15th in India.
    expect(istDate(new Date("2026-12-14T20:00:00Z"))).toBe("2026-12-15");
    expect(mondayOf("2026-12-20")).toBe("2026-12-14");
    expect(mondayOf("2026-12-14")).toBe("2026-12-14");
  });

  it("marks each day, including Sunday", () => {
    const days = buildPostingWeek({
      from: "2026-12-14",
      today: "2026-12-16",
      posts: [post("2026-12-14T06:00:00Z")],
      scheduled: ["2026-12-18"],
      complete: true,
    });
    expect(days.map((d) => d.state)).toEqual(["posted", "missed", "pending", "upcoming", "scheduled", "upcoming", "upcoming"]);
  });

  it("gives no verdict when Instagram could not be read", () => {
    const days = buildPostingWeek({ from: "2026-12-14", today: "2026-12-15", posts: [], scheduled: [], complete: false });
    expect(days.slice(0, 3).map((d) => d.state)).toEqual(["unknown", "unknown", "upcoming"]);
  });

  it("is due at the nudge hour and at 9 am next day, once each", () => {
    const t = { nudgeHour: 18, startedOn: "2026-12-14", lastNudgeOn: null, lastMissedOn: null };
    // 17:59 IST on the first day.
    expect(postingChecksDue(new Date("2026-12-14T12:29:00Z"), t)).toEqual({ nudge: null, missed: null });
    expect(postingChecksDue(new Date("2026-12-14T12:30:00Z"), t)).toEqual({ nudge: "2026-12-14", missed: null });
    // 09:00 IST the next morning.
    expect(postingChecksDue(new Date("2026-12-15T03:30:00Z"), t)).toEqual({ nudge: null, missed: "2026-12-14" });
    expect(postingChecksDue(new Date("2026-12-15T03:30:00Z"), { ...t, lastMissedOn: "2026-12-14" }).missed).toBeNull();
  });
});

describe("reminder sweep", () => {
  const tracker = {
    id: "trk",
    accountId: "acc",
    nudgeHour: 18,
    startedOn: "2026-12-14",
    lastNudgeOn: null,
    lastMissedOn: null,
    account: { id: "acc", userId: "owner", workspaceId: "ws", status: "active", externalAccountId: "ig1", handle: "vgrandinfra" },
  };
  const evening = new Date("2026-12-14T12:35:00Z");
  const media = (data: unknown[]) => new Response(JSON.stringify({ data }), { status: 200 });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    db.postingTracker.findMany.mockResolvedValue([tracker]);
    db.socialAccount.findMany.mockResolvedValue([]);
    db.socialPost.findMany.mockResolvedValue([]);
    db.workspace.findUnique.mockResolvedValue({ userId: "owner", members: [{ userId: "mate" }] });
  });

  it("nudges the owner and team when today has no post", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => media([])));
    await sweepPostingTrackers(evening);
    expect(sent.nudge.mock.calls.map((c) => c[0])).toEqual(["owner", "mate"]);
    expect(db.postingTracker.update).toHaveBeenCalledWith({ where: { id: "trk" }, data: { lastNudgeOn: "2026-12-14" } });
  });

  it("stays quiet when the post was made directly on Instagram", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => media([{ id: "m1", media_type: "VIDEO", timestamp: "2026-12-14T06:00:00+0000" }])));
    await sweepPostingTrackers(evening);
    expect(sent.nudge).not.toHaveBeenCalled();
  });

  it("switches reminders on for a newly connected account, counting from today", async () => {
    db.socialAccount.findMany.mockResolvedValue([{ id: "new" }]);
    db.postingTracker.findMany.mockResolvedValue([]);
    await sweepPostingTrackers(evening);
    expect(db.postingTracker.createMany).toHaveBeenCalledWith({ data: [{ accountId: "new", enabled: true, nudgeHour: 18, startedOn: "2026-12-14" }], skipDuplicates: true });
  });

  it("does not count a photo as the day's video", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => media([{ id: "p1", media_type: "IMAGE", timestamp: "2026-12-14T06:00:00+0000" }])));
    await sweepPostingTrackers(evening);
    expect(sent.nudge).toHaveBeenCalled();
  });

  const youtube = (privacyStatus: string) => {
    db.postingTracker.findMany.mockResolvedValue([
      { ...tracker, account: { ...tracker.account, id: `yt-${privacyStatus}`, platform: "youtube", status: "active", externalAccountId: "UC1", handle: "V Grand" } },
    ]);
    db.youtubeChannel.findUnique.mockResolvedValue({ id: "ch" });
    db.youtubeUpload.findMany.mockResolvedValue([]);
    const at = "2026-12-14T06:00:00Z";
    yt.json.mockImplementation(async (_c: unknown, call: { method: string }) =>
      call.method === "channels.list"
        ? { items: [{ contentDetails: { relatedPlaylists: { uploads: "UU1" } } }] }
        : call.method === "playlistItems.list"
          ? { items: [{ snippet: { publishedAt: at }, contentDetails: { videoId: "v1", videoPublishedAt: at } }] }
          : { items: [{ id: "v1", snippet: { publishedAt: at }, status: { privacyStatus } }] },
    );
  };

  it("stays quiet when YouTube has a public video today", async () => {
    youtube("public");
    await sweepPostingTrackers(evening);
    expect(sent.nudge).not.toHaveBeenCalled();
  });

  it("names YouTube when today's upload is still private", async () => {
    youtube("private");
    await sweepPostingTrackers(evening);
    expect(sent.nudge.mock.calls[0]?.[1]).toMatchObject({ platform: "YouTube" });
  });

  it("does not accuse anyone when Instagram cannot be read, and tries again later", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: "down" } }), { status: 500 })));
    await sweepPostingTrackers(evening);
    expect(sent.nudge).not.toHaveBeenCalled();
    expect(db.postingTracker.update).not.toHaveBeenCalled();
  });
});
