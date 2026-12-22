import { CRM_COLORS, CRM_COLOR_LABEL, categoryOf, type CrmCategory, type CrmColor } from "@catgpt/types";
import { cn } from "@/lib/utils";

/*
 * The CRM's one palette, readable in light and dark mode. Chips always carry their label (and
 * the temperature chip a symbol), so colour is never the only signal.
 */

/** Chip background + text. */
export const TONE: Record<CrmColor, string> = {
  red: "bg-red-500/15 text-red-700 dark:text-red-300",
  orange: "bg-orange-500/15 text-orange-700 dark:text-orange-300",
  amber: "bg-amber-500/20 text-amber-800 dark:text-amber-300",
  yellow: "bg-yellow-400/25 text-yellow-800 dark:text-yellow-200",
  green: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  teal: "bg-teal-500/15 text-teal-700 dark:text-teal-300",
  blue: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  indigo: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300",
  purple: "bg-violet-500/15 text-violet-700 dark:text-violet-300",
  pink: "bg-pink-500/15 text-pink-700 dark:text-pink-300",
  gray: "bg-zinc-500/15 text-zinc-600 dark:text-zinc-400",
  slate: "bg-slate-500/15 text-slate-700 dark:text-slate-300",
};

/** Text only (conditional formatting "text colour"). */
export const TEXT_TONE: Record<CrmColor, string> = {
  red: "text-red-700 dark:text-red-300",
  orange: "text-orange-700 dark:text-orange-300",
  amber: "text-amber-700 dark:text-amber-300",
  yellow: "text-yellow-700 dark:text-yellow-200",
  green: "text-emerald-700 dark:text-emerald-300",
  teal: "text-teal-700 dark:text-teal-300",
  blue: "text-sky-700 dark:text-sky-300",
  indigo: "text-indigo-700 dark:text-indigo-300",
  purple: "text-violet-700 dark:text-violet-300",
  pink: "text-pink-700 dark:text-pink-300",
  gray: "text-zinc-600 dark:text-zinc-400",
  slate: "text-slate-700 dark:text-slate-300",
};

/** Cell / row fill, translucent so it works on light and dark backgrounds. */
export const TINT: Record<CrmColor, string> = {
  red: "rgba(239,68,68,0.18)",
  orange: "rgba(249,115,22,0.18)",
  amber: "rgba(245,158,11,0.22)",
  yellow: "rgba(234,179,8,0.24)",
  green: "rgba(16,185,129,0.18)",
  teal: "rgba(20,184,166,0.18)",
  blue: "rgba(14,165,233,0.18)",
  indigo: "rgba(99,102,241,0.18)",
  purple: "rgba(139,92,246,0.18)",
  pink: "rgba(236,72,153,0.16)",
  gray: "rgba(120,120,120,0.16)",
  slate: "rgba(100,116,139,0.18)",
};

/** Solid swatch / bar colour. */
export const SOLID: Record<CrmColor, string> = {
  red: "#ef4444", orange: "#f97316", amber: "#f59e0b", yellow: "#eab308", green: "#10b981", teal: "#14b8a6",
  blue: "#0ea5e9", indigo: "#6366f1", purple: "#8b5cf6", pink: "#ec4899", gray: "#9ca3af", slate: "#64748b",
};

export const asColor = (c: string | null | undefined): CrmColor => (c && (CRM_COLORS as readonly string[]).includes(c) ? (c as CrmColor) : "gray");

const TEMP_SYMBOL: Record<string, string> = { hot: "▲", warm: "●", cold: "▼", converted: "✓", not_interested: "✕" };

/** A lead's temperature as a labelled chip ("Hot 86"). Manual overrides are marked. */
export function TemperatureChip({
  categories,
  value,
  score,
  manual,
  className,
}: {
  categories: CrmCategory[];
  value: string | null | undefined;
  score?: number | null;
  manual?: boolean;
  className?: string;
}) {
  const cat = categoryOf(categories, value);
  if (!cat) return score != null ? <span className={cn("rounded px-1.5 py-0.5 text-[11px] font-semibold tabular-nums", TONE.gray, className)}>{score}</span> : null;
  return (
    <span
      title={`${cat.label}${score != null ? `, score ${score}` : ""}${manual ? " (set by hand)" : ""}`}
      className={cn("inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-semibold", TONE[cat.color], className)}
    >
      <span aria-hidden>{TEMP_SYMBOL[cat.key] ?? "◆"}</span>
      {cat.label}
      {score != null && <span className="tabular-nums opacity-80">{score}</span>}
      {manual && <span aria-label="set by hand">*</span>}
    </span>
  );
}

/** A row of colour swatches to pick from. */
export function ColorPicker({ value, onChange, allowNone, label }: { value: CrmColor | null; onChange: (c: CrmColor | null) => void; allowNone?: boolean; label: string }) {
  return (
    <span className="flex flex-wrap items-center gap-1" role="radiogroup" aria-label={label}>
      {allowNone && (
        <button
          type="button"
          role="radio"
          aria-checked={value === null}
          aria-label="No colour"
          title="No colour"
          onClick={() => onChange(null)}
          className={cn("grid size-6 place-items-center rounded border text-[10px] text-muted-foreground", value === null && "ring-2 ring-primary ring-offset-1")}
        >
          ∅
        </button>
      )}
      {CRM_COLORS.map((c) => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={value === c}
          aria-label={CRM_COLOR_LABEL[c]}
          title={CRM_COLOR_LABEL[c]}
          onClick={() => onChange(c)}
          className={cn("size-6 rounded border", value === c && "ring-2 ring-primary ring-offset-1")}
          style={{ background: SOLID[c] }}
        />
      ))}
    </span>
  );
}
