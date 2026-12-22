"use client";

import { useState } from "react";
import { History, Loader2, Pencil, Plus, Trash2, X } from "lucide-react";
import {
  CRM_ACTION_LABEL,
  CRM_AUTOMATION_TRIGGERS,
  CRM_TRIGGER_LABEL,
  crmAutomationConfigSchema,
  type CrmAutomationAction,
  type CrmAutomationActionType,
  type CrmAutomationConfig,
  type CrmAutomationDto,
  type CrmAutomationTrigger,
  type CrmMemberDto,
  type CrmSheetColumnDef,
} from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { useAutomationRuns, useAutomations, useCrmPipelines, useCrmSettings, useDeleteAutomation, useSaveAutomation, useToggleAutomation } from "@/lib/crm-intel-hooks";
import { cn } from "@/lib/utils";
import { errText, when } from "../labels";
import { RuleRow, blankFilter, filterReady } from "../sheets/sheet-panels";

interface Draft {
  id?: string;
  name: string;
  enabled: boolean;
  trigger: CrmAutomationTrigger;
  config: CrmAutomationConfig;
}

const NEW_ACTION: Record<CrmAutomationActionType, () => CrmAutomationAction> = {
  notify: () => ({ type: "notify", to: "owner", message: "" }),
  assign: () => ({ type: "assign", mode: "round_robin", userIds: [], onlyUnassigned: true }),
  set_field: () => ({ type: "set_field", key: "priority", value: "high" }),
  add_tag: () => ({ type: "add_tag", tag: "" }),
  set_followup: () => ({ type: "set_followup", days: 1, nextAction: "" }),
  add_note: () => ({ type: "add_note", text: "" }),
  move_stage: () => ({ type: "move_stage", stageId: "" }),
};
const STATUS_TONE: Record<string, string> = { ok: "text-emerald-700 dark:text-emerald-300", error: "text-destructive", skipped: "text-muted-foreground" };

/**
 * When something happens to a lead (trigger), and it matches conditions, do actions. Actions
 * stay inside CatGPT: alerts to the team, assignment, fields, tags, follow-ups, notes, stages.
 * Nothing here messages customers.
 */
export function AutomationsSettings({ brandId, columns, members, canManage }: { brandId: string; columns: CrmSheetColumnDef[]; members: CrmMemberDto[]; canManage: boolean }) {
  const list = useAutomations(brandId);
  const toggle = useToggleAutomation();
  const del = useDeleteAutomation();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [runsOf, setRunsOf] = useState<string | null | undefined>(undefined);
  const items = list.data?.items ?? [];

  if (draft) return <Builder brandId={brandId} draft={draft} columns={columns} members={members} onDone={() => setDraft(null)} />;

  return (
    <div className="space-y-3 py-2 text-sm">
      <p className="text-muted-foreground">
        Automations run on their own when leads change, and every 30 minutes for overdue and inactive leads. They never send messages to customers.
      </p>
      {list.isLoading ? (
        <p className="flex items-center gap-2 text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Loading…</p>
      ) : !items.length ? (
        <p className="rounded-md border border-dashed p-4 text-center text-muted-foreground">No automations yet. Example: when a lead turns Hot, notify its owner and set priority to High.</p>
      ) : (
        <ul className="divide-y rounded-md border">
          {items.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
              <Switch
                checked={a.enabled}
                disabled={!canManage || toggle.isPending}
                aria-label={`${a.name} on`}
                onCheckedChange={(enabled) => toggle.mutate({ id: a.id, enabled }, { onError: (e) => toast.error(errText(e, "Could not change it")) })}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{a.name}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {CRM_TRIGGER_LABEL[a.trigger]} → {a.config.actions.map((x) => CRM_ACTION_LABEL[x.type]).join(", ")}
                </span>
                <span className="block text-xs text-muted-foreground">
                  Ran {a.runCount.toLocaleString()} time{a.runCount === 1 ? "" : "s"}
                  {a.lastRunAt && `, last ${when(a.lastRunAt)}`}
                  {a.lastError && <span className="text-destructive"> · last error: {a.lastError}</span>}
                </span>
              </span>
              <Button size="sm" variant="ghost" className="h-8" onClick={() => setRunsOf(runsOf === a.id ? undefined : a.id)}>
                <History className="size-4" /> History
              </Button>
              {canManage && (
                <>
                  <Button size="icon" variant="ghost" className="size-8" aria-label={`Edit ${a.name}`} onClick={() => setDraft(toDraft(a))}>
                    <Pencil className="size-4" />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    className="size-8"
                    aria-label={`Delete ${a.name}`}
                    onClick={() => window.confirm(`Delete "${a.name}"?`) && del.mutate(a.id, { onError: (e) => toast.error(errText(e, "Could not delete")) })}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </>
              )}
              {runsOf === a.id && <Runs brandId={brandId} automationId={a.id} />}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        {canManage && (
          <Button
            size="sm"
            disabled={items.length >= 50}
            onClick={() => setDraft({ name: "", enabled: true, trigger: "temperature_changed", config: { temperature: "hot", match: "all", conditions: [], actions: [NEW_ACTION.notify()] } })}
          >
            <Plus className="size-4" /> New automation
          </Button>
        )}
        {items.length > 0 && (
          <Button size="sm" variant="outline" onClick={() => setRunsOf(runsOf === null ? undefined : null)}>
            <History className="size-4" /> All recent runs
          </Button>
        )}
      </div>
      {runsOf === null && <Runs brandId={brandId} />}
    </div>
  );
}

function Runs({ brandId, automationId }: { brandId: string; automationId?: string }) {
  const runs = useAutomationRuns(brandId, automationId);
  const items = runs.data?.items ?? [];
  return (
    <div className="w-full rounded-md bg-muted/40 p-2 text-xs">
      {runs.isLoading ? (
        <Loader2 className="size-4 animate-spin" />
      ) : !items.length ? (
        <p className="text-muted-foreground">No runs yet.</p>
      ) : (
        <ul className="max-h-56 space-y-0.5 overflow-y-auto">
          {items.map((r) => (
            <li key={r.id} className="flex gap-2">
              <span className="shrink-0 tabular-nums text-muted-foreground">{when(r.createdAt)}</span>
              <span className={cn("shrink-0 font-medium", STATUS_TONE[r.status])}>{r.status}</span>
              {!automationId && <span className="shrink-0">{r.automationName}</span>}
              {r.leadLabel && <span className="shrink-0 text-muted-foreground">{r.leadLabel}</span>}
              <span className="min-w-0 truncate" title={r.detail}>{r.detail}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Builder({ brandId, draft: start, columns, members, onDone }: { brandId: string; draft: Draft; columns: CrmSheetColumnDef[]; members: CrmMemberDto[]; onDone: () => void }) {
  const [d, setD] = useState(start);
  const save = useSaveAutomation(brandId);
  const settings = useCrmSettings(brandId).data?.settings;
  const pipelines = useCrmPipelines(brandId).data?.items ?? [];
  const stages = pipelines.flatMap((p) => p.stages.map((s) => ({ id: s.id, label: pipelines.length > 1 ? `${p.name}: ${s.label}` : s.label })));
  const uniqueStages = [...new Map(stages.map((s) => [s.id, s])).values()];
  const cfg = d.config;
  const setCfg = (p: Partial<CrmAutomationConfig>) => setD({ ...d, config: { ...cfg, ...p } });
  const setAction = (i: number, a: CrmAutomationAction) => setCfg({ actions: cfg.actions.map((x, k) => (k === i ? a : x)) });
  const settable = columns.filter((c) => c.editable && !["notes", "pipeline"].includes(c.key));
  const firstCol = columns.find((c) => c.key === "source") ?? columns[0];

  const parsed = crmAutomationConfigSchema.safeParse(cfg);
  const problem = !d.name.trim()
    ? "Give the automation a name"
    : cfg.conditions.some((c) => !filterReady(c))
      ? "Finish the conditions"
      : cfg.actions.some((a) => (a.type === "assign" && !a.userIds.length) || (a.type === "move_stage" && !a.stageId) || (a.type === "add_tag" && !a.tag.trim()) || (a.type === "add_note" && !a.text.trim()) || (a.type === "notify" && a.to === "user" && !a.userId))
        ? "Finish the actions"
        : d.trigger === "stage_changed" && !cfg.stage
          ? "Pick the stage"
          : !parsed.success
            ? (parsed.error.issues[0]?.message ?? "Something isn't right")
            : null;

  return (
    <div className="space-y-4 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Input className="h-9 w-72" placeholder="Name, e.g. Hot lead alert" value={d.name} maxLength={80} onChange={(e) => setD({ ...d, name: e.target.value })} />
        <label className="flex items-center gap-2">
          <Switch checked={d.enabled} onCheckedChange={(enabled) => setD({ ...d, enabled })} aria-label="On" /> On
        </label>
      </div>

      <section className="space-y-2 rounded-md border p-3">
        <h3 className="font-semibold">When</h3>
        <div className="flex flex-wrap items-center gap-2">
          <Select className="h-9 w-72" value={d.trigger} onChange={(e) => setD({ ...d, trigger: e.target.value as CrmAutomationTrigger, config: { ...cfg, stage: undefined, temperature: undefined, field: undefined, days: undefined } })}>
            {CRM_AUTOMATION_TRIGGERS.map((t) => <option key={t} value={t}>{CRM_TRIGGER_LABEL[t]}</option>)}
          </Select>
          {d.trigger === "stage_changed" && (
            <Select className="h-9 w-56" aria-label="Stage" value={cfg.stage ?? ""} onChange={(e) => setCfg({ stage: e.target.value || undefined })}>
              <option value="">Pick a stage…</option>
              {uniqueStages.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </Select>
          )}
          {d.trigger === "temperature_changed" && (
            <Select className="h-9 w-44" aria-label="Temperature" value={cfg.temperature ?? ""} onChange={(e) => setCfg({ temperature: e.target.value || undefined })}>
              <option value="">to any temperature</option>
              {settings?.categories.map((c) => <option key={c.key} value={c.key}>to {c.label}</option>)}
            </Select>
          )}
          {d.trigger === "field_changed" && (
            <Select className="h-9 w-48" aria-label="Column" value={cfg.field ?? ""} onChange={(e) => setCfg({ field: e.target.value || undefined })}>
              <option value="">any column</option>
              {settable.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </Select>
          )}
          {d.trigger === "lead_inactive" && (
            <label className="flex items-center gap-1 text-xs">
              for
              <Input type="number" className="h-9 w-20" min={1} max={365} placeholder={String(settings?.inactiveDays ?? 14)} value={cfg.days ?? ""} onChange={(e) => setCfg({ days: e.target.value ? Math.max(1, Math.min(365, Math.round(Number(e.target.value)))) : undefined })} />
              days
            </label>
          )}
        </div>
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-xs">
            and
            <Select className="h-8 w-20" value={cfg.match} onChange={(e) => setCfg({ match: e.target.value as "all" | "any" })}>
              <option value="all">all</option>
              <option value="any">any</option>
            </Select>
            of these match (optional):
          </div>
          {cfg.conditions.map((c, i) => (
            <RuleRow
              key={i}
              rule={c}
              columns={columns}
              members={members}
              onChange={(r) => setCfg({ conditions: cfg.conditions.map((x, k) => (k === i ? r : x)) })}
              onRemove={() => setCfg({ conditions: cfg.conditions.filter((_, k) => k !== i) })}
            />
          ))}
          {firstCol && (
            <Button size="sm" variant="ghost" className="h-7" disabled={cfg.conditions.length >= 10} onClick={() => setCfg({ conditions: [...cfg.conditions, blankFilter(firstCol)] })}>
              <Plus className="size-3.5" /> Condition
            </Button>
          )}
        </div>
      </section>

      <section className="space-y-2 rounded-md border p-3">
        <h3 className="font-semibold">Then</h3>
        {cfg.actions.map((a, i) => (
          <div key={i} className="flex flex-wrap items-start gap-2 rounded-md bg-muted/40 p-2">
            <Select className="h-9 w-56" aria-label="Action" value={a.type} onChange={(e) => setAction(i, NEW_ACTION[e.target.value as CrmAutomationActionType]())}>
              {(Object.keys(CRM_ACTION_LABEL) as CrmAutomationActionType[]).map((t) => <option key={t} value={t}>{CRM_ACTION_LABEL[t]}</option>)}
            </Select>
            <ActionFields action={a} members={members} columns={settable} stages={uniqueStages} onChange={(x) => setAction(i, x)} />
            <Button size="icon" variant="ghost" className="ml-auto size-8" aria-label="Remove action" disabled={cfg.actions.length === 1} onClick={() => setCfg({ actions: cfg.actions.filter((_, k) => k !== i) })}>
              <X className="size-4" />
            </Button>
          </div>
        ))}
        <Button size="sm" variant="ghost" className="h-7" disabled={cfg.actions.length >= 6} onClick={() => setCfg({ actions: [...cfg.actions, NEW_ACTION.add_tag()] })}>
          <Plus className="size-3.5" /> Action
        </Button>
        <p className="text-xs text-muted-foreground">
          In messages and notes, {"{name}"}, {"{lead}"}, {"{stage}"}, {"{temperature}"}, {"{score}"} and {"{owner}"} are filled in. A lead runs each automation at most once per change.
        </p>
      </section>

      <div className="sticky bottom-0 flex flex-wrap items-center gap-2 border-t bg-background pt-3">
        {problem && <span className="text-xs text-destructive">{problem}</span>}
        <Button variant="ghost" size="sm" className="ml-auto" onClick={onDone}>Cancel</Button>
        <Button
          size="sm"
          disabled={!!problem || save.isPending}
          onClick={() =>
            save.mutate(
              { id: d.id, name: d.name.trim(), enabled: d.enabled, trigger: d.trigger, config: cfg },
              { onSuccess: () => { toast.success("Automation saved"); onDone(); }, onError: (e) => toast.error(errText(e, "Could not save the automation")) },
            )
          }
        >
          {save.isPending && <Loader2 className="size-4 animate-spin" />} Save automation
        </Button>
      </div>
    </div>
  );
}

function ActionFields({
  action: a,
  members,
  columns,
  stages,
  onChange,
}: {
  action: CrmAutomationAction;
  members: CrmMemberDto[];
  columns: CrmSheetColumnDef[];
  stages: { id: string; label: string }[];
  onChange: (a: CrmAutomationAction) => void;
}) {
  switch (a.type) {
    case "notify":
      return (
        <span className="flex flex-1 flex-wrap gap-2">
          <Select className="h-9 w-44" aria-label="Who" value={a.to} onChange={(e) => onChange({ ...a, to: e.target.value as typeof a.to })}>
            <option value="owner">the lead&apos;s owner</option>
            <option value="brand_owner">the brand owner</option>
            <option value="user">a team member…</option>
          </Select>
          {a.to === "user" && (
            <Select className="h-9 w-40" aria-label="Team member" value={a.userId ?? ""} onChange={(e) => onChange({ ...a, userId: e.target.value || undefined })}>
              <option value="">Pick…</option>
              {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </Select>
          )}
          <Input className="h-9 min-w-48 flex-1" placeholder="Message (optional), e.g. {name} is hot — call today" maxLength={300} value={a.message} onChange={(e) => onChange({ ...a, message: e.target.value })} />
        </span>
      );
    case "assign":
      return (
        <span className="flex flex-1 flex-col gap-1.5">
          <Select className="h-9 w-56" aria-label="How" value={a.mode} onChange={(e) => onChange({ ...a, mode: e.target.value as typeof a.mode, userIds: e.target.value === "user" ? a.userIds.slice(0, 1) : a.userIds })}>
            <option value="round_robin">in turn (round robin)</option>
            <option value="least_loaded">to whoever has fewest open leads</option>
            <option value="user">always to one person</option>
          </Select>
          <span className="flex flex-wrap gap-x-3 text-xs">
            {members.map((m) => (
              <label key={m.id} className="flex items-center gap-1">
                <input
                  type={a.mode === "user" ? "radio" : "checkbox"}
                  checked={a.userIds.includes(m.id)}
                  onChange={(e) => onChange({ ...a, userIds: a.mode === "user" ? [m.id] : e.target.checked ? [...a.userIds, m.id] : a.userIds.filter((x) => x !== m.id) })}
                />
                {m.name}
              </label>
            ))}
          </span>
          <label className="flex items-center gap-1 text-xs">
            <input type="checkbox" checked={a.onlyUnassigned} onChange={(e) => onChange({ ...a, onlyUnassigned: e.target.checked })} /> Only leads nobody owns yet
          </label>
        </span>
      );
    case "set_field": {
      const col = columns.find((c) => c.key === a.key);
      return (
        <span className="flex flex-1 flex-wrap gap-2">
          <Select className="h-9 w-44" aria-label="Column" value={a.key} onChange={(e) => onChange({ ...a, key: e.target.value, value: "" })}>
            {columns.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
          </Select>
          {col && (col.options.length || col.key === "owner" || col.kind === "user") ? (
            <Select className="h-9 w-44" aria-label="Value" value={a.value} onChange={(e) => onChange({ ...a, value: e.target.value })}>
              <option value="">(clear)</option>
              {(col.key === "owner" || col.kind === "user" ? members.map((m) => ({ value: m.id, label: m.name })) : col.options).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </Select>
          ) : (
            <Input className="h-9 w-56" aria-label="Value" maxLength={500} value={a.value} onChange={(e) => onChange({ ...a, value: e.target.value })} />
          )}
        </span>
      );
    }
    case "add_tag":
      return <Input className="h-9 w-48" placeholder="Tag" maxLength={40} value={a.tag} onChange={(e) => onChange({ ...a, tag: e.target.value })} />;
    case "set_followup":
      return (
        <span className="flex flex-1 flex-wrap items-center gap-2 text-xs">
          in
          <Input type="number" className="h-9 w-20" min={0} max={365} value={a.days} onChange={(e) => onChange({ ...a, days: Math.max(0, Math.min(365, Math.round(Number(e.target.value) || 0))) })} />
          days, next action
          <Input className="h-9 min-w-40 flex-1" placeholder="e.g. Call to confirm the visit" maxLength={300} value={a.nextAction} onChange={(e) => onChange({ ...a, nextAction: e.target.value })} />
        </span>
      );
    case "add_note":
      return <Textarea className="min-h-9 flex-1" rows={2} placeholder="Note text" maxLength={1000} value={a.text} onChange={(e) => onChange({ ...a, text: e.target.value })} />;
    case "move_stage":
      return (
        <Select className="h-9 w-56" aria-label="Stage" value={a.stageId} onChange={(e) => onChange({ ...a, stageId: e.target.value })}>
          <option value="">Pick a stage…</option>
          {stages.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </Select>
      );
  }
}

const toDraft = (a: CrmAutomationDto): Draft => ({ id: a.id, name: a.name, enabled: a.enabled, trigger: a.trigger, config: structuredClone(a.config) });
