"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import QRCode from "qrcode";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, Copy, Download, ExternalLink, Loader2, MessageSquareWarning, Plus, QrCode, Star, Trash2 } from "lucide-react";
import { REVIEW_DEFAULT_MIN_STARS, type ReviewDashboardDto, type ReviewFeedbackDto, type ReviewLocationDto, type ReviewStatsDto } from "@catgpt/types";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { RequireAuth } from "@/components/require-auth";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { ApiRequestError, apiFetch } from "@/lib/api";
import { useBrands } from "@/lib/hooks";
import { cn } from "@/lib/utils";

const errText = (e: unknown, f: string) => (e instanceof ApiRequestError ? e.message : f);
const copy = (t: string) => void navigator.clipboard?.writeText(t).then(() => toast.success("Copied"), () => toast.error("Could not copy"));

export function ReviewQrView() {
  return (
    <RequireAuth>
      <div className="app-safe-screen flex flex-col">
        <header className="flex items-center gap-3 border-b px-3 py-2.5 sm:px-4">
          <Button variant="ghost" size="icon" asChild>
            <Link href="/" aria-label="Back to studio"><ArrowLeft /></Link>
          </Button>
          <div className="min-w-0 flex-1">
            <h1 className="flex items-center gap-1.5 font-display text-lg font-semibold leading-tight tracking-tight"><QrCode className="size-5" /> Review QR</h1>
            <p className="truncate text-xs text-muted-foreground">Turn happy customers into Google reviews; catch unhappy ones privately</p>
          </div>
          <NotificationBell />
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-5xl space-y-4 px-3 py-4 sm:px-4 sm:py-6">
            <Body />
          </div>
        </main>
      </div>
    </RequireAuth>
  );
}

function Body() {
  const brands = useBrands();
  const [pick, setPick] = useState<string | null>(null);
  if (brands.isLoading) return <Skeleton className="h-40 w-full" />;
  const list = brands.data ?? [];
  const brand = list.find((b) => b.id === pick) ?? list[0];
  if (!brand) return <Card className="p-6 text-sm">Review QR works per brand. <Link className="underline" href="/brand">Create a brand</Link> first.</Card>;
  return (
    <>
      {list.length > 1 && (
        <Select className="w-auto min-w-56" value={brand.id} onChange={(e) => setPick(e.target.value)} aria-label="Brand">
          {list.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </Select>
      )}
      <Dashboard key={brand.id} brandId={brand.id} />
    </>
  );
}

function Dashboard({ brandId }: { brandId: string }) {
  const qc = useQueryClient();
  const key = ["review-qr", brandId];
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<ReviewDashboardDto>(`/review-qr?brandId=${encodeURIComponent(brandId)}`) });
  const refresh = () => void qc.invalidateQueries({ queryKey: key });
  if (q.isLoading) return <Skeleton className="h-60 w-full" />;
  if (q.isError || !q.data) return <Card className="p-6 text-sm text-destructive">{errText(q.error, "Could not load Review QR")}</Card>;
  const d = q.data;
  return (
    <>
      <Totals s={d.totals} />
      <NewLocation brandId={brandId} onSaved={refresh} first={d.locations.length === 0} />
      {d.locations.map((l) => <Location key={l.id} loc={l} onChanged={refresh} />)}
      <Trend trend={d.trend} />
      <Inbox items={d.feedback} onChanged={refresh} />
    </>
  );
}

function Stat({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded-lg border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-xl font-semibold">{value}</p>
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

function Totals({ s }: { s: ReviewStatsDto }) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
      <Stat label="QR scans" value={s.scans} />
      <Stat label="Ratings" value={s.ratings} hint={s.averageRating !== null ? `${s.averageRating} average` : undefined} />
      <Stat label="Sent to Google" value={s.sentToGoogle} hint={s.conversionPct !== null ? `${s.conversionPct}% of ${s.positive} happy` : undefined} />
      <Stat label="Private feedback" value={s.private} />
      <Stat label="Rated 5 stars" value={s.distribution[4]} />
    </div>
  );
}

function Fields({ v, set }: { v: Draft; set: (d: Draft) => void }) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <Input placeholder="Branch name (e.g. Banjara Hills)" value={v.name} maxLength={120} onChange={(e) => set({ ...v, name: e.target.value })} />
      <Input placeholder="Google review link (g.page/... or search.google.com/local/writereview?placeid=...)" value={v.url} onChange={(e) => set({ ...v, url: e.target.value })} />
      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        Send to Google from
        <Select className="w-auto" value={v.min} onChange={(e) => set({ ...v, min: Number(e.target.value) })}>
          {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} star{n > 1 ? "s" : ""} and above</option>)}
        </Select>
      </label>
      <Input placeholder="SEO keywords, comma separated (optional)" value={v.keywords} onChange={(e) => set({ ...v, keywords: e.target.value })} />
      <Textarea className="sm:col-span-2" placeholder="Customize the AI prompt: tone, language, what to highlight (optional)" maxLength={800} value={v.style} onChange={(e) => set({ ...v, style: e.target.value })} />
    </div>
  );
}

interface Draft { name: string; url: string; min: number; keywords: string; style: string }
const blank: Draft = { name: "", url: "", min: REVIEW_DEFAULT_MIN_STARS, keywords: "", style: "" };
const body = (d: Draft) => ({ name: d.name, googleReviewUrl: d.url, minPublicStars: d.min, promptStyle: d.style, keywords: d.keywords.split(",").map((k) => k.trim()).filter(Boolean) });

function NewLocation({ brandId, onSaved, first }: { brandId: string; onSaved: () => void; first: boolean }) {
  const [open, setOpen] = useState(first);
  const [d, setD] = useState(blank);
  const save = useMutation({
    mutationFn: () => apiFetch("/review-qr/locations", { method: "POST", json: { brandId, ...body(d) } }),
    onSuccess: () => { setD(blank); setOpen(false); onSaved(); toast.success("QR code created"); },
    onError: (e) => toast.error(errText(e, "Could not create")),
  });
  if (!open) return <Button variant="outline" onClick={() => setOpen(true)}><Plus /> Add branch QR</Button>;
  return (
    <Card className="space-y-3 p-4">
      <h2 className="text-sm font-semibold">New branch QR</h2>
      <Fields v={d} set={setD} />
      <div className="flex gap-2">
        <Button disabled={save.isPending || !d.name.trim() || !d.url.trim()} onClick={() => save.mutate()}>{save.isPending && <Loader2 className="animate-spin" />} Create QR</Button>
        {!first && <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>}
      </div>
    </Card>
  );
}

function Location({ loc, onChanged }: { loc: ReviewLocationDto; onChanged: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [edit, setEdit] = useState(false);
  const [d, setD] = useState<Draft>({ name: loc.name, url: loc.googleReviewUrl, min: loc.minPublicStars, keywords: loc.keywords.join(", "), style: loc.promptStyle });
  useEffect(() => {
    if (canvas.current) void QRCode.toCanvas(canvas.current, loc.url, { width: 200, margin: 2 });
  }, [loc.url]);
  const patch = useMutation({
    mutationFn: (b: object) => apiFetch(`/review-qr/locations/${loc.id}`, { method: "PATCH", json: b }),
    onSuccess: () => { setEdit(false); onChanged(); },
    onError: (e) => toast.error(errText(e, "Could not save")),
  });
  const del = useMutation({
    mutationFn: () => apiFetch(`/review-qr/locations/${loc.id}`, { method: "DELETE" }),
    onSuccess: onChanged,
    onError: (e) => toast.error(errText(e, "Could not delete")),
  });
  const download = async () => {
    const url = await QRCode.toDataURL(loc.url, { width: 1024, margin: 2 });
    const a = document.createElement("a");
    a.href = url;
    a.download = `review-qr-${loc.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.png`;
    a.click();
  };
  const s = loc.stats;
  return (
    <Card className={cn("p-4", !loc.active && "opacity-70")}>
      <div className="flex flex-col gap-4 sm:flex-row">
        <div className="shrink-0 text-center">
          <canvas ref={canvas} className="mx-auto rounded-lg border bg-white" width={200} height={200} />
          <div className="mt-2 flex justify-center gap-1">
            <Button size="sm" variant="outline" onClick={() => void download()}><Download /> PNG</Button>
            <Button size="sm" variant="outline" onClick={() => copy(loc.url)}><Copy /> Link</Button>
            <Button size="sm" variant="outline" asChild><a href={loc.url} target="_blank" rel="noreferrer" aria-label="Open page"><ExternalLink /></a></Button>
          </div>
        </div>
        <div className="min-w-0 flex-1 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="truncate font-semibold">{loc.name} {!loc.active && <span className="text-xs font-normal text-muted-foreground">(paused)</span>}</h2>
              <p className="text-xs text-muted-foreground">{loc.minPublicStars}+ stars go to Google, below that stays private</p>
            </div>
            <div className="flex shrink-0 gap-1">
              <Button size="sm" variant="ghost" onClick={() => setEdit((v) => !v)}>{edit ? "Close" : "Edit"}</Button>
              <Button size="sm" variant="ghost" onClick={() => patch.mutate({ active: !loc.active })}>{loc.active ? "Pause" : "Resume"}</Button>
              <Button size="sm" variant="ghost" aria-label="Delete" disabled={del.isPending} onClick={() => confirm(`Delete "${loc.name}" and its history? Printed QR codes will stop working.`) && del.mutate()}><Trash2 /></Button>
            </div>
          </div>
          <div className="grid grid-cols-4 gap-2 text-center text-xs">
            <Mini label="Scans" v={s.scans} /><Mini label="Ratings" v={s.ratings} /><Mini label="To Google" v={s.sentToGoogle} /><Mini label="Private" v={s.private} />
          </div>
          <Bars dist={s.distribution} />
          {edit && (
            <div className="space-y-2 border-t pt-3">
              <Fields v={d} set={setD} />
              <Button disabled={patch.isPending} onClick={() => patch.mutate(body(d))}>{patch.isPending && <Loader2 className="animate-spin" />} Save</Button>
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}

const Mini = ({ label, v }: { label: string; v: number }) => (
  <div className="rounded-md bg-muted/50 py-1.5"><p className="text-base font-semibold">{v}</p><p className="text-[11px] text-muted-foreground">{label}</p></div>
);

function Bars({ dist }: { dist: number[] }) {
  const max = Math.max(1, ...dist);
  return (
    <div className="space-y-0.5">
      {[4, 3, 2, 1, 0].map((i) => (
        <div key={i} className="flex items-center gap-2 text-[11px] text-muted-foreground">
          <span className="flex w-6 items-center gap-0.5">{i + 1}<Star className="size-3" /></span>
          <div className="h-1.5 flex-1 overflow-hidden rounded bg-muted"><div className={cn("h-full", i >= 3 ? "bg-emerald-500" : "bg-amber-500")} style={{ width: `${(dist[i]! / max) * 100}%` }} /></div>
          <span className="w-6 text-right">{dist[i]}</span>
        </div>
      ))}
    </div>
  );
}

function Trend({ trend }: { trend: ReviewDashboardDto["trend"] }) {
  const max = Math.max(1, ...trend.map((t) => t.positive + t.private));
  if (!trend.some((t) => t.positive + t.private)) return null;
  return (
    <Card className="p-4">
      <h2 className="text-sm font-semibold">Last 30 days</h2>
      <div className="mt-3 flex h-24 items-end gap-0.5" role="img" aria-label="Ratings per day">
        {trend.map((t) => (
          <div key={t.date} title={`${t.date}: ${t.positive} to Google, ${t.private} private`} className="flex flex-1 flex-col justify-end">
            <div className="bg-amber-500" style={{ height: `${(t.private / max) * 96}px` }} />
            <div className="bg-emerald-500" style={{ height: `${(t.positive / max) * 96}px` }} />
          </div>
        ))}
      </div>
      <p className="mt-2 text-[11px] text-muted-foreground"><span className="text-emerald-600">Green</span> = happy customers sent to Google, <span className="text-amber-600">amber</span> = private feedback</p>
    </Card>
  );
}

function Inbox({ items, onChanged }: { items: ReviewFeedbackDto[]; onChanged: () => void }) {
  const set = useMutation({
    mutationFn: (v: { id: string; status: "new" | "resolved" }) => apiFetch(`/review-qr/feedback/${v.id}`, { method: "PATCH", json: { status: v.status } }),
    onSuccess: onChanged,
    onError: (e) => toast.error(errText(e, "Could not update")),
  });
  return (
    <Card className="p-4">
      <h2 className="flex items-center gap-1.5 text-sm font-semibold"><MessageSquareWarning className="size-4" /> Private feedback</h2>
      {items.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">Nothing yet. Low ratings land here instead of on Google.</p>
      ) : (
        <ul className="mt-3 divide-y">
          {items.map((f) => (
            <li key={f.id} className={cn("flex items-start gap-3 py-3", f.status === "resolved" && "opacity-60")}>
              <div className="min-w-0 flex-1">
                <p className="text-xs text-muted-foreground">
                  {f.rating}<Star className="mb-0.5 inline size-3" /> · {f.locationName} · {new Date(f.createdAt).toLocaleDateString()}
                  {f.name && ` · ${f.name}`}
                  {f.phone && <> · <a className="underline" href={`tel:${f.phone}`}>{f.phone}</a></>}
                </p>
                <p className="mt-1 whitespace-pre-wrap text-sm">{f.message}</p>
              </div>
              <Button size="sm" variant="outline" disabled={set.isPending} onClick={() => set.mutate({ id: f.id, status: f.status === "new" ? "resolved" : "new" })}>
                {f.status === "new" ? <><Check /> Resolve</> : "Reopen"}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
