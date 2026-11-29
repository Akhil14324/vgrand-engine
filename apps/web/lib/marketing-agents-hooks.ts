"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CardDecisionInput, LearningStatus, MarketingAgentKey, MarketingMessageDto, MarketingStateDto } from "@catgpt/types";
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
