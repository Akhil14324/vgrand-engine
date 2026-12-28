"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CreateYoutubeUploadRequest,
  UpdateYoutubeUploadRequest,
  YoutubeChannelDto,
  YoutubeDailyDto,
  YoutubeDailyBulkRequest,
  YoutubeDailyBulkResult,
  YoutubeReportAge,
  YoutubeReportDto,
  YoutubeClipsDto,
  ClipRenderSettings,
  YoutubeDailyPlan,
  ContentCheckDto,
  ContentCheckSourceRequest,
  YoutubeBrandDto,
  YoutubeMetadataDraftDto,
  YoutubeMetadataDraftRequest,
  YoutubeBulkSettingsRequest,
  YoutubeBulkSettingsResult,
  YoutubeChannelSettingsPatch,
  YoutubeDiscoverDto,
  YoutubeEventDto,
  YoutubeFileDto,
  YoutubeFleetDto,
  YoutubeInsightsDto,
  YoutubeKind,
  YoutubeOverviewDto,
  YoutubePlaylistDto,
  YoutubeSuggestionsDto,
  YoutubeUploadDto,
  YoutubeUploadStatus,
  YoutubeViralDto,
  YoutubeVideoDto,
} from "@catgpt/types";
import { apiFetch, openSocialConnectPopup } from "@/lib/api";

const KEY = "youtube";

/** Every YouTube query shares the "youtube" prefix, so one invalidation refreshes the dashboard, calendar and lists. */
export function useYoutubeRefresh() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: [KEY] });
}

/** Polls faster while something is uploading so progress moves on screen. */
const busy = (items: { status: YoutubeUploadStatus }[] | undefined) => items?.some((u) => u.status === "uploading") ?? false;

export const useYoutubeOverview = (enabled = true) =>
  useQuery({
    queryKey: [KEY, "overview"],
    enabled,
    queryFn: () => apiFetch<YoutubeOverviewDto>("/youtube/overview"),
    refetchInterval: (q) => (busy(q.state.data?.upcoming) ? 4_000 : 30_000),
  });

export const useYoutubeChannels = (enabled = true) =>
  useQuery({ queryKey: [KEY, "channels"], enabled, queryFn: () => apiFetch<{ items: YoutubeChannelDto[] }>("/youtube/channels"), select: (d) => d.items });

export const useYoutubePlaylists = (channelId: string | null) =>
  useQuery({
    queryKey: [KEY, "playlists", channelId],
    enabled: !!channelId,
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: () => apiFetch<{ items: YoutubePlaylistDto[] }>(`/youtube/channels/${channelId}/playlists`),
    select: (d) => d.items,
  });

export const useYoutubeVideos = (channelId: string | null) =>
  useQuery({
    queryKey: [KEY, "videos", channelId],
    enabled: !!channelId,
    staleTime: 10 * 60_000,
    retry: false,
    queryFn: () => apiFetch<{ items: YoutubeVideoDto[] }>(`/youtube/channels/${channelId}/videos`),
    select: (d) => d.items,
  });

export const useSuggestTimes = (channelId: string | null, excludeId?: string, enabled = true) =>
  useQuery({
    queryKey: [KEY, "suggest", channelId, excludeId ?? null],
    enabled: !!channelId && enabled,
    queryFn: () => apiFetch<YoutubeSuggestionsDto>(`/youtube/channels/${channelId}/suggest-times${excludeId ? `?exclude=${excludeId}` : ""}`),
  });

export const useReelYoutubeUploads = (reelId: string | null) =>
  useQuery({
    queryKey: [KEY, "reel", reelId],
    enabled: !!reelId,
    queryFn: () => apiFetch<{ items: YoutubeUploadDto[] }>(`/youtube/uploads?reelId=${reelId}`),
    select: (d) => d.items,
    refetchInterval: (q) => (busy(q.state.data?.items) ? 4_000 : 30_000),
  });

export const useYoutubeUpload = (id: string | null) =>
  useQuery({
    queryKey: [KEY, "upload", id],
    enabled: !!id,
    queryFn: () => apiFetch<YoutubeUploadDto>(`/youtube/uploads/${id}`),
    refetchInterval: (q) => (q.state.data?.status === "uploading" ? 3_000 : 20_000),
  });

export const useYoutubeUploadEvents = (id: string | null) =>
  useQuery({ queryKey: [KEY, "upload-events", id], enabled: !!id, queryFn: () => apiFetch<{ items: YoutubeEventDto[] }>(`/youtube/uploads/${id}/events`), select: (d) => d.items });

export interface CalendarFilters {
  from: string;
  to: string;
  channelId?: string;
  kind?: YoutubeKind;
  status?: YoutubeUploadStatus;
}

export const useYoutubeCalendar = (f: CalendarFilters, enabled = true) =>
  useQuery({
    queryKey: [KEY, "calendar", f],
    enabled,
    placeholderData: (prev) => prev,
    queryFn: () => {
      const p = new URLSearchParams({ from: f.from, to: f.to });
      if (f.channelId) p.set("channelId", f.channelId);
      if (f.kind) p.set("kind", f.kind);
      if (f.status) p.set("status", f.status);
      return apiFetch<{ items: YoutubeUploadDto[]; unscheduled: YoutubeUploadDto[] }>(`/youtube/calendar?${p}`);
    },
    refetchInterval: 30_000,
  });

function useYtMutation<V, R>(fn: (v: V) => Promise<R>) {
  const refresh = useYoutubeRefresh();
  return useMutation({ mutationFn: fn, onSuccess: () => void refresh() });
}

export const useCreateYoutubeUpload = () => useYtMutation((b: CreateYoutubeUploadRequest) => apiFetch<YoutubeUploadDto>("/youtube/uploads", { method: "POST", json: b }));

export const useUpdateYoutubeUpload = () =>
  useYtMutation((v: { id: string; body: UpdateYoutubeUploadRequest }) => apiFetch<YoutubeUploadDto>(`/youtube/uploads/${v.id}`, { method: "PATCH", json: v.body }));

export type UploadAction = "approve" | "cancel" | "restore" | "retry" | "publish-now";
export const useYoutubeUploadAction = () =>
  useYtMutation((v: { id: string; action: UploadAction }) => apiFetch<YoutubeUploadDto>(`/youtube/uploads/${v.id}/${v.action}`, { method: "POST" }));

export const useRejectYoutubeUpload = () =>
  useYtMutation((v: { id: string; note?: string }) => apiFetch<YoutubeUploadDto>(`/youtube/uploads/${v.id}/reject`, { method: "POST", json: { note: v.note } }));

export const useDeleteYoutubeUpload = () => useYtMutation((id: string) => apiFetch<void>(`/youtube/uploads/${id}`, { method: "DELETE" }));

export const useYoutubeFileUpload = () =>
  useMutation({
    mutationFn: (v: { file: File; kind: "video" | "thumbnail" }) => {
      const fd = new FormData();
      fd.append("file", v.file);
      return apiFetch<YoutubeFileDto>(`/youtube/files?kind=${v.kind}`, { method: "POST", body: fd });
    },
  });

export const useUpdateChannelSettings = () =>
  useYtMutation((v: { id: string; patch: YoutubeChannelSettingsPatch }) => apiFetch<YoutubeChannelDto>(`/youtube/channels/${v.id}`, { method: "PATCH", json: v.patch }));

export const useRefreshChannel = () => useYtMutation((id: string) => apiFetch<YoutubeChannelDto>(`/youtube/channels/${id}/refresh`, { method: "POST" }));

export const useDisconnectChannel = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch<void>(`/youtube/channels/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [KEY] });
      void qc.invalidateQueries({ queryKey: ["social", "accounts"] });
    },
  });
};

/**
 * Google sign-in in a popup (the shared social connect flow). When the popup
 * closes, the channel list reloads; the server creates the channel row in the callback.
 */
export function useConnectYoutube() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (workspaceId: string | null) => {
      const popup = openSocialConnectPopup();
      try {
        const { url } = await apiFetch<{ url: string }>(`/social/connect/youtube${workspaceId ? `?workspaceId=${workspaceId}` : ""}`);
        if (!popup) {
          window.location.assign(url);
          return;
        }
        popup.location.href = url;
        const timer = window.setInterval(() => {
          if (popup.closed) {
            window.clearInterval(timer);
            void qc.invalidateQueries({ queryKey: [KEY] });
            void qc.invalidateQueries({ queryKey: ["social", "accounts"] });
          }
        }, 800);
      } catch (e) {
        popup?.close();
        throw e;
      }
    },
  });
}

/* ------------------------------- display helpers ------------------------------ */

export const STATUS_STYLE: Record<YoutubeUploadStatus, string> = {
  draft: "bg-muted text-muted-foreground",
  awaiting_approval: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  scheduled: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  uploading: "bg-violet-500/15 text-violet-700 dark:text-violet-300",
  published: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  failed: "bg-destructive/15 text-destructive",
  cancelled: "bg-muted text-muted-foreground line-through",
};

/** "Tue 17 Dec, 18:00" in the given zone (falls back to the browser's). */
export function formatInZone(iso: string | null, tz?: string): string {
  if (!iso) return "Not scheduled";
  try {
    return new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: tz }).format(new Date(iso));
  } catch {
    return new Date(iso).toLocaleString();
  }
}

export const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

/* --------------------------- insights, viral finder, discover --------------------------- */

export const useYoutubeFleet = (enabled = true) =>
  useQuery({ queryKey: [KEY, "fleet"], enabled, staleTime: 30_000, queryFn: () => apiFetch<YoutubeFleetDto>("/youtube/fleet") });

export const useYoutubeInsights = (channelId: string | null, days: number) =>
  useQuery({
    queryKey: [KEY, "insights", channelId, days],
    enabled: !!channelId,
    staleTime: 10 * 60_000,
    retry: false,
    queryFn: () => apiFetch<YoutubeInsightsDto>(`/youtube/channels/${channelId}/insights?days=${days}`),
  });

export interface ViralFilters {
  source: "trending" | "watchlist" | "search";
  region: string;
  categoryId?: string;
  q?: string;
  channels?: string;
  days: number;
  shortsOnly: boolean;
}

/** Runs only when `enabled` (the user pressed Search): a keyword search costs 100 YouTube units. */
export const useYoutubeViral = (f: ViralFilters, enabled: boolean) =>
  useQuery({
    queryKey: [KEY, "viral", f],
    enabled,
    staleTime: 30 * 60_000,
    retry: false,
    queryFn: () => {
      const p = new URLSearchParams({ source: f.source, region: f.region, days: String(f.days), shortsOnly: String(f.shortsOnly) });
      if (f.categoryId) p.set("categoryId", f.categoryId);
      if (f.q) p.set("q", f.q);
      if (f.channels) p.set("channels", f.channels);
      return apiFetch<YoutubeViralDto>(`/youtube/viral?${p}`);
    },
  });

export const useYoutubeDiscover = (q: string, region: string, enabled: boolean) =>
  useQuery({
    queryKey: [KEY, "discover", q, region],
    enabled: enabled && q.trim().length >= 2,
    staleTime: 12 * 3_600_000,
    retry: false,
    queryFn: () => apiFetch<YoutubeDiscoverDto>(`/youtube/discover?${new URLSearchParams({ q: q.trim(), region })}`),
  });

export const useBulkChannelSettings = () =>
  useYtMutation((b: YoutubeBulkSettingsRequest) => apiFetch<YoutubeBulkSettingsResult>("/youtube/channels-bulk", { method: "PATCH", json: b }));

/** Brand report for a connected channel (`channelId`) or any public channel (`ref`). Runs only when the user presses Analyze. */
export const useYoutubeBrand = (target: { ref?: string; channelId?: string } | null) =>
  useQuery({
    queryKey: [KEY, "brand", target],
    enabled: target !== null,
    staleTime: 6 * 3_600_000,
    retry: false,
    queryFn: () => apiFetch<YoutubeBrandDto>(`/youtube/brand?${new URLSearchParams(target?.channelId ? { channelId: target.channelId } : { ref: target?.ref ?? "" })}`),
  });

/** Check a video already on the server (an uploaded YouTube file or a reel CatGPT made). */
export const useContentCheckSource = () =>
  useMutation({ mutationFn: (b: ContentCheckSourceRequest) => apiFetch<ContentCheckDto>("/youtube/content-check/source", { method: "POST", json: b }) });

/** Description and tags written from the title typed in the publish dialog. */
export const useMetadataDraft = () =>
  useMutation({ mutationFn: (b: YoutubeMetadataDraftRequest) => apiFetch<YoutubeMetadataDraftDto>("/youtube/metadata-draft", { method: "POST", json: b }) });

/* ------------------------------ Daily videos ------------------------------ */

export const useYoutubeDaily = () =>
  useQuery({
    queryKey: [KEY, "daily"],
    queryFn: () => apiFetch<YoutubeDailyDto>("/youtube/daily"),
    // Faster while something is being made.
    refetchInterval: (q) => (q.state.data?.videos.some((v) => v.status === "planned" || v.status === "rendering") ? 10_000 : 60_000),
  });

export const useSaveDailyPlan = () => useYtMutation((v: { channelId: string; plan: YoutubeDailyPlan }) => apiFetch<YoutubeDailyPlan>(`/youtube/daily/channels/${v.channelId}`, { method: "PUT", json: v.plan }));

export const useMakeDailyVideo = () => useYtMutation((channelId: string) => apiFetch<{ id: string }>(`/youtube/daily/channels/${channelId}/make`, { method: "POST" }));

export const useRetryDailyVideo = () => useYtMutation((id: string) => apiFetch<void>(`/youtube/daily/videos/${id}/retry`, { method: "POST" }));

export const useRemoveDailyVideo = () => useYtMutation((id: string) => apiFetch<void>(`/youtube/daily/videos/${id}`, { method: "DELETE" }));

/* --------------------------- Bulk setup and report ------------------------- */

export const useSaveDailyBulk = () => useYtMutation((body: YoutubeDailyBulkRequest) => apiFetch<YoutubeDailyBulkResult>("/youtube/daily/bulk", { method: "PUT", json: body }));

export const useYoutubeReport = (age: YoutubeReportAge) =>
  useQuery({ queryKey: [KEY, "report", age], queryFn: () => apiFetch<YoutubeReportDto>(`/youtube/report?age=${age}`), placeholderData: (prev) => prev });

/* ------------------------------ Creator clips ------------------------------ */

export const useYoutubeClips = () =>
  useQuery({
    queryKey: [KEY, "clips"],
    queryFn: () => apiFetch<YoutubeClipsDto>("/youtube/clips"),
    refetchInterval: (q) => (q.state.data?.clips.some((c) => c.status === "rendering") ? 5_000 : 60_000),
  });

export const useSetClipLink = () => useYtMutation((v: { channelId: string; on: boolean }) => apiFetch<{ path: string | null }>(`/youtube/clips/link/${v.channelId}`, { method: "PUT", json: { on: v.on } }));

export const useUploadReaction = () =>
  useYtMutation((v: { id: string; file: File }) => {
    const fd = new FormData();
    fd.append("file", v.file);
    return apiFetch<void>(`/youtube/clips/${v.id}/reaction`, { method: "POST", body: fd });
  });

export const useRenderClip = () => useYtMutation((v: { id: string; settings: ClipRenderSettings }) => apiFetch<void>(`/youtube/clips/${v.id}/render`, { method: "POST", json: v.settings }));

export const useDeleteClip = () => useYtMutation((id: string) => apiFetch<void>(`/youtube/clips/${id}`, { method: "DELETE" }));
