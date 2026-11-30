"use client";

import { useState } from "react";
import { Copy, Link2, Loader2, Plus, Send } from "lucide-react";
import { TRACKING_KINDS, type TrackingKind } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { toast } from "@/components/ui/toaster";
import { ApiRequestError } from "@/lib/api";
import { useCreateTrackingLink, useSendReport, useTrackingLinks } from "@/lib/marketing-agents-hooks";

const err = (e: unknown, f: string) => toast.error(e instanceof ApiRequestError ? e.message : f);

export function copyText(text: string) {
  void navigator.clipboard?.writeText(text).then(
    () => toast.success("Copied"),
    () => toast.error("Could not copy"),
  );
}

/** One WhatsApp link per reel/post/ad/QR, and what each brought: leads, qualified, visits, sales. */
export function LinksPanel({ brandId }: { brandId: string }) {
  const links = useTrackingLinks(brandId);
  const create = useCreateTrackingLink();
  const report = useSendReport();
  const [label, setLabel] = useState("");
  const [kind, setKind] = useState<TrackingKind>("reel");
  const rows = links.data ?? [];

  return (
    <section className="space-y-2">
      <h4 className="flex items-center gap-1.5 font-semibold uppercase tracking-wide text-muted-foreground"><Link2 className="size-3.5" /> Lead sources</h4>
      <p className="text-muted-foreground">
        Put a link in each reel&apos;s caption, story or bio. The code is typed into the WhatsApp message, so the CRM knows which reel brought the lead. Click-to-WhatsApp ads are tracked automatically.
      </p>
      <form
        className="flex gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (label.trim().length < 2) return;
          create.mutate({ brandId, label: label.trim(), kind }, { onSuccess: (l) => { setLabel(""); if (l.url) copyText(l.url); }, onError: (e) => err(e, "Could not create the link") });
        }}
      >
        <Input className="h-8 text-xs" placeholder="e.g. Clubhouse reel, 5 Dec" value={label} onChange={(e) => setLabel(e.target.value)} />
        <Select className="h-8 w-24 text-xs" value={kind} onChange={(e) => setKind(e.target.value as TrackingKind)} aria-label="Kind">
          {TRACKING_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
        </Select>
        <Button size="sm" type="submit" disabled={create.isPending || label.trim().length < 2}><Plus /> Link</Button>
      </form>
      {rows.length > 0 && (
        <div className="overflow-hidden rounded-lg border">
          <table className="w-full text-[11px]">
            <thead className="bg-muted/50 text-muted-foreground">
              <tr><th className="px-2 py-1 text-left font-medium">Source</th><th className="px-1 font-medium" title="Leads">L</th><th className="px-1 font-medium" title="Qualified">Q</th><th className="px-1 font-medium" title="Site visits">V</th><th className="px-1 font-medium" title="Sales">S</th><th /></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t">
                  <td className="max-w-[150px] px-2 py-1"><div className="font-mono font-semibold">{r.code.startsWith("ad:") ? "Ad" : r.code}</div><div className="truncate text-muted-foreground">{r.label}</div></td>
                  <td className="text-center font-semibold">{r.leads}</td>
                  <td className="text-center">{r.qualified}</td>
                  <td className="text-center">{r.visits}</td>
                  <td className="text-center">{r.won}</td>
                  <td className="pr-1 text-right">{r.url && <button type="button" aria-label="Copy link" title="Copy link" onClick={() => copyText(r.url!)}><Copy className="size-3.5" /></button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!rows.length && !links.isLoading && <p className="text-muted-foreground">No links yet. Generating a reel from Sahithi's card makes one automatically.</p>}
      <Button
        size="sm"
        variant="outline"
        className="w-full"
        disabled={report.isPending}
        onClick={() =>
          report.mutate(brandId, {
            onSuccess: (r) => toast.success(r.delivered ? "Weekly report sent to your WhatsApp" : "Report saved in Aditya's 'Weekly reports' chat (not sent: set your number and an alert template in WhatsApp settings)"),
            onError: (e) => err(e, "Could not send the report"),
          })
        }
      >
        {report.isPending ? <Loader2 className="animate-spin" /> : <Send />} Send this week&apos;s report now
      </Button>
    </section>
  );
}
