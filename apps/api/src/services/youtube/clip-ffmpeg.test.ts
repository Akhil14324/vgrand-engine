/** Real ffmpeg renders of each layout, including a browser-style WebM reaction and a silent clip. Skipped without ffmpeg. */
import { execFile, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildClipArgs, parseClipProbe, type ClipPlan } from "./clip-logic.js";
import { drawOverlay } from "./clips.js";

const run = promisify(execFile);
const haveTools = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;
let dir = "";
const file = (name: string) => path.join(dir, name);
const ffmpeg = (args: string[]) => run("ffmpeg", ["-y", "-loglevel", "error", ...args]);
const probe = async (f: string) => {
  const { stdout } = await run("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", f]);
  const json = JSON.parse(stdout) as { streams: { codec_type: string; width?: number; height?: number }[] };
  return { ...parseClipProbe(json), video: json.streams.find((s) => s.codec_type === "video")! };
};
/** The colour of one pixel of the output at 1 s. */
async function pixel(f: string, x: number, y: number): Promise<[number, number, number]> {
  await ffmpeg(["-ss", "1", "-i", f, "-frames:v", "1", "-vf", `crop=2:2:${x}:${y}`, "-f", "rawvideo", "-pix_fmt", "rgb24", file("px.raw")]);
  const b = await readFile(file("px.raw"));
  return [b[0]!, b[1]!, b[2]!];
}

beforeAll(async () => {
  if (!haveTools) return;
  dir = await mkdtemp(path.join(tmpdir(), "clip-"));
  // A landscape red clip with sound, a silent one, and a blue WebM "webcam" reaction.
  await ffmpeg(["-f", "lavfi", "-i", "color=red:s=640x360:d=4", "-f", "lavfi", "-i", "sine=frequency=440:duration=4", "-shortest", "-pix_fmt", "yuv420p", file("source.mp4")]);
  await ffmpeg(["-f", "lavfi", "-i", "color=red:s=360x640:d=4", "-pix_fmt", "yuv420p", file("silent.mp4")]);
  await ffmpeg(["-f", "lavfi", "-i", "color=blue:s=640x480:d=3", "-f", "lavfi", "-i", "sine=frequency=300:duration=3", "-shortest", "-c:v", "libvpx", "-c:a", "libopus", file("reaction.webm")]);
  await writeFile(file("overlay.png"), drawOverlay("Asha Rao", "@asharao", "ఇది నిజమా? Wait for the end"));
}, 60_000);
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

const plan = (o: Partial<ClipPlan>): ClipPlan => ({
  clip: { file: file("source.mp4"), hasAudio: true },
  reaction: { file: file("reaction.webm"), hasVideo: true, hasAudio: true },
  overlay: file("overlay.png"),
  out: file("out.mp4"),
  layout: "stacked",
  startSec: 0,
  durationSec: 4,
  clipVolume: 0.35,
  threads: 2,
  ...o,
});

describe.skipIf(!haveTools)("creator clip render (ffmpeg)", () => {
  it("stacks the whole clip above the reaction, holding its last frame when it ends early", async () => {
    await ffmpeg(buildClipArgs(plan({ out: file("stacked.mp4") })).slice(4));
    const p = await probe(file("stacked.mp4"));
    expect(p.video).toMatchObject({ width: 1080, height: 1920 });
    expect(p.hasAudio).toBe(true);
    expect(p.durationSec).toBeCloseTo(4, 0);
    const [r, , b] = await pixel(file("stacked.mp4"), 4, 576);
    expect(r).toBeGreaterThan(200); // the landscape clip spans the full width: nothing cut off the sides
    expect(b).toBeLessThan(60);
    expect((await pixel(file("stacked.mp4"), 540, 1700))[2]).toBeGreaterThan(200);
  }, 60_000);

  it("puts the reaction in the corner", async () => {
    await ffmpeg(buildClipArgs(plan({ out: file("corner.mp4"), layout: "corner" })).slice(4));
    expect((await pixel(file("corner.mp4"), 1080 - 200, 1920 - 500))[2]).toBeGreaterThan(200);
    expect((await pixel(file("corner.mp4"), 540, 960))[0]).toBeGreaterThan(200);
  }, 60_000);

  it("renders a trimmed silent clip with no reaction, adding a silent track", async () => {
    await ffmpeg(buildClipArgs(plan({ out: file("full.mp4"), layout: "full", clip: { file: file("silent.mp4"), hasAudio: false }, startSec: 1, durationSec: 3 })).slice(4));
    const p = await probe(file("full.mp4"));
    expect(p.hasAudio).toBe(true);
    expect(p.durationSec).toBeCloseTo(3, 0);
  }, 60_000);
});
