"use client";

import { useState } from "react";
import { fmtDate } from "@/components/guava-report";

const DAY_MS = 86_400_000;
const W = 300;
const H = 72;
const PAD = 6;

/**
 * One stored value per day. Days are placed by date and the line breaks where a
 * day has no reading, so a gap is never drawn as if it had been measured.
 */
export function LineChart({ label, points }: { label: string; points: { day: string; value: number | null }[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const known = points.flatMap((p) => (p.value === null ? [] : [{ day: p.day, value: p.value, t: Date.parse(p.day) / DAY_MS }]));
  if (known.length < 2) {
    return (
      <div>
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="py-4 text-xs text-muted-foreground">Insufficient historical data ({known.length} of 2 days needed for a chart).</p>
      </div>
    );
  }
  const first = known[0]!;
  const last = known[known.length - 1]!;
  const values = known.map((p) => p.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const x = (t: number) => PAD + ((t - first.t) / Math.max(last.t - first.t, 1)) * (W - PAD * 2);
  const y = (v: number) => (max === min ? H / 2 : H - PAD - ((v - min) / (max - min)) * (H - PAD * 2));
  const path = known.map((p, i) => `${i && p.t - known[i - 1]!.t === 1 ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const shown = hover === null ? last : known[hover]!;
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-muted-foreground">{label}</span>
        <span className="tabular-nums">
          {fmtDate(shown.day)}: <b>{shown.value.toLocaleString()}</b>
        </span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full text-primary"
        role="img"
        aria-label={`${label}: ${first.value.toLocaleString()} on ${fmtDate(first.day)}, ${last.value.toLocaleString()} on ${fmtDate(last.day)}`}
        onPointerLeave={() => setHover(null)}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const at = ((e.clientX - r.left) / r.width) * W;
          setHover(known.reduce((best, p, i) => (Math.abs(x(p.t) - at) < Math.abs(x(known[best]!.t) - at) ? i : best), 0));
        }}
      >
        <path d={path} fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {known.map((p, i) => (
          <circle key={p.day} cx={x(p.t)} cy={y(p.value)} r={i === hover ? 4 : 2} fill="currentColor" />
        ))}
      </svg>
      <div className="flex justify-between text-[11px] text-muted-foreground">
        <span>{fmtDate(first.day)}</span>
        <span>
          range {min.toLocaleString()} to {max.toLocaleString()}
        </span>
        <span>{fmtDate(last.day)}</span>
      </div>
    </div>
  );
}
