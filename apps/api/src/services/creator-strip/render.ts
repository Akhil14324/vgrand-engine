import { spawn } from "node:child_process";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { stripOutputSize, type CreatorStripSettings } from "@catgpt/types";
import { FFMPEG_BIN, FFPROBE_BIN } from "../shorts/env-check.js";
import { runProc } from "../shorts/ffmpeg.js";
import { drawLayer, loadLogo, type LayerGraphics, type StripTheme } from "./graphics.js";
import { buildImageArgs, buildVideoArgs, parseProgressSeconds, parseStripProbe, planDuration, renderTimeoutMs, type StripProbe, type VideoPlan } from "./logic.js";

/** Probes an uploaded file (video or image). */
export async function probeStripSource(file: string): Promise<StripProbe> {
  const r = await runProc(FFPROBE_BIN, ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", file], { timeoutMs: 60_000 });
  if (r.code !== 0) throw new Error("This file could not be read. Send an MP4/MOV video or a JPG/PNG image.");
  return parseStripProbe(JSON.parse(r.stdout || "{}"));
}

export interface StripJobInput {
  /** Working folder for this strip (graphics, output). */
  dir: string;
  source: string;
  probe: StripProbe;
  settings: CreatorStripSettings;
  logo: Buffer | null;
}

async function drawAll(input: StripJobInput, size: { w: number; h: number }, sub: string): Promise<LayerGraphics[]> {
  const gdir = path.join(input.dir, sub);
  await rm(gdir, { recursive: true, force: true });
  await mkdir(gdir, { recursive: true });
  const theme: StripTheme = { content: input.settings.content, logo: input.settings.content.showLogo ? await loadLogo(input.logo) : null };
  const still = input.probe.kind === "image";
  const out: LayerGraphics[] = [];
  for (const [i, layer] of input.settings.layers.entries()) out.push(await drawLayer(layer, i, size, theme, gdir, still));
  return out;
}

/** Runs ffmpeg, reporting progress (0..1) from `-progress pipe:1`. */
function runWithProgress(args: string[], totalSec: number, onProgress: (f: number) => void, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG_BIN, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    let last = 0;
    p.stdout.on("data", (d: Buffer) => {
      const sec = parseProgressSeconds(d.toString());
      if (sec !== null && totalSec > 0) {
        const f = Math.min(1, sec / totalSec);
        if (f - last >= 0.02) {
          last = f;
          onProgress(f);
        }
      }
    });
    p.stderr.on("data", (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-6000);
    });
    const t = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.on("error", (err) => {
      clearTimeout(t);
      reject(new Error(`ffmpeg could not be started: ${err.message}`));
    });
    p.on("close", (code, signal) => {
      clearTimeout(t);
      if (code === 0) resolve();
      else if (signal === "SIGKILL") reject(new Error("The render took too long and was stopped. Try a shorter video."));
      else reject(new Error(`ffmpeg failed (${code}): ${stderr.split("\n").filter(Boolean).slice(-4).join(" | ").slice(0, 900)}`));
    });
  });
}

/** Renders the final file. Video → `out.mp4`, image → `out.jpg` in `input.dir`. */
export async function renderStrip(input: StripJobInput, onProgress: (f: number) => void = () => {}): Promise<{ file: string; sizeBytes: number; durationSec: number | null }> {
  const size = stripOutputSize(input.probe.width, input.probe.height);
  const graphics = await drawAll(input, size, "render");
  onProgress(0.03);
  if (input.probe.kind === "image") {
    const out = path.join(input.dir, "out.jpg");
    const parts = graphics.flatMap((g) => g.parts);
    const r = await runProc(FFMPEG_BIN, buildImageArgs({ source: input.source, out, size, parts }), { timeoutMs: 120_000 });
    if (r.code !== 0) throw new Error(`ffmpeg failed: ${r.stderr.slice(-600)}`);
    onProgress(1);
    return { file: out, sizeBytes: (await stat(out)).size, durationSec: null };
  }
  const out = path.join(input.dir, "out.mp4");
  const intro = graphics.find((g) => g.layer.template === "intro_card")?.card;
  const end = graphics.find((g) => g.layer.template === "end_card")?.card;
  const plan: VideoPlan = {
    source: input.source,
    out,
    size,
    durationSec: input.probe.durationSec ?? 0,
    hasAudio: input.probe.hasAudio,
    parts: graphics.flatMap((g) => g.parts.map((p) => ({ file: p.file, x: p.x, y: p.y, ticker: p.ticker, timing: g.layer.timing }))),
    intro,
    end,
    threads: Number(process.env.CREATOR_STRIP_THREADS ?? 2) || 2,
  };
  const total = planDuration(plan);
  await runWithProgress(buildVideoArgs(plan), total, (f) => onProgress(0.03 + f * 0.95), renderTimeoutMs(total));
  await rm(path.join(input.dir, "render"), { recursive: true, force: true });
  return { file: out, sizeBytes: (await stat(out)).size, durationSec: Math.round(total * 100) / 100 };
}

/**
 * One still showing where every strip lands: a frame of the video (or the image)
 * with all overlay strips on it, plus the intro/end cards beside it when used.
 */
export async function renderPreview(input: StripJobInput): Promise<string> {
  const size = stripOutputSize(input.probe.width, input.probe.height);
  const graphics = await drawAll(input, size, "preview");
  const gdir = path.join(input.dir, "preview");
  const framePng = path.join(gdir, "frame.png");
  const at = input.probe.kind === "video" ? Math.min(2, (input.probe.durationSec ?? 0) * 0.3) : 0;
  const r = await runProc(
    FFMPEG_BIN,
    ["-hide_banner", "-y", ...(at > 0 ? ["-ss", at.toFixed(2)] : []), "-i", input.source, "-frames:v", "1", "-vf", `scale=${size.w}:${size.h},setsar=1`, framePng],
    { timeoutMs: 60_000 },
  );
  if (r.code !== 0) throw new Error(`Could not read a frame for the preview: ${r.stderr.slice(-300)}`);

  const frame = createCanvas(size.w, size.h);
  const fctx = frame.getContext("2d");
  fctx.drawImage(await loadImage(framePng), 0, 0, size.w, size.h);
  for (const g of graphics) for (const p of g.parts) fctx.drawImage(await loadImage(p.file), p.x, p.y);

  const panels = [graphics.find((g) => g.layer.template === "intro_card")?.card?.file, null, graphics.find((g) => g.layer.template === "end_card")?.card?.file].filter((f) => f !== undefined);
  const gap = Math.round(size.w * 0.04);
  const sheet = createCanvas(size.w * panels.length + gap * (panels.length - 1), size.h);
  const sctx = sheet.getContext("2d");
  sctx.fillStyle = "#111111";
  sctx.fillRect(0, 0, sheet.width, sheet.height);
  let x = 0;
  for (const f of panels) {
    if (f === null) sctx.drawImage(frame, x, 0);
    else sctx.drawImage(await loadImage(f), x, 0, size.w, size.h);
    x += size.w + gap;
  }
  // Keep the preview light: at most 1600 px wide.
  const k = Math.min(1, 1600 / sheet.width);
  const small = createCanvas(Math.round(sheet.width * k), Math.round(sheet.height * k));
  small.getContext("2d").drawImage(sheet, 0, 0, small.width, small.height);
  const out = path.join(input.dir, "preview.jpg");
  await writeFile(out, small.toBuffer("image/jpeg", 85));
  await rm(gdir, { recursive: true, force: true });
  return out;
}
