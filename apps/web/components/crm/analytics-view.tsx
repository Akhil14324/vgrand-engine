"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { CRM_SOURCES, type CrmAnalyticsDto, type CrmCategory, type CrmSheetColumnDef } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toaster";
import { localDay } from "@/lib/crm-hooks";
import { useSheetMeta } from "@/lib/crm-sheet-hooks";
import { useCrmAnalytics, useCrmPipelines, useCrmSettings, useExportAnalytics, type AnalyticsFilters } from "@/lib/crm-intel-hooks";
import { cn } from "@/lib/utils";
import { SOLID, TemperatureChip, asColor } from "./colors";
import { SOURCE_LABEL, errText } from "./labels";

/*
 * Analytics from the CRM's own records: leads created in the chosen range, filtered by owner,
 * source, campaign, pipeline or any column. Charts follow one look: a single blue for
 * magnitude (light and dark steps), thin bars with rounded data ends, hover/focus readouts, and
 * every number also in a table.
 */

const BAR = "fill-[#257de0] dark:fill-[#338ced]";
const BAR_BG = "bg-[#257de0] dark:bg-[#338ced]";
const TRACK = "bg-[#cce3fd] dark:bg-[#0e3d7e]/60";

const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const PRESETS: [string, (today: string) => [string, string]][] = [
  ["Last 7 days", (t) => [addDays(t, -6), t]],
  ["Last 30 days", (t) => [addDays(t, -29), t]],
  ["Last 90 days", (t) => [addDays(t, -89), t]],
  ["This year", (t) => [`${t.slice(0, 4)}-01-01`, t]],
  ["Last 12 months", (t) => [addDays(t, -364), t]],
];

const compact = (n: number) => (Math.abs(n) >= 10_000 ? n.toLocaleString(undefined, { notation: "compact", maximumFractionDigits: 1 }) : n.toLocaleString());
const money = (n: number, currency: string) => {
  try {
    return n.toLocaleString(undefined, { style: "currency", currency, notation: Math.abs(n) >= 1e5 ? "compact" : "standard", maximumFractionDigits: Math.abs(n) >= 1e5 ? 1 : 0 });
  } catch {
    return compact(n);
  }
};
const pct = (n: number | null) => (n == null ? "–" : `${n.toFixed(n < 10 ? 1 : 0)}%`);
const sourceLabel = (s: string) => SOURCE_LABEL[s as keyof typeof SOURCE_LABEL] ?? s;

export function AnalyticsView({ brandId, brandName, brandPicker }: { brandId: string; brandName: string; brandPicker: React.ReactNode }) {
  const today = localDay();
  const [preset, setPreset] = useState(1);
  const [f, setF] = useState<AnalyticsFilters>(() => {
    const [from, to] = PRESETS[1]![1](today);
    return { from, to };
  });
  const q = useCrmAnalytics(brandId, f);
  const meta = useSheetMeta(brandId);
  const settings = useCrmSettings(brandId).data?.settings;
  const pipelines = useCrmPipelines(brandId).data?.items ?? [];
  const exporter = useExportAnalytics(brandId, brandName);
  const data = q.data;
  const set = (p: Partial<AnalyticsFilters>) => setF({ ...f, ...p });
  const fieldCols = (meta.data?.columns ?? []).filter((c) => c.custom || ["priority", "temperature", "tags", "budget", "bhk", "location", "purpose", "timeline"].includes(c.key));
  const fieldCol = fieldCols.find((c) => c.key === f.field);

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl space-y-4 px-3 py-4 sm:px-4">
        {/* Filters: one row above everything they scope. */}
        <div className="flex flex-wrap items-center gap-2">
          {brandPicker}
          <Select
            className="h-8 w-auto text-xs"
            aria-label="Date range"
            value={preset}
            onChange={(e) => {
              const i = Number(e.target.value);
              setPreset(i);
              if (i >= 0) {
                const [from, to] = PRESETS[i]![1](today);
                set({ from, to });
              }
            }}
          >
            {PRESETS.map(([label], i) => <option key={label} value={i}>{label}</option>)}
            <option value={-1}>Custom range</option>
          </Select>
          {preset === -1 && (
            <>
              <Input type="date" className="h-8 w-36 text-xs" aria-label="From" value={f.from} max={f.to} onChange={(e) => e.target.value && set({ from: e.target.value })} />
              <Input type="date" className="h-8 w-36 text-xs" aria-label="To" value={f.to} min={f.from} onChange={(e) => e.target.value && set({ to: e.target.value })} />
            </>
          )}
          <Select className="h-8 w-auto text-xs" aria-label="Owner" value={f.owner ?? ""} onChange={(e) => set({ owner: e.target.value || undefined })}>
            <option value="">Everyone</option>
            <option value="none">Unassigned</option>
            {meta.data?.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </Select>
          <Select className="h-8 w-auto text-xs" aria-label="Source" value={f.source ?? ""} onChange={(e) => set({ source: e.target.value || undefined })}>
            <option value="">All sources</option>
            {CRM_SOURCES.map((s) => <option key={s} value={s}>{SOURCE_LABEL[s]}</option>)}
          </Select>
          {data && data.campaigns.length > 0 && (
            <Select className="h-8 w-auto max-w-44 text-xs" aria-label="Campaign" value={f.campaign ?? ""} onChange={(e) => set({ campaign: e.target.value || undefined })}>
              <option value="">All campaigns</option>
              {data.campaigns.map((c) => <option key={c.code} value={c.code}>{c.label ? `${c.label} (${c.code})` : c.code}</option>)}
            </Select>
          )}
          {pipelines.length > 1 && (
            <Select className="h-8 w-auto text-xs" aria-label="Pipeline" value={f.pipelineId ?? ""} onChange={(e) => set({ pipelineId: e.target.value || undefined })}>
              <option value="">All pipelines</option>
              {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          )}
          <Select className="h-8 w-auto text-xs" aria-label="Column filter" value={f.field ?? ""} onChange={(e) => set({ field: e.target.value || undefined, fieldValue: undefined })}>
            <option value="">Any column…</option>
            {fieldCols.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
          </Select>
          {fieldCol && <FieldValue col={fieldCol} value={f.fieldValue ?? ""} onChange={(v) => set({ fieldValue: v || undefined })} />}
          <Button
            size="sm"
            variant="outline"
            className="ml-auto h-8"
            disabled={!data || exporter.isPending || !meta.data?.canManage}
            title={meta.data?.canManage ? "Download this report as Excel" : "Only the brand owner can export"}
            onClick={() => exporter.mutate(f, { onError: (e) => toast.error(errText(e, "Export failed")) })}
          >
            {exporter.isPending ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />} Export
          </Button>
        </div>

        {q.isError && !data ? (
          <Card className="p-4 text-sm">{errText(q.error, "Could not load the analytics")}</Card>
        ) : !data ? (
          <p className="flex items-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Working out the numbers…</p>
        ) : (
          // Refetching keeps the last render, dimmed: no layout jump.
          <div className={cn("space-y-4 transition-opacity", q.isFetching && "opacity-60")}>
            <Report data={data} categories={settings?.categories ?? []} />
          </div>
        )}
      </div>
    </div>
  );
}

function FieldValue({ col, value, onChange }: { col: CrmSheetColumnDef; value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value, col.key]);
  if (col.options.length)
    return (
      <Select className="h-8 w-auto text-xs" aria-label={`${col.label} is`} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">any value</option>
        {col.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </Select>
    );
  return (
    <Input
      className="h-8 w-36 text-xs"
      aria-label={`${col.label} is`}
      placeholder={`${col.label} is…`}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => onChange(text.trim())}
      onKeyDown={(e) => e.key === "Enter" && onChange(text.trim())}
    />
  );
}

function Report({ data, categories }: { data: CrmAnalyticsDto; categories: CrmCategory[] }) {
  const t = data.totals;
  const cur = data.currency;
  const weighted = data.pipeline.reduce((a, p) => a + p.weightedValue, 0);
  if (!t.leads)
    return <Card className="p-6 text-sm text-muted-foreground">No leads were created in this range with these filters.</Card>;
  return (
    <>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="New leads" value={compact(t.leads)} note={`${compact(t.open)} open · ${compact(t.won)} won · ${compact(t.lost)} lost`} />
        <Stat label="Conversion rate" value={pct(t.conversionRate)} note={`Win rate ${pct(t.winRate)} of closed`} />
        <Stat label="Weighted pipeline" value={money(weighted, cur)} note={`${money(data.pipeline.reduce((a, p) => a + p.openValue, 0), cur)} open deal value`} />
        <Stat label="Won revenue" value={money(data.deals.wonValue, cur)} note={`${data.deals.wonCount} deals · ${money(data.deals.lostValue, cur)} lost`} />
        <Stat
          label="Avg first response"
          value={data.avgResponseHours == null ? "–" : data.avgResponseHours < 1 ? `${Math.round(data.avgResponseHours * 60)} min` : `${data.avgResponseHours.toFixed(1)} h`}
          note={`${compact(data.respondedLeads)} leads answered by the team`}
        />
        <Stat label="Avg time to win" value={data.avgConversionDays == null ? "–" : `${data.avgConversionDays.toFixed(1)} days`} note="From created to won" />
        <Stat label="Follow-ups done" value={pct(data.followUps.completionRate)} note={`${compact(data.followUps.done)} of ${compact(data.followUps.set)} set`} />
        <Stat label="Overdue now" value={compact(data.followUps.overdueNow)} note="Open leads past their follow-up date" warn={data.followUps.overdueNow > 0} />
      </div>

      <Card className="p-3">
        <ColumnChart title="New leads" subtitle={`Per ${data.range.bucket}, created ${data.range.from} to ${data.range.to}`} rows={data.newLeads} />
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-2 p-3">
          <h3 className="text-sm font-semibold">Temperature</h3>
          <MeterList
            rows={data.temperatures.filter((x) => x.count > 0).map((x) => ({ key: x.key, label: x.key ? <TemperatureChip categories={categories.some((c) => c.key === x.key) ? categories : [{ key: x.key, label: x.label, color: asColor(x.color), mode: "manual", min: 0 }]} value={x.key} /> : x.label, text: x.label, value: x.count, figure: compact(x.count) }))}
            empty="No temperatures yet."
          />
        </Card>
        <Card className="space-y-2 p-3">
          <h3 className="text-sm font-semibold">Expected vs actual revenue</h3>
          <MeterList
            rows={[
              { key: "expected", label: "Expected (weighted open deals)", text: "Expected", value: data.deals.expectedRevenue, figure: money(data.deals.expectedRevenue, cur) },
              { key: "actual", label: "Actual (won in this range)", text: "Actual", value: data.deals.actualRevenue, figure: money(data.deals.actualRevenue, cur) },
            ]}
            empty="No deal values yet."
          />
          <p className="text-xs text-muted-foreground">Expected = each open deal&apos;s value × its chance to win. Add deal values in the lead panel or the Sheets View.</p>
        </Card>
      </div>

      <Card className="space-y-2 p-3">
        <h3 className="text-sm font-semibold">Lead sources</h3>
        <Table
          columns={["Source", "Leads", "Hot", "Won", "Conversion", "Won value"]}
          rows={data.sources.map((s) => [sourceLabel(s.source), compact(s.leads), compact(s.hot), compact(s.won), pct(s.conversionRate), money(s.value, cur)])}
          bars={{ col: 1, values: data.sources.map((s) => s.leads) }}
        />
      </Card>

      {data.campaigns.length > 0 && (
        <Card className="space-y-2 p-3">
          <h3 className="text-sm font-semibold">Campaigns and tracking links</h3>
          <Table
            columns={["Campaign", "Leads", "Qualified", "Won", "Conversion", "Won value"]}
            rows={data.campaigns.map((c) => [c.label ? `${c.label} (${c.code})` : c.code, compact(c.leads), compact(c.qualified), compact(c.won), pct(c.conversionRate), money(c.value, cur)])}
            bars={{ col: 1, values: data.campaigns.map((c) => c.leads) }}
          />
        </Card>
      )}

      {data.pipeline.map((p) => (
        <Card key={p.pipelineId} className="space-y-2 p-3">
          <div className="flex flex-wrap items-baseline gap-2">
            <h3 className="text-sm font-semibold">Pipeline: {p.name}</h3>
            <span className="text-xs text-muted-foreground">{money(p.openValue, cur)} open · weighted {money(p.weightedValue, cur)}</span>
          </div>
          <Table
            columns={["Stage", "Leads", "Deal value", "Weighted"]}
            rows={p.stages.map((s) => [s.label, compact(s.count), money(s.value, cur), money(s.weighted, cur)])}
            swatches={p.stages.map((s) => SOLID[asColor(s.color)])}
            bars={{ col: 1, values: p.stages.map((s) => s.count) }}
          />
        </Card>
      ))}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-2 p-3">
          <h3 className="text-sm font-semibold">Team</h3>
          <Table
            columns={["Member", "Leads", "Won", "Conversion", "Follow-ups done", "Won value"]}
            rows={data.team.map((m) => [m.name, compact(m.leads), compact(m.won), pct(m.conversionRate), compact(m.followUpsDone), money(m.wonValue, cur)])}
          />
        </Card>
        <Card className="space-y-2 p-3">
          <h3 className="text-sm font-semibold">Why leads were lost</h3>
          <MeterList rows={data.lostReasons.map((r) => ({ key: r.reason, label: r.reason, text: r.reason, value: r.count, figure: compact(r.count) }))} empty="No lost leads with a reason in this range." />
        </Card>
      </div>
    </>
  );
}

function Stat({ label, value, note, warn }: { label: string; value: string; note?: string; warn?: boolean }) {
  return (
    <Card className="space-y-0.5 p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-2xl font-semibold tabular-nums">
        {warn && <span aria-label="needs attention" className="mr-1 text-base">⚠</span>}
        {value}
      </p>
      {note && <p className="truncate text-[11px] text-muted-foreground" title={note}>{note}</p>}
    </Card>
  );
}

/** Ranked rows: name, a one-hue bar against the largest, and the figure. */
function MeterList({ rows, empty }: { rows: { key: string; label: React.ReactNode; text: string; value: number; figure: string }[]; empty: string }) {
  const max = Math.max(0, ...rows.map((r) => r.value));
  if (!rows.length || max <= 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul className="space-y-1.5">
      {rows.map((r) => (
        <li key={r.key} className="grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-2 text-sm" title={`${r.text}: ${r.figure}`}>
          <span className="min-w-0 truncate">{r.label}</span>
          <span className={cn("h-2 overflow-hidden rounded-full", TRACK)}>
            <span className={cn("block h-full rounded-full", BAR_BG)} style={{ width: `${(r.value / max) * 100}%` }} />
          </span>
          <span className="tabular-nums">{r.figure}</span>
        </li>
      ))}
    </ul>
  );
}

function Table({ columns, rows, bars, swatches }: { columns: string[]; rows: string[][]; bars?: { col: number; values: number[] }; swatches?: string[] }) {
  const max = bars ? Math.max(1, ...bars.values) : 1;
  if (!rows.length) return <p className="text-sm text-muted-foreground">Nothing in this range.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[480px] text-sm">
        <thead>
          <tr className="border-b text-left text-xs text-muted-foreground">
            {columns.map((c, i) => <th key={c} className={cn("py-1.5 pr-3 font-medium", i > 0 && "text-right")}>{c}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b last:border-0">
              {r.map((cell, k) => (
                <td key={k} className={cn("py-1.5 pr-3", k > 0 && "text-right tabular-nums")}>
                  {k === 0 && swatches?.[i] && <span aria-hidden className="mr-1.5 inline-block size-2.5 rounded-sm align-middle" style={{ background: swatches[i] }} />}
                  {bars && k === bars.col ? (
                    <span className="flex items-center justify-end gap-2">
                      <span className={cn("hidden h-1.5 w-24 overflow-hidden rounded-full sm:block", TRACK)}>
                        <span className={cn("block h-full rounded-full", BAR_BG)} style={{ width: `${((bars.values[i] ?? 0) / max) * 100}%` }} />
                      </span>
                      {cell}
                    </span>
                  ) : (
                    cell
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(e!.contentRect.width));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

const niceMax = (v: number) => {
  if (v <= 4) return Math.max(1, Math.ceil(v));
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
};
const periodLabel = (p: string) => {
  if (/^\d{4}-\d{2}$/.test(p)) return new Date(`${p}-01T00:00:00`).toLocaleDateString(undefined, { month: "short", year: "2-digit" });
  return new Date(`${p}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" });
};

/** One series of columns: new leads per period, with a hover/focus readout and a table view. */
function ColumnChart({ title, subtitle, rows }: { title: string; subtitle: string; rows: { period: string; count: number; won: number }[] }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  const H = 200;
  const pad = { l: 40, r: 8, t: 12, b: 24 };
  const max = niceMax(Math.max(0, ...rows.map((r) => r.count)));
  const ticks = [0, max / 2, max].map((v) => Math.round(v));
  const plotW = Math.max(0, width - pad.l - pad.r);
  const band = rows.length ? plotW / rows.length : 0;
  const bw = Math.max(2, Math.min(24, band * 0.7));
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
  const peak = useMemo(() => rows.reduce((b, r, i) => (r.count > (rows[b]?.count ?? -1) ? i : b), 0), [rows]);
  const labelEvery = Math.max(1, Math.ceil(rows.length / Math.max(1, Math.floor(plotW / 56))));

  return (
    <div className="space-y-2">
      <div className="flex items-baseline gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        <span className="text-xs text-muted-foreground">{subtitle}</span>
        <Button size="sm" variant="ghost" className="ml-auto h-7 text-xs" aria-pressed={asTable} onClick={() => setAsTable(!asTable)}>
          {asTable ? "Show chart" : "Show table"}
        </Button>
      </div>
      {asTable ? (
        <Table columns={["Period", "New leads", "Of them won"]} rows={rows.map((r) => [periodLabel(r.period), r.count.toLocaleString(), r.won.toLocaleString()])} />
      ) : (
        <div ref={ref} className="relative">
          {width > 0 && (
            <svg width={width} height={H} role="img" aria-label={`${title}: ${rows.map((r) => `${periodLabel(r.period)} ${r.count}`).join(", ")}`} className="block overflow-visible">
              {ticks.map((t) => (
                <g key={t}>
                  <line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} className="stroke-border" strokeWidth={1} />
                  <text x={pad.l - 6} y={y(t)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-[10px] tabular-nums">
                    {compact(t)}
                  </text>
                </g>
              ))}
              {rows.map((r, i) => {
                const cx = pad.l + band * i + band / 2;
                const h = Math.max(0, y(0) - y(r.count));
                const rad = Math.min(4, bw / 2, h);
                const x0 = cx - bw / 2;
                const top = y(r.count);
                // Rounded data end, square at the baseline.
                const d = h > 0 ? `M${x0},${y(0)} V${top + rad} Q${x0},${top} ${x0 + rad},${top} H${x0 + bw - rad} Q${x0 + bw},${top} ${x0 + bw},${top + rad} V${y(0)} Z` : "";
                return (
                  <g
                    key={r.period}
                    tabIndex={0}
                    role="graphics-symbol"
                    aria-label={`${periodLabel(r.period)}: ${r.count} new leads`}
                    onPointerEnter={() => setHover(i)}
                    onPointerLeave={() => setHover((v) => (v === i ? null : v))}
                    onFocus={() => setHover(i)}
                    onBlur={() => setHover((v) => (v === i ? null : v))}
                    className="outline-none"
                  >
                    {/* hit target: the whole band, not just the painted bar */}
                    <rect x={pad.l + band * i} y={pad.t} width={band} height={H - pad.t - pad.b} fill="transparent" />
                    {d && <path d={d} className={cn(BAR, hover === i && "opacity-80")} />}
                    {i === peak && r.count > 0 && (
                      <text x={cx} y={top - 4} textAnchor="middle" className="fill-foreground text-[10px] font-medium tabular-nums">
                        {r.count.toLocaleString()}
                      </text>
                    )}
                    {i % labelEvery === 0 && (
                      <text x={cx} y={H - 6} textAnchor="middle" className="fill-muted-foreground text-[10px]">
                        {periodLabel(r.period)}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          )}
          {hover != null && rows[hover] && width > 0 && (
            <div
              role="status"
              className="pointer-events-none absolute top-0 z-10 rounded-md border bg-popover px-2 py-1 text-xs shadow-md"
              style={{ left: Math.min(Math.max(0, pad.l + band * hover + band / 2 - 60), width - 130) }}
            >
              <p className="text-sm font-semibold tabular-nums">{rows[hover]!.count.toLocaleString()} new leads</p>
              <p className="text-muted-foreground">
                {periodLabel(rows[hover]!.period)} · {rows[hover]!.won.toLocaleString()} of them won
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
