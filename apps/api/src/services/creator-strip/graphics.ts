import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvas, GlobalFonts, loadImage, type Canvas, type Image, type SKRSContext2D } from "@napi-rs/canvas";
import { STRIP_TEMPLATE_INFO, stripGeometry, type StripContent, type StripLayer, type StripRect } from "@catgpt/types";

/**
 * Draws the strip graphics as PNGs at the output size. ffmpeg then places
 * them (overlay, timing, fades, ticker scroll); the preview composites the
 * same PNGs onto one frame, so the preview matches the render.
 */

const FONT_DIR = fileURLToPath(new URL("../../../assets/fonts", import.meta.url));
let fontsReady = false;
/** Latin (Noto Sans) first, Telugu (Noto Sans Telugu) as the fallback for Telugu letters. */
export function stripFontFamily(): string {
  if (!fontsReady) {
    GlobalFonts.register(readFileSync(path.join(FONT_DIR, "NotoSans-Regular.ttf")), "strip-latin");
    GlobalFonts.register(readFileSync(path.join(FONT_DIR, "NotoSansTelugu-Regular.woff")), "strip-telugu");
    GlobalFonts.register(readFileSync(path.join(FONT_DIR, "NotoSansTelugu-Bold.woff")), "strip-telugu");
    fontsReady = true;
  }
  return `"strip-latin", "strip-telugu"`;
}

export interface StripTheme {
  content: StripContent;
  logo: Image | null;
}

export async function loadLogo(bytes: Buffer | null): Promise<Image | null> {
  if (!bytes) return null;
  try {
    return await loadImage(bytes);
  } catch {
    return null;
  }
}

/** One PNG to overlay. `ticker` parts scroll: x moves left by `speedPx`/s and wraps every `unitPx`. */
export interface StripPart {
  file: string;
  x: number;
  y: number;
  w: number;
  h: number;
  ticker?: { speedPx: number; unitPx: number };
}

export interface LayerGraphics {
  layer: StripLayer;
  /** Overlay parts in stacking order (bottom first). Empty for cards. */
  parts: StripPart[];
  /** Full-frame PNG for intro/end cards. */
  card?: { file: string; seconds: number };
}

const font = (weight: "bold" | "normal", size: number) => `${weight === "bold" ? "bold " : ""}${Math.round(size)}px ${stripFontFamily()}`;

function rgba(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function shade(hex: string, amt: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v: number) => Math.max(0, Math.min(255, Math.round(amt < 0 ? v * (1 + amt) : v + (255 - v) * amt)));
  return `#${((ch((n >> 16) & 255) << 16) | (ch((n >> 8) & 255) << 8) | ch(n & 255)).toString(16).padStart(6, "0")}`;
}

/** Largest font size (≤ start, ≥ min) at which `text` fits `maxW` on one line; truncates with … below min. */
function fitLine(ctx: SKRSContext2D, text: string, weight: "bold" | "normal", maxW: number, start: number, min: number): { size: number; text: string } {
  let size = start;
  for (; size > min; size -= Math.max(1, size * 0.06)) {
    ctx.font = font(weight, size);
    if (ctx.measureText(text).width <= maxW) return { size, text };
  }
  ctx.font = font(weight, min);
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > maxW) t = t.slice(0, -1);
  return { size: min, text: t === text ? t : `${t.trimEnd()}…` };
}

function wrapLines(ctx: SKRSContext2D, text: string, maxW: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(next).width > maxW && cur) {
      lines.push(cur);
      cur = w;
    } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}

/** Fits text into maxLines lines of maxW, shrinking from start to min. */
function fitBlock(ctx: SKRSContext2D, text: string, weight: "bold" | "normal", maxW: number, maxLines: number, start: number, min: number) {
  let size = start;
  let lines: string[] = [];
  for (; size >= min; size -= Math.max(1, size * 0.06)) {
    ctx.font = font(weight, size);
    lines = wrapLines(ctx, text, maxW);
    if (lines.length <= maxLines && lines.every((l) => ctx.measureText(l).width <= maxW)) return { size, lines };
  }
  ctx.font = font(weight, min);
  lines = wrapLines(ctx, text, maxW).slice(0, maxLines);
  return { size: min, lines };
}

function roundRect(ctx: SKRSContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Draws the logo contained in the box (keeps aspect), centred. */
function drawLogo(ctx: SKRSContext2D, logo: Image, x: number, y: number, w: number, h: number) {
  const k = Math.min(w / logo.width, h / logo.height);
  const dw = logo.width * k;
  const dh = logo.height * k;
  ctx.drawImage(logo, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

/** Headline + subline stacked in a box, vertically centred. */
function drawTextPair(ctx: SKRSContext2D, theme: StripTheme, x: number, y: number, w: number, h: number, align: "left" | "center" = "left") {
  const { headline, subline, textColor } = theme.content;
  ctx.fillStyle = textColor;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = align;
  const ax = align === "center" ? x + w / 2 : x;
  if (headline && subline) {
    const a = fitLine(ctx, headline, "bold", w, h * 0.42, h * 0.2);
    const b = fitLine(ctx, subline, "normal", w, h * 0.27, h * 0.15);
    const total = a.size + b.size * 1.25;
    const top = y + (h - total) / 2;
    ctx.font = font("bold", a.size);
    ctx.fillText(a.text, ax, top + a.size * 0.88);
    ctx.globalAlpha = 0.9;
    ctx.font = font("normal", b.size);
    ctx.fillText(b.text, ax, top + a.size + b.size * 1.1);
    ctx.globalAlpha = 1;
  } else {
    const t = headline || subline;
    if (!t) return;
    const a = fitLine(ctx, t, headline ? "bold" : "normal", w, h * 0.5, h * 0.2);
    ctx.font = font(headline ? "bold" : "normal", a.size);
    ctx.textBaseline = "middle";
    ctx.fillText(a.text, ax, y + h / 2);
    ctx.textBaseline = "alphabetic";
  }
  ctx.textAlign = "left";
}

function tickerText(c: StripContent): string {
  return c.tickerText || [c.headline, c.subline].filter(Boolean).join("   •   ");
}

/* --------------------------------- shapes --------------------------------- */

function barCanvas(theme: StripTheme, r: StripRect, accentAt: "top" | "bottom", text?: string) {
  const c = createCanvas(r.w, r.h);
  const ctx = c.getContext("2d");
  const { background, accent, opacity } = theme.content;
  ctx.fillStyle = rgba(background, opacity);
  ctx.fillRect(0, 0, r.w, r.h);
  const line = Math.max(2, Math.round(r.h * 0.05));
  ctx.fillStyle = accent;
  ctx.fillRect(0, accentAt === "top" ? 0 : r.h - line, r.w, line);
  const pad = Math.round(r.h * 0.16);
  let x = pad;
  if (theme.content.showLogo && theme.logo) {
    const box = r.h - pad * 2;
    drawLogo(ctx, theme.logo, x, pad, box * 1.6, box);
    x += box * 1.6 + pad;
  }
  if (text !== undefined) {
    ctx.fillStyle = theme.content.textColor;
    const a = fitLine(ctx, text, "bold", r.w - x - pad, r.h * 0.42, r.h * 0.18);
    ctx.font = font("bold", a.size);
    ctx.textBaseline = "middle";
    ctx.fillText(a.text, x, r.h / 2);
  } else {
    drawTextPair(ctx, theme, x, line, r.w - x - pad, r.h - line * 2);
  }
  return c;
}

function sideCanvas(theme: StripTheme, r: StripRect, side: "left" | "right") {
  const c = createCanvas(r.w, r.h);
  const ctx = c.getContext("2d");
  const { background, accent, opacity } = theme.content;
  ctx.fillStyle = rgba(background, opacity);
  ctx.fillRect(0, 0, r.w, r.h);
  const line = Math.max(2, Math.round(r.w * 0.05));
  ctx.fillStyle = accent;
  ctx.fillRect(side === "left" ? r.w - line : 0, 0, line, r.h);
  const pad = Math.round(r.w * 0.12);
  let top = pad;
  if (theme.content.showLogo && theme.logo) {
    const box = r.w - pad * 2;
    drawLogo(ctx, theme.logo, pad, top, box, box);
    top += box + pad;
  }
  // Text runs bottom-to-top along the remaining height.
  const len = r.h - top - pad;
  if (len > r.w) {
    ctx.save();
    ctx.translate(0, r.h - pad);
    ctx.rotate(-Math.PI / 2);
    drawTextPair(ctx, theme, 0, line, len, r.w - line * 2, "center");
    ctx.restore();
  }
  return c;
}

function badgeCanvas(theme: StripTheme, r: StripRect) {
  const c = createCanvas(r.w, r.h);
  const ctx = c.getContext("2d");
  const { background, accent, opacity } = theme.content;
  const radius = r.h * 0.18;
  roundRect(ctx, 0, 0, r.w, r.h, radius);
  ctx.fillStyle = rgba(background, opacity);
  ctx.fill();
  ctx.save();
  roundRect(ctx, 0, 0, r.w, r.h, radius);
  ctx.clip();
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, Math.max(3, r.h * 0.06), r.h);
  ctx.restore();
  const pad = Math.round(r.h * 0.14);
  let x = pad + r.h * 0.06;
  if (theme.content.showLogo && theme.logo) {
    const box = r.h - pad * 2;
    drawLogo(ctx, theme.logo, x, pad, box, box);
    x += box + pad;
  }
  drawTextPair(ctx, theme, x, pad * 0.5, r.w - x - pad, r.h - pad);
  return c;
}

function frameCanvas(theme: StripTheme, w: number, h: number, band: StripRect, border: number) {
  const c = createCanvas(w, h);
  const ctx = c.getContext("2d");
  const { background } = theme.content;
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, w, border);
  ctx.fillRect(0, h - border, w, border);
  ctx.fillRect(0, 0, border, h);
  ctx.fillRect(w - border, 0, border, h);
  ctx.drawImage(barCanvas({ ...theme, content: { ...theme.content, opacity: 1 } }, band, "top"), band.x, band.y);
  return c;
}

function cardCanvas(theme: StripTheme, w: number, h: number) {
  const c = createCanvas(w, h);
  const ctx = c.getContext("2d");
  const { background, accent, textColor, headline, subline } = theme.content;
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, shade(background, 0.12));
  g.addColorStop(1, shade(background, -0.35));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  const s = Math.min(w, h);
  let y = h * 0.3;
  if (theme.content.showLogo && theme.logo) {
    const box = s * 0.42;
    drawLogo(ctx, theme.logo, (w - box * 1.4) / 2, y - box * 0.55, box * 1.4, box);
    y += box * 0.6;
  } else y = h * 0.4;
  ctx.fillStyle = accent;
  ctx.fillRect((w - s * 0.16) / 2, y, s * 0.16, Math.max(3, s * 0.008));
  y += s * 0.07;
  ctx.fillStyle = textColor;
  ctx.textAlign = "center";
  if (headline) {
    const a = fitBlock(ctx, headline, "bold", w * 0.84, 3, s * 0.085, s * 0.04);
    ctx.font = font("bold", a.size);
    for (const l of a.lines) {
      y += a.size;
      ctx.fillText(l, w / 2, y);
      y += a.size * 0.25;
    }
  }
  if (subline) {
    y += s * 0.03;
    const b = fitBlock(ctx, subline, "normal", w * 0.84, 3, s * 0.05, s * 0.028);
    ctx.globalAlpha = 0.9;
    ctx.font = font("normal", b.size);
    for (const l of b.lines) {
      y += b.size;
      ctx.fillText(l, w / 2, y);
      y += b.size * 0.3;
    }
    ctx.globalAlpha = 1;
  }
  ctx.textAlign = "left";
  return c;
}

/* ------------------------------- per layer -------------------------------- */

const png = (c: Canvas) => c.toBuffer("image/png");

/**
 * Writes the PNG(s) for one layer into `dir` (named `l<index>-*.png`) and
 * returns where each goes. `still` = an image post: the ticker becomes a still bar.
 */
export async function drawLayer(layer: StripLayer, index: number, size: { w: number; h: number }, theme: StripTheme, dir: string, still: boolean): Promise<LayerGraphics> {
  const { w, h } = size;
  const c = theme.content;
  const geo = stripGeometry(layer.template, w, h, { size: c.size, corner: layer.corner, instagramSafe: c.instagramSafe && !still });
  const file = (name: string) => path.join(dir, `l${index}-${name}.png`);
  const put = async (name: string, canvas: Canvas, x: number, y: number, extra: Partial<StripPart> = {}): Promise<StripPart> => {
    const f = file(name);
    await writeFile(f, png(canvas));
    return { file: f, x, y, w: canvas.width, h: canvas.height, ...extra };
  };

  if (STRIP_TEMPLATE_INFO[layer.template].card) {
    const f = file("card");
    await writeFile(f, png(cardCanvas(theme, w, h)));
    return { layer, parts: [], card: { file: f, seconds: layer.timing.seconds } };
  }

  switch (layer.template) {
    case "bar_bottom":
    case "bar_top":
      return { layer, parts: [await put("bar", barCanvas(theme, geo, layer.template === "bar_bottom" ? "top" : "bottom"), geo.x, geo.y)] };
    case "side_left":
    case "side_right":
      return { layer, parts: [await put("side", sideCanvas(theme, geo, layer.template === "side_left" ? "left" : "right"), geo.x, geo.y)] };
    case "corner_badge":
      return { layer, parts: [await put("badge", badgeCanvas(theme, geo), geo.x, geo.y)] };
    case "frame":
      return { layer, parts: [await put("frame", frameCanvas(theme, w, h, geo, geo.border ?? 0), 0, 0)] };
    case "ticker_bottom":
    case "ticker_top": {
      const accentAt = layer.template === "ticker_bottom" ? "top" : "bottom";
      const text = tickerText(c);
      if (still) return { layer, parts: [await put("bar", barCanvas(theme, geo, accentAt, text), geo.x, geo.y)] };
      // Background bar, then the scrolling text, then the logo cap on top so text slides under it.
      const bg = createCanvas(geo.w, geo.h);
      const bctx = bg.getContext("2d");
      bctx.fillStyle = rgba(c.background, c.opacity);
      bctx.fillRect(0, 0, geo.w, geo.h);
      const line = Math.max(2, Math.round(geo.h * 0.07));
      bctx.fillStyle = c.accent;
      bctx.fillRect(0, accentAt === "top" ? 0 : geo.h - line, geo.w, line);
      const parts = [await put("tbg", bg, geo.x, geo.y)];

      if (text) {
        const measure = createCanvas(4, 4).getContext("2d");
        const size = geo.h * 0.5;
        measure.font = font("bold", size);
        const unit = `${text}        •        `;
        const unitPx = Math.max(1, Math.ceil(measure.measureText(unit).width));
        const copies = Math.ceil((w + unitPx) / unitPx) + 1;
        const tc = createCanvas(Math.min(30000, unitPx * copies), geo.h);
        const tctx = tc.getContext("2d");
        tctx.font = font("bold", size);
        tctx.fillStyle = c.textColor;
        tctx.textBaseline = "middle";
        for (let i = 0; i < copies; i++) tctx.fillText(unit, i * unitPx, geo.h / 2 + (accentAt === "top" ? line / 2 : -line / 2));
        parts.push(await put("ttext", tc, 0, geo.y, { ticker: { speedPx: Math.max(20, Math.round(w * c.tickerSpeed)), unitPx } }));
      }
      if (c.showLogo && theme.logo) {
        const capW = Math.round(geo.h * 1.9);
        const cap = createCanvas(capW, geo.h);
        const cctx = cap.getContext("2d");
        cctx.fillStyle = c.accent;
        cctx.fillRect(0, 0, capW, geo.h);
        const pad = Math.round(geo.h * 0.14);
        cctx.fillStyle = "#FFFFFF";
        roundRect(cctx, pad * 0.6, pad * 0.6, capW - pad * 1.2, geo.h - pad * 1.2, geo.h * 0.12);
        cctx.fill();
        drawLogo(cctx, theme.logo, pad, pad, capW - pad * 2, geo.h - pad * 2);
        parts.push(await put("tcap", cap, geo.x, geo.y));
      }
      return { layer, parts };
    }
    default:
      return { layer, parts: [] };
  }
}
