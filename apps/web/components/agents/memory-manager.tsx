"use client";

import { memo, useDeferredValue, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Clock,
  Download,
  Eraser,
  Eye,
  EyeOff,
  History,
  Lock,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Share2,
  Trash2,
  Upload,
  Users,
  X,
} from "lucide-react";
import {
  AGENT_CATALOG,
  MEMORY_CATEGORIES,
  MEMORY_EXPORT_FORMAT,
  MEMORY_MODES,
  MEMORY_MODE_LABELS,
  MEMORY_SCOPES,
  SCOPE_LABELS,
  categoryMeta,
  type AgentMemoryDto,
  type CampaignDto,
  type MemoryMode,
  type MemoryScope,
} from "@catgpt/types";
import { cn } from "@/lib/utils";
import {
  fetchMemoryExport,
  useClearMemories,
  useCreateMemory,
  useDecideMemory,
  useDeleteMemory,
  useImportMemories,
  useMemories,
  useMemorySummary,
  useMemoryVersions,
  useResetAgentMemory,
  useRestoreVersion,
  useShareMemory,
  useUpdateMemory,
  type MemoryFilters,
} from "@/lib/agent-memory-hooks";
import { useUpdateSettings } from "@/lib/agents-hooks";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { ConfirmDialog } from "./confirm-dialog";
import { agentName, errMsg } from "./agents-panels";

const TABS = [
  ["all", "All"],
  ["shared", "Shared"],
  ["business", "Business"],
  ["campaign", "Campaign"],
  ["agent", "Agent"],
  ["pinned", "Pinned"],
  ["pending", "Pending approvals"],
] as const;

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });
const catLabel = (id: string) => MEMORY_CATEGORIES.find((c) => c.id === id)?.label ?? id;
const SOURCE_LABEL: Record<string, string> = { user: "Written by you", agent: "Written by an agent", import: "Imported", system: "System" };

interface Ctx {
  brandId: string;
  canManage: boolean;
  campaigns: CampaignDto[];
}

/* ------------------------------- the dashboard ------------------------------ */

/**
 * Memory dashboard for one business: tabs with counts, search and filters, one
 * card per memory with everything an owner needs (source, creator, dates, which
 * agents can read it) and the manual controls. `agentFocus` narrows the view to
 * one agent's own memory ("individual") or to the shared memory as that agent
 * sees it ("shared").
 */
export function MemoryManager({
  brandId,
  canManage,
  campaigns,
  agentFocus,
}: {
  brandId: string;
  canManage: boolean;
  campaigns: CampaignDto[];
  agentFocus?: { agentId: string; view: "individual" | "shared" };
}) {
  const ctx: Ctx = { brandId, canManage, campaigns };
  const summary = useMemorySummary(brandId);
  const [tab, setTab] = useState<MemoryFilters["tab"]>(agentFocus?.view === "individual" ? "agent" : agentFocus ? "shared" : "all");
  const [search, setSearch] = useState("");
  const q = useDeferredValue(search.trim());
  const [category, setCategory] = useState("");
  const [source, setSource] = useState("");
  const [agent, setAgent] = useState("");
  const [state, setState] = useState<"" | "true" | "false">("");
  const filters: MemoryFilters = {
    tab: agentFocus?.view === "individual" ? "agent" : agentFocus ? "shared" : tab,
    ...(q ? { q } : {}),
    ...(category ? { category } : {}),
    ...(source ? { source } : {}),
    ...(agentFocus?.view === "individual" ? { agentId: agentFocus.agentId } : agent ? { agentId: agent } : {}),
    ...(state ? { enabled: state } : {}),
  };
  const list = useMemories(brandId, filters);
  const rows = list.data?.pages.flatMap((p) => p.items) ?? [];
  const counts = summary.data?.counts;
  const [editing, setEditing] = useState<AgentMemoryDto | "new" | null>(null);
  const [dialog, setDialog] = useState<"import" | "clear" | null>(null);
  const fileOk = canManage;

  const exportAll = async () => {
    try {
      const file = await fetchMemoryExport(brandId);
      const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `agent-memory-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(`Exported ${file.items.length} memories`);
    } catch (e) {
      toast.error(errMsg(e));
    }
  };

  return (
    <div className="space-y-4">
      {!agentFocus && <ModeSettings brandId={brandId} canManage={canManage} />}

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[12rem] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden />
          <Input aria-label="Search memory" className="pl-8" placeholder="Search memory" value={search} onChange={(e) => setSearch(e.target.value)} maxLength={200} />
        </div>
        <Button size="sm" onClick={() => setEditing("new")}><Plus className="h-4 w-4" />Add memory</Button>
        <Button size="sm" variant="outline" onClick={() => void exportAll()}><Download className="h-4 w-4" /><span className="hidden sm:inline">Export</span><span className="sr-only sm:hidden">Export</span></Button>
        {fileOk && <Button size="sm" variant="outline" onClick={() => setDialog("import")}><Upload className="h-4 w-4" /><span className="hidden sm:inline">Import</span><span className="sr-only sm:hidden">Import</span></Button>}
        {canManage && !agentFocus && <Button size="sm" variant="outline" onClick={() => setDialog("clear")}><Eraser className="h-4 w-4" /><span className="hidden sm:inline">Clear</span><span className="sr-only sm:hidden">Clear</span></Button>}
      </div>

      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
        <Select aria-label="Category" className="h-8 text-xs sm:w-auto" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">All categories</option>
          {MEMORY_CATEGORIES.filter((c) => canManage || !c.sensitive).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </Select>
        <Select aria-label="Source" className="h-8 text-xs sm:w-auto" value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="">Any source</option>
          <option value="user">Written by you</option>
          <option value="agent">Written by agents</option>
          <option value="import">Imported</option>
          <option value="system">System</option>
        </Select>
        {!agentFocus && (
          <Select aria-label="Agent" className="h-8 text-xs sm:w-auto" value={agent} onChange={(e) => setAgent(e.target.value)}>
            <option value="">Any agent</option>
            {AGENT_CATALOG.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
        )}
        <Select aria-label="State" className="h-8 text-xs sm:w-auto" value={state} onChange={(e) => setState(e.target.value as "" | "true" | "false")}>
          <option value="">Enabled and disabled</option>
          <option value="true">Enabled only</option>
          <option value="false">Disabled only</option>
        </Select>
      </div>

      {!agentFocus && (
        <Tabs value={tab} onValueChange={(v) => setTab(v as MemoryFilters["tab"])}>
          <div className="-mx-1 overflow-x-auto px-1">
            <TabsList className="flex w-max gap-1">
              {TABS.map(([id, label]) => (
                <TabsTrigger key={id} value={id}>{label}{counts ? ` (${counts[id === "pending" ? "pending" : id]})` : ""}</TabsTrigger>
              ))}
            </TabsList>
          </div>
        </Tabs>
      )}

      {list.isLoading ? (
        <div className="space-y-2"><Skeleton className="h-24 w-full" /><Skeleton className="h-24 w-full" /></div>
      ) : list.error ? (
        <p role="alert" className="text-sm text-destructive">{errMsg(list.error)}</p>
      ) : (
        <ul className="space-y-2" aria-label="Memories">
          {rows.map((m) => <MemoryCard key={m.id} m={m} ctx={ctx} focusAgent={agentFocus?.view === "shared" ? agentFocus.agentId : undefined} onEdit={setEditing} />)}
          {rows.length === 0 && (
            <li className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">
              {filters.tab === "pending" ? "Nothing is waiting for your approval." : q || category || source || agent || state ? "No memory matches these filters." : "No memory yet. Add what agents should know, or let them learn as they work."}
            </li>
          )}
        </ul>
      )}
      {list.hasNextPage && <Button size="sm" variant="ghost" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>Load more</Button>}

      {editing && <MemoryEditor ctx={ctx} existing={editing === "new" ? null : editing} defaultAgent={agentFocus?.view === "individual" ? agentFocus.agentId : undefined} onClose={() => setEditing(null)} />}
      {dialog === "import" && <ImportDialog brandId={brandId} onClose={() => setDialog(null)} />}
      {dialog === "clear" && <ClearDialog brandId={brandId} onClose={() => setDialog(null)} />}
    </div>
  );
}

/* ------------------------------ mode and policy ----------------------------- */

function ModeSettings({ brandId, canManage }: { brandId: string; canManage: boolean }) {
  const summary = useMemorySummary(brandId);
  const upd = useUpdateSettings(brandId);
  const s = summary.data;
  if (!s) return null;
  const policy = s.policy;
  return (
    <section className="space-y-3 rounded-md border p-3" aria-label="Memory mode">
      <div>
        <h2 className="text-sm font-medium">How agents use memory</h2>
        <p className="text-xs text-muted-foreground">Applies to every agent of this business unless an agent has its own mode. Memory never crosses to another business.</p>
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        {MEMORY_MODES.map((m: MemoryMode) => (
          <button key={m} type="button" disabled={!canManage || upd.isPending} aria-pressed={s.mode === m} onClick={() => upd.mutate({ memoryMode: m }, { onError: (e) => toast.error(errMsg(e)) })} className={cn("rounded-md border p-2.5 text-left text-sm transition-colors disabled:opacity-60", s.mode === m ? "border-primary bg-primary/10" : "hover:bg-accent")}>
            <span className="font-medium">{MEMORY_MODE_LABELS[m].label}</span>
            <span className="mt-0.5 block text-xs text-muted-foreground">{MEMORY_MODE_LABELS[m].blurb}</span>
          </button>
        ))}
      </div>
      <details className="text-sm">
        <summary className="cursor-pointer text-xs text-lavd">Memory limits and privacy</summary>
        <div className="mt-2 grid gap-3 sm:grid-cols-3">
          <label className="block text-xs text-muted-foreground">Memory text per task (tokens)
            <NumberField value={policy.maxContextTokens} min={150} max={4000} disabled={!canManage} onSave={(v) => upd.mutate({ memoryPolicy: { maxContextTokens: v } }, { onError: (e) => toast.error(errMsg(e)) })} />
          </label>
          <label className="block text-xs text-muted-foreground">Flag agent memory as outdated after (days)
            <NumberField value={policy.staleAfterDays} min={7} max={730} disabled={!canManage} onSave={(v) => upd.mutate({ memoryPolicy: { staleAfterDays: v } }, { onError: (e) => toast.error(errMsg(e)) })} />
          </label>
          <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground sm:flex-col sm:items-start">
            <span>Remove emails and phone numbers from what agents write</span>
            <Switch aria-label="Remove personal details from agent memory" checked={policy.redactPersonal} disabled={!canManage} onCheckedChange={(v) => upd.mutate({ memoryPolicy: { redactPersonal: v } }, { onError: (e) => toast.error(errMsg(e)) })} />
          </div>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">Passwords, API keys and card numbers are always removed before anything is saved.</p>
      </details>
    </section>
  );
}

function NumberField({ value, min, max, disabled, onSave }: { value: number; min: number; max: number; disabled: boolean; onSave: (v: number) => void }) {
  const [v, setV] = useState(String(value));
  const commit = () => {
    const n = Math.max(min, Math.min(max, Math.round(Number(v) || value)));
    setV(String(n));
    if (n !== value) onSave(n);
  };
  return <Input className="mt-1 w-28" inputMode="numeric" value={v} disabled={disabled} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} />;
}

/* --------------------------------- one memory ------------------------------- */

const MemoryCard = memo(function MemoryCard({ m, ctx, focusAgent, onEdit }: { m: AgentMemoryDto; ctx: Ctx; focusAgent?: string; onEdit: (m: AgentMemoryDto) => void }) {
  const upd = useUpdateMemory(ctx.brandId);
  const del = useDeleteMemory(ctx.brandId);
  const decide = useDecideMemory(ctx.brandId);
  const share = useShareMemory(ctx.brandId);
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<"delete" | "share" | "reject" | null>(null);
  const [history, setHistory] = useState(false);
  const [access, setAccess] = useState(false);
  const pending = m.status === "pending";
  const fail = (e: unknown) => toast.error(errMsg(e));
  const readable = focusAgent ? m.readers.includes(focusAgent) : null;
  const long = m.content.length > 260;

  return (
    <li className={cn("rounded-md border p-3 text-sm", (!m.enabled || m.expired) && "opacity-70", pending && "border-amber-500/60 bg-amber-500/5")}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-medium">{m.title}</span>
        <Badge variant="muted">{catLabel(m.category)}</Badge>
        <Badge variant="muted">{SCOPE_LABELS[m.scope].label}{m.scope === "agent" && m.agentId ? `: ${agentName(m.agentId)}` : ""}</Badge>
        {m.pinned && <Badge variant="secondary"><Pin className="h-3 w-3" />Pinned</Badge>}
        {pending && <Badge variant="secondary">Waiting for your approval</Badge>}
        {!m.enabled && <Badge variant="muted"><EyeOff className="h-3 w-3" />Disabled</Badge>}
        {m.expired && <Badge variant="muted"><Clock className="h-3 w-3" />Expired</Badge>}
        {m.stale && !m.expired && <Badge variant="muted"><AlertTriangle className="h-3 w-3" />May be outdated</Badge>}
        {m.sensitive && <Badge variant="muted"><Lock className="h-3 w-3" />Owner only, never sent to agents</Badge>}
        {readable !== null && <Badge variant={readable ? "secondary" : "muted"}>{readable ? "This agent can read it" : "This agent cannot read it"}</Badge>}
      </div>

      <p className={cn("mt-1.5 whitespace-pre-line break-words text-muted-foreground", !open && long && "line-clamp-3")}>{m.content || "Hidden: only the owner can view this."}</p>
      {long && <button type="button" className="mt-0.5 text-xs text-lavd underline" onClick={() => setOpen((o) => !o)}>{open ? "Show less" : "Show more"}</button>}

      {m.replaces && (
        <div className="mt-2 rounded border border-dashed p-2 text-xs">
          <p className="font-medium">Would replace: {m.replaces.title}</p>
          <p className="mt-0.5 whitespace-pre-line text-muted-foreground line-through decoration-muted-foreground/50">{m.replaces.content.slice(0, 300)}</p>
        </div>
      )}
      {m.conflict && <p className="mt-2 flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />Disagrees with “{m.conflict.title}” ({m.conflict.reason}). Your own and pinned memories win.</p>}

      <dl className="mt-2 grid gap-x-4 gap-y-0.5 text-xs text-muted-foreground sm:grid-cols-2">
        <div><dt className="inline font-medium text-foreground">Source: </dt><dd className="inline">{SOURCE_LABEL[m.source] ?? m.source}{m.sourceAgent ? ` (${agentName(m.sourceAgent)})` : ""}</dd></div>
        <div><dt className="inline font-medium text-foreground">Created by: </dt><dd className="inline">{m.creator}</dd></div>
        <div><dt className="inline font-medium text-foreground">Created: </dt><dd className="inline">{when(m.createdAt)}</dd></div>
        <div><dt className="inline font-medium text-foreground">Updated: </dt><dd className="inline">{when(m.updatedAt)} · version {m.version}</dd></div>
        {m.expiresAt && <div><dt className="inline font-medium text-foreground">Expires: </dt><dd className="inline">{day(m.expiresAt)}</dd></div>}
        {m.campaignId && <div><dt className="inline font-medium text-foreground">Campaign: </dt><dd className="inline">{ctx.campaigns.find((c) => c.id === m.campaignId)?.objective.slice(0, 60) ?? "a campaign"}</dd></div>}
        <div><dt className="inline font-medium text-foreground">Used: </dt><dd className="inline">{m.useCount === 0 ? "not yet used by an agent" : `in ${m.useCount} task${m.useCount === 1 ? "" : "s"}${m.lastUsedAt ? `, last ${day(m.lastUsedAt)}` : ""}`}</dd></div>
      </dl>

      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
        <Users className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
        <span className="text-muted-foreground">Access:</span>
        {m.sensitive ? <span>Owner only</span> : pending || !m.enabled || m.expired ? <span className="text-muted-foreground">No agent can read this right now</span> : m.readers.length === 0 ? <span className="text-muted-foreground">No agent</span> : m.readers.length >= 20 ? <span>All agents{m.denied.length ? ` except ${m.denied.map(agentName).join(", ")}` : ""}</span> : (
          <span className="flex flex-wrap gap-1">{m.readers.map((r) => <Badge key={r} variant="muted">{agentName(r).replace(" AI", "")}</Badge>)}</span>
        )}
        {m.assigned.length > 0 && <span className="text-muted-foreground">· assigned to {m.assigned.map(agentName).join(", ")}</span>}
        {m.denied.length > 0 && m.readers.length < 20 && <span className="text-muted-foreground">· restricted for {m.denied.map(agentName).join(", ")}</span>}
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        {pending ? (
          ctx.canManage ? (
            <>
              <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate({ id: m.id, decision: "approve" }, { onSuccess: () => toast.success("Approved"), onError: fail })}><Check className="h-3.5 w-3.5" />{m.replaces ? "Approve change" : "Approve"}</Button>
              <Button size="sm" variant="outline" disabled={decide.isPending} onClick={() => setConfirm("reject")}><X className="h-3.5 w-3.5" />Reject</Button>
            </>
          ) : <span className="text-xs text-muted-foreground">Only the owner can approve suggestions.</span>
        ) : (
          <div className="flex items-center gap-1.5">
            <Switch aria-label={`${m.enabled ? "Disable" : "Enable"} ${m.title}`} checked={m.enabled} disabled={!m.canEdit || upd.isPending} onCheckedChange={(v) => upd.mutate({ id: m.id, patch: { enabled: v } }, { onSuccess: () => toast.success(v ? "Enabled" : "Disabled: agents will not use it"), onError: fail })} />
            <span className="text-xs text-muted-foreground">{m.enabled ? "Enabled" : "Disabled"}</span>
          </div>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-0.5">
          {!pending && !m.sensitive && <Button size="icon" variant="ghost" aria-label={m.pinned ? `Unpin ${m.title}` : `Pin ${m.title}`} disabled={!m.canEdit || upd.isPending} onClick={() => upd.mutate({ id: m.id, patch: { pinned: !m.pinned } }, { onError: fail })}>{m.pinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />}</Button>}
          {!pending && !m.sensitive && <Button size="icon" variant="ghost" aria-label={`Choose which agents can read ${m.title}`} disabled={!m.canEdit} onClick={() => setAccess(true)}><Eye className="h-4 w-4" /></Button>}
          {m.scope === "agent" && m.canEdit && !pending && <Button size="icon" variant="ghost" aria-label={`Share ${m.title} with all agents`} onClick={() => setConfirm("share")}><Share2 className="h-4 w-4" /></Button>}
          <Button size="icon" variant="ghost" aria-label={`History of ${m.title}`} onClick={() => setHistory(true)}><History className="h-4 w-4" /></Button>
          <Button size="icon" variant="ghost" aria-label={`Edit ${m.title}`} disabled={!m.canEdit} onClick={() => onEdit(m)}><Pencil className="h-4 w-4" /></Button>
          <Button size="icon" variant="ghost" aria-label={`Delete ${m.title}`} disabled={!m.canEdit} onClick={() => setConfirm("delete")}><Trash2 className="h-4 w-4" /></Button>
        </div>
      </div>
      {!m.canEdit && !pending && <p className="mt-1 text-xs text-muted-foreground">{m.pinned ? "Pinned by the owner: only the owner can change it." : m.sensitive ? "Only the owner can change this." : "Only its author or the owner can change this."}</p>}

      <ConfirmDialog open={confirm === "delete"} title="Delete this memory?" description={`“${m.title}” will be removed for every agent, along with its history. This cannot be undone.`} confirmLabel="Delete" pending={del.isPending} onCancel={() => setConfirm(null)} onConfirm={() => del.mutate(m.id, { onSuccess: () => { setConfirm(null); toast.success("Memory deleted"); }, onError: fail })} />
      <ConfirmDialog open={confirm === "reject"} title="Reject this suggestion?" description="It will be discarded and the agent will not use it." confirmLabel="Reject" pending={decide.isPending} onCancel={() => setConfirm(null)} onConfirm={() => decide.mutate({ id: m.id, decision: "reject" }, { onSuccess: () => { setConfirm(null); toast.info("Suggestion rejected"); }, onError: fail })} />
      <ConfirmDialog open={confirm === "share"} destructive={false} title="Share with all agents?" description={`“${m.title}” will move from ${m.agentId ? agentName(m.agentId) : "the agent"}'s private memory into shared business memory, where every agent that may read this kind of information can use it.`} confirmLabel="Share" pending={share.isPending} onCancel={() => setConfirm(null)} onConfirm={() => share.mutate(m.id, { onSuccess: () => { setConfirm(null); toast.success("Now shared business memory"); }, onError: fail })} />
      {history && <HistoryDialog brandId={ctx.brandId} m={m} canRestore={m.canEdit} onClose={() => setHistory(false)} />}
      {access && <AccessDialog ctx={ctx} m={m} onClose={() => setAccess(false)} />}
    </li>
  );
});

/* --------------------------------- add / edit ------------------------------- */

function AgentChips({ value, onChange, disabledIds = [], label }: { value: string[]; onChange: (v: string[]) => void; disabledIds?: string[]; label: string }) {
  return (
    <fieldset>
      <legend className="mb-1 text-xs text-muted-foreground">{label}</legend>
      <div className="flex max-h-32 flex-wrap gap-1 overflow-y-auto">
        {AGENT_CATALOG.map((a) => {
          const on = value.includes(a.id);
          const off = disabledIds.includes(a.id);
          return (
            <button key={a.id} type="button" aria-pressed={on} disabled={off} onClick={() => onChange(on ? value.filter((x) => x !== a.id) : [...value, a.id])} className={cn("rounded-full border px-2 py-0.5 text-xs transition-colors disabled:opacity-40", on ? "border-primary bg-primary/15" : "hover:bg-accent")}>
              {a.name.replace(" AI", "")}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

function MemoryEditor({ ctx, existing, defaultAgent, onClose }: { ctx: Ctx; existing: AgentMemoryDto | null; defaultAgent?: string; onClose: () => void }) {
  const create = useCreateMemory();
  const update = useUpdateMemory(ctx.brandId);
  const [title, setTitle] = useState(existing?.title ?? "");
  const [content, setContent] = useState(existing?.content ?? "");
  const [category, setCategory] = useState(existing?.category ?? "business_info");
  const [scope, setScope] = useState<MemoryScope>(existing?.scope ?? (defaultAgent ? "agent" : "business"));
  const [campaignId, setCampaignId] = useState(existing?.campaignId ?? "");
  const [agentId, setAgentId] = useState(existing?.agentId ?? defaultAgent ?? "");
  const [assigned, setAssigned] = useState<string[]>(existing?.assigned ?? []);
  const [denied, setDenied] = useState<string[]>(existing?.denied ?? []);
  const [pinned, setPinned] = useState(existing?.pinned ?? false);
  const [enabled, setEnabled] = useState(existing?.enabled ?? true);
  const [expires, setExpires] = useState(existing?.expiresAt ? existing.expiresAt.slice(0, 10) : "");
  const [key, setKey] = useState("");
  const [note, setNote] = useState("");
  const [similar, setSimilar] = useState(false);
  const meta = categoryMeta(category);
  const pending = create.isPending || update.isPending;
  const needsCampaign = scope === "campaign";
  const needsAgent = scope === "agent";
  const valid = title.trim() && content.trim() && (!needsCampaign || campaignId) && (!needsAgent || agentId) && (meta.kind !== "consented_contact" || existing || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(key));
  const fail = (e: unknown) => {
    const msg = errMsg(e);
    toast.error(msg);
    if (/similar|duplicate/i.test(msg)) setSimilar(true);
  };
  const expiresIso = expires ? new Date(`${expires}T23:59:59`).toISOString() : null;

  const submit = () => {
    if (existing) {
      update.mutate({ id: existing.id, patch: { title, content, category, scope, campaignId: needsCampaign ? campaignId : null, agentId: needsAgent ? agentId : null, assigned, denied, pinned, enabled, expiresAt: expiresIso, note: note || undefined } }, { onSuccess: () => { toast.success("Memory updated"); onClose(); }, onError: fail });
    } else {
      create.mutate({ brandId: ctx.brandId, title, content, category, scope, campaignId: needsCampaign ? campaignId : undefined, agentId: needsAgent ? agentId : undefined, assigned, denied, pinned, enabled, expiresAt: expiresIso, key: meta.kind === "consented_contact" ? key : undefined, allowSimilar: similar }, { onSuccess: (m) => { toast.success(m.status === "pending" ? "Saved: waiting for approval" : "Memory saved"); onClose(); }, onError: fail });
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{existing ? "Edit memory" : "Add memory"}</DialogTitle>
          <DialogDescription>Agents read this before they work, so they do not have to ask you again. Never put passwords or keys here.</DialogDescription>
        </DialogHeader>
        <form className="space-y-3 text-sm" onSubmit={(e) => { e.preventDefault(); if (valid) submit(); }}>
          <label className="block text-xs text-muted-foreground">Title
            <Input className="mt-1" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={160} required />
          </label>
          <label className="block text-xs text-muted-foreground">Content
            <Textarea className="mt-1" rows={5} value={content} onChange={(e) => setContent(e.target.value)} maxLength={6000} required />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs text-muted-foreground">Category
              <Select className="mt-1" value={category} onChange={(e) => setCategory(e.target.value)}>
                {MEMORY_CATEGORIES.filter((c) => (ctx.canManage || !c.sensitive) && (!existing || !!c.sensitive === !!meta.sensitive)).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </Select>
            </label>
            <label className="block text-xs text-muted-foreground">Level
              <Select className="mt-1" value={scope} disabled={!!meta.sensitive} onChange={(e) => setScope(e.target.value as MemoryScope)}>
                {MEMORY_SCOPES.filter((s) => s !== "session").map((s) => <option key={s} value={s}>{SCOPE_LABELS[s].label}: {SCOPE_LABELS[s].blurb}</option>)}
              </Select>
            </label>
          </div>
          {meta.kind === "consented_contact" && !existing && (
            <label className="block text-xs text-muted-foreground">Email address (they must have opted in)
              <Input className="mt-1" type="email" value={key} onChange={(e) => setKey(e.target.value)} required />
            </label>
          )}
          {meta.sensitive && <p className="rounded border border-dashed p-2 text-xs text-muted-foreground">Contacts and lead lists are visible to the owner only and are never put into agent prompts. MailFlow and Prospect read them directly.</p>}
          {needsCampaign && (
            <label className="block text-xs text-muted-foreground">Campaign
              <Select className="mt-1" value={campaignId} onChange={(e) => setCampaignId(e.target.value)} required>
                <option value="">Choose a campaign</option>
                {ctx.campaigns.map((c) => <option key={c.id} value={c.id}>{c.objective.slice(0, 70)}</option>)}
              </Select>
            </label>
          )}
          {needsAgent && (
            <label className="block text-xs text-muted-foreground">Agent that owns this memory
              <Select className="mt-1" value={agentId} onChange={(e) => setAgentId(e.target.value)} required>
                <option value="">Choose an agent</option>
                {AGENT_CATALOG.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </Select>
            </label>
          )}
          {!meta.sensitive && (
            <>
              <AgentChips label={scope === "agent" ? "Also share with these agents (optional)" : "Make this available to only these agents (leave empty for every agent that may read this kind of memory)"} value={assigned} onChange={setAssigned} />
              <AgentChips label="Never show to these agents" value={denied} onChange={setDenied} />
            </>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs text-muted-foreground">Expires on (optional)
              <Input className="mt-1" type="date" value={expires} onChange={(e) => setExpires(e.target.value)} min={new Date().toISOString().slice(0, 10)} />
            </label>
            <div className="flex flex-col justify-end gap-2 text-xs text-muted-foreground">
              <label className="flex items-center justify-between gap-2">Pin (agents must follow it; only the owner can change it)<Switch aria-label="Pin" checked={pinned} disabled={!ctx.canManage || !!meta.sensitive} onCheckedChange={setPinned} /></label>
              <label className="flex items-center justify-between gap-2">Enabled<Switch aria-label="Enabled" checked={enabled} onCheckedChange={setEnabled} /></label>
            </div>
          </div>
          {existing && <label className="block text-xs text-muted-foreground">Why are you changing it? (optional, kept in the history)<Input className="mt-1" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></label>}
          {similar && !existing && <p className="rounded border border-amber-500/50 p-2 text-xs">A very similar memory exists. Saving again will keep both.</p>}
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={pending}>Cancel</Button>
            <Button type="submit" size="sm" disabled={!valid || pending}>{existing ? "Save changes" : similar ? "Save anyway" : "Save memory"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------- access (assign / restrict) ----------------------- */

function AccessDialog({ ctx, m, onClose }: { ctx: Ctx; m: AgentMemoryDto; onClose: () => void }) {
  const upd = useUpdateMemory(ctx.brandId);
  const [assigned, setAssigned] = useState(m.assigned);
  const [denied, setDenied] = useState(m.denied);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Who can use this memory</DialogTitle>
          <DialogDescription>“{m.title}”. Restricted agents never see it, even through saved answers.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <AgentChips label="Assign to specific agents (empty = every agent that may read this kind of memory)" value={assigned} onChange={(v) => { setAssigned(v); setDenied(denied.filter((d) => !v.includes(d))); }} />
          <AgentChips label="Restrict these agents" value={denied} onChange={(v) => { setDenied(v); setAssigned(assigned.filter((a) => !v.includes(a))); }} />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={onClose}>Cancel</Button>
            <Button size="sm" disabled={upd.isPending} onClick={() => upd.mutate({ id: m.id, patch: { assigned, denied } }, { onSuccess: () => { toast.success("Access updated"); onClose(); }, onError: (e) => toast.error(errMsg(e)) })}>Save access</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* --------------------------------- history ---------------------------------- */

function HistoryDialog({ brandId, m, canRestore, onClose }: { brandId: string; m: AgentMemoryDto; canRestore: boolean; onClose: () => void }) {
  const q = useMemoryVersions(brandId, m.id);
  const restore = useRestoreVersion(brandId);
  const [pick, setPick] = useState<number | null>(null);
  const items = q.data?.items ?? [];
  const target = items.find((v) => v.version === pick);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>History</DialogTitle>
          <DialogDescription>Every change to “{m.title}”, newest first.</DialogDescription>
        </DialogHeader>
        {q.isLoading ? <Skeleton className="h-24 w-full" /> : q.error ? <p className="text-sm text-destructive">{errMsg(q.error)}</p> : (
          <ol className="space-y-2">
            {items.map((v) => (
              <li key={v.id} className="rounded-md border p-2 text-sm">
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <Badge variant="muted">Version {v.version}</Badge>
                  <span className="capitalize">{v.changeType.replace("_", " ")}</span>
                  <span>by {v.changedBy}</span>
                  <span className="ml-auto">{when(v.createdAt)}</span>
                </div>
                {v.note && <p className="mt-1 text-xs italic text-muted-foreground">{v.note}</p>}
                <p className="mt-1 font-medium">{v.title}</p>
                <p className="line-clamp-4 whitespace-pre-line text-muted-foreground">{v.content}</p>
                {canRestore && v.version !== m.version && <Button className="mt-1.5" size="sm" variant="outline" onClick={() => setPick(v.version)}>Restore this version</Button>}
              </li>
            ))}
            {items.length === 0 && <li className="text-sm text-muted-foreground">No history yet.</li>}
          </ol>
        )}
      </DialogContent>
      <ConfirmDialog open={!!target} destructive={false} title={`Restore version ${pick}?`} description="The memory goes back to that wording. The current text stays in the history, so you can undo this." confirmLabel="Restore" pending={restore.isPending} onCancel={() => setPick(null)} onConfirm={() => restore.mutate({ id: m.id, version: pick! }, { onSuccess: () => { toast.success("Version restored"); setPick(null); onClose(); }, onError: (e) => toast.error(errMsg(e)) })} />
    </Dialog>
  );
}

/* -------------------------------- import / clear ---------------------------- */

function ImportDialog({ brandId, onClose }: { brandId: string; onClose: () => void }) {
  const imp = useImportMemories();
  const file = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<any[] | null>(null);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const onFile = async (f: File | undefined) => {
    setError("");
    setItems(null);
    if (!f) return;
    setName(f.name);
    if (f.size > 2_000_000) return setError("That file is too large (2 MB max).");
    try {
      const data = JSON.parse(await f.text()) as { format?: string; items?: unknown };
      if (data.format !== MEMORY_EXPORT_FORMAT || !Array.isArray(data.items) || data.items.length === 0) return setError("This is not a memory export from this app.");
      if (data.items.length > 300) return setError("Import at most 300 memories at a time.");
      setItems(data.items);
    } catch {
      setError("The file is not valid JSON.");
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !imp.isPending && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Import memory</DialogTitle>
          <DialogDescription>Use a file exported from Memory. Contacts, lead lists, campaign and session memory are not imported. Duplicates are skipped.</DialogDescription>
        </DialogHeader>
        <input ref={file} type="file" accept="application/json,.json" aria-label="Memory export file" className="block w-full text-sm" onChange={(e) => void onFile(e.target.files?.[0])} />
        {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
        {items && <p className="mt-2 text-sm">{items.length} memories found in {name}.</p>}
        <div className="mt-4 flex justify-end gap-2">
          <Button size="sm" variant="outline" onClick={onClose} disabled={imp.isPending}>Cancel</Button>
          <Button size="sm" disabled={!items || imp.isPending} onClick={() => imp.mutate({ brandId, items: items! as any }, { onSuccess: (r) => { toast.success(`Imported ${r.created}${r.duplicates ? `, ${r.duplicates} duplicates skipped` : ""}${r.skipped ? `, ${r.skipped} not imported` : ""}`); onClose(); }, onError: (e) => toast.error(errMsg(e)) })}>Import</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ClearDialog({ brandId, onClose }: { brandId: string; onClose: () => void }) {
  const clear = useClearMemories();
  const [category, setCategory] = useState("");
  const [scope, setScope] = useState("");
  const [own, setOwn] = useState(false);
  const [count, setCount] = useState<number | null>(null);
  const body = useMemo(() => ({ brandId, ...(category ? { category } : {}), ...(scope ? { scope: scope as MemoryScope } : {}), includeUserWritten: own }), [brandId, category, scope, own]);
  const ready = !!category || !!scope;
  const preview = () => clear.mutate({ ...body, confirm: false }, { onSuccess: (r) => setCount(r.count), onError: (e) => toast.error(errMsg(e)) });
  const reset = <T,>(set: (v: T) => void) => (v: T) => { set(v); setCount(null); };
  return (
    <Dialog open onOpenChange={(o) => !o && !clear.isPending && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Clear memory</DialogTitle>
          <DialogDescription>Remove agent-made memory by category or level. Pinned memories and your own entries are kept unless you include them.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <label className="block text-xs text-muted-foreground">Category
            <Select className="mt-1" value={category} onChange={(e) => reset(setCategory)(e.target.value)}>
              <option value="">Any category</option>
              {MEMORY_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </Select>
          </label>
          <label className="block text-xs text-muted-foreground">Level
            <Select className="mt-1" value={scope} onChange={(e) => reset(setScope)(e.target.value)}>
              <option value="">Any level</option>
              {MEMORY_SCOPES.map((s) => <option key={s} value={s}>{SCOPE_LABELS[s].label}</option>)}
            </Select>
          </label>
          <label className="flex items-center justify-between gap-3 text-xs text-muted-foreground">Also delete memories written by you or imported<Switch aria-label="Include my own memories" checked={own} onCheckedChange={reset(setOwn)} /></label>
          {!ready && <p className="text-xs text-muted-foreground">Choose a category or a level first.</p>}
          {count !== null && <p role="status" className="rounded border border-amber-500/50 p-2">{count === 0 ? "Nothing matches." : `${count} memor${count === 1 ? "y" : "ies"} will be permanently deleted.`}</p>}
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Button size="sm" variant="outline" onClick={onClose} disabled={clear.isPending}>Cancel</Button>
          {count === null ? (
            <Button size="sm" disabled={!ready || clear.isPending} onClick={preview}>See what would be deleted</Button>
          ) : (
            <Button size="sm" variant="destructive" disabled={count === 0 || clear.isPending} onClick={() => clear.mutate({ ...body, confirm: true }, { onSuccess: (r) => { toast.success(`${r.count} deleted`); onClose(); }, onError: (e) => toast.error(errMsg(e)) })}>Delete {count}</Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* ----------------------------- reset one agent ------------------------------ */

/** "Reset this agent's memory": wipes only its private notes, with a count first. */
export function ResetAgentMemory({ brandId, agentId }: { brandId: string; agentId: string }) {
  const reset = useResetAgentMemory(brandId);
  const [count, setCount] = useState<number | null>(null);
  return (
    <>
      <Button size="sm" variant="outline" disabled={reset.isPending} onClick={() => reset.mutate({ agentId, confirm: false }, { onSuccess: (r) => setCount(r.count), onError: (e) => toast.error(errMsg(e)) })}><Eraser className="h-4 w-4" />Reset {agentName(agentId).replace(" AI", "")}&apos;s memory</Button>
      <ConfirmDialog open={count !== null} title="Reset this agent's memory?" description={count === 0 ? "This agent has no private memory to remove." : `${count} private memor${count === 1 ? "y" : "ies"} of ${agentName(agentId)} will be deleted. Shared business memory and other agents are not affected.`} confirmLabel="Reset" disabled={count === 0} pending={reset.isPending} onCancel={() => setCount(null)} onConfirm={() => reset.mutate({ agentId, confirm: true }, { onSuccess: (r) => { toast.success(`${r.count} removed`); setCount(null); }, onError: (e) => toast.error(errMsg(e)) })} />
    </>
  );
}
