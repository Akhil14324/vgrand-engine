"use client";

import { useState } from "react";
import { GitMerge, Loader2 } from "lucide-react";
import { CRM_DUPLICATE_REASON_LABEL, type CrmDuplicateGroupDto } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toaster";
import { useDuplicates, useMergeInto } from "@/lib/crm-intel-hooks";
import { cn } from "@/lib/utils";
import { STAGE_LABEL, SOURCE_LABEL, dayLabel, errText } from "./labels";

type DupLead = CrmDuplicateGroupDto["leads"][number];

/**
 * Possible duplicates across the brand's active leads (same phone, same email, or the same
 * name at the same company). Nothing is merged or deleted on its own: the team picks the lead
 * to keep, and merging moves the other's notes, history, messages and visits onto it.
 */
export function DuplicatesDialog({ brandId, onClose, onOpen }: { brandId: string; onClose: () => void; onOpen: (id: string) => void }) {
  const dups = useDuplicates(brandId, true);
  const merge = useMergeInto();
  const [keep, setKeep] = useState<Record<number, string>>({});
  const groups = dups.data?.groups ?? [];

  const mergeGroup = async (i: number, g: CrmDuplicateGroupDto) => {
    const keepId = keep[i] ?? g.leads[0]!.id;
    const others = g.leads.filter((l) => l.id !== keepId);
    if (!window.confirm(`Merge ${others.length} lead${others.length > 1 ? "s" : ""} into L-${g.leads.find((l) => l.id === keepId)?.number}? Their notes and history move to the kept lead; the others are removed.`)) return;
    try {
      for (const o of others) await merge.mutateAsync({ keepId, otherId: o.id });
      toast.success("Leads merged");
      void dups.refetch();
    } catch (e) {
      toast.error(errText(e, "Could not merge"));
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Possible duplicates</DialogTitle>
          <DialogDescription>
            Leads that share a phone number, an email, or a name and company. Pick the one to keep and merge: nothing is deleted without you.
          </DialogDescription>
        </DialogHeader>
        {dups.isLoading ? (
          <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Checking leads…
          </p>
        ) : dups.isError ? (
          <p className="py-6 text-sm text-destructive">{errText(dups.error, "Could not check for duplicates")}</p>
        ) : !groups.length ? (
          <p className="py-6 text-sm text-muted-foreground">No duplicates among {dups.data?.scanned.toLocaleString() ?? 0} active leads.</p>
        ) : (
          <div className="max-h-[65vh] space-y-3 overflow-y-auto pr-1">
            <p className="text-xs text-muted-foreground">
              {groups.length} group{groups.length > 1 ? "s" : ""} in {dups.data!.scanned.toLocaleString()} active leads.
            </p>
            {groups.map((g, i) => {
              const keepId = keep[i] ?? g.leads[0]!.id;
              return (
                <div key={g.leads.map((l) => l.id).join()} className="rounded-md border">
                  <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-3 py-1.5 text-xs">
                    <span className="font-medium">Same {CRM_DUPLICATE_REASON_LABEL[g.reason].toLowerCase()}</span>
                    <Button size="sm" variant="outline" className="ml-auto h-7" disabled={merge.isPending} onClick={() => mergeGroup(i, g)}>
                      <GitMerge className="size-3.5" /> Merge into the kept lead
                    </Button>
                  </div>
                  <div className="divide-y">
                    {g.leads.map((l) => (
                      <Row key={l.id} lead={l} kept={l.id === keepId} onKeep={() => setKeep({ ...keep, [i]: l.id })} onOpen={() => onOpen(l.id)} />
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Row({ lead, kept, onKeep, onOpen }: { lead: DupLead; kept: boolean; onKeep: () => void; onOpen: () => void }) {
  return (
    <label className={cn("flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm", kept && "bg-primary/5")}>
      <input type="radio" checked={kept} onChange={onKeep} aria-label={`Keep L-${lead.number}`} />
      <span className="font-mono text-xs text-muted-foreground">L-{lead.number}</span>
      <span className="min-w-28 font-medium">{lead.name ?? "No name"}</span>
      <span className="text-muted-foreground">{lead.phone ? `+${lead.phone}` : lead.email ?? ""}</span>
      {lead.company && <span className="text-muted-foreground">{lead.company}</span>}
      <span className="text-xs">{STAGE_LABEL[lead.stage]}</span>
      <span className="text-xs text-muted-foreground">
        {SOURCE_LABEL[lead.source as keyof typeof SOURCE_LABEL] ?? lead.source} · added {dayLabel(lead.createdAt.slice(0, 10))} · {lead.notes} note{lead.notes === 1 ? "" : "s"}
      </span>
      {kept && <span className="rounded bg-primary/15 px-1.5 text-xs font-medium text-primary">Keep</span>}
      <button
        type="button"
        className="ml-auto text-xs text-primary underline"
        onClick={(e) => {
          e.preventDefault();
          onOpen();
        }}
      >
        Open
      </button>
    </label>
  );
}
