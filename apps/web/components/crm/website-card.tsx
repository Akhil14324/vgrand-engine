"use client";

import { useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useCrmWebsite } from "@/lib/crm-hooks";
import { cn } from "@/lib/utils";

const DAYS = [7, 30, 90] as const;

/** What happened on the company website. Counts only: no visitor is named here, people who left their details are leads in the CRM. */
const EVENT_LABEL: Record<string, string> = {
  call_tap: "Call",
  whatsapp_tap: "WhatsApp",
  directions_tap: "Directions",
  email_tap: "Email",
  walkthrough_tap: "3D walkthrough",
  brochure_tap: "Brochure",
  page_view: "Page views",
};
const label = (name: string) => EVENT_LABEL[name] ?? name.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

function Tile({ title, value }: { title: string; value: number }) {
  return (
    <div className="rounded-lg border p-3">
      <p className="text-xs text-muted-foreground">{title}</p>
      <p className="text-2xl font-semibold tabular-nums">{value.toLocaleString()}</p>
    </div>
  );
}

function Bars({ title, rows, map = (n: string) => n }: { title: string; rows: { name: string; total: number }[]; map?: (n: string) => string }) {
  const top = rows.slice(0, 8);
  const max = Math.max(1, ...top.map((r) => r.total));
  return (
    <div>
      <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h4>
      {top.length ? (
        <ul className="space-y-1.5">
          {top.map((r) => (
            <li key={r.name} className="text-sm">
              <div className="flex justify-between gap-2">
                <span className="truncate">{map(r.name)}</span>
                <span className="tabular-nums text-muted-foreground">{r.total.toLocaleString()}</span>
              </div>
              <div className="mt-0.5 h-1.5 rounded bg-muted"><div className="h-full rounded bg-primary" style={{ width: `${(r.total / max) * 100}%` }} /></div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">Nothing yet.</p>
      )}
    </div>
  );
}

export function WebsiteCard({ brandId, onClose }: { brandId: string; onClose: () => void }) {
  const [days, setDays] = useState<number>(30);
  const stats = useCrmWebsite(brandId, days);
  const d = stats.data;
  return (
    <Card className="space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">Website visitors</h3>
        <div className="ml-auto flex gap-1">
          {DAYS.map((n) => (
            <Button key={n} size="sm" variant={days === n ? "default" : "outline"} onClick={() => setDays(n)}>{n} days</Button>
          ))}
          <Button size="sm" variant="ghost" onClick={onClose}>Close</Button>
        </div>
      </div>
      {stats.isLoading ? (
        <Skeleton className="h-32 w-full" />
      ) : !d ? (
        <p className="text-sm text-destructive">Could not load the website numbers.</p>
      ) : (
        <>
          {!d.connected && (
            <p className={cn("rounded-md border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200")}>
              The website is not connected to this brand yet. Ask the admin to set WEBSITE_LEAD_TOKEN and WEBSITE_LEAD_BRAND_ID on the API, and the same token on the website.
            </p>
          )}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Tile title="Leads from the website" value={d.leads} />
            <Tile title="Agreed to be contacted (pop-up)" value={d.consented} />
            <Tile title="Taps (Call, WhatsApp, …)" value={d.taps} />
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <Bars title="What visitors tapped" rows={d.byEvent} map={label} />
            <Bars title="Where visitors came from" rows={d.bySource} />
            <Bars title="Where leads came from" rows={d.leadsBySource} />
          </div>
          <p className="text-xs text-muted-foreground">Everyone who left their details is in the lead list with the source “Website”. Counts here never name a visitor.</p>
        </>
      )}
    </Card>
  );
}
