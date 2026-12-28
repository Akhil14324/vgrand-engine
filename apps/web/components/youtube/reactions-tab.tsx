"use client";

/**
 * Reactions: creators send their own videos through a channel's link with their
 * permission; add your reaction, and the finished video waits for approval.
 */
import { useState } from "react";
import { Check, Copy, Loader2, Pencil, Trash2, Upload, Video, X } from "lucide-react";
import { CLIP_LAYOUTS, CLIP_LAYOUT_LABELS, type ClipLayout, type ClipRenderSettings, type YoutubeClipDto, type YoutubeClipLinkDto } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { formatInZone, useDeleteClip, useRejectYoutubeUpload, useRenderClip, useSetClipLink, useUploadReaction, useYoutubeClips, useYoutubeUploadAction } from "@/lib/youtube-hooks";
import { ReactionRecorder } from "./reaction-recorder";
import { StatusBadge } from "./upload-detail";

const selectCls = "h-9 w-full rounded-md border bg-background px-2 text-sm";
const message = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");
const failed = { onError: (e: unknown) => toast.error(message(e)) };

export function ReactionsTab({ onOpen }: { onOpen: (uploadId: string) => void }) {
  const data = useYoutubeClips();
  if (data.isError) return <p className="py-6 text-sm text-destructive">{message(data.error)}</p>;
  if (!data.data) return <Skeleton className="h-64 w-full" />;
  const { links, clips } = data.data;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Send a creator your channel&apos;s upload link. They send their own video and give permission; you add your reaction, and it is posted with their name on it once you approve.
      </p>
      <Links links={links.filter((l) => l.canManage)} startOpen={clips.length === 0} />
      {clips.length === 0 && <p className="text-sm text-muted-foreground">No videos yet. They appear here when a creator sends one.</p>}
      {clips.map((c) => <Clip key={c.id} clip={c} onOpen={onOpen} />)}
    </div>
  );
}

function Links({ links, startOpen }: { links: YoutubeClipLinkDto[]; startOpen: boolean }) {
  const set = useSetClipLink();
  const [open, setOpen] = useState(startOpen);
  const copy = (path: string) =>
    void navigator.clipboard.writeText(`${window.location.origin}${path}`).then(() => toast.success("Link copied"), () => toast.error("Could not copy"));
  return (
    <Card>
      <CardHeader className="p-4 pb-2">
        <button type="button" className="text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
          <CardTitle className="text-sm">Upload links {open ? "▾" : "▸"}</CardTitle>
        </button>
      </CardHeader>
      {open && (
        <CardContent className="space-y-2 p-4 pt-0 text-sm">
          {links.length === 0 && <p className="text-muted-foreground">Connect a channel you manage first.</p>}
          {links.map((l) => (
            <div key={l.channelId} className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 truncate">{l.channelTitle}</span>
              {l.path ? (
                <>
                  <Button size="sm" variant="outline" onClick={() => copy(l.path!)}><Copy className="mr-1.5 h-3.5 w-3.5" />Copy link</Button>
                  <Button size="sm" variant="ghost" disabled={set.isPending} onClick={() => set.mutate({ channelId: l.channelId, on: false }, failed)}>Turn off</Button>
                </>
              ) : (
                <Button size="sm" variant="outline" disabled={set.isPending} onClick={() => set.mutate({ channelId: l.channelId, on: true }, failed)}>Create link</Button>
              )}
            </div>
          ))}
          <p className="text-xs text-muted-foreground">Anyone with a link can send a video to it, so share it only with creators. Turning it off stops it at once.</p>
        </CardContent>
      )}
    </Card>
  );
}

function Clip({ clip, onOpen }: { clip: YoutubeClipDto; onOpen: (uploadId: string) => void }) {
  const upload = clip.upload;
  const onYoutube = upload?.status === "published" || upload?.status === "uploading" || Boolean(upload?.youtubeVideoId);
  const [s, setS] = useState<ClipRenderSettings>(
    clip.settings ?? { layout: clip.reactionUrl ? "stacked" : "full", title: "", hook: "", description: "", trimStartSec: 0, trimEndSec: null, clipVolume: 0.35 },
  );
  const [recording, setRecording] = useState(false);
  const react = useUploadReaction();
  const render = useRenderClip();
  const remove = useDeleteClip();
  const action = useYoutubeUploadAction();
  const reject = useRejectYoutubeUpload();
  const set = <K extends keyof ClipRenderSettings>(k: K, v: ClipRenderSettings[K]) => setS((p) => ({ ...p, [k]: v }));
  const sendReaction = (file: File) =>
    react.mutate({ id: clip.id, file }, {
      onSuccess: () => {
        toast.success("Reaction saved");
        setRecording(false);
        setS((p) => (p.layout === "full" ? { ...p, layout: "stacked" } : p));
      },
      ...failed,
    });
  const canRender = clip.canManage && !onYoutube && clip.status !== "rendering" && s.title.trim().length >= 3 && (s.layout === "full" || Boolean(clip.reactionUrl));

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center gap-2 space-y-0 p-4 pb-2">
        <CardTitle className="text-sm">{clip.creatorName} <span className="font-normal text-muted-foreground">({clip.creatorHandle}) for {clip.channelTitle}</span></CardTitle>
        {upload && <StatusBadge status={upload.status} />}
        <span className="ml-auto text-[11px] text-muted-foreground" title={clip.consentText}>Permission given {new Date(clip.consentAt).toLocaleDateString()}</span>
      </CardHeader>
      <CardContent className="grid gap-4 p-4 pt-0 md:grid-cols-[14rem_1fr_14rem]">
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">Their video ({Math.round(clip.durationSec)} s)</p>
          <video src={clip.videoUrl} controls playsInline preload="metadata" className="mx-auto aspect-[9/16] w-full max-w-[14rem] rounded bg-black object-contain" />
        </div>

        {clip.canManage && !onYoutube ? (
          <div className="space-y-2 text-sm">
            {recording ? (
              <ReactionRecorder clipUrl={clip.videoUrl} fromSec={s.trimStartSec} toSec={s.trimEndSec ?? clip.durationSec} onRecorded={sendReaction} onClose={() => setRecording(false)} />
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => setRecording(true)}><Video className="mr-1.5 h-4 w-4" />Record</Button>
                <Button size="sm" variant="outline" asChild>
                  <label className="cursor-pointer">
                    <Upload className="mr-1.5 h-4 w-4" />Upload reaction
                    <input type="file" accept="video/mp4,video/quicktime,video/webm" className="sr-only" onChange={(e) => e.target.files?.[0] && sendReaction(e.target.files[0])} />
                  </label>
                </Button>
                <span className="text-xs text-muted-foreground">{react.isPending ? "Saving your reaction" : clip.reactionUrl ? <a href={clip.reactionUrl} target="_blank" rel="noreferrer" className="underline">Reaction added</a> : "No reaction yet"}</span>
              </div>
            )}
            <select className={selectCls} aria-label="Layout" value={s.layout} onChange={(e) => set("layout", e.target.value as ClipLayout)}>
              {CLIP_LAYOUTS.map((l) => <option key={l} value={l}>{CLIP_LAYOUT_LABELS[l]}</option>)}
            </select>
            <Input value={s.title} maxLength={100} onChange={(e) => set("title", e.target.value)} placeholder="Video title" aria-label="Video title" />
            <Input value={s.hook} maxLength={80} onChange={(e) => set("hook", e.target.value)} placeholder="Headline on the video (optional)" aria-label="Headline on the video" />
            <Textarea value={s.description} maxLength={3000} rows={2} onChange={(e) => set("description", e.target.value)} placeholder="Description (the creator's credit is added for you)" aria-label="Description" />
            <div className="grid grid-cols-3 gap-2 text-xs">
              <label className="space-y-1">Start at (s)<Input type="number" min={0} step={0.5} value={s.trimStartSec} onChange={(e) => set("trimStartSec", Math.max(0, Number(e.target.value) || 0))} /></label>
              <label className="space-y-1">End at (s)<Input type="number" min={0} step={0.5} value={s.trimEndSec ?? ""} placeholder={String(Math.floor(clip.durationSec))} onChange={(e) => set("trimEndSec", Number(e.target.value) > 0 ? Number(e.target.value) : null)} /></label>
              <label className="space-y-1">Clip volume under you<input type="range" min={0} max={1} step={0.05} value={s.clipVolume} onChange={(e) => set("clipVolume", Number(e.target.value))} className="w-full" disabled={s.layout === "full"} /></label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" disabled={!canRender || render.isPending} onClick={() => render.mutate({ id: clip.id, settings: s }, failed)}>
                {clip.status === "rendering" && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                {clip.status === "rendering" ? "Making the video" : upload ? "Make it again" : "Make the video"}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="text-destructive"
                disabled={clip.status === "rendering" || remove.isPending}
                onClick={() => window.confirm("Delete this creator's video? It also leaves the calendar.") && remove.mutate(clip.id, failed)}
              >
                <Trash2 className="mr-1.5 h-4 w-4" />Delete
              </Button>
            </div>
            {clip.error && <p className="text-xs text-destructive">{clip.error}</p>}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {onYoutube ? "This video is on YouTube. If the creator withdraws permission, remove it there." : "Only the channel owner can edit this video."}
          </p>
        )}

        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">Finished video</p>
          {upload?.previewUrl ? (
            <>
              <video src={upload.previewUrl} controls playsInline preload="metadata" className="mx-auto aspect-[9/16] w-full max-w-[14rem] rounded bg-black object-contain" />
              <p className="text-[11px] text-muted-foreground">{upload.publishAt ? `Posts ${formatInZone(upload.publishAt, upload.timezone)}` : "No posting time yet"}</p>
              <div className="flex gap-1">
                {upload.status === "awaiting_approval" && (
                  <Button size="sm" className="flex-1" disabled={action.isPending} onClick={() => action.mutate({ id: upload.id, action: "approve" }, { onSuccess: () => toast.success("Approved"), ...failed })}>
                    <Check className="mr-1.5 h-4 w-4" />Approve
                  </Button>
                )}
                <Button size="icon" variant="outline" aria-label="Edit details" title="Edit details" onClick={() => onOpen(upload.id)}><Pencil className="h-4 w-4" /></Button>
                {upload.status === "awaiting_approval" && (
                  <Button size="icon" variant="outline" aria-label="Reject" title="Reject" onClick={() => reject.mutate({ id: upload.id }, { onSuccess: () => toast.success("Rejected"), ...failed })}><X className="h-4 w-4" /></Button>
                )}
              </div>
            </>
          ) : (
            <p className="text-xs text-muted-foreground">Not made yet.</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
