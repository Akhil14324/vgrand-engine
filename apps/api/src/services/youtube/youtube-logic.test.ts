import { describe, expect, it } from "vitest";
import {
  buildInsertBody,
  canTransitionUpload,
  checkYoutubeMeta,
  cleanTags,
  createYoutubeUploadSchema,
  hourPerformance,
  localParts,
  metaFromCopy,
  nextFreeSlot,
  nextPacificMidnight,
  pacificDayKey,
  slotProblem,
  suggestSlots,
  tagsLength,
  weekdayWeights,
  zonedTimeToUtc,
  type YoutubeMeta,
} from "@catgpt/types";
import { parseAutopilotKey } from "./agent-bridge.js";

const meta = (over: Partial<YoutubeMeta> = {}): YoutubeMeta => ({
  kind: "short",
  title: "Three things to check before buying a flat",
  description: "Quick tips.",
  tags: ["real estate"],
  categoryId: "22",
  privacy: "public",
  playlistIds: [],
  madeForKids: false,
  containsSyntheticMedia: true,
  paidPromotion: false,
  notifySubscribers: true,
  defaultLanguage: null,
  ...over,
});
const limits = { tz: "Asia/Kolkata", maxPerDay: 1, maxPerWeek: 3, minGapMinutes: 240 };

describe("time zones", () => {
  it("converts wall-clock times to UTC and back", () => {
    const at = zonedTimeToUtc("2026-12-20", "18:00", "Asia/Kolkata");
    expect(at.toISOString()).toBe("2026-12-20T12:30:00.000Z");
    const p = localParts(at, "Asia/Kolkata");
    expect([p.ymd, p.hour, p.minute]).toEqual(["2026-12-20", 18, 0]);
  });

  it("handles daylight saving time", () => {
    expect(zonedTimeToUtc("2026-07-01", "09:00", "America/New_York").toISOString()).toBe("2026-07-01T13:00:00.000Z");
    expect(zonedTimeToUtc("2026-12-01", "09:00", "America/New_York").toISOString()).toBe("2026-12-01T14:00:00.000Z");
  });

  it("YouTube quota days roll over at midnight Pacific", () => {
    const now = new Date("2026-12-15T07:59:00Z"); // 23:59 PST on the 14th
    expect(pacificDayKey(now)).toBe("2026-12-14");
    expect(nextPacificMidnight(now).toISOString()).toBe("2026-12-15T08:00:00.000Z");
  });
});

describe("slotProblem (posting limits, overlaps, duplicates)", () => {
  const now = new Date("2026-12-15T06:00:00Z");
  it("requires 15 minutes lead time unless publishing immediately", () => {
    expect(slotProblem(new Date(now.getTime() + 5 * 60_000), limits, [], now)).toMatch(/15 minutes/);
    expect(slotProblem(now, limits, [], now, true)).toBeNull();
  });
  it("rejects slots too close to another video", () => {
    const taken = [new Date("2026-12-16T12:30:00Z")];
    expect(slotProblem(new Date("2026-12-16T14:00:00Z"), { ...limits, maxPerDay: 5 }, taken, now)).toMatch(/Too close/);
  });
  it("enforces the daily and weekly limits in the channel's zone", () => {
    const taken = [new Date("2026-12-16T03:00:00Z")]; // 08:30 IST on the 16th
    expect(slotProblem(new Date("2026-12-16T13:00:00Z"), limits, taken, now)).toMatch(/limit 1 per day/);
    const week = [new Date("2026-12-14T12:30:00Z"), new Date("2026-12-15T12:30:00Z"), new Date("2026-12-16T12:30:00Z")];
    expect(slotProblem(new Date("2026-12-18T12:30:00Z"), limits, week, now)).toMatch(/per week/);
  });
  it("rejects more than 12 months ahead", () => {
    expect(slotProblem(new Date("2028-01-01T00:00:00Z"), limits, [], now)).toMatch(/12 months/);
  });
});

describe("smart scheduling uses measured data only", () => {
  const now = new Date("2026-12-15T06:00:00Z"); // Tuesday
  const base = { ...limits, now, preferredDays: [1, 2, 3, 4, 5], preferredTimes: ["18:00"], taken: [] as Date[] };

  it("says what is missing instead of guessing", () => {
    const r = suggestSlots({ ...base, weekdayViews: null, hours: null });
    expect(r.items.length).toBeGreaterThan(0);
    expect(r.items.every((i) => i.basis.join() === "preference")).toBe(true);
    expect(r.note).toMatch(/28\+ days/);
    expect(r.note).toMatch(/Fewer than 5/);
  });

  it("ranks weekdays by YouTube Analytics when available", () => {
    const weekday = [0, 0.2, 0.2, 0.2, 1, 0.2, 0]; // Thursday best
    const r = suggestSlots({ ...base, weekdayViews: weekday, hours: null });
    expect(localParts(r.items[0]!.at, "Asia/Kolkata").weekday).toBe(4);
    expect(r.items[0]!.basis).toContain("analytics");
  });

  it("never offers a slot that breaks the limits", () => {
    const taken = [zonedTimeToUtc("2026-12-15", "18:00", "Asia/Kolkata")];
    const r = suggestSlots({ ...base, taken, weekdayViews: null, hours: null, count: 50 });
    expect(r.items.some((i) => localParts(i.at, "Asia/Kolkata").ymd === "2026-12-15")).toBe(false);
    expect(nextFreeSlot({ ...base, taken })?.toISOString()).toBe(zonedTimeToUtc("2026-12-16", "18:00", "Asia/Kolkata").toISOString());
  });

  it("needs 28 days for weekday weights and 5 videos for hour performance", () => {
    expect(weekdayWeights(Array.from({ length: 27 }, (_, i) => ({ day: `2026-11-${String(i + 1).padStart(2, "0")}`, views: 10 })))).toBeNull();
    const rows = Array.from({ length: 28 }, (_, i) => ({ day: new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10), views: i % 7 === 0 ? 100 : 10 }));
    expect(weekdayWeights(rows)?.filter((w) => w === 1)).toHaveLength(1);
    expect(hourPerformance([{ publishedAt: now, views: 5 }], "UTC")).toBeNull();
  });
});

describe("metadata checks and the videos.insert body", () => {
  it("rejects landscape or long Shorts and forbidden characters", () => {
    expect(checkYoutubeMeta(meta(), { durationSec: 240, width: 1080, height: 1920 }).errors.join()).toMatch(/at most 3 minutes/);
    expect(checkYoutubeMeta(meta(), { durationSec: 30, width: 1920, height: 1080 }).errors.join()).toMatch(/vertical or square/);
    expect(checkYoutubeMeta(meta({ title: "a <b>" }), { durationSec: 30, width: 1080, height: 1920 }).errors.join()).toMatch(/"<" or ">"/);
    expect(checkYoutubeMeta(meta({ kind: "video" }), { durationSec: 240, width: 1920, height: 1080 }).errors).toEqual([]);
  });

  it("keeps tags within YouTube's 500 characters", () => {
    const tags = cleanTags(Array.from({ length: 80 }, (_, i) => `#tag number ${i}`));
    expect(tagsLength(tags)).toBeLessThanOrEqual(500);
    expect(tags[0]).toBe("tag number 0");
  });

  it("uses native scheduling (private + publishAt) only for public videos far enough ahead", () => {
    const now = new Date("2026-12-15T06:00:00Z");
    const later = new Date("2026-12-16T12:30:00Z");
    const b = buildInsertBody(meta(), later, now);
    expect(b.status).toMatchObject({ privacyStatus: "private", publishAt: later.toISOString(), selfDeclaredMadeForKids: false, containsSyntheticMedia: true });
    expect(buildInsertBody(meta(), new Date(now.getTime() + 5 * 60_000), now).status.privacyStatus).toBe("public");
    expect(buildInsertBody(meta({ privacy: "unlisted" }), later, now).status).not.toHaveProperty("publishAt");
    expect(b.snippet.description).toMatch(/#Shorts$/);
    expect(b.paidProductPlacementDetails.hasPaidProductPlacement).toBe(false);
  });

  it("requires the audience (made for kids) answer and the AI disclosure flag", () => {
    const body = { channelId: "6f2c1a3e-1111-4222-8333-944444444444", source: { type: "reel", reelId: "6f2c1a3e-1111-4222-8333-944444444445" }, schedule: { mode: "now" } };
    const { madeForKids: _a, ...noKids } = meta();
    expect(createYoutubeUploadSchema.safeParse({ ...body, meta: noKids }).success).toBe(false);
    expect(createYoutubeUploadSchema.safeParse({ ...body, meta: meta() }).success).toBe(true);
  });
});

describe("status machine and agent helpers", () => {
  it("never moves a published or cancelled item back into the queue", () => {
    expect(canTransitionUpload("published", "scheduled")).toBe(false);
    expect(canTransitionUpload("cancelled", "scheduled")).toBe(false);
    expect(canTransitionUpload("cancelled", "draft")).toBe(true);
    expect(canTransitionUpload("awaiting_approval", "scheduled")).toBe(true);
  });

  it("builds title/description/tags from agent copy without a model call", () => {
    const m = metaFromCopy({ caption: "Your dream 3BHK is ready. Visit this weekend! #realestate", hashtags: ["realestate", "#hyderabad"] });
    expect(m.title).toBe("Your dream 3BHK is ready.");
    expect(m.tags).toEqual(["realestate", "hyderabad"]);
    expect(m.description).toContain("Visit this weekend");
  });

  it("recognises campaigns started by the YouTube autopilot", () => {
    const k = parseAutopilotKey("yt:6f2c1a3e-1111-4222-8333-944444444444:2026-12-16T12:30:00.000Z");
    expect(k?.channelId).toBe("6f2c1a3e-1111-4222-8333-944444444444");
    expect(k?.slot.toISOString()).toBe("2026-12-16T12:30:00.000Z");
    expect(parseAutopilotKey("plan:abc")).toBeNull();
  });
});
