"use client";

import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Loader2, Plus, RefreshCw, X } from "lucide-react";
import {
  CRM_CATEGORY_MODES,
  CRM_PRIORITIES,
  CRM_PRIORITY_LABEL,
  CRM_SCORE_SIGNALS,
  CRM_SIGNAL_INFO,
  CRM_SYSTEM_CATEGORIES,
  settingsProblem,
  signalPoints,
  type CrmCategory,
  type CrmCategoryMode,
  type CrmMemberDto,
  type CrmScoreRule,
  type CrmSettings,
  type CrmSheetColumnDef,
} from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toaster";
import { useSheetMeta } from "@/lib/crm-sheet-hooks";
import { useCrmSettings, useRescore, useSaveCrmSettings } from "@/lib/crm-intel-hooks";
import { cn } from "@/lib/utils";
import { ColorPicker, TemperatureChip } from "../colors";
import { errText } from "../labels";
import { RuleRow, blankFilter, filterReady } from "../sheets/sheet-panels";
import { AutomationsSettings } from "./automations-settings";
import { PipelinesSettings } from "./pipelines-settings";

export type SettingsTab = "scoring" | "pipelines" | "colours" | "automations" | "alerts";
const TABS: [SettingsTab, string][] = [
  ["scoring", "Temperature & scoring"],
  ["pipelines", "Pipelines"],
  ["colours", "Colours"],
  ["automations", "Automations"],
  ["alerts", "Alerts"],
];
const MODE_LABEL: Record<CrmCategoryMode, string> = {
  score: "From the score",
  won: "When a deal is won",
  lost: "When a lead is lost",
  manual: "Only when set by hand",
};

/**
 * The CRM's settings for one brand, in one place so the Sheets toolbar stays simple. Everyone on
 * the brand can read them; only the brand owner changes them (the API checks too).
 */
export function CrmSettingsDialog({ brandId, onClose, tab: start = "scoring" }: { brandId: string; onClose: () => void; tab?: SettingsTab }) {
  const [tab, setTab] = useState<SettingsTab>(start);
  const q = useCrmSettings(brandId);
  const meta = useSheetMeta(brandId);
  const canManage = !!q.data?.canManage;
  const columns = meta.data?.columns ?? [];
  const members = meta.data?.members ?? [];

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[92vh] max-w-4xl flex-col">
        <DialogHeader>
          <DialogTitle>CRM settings</DialogTitle>
          <DialogDescription>
            Shared by the CRM View, Sheets View and Pipeline view of this brand.{!canManage && q.data ? " Only the brand owner can change them." : ""}
          </DialogDescription>
        </DialogHeader>
        <div role="tablist" className="flex shrink-0 gap-1 overflow-x-auto border-b pb-1 [scrollbar-width:thin]">
          {TABS.map(([k, label]) => (
            <button
              key={k}
              role="tab"
              aria-selected={tab === k}
              onClick={() => setTab(k)}
              className={cn("shrink-0 rounded-md px-3 py-1.5 text-sm", tab === k ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground")}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          {q.isLoading || meta.isLoading ? (
            <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Loading…
            </p>
          ) : q.isError ? (
            <p className="py-6 text-sm text-destructive">{errText(q.error, "Could not load the settings")}</p>
          ) : tab === "pipelines" ? (
            <PipelinesSettings brandId={brandId} columns={columns} canManage={canManage} />
          ) : tab === "automations" ? (
            <AutomationsSettings brandId={brandId} columns={columns} members={members} canManage={canManage} />
          ) : (
            <SettingsForm key={tab} brandId={brandId} tab={tab} settings={q.data!.settings} columns={columns} members={members} canManage={canManage} />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The tabs kept in CrmSettings: edited as a draft, saved together. */
function SettingsForm({
  brandId,
  tab,
  settings,
  columns,
  members,
  canManage,
}: {
  brandId: string;
  tab: SettingsTab;
  settings: CrmSettings;
  columns: CrmSheetColumnDef[];
  members: CrmMemberDto[];
  canManage: boolean;
}) {
  const [s, setS] = useState(settings);
  useEffect(() => setS(settings), [settings]);
  const save = useSaveCrmSettings(brandId);
  const rescore = useRescore(brandId);
  const set = (patch: Partial<CrmSettings>) => setS((x) => ({ ...x, ...patch }));
  const dirty = JSON.stringify(s) !== JSON.stringify(settings);
  const rulesReady = s.rules.every((r) => r.label.trim() && r.filters.length && r.filters.every(filterReady));
  const problem = settingsProblem(s) ?? (rulesReady ? null : "Each scoring rule needs a name and complete conditions");

  return (
    <fieldset disabled={!canManage} className="space-y-5 py-2 text-sm">
      {tab === "scoring" && <Scoring s={s} set={set} columns={columns} members={members} />}
      {tab === "colours" && <Colours s={s} set={set} />}
      {tab === "alerts" && (
        <div className="space-y-3">
          <p className="text-muted-foreground">
            Alerts go to the lead&apos;s owner (the brand owner when nobody owns it) through CatGPT notifications. Nothing is sent to customers.
          </p>
          {(
            [
              ["hot", "A lead turns hot"],
              ["overdue", "A follow-up of a hot or high-priority lead is overdue"],
              ["assigned", "A lead is assigned to someone (by someone else)"],
            ] as const
          ).map(([k, label]) => (
            <label key={k} className="flex items-center gap-3">
              <Switch checked={s.alerts[k]} onCheckedChange={(v) => set({ alerts: { ...s.alerts, [k]: v } })} aria-label={label} />
              {label}
            </label>
          ))}
          <p className="text-xs text-muted-foreground">Each person can still mute follow-up notifications in their own notification settings.</p>
        </div>
      )}
      {canManage && (
        <div className="sticky bottom-0 flex flex-wrap items-center gap-2 border-t bg-background pt-3">
          {problem && <span className="text-xs text-destructive">{problem}</span>}
          {tab === "scoring" && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={rescore.isPending || dirty}
              title={dirty ? "Save first" : "Work out every lead's score again with these rules"}
              onClick={() =>
                rescore.mutate(undefined, {
                  onSuccess: (r) => toast.success(`Re-scored ${r.count.toLocaleString()} leads`),
                  onError: (e) => toast.error(errText(e, "Could not re-score")),
                })
              }
            >
              <RefreshCw className={cn("size-4", rescore.isPending && "animate-spin")} /> Re-score all leads
            </Button>
          )}
          <Button type="button" variant="ghost" size="sm" className="ml-auto" disabled={!dirty} onClick={() => setS(settings)}>
            Undo changes
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!dirty || !!problem || save.isPending}
            onClick={() =>
              save.mutate(s, {
                onSuccess: () => toast.success(tab === "scoring" ? "Saved. Scores update as leads change, or re-score now." : "Saved"),
                onError: (e) => toast.error(errText(e, "Could not save")),
              })
            }
          >
            {save.isPending && <Loader2 className="size-4 animate-spin" />} Save
          </Button>
        </div>
      )}
    </fieldset>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <div>
        <h3 className="font-semibold">{title}</h3>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

function Scoring({ s, set, columns, members }: { s: CrmSettings; set: (p: Partial<CrmSettings>) => void; columns: CrmSheetColumnDef[]; members: CrmMemberDto[] }) {
  const cats = s.categories;
  const setCat = (i: number, p: Partial<CrmCategory>) => set({ categories: cats.map((c, k) => (k === i ? { ...c, ...p } : c)) });
  const moveCat = (i: number, d: -1 | 1) => {
    const next = [...cats];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x!);
    set({ categories: next });
  };
  const addCat = () => {
    let n = cats.length + 1;
    while (cats.some((c) => c.key === `custom_${n}`)) n++;
    set({ categories: [...cats, { key: `custom_${n}`, label: `Category ${n}`, color: "teal", mode: "manual", min: 0 }] });
  };
  const setRule = (i: number, p: Partial<CrmScoreRule>) => set({ rules: s.rules.map((r, k) => (k === i ? { ...r, ...p } : r)) });
  const firstCol = columns.find((c) => c.key === "source") ?? columns[0];

  return (
    <>
      <Section
        title="Temperature categories"
        hint="Score categories apply from their lowest score up (the highest that fits wins). Won and lost leads take their own category. A temperature set by hand stays until someone clears it."
      >
        <div className="space-y-1.5">
          {cats.map((c, i) => (
            <div key={c.key} className="flex flex-wrap items-center gap-1.5 rounded-md border p-1.5">
              <TemperatureChip categories={cats} value={c.key} className="w-28 justify-center" />
              <Input className="h-8 w-36" aria-label="Name" value={c.label} maxLength={30} onChange={(e) => setCat(i, { label: e.target.value })} />
              <Select className="h-8 w-44" aria-label="Given" value={c.mode} onChange={(e) => setCat(i, { mode: e.target.value as CrmCategoryMode })}>
                {CRM_CATEGORY_MODES.map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
              </Select>
              {c.mode === "score" && (
                <label className="flex items-center gap-1 text-xs">
                  from
                  <Input type="number" className="h-8 w-16" min={0} max={100} value={c.min} onChange={(e) => setCat(i, { min: Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0))) })} />
                </label>
              )}
              <ColorPicker label={`${c.label} colour`} value={c.color} onChange={(col) => col && setCat(i, { color: col })} />
              <span className="ml-auto flex">
                <Button type="button" size="icon" variant="ghost" className="size-8" aria-label="Move up" disabled={i === 0} onClick={() => moveCat(i, -1)}>
                  <ArrowUp className="size-3.5" />
                </Button>
                <Button type="button" size="icon" variant="ghost" className="size-8" aria-label="Move down" disabled={i === cats.length - 1} onClick={() => moveCat(i, 1)}>
                  <ArrowDown className="size-3.5" />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="size-8"
                  aria-label="Remove category"
                  title={(CRM_SYSTEM_CATEGORIES as readonly string[]).includes(c.key) ? "Hot, Warm and Cold can be renamed but not removed" : "Remove"}
                  disabled={(CRM_SYSTEM_CATEGORIES as readonly string[]).includes(c.key)}
                  onClick={() => set({ categories: cats.filter((_, k) => k !== i) })}
                >
                  <X className="size-4" />
                </Button>
              </span>
            </div>
          ))}
        </div>
        <Button type="button" size="sm" variant="outline" disabled={cats.length >= 20} onClick={addCat}>
          <Plus className="size-4" /> Add category
        </Button>
      </Section>

      <Section title="Scoring signals" hint="Points for things leads actually did or told you. 0 turns a signal off. The score is kept between 0 and 100.">
        <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
          {CRM_SCORE_SIGNALS.map((k) => (
            <label key={k} className="flex items-center gap-2" title={CRM_SIGNAL_INFO[k].hint}>
              <Input
                type="number"
                className="h-8 w-16 tabular-nums"
                min={-100}
                max={100}
                aria-label={`${CRM_SIGNAL_INFO[k].label} points`}
                value={signalPoints(s, k)}
                onChange={(e) => set({ signals: { ...s.signals, [k]: Math.max(-100, Math.min(100, Math.round(Number(e.target.value) || 0))) } })}
              />
              <span className="min-w-0">
                <span className="block truncate">{CRM_SIGNAL_INFO[k].label}</span>
                <span className="block truncate text-xs text-muted-foreground">{CRM_SIGNAL_INFO[k].hint}</span>
              </span>
            </label>
          ))}
        </div>
      </Section>

      <Section title="Your own rules" hint="Points when a lead matches conditions on any column, e.g. Source is Referral: +15. Don't score on sensitive personal traits.">
        <div className="space-y-2">
          {s.rules.map((r, i) => (
            <div key={r.id} className={cn("space-y-1.5 rounded-md border p-2", !r.enabled && "opacity-60")}>
              <div className="flex flex-wrap items-center gap-1.5">
                <Switch checked={r.enabled} onCheckedChange={(v) => setRule(i, { enabled: v })} aria-label="Rule on" />
                <Input className="h-8 w-56" placeholder="Rule name" aria-label="Rule name" value={r.label} maxLength={60} onChange={(e) => setRule(i, { label: e.target.value })} />
                <Input type="number" className="h-8 w-20" aria-label="Points" min={-100} max={100} value={r.points} onChange={(e) => setRule(i, { points: Math.max(-100, Math.min(100, Math.round(Number(e.target.value) || 0))) })} />
                <span className="text-xs text-muted-foreground">points when</span>
                <Select className="h-8 w-20" aria-label="Match" value={r.match} onChange={(e) => setRule(i, { match: e.target.value as "all" | "any" })}>
                  <option value="all">all</option>
                  <option value="any">any</option>
                </Select>
                <span className="text-xs text-muted-foreground">match</span>
                <Button type="button" size="icon" variant="ghost" className="ml-auto size-8" aria-label="Remove rule" onClick={() => set({ rules: s.rules.filter((_, k) => k !== i) })}>
                  <X className="size-4" />
                </Button>
              </div>
              {r.filters.map((f, k) => (
                <RuleRow
                  key={k}
                  rule={f}
                  columns={columns}
                  members={members}
                  onChange={(nf) => setRule(i, { filters: r.filters.map((x, j) => (j === k ? nf : x)) })}
                  onRemove={() => setRule(i, { filters: r.filters.filter((_, j) => j !== k) })}
                />
              ))}
              {firstCol && (
                <Button type="button" size="sm" variant="ghost" className="h-7" disabled={r.filters.length >= 10} onClick={() => setRule(i, { filters: [...r.filters, blankFilter(firstCol)] })}>
                  <Plus className="size-3.5" /> Condition
                </Button>
              )}
            </div>
          ))}
        </div>
        {firstCol && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={s.rules.length >= 30}
            onClick={() => set({ rules: [...s.rules, { id: `r${Date.now().toString(36)}`, label: "", enabled: true, points: 10, match: "all", filters: [blankFilter(firstCol)] }] })}
          >
            <Plus className="size-4" /> Add rule
          </Button>
        )}
      </Section>

      <Section title="Thresholds">
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="space-y-1">
            <span className="block text-xs font-medium">Inactive after (days)</span>
            <Input type="number" min={1} max={365} value={s.inactiveDays} onChange={(e) => set({ inactiveDays: Math.max(1, Math.min(365, Math.round(Number(e.target.value) || 1))) })} />
          </label>
          <label className="space-y-1">
            <span className="block text-xs font-medium">High-value deals from</span>
            <Input type="number" min={0} value={s.highValue} onChange={(e) => set({ highValue: Math.max(0, Number(e.target.value) || 0) })} />
          </label>
          <label className="space-y-1">
            <span className="block text-xs font-medium">Currency</span>
            <Input value={s.currency} maxLength={3} className="uppercase" onChange={(e) => set({ currency: e.target.value.toUpperCase() })} />
          </label>
        </div>
      </Section>
    </>
  );
}

function Colours({ s, set }: { s: CrmSettings; set: (p: Partial<CrmSettings>) => void }) {
  const [tag, setTag] = useState("");
  return (
    <>
      <Section title="Overdue follow-ups" hint="Used wherever an overdue follow-up shows, next to a ⚠ so colour is never the only sign.">
        <ColorPicker label="Overdue colour" value={s.overdueColor} onChange={(c) => c && set({ overdueColor: c })} />
      </Section>
      <Section title="Priorities">
        {CRM_PRIORITIES.map((p) => (
          <div key={p} className="flex flex-wrap items-center gap-3">
            <span className="w-20">{CRM_PRIORITY_LABEL[p]}</span>
            <ColorPicker label={`${CRM_PRIORITY_LABEL[p]} colour`} value={s.priorityColors[p] ?? null} onChange={(c) => c && set({ priorityColors: { ...s.priorityColors, [p]: c } })} />
          </div>
        ))}
      </Section>
      <Section title="Tags" hint="Tags without a colour show in grey.">
        {Object.entries(s.tagColors).map(([t, c]) => (
          <div key={t} className="flex flex-wrap items-center gap-3">
            <span className="w-28 truncate">{t}</span>
            <ColorPicker label={`${t} colour`} value={c ?? null} onChange={(col) => col && set({ tagColors: { ...s.tagColors, [t]: col } })} />
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-8"
              aria-label={`Remove ${t}`}
              onClick={() => {
                const next = { ...s.tagColors };
                delete next[t];
                set({ tagColors: next });
              }}
            >
              <X className="size-4" />
            </Button>
          </div>
        ))}
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const t = tag.trim().toLowerCase().slice(0, 40);
            if (t && !s.tagColors[t]) set({ tagColors: { ...s.tagColors, [t]: "teal" } });
            setTag("");
          }}
        >
          <Input className="h-8 w-48" placeholder="Tag, e.g. vip" value={tag} maxLength={40} onChange={(e) => setTag(e.target.value)} />
          <Button type="submit" size="sm" variant="outline" disabled={!tag.trim()}>
            <Plus className="size-4" /> Colour a tag
          </Button>
        </form>
      </Section>
      <p className="text-xs text-muted-foreground">
        Dropdown and status choices get their colours in each column&apos;s properties. Cell, row and column colours by rule live under Colour rules in the Sheets View.
      </p>
    </>
  );
}
