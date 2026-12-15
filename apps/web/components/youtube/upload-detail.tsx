"use client";

/** One YouTube item: preview, status, actions (approve, publish now, cancel, retry...) and its history. */
import { useState } from "react";
import { Bot, Check, Download, ExternalLink, Loader2, Pencil, RotateCcw, Send, Trash2, X } from "lucide-react";
import { YT_STATUS_LABELS, type YoutubeUploadDto } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { toast } from "@/components/ui/toaster";
import { cn } from "@/lib/utils";
import {
  formatInZone,
  STATUS_STYLE,
  useDeleteYoutubeUpload,
  useRejectYoutubeUpload,
  useYoutubeUpload,
  useYoutubeUploadAction,
  useYoutubeUploadEvents,
  type UploadAction,
} from "@/lib/youtube-hooks";
import { PublishDialog } from "./publish-dialog";

export function StatusBadge({ status, className }: { status: YoutubeUploadDto["status"]; className?: string }) {
  return <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium", STATUS_STYLE[status], className)}>{YT_STATUS_LABELS[status]}</span>;
}

export function UploadProgress({ u }: { u: YoutubeUploadDto }) {
  if (u.status !== "uploading" || !u.progress) return null;
  const pct = u.progress.bytesTotal ? Math.round((u.progress.bytesSent / u.progress.bytesTotal) * 100) : 0;
  return (
    <div className="space-y-1">
      <Progress value={pct} />
      <p className="text-[11px] text-muted-foreground">
        {u.youtubeVideoId ? "Uploaded; YouTube is processing it" : `Uploading ${pct}% (${(u.progress.bytesSent / 1_048_576).toFixed(1)} of ${(u.progress.bytesTotal / 1_048_576).toFixed(1)} MB)`}
      </p>
    </div>
  );
}

/** Opens the detail of an upload by id (fresh data, polled while uploading). */
export function UploadDetailDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const q = useYoutubeUpload(id);
  return (
    <Dialog open={!!id} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="pr-6">{q.data?.title ?? "Loading…"}</DialogTitle>
        </DialogHeader>
        {q.data ? <UploadDetail u={q.data} onGone={onClose} /> : <Loader2 className="h-5 w-5 animate-spin" />}
      </DialogContent>
    </Dialog>
  );
}

export function UploadDetail({ u, onGone }: { u: YoutubeUploadDto; onGone?: () => void }) {
  const action = useYoutubeUploadAction();
  const reject = useRejectYoutubeUpload();
  const del = useDeleteYoutubeUpload();
  const events = useYoutubeUploadEvents(u.id);
  const [editing, setEditing] = useState(false);

  const run = (a: UploadAction, ok: string) =>
    action.mutate({ id: u.id, action: a }, { onSuccess: () => toast.success(ok), onError: (e) => toast.error(e instanceof Error ? e.message : "Failed") });
  const editable = ["draft", "awaiting_approval", "scheduled", "failed"].includes(u.status);

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-[180px_1fr]">
        <div className={cn("overflow-hidden rounded-lg border bg-black", u.kind === "short" ? "aspect-[9/16]" : "aspect-video")}>
          {u.previewUrl ? <video src={u.previewUrl} poster={u.thumbnailUrl ?? undefined} controls playsInline className="h-full w-full object-contain" /> : null}
        </div>
        <div className="space-y-2 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={u.status} />
            <span className="text-xs text-muted-foreground">{u.kind === "short" ? "Short" : "Video"} · {u.privacy} · {u.channelTitle}</span>
            {u.origin === "agent" && (
              <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px]"><Bot className="h-3 w-3" /> Agent</span>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {u.status === "published" ? `Published ${formatInZone(u.publishedAt, u.timezone)}` : `Publish time: ${formatInZone(u.publishAt, u.timezone)} (${u.timezone})`}
            {u.onYoutube && " · on YouTube, waiting for its publish time"}
          </p>
          <UploadProgress u={u} />
          {u.error && <p className={cn("text-xs", u.status === "failed" ? "text-destructive" : "text-muted-foreground")}>{u.error}</p>}
          {u.warnings.map((w) => <p key={w} className="text-xs text-amber-700 dark:text-amber-300">{w}</p>)}
          {u.stats && <p className="text-xs">{u.stats.views ?? "?"} views · {u.stats.likes ?? "?"} likes · {u.stats.comments ?? "?"} comments</p>}
          {u.aiCostUsd > 0 && <p className="text-xs text-muted-foreground">AI cost of this video: ${u.aiCostUsd.toFixed(2)}</p>}
          <p className="line-clamp-4 whitespace-pre-wrap text-xs text-muted-foreground">{u.description}</p>
          {u.tags.length > 0 && <p className="text-[11px] text-muted-foreground">Tags: {u.tags.join(", ")}</p>}
          <p className="text-[11px] text-muted-foreground">
            Made for kids: {u.madeForKids ? "yes" : "no"} · Synthetic content: {u.containsSyntheticMedia ? "disclosed" : "no"} · Paid promotion: {u.paidPromotion ? "yes" : "no"}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {u.status === "awaiting_approval" && (
          <>
            <Button size="sm" onClick={() => run("approve", "Approved and scheduled")}><Check className="mr-1.5 h-3.5 w-3.5" />Approve</Button>
            <Button size="sm" variant="outline" onClick={() => reject.mutate({ id: u.id }, { onSuccess: () => toast.success("Rejected"), onError: (e) => toast.error(e instanceof Error ? e.message : "Failed") })}>
              <X className="mr-1.5 h-3.5 w-3.5" />Reject
            </Button>
          </>
        )}
        {["draft", "awaiting_approval", "scheduled", "failed"].includes(u.status) && (
          <Button size="sm" variant={u.status === "awaiting_approval" ? "outline" : "default"} onClick={() => run("publish-now", "Publishing now")}>
            <Send className="mr-1.5 h-3.5 w-3.5" />Publish now
          </Button>
        )}
        {editable && <Button size="sm" variant="outline" onClick={() => setEditing(true)}><Pencil className="mr-1.5 h-3.5 w-3.5" />Edit</Button>}
        {u.status === "failed" && <Button size="sm" variant="outline" onClick={() => run("retry", "Retrying")}><RotateCcw className="mr-1.5 h-3.5 w-3.5" />Retry</Button>}
        {u.status === "cancelled" && !u.youtubeVideoId && <Button size="sm" variant="outline" onClick={() => run("restore", "Restored as a draft")}>Restore</Button>}
        {["draft", "awaiting_approval", "scheduled", "failed"].includes(u.status) && (
          <Button size="sm" variant="ghost" onClick={() => run("cancel", "Cancelled")}>Cancel</Button>
        )}
        {u.downloadUrl && <Button size="sm" variant="ghost" asChild><a href={u.downloadUrl}><Download className="mr-1.5 h-3.5 w-3.5" />Download</a></Button>}
        {u.youtubeUrl && <Button size="sm" variant="ghost" asChild><a href={u.youtubeUrl} target="_blank" rel="noreferrer"><ExternalLink className="mr-1.5 h-3.5 w-3.5" />YouTube</a></Button>}
        {["draft", "cancelled", "failed"].includes(u.status) && !u.youtubeVideoId && (
          <Button size="sm" variant="ghost" className="text-destructive" onClick={() => del.mutate(u.id, { onSuccess: () => { toast.success("Deleted"); onGone?.(); }, onError: (e) => toast.error(e instanceof Error ? e.message : "Failed") })}>
            <Trash2 className="mr-1.5 h-3.5 w-3.5" />Delete
          </Button>
        )}
      </div>

      {(events.data?.length ?? 0) > 0 && (
        <div className="space-y-1">
          <p className="text-xs font-medium">History</p>
          <ul className="max-h-40 space-y-1 overflow-y-auto text-[11px]">
            {events.data!.map((e) => (
              <li key={e.id} className={cn(e.level === "error" ? "text-destructive" : e.level === "warn" ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>
                {new Date(e.createdAt).toLocaleString()} · {e.message}
              </li>
            ))}
          </ul>
        </div>
      )}
      <PublishDialog open={editing} onOpenChange={setEditing} upload={u} />
    </div>
  );
}
