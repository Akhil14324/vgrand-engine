"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { IgTrendAudioDto, IgTrendsDto } from "@catgpt/types";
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
