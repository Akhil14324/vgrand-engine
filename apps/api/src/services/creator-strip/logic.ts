import { stripWindow, type StripTiming } from "@catgpt/types";

/**
 * Pure helpers for the Creator Strip render: reading ffprobe output and
 * building the ffmpeg command. Tested in logic.test.ts; ffmpeg-strip.test.ts
 * runs the real binary.
 */

export const STRIP_FPS = 30;
const FADE = 0.35;

export interface StripProbe {
  kind: "video" | "image";
  /** Display size (rotation already applied). */
  width: number;
  height: number;
  durationSec: number | null;
  hasAudio: boolean;
}

interface FfStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  duration?: string;
  nb_frames?: string;
  tags?: Record<string, string>;
  side_data_list?: { rotation?: number | string }[];
  disposition?: { attached_pic?: number };
}

const IMAGE_CODECS = new Set(["mjpeg", "png", "webp", "bmp", "gif", "tiff"]);

/** Reads `ffprobe -print_format json -show_streams -show_format`. Throws a plain-words error for unusable files. */
export function parseStripProbe(json: unknown): StripProbe {
  const j = (json ?? {}) as { streams?: FfStream[]; format?: { format_name?: string; duration?: string } };
  const streams = j.streams ?? [];
  const v = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  if (!v?.width || !v.height) throw new Error("This file has no picture we can read. Send an MP4/MOV video or a JPG/PNG image.");
  const fmt = j.format?.format_name ?? "";
  const isImage = IMAGE_CODECS.has(v.codec_name ?? "") && (/image2|_pipe|png|webp/.test(fmt) || Number(v.nb_frames ?? 0) <= 1);
  const rotation = Number(v.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? v.tags?.rotate ?? 0);
  const quarter = Math.abs(Math.round(rotation / 90)) % 2 === 1;
  const width = quarter ? v.height : v.width;
  const height = quarter ? v.width : v.height;
  if (isImage) return { kind: "image", width, height, durationSec: null, hasAudio: false };
  const d = Number(j.format?.duration ?? v.duration);
  if (!Number.isFinite(d) || d <= 0) throw new Error("Could not read the video's length. Try exporting it again as MP4.");
  return { kind: "video", width, height, durationSec: Math.round(d * 100) / 100, hasAudio: streams.some((s) => s.codec_type === "audio") };
}

/** Seconds from one `-progress pipe:1` chunk (last out_time_us / out_time_ms), or null. */
export function parseProgressSeconds(chunk: string): number | null {
  const m = [...chunk.matchAll(/out_time_(?:us|ms)=(\d+)/g)].pop();
  return m ? Number(m[1]) / 1_000_000 : null;
}

export interface PlanPart {
  file: string;
  x: number;
  y: number;
  timing: StripTiming;
  ticker?: { speedPx: number; unitPx: number };
}

export interface VideoPlan {
  source: string;
  out: string;
  size: { w: number; h: number };
  durationSec: number;
  hasAudio: boolean;
  parts: PlanPart[];
  intro?: { file: string; seconds: number };
  end?: { file: string; seconds: number };
  threads?: number;
}

const n = (v: number) => Number(v.toFixed(3)).toString();

/** Total output length: video plus any cards. */
export const planDuration = (p: Pick<VideoPlan, "durationSec" | "intro" | "end">) => p.durationSec + (p.intro?.seconds ?? 0) + (p.end?.seconds ?? 0);

/** ffmpeg arguments for the video render (one pass: scale, overlays with timing/fades/ticker, cards, encode). */
export function buildVideoArgs(p: VideoPlan): string[] {
  const { w, h } = p.size;
  const D = p.durationSec;
  const args = ["-hide_banner", "-y", "-i", p.source];
  const filters: string[] = [];
  let input = 1;

  filters.push(`[0:v]scale=${w}:${h}:flags=lanczos,setsar=1,fps=${STRIP_FPS},format=yuv420p,trim=duration=${n(D)},setpts=PTS-STARTPTS[m0]`);
  let cur = "m0";
  let k = 0;
  for (const part of p.parts) {
    const win = stripWindow(part.timing, D);
    if (!win) continue;
    args.push("-loop", "1", "-framerate", String(STRIP_FPS), "-t", n(D + 1), "-i", part.file);
    const fades: string[] = [];
    if (win.from > 0.05) fades.push(`fade=t=in:st=${n(win.from)}:d=${FADE}:alpha=1`);
    if (win.to < D - 0.05) fades.push(`fade=t=out:st=${n(Math.max(win.from, win.to - FADE))}:d=${FADE}:alpha=1`);
    filters.push(`[${input}:v]format=rgba${fades.length ? `,${fades.join(",")}` : ""}[p${k}]`);
    const x = part.ticker ? `'-mod((t-${n(win.from)})*${part.ticker.speedPx},${part.ticker.unitPx})'` : String(part.x);
    const whole = win.from <= 0.05 && win.to >= D - 0.05;
    const enable = whole ? "" : `:enable='between(t,${n(win.from)},${n(win.to)})'`;
    filters.push(`[${cur}][p${k}]overlay=x=${x}:y=${part.y}${enable}:eof_action=pass[m${k + 1}]`);
    cur = `m${k + 1}`;
    input++;
    k++;
  }

  const cards = [p.intro ? { ...p.intro, at: "intro" as const } : null, p.end ? { ...p.end, at: "end" as const } : null].filter((c): c is NonNullable<typeof c> => !!c);
  const withAudio = p.hasAudio;
  if (withAudio) filters.push(`[0:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=0:${n(D)},asetpts=PTS-STARTPTS[ma]`);

  if (!cards.length) {
    filters.push(`[${cur}]null[vout]`);
  } else {
    const seq: string[] = [];
    const cardLabels: Record<string, string> = {};
    for (const c of cards) {
      args.push("-loop", "1", "-framerate", String(STRIP_FPS), "-t", n(c.seconds), "-i", c.file);
      filters.push(`[${input}:v]scale=${w}:${h},setsar=1,fps=${STRIP_FPS},format=yuv420p,fade=t=in:st=0:d=0.25,fade=t=out:st=${n(Math.max(0, c.seconds - 0.25))}:d=0.25[c_${c.at}]`);
      input++;
      let a = "";
      if (withAudio) {
        args.push("-f", "lavfi", "-t", n(c.seconds), "-i", "anullsrc=r=48000:cl=stereo");
        filters.push(`[${input}:a]aformat=sample_fmts=fltp:channel_layouts=stereo[ca_${c.at}]`);
        a = `[ca_${c.at}]`;
        input++;
      }
      cardLabels[c.at] = `[c_${c.at}]${a}`;
    }
    if (cardLabels.intro) seq.push(cardLabels.intro);
    seq.push(`[${cur}]${withAudio ? "[ma]" : ""}`);
    if (cardLabels.end) seq.push(cardLabels.end);
    filters.push(`${seq.join("")}concat=n=${seq.length}:v=1:a=${withAudio ? 1 : 0}[vout]${withAudio ? "[aout]" : ""}`);
  }

  args.push("-filter_complex", filters.join(";"), "-map", "[vout]");
  if (withAudio) args.push("-map", cards.length ? "[aout]" : "[ma]", "-c:a", "aac", "-b:a", "160k", "-ar", "48000");
  else args.push("-an");
  args.push(
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-profile:v", "high",
    "-movflags", "+faststart", "-threads", String(p.threads ?? 2),
    "-t", n(planDuration(p)),
    "-progress", "pipe:1", "-nostats", p.out,
  );
  return args;
}

/** ffmpeg arguments for an image post: scale, stack the PNGs, one JPEG out. */
export function buildImageArgs(p: { source: string; out: string; size: { w: number; h: number }; parts: { file: string; x: number; y: number }[] }): string[] {
  const args = ["-hide_banner", "-y", "-i", p.source];
  const filters = [`[0:v]scale=${p.size.w}:${p.size.h}:flags=lanczos,setsar=1,format=rgba[m0]`];
  p.parts.forEach((part, i) => {
    args.push("-i", part.file);
    filters.push(`[m${i}][${i + 1}:v]overlay=x=${part.x}:y=${part.y}[m${i + 1}]`);
  });
  filters.push(`[m${p.parts.length}]format=yuvj444p[out]`);
  args.push("-filter_complex", filters.join(";"), "-map", "[out]", "-frames:v", "1", "-q:v", "2", p.out);
  return args;
}

/** A render may take a while on a small server; allow ~4x the output length, at least 20 minutes. */
export const renderTimeoutMs = (outputSec: number) => Math.max(20 * 60_000, Math.round(outputSec * 4 * 1000));
