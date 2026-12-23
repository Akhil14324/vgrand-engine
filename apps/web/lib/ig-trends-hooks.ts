"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { IgTrendAudioDto, IgTrendScoring, IgTrendsDto, IgTrendsHistoryDto } from "@catgpt/types";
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
