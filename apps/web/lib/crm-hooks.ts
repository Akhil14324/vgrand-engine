"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CrmAlertSettingsDto, CrmAlertSettingsInput, CrmAlertTestDto, CrmAlertTestInput, CrmReelStatDto, CrmColumn, CrmImportInput, CrmInstagramAccountDto, CrmInstagramRouteInput, CrmLeadCreateInput, CrmLeadDetailDto, CrmLeadListDto, CrmLeadUpdateInput, CrmNoteInput, CrmRemindersDto,
} from "@catgpt/types";
import { apiFetch, apiFetchBlob } from "@/lib/api";

const KEY = "crm";
const useRefresh = () => {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: [KEY] });
};

/** The viewer's calendar date, so "today" and "overdue" follow their clock. */
export function localDay(d = new Date()): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

export interface CrmFilters {
  stage: string;
  source: string;
  owner: string;
  q: string;
  due: string;
  page: number;
}

export const useCrmLeads = (brandId: string | null, f: CrmFilters) =>
  useQuery({
    queryKey: [KEY, "leads", brandId, f],
    enabled: !!brandId,
    queryFn: () => {
      const p = new URLSearchParams({ brandId: brandId!, today: localDay(), page: String(f.page) });
      for (const key of ["stage", "source", "owner", "q", "due"] as const) if (f[key]) p.set(key, f[key]);
      return apiFetch<CrmLeadListDto>(`/crm/leads?${p}`);
    },
    // Keeps the list on screen while a filter changes, but never shows another brand's leads.
    placeholderData: (prev, query) => (query?.queryKey[2] === brandId ? prev : undefined),
    refetchInterval: 15_000,
  });

export const useCrmLead = (id: string | null) =>
  useQuery({ queryKey: [KEY, "lead", id], enabled: !!id, queryFn: () => apiFetch<CrmLeadDetailDto>(`/crm/leads/${id}`), refetchInterval: 15_000 });

export const useCreateLead = () => {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (b: CrmLeadCreateInput) => apiFetch<{ id: string }>("/crm/leads", { method: "POST", json: b }), onSuccess: refresh });
};
export const useUpdateLead = (id: string) => {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (b: CrmLeadUpdateInput) => apiFetch<CrmLeadDetailDto>(`/crm/leads/${id}`, { method: "PATCH", json: b }), onSuccess: refresh });
};
/** One table cell. Shown at once, and saved one at a time so quick edits of a row can't undo each other. */
export const useSaveCell = (brandId: string) => {
  const qc = useQueryClient();
  const key = [KEY, "leads", brandId];
  return useMutation({
    scope: { id: "crm-cell" },
    mutationFn: ({ id, patch }: { id: string; patch: CrmLeadUpdateInput }) => apiFetch<CrmLeadDetailDto>(`/crm/leads/${id}`, { method: "PATCH", json: patch }),
    onMutate: async ({ id, patch }) => {
      await qc.cancelQueries({ queryKey: key });
      qc.setQueriesData<CrmLeadListDto>({ queryKey: key }, (data) => {
        if (!data) return data;
        const items = data.items.map((l) => {
          if (l.id !== id) return l;
          const { fields, custom, ownerId, ...rest } = patch;
          return {
            ...l,
            ...rest,
            ...(ownerId !== undefined ? { ownerId, ownerName: data.members.find((m) => m.id === ownerId)?.name ?? null } : {}),
            fields: { ...l.fields, ...fields },
            custom: { ...l.custom, ...custom },
          };
        });
        return { ...data, items };
      });
    },
    onSettled: () => qc.invalidateQueries({ queryKey: [KEY] }),
  });
};

/** The brand's table columns (owner only). Shown at once, saved in order. */
export const useSaveSheet = (brandId: string) => {
  const qc = useQueryClient();
  const key = [KEY, "leads", brandId];
  return useMutation({
    scope: { id: "crm-sheet" },
    mutationFn: (columns: CrmColumn[]) => apiFetch<{ columns: CrmColumn[] }>("/crm/sheet", { method: "PUT", json: { brandId, columns } }),
    onMutate: async (columns) => {
      await qc.cancelQueries({ queryKey: key });
      qc.setQueriesData<CrmLeadListDto>({ queryKey: key }, (data) => data && { ...data, columns });
    },
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });
};

export const useAddLeadNote = (id: string) => {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (b: CrmNoteInput) => apiFetch<{ ok: true }>(`/crm/leads/${id}/notes`, { method: "POST", json: b }), onSuccess: refresh });
};
export const useMergeLead = (id: string) => {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (otherId: string) => apiFetch<CrmLeadDetailDto>(`/crm/leads/${id}/merge`, { method: "POST", json: { otherId } }), onSuccess: refresh });
};
export const useDeleteLead = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch<void>(`/crm/leads/${id}`, { method: "DELETE" }),
    onSuccess: (_r, id) => {
      qc.removeQueries({ queryKey: [KEY, "lead", id] });
      return qc.invalidateQueries({ queryKey: [KEY] });
    },
  });
};
export const useImportLeads = () => {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: (b: CrmImportInput) => apiFetch<{ added: number; updated: number; unchanged: number; invalid: number }>("/crm/import", { method: "POST", json: b }),
    onSuccess: refresh,
  });
};

export const useExportLeads = () =>
  useMutation({
    mutationFn: async (brandId: string) => {
      const url = URL.createObjectURL(await apiFetchBlob(`/crm/export?brandId=${encodeURIComponent(brandId)}`));
      const a = document.createElement("a");
      a.href = url;
      a.download = `leads-${localDay()}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    },
  });

/** Every lead of the brand as a real Excel (.xlsx) file, with a notes sheet. */
export const useExportLeadsXlsx = () =>
  useMutation({
    mutationFn: async ({ brandId, brandName }: { brandId: string; brandName: string }) => {
      const url = URL.createObjectURL(await apiFetchBlob(`/crm/export.xlsx?brandId=${encodeURIComponent(brandId)}`));
      const a = document.createElement("a");
      a.href = url;
      a.download = `leads-${brandName.replace(/[\\/:*?"<>|]+/g, " ").trim() || "brand"}-${localDay()}.xlsx`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    },
  });

export const useCrmReels = (brandId: string) =>
  useQuery({ queryKey: [KEY, "reels", brandId], queryFn: () => apiFetch<{ items: CrmReelStatDto[] }>(`/crm/reels?brandId=${encodeURIComponent(brandId)}`), select: (d) => d.items });
export const useCrmAlerts = (brandId: string) =>
  useQuery({ queryKey: [KEY, "alerts", brandId], queryFn: () => apiFetch<CrmAlertSettingsDto>(`/crm/alerts?brandId=${encodeURIComponent(brandId)}`) });
export const useSaveCrmAlerts = () => {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (b: CrmAlertSettingsInput) => apiFetch<CrmAlertSettingsDto>("/crm/alerts", { method: "PUT", json: b }), onSuccess: refresh });
};

export const useTestCrmAlert = () =>
  useMutation({ mutationFn: (b: CrmAlertTestInput) => apiFetch<CrmAlertTestDto>("/crm/alerts/test", { method: "POST", json: b }) });

export const useCrmInstagram = (brandId: string) =>
  useQuery({
    queryKey: [KEY, "instagram", brandId],
    queryFn: () => apiFetch<{ items: CrmInstagramAccountDto[] }>(`/crm/instagram?brandId=${encodeURIComponent(brandId)}`),
    select: (d) => d.items,
  });
export const useSetCrmInstagram = () => {
  const refresh = useRefresh();
  return useMutation({ mutationFn: (b: CrmInstagramRouteInput) => apiFetch<{ added: number }>("/crm/instagram", { method: "PUT", json: b }), onSuccess: refresh });
};

/** Follow-ups due today or overdue (all brands). Polled so the bell stays current. */
export const useCrmReminders = (enabled = true) =>
  useQuery({
    queryKey: [KEY, "reminders", localDay()],
    enabled,
    queryFn: () => apiFetch<CrmRemindersDto>(`/crm/reminders?today=${localDay()}`),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
