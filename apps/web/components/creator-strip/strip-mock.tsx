"use client";

import type { CSSProperties, ReactNode } from "react";
import { STRIP_TEMPLATE_INFO, stripGeometry, stripWindow, type StripContent, type StripLayer, type StripTemplate } from "@catgpt/types";
import { cn } from "@/lib/utils";

/**
 * Browser-side mock of the strips, laid out with the same geometry the server
 * renders with. `skeleton` = grey placeholder bars for the template picker;
 * otherwise the strip is drawn with the real colours and text (approximate
 * fonts; the server preview is exact).
 */

const pct = (v: number, of: number) => `${(v / of) * 100}%`;

function rgba(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

interface MockProps {
  w: number;
  h: number;
  layers: StripLayer[];
  content: StripContent;
  logoUrl?: string | null;
  skeleton?: boolean;
  /** Seconds into the video: only layers on screen then are drawn (undefined = all). */
  at?: number;
  durationSec?: number | null;
  children?: ReactNode;
  className?: string;
}

export function StripMock({ w, h, layers, content, logoUrl, skeleton, at, durationSec, children, className }: MockProps) {
  const visible = layers.filter((l) => {
    if (STRIP_TEMPLATE_INFO[l.template].card) return false;
    if (at === undefined || !durationSec) return true;
    const win = stripWindow(l.timing, durationSec);
    return !!win && at >= win.from && at <= win.to;
  });
  return (
    <div className={cn("relative overflow-hidden rounded-md bg-muted", className)} style={{ aspectRatio: `${w} / ${h}`, containerType: "inline-size" }}>
      {children}
      {visible.map((l, i) => (
        <Piece key={`${l.template}-${i}`} layer={l} w={w} h={h} content={content} logoUrl={logoUrl} skeleton={skeleton} />
      ))}
    </div>
  );
}

function Piece({ layer, w, h, content, logoUrl, skeleton }: { layer: StripLayer; w: number; h: number; content: StripContent; logoUrl?: string | null; skeleton?: boolean }) {
  const g = stripGeometry(layer.template, w, h, { size: content.size, corner: layer.corner, instagramSafe: content.instagramSafe });
  const box: CSSProperties = { position: "absolute", left: pct(g.x, w), top: pct(g.y, h), width: pct(g.w, w), height: pct(g.h, h) };
  const unit = (px: number) => `${(px / w) * 100}cqw`;
  const bg = skeleton ? "hsl(var(--foreground) / 0.55)" : rgba(content.background, content.opacity);
  const logo = !skeleton && content.showLogo && logoUrl ? logoUrl : null;
  const fg = skeleton ? "transparent" : content.textColor;
  const headline = content.headline || (skeleton ? "Headline" : "");
  const subline = content.subline || (skeleton ? "Contact line" : "");

  const text = (size: number, vertical = false) => (
    <div className="min-w-0 flex-1 overflow-hidden leading-tight" style={{ color: fg, writingMode: vertical ? "vertical-rl" : undefined, transform: vertical ? "rotate(180deg)" : undefined, textAlign: vertical ? "center" : undefined }}>
      {headline && <div className="truncate font-bold" style={{ fontSize: unit(size * 0.4) }}>{skeleton ? <Bar /> : headline}</div>}
      {subline && <div className="truncate opacity-90" style={{ fontSize: unit(size * 0.26) }}>{skeleton ? <Bar short /> : subline}</div>}
    </div>
  );
  const logoBox = (size: number) =>
    // eslint-disable-next-line @next/next/no-img-element
    logo ? <img src={logo} alt="" className="shrink-0 object-contain" style={{ height: unit(size * 0.7), maxWidth: unit(size * 1.2) }} /> : skeleton ? <div className="shrink-0 rounded-sm bg-background/70" style={{ height: unit(size * 0.6), width: unit(size * 0.9) }} /> : null;

  switch (layer.template as StripTemplate) {
    case "bar_bottom":
    case "bar_top":
      return (
        <div style={{ ...box, background: bg, borderTop: layer.template === "bar_bottom" ? `${unit(g.h * 0.05)} solid ${content.accent}` : undefined, borderBottom: layer.template === "bar_top" ? `${unit(g.h * 0.05)} solid ${content.accent}` : undefined }} className="flex items-center gap-[3cqw] px-[3cqw]">
          {logoBox(g.h)}
          {text(g.h)}
        </div>
      );
    case "side_left":
    case "side_right":
      return (
        <div style={{ ...box, background: bg, [layer.template === "side_left" ? "borderRight" : "borderLeft"]: `${unit(g.w * 0.05)} solid ${content.accent}` }} className="flex flex-col items-center gap-[2cqw] py-[2cqw]">
          {logoBox(g.w * 0.9)}
          {text(g.w, true)}
        </div>
      );
    case "ticker_bottom":
    case "ticker_top": {
      const t = content.tickerText || [content.headline, content.subline].filter(Boolean).join("   •   ") || (skeleton ? "Scrolling text" : "");
      return (
        <div style={{ ...box, background: bg, borderTop: layer.template === "ticker_bottom" ? `2px solid ${content.accent}` : undefined, borderBottom: layer.template === "ticker_top" ? `2px solid ${content.accent}` : undefined }} className="flex items-center overflow-hidden">
          {(logo || skeleton) && <div className="z-10 flex h-full shrink-0 items-center justify-center px-[1.5cqw]" style={{ background: skeleton ? "hsl(var(--background) / 0.6)" : content.accent, width: unit(g.h * 1.9) }}>{logoBox(g.h)}</div>}
          <div className="strip-marquee whitespace-nowrap font-bold" style={{ color: fg, fontSize: unit(g.h * 0.5), animationDuration: `${Math.max(4, 1 / content.tickerSpeed)}s` }}>
            {skeleton ? <Bar /> : `${t}        •        ${t}`}
          </div>
        </div>
      );
    }
    case "corner_badge":
      return (
        <div style={{ ...box, background: bg, borderLeft: `${unit(g.h * 0.06)} solid ${content.accent}`, borderRadius: unit(g.h * 0.18) }} className="flex items-center gap-[2cqw] px-[2cqw]">
          {logoBox(g.h)}
          {text(g.h)}
        </div>
      );
    case "frame": {
      const b = g.border ?? 4;
      return (
        <>
          <div style={{ position: "absolute", inset: 0, border: `${unit(b)} solid ${skeleton ? "hsl(var(--foreground) / 0.55)" : content.background}` }} />
          <div style={{ ...box, background: skeleton ? bg : content.background, borderTop: `${unit(g.h * 0.05)} solid ${content.accent}` }} className="flex items-center gap-[3cqw] px-[3cqw]">
            {logoBox(g.h)}
            {text(g.h)}
          </div>
        </>
      );
    }
    default:
      return null;
  }
}

function Bar({ short }: { short?: boolean }) {
  return <span className={cn("inline-block h-[0.6em] rounded-full bg-background/70 align-middle", short ? "w-1/2" : "w-4/5")} />;
}

/** Thumbnail of a full-screen intro/end card. */
export function CardMock({ w, h, content, logoUrl, label }: { w: number; h: number; content: StripContent; logoUrl?: string | null; label: string }) {
  return (
    <div className="relative flex flex-col items-center justify-center gap-[3cqw] overflow-hidden rounded-md p-[6cqw] text-center" style={{ aspectRatio: `${w} / ${h}`, containerType: "inline-size", background: `linear-gradient(${content.background}, #000)` }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {content.showLogo && logoUrl && <img src={logoUrl} alt="" className="max-h-[30%] max-w-[60%] object-contain" />}
      <div className="h-[1cqw] w-[16cqw]" style={{ background: content.accent }} />
      {content.headline && <div className="font-bold leading-tight" style={{ color: content.textColor, fontSize: "8cqw" }}>{content.headline}</div>}
      {content.subline && <div className="leading-tight opacity-90" style={{ color: content.textColor, fontSize: "5cqw" }}>{content.subline}</div>}
      <span className="absolute left-1 top-1 rounded bg-black/60 px-1.5 text-[10px] text-white">{label}</span>
    </div>
  );
}

/** Where each strip is on screen across the video (cards before/after). */
export function StripTimeline({ layers, durationSec }: { layers: StripLayer[]; durationSec: number }) {
  const intro = layers.find((l) => l.template === "intro_card")?.timing.seconds ?? 0;
  const end = layers.find((l) => l.template === "end_card")?.timing.seconds ?? 0;
  const total = intro + durationSec + end;
  const timed = layers.filter((l) => !STRIP_TEMPLATE_INFO[l.template].card);
  const left = (s: number) => `${(s / total) * 100}%`;
  return (
    <div className="space-y-1 text-[11px] text-muted-foreground">
      <div className="relative h-5 overflow-hidden rounded bg-muted">
        {intro > 0 && <div className="absolute inset-y-0 bg-amber-500/70" style={{ left: 0, width: left(intro) }} title="Intro card" />}
        <div className="absolute inset-y-0 bg-foreground/15" style={{ left: left(intro), width: left(durationSec) }} />
        {end > 0 && <div className="absolute inset-y-0 bg-amber-500/70" style={{ left: left(intro + durationSec), width: left(end) }} title="End card" />}
      </div>
      {timed.map((l, i) => {
        const win = stripWindow(l.timing, durationSec);
        return (
          <div key={i} className="flex items-center gap-2">
            <span className="w-28 shrink-0 truncate">{STRIP_TEMPLATE_INFO[l.template].label}</span>
            <div className="relative h-2 flex-1 rounded bg-muted">
              {win && <div className="absolute inset-y-0 rounded bg-primary" style={{ left: left(intro + win.from), width: left(win.to - win.from) }} />}
            </div>
          </div>
        );
      })}
      <div className="flex justify-between"><span>0s</span><span>{Math.round(total)}s</span></div>
    </div>
  );
}
