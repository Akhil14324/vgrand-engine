"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TeamPlanDecisionInput, TrackingKind, TrackingLinkDto, CardDecisionInput, LearningStatus, MarketingAgentKey, MarketingMessageDto, MarketingStateDto, PerformanceDto } from "@catgpt/types";
import { apiFetch } from "@/lib/api";

const KEY = "marketing-agents";

export const useMarketingState = (brandId: string | null) =>
  useQuery({
    queryKey: [KEY, "state", brandId],
    enabled: !!brandId,
    queryFn: () => apiFetch<MarketingStateDto>(`/marketing-agents/state?brandId=${encodeURIComponent(brandId!)}`),
  });

export const useMarketingThread = (id: string | null) =>
  useQuery({
    queryKey: [KEY, "thread", id],
    enabled: !!id,
    queryFn: () => apiFetch<{ id: string; agent: MarketingAgentKey; messages: MarketingMessageDto[] }>(`/marketing-agents/threads/${id}`),
  });

const useRefresh = () => {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: [KEY, "state"] });
};

export const useCardDecision = () => {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: CardDecisionInput }) =>
      apiFetch<MarketingMessageDto>(`/marketing-agents/messages/${id}/decision`, { method: "POST", json: body }),
    onSuccess: refresh,
  });
};

export const useAddRule = () => {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (b: { brandId: string; text: string }) => apiFetch("/marketing-agents/rules", { method: "POST", json: b }), onSuccess: refresh });
};
export const useDeleteRule = () => {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (id: string) => apiFetch<void>(`/marketing-agents/rules/${id}`, { method: "DELETE" }), onSuccess: refresh });
};
export const useUpdateLearning = () => {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: LearningStatus }) => apiFetch(`/marketing-agents/learnings/${id}`, { method: "PATCH", json: { status } }),
    onSuccess: refresh,
  });
};
export const useDeleteLearning = () => {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (id: string) => apiFetch<void>(`/marketing-agents/learnings/${id}`, { method: "DELETE" }), onSuccess: refresh });
};

export const usePerformance = (brandId: string | null) =>
  useQuery({
    queryKey: [KEY, "performance", brandId],
    enabled: !!brandId,
    queryFn: () => apiFetch<PerformanceDto>(`/marketing-agents/performance?brandId=${encodeURIComponent(brandId!)}`),
  });

export const useRefreshPerformance = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (brandId: string) => apiFetch<PerformanceDto>("/marketing-agents/performance/refresh", { method: "POST", json: { brandId } }),
    onSuccess: (d, brandId) => qc.setQueryData([KEY, "performance", brandId], d),
  });
};

export const useMarkPosted = () =>
  useMutation({
    mutationFn: ({ id, mediaId }: { id: string; mediaId: string }) => apiFetch<MarketingMessageDto>(`/marketing-agents/messages/${id}/posted`, { method: "POST", json: { mediaId } }),
  });

export const usePlanDecision = () => {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: TeamPlanDecisionInput }) =>
      apiFetch<MarketingMessageDto>(`/marketing-agents/messages/${id}/plan`, { method: "POST", json: body }),
    onSuccess: refresh,
  });
};

export const useTrackingLinks = (brandId: string | null) =>
  useQuery({
    queryKey: [KEY, "links", brandId],
    enabled: !!brandId,
    queryFn: () => apiFetch<{ items: TrackingLinkDto[] }>(`/marketing-agents/links?brandId=${encodeURIComponent(brandId!)}`),
    select: (d) => d.items,
  });

export const useCreateTrackingLink = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (b: { brandId: string; label: string; kind: TrackingKind }) => apiFetch<TrackingLinkDto>("/marketing-agents/links", { method: "POST", json: b }),
    onSuccess: () => qc.invalidateQueries({ queryKey: [KEY, "links"] }),
  });
};

export const useSendReport = () =>
  useMutation({ mutationFn: (brandId: string) => apiFetch<{ text: string; delivered: boolean }>("/marketing-agents/report", { method: "POST", json: { brandId } }) });
