"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AnalyzeScriptInput, CostEstimate, Guide, GuideConfigDto, GuideDetailDto, GuideScene, GuideSummaryDto } from "@catgpt/types";
import { apiFetch } from "./api";

export const useGuideConfig = () => useQuery({ queryKey: ["guide-config"], queryFn: () => apiFetch<GuideConfigDto>("/shooting-guides/config"), staleTime: 60_000 });
export const useGuideList = () => useQuery({ queryKey: ["guides"], queryFn: () => apiFetch<GuideSummaryDto[]>("/shooting-guides") });
export const useGuide = (id: string | null) => useQuery({ queryKey: ["guide", id], enabled: !!id, queryFn: () => apiFetch<GuideDetailDto>(`/shooting-guides/${id}`) });

export const analyzeScript = (input: AnalyzeScriptInput) => apiFetch<{ guide: Guide; note: string | null }>("/shooting-guides/analyze", { method: "POST", json: input });
export const estimateAnalysis = (chars: number, basic: boolean) => apiFetch<CostEstimate>("/shooting-guides/estimate", { method: "POST", json: { chars, basic } });
export const regenerateSceneApi = (guide: Guide, index: number, instruction: string) =>
  apiFetch<{ scene: GuideScene }>("/shooting-guides/regenerate-scene", { method: "POST", json: { guide: { ...guide, scenes: guide.scenes.map((s) => ({ ...s, refImage: null })) }, index, instruction } });
export const voiceApi = (text: string, language: string, gender: "female" | "male", quoteOnly: boolean) =>
  apiFetch<{ estimate: CostEstimate; url: string | null; durationSec: number | null }>("/shooting-guides/voice", { method: "POST", json: { text, language, gender, quoteOnly } });

export function useSaveGuide() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string | null; title: string; script: string; guide: Guide }) =>
      v.id
        ? apiFetch<GuideDetailDto>(`/shooting-guides/${v.id}`, { method: "PUT", json: { title: v.title, script: v.script, guide: v.guide } })
        : apiFetch<GuideDetailDto>("/shooting-guides", { method: "POST", json: { title: v.title, script: v.script, guide: v.guide } }),
    onSuccess: (d) => {
      qc.setQueryData(["guide", d.id], d);
      void qc.invalidateQueries({ queryKey: ["guides"] });
    },
  });
}
export function useDeleteGuide() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (id: string) => apiFetch<void>(`/shooting-guides/${id}`, { method: "DELETE" }), onSuccess: () => void qc.invalidateQueries({ queryKey: ["guides"] }) });
}
export function useShareGuide() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; on: boolean }) => apiFetch<GuideDetailDto>(`/shooting-guides/${v.id}/share`, { method: "POST", json: { on: v.on } }),
    onSuccess: (d) => {
      qc.setQueryData(["guide", d.id], d);
      void qc.invalidateQueries({ queryKey: ["guides"] });
    },
  });
}
