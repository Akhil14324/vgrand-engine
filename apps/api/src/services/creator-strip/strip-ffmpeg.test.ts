import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCanvas } from "@napi-rs/canvas";
import { creatorStripSettingsSchema } from "@catgpt/types";
import { ffmpeg, probeOutput } from "../shorts/ffmpeg.js";
import { probeStripSource, renderPreview, renderStrip } from "./render.js";

/** Real ffmpeg + canvas runs of Creator Strip renders (no DB, no network). Skipped without ffmpeg. */
const haveTools = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;
/** Set STRIP_TEST_KEEP=/some/dir to keep the outputs for a visual check. */
const KEEP = process.env.STRIP_TEST_KEEP;

describe.skipIf(!haveTools)("creator strip render with real ffmpeg", () => {
  let dir = "";
  const logo = (() => {
    const c = createCanvas(400, 200);
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#D4A537";
    ctx.fillRect(0, 0, 400, 200);
    ctx.fillStyle = "#0B1F3A";
    ctx.font = "bold 90px sans-serif";
    ctx.fillText("EH", 110, 135);
    return c.toBuffer("image/png");
  })();
  const content = { headline: "Elite Homes · 3BHK flats in Ongole", subline: "Call 90000 00000 · RERA P000000000", tickerText: "Elite Homes ఒంగోలు · Gated community near Koppolu bypass · Site visits every day" };

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "strip-render-"));
    const gen = (args: string[]) => ffmpeg(["-y", "-loglevel", "error", ...args], { cwd: dir });
    await gen(["-f", "lavfi", "-i", "testsrc2=size=720x1280:rate=30:duration=6", "-f", "lavfi", "-i", "sine=frequency=330:duration=6", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", "reel.mp4"]);
    await gen(["-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=25:duration=4", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "land.mp4"]);
    await gen(["-f", "lavfi", "-i", "testsrc2=size=1080x1350:rate=1:duration=1", "-frames:v", "1", "post.jpg"]);
  }, 60_000);
  afterAll(async () => {
    if (KEEP) {
      await mkdir(KEEP, { recursive: true });
      for (const sub of ["reel", "land", "post"]) {
        for (const f of ["out.mp4", "out.jpg", "preview.jpg"]) await copyFile(path.join(dir, sub, f), path.join(KEEP, `${sub}-${f}`)).catch(() => {});
      }
    }
    await rm(dir, { recursive: true, force: true });
  });

  it("probes video and image uploads", async () => {
    expect(await probeStripSource(path.join(dir, "reel.mp4"))).toMatchObject({ kind: "video", width: 720, height: 1280, hasAudio: true });
    expect(await probeStripSource(path.join(dir, "post.jpg"))).toMatchObject({ kind: "image", width: 1080, height: 1350 });
  });

  it("renders a 9:16 reel with bar, ticker, timed badge and both cards", async () => {
    const work = path.join(dir, "reel");
    await mkdir(work);
    const source = path.join(dir, "reel.mp4");
    const settings = creatorStripSettingsSchema.parse({
      layers: [
        { template: "bar_top" },
        { template: "ticker_bottom" },
        { template: "corner_badge", corner: "top-right", timing: { mode: "range", from: 1, to: 4 } },
        { template: "intro_card", timing: { seconds: 2 } },
        { template: "end_card", timing: { seconds: 2 } },
      ],
      content,
    });
    const probe = await probeStripSource(source);
    const progress: number[] = [];
    const out = await renderStrip({ dir: work, source, probe, settings, logo }, (f) => progress.push(f));
    const p = await probeOutput(out.file);
    expect(p.width).toBe(720);
    expect(p.height).toBe(1280);
    expect(p.durationSec).toBeGreaterThan(9.7);
    expect(p.durationSec).toBeLessThan(10.4);
    expect(p.audioCodec).toBe("aac");
    expect(progress.length).toBeGreaterThan(1);
    await renderPreview({ dir: work, source, probe, settings, logo });
  }, 120_000);

  it("renders a 16:9 video without audio, side strip for the last seconds and a frame", async () => {
    const work = path.join(dir, "land");
    await mkdir(work);
    const source = path.join(dir, "land.mp4");
    const settings = creatorStripSettingsSchema.parse({
      layers: [{ template: "side_left", timing: { mode: "end", seconds: 2 } }, { template: "frame" }],
      content: { ...content, showLogo: false },
    });
    const probe = await probeStripSource(source);
    const out = await renderStrip({ dir: work, source, probe, settings, logo });
    const p = await probeOutput(out.file);
    expect(p.width).toBe(1280);
    expect(p.audioCodec).toBeNull();
    expect(p.durationSec).toBeCloseTo(4, 0);
    await renderPreview({ dir: work, source, probe, settings, logo });
  }, 120_000);

  it("renders an image post with a bottom bar and a still ticker", async () => {
    const work = path.join(dir, "post");
    await mkdir(work);
    const source = path.join(dir, "post.jpg");
    const settings = creatorStripSettingsSchema.parse({ layers: [{ template: "bar_bottom" }, { template: "ticker_top" }], content });
    const probe = await probeStripSource(source);
    const out = await renderStrip({ dir: work, source, probe, settings, logo });
    expect(out.file.endsWith(".jpg")).toBe(true);
    expect((await probeStripSource(out.file)).kind).toBe("image");
    await renderPreview({ dir: work, source, probe, settings, logo });
  }, 60_000);
});
