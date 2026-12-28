"use client";

/**
 * Daily videos: every day each switched-on channel gets an original video made
 * from what is trending in its niche. Nothing is uploaded until it is approved
 * here (or in the video's own details).
 */
import { useEffect, useMemo, useState } from "react";
import { Check, ChevronRight, Loader2, Pencil, RotateCcw, Trash2, X } from "lucide-react";
import {
  DEFAULT_DAILY_PLAN,
  REEL_LANGUAGES,
  YT_DAILY,
  type YoutubeDailyChannelDto,
  type YoutubeDailyPlan,
  type YoutubeDailyVideoDto,
  type YoutubeUploadDto,
} from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toaster";
import {
  formatInZone,
  useMakeDailyVideo,
  useRejectYoutubeUpload,
  useRemoveDailyVideo,
  useRetryDailyVideo,
  useSaveDailyPlan,
  useYoutubeDaily,
  useYoutubeUploadAction,
} from "@/lib/youtube-hooks";
import { BulkSetup } from "./daily-bulk";
import { REGIONS } from "./viral-tab";

const selectCls = "h-9 w-full rounded-md border bg-background px-2 text-sm";
const message = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");

export function DailyTab({ onOpen }: { onOpen: (uploadId: string) => void }) {
  const daily = useYoutubeDaily();
  if (daily.isError) return <p className="py-6 text-sm text-destructive">{message(daily.error)}</p>;
  if (!daily.data) return <Skeleton className="h-64 w-full" />;
  const { channels, videos } = daily.data;
  const review = videos.filter((v) => v.upload?.status === "awaiting_approval").sort((a, b) => a.slotAt.localeCompare(b.slotAt));
  const unfinished = videos.filter((v) => v.status !== "drafted");

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Each switched-on channel gets a new, original video about what is trending in its niche, ready for its next posting time. Nothing is uploaded until you approve it.
      </p>
      <Review videos={review} onOpen={onOpen} />
      {unfinished.length > 0 && <Unfinished videos={unfinished} />}
      <section className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-medium">Channels</h2>
          {channels.filter((c) => c.canManage).length > 1 && <BulkSetup channels={channels.filter((c) => c.canManage)} />}
        </div>
        <p className="text-xs text-muted-foreground">
          How often a channel gets a video follows its posting limits and preferred times under Channels & automation. A video is made up to {YT_DAILY.lookaheadHours} hours before its time.
        </p>
        {channels.length === 0 && <p className="text-sm text-muted-foreground">Connect a channel first, under Channels & automation.</p>}
        {channels.map((c) => (
          <ChannelPlan key={c.channelId} channel={c} startOpen={channels.length === 1} />
        ))}
      </section>
    </div>
  );
}

/* --------------------------------- review --------------------------------- */

function Review({ videos, onOpen }: { videos: YoutubeDailyVideoDto[]; onOpen: (uploadId: string) => void }) {
  const action = useYoutubeUploadAction();
  const reject = useRejectYoutubeUpload();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const uploads = useMemo(() => videos.map((v) => v.upload!), [videos]);
  const chosen = uploads.filter((u) => picked.has(u.id));
  const toggle = (id: string) =>
    setPicked((p) => {
      const next = new Set(p);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // One by one, so a failure is reported for its own video and the rest still go through.
  const approve = async (list: YoutubeUploadDto[]) => {
    setBusy(true);
    let done = 0;
    for (const u of list) {
      try {
        await action.mutateAsync({ id: u.id, action: "approve" });
        done++;
      } catch (e) {
        toast.error(`${u.title}: ${message(e)}`);
      }
    }
    if (done) toast.success(`${done} video${done === 1 ? "" : "s"} approved`);
    setPicked(new Set());
    setBusy(false);
  };

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center gap-2 space-y-0 p-4 pb-2">
        <CardTitle className="text-sm">Waiting for your approval ({uploads.length})</CardTitle>
        {uploads.length > 0 && (
          <div className="ml-auto flex gap-2">
            <Button size="sm" variant="ghost" onClick={() => setPicked(chosen.length === uploads.length ? new Set() : new Set(uploads.map((u) => u.id)))}>
              {chosen.length === uploads.length ? "Clear" : "Select all"}
            </Button>
            <Button size="sm" disabled={!chosen.length || busy} onClick={() => void approve(chosen)}>
              {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Check className="mr-1.5 h-4 w-4" />}
              Approve selected{chosen.length ? ` (${chosen.length})` : ""}
            </Button>
          </div>
        )}
      </CardHeader>
      <CardContent className="p-4 pt-0">
        {uploads.length === 0 && <p className="text-xs text-muted-foreground">Nothing to review. New videos appear here when they are ready.</p>}
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {videos.map((v) => {
            const u = v.upload!;
            return (
              <li key={v.id} className="flex flex-col gap-2 rounded-lg border p-2">
                <label className="flex items-center gap-2 text-xs">
                  <input type="checkbox" checked={picked.has(u.id)} onChange={() => toggle(u.id)} aria-label={`Select ${u.title}`} />
                  <span className="min-w-0 flex-1 truncate font-medium">{u.channelTitle}</span>
                </label>
                <div className="mx-auto aspect-[9/16] w-full max-w-[16rem] overflow-hidden rounded-md bg-black">
                  {u.previewUrl ? <video src={u.previewUrl} poster={u.thumbnailUrl ?? undefined} controls playsInline preload="metadata" className="h-full w-full object-contain" /> : null}
                </div>
                <p className="text-sm font-medium leading-snug">{u.title}</p>
                <p className="line-clamp-3 whitespace-pre-line text-xs text-muted-foreground">{u.description}</p>
                <p className="text-[11px] text-muted-foreground">Posts {formatInZone(u.publishAt, u.timezone)} · made for ${v.costUsd.toFixed(2)}</p>
                {v.sources.length > 0 && (
                  <details className="text-[11px] text-muted-foreground">
                    <summary className="cursor-pointer">What was trending</summary>
                    <ul className="mt-1 space-y-0.5">
                      {v.sources.map((s) => (
                        <li key={s.url}><a href={s.url} target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">{s.title}</a></li>
                      ))}
                    </ul>
                  </details>
                )}
                <div className="mt-auto flex gap-1">
                  <Button size="sm" className="flex-1" disabled={busy} onClick={() => void approve([u])}>Approve</Button>
                  <Button size="icon" variant="outline" aria-label="Edit details" title="Edit details" onClick={() => onOpen(u.id)}><Pencil className="h-4 w-4" /></Button>
                  <Button size="icon" variant="outline" aria-label="Reject" title="Reject" disabled={busy} onClick={() => reject.mutate({ id: u.id }, { onSuccess: () => toast.success("Rejected"), onError: (e) => toast.error(message(e)) })}>
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

/* ------------------------------- in progress ------------------------------ */

function Unfinished({ videos }: { videos: YoutubeDailyVideoDto[] }) {
  const retry = useRetryDailyVideo();
  const remove = useRemoveDailyVideo();
  return (
    <Card>
      <CardHeader className="p-4 pb-2"><CardTitle className="text-sm">Being made and problems</CardTitle></CardHeader>
      <CardContent className="space-y-2 p-4 pt-0">
        {videos.map((v) => {
          const failed = v.status === "failed";
          return (
            <div key={v.id} className="flex items-start gap-2 text-sm">
              {!failed && <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-muted-foreground" />}
              <div className="min-w-0 flex-1">
                <p className="truncate">{v.channelTitle}{v.topic ? ` · ${v.topic}` : ""}</p>
                <p className={failed ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
                  {failed ? v.error : v.status === "planned" ? "Looking at what is trending" : (v.stage ?? "Making the video")}
                </p>
              </div>
              {failed && (
                <Button size="sm" variant="outline" disabled={retry.isPending} onClick={() => retry.mutate(v.id, { onError: (e) => toast.error(message(e)) })}>
                  <RotateCcw className="mr-1.5 h-3.5 w-3.5" />Retry
                </Button>
              )}
              {v.status !== "rendering" && (
                <Button size="icon" variant="ghost" aria-label="Remove" title="Remove" onClick={() => remove.mutate(v.id, { onError: (e) => toast.error(message(e)) })}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              )}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

/* --------------------------------- channels ------------------------------- */

function ChannelPlan({ channel, startOpen }: { channel: YoutubeDailyChannelDto; startOpen: boolean }) {
  const [plan, setPlan] = useState<YoutubeDailyPlan>(channel.plan ?? { ...DEFAULT_DAILY_PLAN, niche: "" });
  const save = useSaveDailyPlan();
  const make = useMakeDailyVideo();
  useEffect(() => {
    if (channel.plan) setPlan(channel.plan);
  }, [channel.plan]);

  const set = <K extends keyof YoutubeDailyPlan>(k: K, v: YoutubeDailyPlan[K]) => setPlan((p) => ({ ...p, [k]: v }));
  const valid = plan.niche.trim().length >= 3;
  const changed = !channel.plan || (Object.keys(plan) as (keyof YoutubeDailyPlan)[]).some((k) => plan[k] !== channel.plan![k]);
  const submit = () =>
    save.mutate({ channelId: channel.channelId, plan }, { onSuccess: () => toast.success("Saved"), onError: (e) => toast.error(message(e)) });

  return (
    <details className="group rounded-lg border" open={startOpen}>
      <summary className="flex cursor-pointer list-none items-center gap-2 p-3 text-sm [&::-webkit-details-marker]:hidden">
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
        <span className="flex min-w-0 flex-1 flex-col gap-x-2 sm:flex-row sm:items-baseline">
          <span className="shrink-0 font-medium">{channel.title}</span>
          <span className="min-w-0 text-xs text-muted-foreground">{channel.status}</span>
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">${channel.monthSpendUsd.toFixed(2)} of ${channel.monthLimitUsd} this month</span>
      </summary>
      <div className="space-y-3 border-t p-3">
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={plan.enabled} disabled={!channel.canManage} onCheckedChange={(v) => set("enabled", v)} aria-label="Make a video every day" />
          Make videos for this channel
        </label>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Niche (what the channel is about)" wide>
            <Input value={plan.niche} maxLength={80} disabled={!channel.canManage} onChange={(e) => set("niche", e.target.value)} placeholder="ocean facts, street food, space news" />
          </Field>
          <Field label="Trending in">
            <select className={selectCls} value={plan.region} disabled={!channel.canManage} onChange={(e) => set("region", e.target.value)}>
              {REGIONS.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
            </select>
          </Field>
          <Field label="Language">
            <select className={selectCls} value={plan.language} disabled={!channel.canManage} onChange={(e) => set("language", e.target.value as YoutubeDailyPlan["language"])}>
              {REEL_LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
            </select>
          </Field>
          <Field label="Length">
            <select className={selectCls} value={plan.durationSec} disabled={!channel.canManage} onChange={(e) => set("durationSec", Number(e.target.value) as YoutubeDailyPlan["durationSec"])}>
              {[15, 30, 45, 60].map((s) => <option key={s} value={s}>{s} seconds</option>)}
            </select>
          </Field>
          <Field label="Voice">
            <select className={selectCls} value={plan.voiceProvider} disabled={!channel.canManage} onChange={(e) => set("voiceProvider", e.target.value as YoutubeDailyPlan["voiceProvider"])}>
              <option value="auto">Automatic (best available)</option>
              <option value="openai">OpenAI (cheaper)</option>
              <option value="elevenlabs">ElevenLabs</option>
            </select>
          </Field>
          <Field label="AI pictures when no stock fits (costs more)">
            <Switch checked={plan.allowAiImages} disabled={!channel.canManage} onCheckedChange={(v) => set("allowAiImages", v)} aria-label="Allow AI pictures" />
          </Field>
        </div>
        {channel.canManage ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={!valid || !changed || save.isPending} onClick={submit}>{save.isPending ? "Saving" : "Save"}</Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!channel.plan || changed || make.isPending}
              onClick={() => make.mutate(channel.channelId, { onSuccess: () => toast.success("Making a video. It appears above when ready."), onError: (e) => toast.error(message(e)) })}
            >
              Make one now
            </Button>
            <span className="text-xs text-muted-foreground">Posts up to {channel.maxPerDay} a day, {channel.maxPerWeek} a week ({channel.timezone}).</span>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Only the channel owner can change this.</p>
        )}
      </div>
    </details>
  );
}

function Field({ label, wide, children }: { label: string; wide?: boolean; children: React.ReactNode }) {
  return (
    <div className={wide ? "space-y-1 sm:col-span-2" : "space-y-1"}>
      <p className="text-xs text-muted-foreground">{label}</p>
      {children}
    </div>
  );
}
