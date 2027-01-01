"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MetaAdsAccountDto, MetaAdsOverviewDto, MetaAdsRange } from "@catgpt/types";
import { apiFetch } from "@/lib/api";

export const useAdAccounts = () =>
  useQuery({
    queryKey: ["meta-ads", "accounts"],
    queryFn: () => apiFetch<{ items: MetaAdsAccountDto[] }>("/meta-ads/accounts"),
    select: (d) => d.items,
  });

export const useAdOverview = (brandId: string, range: MetaAdsRange) =>
  useQuery({
    queryKey: ["meta-ads", "campaigns", brandId, range],
    queryFn: () => apiFetch<MetaAdsOverviewDto>(`/meta-ads/${brandId}/campaigns?range=${range}`),
    // Each read is several Meta calls, and Meta rate-limits Standard access.
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

/** Every write refreshes, also after a failure: Meta may have applied part of it. */
export function useAdsAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ path, method = "POST", json }: { path: string; method?: "POST" | "PATCH" | "DELETE"; json?: unknown }) =>
      apiFetch<unknown>(path, { method, json }),
    onSettled: () => qc.invalidateQueries({ queryKey: ["meta-ads"] }),
  });
}
