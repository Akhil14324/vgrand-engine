/**
 * Pure parts of the creator-clip render. Uploaded files come from people without
 * an account, so the container is decided from the file's first bytes and ffmpeg
 * is told to read exactly that, from the local disk only: a "video" that is
 * really a playlist pointing at other files or URLs is never followed.
 */
import type { ClipLayout } from "@catgpt/types";

export type Demuxer = "mov" | "matroska";

export function sniffVideo(head: Buffer): { demuxer: Demuxer; ext: ".mp4" | ".webm" } | null {
  if (head.length >= 4 && head.readUInt32BE(0) === 0x1a45dfa3) return { demuxer: "matroska", ext: ".webm" };
  // MP4 and MOV start with an atom; old QuickTime files have no "ftyp".
  if (head.length >= 8 && ["ftyp", "moov", "mdat", "wide", "free", "skip"].includes(head.subarray(4, 8).toString("latin1"))) return { demuxer: "mov", ext: ".mp4" };
  return null;
}

export const demuxerOf = (file: string): Demuxer => (file.endsWith(".webm") ? "matroska" : "mov");

export const inputArgs = (file: string) => ["-protocol_whitelist", "file", "-f", demuxerOf(file), "-i", file];

export interface ClipProbe {
  durationSec: number | null;
  hasVideo: boolean;
  hasAudio: boolean;
}

export function parseClipProbe(json: unknown): ClipProbe {
  const o = (json ?? {}) as { streams?: { codec_type?: string; disposition?: { attached_pic?: number } }[]; format?: { duration?: string } };
  const streams = o.streams ?? [];
  const duration = Number(o.format?.duration);
  return {
    durationSec: Number.isFinite(duration) && duration > 0 ? duration : null,
    hasVideo: streams.some((s) => s.codec_type === "video" && !s.disposition?.attached_pic),
    hasAudio: streams.some((s) => s.codec_type === "audio"),
  };
}

export interface ClipPlan {
  clip: { file: string; hasAudio: boolean };
  reaction: { file: string; hasVideo: boolean; hasAudio: boolean } | null;
  /** 1080x1920 transparent PNG with the headline and credit. */
  overlay: string;
  out: string;
  layout: ClipLayout;
  startSec: number;
  durationSec: number;
  clipVolume: number;
  threads: number;
}

/** Stacked layout: the creator's clip gets the top 60%. */
export const STACK_TOP = 1152;

export function buildClipArgs(p: ClipPlan): string[] {
  const reaction = p.layout === "full" ? null : p.reaction;
  const args = ["-y", "-hide_banner", "-loglevel", "error", "-ss", p.startSec.toFixed(3), "-t", p.durationSec.toFixed(3), ...inputArgs(p.clip.file)];
  if (reaction) args.push(...inputArgs(reaction.file));
  const overlayAt = reaction ? 2 : 1;
  args.push("-f", "image2", "-i", p.overlay);
  const hasSound = p.clip.hasAudio || Boolean(reaction?.hasAudio);
  if (!hasSound) args.push("-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo");

  // The creator's picture is fitted, never cropped: nothing of theirs (a watermark included) is cut off.
  const fit = (w: number, h: number) => `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30`;
  const fill = (w: number, h: number) => `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,fps=30`;
  const f: string[] = [];
  if (reaction?.hasVideo && p.layout === "stacked") {
    f.push(`[0:v]${fit(1080, STACK_TOP)}[top]`, `[1:v]${fill(1080, 1920 - STACK_TOP)}[bottom]`, "[top][bottom]vstack=inputs=2[base]");
  } else if (reaction?.hasVideo && p.layout === "corner") {
    f.push(`[0:v]${fit(1080, 1920)}[bg]`, `[1:v]${fill(360, 480)}[pip]`, "[bg][pip]overlay=W-w-32:H-h-360:eof_action=repeat[base]");
  } else {
    f.push(`[0:v]${fit(1080, 1920)}[base]`);
  }
  f.push(`[base][${overlayAt}:v]overlay=0:0,format=yuv420p[v]`);

  let audio = `${overlayAt + 1}:a`;
  if (p.clip.hasAudio && reaction?.hasAudio) {
    f.push(`[0:a]volume=${p.clipVolume.toFixed(2)}[a0]`, "[a0][1:a]amix=inputs=2:duration=longest:normalize=0[a]");
    audio = "[a]";
  } else if (p.clip.hasAudio) audio = "0:a";
  else if (reaction?.hasAudio) audio = "1:a";

  args.push(
    "-filter_complex", f.join(";"),
    "-map", "[v]", "-map", audio,
    "-t", p.durationSec.toFixed(3),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-r", "30",
    "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2",
    "-movflags", "+faststart", "-threads", String(p.threads),
    p.out,
  );
  return args;
}
