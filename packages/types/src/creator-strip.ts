import { z } from "zod";

/**
 * Creator Strip: a creator sends their video (or post image) before posting,
 * we burn a brand strip onto it (bar, side panel, ticker, badge, frame, intro
 * or end card) and hand the finished file back. Shared by api + web so the
 * skeleton previews in the browser and the ffmpeg render use one geometry.
 */

export const STRIP_TEMPLATES = [
  "bar_bottom",
  "bar_top",
  "side_left",
  "side_right",
  "ticker_bottom",
  "ticker_top",
  "corner_badge",
  "frame",
  "intro_card",
  "end_card",
] as const;
export type StripTemplate = (typeof STRIP_TEMPLATES)[number];

export const STRIP_TEMPLATE_INFO: Record<StripTemplate, { label: string; hint: string; videoOnly: boolean; card: boolean }> = {
  bar_bottom: { label: "Bottom bar", hint: "Logo, headline and contact line across the bottom", videoOnly: false, card: false },
  bar_top: { label: "Top bar", hint: "Same bar across the top", videoOnly: false, card: false },
  side_left: { label: "Left side", hint: "Tall panel on the left edge, text runs upwards", videoOnly: false, card: false },
  side_right: { label: "Right side", hint: "Tall panel on the right edge", videoOnly: false, card: false },
  ticker_bottom: { label: "Scrolling ticker (bottom)", hint: "Text scrolls right to left like a news ticker", videoOnly: false, card: false },
  ticker_top: { label: "Scrolling ticker (top)", hint: "Ticker across the top", videoOnly: false, card: false },
  corner_badge: { label: "Corner badge", hint: "Small card with logo and headline in one corner", videoOnly: false, card: false },
  frame: { label: "Full frame", hint: "Border around the whole video with a band at the bottom", videoOnly: false, card: false },
  intro_card: { label: "Intro card", hint: "Full-screen brand card added before the video", videoOnly: true, card: true },
  end_card: { label: "End card", hint: "Full-screen brand card added after the video", videoOnly: true, card: true },
};

export const STRIP_TIMING_MODES = ["whole", "start", "end", "range"] as const;
export type StripTimingMode = (typeof STRIP_TIMING_MODES)[number];
export const STRIP_CORNERS = ["top-left", "top-right", "bottom-left", "bottom-right"] as const;
export type StripCorner = (typeof STRIP_CORNERS)[number];
export const STRIP_SIZES = ["small", "medium", "large"] as const;
export type StripSize = (typeof STRIP_SIZES)[number];

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "use a hex colour like #C0392B");

export const stripTimingSchema = z.object({
  /** whole = entire video; start/end = first/last `seconds`; range = from..to. Cards use `seconds` as their length. */
  mode: z.enum(STRIP_TIMING_MODES).default("whole"),
  seconds: z.number().min(1).max(600).default(5),
  from: z.number().min(0).max(7200).default(0),
  to: z.number().min(0).max(7200).default(5),
});
export type StripTiming = z.infer<typeof stripTimingSchema>;

export const stripLayerSchema = z.object({
  template: z.enum(STRIP_TEMPLATES),
  timing: stripTimingSchema.default({}),
  corner: z.enum(STRIP_CORNERS).default("top-right"),
});
export type StripLayer = z.infer<typeof stripLayerSchema>;

export const stripContentSchema = z.object({
  headline: z.string().trim().max(80).default(""),
  /** Second line: phone, RERA number, website… */
  subline: z.string().trim().max(140).default(""),
  /** Ticker text; empty = headline • subline. */
  tickerText: z.string().trim().max(300).default(""),
  showLogo: z.boolean().default(true),
  background: hex.default("#0B1F3A"),
  textColor: hex.default("#FFFFFF"),
  accent: hex.default("#D4A537"),
  /** 0.5..1, strip background opacity. */
  opacity: z.number().min(0.5).max(1).default(0.92),
  size: z.enum(STRIP_SIZES).default("medium"),
  /** Keep bottom/top strips clear of Instagram's caption and buttons on 9:16 videos. */
  instagramSafe: z.boolean().default(true),
  /** Ticker speed: share of the frame width crossed per second. */
  tickerSpeed: z.number().min(0.05).max(0.6).default(0.18),
});
export type StripContent = z.infer<typeof stripContentSchema>;

export const STRIP_MAX_LAYERS = 6;

export const creatorStripSettingsSchema = z.object({
  brandId: z.string().uuid().nullable().default(null),
  layers: z.array(stripLayerSchema).min(1, "Pick at least one strip position").max(STRIP_MAX_LAYERS),
  content: stripContentSchema.default({}),
});
export type CreatorStripSettings = z.infer<typeof creatorStripSettingsSchema>;

export const updateCreatorStripSchema = z.object({
  creatorName: z.string().trim().max(80).optional(),
  settings: creatorStripSettingsSchema.optional(),
});
export type UpdateCreatorStripRequest = z.infer<typeof updateCreatorStripSchema>;

export const renderCreatorStripSchema = z.object({
  creatorName: z.string().trim().max(80).optional(),
  settings: creatorStripSettingsSchema,
});
export type RenderCreatorStripRequest = z.infer<typeof renderCreatorStripSchema>;

export const defaultStripSettings = (): CreatorStripSettings =>
  creatorStripSettingsSchema.parse({ layers: [{ template: "bar_bottom" }] });

export type CreatorStripStatus = "draft" | "queued" | "rendering" | "completed" | "failed";
export type CreatorStripMediaKind = "video" | "image";

export interface CreatorStripDto {
  id: string;
  brandId: string | null;
  creatorName: string;
  mediaKind: CreatorStripMediaKind;
  sourceName: string;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  status: CreatorStripStatus;
  progress: number;
  error: string | null;
  settings: CreatorStripSettings;
  sourceUrl: string | null;
  previewUrl: string | null;
  outputUrl: string | null;
  downloadUrl: string | null;
  outputSizeBytes: number | null;
  outputDurationSec: number | null;
  createdAt: string;
  completedAt: string | null;
}

export interface CreatorStripOptionsDto {
  brands: { id: string; name: string; logoUrl: string | null; colors: string[] }[];
  maxUploadMb: number;
  maxDurationSec: number;
  /** Settings of the last strip this user rendered, to pre-fill the form. */
  lastSettings: CreatorStripSettings | null;
  /** ffmpeg is missing on the server: renders will fail until it is installed. */
  ffmpegMissing: boolean;
}

/* --------------------------------- geometry -------------------------------- */

export interface StripRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const SIZE_FACTOR: Record<StripSize, number> = { small: 0.8, medium: 1, large: 1.25 };

/** Even pixel value (x264 + yuv420p need even sizes; overlays look crisper on whole pixels). */
const px = (v: number) => Math.max(2, Math.round(v / 2) * 2);

/** Vertical room Instagram's UI takes on a 9:16 reel: caption + buttons at the bottom, header at the top. */
export function instagramInsets(w: number, h: number, on: boolean): { top: number; bottom: number } {
  if (!on || h / w < 1.5) return { top: 0, bottom: 0 };
  return { top: px(h * 0.07), bottom: px(h * 0.17) };
}

/**
 * Where a strip sits on a frame of w x h pixels. Cards cover the full frame.
 * The frame template's rect is the bottom band; its border thickness is `border`.
 */
export function stripGeometry(
  template: StripTemplate,
  w: number,
  h: number,
  opts: { size?: StripSize; corner?: StripCorner; instagramSafe?: boolean } = {},
): StripRect & { border?: number } {
  const s = Math.min(w, h);
  const f = SIZE_FACTOR[opts.size ?? "medium"];
  const inset = instagramInsets(w, h, opts.instagramSafe ?? true);
  const bar = px(s * 0.15 * f);
  const ticker = px(s * 0.085 * f);
  switch (template) {
    case "bar_bottom":
      return { x: 0, y: h - inset.bottom - bar, w, h: bar };
    case "bar_top":
      return { x: 0, y: inset.top, w, h: bar };
    case "ticker_bottom":
      return { x: 0, y: h - inset.bottom - ticker, w, h: ticker };
    case "ticker_top":
      return { x: 0, y: inset.top, w, h: ticker };
    case "side_left":
    case "side_right": {
      const sw = px(s * 0.16 * f);
      const top = inset.top;
      const sh = px(h - inset.top - inset.bottom);
      return { x: template === "side_left" ? 0 : w - sw, y: top, w: sw, h: sh };
    }
    case "corner_badge": {
      const bw = px(s * 0.44 * f);
      const bh = px(s * 0.17 * f);
      const m = px(s * 0.04);
      const corner = opts.corner ?? "top-right";
      const x = corner.endsWith("left") ? m : w - m - bw;
      const y = corner.startsWith("top") ? inset.top + m : h - inset.bottom - m - bh;
      return { x, y, w: bw, h: bh };
    }
    case "frame": {
      const border = px(s * 0.022 * f);
      const band = px(s * 0.14 * f);
      return { x: 0, y: h - inset.bottom - band, w, h: band, border };
    }
    case "intro_card":
    case "end_card":
      return { x: 0, y: 0, w, h };
  }
}

/** Output size: keep the source aspect, long edge ≤ 1920 and short edge ≤ 1080, even numbers. */
export function stripOutputSize(srcW: number, srcH: number): { w: number; h: number } {
  const long = Math.max(srcW, srcH);
  const short = Math.min(srcW, srcH);
  const k = Math.min(1, 1920 / long, 1080 / short);
  return { w: px(srcW * k), h: px(srcH * k) };
}

/** Seconds [from, to] a timed layer is on screen in a source of `duration` seconds (null = not on screen). */
export function stripWindow(timing: StripTiming, duration: number): { from: number; to: number } | null {
  const d = Math.max(0, duration);
  let from = 0;
  let to = d;
  if (timing.mode === "start") to = Math.min(d, timing.seconds);
  else if (timing.mode === "end") from = Math.max(0, d - timing.seconds);
  else if (timing.mode === "range") {
    from = Math.min(d, timing.from);
    to = Math.min(d, timing.to);
  }
  return to - from >= 0.2 ? { from: round2(from), to: round2(to) } : null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Problems with a set of layers for this media, in plain words (empty = fine). */
export function stripSettingsProblems(settings: CreatorStripSettings, media: { kind: CreatorStripMediaKind; durationSec: number | null }): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const l of settings.layers) {
    const info = STRIP_TEMPLATE_INFO[l.template];
    const key = l.template === "corner_badge" ? `${l.template}:${l.corner}` : l.template;
    if (seen.has(key)) out.push(`${info.label} is added twice`);
    seen.add(key);
    if (media.kind === "image" && info.videoOnly) out.push(`${info.label} works on videos only`);
    if (info.card) {
      if (l.timing.seconds > 15) out.push(`${info.label} can be at most 15 seconds`);
      continue;
    }
    if (media.kind === "video" && l.timing.mode === "range" && l.timing.to <= l.timing.from) out.push(`${info.label}: the end time must be after the start time`);
    if (media.kind === "video" && media.durationSec && !stripWindow(l.timing, media.durationSec)) out.push(`${info.label} falls outside the video's length`);
  }
  const c = settings.content;
  const hasText = Boolean(c.headline || c.subline || c.tickerText);
  if (!hasText && !(c.showLogo && settings.brandId)) out.push("Add a headline, a contact line or a logo for the strip");
  return out;
}
