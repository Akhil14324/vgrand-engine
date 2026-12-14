"use client";

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AgentConfigEntry,
  AgentMemoryDto,
  AgentProfileDto,
  MemoryClearRequest,
  MemoryCountsDto,
  MemoryCreateRequest,
  MemoryExportFile,
  MemoryImportRequest,
  MemoryMode,
  MemoryPatchRequest,
  MemoryPolicy,
  MemoryUseDto,
  MemoryVersionDto,
} from "@catgpt/types";
import { apiFetch } from "@/lib/api";

export interface MemoryFilters {
  tab: "all" | "shared" | "business" | "campaign" | "agent" | "pinned" | "pending";
  q?: string;
  category?: string;
  scope?: string;
  agentId?: string;
  source?: string;
  enabled?: "true" | "false";
}

interface Page {
  items: AgentMemoryDto[];
  nextCursor: string | null;
}

const qs = (o: Record<string, string | undefined>) =>
  Object.entries(o)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}=${encodeURIComponent(v!)}`)
    .join("&");

export const useMemories = (brandId: string | null, f: MemoryFilters) =>
  useInfiniteQuery({
    queryKey: ["agent-memory", "list", brandId, f],
    enabled: !!brandId,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => apiFetch<Page>(`/agents/memories?${qs({ brandId: brandId!, limit: "30", ...f, cursor: pageParam })}`),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

export interface MemorySummary {
  counts: MemoryCountsDto;
  mode: MemoryMode;
  policy: MemoryPolicy;
  canManage: boolean;
}
export const useMemorySummary = (brandId: string | null) =>
  useQuery({
    queryKey: ["agent-memory", "summary", brandId],
    enabled: !!brandId,
    queryFn: () => apiFetch<MemorySummary>(`/agents/memories/summary?brandId=${brandId}`),
    refetchInterval: 20000,
    refetchIntervalInBackground: false,
  });

/** Memories one task read. */
export const useMemoryUsed = (brandId: string, taskId: string, enabled: boolean) =>
  useQuery({
    queryKey: ["agent-memory", "used", brandId, taskId],
    enabled,
    queryFn: () => apiFetch<{ items: MemoryUseDto[] }>(`/agents/memories/used?brandId=${brandId}&taskId=${taskId}`),
  });

export const useMemoryVersions = (brandId: string, id: string | null) =>
  useQuery({
    queryKey: ["agent-memory", "versions", brandId, id],
    enabled: !!id,
    queryFn: () => apiFetch<{ items: MemoryVersionDto[] }>(`/agents/memories/${id}/versions?brandId=${brandId}`),
  });

function useRefresh() {
  const qc = useQueryClient();
  return () => Promise.all([qc.invalidateQueries({ queryKey: ["agent-memory"] }), qc.invalidateQueries({ queryKey: ["agents", "overview"] })]);
}

export function useCreateMemory() {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (body: MemoryCreateRequest) => apiFetch<AgentMemoryDto>(`/agents/memories`, { method: "POST", json: body }), onSuccess: refresh });
}

export function useUpdateMemory(brandId: string) {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { id: string; patch: MemoryPatchRequest }) => apiFetch<AgentMemoryDto>(`/agents/memories/${v.id}?brandId=${brandId}`, { method: "PATCH", json: v.patch }),
    onSuccess: refresh,
  });
}

export function useDeleteMemory(brandId: string) {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (id: string) => apiFetch<void>(`/agents/memories/${id}?brandId=${brandId}`, { method: "DELETE" }), onSuccess: refresh });
}

export function useRestoreVersion(brandId: string) {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { id: string; version: number }) => apiFetch<AgentMemoryDto>(`/agents/memories/${v.id}/restore?brandId=${brandId}`, { method: "POST", json: { version: v.version } }),
    onSuccess: refresh,
  });
}

export function useDecideMemory(brandId: string) {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { id: string; decision: "approve" | "reject" }) => apiFetch<AgentMemoryDto | null>(`/agents/memories/${v.id}/decide?brandId=${brandId}`, { method: "POST", json: { decision: v.decision } }),
    onSuccess: refresh,
  });
}

export function useShareMemory(brandId: string) {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (id: string) => apiFetch<AgentMemoryDto>(`/agents/memories/${id}/share?brandId=${brandId}`, { method: "POST" }), onSuccess: refresh });
}

export function useClearMemories() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (body: Partial<MemoryClearRequest> & { brandId: string }) => apiFetch<{ count: number; deleted: boolean }>(`/agents/memories/clear`, { method: "POST", json: body }),
    onSuccess: (r) => (r.deleted ? refresh() : undefined),
  });
}

export function useResetAgentMemory(brandId: string) {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (v: { agentId: string; confirm: boolean }) => apiFetch<{ count: number; deleted: boolean }>(`/agents/memories/reset-agent`, { method: "POST", json: { brandId, ...v } }),
    onSuccess: (r) => (r.deleted ? refresh() : undefined),
  });
}

export function useImportMemories() {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (body: MemoryImportRequest) => apiFetch<{ created: number; duplicates: number; skipped: number; errors: string[] }>(`/agents/memories/import`, { method: "POST", json: body }),
    onSuccess: refresh,
  });
}

export const fetchMemoryExport = (brandId: string) => apiFetch<MemoryExportFile>(`/agents/memories/export?brandId=${brandId}`);

/* ------------------------------ agent profiles ------------------------------ */

export const useAgentProfile = (brandId: string, agentId: string) =>
  useQuery({ queryKey: ["agent-memory", "profile", brandId, agentId], queryFn: () => apiFetch<AgentProfileDto>(`/agents/profile/${agentId}?brandId=${brandId}`) });

export function useSaveProfile(brandId: string, agentId: string) {
  const refresh = useRefresh();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: AgentConfigEntry) => apiFetch<AgentProfileDto>(`/agents/profile/${agentId}?brandId=${brandId}`, { method: "PATCH", json: patch }),
    onSuccess: async (p) => {
      qc.setQueryData(["agent-memory", "profile", brandId, agentId], p);
      await Promise.all([refresh(), qc.invalidateQueries({ queryKey: ["agents"] })]);
    },
  });
}

export function useResetProfile(brandId: string, agentId: string) {
  const refresh = useRefresh();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiFetch<AgentProfileDto>(`/agents/profile/${agentId}?brandId=${brandId}`, { method: "DELETE" }),
    onSuccess: async (p) => {
      qc.setQueryData(["agent-memory", "profile", brandId, agentId], p);
      await Promise.all([refresh(), qc.invalidateQueries({ queryKey: ["agents"] })]);
    },
  });
}
