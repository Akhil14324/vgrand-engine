"use client";

import { NotificationBell } from "@/components/notifications/notification-bell";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, BarChart3, Copy, FileSpreadsheet, Grid3x3, Globe, Instagram, Kanban, LayoutList, MoreHorizontal, Plus, Settings2, Sparkles, Table2, Upload, Users } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { CRM_SOURCES, CRM_STAGES, followUpDue, type CrmCategory, type CrmLeadDto } from "@catgpt/types";
import { RequireAuth } from "@/components/require-auth";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toaster";
import { localDay, useCrmLeads, useExportLeadsXlsx, type CrmFilters } from "@/lib/crm-hooks";
import { useBrands } from "@/lib/hooks";
import { cn } from "@/lib/utils";
import { LeadDetail } from "./lead-detail";
import { LeadTable } from "./lead-table";
import { AddLeadCard, ImportLeadsCard, InstagramCard } from "./lead-forms";
import { SiteVisits } from "./site-visits";
import { WebsiteCard } from "./website-card";
import { SheetsView } from "./sheets/sheets-view";
import { AnalyticsView } from "./analytics-view";
import { AssistantPanel } from "./assistant-panel";
import { TemperatureChip } from "./colors";
import { DuplicatesDialog } from "./duplicates-dialog";
import { PipelineView } from "./pipeline-view";
import { CrmSettingsDialog } from "./settings/crm-settings-dialog";
import { SOURCE_LABEL, STAGE_LABEL, dayLabel, errText, leadName } from "./labels";

const NO_FILTERS: CrmFilters = { stage: "", source: "", owner: "", q: "", due: "", temperature: "", pipelineId: "", page: 1 };
const PAGE_SIZE = 100;
const VIEW_KEY = "crm-view";
type View = "list" | "table";
const savedView = (): View => {
  try {
    return localStorage.getItem(VIEW_KEY) === "table" ? "table" : "list";
  } catch {
    return "list";
  }
};

/** Interfaces over the same leads: the CRM View, the spreadsheet-style Sheets View, the Pipeline board and Analytics. */
type Mode = "crm" | "sheets" | "pipeline" | "analytics";
const MODES: Mode[] = ["crm", "sheets", "pipeline", "analytics"];
const isMode = (m: string | null): m is Mode => !!m && (MODES as string[]).includes(m);
const MODE_KEY = "crm-mode";
const savedMode = (): Mode => {
  try {
    const m = localStorage.getItem(MODE_KEY);
    return isMode(m) ? m : "crm";
  } catch {
    return "crm";
  }
};
const MODE_TAB: Record<Mode, [string, string, React.ComponentType<{ className?: string }>]> = {
  crm: ["CRM View", "CRM", Users],
  sheets: ["Sheets View", "Sheets", Grid3x3],
  pipeline: ["Pipeline", "Pipeline", Kanban],
  analytics: ["Analytics", "Stats", BarChart3],
};

export function CrmView() {
  const params = useSearchParams();
  // Read after mount: the server render has no localStorage.
  const [mode, setModeState] = useState<Mode>("crm");
  useEffect(() => {
    const asked = params.get("mode");
    setModeState(isMode(asked) ? asked : savedMode());
  }, [params]);
  const setMode = (m: Mode) => {
    setModeState(m);
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      /* private mode: the choice just isn't remembered */
    }
  };
  return (
    <RequireAuth>
      <div className="app-safe-screen flex flex-col">
        <header className="flex items-center gap-3 border-b px-3 py-2.5 sm:px-4">
          <Button variant="ghost" size="icon" asChild>
            <Link href="/" aria-label="Back to studio">
              <ArrowLeft />
            </Link>
          </Button>
          <div className="min-w-0 flex-1">
            <h1 className="font-display text-lg font-semibold leading-tight tracking-tight">CRM</h1>
            <p className="hidden truncate text-xs text-muted-foreground sm:block">Every lead, who owns it, and when to follow up</p>
          </div>
          {/* Keyed by mode: the hand-drawn fill of a Button is drawn once, so a switched button is remounted to redraw. */}
          <div className="flex shrink-0 overflow-hidden rounded-md border" role="tablist" aria-label="CRM interface">
            {MODES.map((m) => {
              const [long, short, Icon] = MODE_TAB[m];
              return (
                <Button key={`${m}-${mode}`} size="sm" variant={mode === m ? "default" : "ghost"} className="rounded-none px-2 sm:px-3" role="tab" aria-selected={mode === m} aria-label={long} onClick={() => setMode(m)}>
                  <Icon className="size-4" /> <span className="hidden md:inline">{long}</span>
                  <span className="sr-only md:hidden">{short}</span>
                </Button>
              );
            })}
          </div>
          <NotificationBell />
        </header>
        <Body mode={mode} setMode={setMode} />
      </div>
    </RequireAuth>
  );
}

function Body({ mode, setMode }: { mode: Mode; setMode: (m: Mode) => void }) {
  const [assistant, setAssistant] = useState(false);
  const brands = useBrands();
  const params = useSearchParams();
  const [pick, setPick] = useState<string | null>(params.get("brand"));
  // The open lead is shared by both interfaces.
  const [sel, setSel] = useState<string | null>(params.get("brand") ? params.get("lead") : null);
  // Each interface stays mounted once opened, so switching keeps its filters, scroll and unsaved cells.
  const [opened, setOpened] = useState<Set<Mode>>(() => new Set());
  useEffect(() => {
    setOpened((o) => (o.has(mode) ? o : new Set(o).add(mode)));
  }, [mode]);

  const shell = (children: React.ReactNode) => (
    <main className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl space-y-3 px-3 py-4 sm:px-4 sm:py-6">{children}</div>
    </main>
  );
  if (brands.isLoading) return shell(<Skeleton className="h-40 w-full" />);
  if (brands.isError) return shell(<Card className="p-4 text-sm">{errText(brands.error, "Could not load your brands")}</Card>);
  const list = brands.data ?? [];
  const brand = list.find((b) => b.id === pick) ?? list[0];
  if (!brand) return shell(<Card className="p-6 text-sm">Leads belong to a brand. <Link className="underline" href="/brand">Create a brand</Link> first.</Card>);
  const picker = (compact: boolean) => (
    <Select
      className={compact ? "h-8 w-auto max-w-44 text-xs" : "w-auto min-w-56"}
      value={brand.id}
      onChange={(e) => {
        setPick(e.target.value);
        setSel(null);
      }}
      aria-label="Brand"
    >
      {list.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
    </Select>
  );
  return (
    <>
      <main className={cn("min-h-0 flex-1 overflow-y-auto", mode !== "crm" && "hidden")}>
        <div className="mx-auto w-full max-w-6xl space-y-3 px-3 py-4 sm:px-4 sm:py-6">
          {picker(false)}
          {/* Keyed so filters reset when the brand changes. */}
          <Leads key={brand.id} brandId={brand.id} brandName={brand.name} sel={sel} setSel={setSel} />
        </div>
      </main>
      {opened.has("sheets") && (
        <main className={cn("min-h-0 flex-1 overflow-hidden", mode !== "sheets" && "hidden")}>
          <SheetsView key={brand.id} brandId={brand.id} brandName={brand.name} brandPicker={picker(true)} selected={sel} onSelect={setSel} />
        </main>
      )}
      {opened.has("pipeline") && (
        <main className={cn("min-h-0 flex-1 overflow-hidden", mode !== "pipeline" && "hidden")}>
          <PipelineView key={brand.id} brandId={brand.id} brandPicker={picker(true)} selected={mode === "pipeline" ? sel : null} onSelect={setSel} />
        </main>
      )}
      {mode === "analytics" && (
        <main className="min-h-0 flex-1 overflow-hidden">
          <AnalyticsView key={brand.id} brandId={brand.id} brandName={brand.name} brandPicker={picker(true)} />
        </main>
      )}
      {assistant ? (
        <div className="fixed inset-x-2 bottom-2 z-40 sm:inset-x-auto sm:right-4 sm:w-[420px]">
          <AssistantPanel
            key={brand.id}
            brandId={brand.id}
            onClose={() => setAssistant(false)}
            onOpenLead={(id) => {
              setSel(id);
              if (mode === "analytics") setMode("crm");
            }}
          />
        </div>
      ) : (
        <Button className="fixed bottom-4 right-4 z-40 shadow-lg" size="sm" onClick={() => setAssistant(true)} aria-label="Ask the CRM assistant">
          <Sparkles className="size-4" /> <span className="hidden sm:inline">Ask CRM</span>
        </Button>
      )}
    </>
  );
}

function Leads({ brandId, brandName, sel, setSel }: { brandId: string; brandName: string; sel: string | null; setSel: (id: string | null) => void }) {
  const [f, setF] = useState(NO_FILTERS);
  const [panel, setPanel] = useState<"add" | "import" | "instagram" | "website" | null>(null);
  const [dialog, setDialog] = useState<"settings" | "duplicates" | null>(null);
  const leads = useCrmLeads(brandId, f);
  const excel = useExportLeadsXlsx();
  const [view, setViewState] = useState<View>(savedView);
  const setView = (v: View) => {
    setViewState(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* private mode: the choice just isn't remembered */
    }
  };
  const set = (p: Partial<CrmFilters>) => setF({ ...f, page: 1, ...p });
  const data = leads.data;

  if (leads.isError && !data) return <Card className="p-4 text-sm">{errText(leads.error, "Could not load leads")}</Card>;
  if (!data) return <Skeleton className="h-60 w-full" />;
  const pages = Math.max(1, Math.ceil(data.total / PAGE_SIZE));
  const chip = (label: string, count: number, due: string, warn = false) => (
    <Button size="sm" variant={f.due === due ? "default" : "outline"} aria-pressed={f.due === due} onClick={() => set({ due: f.due === due ? "" : due })}>
      {label} <span className={cn(warn && count > 0 && f.due !== due && "text-destructive")}>{count}</span>
    </Button>
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant={!f.due && !f.stage && !f.temperature ? "default" : "outline"} onClick={() => setF(NO_FILTERS)}>All leads {data.counts.all}</Button>
        {chip("Overdue", data.counts.overdue, "overdue", true)}
        {chip("Today", data.counts.today, "today")}
        {data.categories.filter((c) => (data.counts.byTemperature[c.key] ?? 0) > 0 || f.temperature === c.key).map((c) => (
          <button
            key={c.key}
            aria-pressed={f.temperature === c.key}
            onClick={() => set({ temperature: f.temperature === c.key ? "" : c.key })}
            className={cn("flex items-center gap-1 rounded-md border px-1.5 py-1 text-xs", f.temperature === c.key ? "border-primary ring-1 ring-primary" : "hover:bg-muted")}
          >
            <TemperatureChip categories={data.categories} value={c.key} />
            <span className="tabular-nums">{data.counts.byTemperature[c.key] ?? 0}</span>
          </button>
        ))}
        <div className="ml-auto flex flex-wrap gap-2">
          <div className="flex overflow-hidden rounded-md border" role="group" aria-label="View">
            <Button size="sm" variant={view === "list" ? "default" : "ghost"} className="rounded-none" aria-pressed={view === "list"} onClick={() => setView("list")}>
              <LayoutList className="size-4" /> List
            </Button>
            <Button size="sm" variant={view === "table" ? "default" : "ghost"} className="rounded-none" aria-pressed={view === "table"} onClick={() => setView("table")}>
              <Table2 className="size-4" /> Table
            </Button>
          </div>
          <Button size="sm" variant="outline" onClick={() => setDialog("duplicates")}><Copy className="size-4" /> Duplicates</Button>
          <Button size="sm" variant="outline" onClick={() => setDialog("settings")}><Settings2 className="size-4" /> Settings</Button>
          {(view === "list" || data.canManage) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="outline"><MoreHorizontal className="size-4" /> More</Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {/* In Table view a lead is added by typing into the empty top row. */}
                {view === "list" && <DropdownMenuItem onSelect={() => setPanel("add")}><Plus className="size-4" /> Add lead</DropdownMenuItem>}
                {data.canManage && (
                  <>
                    <DropdownMenuItem onSelect={() => setPanel("import")}><Upload className="size-4" /> Import leads</DropdownMenuItem>
                    <DropdownMenuItem disabled={excel.isPending} onSelect={() => excel.mutate({ brandId, brandName }, { onError: (e) => toast.error(errText(e, "Excel download failed")) })}>
                      <FileSpreadsheet className="size-4" /> {excel.isPending ? "Preparing…" : "Download Excel"}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setPanel("instagram")}><Instagram className="size-4" /> Instagram</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setPanel("website")}><Globe className="size-4" /> Website visitors</DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>

      <SiteVisits brandId={brandId} />
      {dialog === "settings" && <CrmSettingsDialog brandId={brandId} onClose={() => setDialog(null)} />}
      {dialog === "duplicates" && <DuplicatesDialog brandId={brandId} onClose={() => setDialog(null)} onOpen={(id) => { setDialog(null); setSel(id); }} />}

      {panel === "add" && <AddLeadCard brandId={brandId} members={data.members} onClose={() => setPanel(null)} onAdded={(id) => { setPanel(null); setSel(id); }} />}
      {panel === "import" && <ImportLeadsCard brandId={brandId} onClose={() => setPanel(null)} />}
      {panel === "instagram" && <InstagramCard brandId={brandId} brandName={brandName} onClose={() => setPanel(null)} />}
      {panel === "website" && <WebsiteCard brandId={brandId} onClose={() => setPanel(null)} />}

      {view === "table" ? (
        <div className="space-y-3">
          <Card className="overflow-hidden">
            <LeadTable
              brandId={brandId}
              leads={data.items}
              columns={data.columns}
              members={data.members}
              canManage={data.canManage}
              selected={sel}
              onOpen={setSel}
              categories={data.categories}
              toolbar={
                <>
                  <Input className="max-w-xs flex-1" placeholder="Search name, number or @username" value={f.q} onChange={(e) => set({ q: e.target.value })} />
                  <Select className="w-auto" value={f.stage} onChange={(e) => set({ stage: e.target.value })} aria-label="Stage">
                    <option value="">All stages</option>
                    {CRM_STAGES.map((s) => <option key={s} value={s}>{STAGE_LABEL[s]} ({data.counts.byStage[s] ?? 0})</option>)}
                  </Select>
                  <Select className="w-auto" value={f.source} onChange={(e) => set({ source: e.target.value })} aria-label="Source">
                    <option value="">All sources</option>
                    {CRM_SOURCES.map((s) => <option key={s} value={s}>{SOURCE_LABEL[s]}</option>)}
                  </Select>
                  <Select className="w-auto" value={f.owner} onChange={(e) => set({ owner: e.target.value })} aria-label="Owner">
                    <option value="">Any owner</option>
                    <option value="none">Unassigned</option>
                    {data.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                  </Select>
                  {data.pipelines.length > 1 && (
                    <Select className="w-auto" value={f.pipelineId ?? ""} onChange={(e) => set({ pipelineId: e.target.value })} aria-label="Pipeline">
                      <option value="">All pipelines</option>
                      {data.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </Select>
                  )}
                  <span className="ml-auto text-xs text-muted-foreground">{data.total.toLocaleString()} leads</span>
                </>
              }
            />
            {!data.items.length && <p className="p-4 text-sm text-muted-foreground">{data.counts.all ? "No leads match these filters." : "No leads yet. Type the first one into the empty row."}</p>}
            {pages > 1 && (
              <div className="flex items-center justify-between border-t p-2 text-xs">
                <Button size="sm" variant="ghost" disabled={f.page <= 1} onClick={() => setF({ ...f, page: f.page - 1 })}>Previous</Button>
                Page {f.page} of {pages}
                <Button size="sm" variant="ghost" disabled={f.page >= pages} onClick={() => setF({ ...f, page: f.page + 1 })}>Next</Button>
              </div>
            )}
          </Card>
          {sel && (
            <div className="space-y-2">
              <Button size="sm" variant="ghost" onClick={() => setSel(null)}><ArrowLeft className="size-4" /> Close lead</Button>
              <LeadDetail key={sel} id={sel} members={data.members} canManage={data.canManage} onGone={() => setSel(null)} />
            </div>
          )}
        </div>
      ) : (
      <div className="grid gap-3 lg:grid-cols-[360px_1fr]">
        <Card className={cn("flex max-h-[75vh] flex-col overflow-hidden", sel && "hidden lg:flex")}>
          <div className="space-y-2 border-b p-2">
            <Input placeholder="Search name, number or @username" value={f.q} onChange={(e) => set({ q: e.target.value })} />
            <div className="flex gap-2">
              <Select value={f.stage} onChange={(e) => set({ stage: e.target.value })} aria-label="Stage">
                <option value="">All stages</option>
                {CRM_STAGES.map((s) => <option key={s} value={s}>{STAGE_LABEL[s]} ({data.counts.byStage[s] ?? 0})</option>)}
              </Select>
              <Select value={f.source} onChange={(e) => set({ source: e.target.value })} aria-label="Source">
                <option value="">All sources</option>
                {CRM_SOURCES.map((s) => <option key={s} value={s}>{SOURCE_LABEL[s]}</option>)}
              </Select>
            </div>
            <Select value={f.owner} onChange={(e) => set({ owner: e.target.value })} aria-label="Owner">
              <option value="">Any owner</option>
              <option value="none">Unassigned</option>
              {data.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </Select>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {data.items.map((l) => <Row key={l.id} lead={l} categories={data.categories} selected={sel === l.id} onSelect={() => setSel(l.id)} />)}
            {!data.items.length && (
              <p className="p-4 text-sm text-muted-foreground">
                {data.counts.all ? "No leads match these filters." : "No leads yet. They appear when someone messages your WhatsApp number, or add and import them here."}
              </p>
            )}
          </div>
          {pages > 1 && (
            <div className="flex items-center justify-between border-t p-2 text-xs">
              <Button size="sm" variant="ghost" disabled={f.page <= 1} onClick={() => setF({ ...f, page: f.page - 1 })}>Previous</Button>
              Page {f.page} of {pages}
              <Button size="sm" variant="ghost" disabled={f.page >= pages} onClick={() => setF({ ...f, page: f.page + 1 })}>Next</Button>
            </div>
          )}
        </Card>
        <div className={cn("min-w-0 space-y-2", !sel && "hidden lg:block")}>
          {sel ? (
            <>
              <Button size="sm" variant="ghost" className="lg:hidden" onClick={() => setSel(null)}><ArrowLeft className="size-4" /> All leads</Button>
              <LeadDetail key={sel} id={sel} members={data.members} canManage={data.canManage} onGone={() => setSel(null)} />
            </>
          ) : (
            <Card className="grid min-h-60 place-items-center p-6 text-sm text-muted-foreground">Select a lead</Card>
          )}
        </div>
      </div>
      )}
    </div>
  );
}

function Row({ lead, categories, selected, onSelect }: { lead: CrmLeadDto; categories: CrmCategory[]; selected: boolean; onSelect: () => void }) {
  const closed = lead.stage === "won" || lead.stage === "lost";
  const due = closed ? "none" : followUpDue(lead.followUpOn, localDay());
  return (
    <button onClick={onSelect} className={cn("flex w-full flex-col gap-0.5 border-b px-3 py-2 text-left hover:bg-muted/50", selected && "bg-muted")}>
      <span className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{leadName(lead)}</span>
        <TemperatureChip categories={categories} value={lead.temperature} score={lead.score} manual={lead.temperatureManual || lead.scoreManual} />
        {due !== "none" && (
          <span className={cn("text-[11px] font-semibold", due === "overdue" ? "text-destructive" : due === "today" ? "text-lavd" : "text-muted-foreground")}>
            {due === "overdue" ? `Overdue ${dayLabel(lead.followUpOn!)}` : due === "today" ? "Today" : dayLabel(lead.followUpOn!)}
          </span>
        )}
      </span>
      <span className="truncate text-xs text-muted-foreground">{[lead.phone && `+${lead.phone}`, lead.fields.bhk && `${lead.fields.bhk} BHK`, lead.fields.budget].filter(Boolean).join(" · ") || "No details yet"}</span>
      <span className="truncate text-[11px] text-muted-foreground">
        {STAGE_LABEL[lead.stage]} · {SOURCE_LABEL[lead.source]}
        {lead.sourceCode ? ` (${lead.sourceCode.startsWith("ad:") ? "ad" : lead.sourceCode})` : ""} · {lead.ownerName ?? "Unassigned"}
      </span>
    </button>
  );
}
