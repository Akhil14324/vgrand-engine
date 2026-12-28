/**
 * Creator clips: a creator sends their own video through a channel's upload
 * link and gives permission; we add a reaction (or just a headline), burn in
 * the credit and put it in the calendar for approval.
 *
 * There is deliberately no other way to get a clip in, the creator's picture is
 * never cropped, and the credit can't be switched off.
 */
import { z } from "zod";
import type { YoutubeUploadDto } from "./youtube";

export const YT_CLIPS = {
  maxUploadMb: 200,
  minSeconds: 3,
  /** YouTube Shorts run up to 3 minutes. */
  maxSeconds: 180,
  maxPendingPerLink: 30,
  maxStoredBytesPerUser: 5 * 1024 ** 3,
} as const;

export const CLIP_LAYOUTS = ["full", "stacked", "corner"] as const;
export type ClipLayout = (typeof CLIP_LAYOUTS)[number];
export const CLIP_LAYOUT_LABELS: Record<ClipLayout, string> = { full: "Clip only, with headline", stacked: "Clip on top, you below", corner: "Clip full, you in the corner" };

/** What the creator agrees to; stored word for word with their submission. */
export const clipConsentText = (channelTitle: string) =>
  `I made this video, or I own the rights to it. I allow the YouTube channel "${channelTitle}" to edit it (including adding a reaction over or beside it) and to post it, with credit to me.`;

const oneLine = (min: number, max: number) =>
  z
    .string()
    .transform((s) => s.replace(/[<>]/g, "").replace(/\s+/g, " ").trim())
    .pipe(z.string().min(min).max(max));

export const clipSubmissionSchema = z.object({
  creatorName: oneLine(2, 60),
  /** Their channel or profile: @handle or a link. */
  creatorHandle: oneLine(2, 120),
  consent: z.literal("yes", { errorMap: () => ({ message: "Tick the permission box to send your video." }) }),
});

export const clipRenderSchema = z.object({
  layout: z.enum(CLIP_LAYOUTS),
  title: oneLine(3, 100),
  /** Headline burned on the video. */
  hook: oneLine(0, 80).default(""),
  description: z.string().max(3000).default(""),
  trimStartSec: z.number().min(0).default(0),
  trimEndSec: z.number().positive().nullable().default(null),
  /** How loud the clip is under your reaction. */
  clipVolume: z.number().min(0).max(1).default(0.35),
});
export type ClipRenderSettings = z.infer<typeof clipRenderSchema>;

export function clipRenderProblem(s: ClipRenderSettings, durationSec: number, hasReaction: boolean): string | null {
  if (s.layout !== "full" && !hasReaction) return "Add your reaction first, or choose \"Clip only\".";
  const end = Math.min(s.trimEndSec ?? durationSec, durationSec);
  if (end - s.trimStartSec < YT_CLIPS.minSeconds) return `Keep at least ${YT_CLIPS.minSeconds} seconds of the clip.`;
  return null;
}

export const creditLine = (creatorName: string, creatorHandle: string) => `Video by ${creatorName} (${creatorHandle}), shared with their permission.`;
const CREDIT_LINE = /^Video by .+, shared with their permission\.$/m;
export const findCreditLine = (description: string) => CREDIT_LINE.exec(description)?.[0] ?? null;

/** The description with the credit line in it, within YouTube's 5000 characters. */
export function withCredit(description: string, credit: string, max = 5000): string {
  if (description.includes(credit)) return description;
  const body = description.trim().slice(0, max - credit.length - 2);
  return body ? `${body}\n\n${credit}` : credit;
}

export type YoutubeClipStatus = "received" | "rendering" | "ready" | "failed";

export interface YoutubeClipLinkDto {
  channelId: string;
  channelTitle: string;
  canManage: boolean;
  /** Web path the creator opens, or null when no link is on. */
  path: string | null;
}

export interface YoutubeClipDto {
  id: string;
  channelId: string;
  channelTitle: string;
  canManage: boolean;
  creatorName: string;
  creatorHandle: string;
  consentText: string;
  consentAt: string;
  durationSec: number;
  status: YoutubeClipStatus;
  error: string | null;
  videoUrl: string;
  reactionUrl: string | null;
  settings: ClipRenderSettings | null;
  upload: YoutubeUploadDto | null;
}

export interface YoutubeClipsDto {
  links: YoutubeClipLinkDto[];
  clips: YoutubeClipDto[];
}

export interface PublicClipLinkDto {
  channelTitle: string;
  consentText: string;
  maxUploadMb: number;
  maxSeconds: number;
}
