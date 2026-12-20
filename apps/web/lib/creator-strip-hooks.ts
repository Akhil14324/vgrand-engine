"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CreatorStripDto, CreatorStripOptionsDto, RenderCreatorStripRequest, UpdateCreatorStripRequest } from "@catgpt/types";
import { apiFetch, apiUpload } from "@/lib/api";

const KEY = ["creator-strips"] as const;
const busy = (s?: string) => s === "queued" || s === "rendering";

export function useStripOptions() {
  return useQuery({ queryKey: [...KEY, "options"], queryFn: () => apiFetch<CreatorStripOptionsDto>("/creator-strips/options"), staleTime: 60_000 });
}

export function useStrips() {
  return useQuery({
    queryKey: [...KEY, "list"],
    queryFn: () => apiFetch<{ items: CreatorStripDto[] }>("/creator-strips"),
    select: (d) => d.items,
    refetchInterval: (q) => (q.state.data?.items.some((s) => busy(s.status)) ? 4000 : false),
  });
}

export function useStrip(id: string | null) {
  return useQuery({
    queryKey: [...KEY, "one", id],
    queryFn: () => apiFetch<CreatorStripDto>(`/creator-strips/${id}`),
    enabled: !!id,
    refetchInterval: (q) => (busy(q.state.data?.status) ? 2000 : false),
  });
}

function useStripMutation<V>(fn: (v: V) => Promise<CreatorStripDto>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (d) => {
      qc.setQueryData([...KEY, "one", d.id], d);
      void qc.invalidateQueries({ queryKey: [...KEY, "list"] });
    },
  });
}

export const useUploadStrip = () =>
  useStripMutation((v: { file: File; onProgress?: (f: number) => void }) => {
    const fd = new FormData();
    fd.append("file", v.file);
    return apiUpload<CreatorStripDto>("/creator-strips", fd, v.onProgress);
  });

export const useUpdateStrip = (id: string) =>
  useStripMutation((body: UpdateCreatorStripRequest) => apiFetch<CreatorStripDto>(`/creator-strips/${id}`, { method: "PATCH", json: body }));

export const usePreviewStrip = (id: string) =>
  useStripMutation((body: RenderCreatorStripRequest) => apiFetch<CreatorStripDto>(`/creator-strips/${id}/preview`, { method: "POST", json: body }));

export const useRenderStrip = (id: string) =>
  useStripMutation((body: RenderCreatorStripRequest) => apiFetch<CreatorStripDto>(`/creator-strips/${id}/render`, { method: "POST", json: body }));

export function useDeleteStrip() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch<void>(`/creator-strips/${id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: [...KEY, "list"] }),
  });
}
