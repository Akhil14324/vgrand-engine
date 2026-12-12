"use client";

import { useEffect, useState } from "react";
import { ArrowRight, Brain, Loader2 } from "lucide-react";
import { MEMORY_MODES, MEMORY_MODE_LABELS, type AgentConfigEntry, type AgentProfileDto, type AgentStateDto, type AgentsOverviewDto, type TaskDto } from "@catgpt/types";
import { cn } from "@/lib/utils";
import { useAgentProfile, useMemoryUsed, useResetProfile, useSaveProfile } from "@/lib/agent-memory-hooks";
import { useAssignTask, useMessages, useTasks, useUpdateSettings } from "@/lib/agents-hooks";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { ConfirmDialog } from "./confirm-dialog";
import { MemoryManager, ResetAgentMemory } from "./memory-manager";
import { StatusDot, agentName, errMsg, money } from "./agents-panels";

const List = ({ title, items, empty }: { title: string; items: string[]; empty?: string }) => (
  <div>
    <h3 className="mb-1 text-sm font-medium">{title}</h3>
    {items.length ? <ul className="list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">{items.map((i) => <li key={i}>{i}</li>)}</ul> : <p className="text-xs text-muted-foreground">{empty ?? "None"}</p>}
  </div>
);

/**
 * One agent: purpose and instructions the owner can edit, what it can do, its
 * own memory, the shared memory as it sees it, who it works with, what it did,
 * and its settings (on/off, memory permissions).
 */
export function AgentDetail({ a, data, brandId, onClose }: { a: AgentStateDto; data: AgentsOverviewDto; brandId: string; onClose: () => void }) {
  const [tab, setTab] = useState("overview");
  const profile = useAgentProfile(brandId, a.id);
  const can = data.settings.canManage;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="h-[92dvh] w-[calc(100%-1rem)] max-w-4xl overflow-y-auto p-3 sm:p-5">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2 pr-6">{a.name}<StatusDot status={a.status} /></DialogTitle>
          <DialogDescription>{profile.data?.purpose ?? a.purpose}</DialogDescription>
        </DialogHeader>
        <Tabs value={tab} onValueChange={setTab}>
          <div className="-mx-1 overflow-x-auto px-1">
            <TabsList className="flex w-max gap-1">
              {([["overview", "Overview"], ["purpose", "Purpose & Instructions"], ["capabilities", "Capabilities"], ["individual", "Individual Memory"], ["shared", "Shared Memory"], ["connected", "Connected Agents"], ["activity", "Activity History"], ["settings", "Settings"]] as const).map(([id, label]) => (
                <TabsTrigger key={id} value={id}>{label}</TabsTrigger>
              ))}
            </TabsList>
          </div>
          <div className="mt-4">
            <TabsContent value="overview"><Overview a={a} data={data} brandId={brandId} profile={profile.data} /></TabsContent>
            <TabsContent value="purpose">{profile.data ? <PurposeEditor key={JSON.stringify(profile.data.overrides)} a={a} p={profile.data} brandId={brandId} can={can} /> : <Skeleton className="h-48 w-full" />}</TabsContent>
            <TabsContent value="capabilities"><Capabilities a={a} p={profile.data} /></TabsContent>
            <TabsContent value="individual">
              <div className="space-y-3">
                <p className="text-sm text-muted-foreground">What {a.name} keeps for itself: its own notes and learning. Other agents cannot read it unless you share it. Use Share on a memory to turn it into shared business memory.</p>
                {can && <ResetAgentMemory brandId={brandId} agentId={a.id} />}
                <MemoryManager brandId={brandId} canManage={can} campaigns={data.campaigns} agentFocus={{ agentId: a.id, view: "individual" }} />
              </div>
            </TabsContent>
            <TabsContent value="shared">
              <div className="space-y-3">
                <p className="text-sm text-muted-foreground">Shared memory of this business. Each card says whether {a.name} can read it.</p>
                <MemoryManager brandId={brandId} canManage={can} campaigns={data.campaigns} agentFocus={{ agentId: a.id, view: "shared" }} />
              </div>
            </TabsContent>
            <TabsContent value="connected"><Connected a={a} p={profile.data} data={data} brandId={brandId} can={can} /></TabsContent>
            <TabsContent value="activity"><ActivityHistory a={a} brandId={brandId} /></TabsContent>
            <TabsContent value="settings">{profile.data ? <AgentSettings a={a} p={profile.data} data={data} brandId={brandId} can={can} /> : <Skeleton className="h-48 w-full" />}</TabsContent>
          </div>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

/* --------------------------------- overview --------------------------------- */

function Overview({ a, data, brandId, profile }: { a: AgentStateDto; data: AgentsOverviewDto; brandId: string; profile?: AgentProfileDto }) {
  const assign = useAssignTask(brandId);
  const [task, setTask] = useState("");
  return (
    <div className="space-y-4 text-sm">
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Tasks done" value={String(a.tasksDone)} />
        <Stat label="Failed" value={String(a.tasksFailed)} />
        <Stat label="AI cost" value={a.costUsd > 0 ? money(a.costUsd) : "—"} />
      </div>
      {a.currentTask && <p className="rounded-md border p-2 text-xs">Working on: {a.currentTask.title}</p>}
      <List title="Responsibilities" items={profile?.responsibilities ?? a.responsibilities} />
      <section className="space-y-2">
        <h3 className="font-medium">Give {a.name} a task</h3>
        <Textarea rows={2} value={task} onChange={(e) => setTask(e.target.value)} placeholder={`Tell ${a.name} what to do`} maxLength={2000} disabled={!a.enabled} />
        <Button size="sm" disabled={task.trim().length < 3 || assign.isPending || !a.enabled} onClick={() => assign.mutate({ agentId: a.id, instruction: task }, { onSuccess: () => { setTask(""); toast.success(`${a.name} is on it`); }, onError: (e) => toast.error(errMsg(e)) })}>Assign</Button>
        {!a.enabled && <p className="text-xs text-muted-foreground">{a.name} is switched off. {data.settings.canManage ? "Turn it on in Settings." : "Ask the owner to turn it on."}</p>}
      </section>
    </div>
  );
}

const Stat = ({ label, value }: { label: string; value: string }) => (
  <div className="rounded-md border p-2.5"><div className="text-xs text-muted-foreground">{label}</div><div className="text-lg font-medium">{value}</div></div>
);

/* ------------------------------ purpose and prompt -------------------------- */

function PurposeEditor({ a, p, brandId, can }: { a: AgentStateDto; p: AgentProfileDto; brandId: string; can: boolean }) {
  const save = useSaveProfile(brandId, a.id);
  const reset = useResetProfile(brandId, a.id);
  const cfg = p.overrides;
  const [purpose, setPurpose] = useState(p.purpose);
  const [resp, setResp] = useState(p.responsibilities.join("\n"));
  const [system, setSystem] = useState(p.systemPrompt);
  const [limits, setLimits] = useState(p.limitations);
  const [logic, setLogic] = useState(p.decisionLogic);
  const [behavior, setBehavior] = useState(p.behavior);
  const [instr, setInstr] = useState(cfg.instructions ?? "");
  const [confirmReset, setConfirmReset] = useState(false);
  const customised = !!(cfg.purpose || cfg.responsibilities?.length || cfg.systemPrompt || cfg.limitations || cfg.decisionLogic || cfg.behavior);
  // Only send what differs from the built-in text, so "reset to default" stays meaningful.
  const diff = (v: string, def: string) => (v.trim() === def.trim() ? "" : v.trim());
  const respList = resp.split("\n").map((s) => s.trim()).filter(Boolean);
  const same = (x: string[], y: string[]) => x.length === y.length && x.every((v, i) => v === y[i]);
  const onSave = () => {
    const patch: AgentConfigEntry = {
      purpose: diff(purpose, p.defaults.purpose),
      responsibilities: same(respList, p.defaults.responsibilities) ? [] : respList,
      systemPrompt: diff(system, p.defaults.systemPrompt),
      limitations: diff(limits, p.defaults.limitations),
      decisionLogic: diff(logic, p.defaults.decisionLogic),
      behavior: behavior.trim(),
      instructions: instr.trim(),
    };
    save.mutate(patch, { onSuccess: () => toast.success(`${a.name}'s instructions saved. They apply to its next task.`), onError: (e) => toast.error(errMsg(e)) });
  };
  return (
    <div className="space-y-3 text-sm">
      {!can && <p className="rounded-md border p-2 text-xs text-muted-foreground">Only the business owner can change an agent&apos;s purpose and instructions.</p>}
      <Field label="Purpose" hint="What this agent exists to do. Keep it distinct from other agents.">
        <Textarea rows={2} value={purpose} disabled={!can} onChange={(e) => setPurpose(e.target.value)} maxLength={600} />
      </Field>
      <Field label="Responsibilities (one per line)">
        <Textarea rows={4} value={resp} disabled={!can} onChange={(e) => setResp(e.target.value)} />
      </Field>
      <Field label="Standing instructions" hint="Rules you want it to always follow, e.g. “Write in friendly Hinglish. Never mention competitors.”">
        <Textarea rows={3} value={instr} disabled={!can || a.tier === "none"} onChange={(e) => setInstr(e.target.value)} maxLength={1500} />
      </Field>
      <Field label="Behavior" hint="Tone and working style.">
        <Textarea rows={2} value={behavior} disabled={!can || a.tier === "none"} onChange={(e) => setBehavior(e.target.value)} maxLength={800} />
      </Field>
      <details className="rounded-md border p-2">
        <summary className="cursor-pointer text-xs text-lavd">Advanced: system prompt, limitations, decision logic</summary>
        <div className="mt-2 space-y-3">
          <Field label="System prompt"><Textarea rows={5} value={system} disabled={!can || a.tier === "none"} onChange={(e) => setSystem(e.target.value)} maxLength={3000} /></Field>
          <Field label="Limitations (what it must not do or leave to others)"><Textarea rows={3} value={limits} disabled={!can} onChange={(e) => setLimits(e.target.value)} maxLength={800} /></Field>
          <Field label="Decision logic (when to act, ask or hand over)"><Textarea rows={3} value={logic} disabled={!can} onChange={(e) => setLogic(e.target.value)} maxLength={1200} /></Field>
        </div>
      </details>
      {a.tier === "none" && <p className="text-xs text-muted-foreground">{a.name} runs on fixed code, not a language model, so prompts and behavior do not change what it does. Purpose and responsibilities are descriptions shown to the team.</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <List title="It takes in" items={p.inputs} />
        <List title="It hands on" items={p.outputs} />
      </div>
      {can && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={save.isPending || !purpose.trim() || respList.length === 0} onClick={onSave}>{save.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}Save</Button>
          {customised && <Button size="sm" variant="outline" disabled={reset.isPending} onClick={() => setConfirmReset(true)}>Reset to default</Button>}
        </div>
      )}
      <ConfirmDialog open={confirmReset} title="Reset to the built-in definition?" description={`Your edits to ${a.name}'s purpose, responsibilities, prompt, limitations, decision logic and behavior are removed. Standing instructions and memory permissions are kept.`} confirmLabel="Reset" pending={reset.isPending} onCancel={() => setConfirmReset(false)} onConfirm={() => reset.mutate(undefined, { onSuccess: () => { setConfirmReset(false); toast.success("Back to the default definition"); }, onError: (e) => toast.error(errMsg(e)) })} />
    </div>
  );
}

const Field = ({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) => (
  <label className="block text-xs text-muted-foreground">
    <span className="font-medium text-foreground">{label}</span>
    {hint && <span className="block">{hint}</span>}
    <span className="mt-1 block">{children}</span>
  </label>
);

/* ------------------------------- capabilities ------------------------------- */

function Capabilities({ a, p }: { a: AgentStateDto; p?: AgentProfileDto }) {
  return (
    <div className="grid gap-4 text-sm sm:grid-cols-2">
      <List title="Capabilities" items={a.capabilities} />
      <List title="Tools" items={a.tools} />
      <List title="External actions" items={a.actions.map((x) => `${x} (always needs approval unless you pre-authorized it)`)} empty="None. It cannot publish, spend or email on its own." />
      <List title="Model" items={[a.tier === "none" ? "No language model: deterministic code" : `${a.tier} model, up to ${a.maxOutputTokens} output tokens per call`]} />
      <List title="Limitations" items={p ? [p.limitations] : []} />
      <List title="How it decides" items={p ? [p.decisionLogic] : []} />
      <List title="Reads from memory" items={a.reads} />
      <List title="Writes to memory" items={a.writes} empty="Nothing" />
    </div>
  );
}

/* --------------------------- connected agents ------------------------------- */

function Connected({ a, p, data, brandId, can }: { a: AgentStateDto; p?: AgentProfileDto; data: AgentsOverviewDto; brandId: string; can: boolean }) {
  const save = useSaveProfile(brandId, a.id);
  const msgs = useMessages(brandId, a.id);
  const rows = msgs.data?.pages.flatMap((x) => x.items) ?? [];
  const disabled = data.settings.disabledAgents;
  const asks = p?.canRequest ?? a.canRequest;
  const chip = (id: string) => <Badge key={id} variant="muted" className={disabled.includes(id) ? "line-through" : ""}>{agentName(id).replace(" AI", "")}</Badge>;
  const toggle = (id: string) => {
    const next = asks.includes(id) ? asks.filter((x) => x !== id) : [...asks, id];
    if (next.length === 0) return toast.info("Keep at least one agent, or leave the list as it is.");
    save.mutate({ canRequest: next }, { onError: (e) => toast.error(errMsg(e)) });
  };
  return (
    <div className="space-y-4 text-sm">
      <div className="grid gap-4 sm:grid-cols-2">
        <section><h3 className="mb-1 font-medium">Works after</h3><div className="flex flex-wrap gap-1">{a.after.length ? a.after.map(chip) : <span className="text-xs text-muted-foreground">Starts a workflow</span>}</div></section>
        <section><h3 className="mb-1 font-medium">Its output is used by</h3><div className="flex flex-wrap gap-1">{p?.usedBy.length ? p.usedBy.map(chip) : <span className="text-xs text-muted-foreground">Nobody directly</span>}</div></section>
      </div>
      <section>
        <h3 className="mb-1 font-medium">May ask for information</h3>
        <p className="mb-2 text-xs text-muted-foreground">{can ? "Choose which agents this one may ask. It asks only when it cannot continue without something that agent owns." : "Set by the owner."}</p>
        <div className="flex flex-wrap gap-1.5">
          {data.agents.filter((x) => x.id !== a.id).map((x) => {
            const on = asks.includes(x.id);
            return (
              <button key={x.id} type="button" aria-pressed={on} disabled={!can || save.isPending} onClick={() => toggle(x.id)} className={cn("rounded-full border px-2.5 py-0.5 text-xs transition-colors disabled:opacity-60", on ? "border-primary bg-primary/15" : "hover:bg-accent", !x.enabled && "line-through opacity-60")}>
                {x.name.replace(" AI", "")}
              </button>
            );
          })}
        </div>
        {asks.length === 0 && <p className="mt-1 text-xs text-muted-foreground">Asks no other agent.</p>}
      </section>
      <section>
        <h3 className="mb-1 font-medium">Recent conversations</h3>
        <ul className="space-y-1.5">
          {rows.slice(0, 20).map((m) => (
            <li key={m.id} className="rounded-md border p-2 text-xs">
              <div className="flex flex-wrap items-center gap-1 text-muted-foreground"><span className="font-medium text-foreground">{agentName(m.from)}</span><ArrowRight className="h-3 w-3" aria-hidden /><span className="font-medium text-foreground">{agentName(m.to)}</span><Badge variant="muted">{m.kind}</Badge><span className="ml-auto">{new Date(m.createdAt).toLocaleString()}</span></div>
              <p className="mt-0.5">{m.subject}</p>
            </li>
          ))}
          {rows.length === 0 && !msgs.isLoading && <li className="text-xs text-muted-foreground">No conversations with other agents yet.</li>}
        </ul>
        {msgs.hasNextPage && <Button size="sm" variant="ghost" onClick={() => void msgs.fetchNextPage()}>Load more</Button>}
      </section>
    </div>
  );
}

/* --------------------------------- activity --------------------------------- */

function ActivityHistory({ a, brandId }: { a: AgentStateDto; brandId: string }) {
  const tasks = useTasks(brandId, a.id);
  const rows = tasks.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div className="space-y-2 text-sm">
      {rows.map((t) => <ActivityRow key={t.id} t={t} brandId={brandId} />)}
      {rows.length === 0 && !tasks.isLoading && <p className="text-sm text-muted-foreground">{a.name} has not done any task yet.</p>}
      {tasks.hasNextPage && <Button size="sm" variant="ghost" onClick={() => void tasks.fetchNextPage()}>Load more</Button>}
    </div>
  );
}

function ActivityRow({ t, brandId }: { t: TaskDto; brandId: string }) {
  const [open, setOpen] = useState(false);
  const used = useMemoryUsed(brandId, t.id, open && t.memoryUsed > 0);
  return (
    <div className="rounded-md border p-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <StatusDot status={t.status} />
        <span className="min-w-0 flex-1 truncate font-medium">{t.title}</span>
        {t.memoryUsed > 0 && <button type="button" className="inline-flex items-center gap-1 text-xs text-lavd underline" onClick={() => setOpen((o) => !o)}><Brain className="h-3.5 w-3.5" />Used {t.memoryUsed} {t.memoryUsed === 1 ? "memory" : "memories"}</button>}
        <span className="text-xs text-muted-foreground">{new Date(t.createdAt).toLocaleDateString()}</span>
      </div>
      {t.summary && <p className="mt-0.5 text-xs text-muted-foreground">{t.summary}</p>}
      {open && (
        <ul className="mt-1.5 space-y-0.5 border-t pt-1.5 text-xs">
          {used.isLoading ? <li>Loading…</li> : (used.data?.items ?? []).map((u) => <li key={u.id}>• {u.title} <span className="text-muted-foreground">({u.category.replace("_", " ")})</span></li>)}
          {!used.isLoading && (used.data?.items.length ?? 0) === 0 && <li className="text-muted-foreground">Those memories have since been deleted or changed.</li>}
        </ul>
      )}
    </div>
  );
}

/* --------------------------------- settings --------------------------------- */

function AgentSettings({ a, p, data, brandId, can }: { a: AgentStateDto; p: AgentProfileDto; data: AgentsOverviewDto; brandId: string; can: boolean }) {
  const upd = useUpdateSettings(brandId);
  const save = useSaveProfile(brandId, a.id);
  const cfg = data.settings.agentConfig[a.id] ?? {};
  const [maxTokens, setMaxTokens] = useState(String(cfg.maxTokens ?? a.maxOutputTokens));
  useEffect(() => setMaxTokens(String(cfg.maxTokens ?? a.maxOutputTokens)), [cfg.maxTokens, a.maxOutputTokens]);
  const m = p.memory;
  const setMem = (memory: NonNullable<AgentConfigEntry["memory"]>) => save.mutate({ memory }, { onSuccess: () => toast.success("Memory permissions saved"), onError: (e) => toast.error(errMsg(e)) });
  const perm = (key: "canRead" | "canCreate" | "canUpdate" | "canShare", label: string, hint: string) => (
    <div className="flex items-center justify-between gap-3 border-b py-2">
      <div><div className="font-medium">{label}</div><div className="text-xs text-muted-foreground">{hint}</div></div>
      <Switch aria-label={label} checked={m[key]} disabled={!can || save.isPending} onCheckedChange={(v) => setMem({ [key]: v })} />
    </div>
  );
  return (
    <div className="space-y-4 text-sm">
      {!can && <p className="rounded-md border p-2 text-xs text-muted-foreground">Only the business owner can change these settings.</p>}
      <div className="flex items-center justify-between gap-3 border-b pb-2">
        <div><div className="font-medium">{a.name} is {a.enabled ? "on" : "off"}</div><div className="text-xs text-muted-foreground">{a.core ? "Core agents cannot be switched off." : "Off: it is skipped in campaigns and cannot be asked."}</div></div>
        <Switch aria-label={`${a.enabled ? "Disable" : "Enable"} ${a.name}`} checked={a.enabled} disabled={a.core || !can} onCheckedChange={(on) => upd.mutate({ disabledAgents: on ? data.settings.disabledAgents.filter((d) => d !== a.id) : [...data.settings.disabledAgents, a.id] }, { onError: (e) => toast.error(errMsg(e)) })} />
      </div>
      <section>
        <h3 className="mb-1 font-medium">Memory</h3>
        <label className="block text-xs text-muted-foreground">Memory mode for this agent
          <Select className="mt-1 max-w-xs" value={m.inherited ? "inherit" : m.mode} disabled={!can || save.isPending} onChange={(e) => setMem({ mode: e.target.value as any })}>
            <option value="inherit">Same as the business ({MEMORY_MODE_LABELS[data.settings.memoryMode].label})</option>
            {MEMORY_MODES.map((x) => <option key={x} value={x}>{MEMORY_MODE_LABELS[x].label}: {MEMORY_MODE_LABELS[x].blurb}</option>)}
          </Select>
        </label>
        {perm("canRead", "Read memory", "Use shared and its own memory before working.")}
        {perm("canCreate", "Create memory", "Save what it learns (subject to the mode).")}
        {perm("canUpdate", "Update memory", "Refine memories it wrote. It can never overwrite what you wrote; it proposes a change instead.")}
        {perm("canShare", "Share memory", "Write to shared business memory. Off: everything it learns stays in its own memory.")}
        <label className="mt-2 block text-xs text-muted-foreground">Memory text per task for this agent (tokens)
          <Input className="mt-1 w-28" inputMode="numeric" disabled={!can} defaultValue={m.maxContextTokens} key={m.maxContextTokens} onBlur={(e) => { const n = Math.max(100, Math.min(4000, Math.round(Number(e.target.value) || m.maxContextTokens))); if (n !== m.maxContextTokens) setMem({ maxContextTokens: n }); }} />
        </label>
      </section>
      {a.tier !== "none" && (
        <label className="block text-xs text-muted-foreground">Max output tokens per call (cost cap)
          <div className="mt-1 flex gap-2">
            <Input className="w-28" inputMode="numeric" disabled={!can} value={maxTokens} onChange={(e) => setMaxTokens(e.target.value)} />
            <Button size="sm" variant="outline" disabled={!can || save.isPending} onClick={() => save.mutate({ maxTokens: Math.max(200, Math.min(6000, Number(maxTokens) || a.maxOutputTokens)) }, { onSuccess: () => toast.success("Saved"), onError: (e) => toast.error(errMsg(e)) })}>Save</Button>
          </div>
        </label>
      )}
    </div>
  );
}
