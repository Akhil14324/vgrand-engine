"use client";

import { useMutation, useQuery, useQueryClient, useInfiniteQuery } from "@tanstack/react-query";
import type {
  ActivityDto,
  AgentMessageDto,
  AgentSettingsDto,
  AgentSettingsPatch,
  AgentsOverviewDto,
  ApprovalDto,
  CampaignDetailDto,
  TaskDto,
} from "@catgpt/types";
import { apiFetch } from "@/lib/api";

interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

const hasWork = (o?: AgentsOverviewDto) =>
  !!o && (o.agents.some((a) => a.status === "working" || a.status === "waiting") || o.campaigns.some((c) => ["running", "planning", "waiting"].includes(c.status)));

/**
 * Live status: polls fast while agents are working (or something waits on you)
 * and slowly when idle; it pauses entirely while the tab is hidden.
 */
export const useAgentsOverview = (brandId: string | null) =>
  useQuery({
    queryKey: ["agents", "overview", brandId],
    enabled: !!brandId,
    queryFn: () => apiFetch<AgentsOverviewDto>(`/agents/overview?brandId=${brandId}`),
    refetchInterval: (q) => (hasWork(q.state.data) ? 2500 : 15000),
    refetchIntervalInBackground: false,
  });

export const useCampaign = (brandId: string | null, id: string | null, live: boolean) =>
  useQuery({
    queryKey: ["agents", "campaign", brandId, id],
    enabled: !!brandId && !!id,
    queryFn: () => apiFetch<CampaignDetailDto>(`/agents/campaigns/${id}?brandId=${brandId}`),
    refetchInterval: live ? 2500 : false,
  });

export const useActivity = (brandId: string | null) =>
  useQuery({
    queryKey: ["agents", "activity", brandId],
    enabled: !!brandId,
    queryFn: () => apiFetch<{ items: ActivityDto[] }>(`/agents/activity?brandId=${brandId}`),
    refetchInterval: 4000,
    refetchIntervalInBackground: false,
  });

function usePaged<T>(key: string, brandId: string | null, path: string, extra = "") {
  return useInfiniteQuery({
    queryKey: ["agents", key, brandId, extra],
    enabled: !!brandId,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => apiFetch<Page<T>>(`${path}?brandId=${brandId}&limit=20${extra}${pageParam ? `&cursor=${pageParam}` : ""}`),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
}

export const useMessages = (brandId: string | null, agentId?: string) => usePaged<AgentMessageDto>("messages", brandId, "/agents/messages", agentId ? `&agentId=${agentId}` : "");
export const useTasks = (brandId: string | null, agentId?: string) => usePaged<TaskDto>("tasks", brandId, "/agents/tasks", agentId ? `&agentId=${agentId}` : "");
export const useApprovalHistory = (brandId: string | null) => usePaged<ApprovalDto>("approvals", brandId, "/agents/approvals");

function useRefresh() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ["agents"] });
}

export function useStartCampaign(brandId: string) {
  const refresh = useRefresh();
  return useMutation({
    // A caller-supplied requestKey (e.g. one per approved plan) makes a repeated click return the same campaign.
    mutationFn: ({ requestKey, ...body }: { objective: string; budgetUsd?: number; requestKey?: string }) =>
      apiFetch<CampaignDetailDto>(`/agents/campaigns`, { method: "POST", json: { brandId, ...body, requestKey: requestKey ?? crypto.randomUUID() } }),
    onSuccess: refresh,
  });
}

export function useAssignTask(brandId: string) {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (body: { agentId: string; instruction: string; campaignId?: string }) =>
      apiFetch<TaskDto>(`/agents/tasks`, { method: "POST", json: { brandId, ...body, requestKey: crypto.randomUUID() } }),
    onSuccess: refresh,
  });
}

export function useCampaignAction(brandId: string) {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { id: string; action: "pause" | "resume" | "stop" }) => apiFetch<CampaignDetailDto>(`/agents/campaigns/${v.id}/${v.action}?brandId=${brandId}`, { method: "POST" }),
    onSuccess: refresh,
  });
}

/** Optimistic: the approval disappears from the list immediately and is restored if the server refuses. */
export function useDecideApproval(brandId: string) {
  const qc = useQueryClient();
  const key = ["agents", "overview", brandId];
  return useMutation({
    mutationFn: (v: { id: string; decision: "approve" | "reject"; note?: string }) =>
      apiFetch<{ ok: true }>(`/agents/approvals/${v.id}/decide?brandId=${brandId}`, { method: "POST", json: { decision: v.decision, note: v.note } }),
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<AgentsOverviewDto>(key);
      if (prev) qc.setQueryData<AgentsOverviewDto>(key, { ...prev, pendingApprovals: prev.pendingApprovals.filter((a) => a.id !== v.id) });
      return { prev };
    },
    onError: (_e, _v, ctx) => ctx?.prev && qc.setQueryData(key, ctx.prev),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["agents"] }),
  });
}

export function useAnswerTask(brandId: string) {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { id: string; answer: string }) => apiFetch<{ ok: true }>(`/agents/tasks/${v.id}/answer?brandId=${brandId}`, { method: "POST", json: { answer: v.answer } }),
    onSuccess: refresh,
  });
}

export function useRetryTask(brandId: string) {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (id: string) => apiFetch<{ ok: true }>(`/agents/tasks/${id}/retry?brandId=${brandId}`, { method: "POST" }),
    onSuccess: refresh,
  });
}

/** Optimistic for enable/disable toggles and limits. */
export function useUpdateSettings(brandId: string) {
  const qc = useQueryClient();
  const key = ["agents", "overview", brandId];
  return useMutation({
    mutationFn: (patch: AgentSettingsPatch) => apiFetch<AgentSettingsDto>(`/agents/settings?brandId=${brandId}`, { method: "PATCH", json: patch }),
    onMutate: async (patch) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<AgentsOverviewDto>(key);
      if (prev) {
        const disabled = patch.disabledAgents ?? prev.settings.disabledAgents;
        qc.setQueryData<AgentsOverviewDto>(key, {
          ...prev,
          settings: { ...prev.settings, ...(patch.mode ? { mode: patch.mode } : {}), ...(patch.memoryMode ? { memoryMode: patch.memoryMode } : {}), disabledAgents: disabled },
          agents: prev.agents.map((a) => (a.core ? a : { ...a, enabled: !disabled.includes(a.id), status: disabled.includes(a.id) ? "disabled" : a.status === "disabled" ? "idle" : a.status })),
        });
      }
      return { prev };
    },
    onError: (_e, _v, ctx) => ctx?.prev && qc.setQueryData(key, ctx.prev),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["agents"] }),
  });
}

export function useGlobalControl() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (action: "pause" | "resume" | "stop") => apiFetch<{ ok: true; businesses: number }>(`/agents/global/${action}`, { method: "POST" }),
    onSuccess: refresh,
  });
}
