"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Download, Eye, Film, ImageIcon, Loader2, PanelBottom, Trash2, Upload, Wand2 } from "lucide-react";
import {
  STRIP_CORNERS,
  STRIP_MAX_LAYERS,
  STRIP_SIZES,
  STRIP_TEMPLATES,
  STRIP_TEMPLATE_INFO,
  STRIP_TIMING_MODES,
  creatorStripSettingsSchema,
  stripLayerSchema,
  stripSettingsProblems,
  type CreatorStripDto,
  type CreatorStripSettings,
  type StripContent,
  type StripLayer,
  type StripTemplate,
} from "@catgpt/types";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { RequireAuth } from "@/components/require-auth";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { ApiRequestError } from "@/lib/api";
import { useDeleteStrip, usePreviewStrip, useRenderStrip, useStrip, useStripOptions, useStrips, useUploadStrip } from "@/lib/creator-strip-hooks";
import { cn } from "@/lib/utils";
import { CardMock, StripMock, StripTimeline } from "./strip-mock";

const errText = (e: unknown, f: string) => (e instanceof ApiRequestError ? e.message : f);
const busy = (s: string) => s === "queued" || s === "rendering";
const fmtSec = (s: number | null) => (s === null ? "" : s >= 60 ? `${Math.floor(s / 60)}m ${Math.round(s % 60)}s` : `${Math.round(s)}s`);
const fmtMb = (b: number | null) => (b === null ? "" : `${(b / 1024 / 1024).toFixed(1)} MB`);

export function CreatorStripView() {
  return (
    <RequireAuth>
      <div className="app-safe-screen flex flex-col">
        <header className="flex items-center gap-3 border-b px-3 py-2.5 sm:px-4">
          <Button variant="ghost" size="icon" asChild>
            <Link href="/" aria-label="Back to studio"><ArrowLeft /></Link>
          </Button>
          <div className="min-w-0 flex-1">
            <h1 className="flex items-center gap-1.5 font-display text-lg font-semibold leading-tight tracking-tight"><PanelBottom className="size-5" /> Creator Strip</h1>
            <p className="truncate text-xs text-muted-foreground">Add your brand strip to a creator&apos;s video or post, then send the finished file back</p>
          </div>
          <NotificationBell />
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-6xl space-y-4 px-3 py-4 sm:px-4 sm:py-6">
            <Body />
          </div>
        </main>
      </div>
    </RequireAuth>
  );
}

function Body() {
  const [openId, setOpenId] = useState<string | null>(null);
  if (openId) return <Editor key={openId} id={openId} onBack={() => setOpenId(null)} />;
  return (
    <>
      <UploadCard onUploaded={setOpenId} />
      <StripList onOpen={setOpenId} />
    </>
  );
}

/* --------------------------------- upload --------------------------------- */

function UploadCard({ onUploaded }: { onUploaded: (id: string) => void }) {
  const options = useStripOptions();
  const upload = useUploadStrip();
  const [pct, setPct] = useState<number | null>(null);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const maxMb = options.data?.maxUploadMb ?? 500;

  const send = (file: File | undefined) => {
    if (!file) return;
    if (file.size > maxMb * 1024 * 1024) return toast.error(`This file is ${fmtMb(file.size)}; the limit is ${maxMb} MB`);
    setPct(0);
    upload.mutate(
      { file, onProgress: (f) => setPct(Math.round(f * 100)) },
      {
        onSuccess: (d) => onUploaded(d.id),
        onError: (e) => toast.error(errText(e, "Upload failed")),
        onSettled: () => setPct(null),
      },
    );
  };

  return (
    <Card
      className={cn("space-y-3 border-dashed p-6 text-center transition-colors", drag && "bg-accent/40")}
      onDragOver={(e) => {
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        send(e.dataTransfer.files[0]);
      }}
    >
      <Upload className="mx-auto size-8 text-muted-foreground" />
      <div>
        <p className="font-semibold">Upload the creator&apos;s video or post</p>
        <p className="text-xs text-muted-foreground">
          MP4, MOV, JPG or PNG, up to {maxMb} MB{options.data ? ` and ${Math.round(options.data.maxDurationSec / 60)} minutes` : ""}. The strip is added on the server, so your laptop does no rendering.
        </p>
      </div>
      {options.data?.ffmpegMissing && <p className="text-xs text-destructive">ffmpeg is not installed on the server yet, so renders will fail until it is.</p>}
      {pct !== null ? (
        <div className="mx-auto max-w-sm space-y-1">
          <Progress value={pct} />
          <p className="text-xs text-muted-foreground">{pct < 100 ? `Uploading ${pct}%` : "Reading the file…"}</p>
        </div>
      ) : (
        <Button onClick={() => input.current?.click()}><Upload /> Choose file</Button>
      )}
      <input ref={input} type="file" accept="video/*,image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => send(e.target.files?.[0] ?? undefined)} />
    </Card>
  );
}

/* ---------------------------------- list ---------------------------------- */

function StatusTag({ s }: { s: CreatorStripDto }) {
  const map: Record<string, string> = { draft: "Not rendered", queued: "Waiting", rendering: `Rendering ${s.progress}%`, completed: "Ready", failed: "Failed" };
  return <span className={cn("rounded-full px-2 py-0.5 text-[11px]", s.status === "completed" ? "bg-emerald-500/15 text-emerald-600" : s.status === "failed" ? "bg-destructive/15 text-destructive" : "bg-muted text-muted-foreground")}>{map[s.status]}</span>;
}

function StripList({ onOpen }: { onOpen: (id: string) => void }) {
  const list = useStrips();
  const del = useDeleteStrip();
  if (list.isLoading) return <Skeleton className="h-32 w-full" />;
  const items = list.data ?? [];
  if (!items.length) return null;
  return (
    <Card className="divide-y">
      {items.map((s) => (
        <div key={s.id} className="flex flex-wrap items-center gap-3 p-3">
          {s.mediaKind === "video" ? <Film className="size-4 text-muted-foreground" /> : <ImageIcon className="size-4 text-muted-foreground" />}
          <button className="min-w-0 flex-1 text-left" onClick={() => onOpen(s.id)}>
            <p className="truncate text-sm font-medium">{s.creatorName || s.sourceName}</p>
            <p className="truncate text-xs text-muted-foreground">
              {s.creatorName ? `${s.sourceName} · ` : ""}
              {s.width}×{s.height}
              {s.durationSec ? ` · ${fmtSec(s.durationSec)}` : ""} · {new Date(s.createdAt).toLocaleString()}
            </p>
          </button>
          <StatusTag s={s} />
          {s.downloadUrl && (
            <Button size="sm" variant="outline" asChild>
              <a href={s.downloadUrl}><Download /> Download</a>
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={() => onOpen(s.id)}>Open</Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label="Delete"
            disabled={busy(s.status) || del.isPending}
            onClick={() => {
              if (confirm("Delete this upload and its finished file?")) del.mutate(s.id, { onError: (e) => toast.error(errText(e, "Could not delete")) });
            }}
          >
            <Trash2 />
          </Button>
        </div>
      ))}
    </Card>
  );
}

/* --------------------------------- editor --------------------------------- */

function Editor({ id, onBack }: { id: string; onBack: () => void }) {
  const q = useStrip(id);
  const options = useStripOptions();
  const preview = usePreviewStrip(id);
  const render = useRenderStrip(id);
  const [settings, setSettings] = useState<CreatorStripSettings | null>(null);
  const [creatorName, setCreatorName] = useState("");

  useEffect(() => {
    if (q.data && !settings) {
      setSettings(q.data.settings);
      setCreatorName(q.data.creatorName);
    }
  }, [q.data, settings]);

  const brand = useMemo(() => options.data?.brands.find((b) => b.id === settings?.brandId) ?? null, [options.data, settings?.brandId]);

  if (q.isLoading || !settings) return <Skeleton className="h-96 w-full" />;
  if (q.isError || !q.data) return <Card className="p-6 text-sm text-destructive">{errText(q.error, "Could not load this upload")}</Card>;
  const s = q.data;
  const w = s.width ?? 1080;
  const h = s.height ?? 1920;
  const isVideo = s.mediaKind === "video";
  const working = busy(s.status);
  const problems = stripSettingsProblems(settings, { kind: s.mediaKind, durationSec: s.durationSec });

  const setContent = (patch: Partial<StripContent>) => setSettings({ ...settings, content: { ...settings.content, ...patch } });
  const setLayer = (i: number, patch: Partial<StripLayer>) => setSettings({ ...settings, layers: settings.layers.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  const toggle = (t: StripTemplate) => {
    const idx = settings.layers.findIndex((l) => l.template === t);
    if (idx >= 0) return setSettings({ ...settings, layers: settings.layers.filter((_, j) => j !== idx) });
    if (settings.layers.length >= STRIP_MAX_LAYERS) return toast.error(`Up to ${STRIP_MAX_LAYERS} strips at once`);
    const layer = stripLayerSchema.parse({ template: t, timing: STRIP_TEMPLATE_INFO[t].card ? { seconds: 3 } : {} });
    setSettings({ ...settings, layers: [...settings.layers, layer] });
  };
  const body = () => ({ creatorName, settings: creatorStripSettingsSchema.parse(settings) });
  const onError = (e: unknown, f: string) => toast.error(errText(e, f));

  const intro = settings.layers.find((l) => l.template === "intro_card");
  const end = settings.layers.find((l) => l.template === "end_card");

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft /> All uploads</Button>
        <span className="truncate text-sm text-muted-foreground">
          {s.sourceName} · {w}×{h}
          {s.durationSec ? ` · ${fmtSec(s.durationSec)}` : ""}
        </span>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="space-y-4">
          <Card className="space-y-3 p-4">
            <h2 className="font-semibold">1. Where should the strip go?</h2>
            <p className="text-xs text-muted-foreground">Pick one or more. Tap again to remove.</p>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
              {STRIP_TEMPLATES.map((t) => {
                const info = STRIP_TEMPLATE_INFO[t];
                const on = settings.layers.some((l) => l.template === t);
                const disabled = info.videoOnly && !isVideo;
                const sample = stripLayerSchema.parse({ template: t });
                return (
                  <button
                    key={t}
                    type="button"
                    disabled={disabled}
                    onClick={() => toggle(t)}
                    title={info.hint}
                    className={cn("space-y-1 rounded-lg border p-1.5 text-left text-[11px] leading-tight transition", on ? "border-primary bg-primary/10 ring-1 ring-primary" : "hover:bg-accent", disabled && "opacity-40")}
                  >
                    {info.card ? (
                      <div className="flex items-center justify-center rounded-md bg-foreground/50 text-[10px] font-semibold text-background" style={{ aspectRatio: `${w} / ${h}` }}>{t === "intro_card" ? "Before" : "After"}</div>
                    ) : (
                      <StripMock w={w} h={h} layers={[sample]} content={settings.content} skeleton />
                    )}
                    <span className="block font-medium">{info.label}</span>
                  </button>
                );
              })}
            </div>
          </Card>

          <Card className="space-y-3 p-4">
            <h2 className="font-semibold">2. When should it show?</h2>
            {settings.layers.map((l, i) => (
              <LayerTiming key={`${l.template}-${i}`} layer={l} isVideo={isVideo} durationSec={s.durationSec} onChange={(p) => setLayer(i, p)} />
            ))}
            {isVideo && s.durationSec && <StripTimeline layers={settings.layers} durationSec={s.durationSec} />}
          </Card>

          <Card className="space-y-3 p-4">
            <h2 className="font-semibold">3. What does it say?</h2>
            <Input placeholder="Creator name (for your list, optional)" value={creatorName} maxLength={80} onChange={(e) => setCreatorName(e.target.value)} />
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="space-y-1 text-xs text-muted-foreground">
                Brand (for the logo)
                <Select value={settings.brandId ?? ""} onChange={(e) => setSettings({ ...settings, brandId: e.target.value || null })}>
                  <option value="">No brand</option>
                  {options.data?.brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </Select>
              </label>
              <div className="flex items-end gap-2">
                {brand && brand.colors.length > 0 && (
                  <Button variant="outline" size="sm" onClick={() => setContent({ background: brand.colors[0]!, accent: brand.colors[1] ?? brand.colors[0]! })}>Use brand colours</Button>
                )}
                {brand && !brand.logoUrl && <span className="text-xs text-muted-foreground">This brand has no logo yet</span>}
              </div>
            </div>
            <Input placeholder="Headline, e.g. Elite Homes · 3BHK flats in Ongole" value={settings.content.headline} maxLength={80} onChange={(e) => setContent({ headline: e.target.value })} />
            <Input placeholder="Contact line, e.g. phone · RERA number · website" value={settings.content.subline} maxLength={140} onChange={(e) => setContent({ subline: e.target.value })} />
            {settings.layers.some((l) => l.template.startsWith("ticker")) && (
              <Textarea placeholder="Ticker text (empty = headline and contact line)" value={settings.content.tickerText} maxLength={300} onChange={(e) => setContent({ tickerText: e.target.value })} />
            )}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <ColorField label="Strip colour" value={settings.content.background} onChange={(v) => setContent({ background: v })} />
              <ColorField label="Text colour" value={settings.content.textColor} onChange={(v) => setContent({ textColor: v })} />
              <ColorField label="Accent line" value={settings.content.accent} onChange={(v) => setContent({ accent: v })} />
              <label className="space-y-1 text-xs text-muted-foreground">
                Size
                <Select value={settings.content.size} onChange={(e) => setContent({ size: e.target.value as StripContent["size"] })}>
                  {STRIP_SIZES.map((z) => <option key={z} value={z}>{z[0]!.toUpperCase() + z.slice(1)}</option>)}
                </Select>
              </label>
            </div>
            <label className="block space-y-1 text-xs text-muted-foreground">
              See-through: {Math.round((1 - settings.content.opacity) * 100)}%
              <input type="range" min={0.5} max={1} step={0.02} value={settings.content.opacity} onChange={(e) => setContent({ opacity: Number(e.target.value) })} className="w-full" />
            </label>
            {settings.layers.some((l) => l.template.startsWith("ticker")) && isVideo && (
              <label className="block space-y-1 text-xs text-muted-foreground">
                Ticker speed
                <input type="range" min={0.05} max={0.6} step={0.01} value={settings.content.tickerSpeed} onChange={(e) => setContent({ tickerSpeed: Number(e.target.value) })} className="w-full" />
              </label>
            )}
            <div className="flex flex-wrap gap-4 text-sm">
              <label className="flex items-center gap-2"><Switch checked={settings.content.showLogo} onCheckedChange={(v) => setContent({ showLogo: v })} /> Show logo</label>
              {isVideo && h / w >= 1.5 && (
                <label className="flex items-center gap-2" title="Moves bottom and top strips up/down so Instagram's caption and buttons don't cover them">
                  <Switch checked={settings.content.instagramSafe} onCheckedChange={(v) => setContent({ instagramSafe: v })} /> Keep clear of Instagram buttons
                </label>
              )}
            </div>
          </Card>
        </div>

        <div className="space-y-3 lg:sticky lg:top-4 lg:self-start">
          <Card className="space-y-3 p-3">
            <p className="text-xs text-muted-foreground">Live layout (fonts are approximate; use Exact preview to see the real render)</p>
            <StripMock w={w} h={h} layers={settings.layers} content={settings.content} logoUrl={brand?.logoUrl} className="mx-auto max-h-[60vh]">
              {s.sourceUrl &&
                (isVideo ? (
                  <video src={s.sourceUrl} className="absolute inset-0 size-full object-cover" muted loop autoPlay playsInline />
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={s.sourceUrl} alt="" className="absolute inset-0 size-full object-cover" />
                ))}
            </StripMock>
            {(intro || end) && (
              <div className="grid grid-cols-2 gap-2">
                {intro && <CardMock w={w} h={h} content={settings.content} logoUrl={brand?.logoUrl} label={`Intro ${intro.timing.seconds}s`} />}
                {end && <CardMock w={w} h={h} content={settings.content} logoUrl={brand?.logoUrl} label={`End ${end.timing.seconds}s`} />}
              </div>
            )}
            {problems.length > 0 && <ul className="space-y-0.5 text-xs text-destructive">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" disabled={working || preview.isPending || problems.length > 0} onClick={() => preview.mutate(body(), { onError: (e) => onError(e, "Preview failed") })}>
                {preview.isPending ? <Loader2 className="animate-spin" /> : <Eye />} Exact preview
              </Button>
              <Button
                disabled={working || render.isPending || problems.length > 0}
                onClick={() => render.mutate(body(), { onSuccess: () => toast.success("Rendering on the server"), onError: (e) => onError(e, "Could not start the render") })}
              >
                {working || render.isPending ? <Loader2 className="animate-spin" /> : <Wand2 />} {s.status === "completed" ? "Render again" : isVideo ? "Render video" : "Render image"}
              </Button>
            </div>
            {s.previewUrl && !preview.isPending && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={s.previewUrl} alt="Exact preview" className="w-full rounded-md border" />
            )}
          </Card>

          {(working || s.status === "completed" || s.status === "failed") && (
            <Card className="space-y-3 p-3">
              {working && (
                <>
                  <p className="text-sm font-medium">{s.status === "queued" ? "Waiting for the server…" : `Rendering ${s.progress}%`}</p>
                  <Progress value={s.status === "queued" ? null : s.progress} />
                  <p className="text-xs text-muted-foreground">You can leave this page; the render keeps going.</p>
                </>
              )}
              {s.status === "failed" && <p className="text-sm text-destructive">Render failed: {s.error}</p>}
              {s.status === "completed" && s.outputUrl && (
                <>
                  {isVideo ? (
                    <video src={s.outputUrl} controls playsInline className="mx-auto max-h-[60vh] w-full rounded-md bg-black" />
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={s.outputUrl} alt="Finished post" className="w-full rounded-md" />
                  )}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">
                      {fmtMb(s.outputSizeBytes)}
                      {s.outputDurationSec ? ` · ${fmtSec(s.outputDurationSec)}` : ""}
                    </span>
                    {s.downloadUrl && (
                      <Button asChild>
                        <a href={s.downloadUrl}><Download /> Download</a>
                      </Button>
                    )}
                  </div>
                </>
              )}
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="space-y-1 text-xs text-muted-foreground">
      {label}
      <div className="flex items-center gap-2">
        <input type="color" value={value} onChange={(e) => onChange(e.target.value.toUpperCase())} className="h-9 w-12 cursor-pointer rounded border bg-transparent" />
        <span className="font-mono text-[11px]">{value}</span>
      </div>
    </label>
  );
}

function LayerTiming({ layer, isVideo, durationSec, onChange }: { layer: StripLayer; isVideo: boolean; durationSec: number | null; onChange: (p: Partial<StripLayer>) => void }) {
  const info = STRIP_TEMPLATE_INFO[layer.template];
  const t = layer.timing;
  const num = (v: string, fallback: number) => (Number.isFinite(Number(v)) && v !== "" ? Number(v) : fallback);
  const modeLabel: Record<(typeof STRIP_TIMING_MODES)[number], string> = { whole: "Whole video", start: "First few seconds", end: "Last few seconds", range: "From … to …" };
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm">
      <span className="w-36 shrink-0 font-medium">{info.label}</span>
      {layer.template === "corner_badge" && (
        <Select className="w-auto" value={layer.corner} onChange={(e) => onChange({ corner: e.target.value as StripLayer["corner"] })} aria-label="Corner">
          {STRIP_CORNERS.map((c) => <option key={c} value={c}>{c.replace("-", " ")}</option>)}
        </Select>
      )}
      {info.card ? (
        <label className="flex items-center gap-1 text-xs text-muted-foreground">
          Length
          <Input type="number" className="w-20" min={1} max={15} value={t.seconds} onChange={(e) => onChange({ timing: { ...t, seconds: num(e.target.value, 3) } })} /> s
        </label>
      ) : !isVideo ? (
        <span className="text-xs text-muted-foreground">Image post: always shown</span>
      ) : (
        <>
          <Select className="w-auto" value={t.mode} onChange={(e) => onChange({ timing: { ...t, mode: e.target.value as typeof t.mode } })} aria-label="When">
            {STRIP_TIMING_MODES.map((m) => <option key={m} value={m}>{modeLabel[m]}</option>)}
          </Select>
          {(t.mode === "start" || t.mode === "end") && (
            <label className="flex items-center gap-1 text-xs text-muted-foreground">
              <Input type="number" className="w-20" min={1} max={600} value={t.seconds} onChange={(e) => onChange({ timing: { ...t, seconds: num(e.target.value, 5) } })} /> seconds
            </label>
          )}
          {t.mode === "range" && (
            <label className="flex items-center gap-1 text-xs text-muted-foreground">
              <Input type="number" className="w-20" min={0} max={durationSec ?? 7200} step={0.5} value={t.from} onChange={(e) => onChange({ timing: { ...t, from: num(e.target.value, 0) } })} />
              to
              <Input type="number" className="w-20" min={0} max={durationSec ?? 7200} step={0.5} value={t.to} onChange={(e) => onChange({ timing: { ...t, to: num(e.target.value, 5) } })} /> s
            </label>
          )}
        </>
      )}
    </div>
  );
}
