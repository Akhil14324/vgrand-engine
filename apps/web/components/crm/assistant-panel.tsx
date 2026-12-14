"use client";

import { useState } from "react";
import { BookmarkPlus, Loader2, Send, Sparkles, X } from "lucide-react";
import { CRM_QUICK_LABEL, CRM_QUICK_QUESTIONS, type CrmAssistantAnswer, type CrmQuickQuestion } from "@catgpt/types";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { useCrmAssistant, useSaveInsight } from "@/lib/crm-intel-hooks";
import { errText } from "./labels";

/**
 * The CRM assistant. Ready-made questions are answered straight from the records; a free
 * question goes to the AI model with a summary of this brand's leads (no phone numbers or
 * emails). Answers can be kept as an insight the Marketing Agents see in shared memory.
 */
export function AssistantPanel({ brandId, onOpenLead, onClose }: { brandId: string; onOpenLead: (id: string) => void; onClose: () => void }) {
  const ask = useCrmAssistant(brandId);
  const keep = useSaveInsight(brandId);
  const [question, setQuestion] = useState("");
  const [asked, setAsked] = useState<string>("");
  const [answer, setAnswer] = useState<CrmAssistantAnswer | null>(null);
  const [saved, setSaved] = useState(false);

  const run = (q: { quick?: CrmQuickQuestion; question?: string }, label: string) => {
    setAsked(label);
    setSaved(false);
    ask.mutate(q, { onSuccess: setAnswer, onError: (e) => toast.error(errText(e, "The assistant couldn't answer")) });
  };

  return (
    <Card className="flex max-h-[80vh] flex-col overflow-hidden">
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <Sparkles className="size-4 text-primary" />
        <h2 className="flex-1 text-sm font-semibold">CRM assistant</h2>
        <Button size="icon" variant="ghost" className="size-8" aria-label="Close assistant" onClick={onClose}>
          <X className="size-4" />
        </Button>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-sm">
        <div className="flex flex-wrap gap-1.5">
          {CRM_QUICK_QUESTIONS.map((k) => (
            <button
              key={k}
              disabled={ask.isPending}
              onClick={() => run({ quick: k }, CRM_QUICK_LABEL[k])}
              className="rounded-full border px-2.5 py-1 text-left text-xs hover:bg-muted disabled:opacity-50"
            >
              {CRM_QUICK_LABEL[k]}
            </button>
          ))}
        </div>

        {ask.isPending && (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> {asked}
          </p>
        )}
        {answer && !ask.isPending && (
          <div className="space-y-2 rounded-md border p-3">
            <p className="text-xs font-medium text-muted-foreground">{asked}</p>
            <Markdown>{answer.text}</Markdown>
            {answer.table && (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b text-left text-muted-foreground">
                      {answer.table.columns.map((c, i) => <th key={i} className="py-1 pr-2 font-medium">{c}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {answer.table.rows.map((r, i) => (
                      <tr key={i} className="border-b last:border-0">
                        {r.map((c, k) => <td key={k} className="py-1 pr-2 tabular-nums">{c}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {answer.leads.length > 0 && (
              <ul className="divide-y rounded-md border">
                {answer.leads.map((l) => (
                  <li key={l.id}>
                    <button className="flex w-full flex-col px-2 py-1.5 text-left hover:bg-muted/50" onClick={() => onOpenLead(l.id)}>
                      <span className="font-medium">{l.label}</span>
                      {l.detail && <span className="text-xs text-muted-foreground">{l.detail}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-muted-foreground">
              <span>{answer.by === "data" ? "Worked out from your CRM records." : `Written by ${answer.model ?? "the AI model"} from your CRM records. Check before acting.`}</span>
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto h-7 text-xs"
                disabled={saved || keep.isPending}
                title="Keep this as an insight the Marketing Agents can see (unconfirmed until you confirm it there)"
                onClick={() =>
                  keep.mutate(
                    { text: `${asked}: ${answer.text.replace(/[#*_`>]/g, "").replace(/\s+/g, " ").trim()}`.slice(0, 500), evidence: answer.by === "data" ? "CRM records" : `CRM records via ${answer.model ?? "AI"}` },
                    { onSuccess: () => { setSaved(true); toast.success("Saved to the Marketing Agents' memory"); }, onError: (e) => toast.error(errText(e, "Could not save")) },
                  )
                }
              >
                <BookmarkPlus className="size-3.5" /> {saved ? "Saved" : "Save as insight"}
              </Button>
            </div>
          </div>
        )}
      </div>
      <form
        className="flex items-end gap-2 border-t p-2"
        onSubmit={(e) => {
          e.preventDefault();
          const q = question.trim();
          if (!q) return;
          run({ question: q }, q);
          setQuestion("");
        }}
      >
        <Textarea
          rows={2}
          className="min-h-0 flex-1 resize-none text-sm"
          placeholder="Ask about your leads, e.g. Which source brought the most hot leads this month?"
          maxLength={1000}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <Button type="submit" size="icon" aria-label="Ask" disabled={!question.trim() || ask.isPending}>
          <Send className="size-4" />
        </Button>
      </form>
    </Card>
  );
}
