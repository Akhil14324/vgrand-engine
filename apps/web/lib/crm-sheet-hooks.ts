"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useMutation, useQueries, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type {
  CrmAuditEventDto,
  CrmSavedViewDto,
  CrmSheetChangesDto,
  CrmSheetCreateResult,
  CrmSheetEditResult,
  CrmSheetExportInput,
  CrmSheetFilter,
  CrmSheetImportInput,
  CrmSheetImportReport,
  CrmSheetMetaDto,
  CrmSheetPageDto,
  CrmSheetRowDto,
  CrmSheetSort,
  CrmSheetViewConfig,
  CrmStreamEvent,
  CrmArchiveScope,
  CrmSheetGroupDto,
} from "@catgpt/types";
import { apiFetch, apiFetchBlob } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { API_URL } from "@/lib/config";
import { localDay } from "@/lib/crm-hooks";

/*
 * Data for the CRM Sheets View. Rows come in windows of BLOCK from the server (filtered and
 * sorted there), only for the part of the sheet on screen. Edits show at once as an overlay,
 * are batched and sent one request at a time, and are rolled back with the server's value
 * if refused. Other people's changes arrive through a live stream plus a slow poll.
 */

export const BLOCK = 100;
const SAVE_DELAY_MS = 350;
const DRAFT_DELAY_MS = 900;
const POLL_MS = 20_000;

export const sheetKeys = {
  all: (brandId: string) => ["crm", "sheet", brandId] as const,
  meta: (brandId: string) => ["crm", "sheet", brandId, "meta"] as const,
  blocks: (brandId: string) => ["crm", "sheet", brandId, "block"] as const,
  block: (brandId: string, q: string, i: number) => ["crm", "sheet", brandId, "block", q, i] as const,
  audit: (brandId: string) => ["crm", "sheet", brandId, "audit"] as const,
};

/** The CRM View's queries (lists, lead details, reminders), refreshed after sheet changes. */
export function refreshCrmView(qc: QueryClient) {
  void qc.invalidateQueries({ queryKey: ["crm", "leads"] });
  void qc.invalidateQueries({ queryKey: ["crm", "lead"] });
  void qc.invalidateQueries({ queryKey: ["crm", "reminders"] });
}

export const useSheetMeta = (brandId: string) =>
  useQuery({ queryKey: sheetKeys.meta(brandId), enabled: !!brandId, queryFn: () => apiFetch<CrmSheetMetaDto>(`/crm/sheet/meta?brandId=${encodeURIComponent(brandId)}`), staleTime: 30_000 });

export interface SheetQueryState {
  filters: CrmSheetFilter[];
  sort: CrmSheetSort[];
  q: string;
  archived: CrmArchiveScope;
  /** grouped views come sorted by the group column first */
  groupBy?: string | null;
}

/** The groups of a grouped view, in row order, with their sizes. */
export const useSheetGroups = (brandId: string, query: SheetQueryState) =>
  useQuery({
    queryKey: ["crm", "sheet", brandId, "groups", JSON.stringify(query)],
    enabled: !!query.groupBy,
    queryFn: () => apiFetch<{ groups: CrmSheetGroupDto[] }>("/crm/sheet/groups", { method: "POST", json: { brandId, ...query, today: localDay() } }),
    placeholderData: (prev) => prev,
  });

const fetchBlock = (brandId: string, query: SheetQueryState, i: number) =>
  apiFetch<CrmSheetPageDto>("/crm/sheet/query", { method: "POST", json: { brandId, ...query, today: localDay(), offset: i * BLOCK, limit: BLOCK } });

/**
 * The rows on screen: loads the blocks covering [first, last] (and block 0, which carries the
 * total). Returns a row getter; rows not loaded yet are undefined.
 */
export function useSheetRows(brandId: string, query: SheetQueryState, first: number, last: number) {
  const qkey = JSON.stringify(query);
  const lo = Math.max(0, Math.floor(first / BLOCK));
  const hi = Math.max(lo, Math.floor(Math.max(first, last) / BLOCK));
  const wanted = [...new Set([0, ...Array.from({ length: hi - lo + 1 }, (_, k) => lo + k)])];
  const results = useQueries({
    queries: wanted.map((i) => ({
      queryKey: sheetKeys.block(brandId, qkey, i),
      queryFn: () => fetchBlock(brandId, query, i),
      staleTime: 60_000,
    })),
  });
  const totals = useRef(new Map<string, number>());
  const stamp = results.map((r) => r.dataUpdatedAt).join(",");
  return useMemo(() => {
    const blocks = new Map<number, CrmSheetRowDto[]>();
    let total: number | undefined;
    results.forEach((r, k) => {
      if (!r.data) return;
      blocks.set(wanted[k]!, r.data.rows);
      if (wanted[k] === 0 || total === undefined) total = r.data.total;
    });
    if (total !== undefined) totals.current.set(qkey, total);
    const known = total ?? totals.current.get(qkey);
    return {
      /** changes whenever any loaded window changes */
      stamp: `${qkey}|${stamp}`,
      total: known ?? 0,
      ready: known !== undefined,
      fetching: results.some((r) => r.isFetching),
      error: results.find((r) => r.error)?.error ?? null,
      rowAt: (i: number): CrmSheetRowDto | undefined => blocks.get(Math.floor(i / BLOCK))?.[i % BLOCK],
      loadedRows: () => [...blocks.entries()].sort((a, b) => a[0] - b[0]).flatMap(([b, rows]) => rows.map((row, k) => ({ index: b * BLOCK + k, row }))),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp, qkey]);
}

/** Every row id of the query, up to `max`, for "select all". */
export async function fetchAllIds(brandId: string, query: SheetQueryState, max: number): Promise<CrmSheetRowDto[]> {
  const out: CrmSheetRowDto[] = [];
  for (let offset = 0; offset < max; offset += 500) {
    const page = await apiFetch<CrmSheetPageDto>("/crm/sheet/query", { method: "POST", json: { brandId, ...query, today: localDay(), offset, limit: Math.min(500, max - offset) } });
    out.push(...page.rows);
    if (page.rows.length < 500) break;
  }
  return out;
}

/* ------------------------------- the edit session ------------------------------ */

export interface Draft {
  clientId: string;
  values: Record<string, string>;
  error?: string;
  saving?: boolean;
}

/** One cell change. `id` is a lead id, or "draft:<clientId>" for a row not saved yet. */
export interface CellChange {
  id: string;
  key: string;
  before: string;
  after: string;
}

type HistoryEntry = { label: string; changes: CellChange[] } | { label: string; archive: { ids: string[]; archived: boolean } };

export type SaveState = "saved" | "pending" | "saving" | "error";

export const isDraftId = (id: string) => id.startsWith("draft:");
const draftKey = (clientId: string) => `draft:${clientId}`;

/**
 * Everything the sheet holds locally: unsaved edits (shown over the server's rows), rows being
 * typed that aren't leads yet, and undo / redo. React reads it through useSyncExternalStore.
 */
export class SheetSession {
  private listeners = new Set<() => void>();
  private version = 0;
  private pending = new Map<string, { values: Record<string, string>; base: Record<string, string> }>();
  private inflight = new Map<string, Record<string, string>>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private draftTimer: ReturnType<typeof setTimeout> | null = null;
  private saving = false;
  private failed = false;
  private sentDrafts = new Map<string, Record<string, string>>();
  drafts: Draft[] = [];
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];

  constructor(
    private deps: {
      brandId: string;
      qc: QueryClient;
      notify: (kind: "error" | "success" | "info", message: string) => void;
    },
  ) {}

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  snapshot = () => this.version;
  private changed() {
    this.version++;
    for (const fn of this.listeners) fn();
  }

  /** Unsaved values of a lead, shown over what the server sent. */
  overlay(id: string): Record<string, string> | undefined {
    const p = this.pending.get(id)?.values;
    const f = this.inflight.get(id);
    if (!p && !f) return undefined;
    return { ...f, ...p };
  }

  get state(): SaveState {
    if (this.saving) return "saving";
    if (this.pending.size || this.drafts.some((d) => d.saving)) return "pending";
    if (this.failed) return "error";
    return "saved";
  }
  get unsaved() {
    return this.pending.size + this.inflight.size + this.drafts.filter((d) => this.ready(d)).length;
  }
  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }
  get undoLabel() {
    return this.undoStack.at(-1)?.label;
  }
  get redoLabel() {
    return this.redoStack.at(-1)?.label;
  }

  /** Applies checked cell changes: drafts locally, leads through the save queue. */
  apply(changes: CellChange[], label: string, opts: { history?: "record" | "skip" } = {}) {
    const real = changes.filter((c) => c.before !== c.after);
    if (!real.length) return;
    for (const c of real) {
      if (isDraftId(c.id)) {
        const d = this.drafts.find((x) => draftKey(x.clientId) === c.id);
        if (!d) continue;
        d.values = { ...d.values, [c.key]: c.after };
        d.error = undefined;
        continue;
      }
      const p = this.pending.get(c.id) ?? { values: {}, base: {} };
      p.values[c.key] = c.after;
      if (!(c.key in p.base)) p.base[c.key] = c.before;
      this.pending.set(c.id, p);
    }
    // Notes are added, never replaced, so they can't be undone from here.
    const undoable = real.filter((c) => c.key !== "notes");
    if (opts.history !== "skip" && undoable.length) {
      this.undoStack.push({ label, changes: undoable });
      if (this.undoStack.length > 200) this.undoStack.shift();
      this.redoStack = [];
    }
    this.failed = false;
    this.scheduleSave();
    this.scheduleDrafts();
    this.changed();
  }

  recordArchive(ids: string[], archived: boolean) {
    this.undoStack.push({ label: archived ? "archive" : "restore", archive: { ids, archived } });
    this.redoStack = [];
    this.changed();
  }

  undo = () => this.step("undo");
  redo = () => this.step("redo");

  private step(dir: "undo" | "redo") {
    const from = dir === "undo" ? this.undoStack : this.redoStack;
    const to = dir === "undo" ? this.redoStack : this.undoStack;
    const entry = from.pop();
    if (!entry) return;
    to.push(entry);
    if ("archive" in entry) {
      const archived = dir === "undo" ? !entry.archive.archived : entry.archive.archived;
      void this.archive(entry.archive.ids, archived, false);
    } else {
      // A draft that became a lead meanwhile can't be undone as a draft.
      const changes = entry.changes
        .filter((c) => !isDraftId(c.id) || this.drafts.some((d) => draftKey(d.clientId) === c.id))
        .map((c) => (dir === "undo" ? { ...c, before: c.after, after: c.before } : c));
      this.apply(changes, entry.label, { history: "skip" });
    }
    this.deps.notify("info", `${dir === "undo" ? "Undid" : "Redid"} ${entry.label}`);
    this.changed();
  }

  private scheduleSave() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.flush(), this.pending.size > 200 ? 0 : SAVE_DELAY_MS);
  }

  /** Sends what is queued. One request at a time, so edits are saved in the order made. */
  async flush(): Promise<void> {
    if (this.saving || !this.pending.size) return;
    const batch = [...this.pending.entries()].slice(0, 1000);
    for (const [id, p] of batch) {
      this.pending.delete(id);
      this.inflight.set(id, { ...this.inflight.get(id), ...p.values });
    }
    this.saving = true;
    this.changed();
    try {
      const { results } = await apiFetch<{ results: CrmSheetEditResult[] }>("/crm/sheet/update", {
        method: "POST",
        json: { brandId: this.deps.brandId, today: localDay(), edits: batch.map(([id, p]) => ({ id, values: p.values, base: p.base })) },
      });
      const rows: CrmSheetRowDto[] = [];
      const errors: string[] = [];
      for (const r of results) {
        this.inflight.delete(r.id);
        if (r.row) rows.push(r.row);
        if (!r.ok) errors.push(r.error ?? "Not saved");
      }
      this.writeRows(rows);
      if (errors.length) {
        this.failed = true;
        this.deps.notify("error", errors.length === 1 ? errors[0]! : `${errors.length} rows weren't saved. ${errors[0]}`);
      }
      refreshCrmView(this.deps.qc);
    } catch (err) {
      // Network or server failure: nothing was confirmed, so show the server's values again.
      for (const [id] of batch) this.inflight.delete(id);
      this.failed = true;
      this.deps.notify("error", `Changes weren't saved: ${(err as Error).message}`);
      void this.deps.qc.invalidateQueries({ queryKey: sheetKeys.blocks(this.deps.brandId) });
    } finally {
      this.saving = false;
      this.changed();
      if (this.pending.size) this.scheduleSave();
    }
  }

  /** Puts fresh server rows into every loaded window. */
  writeRows(rows: CrmSheetRowDto[]) {
    if (!rows.length) return;
    const byId = new Map(rows.map((r) => [r.id, r]));
    this.deps.qc.setQueriesData<CrmSheetPageDto>({ queryKey: sheetKeys.blocks(this.deps.brandId) }, (page) =>
      page && page.rows.some((r) => byId.has(r.id)) ? { ...page, rows: page.rows.map((r) => byId.get(r.id) ?? r) } : page,
    );
  }

  /* --------------------------------- drafts --------------------------------- */

  addDrafts(n: number, defaults: Record<string, string>, at: "top" | "bottom" = "top"): string[] {
    const made = Array.from({ length: n }, () => ({ clientId: crypto.randomUUID(), values: { ...defaults } }));
    this.drafts = at === "top" ? [...made, ...this.drafts] : [...this.drafts, ...made];
    this.changed();
    return made.map((d) => draftKey(d.clientId));
  }

  removeDrafts(ids: string[]) {
    const set = new Set(ids);
    this.drafts = this.drafts.filter((d) => !set.has(draftKey(d.clientId)) || d.saving);
    this.changed();
  }

  private ready = (d: Draft) => !d.saving && !d.error && !!(d.values.name?.trim() || d.values.phone?.trim());

  private scheduleDrafts() {
    if (!this.drafts.some(this.ready)) return;
    if (this.draftTimer) clearTimeout(this.draftTimer);
    this.draftTimer = setTimeout(() => void this.createDrafts(), DRAFT_DELAY_MS);
  }

  /** Saves drafts that have a name or phone as new leads. */
  async createDrafts(): Promise<void> {
    const ready = this.drafts.filter(this.ready).slice(0, 1000);
    if (!ready.length) return;
    for (const d of ready) {
      d.saving = true;
      this.sentDrafts.set(d.clientId, { ...d.values });
    }
    this.changed();
    try {
      const { results } = await apiFetch<{ results: CrmSheetCreateResult[] }>("/crm/sheet/rows", {
        method: "POST",
        json: { brandId: this.deps.brandId, today: localDay(), rows: ready.map((d) => ({ clientId: d.clientId, values: d.values })) },
      });
      let added = 0;
      const follow: CellChange[] = [];
      for (const r of results) {
        const d = this.drafts.find((x) => x.clientId === r.clientId);
        if (!d) continue;
        d.saving = false;
        if (r.ok && r.row) {
          added++;
          // Cells typed while it was being saved go to the new lead.
          const sent = this.sentDrafts.get(d.clientId) ?? {};
          for (const [key, v] of Object.entries(d.values)) if (sent[key] !== v) follow.push({ id: r.row.id, key, before: sent[key] ?? "", after: v });
          this.drafts = this.drafts.filter((x) => x !== d);
        } else d.error = r.error ?? "Not saved";
        this.sentDrafts.delete(d.clientId);
      }
      const failed = results.filter((r) => !r.ok);
      if (added) this.deps.notify("success", added === 1 ? "Lead added" : `${added} leads added`);
      if (failed.length) this.deps.notify("error", failed.length === 1 ? failed[0]!.error! : `${failed.length} new rows weren't saved. ${failed[0]!.error}`);
      if (follow.length) this.apply(follow, "edit", { history: "skip" });
      if (added) {
        void this.deps.qc.invalidateQueries({ queryKey: sheetKeys.blocks(this.deps.brandId) });
        void this.deps.qc.invalidateQueries({ queryKey: sheetKeys.meta(this.deps.brandId) });
        refreshCrmView(this.deps.qc);
      }
    } catch (err) {
      for (const d of ready) {
        d.saving = false;
        d.error = (err as Error).message;
      }
      this.deps.notify("error", `New rows weren't saved: ${(err as Error).message}`);
    } finally {
      this.changed();
      this.scheduleDrafts();
    }
  }

  /** Clears a draft's error so it is tried again. */
  retryDraft(id: string) {
    const d = this.drafts.find((x) => draftKey(x.clientId) === id);
    if (!d) return;
    d.error = undefined;
    this.scheduleDrafts();
    this.changed();
  }

  /* --------------------------------- archive -------------------------------- */

  async archive(ids: string[], archived: boolean, record = true): Promise<number> {
    const { count } = await apiFetch<{ count: number }>("/crm/sheet/archive", { method: "POST", json: { brandId: this.deps.brandId, ids, archived } });
    if (record && count) this.recordArchive(ids, archived);
    void this.deps.qc.invalidateQueries({ queryKey: sheetKeys.blocks(this.deps.brandId) });
    void this.deps.qc.invalidateQueries({ queryKey: sheetKeys.meta(this.deps.brandId) });
    refreshCrmView(this.deps.qc);
    return count;
  }

  dispose() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    if (this.draftTimer) clearTimeout(this.draftTimer);
    void this.flush();
    void this.createDrafts();
  }
}

export function useSheetSession(brandId: string, notify: (kind: "error" | "success" | "info", message: string) => void): SheetSession {
  const qc = useQueryClient();
  const [session] = useState(() => new SheetSession({ brandId, qc, notify }));
  useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  useEffect(() => () => session.dispose(), [session]);
  // Leaving the page with unsaved cells asks first.
  useEffect(() => {
    const guard = (e: BeforeUnloadEvent) => {
      if (session.unsaved) {
        void session.flush();
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [session]);
  return session;
}

/* ------------------------------- live updates ------------------------------ */

async function readStream(url: string, token: string, onEvent: (e: CrmStreamEvent) => void, signal: AbortSignal) {
  const attempt = new AbortController();
  const stop = () => attempt.abort();
  signal.addEventListener("abort", stop);
  let watchdog = setTimeout(stop, 60_000);
  try {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: "text/event-stream" }, signal: attempt.signal, cache: "no-store" });
    if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      clearTimeout(watchdog);
      watchdog = setTimeout(stop, 60_000);
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split("\n\n");
      buffer = frames.pop() ?? "";
      for (const frame of frames) {
        if (!frame.startsWith("data: ")) continue;
        try {
          onEvent(JSON.parse(frame.slice(6)) as CrmStreamEvent);
        } catch {
          /* a malformed frame */
        }
      }
    }
  } finally {
    clearTimeout(watchdog);
    signal.removeEventListener("abort", stop);
  }
}

/**
 * Keeps the open sheet current with other people's (and the WhatsApp bot's) changes: changed
 * rows on screen are swapped in place; new or deleted leads reload just the windows on
 * screen. Driven by the live stream, with a slow poll as the safety net.
 */
export function useSheetLiveSync(brandId: string, session: SheetSession) {
  const qc = useQueryClient();
  const { getToken } = useAuth();
  const since = useRef(new Date().toISOString());
  const busy = useRef(false);
  const again = useRef(false);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const reload = () => {
      void qc.invalidateQueries({ queryKey: sheetKeys.blocks(brandId) });
      void qc.invalidateQueries({ queryKey: sheetKeys.meta(brandId) });
    };
    const sync = async () => {
      if (busy.current) {
        again.current = true;
        return;
      }
      busy.current = true;
      try {
        const c = await apiFetch<CrmSheetChangesDto>(`/crm/sheet/changes?brandId=${encodeURIComponent(brandId)}&since=${encodeURIComponent(since.current)}`);
        const from = since.current;
        since.current = c.now;
        const loaded = new Map<string, CrmSheetRowDto>();
        for (const [, page] of qc.getQueriesData<CrmSheetPageDto>({ queryKey: sheetKeys.blocks(brandId) })) for (const r of page?.rows ?? []) loaded.set(r.id, r);
        const fresh = c.rows.filter((r) => loaded.get(r.id)?.updatedAt !== r.updatedAt);
        const isNew = fresh.some((r) => !loaded.has(r.id) && r.createdAt > new Date(Date.parse(from) - 10_000).toISOString());
        const archivedMoved = fresh.some((r) => loaded.has(r.id) && !!loaded.get(r.id)!.archivedAt !== !!r.archivedAt);
        if (c.more || isNew || archivedMoved || c.deleted.some((id) => loaded.has(id))) reload();
        else session.writeRows(fresh.filter((r) => loaded.has(r.id)));
        if (fresh.length) refreshCrmView(qc);
      } catch {
        /* offline: the next tick tries again */
      } finally {
        busy.current = false;
        if (again.current) {
          again.current = false;
          void sync();
        }
      }
    };
    const soon = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void sync(), 250);
    };

    const ctrl = new AbortController();
    void (async () => {
      let delay = 2_000;
      while (!ctrl.signal.aborted) {
        const token = await getToken().catch(() => null);
        if (!token) break;
        try {
          await readStream(`${API_URL}/crm/sheet/stream?brandId=${encodeURIComponent(brandId)}`, token, (e) => (e.kind === "ready" ? soon() : e.kind === "reload" || e.kind === "deleted" ? (reload(), soon()) : soon()), ctrl.signal);
          delay = 2_000;
        } catch {
          delay = Math.min(delay * 2, 60_000);
        }
        await new Promise((r) => setTimeout(r, delay));
      }
    })();
    const poll = setInterval(() => {
      if (document.visibilityState === "visible") void sync();
    }, POLL_MS);
    const onFocus = () => void sync();
    window.addEventListener("focus", onFocus);
    return () => {
      ctrl.abort();
      clearInterval(poll);
      if (timer) clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [brandId, qc, session, getToken]);
}

/* ------------------------------ other mutations ---------------------------- */

export const useDeleteSheetRows = (brandId: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[]) => apiFetch<{ count: number }>("/crm/sheet/delete", { method: "POST", json: { brandId, ids } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: sheetKeys.all(brandId) });
      refreshCrmView(qc);
    },
  });
};

export const useSheetImport = (brandId: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (b: Omit<CrmSheetImportInput, "brandId" | "today">) => apiFetch<CrmSheetImportReport>("/crm/sheet/import", { method: "POST", json: { brandId, today: localDay(), ...b } }),
    onSuccess: (r) => {
      if (r.dryRun) return;
      void qc.invalidateQueries({ queryKey: sheetKeys.all(brandId) });
      refreshCrmView(qc);
    },
  });
};

const saveFile = (blob: Blob, name: string) => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
};
const fileBase = (brandName: string) => `leads-${brandName.replace(/[\\/:*?"<>|]+/g, " ").trim() || "brand"}-${localDay()}`;

export const useSheetExport = (brandId: string, brandName: string) =>
  useMutation({
    mutationFn: async (b: Omit<CrmSheetExportInput, "brandId">) => {
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      saveFile(await apiFetchBlob("/crm/sheet/export", { method: "POST", json: { brandId, timeZone, ...b } }), `${fileBase(brandName)}${b.scope === "all" ? "" : `-${b.scope}`}.${b.format}`);
    },
  });

export const downloadTemplate = async (brandId: string, format: "xlsx" | "csv") =>
  saveFile(await apiFetchBlob(`/crm/sheet/template?brandId=${encodeURIComponent(brandId)}&format=${format}`), `lead-import-template.${format}`);

export const useSaveView = (brandId: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (b: { id?: string; name?: string; shared?: boolean; config?: CrmSheetViewConfig }) =>
      b.id
        ? apiFetch<CrmSavedViewDto>(`/crm/sheet/views/${b.id}`, { method: "PATCH", json: { name: b.name, shared: b.shared, config: b.config } })
        : apiFetch<CrmSavedViewDto>("/crm/sheet/views", { method: "POST", json: { brandId, name: b.name, shared: b.shared ?? false, config: b.config } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: sheetKeys.meta(brandId) }),
  });
};

export const useDeleteView = (brandId: string) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch<void>(`/crm/sheet/views/${id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: sheetKeys.meta(brandId) }),
  });
};

export const useSheetAudit = (brandId: string, enabled: boolean) =>
  useQuery({
    queryKey: sheetKeys.audit(brandId),
    enabled,
    queryFn: () => apiFetch<{ items: CrmAuditEventDto[] }>(`/crm/sheet/audit?brandId=${encodeURIComponent(brandId)}`),
    select: (d) => d.items,
  });
