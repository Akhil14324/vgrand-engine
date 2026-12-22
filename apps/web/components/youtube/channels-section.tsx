"use client";

/** Connected YouTube channels: connect, reconnect, refresh, automation settings, disconnect. */
import { useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, Plus, RefreshCw, Settings2, Unplug, Youtube } from "lucide-react";
import { YT_SCOPE_LABELS, type YoutubeChannelDto, type YoutubeConfigDto } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toaster";
import { cn } from "@/lib/utils";
import { useConnectYoutube, useDisconnectChannel, useRefreshChannel, useYoutubeChannels } from "@/lib/youtube-hooks";
import { ChannelSettingsDialog } from "./channel-settings";

const fmt = (n: number | null) => (n === null ? "–" : Intl.NumberFormat(undefined, { notation: "compact" }).format(n));

export function ConfigNotice({ config }: { config: YoutubeConfigDto | undefined }) {
  if (!config || config.missing.length === 0) return null;
  return (
    <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
      <p className="font-medium">YouTube is not configured on the server yet</p>
      <p className="mt-1 text-xs text-muted-foreground">
        Missing Railway variables: {config.missing.join(", ")}. An admin sets them on the API service (Railway, Variables), then redeploys. The setup steps are in the
        repository&apos;s YOUTUBE_SETUP.md.
      </p>
    </div>
  );
}

export function ChannelsSection({ showConnect = true }: { showConnect?: boolean }) {
  const channels = useYoutubeChannels();
  const connect = useConnectYoutube();
  const start = () => connect.mutate(null, { onError: (e) => toast.error(e instanceof Error ? e.message : "Could not start Google sign-in") });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-base font-medium"><Youtube className="h-5 w-5 text-red-600" />YouTube channels</h2>
          <p className="text-xs text-muted-foreground">Sign in with Google once; CatGPT keeps the connection and refreshes it automatically.</p>
        </div>
        {showConnect && (
          <Button size="sm" onClick={start} disabled={connect.isPending}>
            {connect.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Plus className="mr-1.5 h-4 w-4" />}
            {channels.data?.length ? "Connect another" : "Connect YouTube"}
          </Button>
        )}
      </div>
      {channels.isLoading && <Skeleton className="h-28 w-full" />}
      {channels.isError && <p className="text-sm text-destructive">{channels.error instanceof Error ? channels.error.message : "Could not load channels"}</p>}
      {channels.data?.length === 0 && <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">No channel connected. Connect one to publish and schedule from CatGPT.</p>}
      {channels.data?.map((c) => <ChannelCard key={c.id} c={c} onReconnect={start} />)}
    </div>
  );
}

function ChannelCard({ c, onReconnect }: { c: YoutubeChannelDto; onReconnect: () => void }) {
  const [settings, setSettings] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const refresh = useRefreshChannel();
  const disconnect = useDisconnectChannel();
  const ok = c.status === "connected";
  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        <div className="flex items-start gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {c.thumbnailUrl ? <img src={c.thumbnailUrl} alt="" className="h-11 w-11 rounded-full border" /> : <div className="h-11 w-11 rounded-full bg-muted" />}
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium">{c.title}</p>
            <p className="truncate text-xs text-muted-foreground">{c.handle ?? ""} · ID {c.ytChannelId}{c.brandName ? ` · ${c.brandName}` : ""}</p>
            <p className={cn("mt-1 inline-flex items-center gap-1 text-xs", ok ? "text-emerald-700 dark:text-emerald-300" : "text-destructive")}>
              {ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
              {ok ? "Connected" : "Reconnect required"}
              {c.settings.autoPublish && ok && <span className="ml-2 rounded-full bg-primary/10 px-2 text-[11px] text-foreground">Auto Publish {c.settings.paused ? "paused" : "on"}</span>}
            </p>
            {!ok && c.statusReason && <p className="mt-1 text-xs text-muted-foreground">{c.statusReason}</p>}
          </div>
          <div className="hidden text-right text-xs sm:block">
            <p><span className="font-medium">{c.stats.hiddenSubscribers ? "hidden" : fmt(c.stats.subscribers)}</span> subscribers</p>
            <p><span className="font-medium">{fmt(c.stats.views)}</span> views · <span className="font-medium">{fmt(c.stats.videos)}</span> videos</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(Object.keys(YT_SCOPE_LABELS) as (keyof typeof YT_SCOPE_LABELS)[]).map((k) => (
            <span key={k} title={YT_SCOPE_LABELS[k]} className={cn("rounded-full px-2 py-0.5 text-[11px]", c.permissions[k] ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-muted text-muted-foreground line-through")}>
              {YT_SCOPE_LABELS[k]}
            </span>
          ))}
        </div>
        {!c.canManage && <p className="text-xs text-muted-foreground">Shared through a workspace: your uploads go to the channel owner for approval.</p>}
        <div className="flex flex-wrap gap-2">
          {(!ok || !c.permissions.upload || !c.permissions.analytics) && c.canManage && (
            <Button size="sm" onClick={onReconnect}><RefreshCw className="mr-1.5 h-3.5 w-3.5" />Reconnect</Button>
          )}
          <Button size="sm" variant="outline" disabled={refresh.isPending || !ok} onClick={() => refresh.mutate(c.id, { onError: (e) => toast.error(e instanceof Error ? e.message : "Refresh failed") })}>
            {refresh.isPending ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}Refresh stats
          </Button>
          {c.canManage && <Button size="sm" variant="outline" onClick={() => setSettings(true)}><Settings2 className="mr-1.5 h-3.5 w-3.5" />Automation</Button>}
          {c.canManage && !confirm && <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setConfirm(true)}><Unplug className="mr-1.5 h-3.5 w-3.5" />Disconnect</Button>}
          {confirm && (
            <span className="flex items-center gap-2 text-xs">
              Disconnect? Pending items not yet on YouTube are cancelled.
              <Button size="sm" variant="destructive" disabled={disconnect.isPending} onClick={() => disconnect.mutate(c.id, { onSuccess: () => toast.success("Disconnected"), onError: (e) => toast.error(e instanceof Error ? e.message : "Failed") })}>Yes, disconnect</Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>Keep</Button>
            </span>
          )}
        </div>
      </CardContent>
      {c.canManage && <ChannelSettingsDialog channel={c} open={settings} onOpenChange={setSettings} />}
    </Card>
  );
}
