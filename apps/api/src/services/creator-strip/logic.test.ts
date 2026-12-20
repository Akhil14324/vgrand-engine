import { describe, expect, it } from "vitest";
import { creatorStripSettingsSchema, stripGeometry, stripOutputSize, stripSettingsProblems, stripWindow } from "@catgpt/types";
import { buildImageArgs, buildVideoArgs, parseProgressSeconds, parseStripProbe, planDuration } from "./logic.js";

const timing = (t: Partial<{ mode: "whole" | "start" | "end" | "range"; seconds: number; from: number; to: number }> = {}) => ({ mode: "whole" as const, seconds: 5, from: 0, to: 5, ...t });

describe("stripWindow", () => {
  it("covers whole, start, end and range", () => {
    expect(stripWindow(timing(), 20)).toEqual({ from: 0, to: 20 });
    expect(stripWindow(timing({ mode: "start", seconds: 4 }), 20)).toEqual({ from: 0, to: 4 });
    expect(stripWindow(timing({ mode: "end", seconds: 4 }), 20)).toEqual({ from: 16, to: 20 });
    expect(stripWindow(timing({ mode: "range", from: 3, to: 8 }), 20)).toEqual({ from: 3, to: 8 });
  });
  it("clips to the video and drops windows outside it", () => {
    expect(stripWindow(timing({ mode: "start", seconds: 30 }), 10)).toEqual({ from: 0, to: 10 });
    expect(stripWindow(timing({ mode: "range", from: 12, to: 15 }), 10)).toBeNull();
  });
});

describe("geometry", () => {
  it("keeps strips clear of Instagram's UI on 9:16 only", () => {
    const safe = stripGeometry("bar_bottom", 1080, 1920, { instagramSafe: true });
    const edge = stripGeometry("bar_bottom", 1080, 1920, { instagramSafe: false });
    expect(edge.y + edge.h).toBe(1920);
    expect(safe.y + safe.h).toBeLessThan(1920 - 300);
    const land = stripGeometry("bar_bottom", 1920, 1080, { instagramSafe: true });
    expect(land.y + land.h).toBe(1080);
  });
  it("puts the badge in the chosen corner and sides on the edges", () => {
    const tl = stripGeometry("corner_badge", 1080, 1080, { corner: "top-left" });
    const br = stripGeometry("corner_badge", 1080, 1080, { corner: "bottom-right" });
    expect(tl.x).toBeLessThan(100);
    expect(br.x + br.w).toBeGreaterThan(1000);
    expect(stripGeometry("side_right", 1080, 1920).x + stripGeometry("side_right", 1080, 1920).w).toBe(1080);
  });
  it("caps output at 1080x1920 with even sizes", () => {
    expect(stripOutputSize(2160, 3840)).toEqual({ w: 1080, h: 1920 });
    expect(stripOutputSize(1920, 1080)).toEqual({ w: 1920, h: 1080 });
    const odd = stripOutputSize(721, 1281);
    expect(odd.w % 2).toBe(0);
    expect(odd.h % 2).toBe(0);
  });
});

describe("settings problems", () => {
  const s = (layers: unknown[], content: Record<string, unknown> = { headline: "Elite Homes" }) => creatorStripSettingsSchema.parse({ layers, content });
  it("rejects cards on images and empty strips", () => {
    expect(stripSettingsProblems(s([{ template: "end_card" }]), { kind: "image", durationSec: null })).toContain("End card works on videos only");
    expect(stripSettingsProblems(s([{ template: "bar_bottom" }], {}), { kind: "video", durationSec: 10 })[0]).toMatch(/headline/);
  });
  it("rejects backwards ranges and duplicates", () => {
    const p = stripSettingsProblems(s([{ template: "bar_top", timing: { mode: "range", from: 5, to: 2 } }, { template: "bar_top" }]), { kind: "video", durationSec: 10 });
    expect(p.join(" ")).toMatch(/end time/);
    expect(p.join(" ")).toMatch(/twice/);
  });
  it("accepts a normal set", () => {
    expect(stripSettingsProblems(s([{ template: "bar_bottom" }, { template: "end_card", timing: { seconds: 3 } }]), { kind: "video", durationSec: 30 })).toEqual([]);
  });
});

describe("parseStripProbe", () => {
  it("swaps width/height for rotated phone videos", () => {
    const p = parseStripProbe({
      streams: [{ codec_type: "video", codec_name: "h264", width: 1920, height: 1080, side_data_list: [{ rotation: -90 }] }, { codec_type: "audio" }],
      format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2", duration: "12.5" },
    });
    expect(p).toEqual({ kind: "video", width: 1080, height: 1920, durationSec: 12.5, hasAudio: true });
  });
  it("detects images", () => {
    expect(parseStripProbe({ streams: [{ codec_type: "video", codec_name: "mjpeg", width: 1080, height: 1350 }], format: { format_name: "image2" } }).kind).toBe("image");
  });
  it("explains unreadable files", () => {
    expect(() => parseStripProbe({ streams: [{ codec_type: "audio" }] })).toThrow(/no picture/);
  });
});

describe("ffmpeg args", () => {
  const base = { source: "in.mp4", out: "out.mp4", size: { w: 1080, h: 1920 }, durationSec: 20, hasAudio: true };
  it("adds timed fades only where a strip starts or stops mid-video", () => {
    const args = buildVideoArgs({ ...base, parts: [{ file: "a.png", x: 0, y: 100, timing: timing() }, { file: "b.png", x: 0, y: 0, timing: timing({ mode: "end", seconds: 5 }) }] });
    const fc = args[args.indexOf("-filter_complex") + 1]!;
    expect(fc).toContain("[1:v]format=rgba[p0]");
    expect(fc).toContain("fade=t=in:st=15");
    expect(fc).toContain("enable='between(t,15,20)'");
    expect(fc).not.toMatch(/\[m0\]\[p0\]overlay=x=0:y=100:enable/);
  });
  it("scrolls the ticker and concatenates cards with silent audio", () => {
    const args = buildVideoArgs({
      ...base,
      parts: [{ file: "t.png", x: 0, y: 1500, timing: timing(), ticker: { speedPx: 200, unitPx: 900 } }],
      intro: { file: "i.png", seconds: 2 },
      end: { file: "e.png", seconds: 3 },
    });
    const fc = args[args.indexOf("-filter_complex") + 1]!;
    expect(fc).toContain("x='-mod((t-0)*200,900)'");
    expect(fc).toContain("concat=n=3:v=1:a=1[vout][aout]");
    expect(args.filter((a) => a === "anullsrc=r=48000:cl=stereo")).toHaveLength(2);
    expect(args[args.indexOf("-t", args.indexOf("-filter_complex")) + 1]).toBe("25");
    expect(planDuration({ durationSec: 20, intro: { file: "", seconds: 2 }, end: { file: "", seconds: 3 } })).toBe(25);
  });
  it("drops audio cleanly when the source has none", () => {
    const args = buildVideoArgs({ ...base, hasAudio: false, parts: [], end: { file: "e.png", seconds: 3 } });
    expect(args).toContain("-an");
    expect(args[args.indexOf("-filter_complex") + 1]).toContain("concat=n=2:v=1:a=0[vout]");
  });
  it("builds a single-frame image render", () => {
    const args = buildImageArgs({ source: "in.jpg", out: "out.jpg", size: { w: 1080, h: 1350 }, parts: [{ file: "a.png", x: 0, y: 1200 }] });
    expect(args).toContain("-frames:v");
    expect(args[args.indexOf("-filter_complex") + 1]).toContain("[m0][1:v]overlay=x=0:y=1200[m1]");
  });
  it("reads progress", () => {
    expect(parseProgressSeconds("frame=10\nout_time_us=2500000\nprogress=continue\n")).toBe(2.5);
    expect(parseProgressSeconds("frame=1")).toBeNull();
  });
});
