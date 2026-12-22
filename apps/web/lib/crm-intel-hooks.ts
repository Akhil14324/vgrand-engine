"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CrmAnalyticsDto,
  CrmAnalyticsQuery,
  CrmAssistantAnswer,
  CrmAssistantInput,
  CrmAutomationDto,
  CrmAutomationInput,
  CrmAutomationRunDto,
  CrmDuplicateGroupDto,
  CrmLeadAiDto,
  CrmLeadAiTask,
  CrmLeadDetailDto,
  CrmPipelineBoardDto,
  CrmPipelineDto,
  CrmPipelineInput,
  CrmSettings,
} from "@catgpt/types";
import { apiFetch, apiFetchBlob } from "@/lib/api";
import { localDay } from "@/lib/crm-hooks";

/*
 * CRM intelligence: settings, pipelines, the Pipeline view, automations, duplicates, analytics
 * and the assistant. Everything lives under the "crm" query key, so a change anywhere refreshes
 * the CRM View, the Sheets View and the Pipeline view together.
 */

const KEY = "crm";
const enc = encodeURIComponent;
const useRefreshCrm = () => {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: [KEY] });
};

/* -------------------------------- settings -------------------------------- */

export const useCrmSettings = (brandId: string | null) =>
  useQuery({
    queryKey: [KEY, "settings", brandId],
    enabled: !!brandId,
    queryFn: () => apiFetch<{ settings: CrmSettings; canManage: boolean }>(`/crm/settings?brandId=${enc(brandId!)}`),
    staleTime: 30_000,
  });

export const useSaveCrmSettings = (brandId: string) => {
  const refresh = useRefreshCrm();
  return useMutation({
    mutationFn: (settings: CrmSettings) => apiFetch<{ settings: CrmSettings }>("/crm/settings", { method: "PUT", json: { brandId, settings } }),
    onSuccess: refresh,
  });
};

export const useRescore = (brandId: string) => {
  const refresh = useRefreshCrm();
  return useMutation({ mutationFn: () => apiFetch<{ count: number }>("/crm/rescore", { method: "POST", json: { brandId } }), onSuccess: refresh });
};

/* -------------------------------- pipelines ------------------------------- */

export const useCrmPipelines = (brandId: string | null) =>
  useQuery({
    queryKey: [KEY, "pipelines", brandId],
    enabled: !!brandId,
    queryFn: () => apiFetch<{ items: CrmPipelineDto[]; canManage: boolean }>(`/crm/pipelines?brandId=${enc(brandId!)}`),
  });

export const useSavePipeline = (brandId: string) => {
  const refresh = useRefreshCrm();
  return useMutation({
    mutationFn: ({ id, ...body }: Omit<CrmPipelineInput, "brandId"> & { id?: string }) =>
      id
        ? apiFetch<CrmPipelineDto>(`/crm/pipelines/${enc(id)}`, { method: "PATCH", json: body })
        : apiFetch<CrmPipelineDto>("/crm/pipelines", { method: "POST", json: { ...body, brandId } }),
    onSuccess: refresh,
  });
};

export const useDeletePipeline = () => {
  const refresh = useRefreshCrm();
  return useMutation({ mutationFn: (id: string) => apiFetch<{ moved: number }>(`/crm/pipelines/${enc(id)}`, { method: "DELETE" }), onSuccess: refresh });
};

export interface BoardFilters {
  pipelineId: string;
  q: string;
  owner: string;
  temperature: string;
}

export const usePipelineBoard = (brandId: string, f: BoardFilters) =>
  useQuery({
    queryKey: [KEY, "board", brandId, f],
    queryFn: () => {
      const p = new URLSearchParams({ brandId, limit: "50" });
      for (const k of ["pipelineId", "q", "owner", "temperature"] as const) if (f[k]) p.set(k, f[k]);
      return apiFetch<CrmPipelineBoardDto>(`/crm/pipeline-board?${p}`);
    },
    placeholderData: (prev, query) => (query?.queryKey[2] === brandId ? prev : undefined),
    refetchInterval: 15_000,
  });

/** Moves a card: an ordinary lead update, shown at once and undone if the server refuses. */
export const useMoveCard = (brandId: string) => {
  const qc = useQueryClient();
  const key = [KEY, "board", brandId];
  return useMutation({
    mutationFn: ({ id, stageId }: { id: string; stageId: string; from: string }) =>
      apiFetch<CrmLeadDetailDto>(`/crm/leads/${enc(id)}`, { method: "PATCH", json: { pipelineStage: stageId } }),
    onMutate: async ({ id, stageId, from }) => {
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueriesData<CrmPipelineBoardDto>({ queryKey: key });
      qc.setQueriesData<CrmPipelineBoardDto>({ queryKey: key }, (data) => {
        if (!data) return data;
        const card = data.columns.find((c) => c.stageId === from)?.leads.find((l) => l.id === id);
        if (!card) return data;
        const value = card.dealValue ?? 0;
        return {
          ...data,
          columns: data.columns.map((c) =>
            c.stageId === from
              ? { ...c, count: c.count - 1, value: c.value - value, leads: c.leads.filter((l) => l.id !== id) }
              : c.stageId === stageId
                ? { ...c, count: c.count + 1, value: c.value + value, leads: [{ ...card, pipelineStage: stageId }, ...c.leads] }
                : c,
          ),
        };
      });
      return { before };
    },
    onError: (_e, _v, ctx) => ctx?.before.forEach(([k, v]) => qc.setQueryData(k, v)),
    onSettled: () => qc.invalidateQueries({ queryKey: [KEY] }),
  });
};

/* ------------------------------- automations ------------------------------ */

export const useAutomations = (brandId: string | null) =>
  useQuery({
    queryKey: [KEY, "automations", brandId],
    enabled: !!brandId,
    queryFn: () => apiFetch<{ items: CrmAutomationDto[]; canManage: boolean }>(`/crm/automations?brandId=${enc(brandId!)}`),
  });

export const useAutomationRuns = (brandId: string | null, automationId?: string) =>
  useQuery({
    queryKey: [KEY, "automation-runs", brandId, automationId ?? ""],
    enabled: !!brandId,
    queryFn: () => apiFetch<{ items: CrmAutomationRunDto[] }>(`/crm/automations/runs?brandId=${enc(brandId!)}${automationId ? `&automationId=${enc(automationId)}` : ""}`),
    refetchInterval: 30_000,
  });

export const useSaveAutomation = (brandId: string) => {
  const refresh = useRefreshCrm();
  return useMutation({
    mutationFn: ({ id, ...body }: Omit<CrmAutomationInput, "brandId"> & { id?: string }) =>
      id
        ? apiFetch<CrmAutomationDto>(`/crm/automations/${enc(id)}`, { method: "PATCH", json: body })
        : apiFetch<CrmAutomationDto>("/crm/automations", { method: "POST", json: { ...body, brandId } }),
    onSuccess: refresh,
  });
};

export const useToggleAutomation = () => {
  const refresh = useRefreshCrm();
  return useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => apiFetch<CrmAutomationDto>(`/crm/automations/${enc(id)}`, { method: "PATCH", json: { enabled } }),
    onSuccess: refresh,
  });
};

export const useDeleteAutomation = () => {
  const refresh = useRefreshCrm();
  return useMutation({ mutationFn: (id: string) => apiFetch<void>(`/crm/automations/${enc(id)}`, { method: "DELETE" }), onSuccess: refresh });
};

/* -------------------------------- duplicates ------------------------------ */

export const useDuplicates = (brandId: string, enabled: boolean) =>
  useQuery({
    queryKey: [KEY, "duplicates", brandId],
    enabled,
    queryFn: () => apiFetch<{ groups: CrmDuplicateGroupDto[]; scanned: number }>(`/crm/duplicates?brandId=${enc(brandId)}`),
  });

/** Folds `otherId` into `keepId`: notes, history and details move; nothing else is deleted. */
export const useMergeInto = () => {
  const refresh = useRefreshCrm();
  return useMutation({
    mutationFn: ({ keepId, otherId }: { keepId: string; otherId: string }) => apiFetch<CrmLeadDetailDto>(`/crm/leads/${enc(keepId)}/merge`, { method: "POST", json: { otherId } }),
    onSuccess: refresh,
  });
};

/* -------------------------------- follow-ups ------------------------------ */

export const useFollowUpDone = (id: string) => {
  const refresh = useRefreshCrm();
  return useMutation({
    mutationFn: (note: string) => apiFetch<CrmLeadDetailDto>(`/crm/leads/${enc(id)}/followup-done`, { method: "POST", json: { today: localDay(), ...(note.trim() ? { note: note.trim() } : {}) } }),
    onSuccess: refresh,
  });
};

/* -------------------------------- analytics ------------------------------- */

export type AnalyticsFilters = Omit<CrmAnalyticsQuery, "brandId" | "today">;

const analyticsBody = (brandId: string, f: AnalyticsFilters) => {
  const body: Record<string, string> = { brandId, today: localDay(), from: f.from, to: f.to };
  for (const k of ["owner", "source", "campaign", "pipelineId", "field", "fieldValue"] as const) if (f[k]) body[k] = f[k]!;
  return body;
};

export const useCrmAnalytics = (brandId: string, f: AnalyticsFilters) =>
  useQuery({
    queryKey: [KEY, "analytics", brandId, f],
    queryFn: () => apiFetch<CrmAnalyticsDto>("/crm/analytics", { method: "POST", json: analyticsBody(brandId, f) }),
    placeholderData: (prev, query) => (query?.queryKey[2] === brandId ? prev : undefined),
  });

export const useExportAnalytics = (brandId: string, brandName: string) =>
  useMutation({
    mutationFn: async (f: AnalyticsFilters) => {
      const blob = await apiFetchBlob("/crm/analytics/export", { method: "POST", json: analyticsBody(brandId, f) });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `crm-report-${brandName.replace(/[\\/:*?"<>|]+/g, " ").trim() || "brand"}-${f.from}-to-${f.to}.xlsx`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    },
  });

/* -------------------------------- assistant ------------------------------- */

export const useCrmAssistant = (brandId: string) =>
  useMutation({ mutationFn: (q: Pick<CrmAssistantInput, "quick" | "question">) => apiFetch<CrmAssistantAnswer>("/crm/assistant", { method: "POST", json: { brandId, today: localDay(), ...q } }) });

export const useLeadAi = (id: string) => useMutation({ mutationFn: (task: CrmLeadAiTask) => apiFetch<CrmLeadAiDto>(`/crm/leads/${enc(id)}/ai`, { method: "POST", json: { task, today: localDay() } }) });

export const useSaveInsight = (brandId: string) =>
  useMutation({ mutationFn: (b: { text: string; evidence: string }) => apiFetch<{ id: string }>("/crm/insights", { method: "POST", json: { brandId, ...b } }) });
