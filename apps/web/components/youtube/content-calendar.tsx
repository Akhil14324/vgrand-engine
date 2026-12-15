"use client";

/**
 * Unified YouTube content calendar: day / week / month, filters by channel,
 * format and status, drag-and-drop rescheduling (the server re-checks posting
 * limits and duplicate slots), preview and quick edit. Times show in the
 * browser's time zone; the item keeps its own zone for publishing.
 */
import { useMemo, useState } from "react";
import { Bot, ChevronLeft, ChevronRight, Loader2, Plus } from "lucide-react";
import { YT_STATUS_LABELS, YT_UPLOAD_STATUSES, type YoutubeKind, type YoutubeUploadDto, type YoutubeUploadStatus } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toaster";
import { cn } from "@/lib/utils";
import { browserZone, STATUS_STYLE, useUpdateYoutubeUpload, useYoutubeCalendar, useYoutubeChannels } from "@/lib/youtube-hooks";
import { PublishDialog } from "./publish-dialog";
import { UploadDetailDialog } from "./upload-detail";

type View = "day" | "week" | "month";
const MOVABLE: YoutubeUploadStatus[] = ["draft", "awaiting_approval", "scheduled", "failed"];

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const mondayOf = (d: Date) => addDays(startOfDay(d), -((d.getDay() + 6) % 7));
const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const when = (u: YoutubeUploadDto) => new Date((u.status === "published" ? u.publishedAt : u.publishAt) ?? u.publishAt ?? u.createdAt);
const hhmm = (d: Date) => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function range(view: View, anchor: Date): { from: Date; to: Date; days: Date[] } {
  if (view === "day") {
    const from = startOfDay(anchor);
    return { from, to: addDays(from, 1), days: [from] };
  }
  if (view === "week") {
    const from = mondayOf(anchor);
    return { from, to: addDays(from, 7), days: Array.from({ length: 7 }, (_, i) => addDays(from, i)) };
  }
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const from = mondayOf(first);
  return { from, to: addDays(from, 42), days: Array.from({ length: 42 }, (_, i) => addDays(from, i)) };
}

export function ContentCalendar({ compact = false }: { compact?: boolean }) {
  const [view, setView] = useState<View>("week");
  const [anchor, setAnchor] = useState(() => new Date());
  const [channelId, setChannelId] = useState("");
  const [kind, setKind] = useState<"" | YoutubeKind>("");
  const [status, setStatus] = useState<"" | YoutubeUploadStatus>("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [dragOver, setDragOver] = useState<string | null>(null);
  const channels = useYoutubeChannels();
  const update = useUpdateYoutubeUpload();

  const r = useMemo(() => range(view, anchor), [view, anchor]);
  const cal = useYoutubeCalendar({ from: r.from.toISOString(), to: r.to.toISOString(), channelId: channelId || undefined, kind: kind || undefined, status: status || undefined });
  const items = cal.data?.items ?? [];
  const byDay = (d: Date) => items.filter((u) => sameDay(when(u), d)).sort((a, b) => when(a).getTime() - when(b).getTime());

  const step = (dir: number) => setAnchor((a) => (view === "day" ? addDays(a, dir) : view === "week" ? addDays(a, 7 * dir) : new Date(a.getFullYear(), a.getMonth() + dir, 1)));
  const title =
    view === "month"
      ? anchor.toLocaleDateString(undefined, { month: "long", year: "numeric" })
      : view === "week"
        ? `${r.days[0]!.toLocaleDateString(undefined, { day: "numeric", month: "short" })} – ${r.days[6]!.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`
        : anchor.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });

  /** Drop = reschedule to that day (keeping the item's time) or, in day view, to that hour. */
  function drop(e: React.DragEvent, day: Date, hour?: number) {
    e.preventDefault();
    setDragOver(null);
    const id = e.dataTransfer.getData("text/youtube-upload");
    const u = [...items, ...(cal.data?.unscheduled ?? [])].find((x) => x.id === id);
    if (!u) return;
    const prev = u.publishAt ? new Date(u.publishAt) : null;
    const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour ?? prev?.getHours() ?? 18, hour !== undefined ? 0 : prev?.getMinutes() ?? 0);
    if (at.getTime() < Date.now() + 15 * 60_000) return toast.error("Pick a time at least 15 minutes from now.");
    update.mutate(
      { id, body: { schedule: { mode: "manual", publishAt: at.toISOString(), timezone: u.timezone || browserZone() } } },
      { onSuccess: (n) => toast.success(`${n.title}: ${n.status === "awaiting_approval" ? "awaiting approval" : "rescheduled"} for ${at.toLocaleString()}`), onError: (err) => toast.error(err instanceof Error ? err.message : "Could not reschedule") },
    );
  }
  const dropProps = (key: string, day: Date, hour?: number) => ({
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
      setDragOver(key);
    },
    onDragLeave: () => setDragOver((k) => (k === key ? null : k)),
    onDrop: (e: React.DragEvent) => drop(e, day, hour),
  });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1">
          <Button size="icon" variant="ghost" onClick={() => step(-1)} aria-label="Previous"><ChevronLeft className="h-4 w-4" /></Button>
          <Button size="sm" variant="outline" onClick={() => setAnchor(new Date())}>Today</Button>
          <Button size="icon" variant="ghost" onClick={() => step(1)} aria-label="Next"><ChevronRight className="h-4 w-4" /></Button>
        </div>
        <h3 className="min-w-[10rem] text-sm font-medium">{title}</h3>
        {cal.isFetching && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <div className="flex rounded-md border p-0.5">
            {(["day", "week", "month"] as const).map((v) => (
              <button key={v} type="button" onClick={() => setView(v)} className={cn("rounded px-2.5 py-1 text-xs capitalize", view === v ? "bg-primary text-primary-foreground" : "hover:bg-accent")}>{v}</button>
            ))}
          </div>
          <Select className="h-8 w-40 text-xs" value={channelId} onChange={(e) => setChannelId(e.target.value)}>
            <option value="">All channels</option>
            {(channels.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </Select>
          <Select className="h-8 w-32 text-xs" value={kind} onChange={(e) => setKind(e.target.value as "" | YoutubeKind)}>
            <option value="">All formats</option>
            <option value="short">Shorts</option>
            <option value="video">Videos</option>
          </Select>
          <Select className="h-8 w-40 text-xs" value={status} onChange={(e) => setStatus(e.target.value as "" | YoutubeUploadStatus)}>
            <option value="">All statuses</option>
            {YT_UPLOAD_STATUSES.map((s) => <option key={s} value={s}>{YT_STATUS_LABELS[s]}</option>)}
          </Select>
          {!compact && <Button size="sm" onClick={() => setCreating(true)}><Plus className="mr-1 h-3.5 w-3.5" />New</Button>}
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {YT_UPLOAD_STATUSES.map((s) => <span key={s} className={cn("rounded-full px-2 py-0.5 text-[10px]", STATUS_STYLE[s])}>{YT_STATUS_LABELS[s]}</span>)}
        <span className="text-[10px] text-muted-foreground">Drag an item to another day{view === "day" ? " or hour" : ""} to reschedule.</span>
      </div>

      {view === "month" && (
        <div className="grid grid-cols-7 overflow-hidden rounded-lg border text-xs">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="border-b bg-muted/40 px-2 py-1 font-medium">{d}</div>)}
          {r.days.map((d) => {
            const key = d.toDateString();
            const list = byDay(d);
            return (
              <div key={key} {...dropProps(key, d)} className={cn("min-h-24 border-b border-r p-1", d.getMonth() !== anchor.getMonth() && "bg-muted/20 text-muted-foreground", dragOver === key && "bg-primary/10")}>
                <button type="button" className={cn("mb-1 text-[11px]", sameDay(d, new Date()) && "rounded-full bg-primary px-1.5 text-primary-foreground")} onClick={() => { setAnchor(d); setView("day"); }}>{d.getDate()}</button>
                <div className="space-y-0.5">
                  {list.slice(0, 4).map((u) => <Chip key={u.id} u={u} onOpen={setOpenId} />)}
                  {list.length > 4 && <button type="button" className="text-[10px] text-muted-foreground" onClick={() => { setAnchor(d); setView("day"); }}>+{list.length - 4} more</button>}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {view === "week" && (
        <div className="grid gap-2 md:grid-cols-7">
          {r.days.map((d) => {
            const key = d.toDateString();
            return (
              <div key={key} {...dropProps(key, d)} className={cn("min-h-40 rounded-lg border p-1.5", dragOver === key && "bg-primary/10", sameDay(d, new Date()) && "border-primary")}>
                <button type="button" className="mb-1 text-xs font-medium" onClick={() => { setAnchor(d); setView("day"); }}>
                  {d.toLocaleDateString(undefined, { weekday: "short", day: "numeric" })}
                </button>
                <div className="space-y-1">{byDay(d).map((u) => <Chip key={u.id} u={u} onOpen={setOpenId} detailed />)}</div>
              </div>
            );
          })}
        </div>
      )}

      {view === "day" && (
        <div className="overflow-hidden rounded-lg border">
          {Array.from({ length: 24 }, (_, h) => {
            const key = `h${h}`;
            const list = byDay(anchor).filter((u) => when(u).getHours() === h);
            return (
              <div key={key} {...dropProps(key, anchor, h)} className={cn("flex min-h-10 border-b text-xs", dragOver === key && "bg-primary/10")}>
                <div className="w-14 shrink-0 border-r px-2 py-1 text-muted-foreground">{String(h).padStart(2, "0")}:00</div>
                <div className="flex flex-1 flex-wrap gap-1 p-1">{list.map((u) => <Chip key={u.id} u={u} onOpen={setOpenId} detailed />)}</div>
              </div>
            );
          })}
        </div>
      )}

      {(cal.data?.unscheduled.length ?? 0) > 0 && (
        <div className="space-y-1">
          <p className="text-xs font-medium">Not scheduled yet (drag onto a day)</p>
          <div className="flex flex-wrap gap-1">{cal.data!.unscheduled.map((u) => <Chip key={u.id} u={u} onOpen={setOpenId} detailed />)}</div>
        </div>
      )}
      {cal.isError && <p className="text-sm text-destructive">{cal.error instanceof Error ? cal.error.message : "Could not load the calendar"}</p>}

      <UploadDetailDialog id={openId} onClose={() => setOpenId(null)} />
      <PublishDialog open={creating} onOpenChange={setCreating} initialMode="manual" />
    </div>
  );
}

function Chip({ u, onOpen, detailed = false }: { u: YoutubeUploadDto; onOpen: (id: string) => void; detailed?: boolean }) {
  const movable = MOVABLE.includes(u.status);
  const t = u.publishAt || u.publishedAt ? hhmm(when(u)) : "";
  return (
    <button
      type="button"
      draggable={movable}
      onDragStart={(e) => {
        e.dataTransfer.setData("text/youtube-upload", u.id);
        e.dataTransfer.effectAllowed = "move";
      }}
      onClick={() => onOpen(u.id)}
      title={`${u.title} · ${YT_STATUS_LABELS[u.status]}${movable ? " · drag to reschedule" : ""}`}
      className={cn("flex w-full items-center gap-1 truncate rounded px-1.5 py-0.5 text-left text-[11px]", STATUS_STYLE[u.status], movable && "cursor-grab active:cursor-grabbing")}
    >
      {u.origin === "agent" && <Bot className="h-3 w-3 shrink-0" />}
      {t && <span className="shrink-0 font-medium">{t}</span>}
      <span className="truncate">{u.title}</span>
      {detailed && <span className="ml-auto shrink-0 opacity-70">{u.kind === "short" ? "S" : "V"}</span>}
    </button>
  );
}
