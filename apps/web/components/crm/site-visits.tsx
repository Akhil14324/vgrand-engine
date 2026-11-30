"use client";

import { CalendarCheck, Check, UserX, X } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatSlot, type SiteVisitDto } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { toast } from "@/components/ui/toaster";
import { ApiRequestError, apiFetch } from "@/lib/api";
import { cn } from "@/lib/utils";

/** Site visits booked on WhatsApp: upcoming ones, and past ones the team still has to mark. */
export function SiteVisits({ brandId }: { brandId: string }) {
  const qc = useQueryClient();
  const visits = useQuery({
    queryKey: ["crm", "visits", brandId],
    queryFn: () => apiFetch<{ items: SiteVisitDto[] }>(`/marketing-agents/visits?brandId=${encodeURIComponent(brandId)}`),
    select: (d) => d.items,
    refetchInterval: 60_000,
  });
  const mark = useMutation({
    mutationFn: ({ id, status }: { id: string; status: "visited" | "no_show" | "cancelled" }) => apiFetch<SiteVisitDto>(`/marketing-agents/visits/${id}`, { method: "PATCH", json: { status } }),
    onSuccess: (_d, v) => {
      toast.success(v.status === "no_show" ? "Marked no-show. New times were sent, or the broker was asked to call." : v.status === "visited" ? "Marked visited" : "Cancelled");
      return qc.invalidateQueries({ queryKey: ["crm"] });
    },
    onError: (e) => toast.error(e instanceof ApiRequestError ? e.message : "Could not save"),
  });
  const now = Date.now();
  const list = (visits.data ?? []).filter((v) => v.status === "booked");
  if (!list.length) return null;
  const done = (visits.data ?? []).filter((v) => v.status === "visited").length;
  return (
    <Card className="space-y-2 p-3">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <CalendarCheck className="size-4" /> Site visits
        <span className="text-xs font-normal text-muted-foreground">{list.length} booked · {done} visited in the last 14 days</span>
      </div>
      <ul className="divide-y">
        {list.map((v) => {
          const past = new Date(v.slotAt).getTime() < now;
          return (
            <li key={v.id} className="flex flex-wrap items-center gap-2 py-1.5 text-sm">
              <span className={cn("w-40 shrink-0 font-medium", past && "text-amber-700 dark:text-amber-300")}>{formatSlot(new Date(v.slotAt))}</span>
              <span className="min-w-0 flex-1 truncate">
                {v.name || "Lead"} · +{v.phone}
                {v.sourceCode && <span className="text-xs text-muted-foreground"> · from {v.sourceCode.startsWith("ad:") ? "ad" : v.sourceCode}</span>}
              </span>
              {past ? (
                <span className="flex gap-1">
                  <Button size="sm" variant="outline" disabled={mark.isPending} onClick={() => mark.mutate({ id: v.id, status: "visited" })}><Check /> Visited</Button>
                  <Button size="sm" variant="outline" disabled={mark.isPending} onClick={() => mark.mutate({ id: v.id, status: "no_show" })}><UserX /> No-show</Button>
                </span>
              ) : (
                <Button size="sm" variant="ghost" disabled={mark.isPending} onClick={() => mark.mutate({ id: v.id, status: "cancelled" })}><X /> Cancel</Button>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
