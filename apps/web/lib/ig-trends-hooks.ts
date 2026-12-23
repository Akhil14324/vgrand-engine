"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { IgIdeasState, IgReelAnalysisState, IgTrendAudioDto, IgTrendScoring, IgTrendsDto, IgTrendsHistoryDto } from "@catgpt/types";
import { apiFetch } from "@/lib/api";

const qs = (workspaceId: string | null) => (workspaceId ? `?workspaceId=${workspaceId}` : "");

export function useInstagramTrends(workspaceId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ["ig-trends", workspaceId],
    enabled,
    // The rivals may just have been changed on the Instagram page; the API keeps its own 10-minute cache.
    refetchOnMount: "always",
    staleTime: 5 * 60 * 1000,
    queryFn: () => apiFetch<IgTrendsDto>(`/instagram-trends${qs(workspaceId)}`),
  });
}

export function useRefreshInstagramTrends(workspaceId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiFetch<IgTrendsDto>(`/instagram-trends/refresh${qs(workspaceId)}`, { method: "POST" }),
    onSuccess: (dto) => qc.setQueryData(["ig-trends", workspaceId], dto),
  });
}

export function useInstagramTrendAudio(workspaceId: string | null) {
  return useQuery({
    queryKey: ["ig-trends", "audio", workspaceId],
    staleTime: 60 * 60 * 1000,
    queryFn: () => apiFetch<IgTrendAudioDto>(`/instagram-trends/audio${qs(workspaceId)}`),
  });
}

/** Stored history. `readAt` is the live read it follows, so a refresh shows its new readings. */
export function useInstagramTrendsHistory(workspaceId: string | null, days: number, readAt: string | null | undefined) {
  return useQuery({
    queryKey: ["ig-trends", "history", workspaceId, days, readAt],
    enabled: readAt !== undefined,
    placeholderData: keepPreviousData,
    queryFn: () => apiFetch<IgTrendsHistoryDto>(`/instagram-trends/history?days=${days}${workspaceId ? `&workspaceId=${workspaceId}` : ""}`),
  });
}

export function useSaveTrendScoring(workspaceId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (scoring: IgTrendScoring) =>
      apiFetch<IgTrendScoring>(`/instagram-trends/scoring${qs(workspaceId)}`, { method: "PUT", json: scoring }),
    // Scores are worked out when read, so reading the history again applies the new settings.
    onSuccess: () => qc.invalidateQueries({ queryKey: ["ig-trends", "history"] }),
  });
}

/** One Reel's analysis. Polls while it runs, then re-reads the scores it may have changed. */
export function useReelAnalysis(workspaceId: string | null, mediaId: string) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: ["ig-trends", "analysis", workspaceId, mediaId],
    queryFn: async () => {
      const state = await apiFetch<IgReelAnalysisState>(
        `/instagram-trends/analysis?mediaId=${encodeURIComponent(mediaId)}${workspaceId ? `&workspaceId=${workspaceId}` : ""}`,
      );
      if (state.latest?.status === "completed") void qc.invalidateQueries({ queryKey: ["ig-trends", "history"] });
      return state;
    },
    refetchInterval: (query) => (query.state.data?.latest?.status === "processing" ? 4000 : false),
  });
}

export function useStartReelAnalysis(workspaceId: string | null, mediaId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (file: File | null) => {
      const ws = workspaceId ? `workspaceId=${workspaceId}` : "";
      if (!file) return apiFetch<IgReelAnalysisState>(`/instagram-trends/analysis?${ws}`, { method: "POST", json: { mediaId } });
      const body = new FormData();
      body.append("file", file);
      return apiFetch<IgReelAnalysisState>(`/instagram-trends/analysis/upload?mediaId=${encodeURIComponent(mediaId)}&rights=confirmed&${ws}`, {
        method: "POST",
        body,
      });
    },
    onSuccess: (state) => qc.setQueryData(["ig-trends", "analysis", workspaceId, mediaId], state),
  });
}

const ideasKey = (workspaceId: string | null, brandId: string) => ["ig-trends", "ideas", workspaceId, brandId];

/** Saved ideas and the stored evidence. Polls only while the AI is writing. */
export function useReelIdeas(workspaceId: string | null, brandId: string) {
  return useQuery({
    queryKey: ideasKey(workspaceId, brandId),
    queryFn: () =>
      apiFetch<IgIdeasState>(`/instagram-trends/ideas?brandId=${brandId}${workspaceId ? `&workspaceId=${workspaceId}` : ""}`),
    refetchInterval: (query) => (query.state.data?.running ? 4000 : false),
  });
}

/** Every change to ideas: generate, script, regenerate, edit, approve or reject. */
export function useReelIdeaAction(workspaceId: string | null, brandId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ path, method = "POST", body }: { path: string; method?: "POST" | "PATCH"; body?: unknown }) =>
      apiFetch<{ cached?: boolean }>(`/instagram-trends/ideas${path}${workspaceId ? `?workspaceId=${workspaceId}` : ""}`, {
        method,
        json: body ?? {},
      }),
    onSettled: () => qc.invalidateQueries({ queryKey: ideasKey(workspaceId, brandId) }),
  });
}

/** Production drafts: create, edit, make the project, mark a guide complete. */
export function useProductionAction(workspaceId: string | null, brandId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ path, method = "POST", body }: { path: string; method?: "POST" | "PATCH"; body?: unknown }) =>
      apiFetch<{ id?: string }>(`/instagram-trends/productions${path}${workspaceId ? `?workspaceId=${workspaceId}` : ""}`, { method, json: body ?? {} }),
    onSettled: () => qc.invalidateQueries({ queryKey: ideasKey(workspaceId, brandId) }),
  });
}

/** A carousel goes through the ordinary image pipeline; its request key stops a second set. */
export function useStartCarousel(workspaceId: string | null, brandId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (carousel: { prompt: string; slides: number; requestKey: string }) =>
      apiFetch<{ conversationId: string }>("/generations", {
        method: "POST",
        json: {
          prompt: carousel.prompt,
          imageCount: carousel.slides,
          requestKey: carousel.requestKey,
          carouselAspect: "portrait",
          brandId,
          ...(workspaceId ? { workspaceId } : {}),
        },
      }),
    onSettled: () => qc.invalidateQueries({ queryKey: ideasKey(workspaceId, brandId) }),
  });
}
