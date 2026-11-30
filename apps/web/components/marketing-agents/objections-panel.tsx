"use client";

import { Loader2, MessageCircleQuestion, RefreshCw } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";
import { ApiRequestError, apiFetch } from "@/lib/api";

interface Topic {
  topic: string;
  count: number;
  example: string;
  answerIdea: string;
}
interface Report {
  createdAt: string;
  messages: number;
  topics: Topic[];
}

/** Buyers' worries grouped from their WhatsApp messages, with a content idea that answers each. */
export function ObjectionsPanel({ brandId }: { brandId: string }) {
  const qc = useQueryClient();
  const key = ["marketing-agents", "objections", brandId];
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<{ report: Report | null }>(`/marketing-agents/objections?brandId=${encodeURIComponent(brandId)}`), select: (d) => d.report });
  const run = useMutation({
    mutationFn: () => apiFetch<{ report: Report | null }>("/marketing-agents/objections", { method: "POST", json: { brandId } }),
    onSuccess: (d) => {
      qc.setQueryData(key, d);
      if (!d.report) toast.info("Not enough customer messages yet (needs at least 5 in the last 30 days).");
    },
    onError: (e) => toast.error(e instanceof ApiRequestError ? e.message : "Could not read the chats"),
  });
  const r = q.data;
  const max = Math.max(1, ...(r?.topics.map((t) => t.count) ?? [1]));
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between">
        <h4 className="flex items-center gap-1.5 font-semibold uppercase tracking-wide text-muted-foreground"><MessageCircleQuestion className="size-3.5" /> What buyers worry about</h4>
        <Button size="sm" variant="ghost" className="h-7" disabled={run.isPending} onClick={() => run.mutate()}>
          {run.isPending ? <Loader2 className="animate-spin" /> : <RefreshCw />} Read chats
        </Button>
      </div>
      {!r ? (
        <p className="text-muted-foreground">Grouped from your leads&apos; WhatsApp messages (last 30 days, phone numbers removed). Aditya uses it to assign answer reels. Refreshed every Monday.</p>
      ) : (
        <>
          <p className="text-muted-foreground">From {r.messages} messages · {new Date(r.createdAt).toLocaleDateString()} · counts are approximate</p>
          <ul className="space-y-1.5">
            {r.topics.map((t) => (
              <li key={t.topic} className="rounded-lg border p-2">
                <div className="flex items-center gap-2">
                  <span className="font-semibold">{t.topic}</span>
                  <span className="ml-auto text-muted-foreground">~{t.count}</span>
                </div>
                <div className="my-1 h-1 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-violet-500" style={{ width: `${(t.count / max) * 100}%` }} /></div>
                <div className="italic text-muted-foreground">&ldquo;{t.example}&rdquo;</div>
                <div className="mt-0.5"><span className="font-medium">Answer with:</span> {t.answerIdea}</div>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
