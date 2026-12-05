"use client";

import { NotificationBell } from "@/components/notifications/notification-bell";
import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CheckCircle2, Copy, ExternalLink, Loader2, Search, Sparkles, TrendingUp } from "lucide-react";
import type { SeoStateDto, Severity } from "@catgpt/types";
import { RequireAuth } from "@/components/require-auth";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toaster";
import { ApiRequestError, apiFetch } from "@/lib/api";
import { useBrands } from "@/lib/hooks";
import { cn } from "@/lib/utils";

const errText = (e: unknown, f: string) => (e instanceof ApiRequestError ? e.message : f);
const SEV: Record<Severity, string> = {
  critical: "bg-red-500/15 text-red-700 dark:text-red-300",
  high: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  medium: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  low: "bg-muted text-muted-foreground",
};
const PRI: Record<string, string> = { high: "text-red-700 dark:text-red-300", medium: "text-amber-700 dark:text-amber-300", low: "text-muted-foreground" };
const copy = (t: string) => void navigator.clipboard?.writeText(t).then(() => toast.success("Copied"), () => toast.error("Could not copy"));

export function SeoView() {
  return (
    <RequireAuth>
      <div className="app-safe-screen flex flex-col">
        <header className="flex items-center gap-3 border-b px-3 py-2.5 sm:px-4">
          <Button variant="ghost" size="icon" asChild>
            <Link href="/" aria-label="Back to studio"><ArrowLeft /></Link>
          </Button>
          <div className="min-w-0 flex-1">
            <h1 className="flex items-center gap-1.5 font-display text-lg font-semibold leading-tight tracking-tight"><Search className="size-5" /> Local SEO</h1>
            <p className="truncate text-xs text-muted-foreground">Audit your website for local search, and the keywords to push now</p>
          </div>
          <NotificationBell />
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-5xl space-y-4 px-3 py-4 sm:px-4 sm:py-6">
            <Body />
          </div>
        </main>
      </div>
    </RequireAuth>
  );
}

function Body() {
  const brands = useBrands();
  const [pick, setPick] = useState<string | null>(null);
  if (brands.isLoading) return <Skeleton className="h-40 w-full" />;
  const list = brands.data ?? [];
  const brand = list.find((b) => b.id === pick) ?? list[0];
  if (!brand) return <Card className="p-6 text-sm">SEO works per brand. <Link className="underline" href="/brand">Create a brand</Link> first.</Card>;
  return (
    <>
      {list.length > 1 && (
        <Select className="w-auto min-w-56" value={brand.id} onChange={(e) => setPick(e.target.value)} aria-label="Brand">
          {list.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </Select>
      )}
      <Seo key={brand.id} brandId={brand.id} />
    </>
  );
}

function Seo({ brandId }: { brandId: string }) {
  const qc = useQueryClient();
  const key = ["seo", brandId];
  const q = useQuery({ queryKey: key, queryFn: () => apiFetch<SeoStateDto>(`/seo?brandId=${encodeURIComponent(brandId)}`) });
  const set = (d: SeoStateDto) => qc.setQueryData(key, d);
  const save = useMutation({ mutationFn: (b: { url: string; city: string }) => apiFetch<SeoStateDto>("/seo/site", { method: "PUT", json: { brandId, ...b } }), onSuccess: set });
  const audit = useMutation({ mutationFn: () => apiFetch<SeoStateDto>("/seo/audit", { method: "POST", json: { brandId } }), onSuccess: set });
  const kw = useMutation({ mutationFn: () => apiFetch<SeoStateDto>("/seo/keywords", { method: "POST", json: { brandId } }), onSuccess: set });
  const [form, setForm] = useState<{ url: string; city: string } | null>(null);

  if (q.isError) return <Card className="p-4 text-sm">{errText(q.error, "Could not load SEO")}</Card>;
  if (!q.data) return <Skeleton className="h-60 w-full" />;
  const s = q.data;
  const f = form ?? { url: s.site?.url ?? "https://", city: s.site?.city ?? "Ongole" };
  const a = s.audit;

  return (
    <div className="space-y-4">
      <Card className="space-y-2 p-4">
        <h2 className="text-sm font-semibold">Your website</h2>
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(f, { onSuccess: () => { setForm(null); toast.success("Saved"); }, onError: (e2) => toast.error(errText(e2, "Could not save")) });
          }}
        >
          <Input className="min-w-64 flex-1" placeholder="https://your-website.com" value={f.url} onChange={(e) => setForm({ ...f, url: e.target.value })} aria-label="Website" />
          <Input className="w-36" placeholder="City" value={f.city} onChange={(e) => setForm({ ...f, city: e.target.value })} aria-label="City" />
          <Button type="submit" variant="outline" disabled={save.isPending}>Save</Button>
          <Button type="button" disabled={!s.site || audit.isPending} onClick={() => audit.mutate(undefined, { onError: (e2) => toast.error(errText(e2, "Audit failed")) })}>
            {audit.isPending ? <Loader2 className="animate-spin" /> : <Search />} Run audit
          </Button>
        </form>
        {s.auditError && <p className="text-sm text-red-600">Last audit failed: {s.auditError}</p>}
      </Card>

      {a && (
        <Card className="space-y-4 p-4">
          <div className="flex flex-wrap items-center gap-4">
            <ScoreRing score={a.score} />
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="text-xs text-muted-foreground">Audited {new Date(a.createdAt).toLocaleString()} · {a.facts.url}</div>
              {a.dimensions.map((d) => (
                <div key={d.key} className="flex items-center gap-2 text-xs">
                  <span className="w-44 shrink-0">{d.label}</span>
                  <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
                    <span className={cn("block h-full rounded-full", d.score / d.max >= 0.75 ? "bg-emerald-500" : d.score / d.max >= 0.4 ? "bg-amber-500" : "bg-red-500")} style={{ width: `${(d.score / d.max) * 100}%` }} />
                  </span>
                  <span className="w-10 text-right tabular-nums">{d.score}/{d.max}</span>
                </div>
              ))}
            </div>
          </div>

          <section className="space-y-1.5">
            <h3 className="text-sm font-semibold">Fix these, most important first</h3>
            {!a.findings.length && <p className="text-sm text-muted-foreground">Nothing to fix on the home page.</p>}
            <ul className="space-y-1.5">
              {a.findings.map((x) => (
                <li key={x.id} className="rounded-xl border p-2.5 text-sm">
                  <div className="flex items-start gap-2">
                    <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase", SEV[x.severity])}>{x.severity}</span>
                    <span className="font-medium">{x.title}</span>
                  </div>
                  <p className="mt-1 text-muted-foreground">{x.fix}</p>
                </li>
              ))}
            </ul>
          </section>

          <section className="space-y-1.5">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">Ready-to-paste local schema</h3>
              <Button size="sm" variant="ghost" onClick={() => copy(a.schemaSnippet)}><Copy /> Copy</Button>
            </div>
            <p className="text-xs text-muted-foreground">Paste into the site&apos;s &lt;head&gt;. Replace anything in [brackets] (PIN code, exact map coordinates).</p>
            <pre className="max-h-64 overflow-auto rounded-xl bg-muted/60 p-3 text-[11px] leading-relaxed">{a.schemaSnippet}</pre>
          </section>

          {a.passed.length > 0 && (
            <details className="text-sm">
              <summary className="cursor-pointer text-muted-foreground">{a.passed.length} checks passed</summary>
              <ul className="mt-1 grid gap-1 sm:grid-cols-2">{a.passed.map((p) => <li key={p} className="flex gap-1.5 text-xs"><CheckCircle2 className="size-3.5 text-emerald-600" />{p}</li>)}</ul>
            </details>
          )}
          <p className="text-[11px] text-muted-foreground">{a.limitations.join(" ")} Checks follow the local-SEO framework of Claude SEO by AgriciDaniel (MIT).</p>
        </Card>
      )}

      <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="flex items-center gap-1.5 text-sm font-semibold"><TrendingUp className="size-4" /> Keywords to push now</h2>
          <Button size="sm" className="ml-auto" disabled={kw.isPending} onClick={() => kw.mutate(undefined, { onError: (e2) => toast.error(errText(e2, "Keyword search failed")) })}>
            {kw.isPending ? <Loader2 className="animate-spin" /> : <Sparkles />} {kw.isPending ? "Searching the web..." : "Find keywords"}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">Searches what buyers in your city type, local news and what&apos;s trending in Andhra right now, and turns it into keywords for your titles, Google Business Profile posts, blog and reel captions. Aditya sees them too.</p>
        {s.keywords ? (
          <>
            <div className="overflow-x-auto rounded-xl border">
              <table className="w-full text-xs">
                <thead className="bg-muted/50 text-left text-muted-foreground">
                  <tr><th className="px-2 py-1.5 font-medium">Keyword</th><th className="px-2 font-medium">Type</th><th className="px-2 font-medium">Why now</th><th className="px-2 font-medium">Use it in</th></tr>
                </thead>
                <tbody>
                  {s.keywords.ideas.map((k) => (
                    <tr key={k.keyword} className="border-t align-top">
                      <td className="px-2 py-1.5"><button type="button" className="text-left font-semibold hover:underline" onClick={() => copy(k.keyword)} title="Copy">{k.keyword}</button><div className={cn("text-[10px] font-semibold uppercase", PRI[k.priority])}>{k.priority}</div></td>
                      <td className="px-2 py-1.5">{k.intent}</td>
                      <td className="px-2 py-1.5 text-muted-foreground">{k.why}</td>
                      <td className="px-2 py-1.5">{k.useIn}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
              <span>{new Date(s.keywords.createdAt).toLocaleString()} · {s.keywords.live ? "from a live web search" : "from model knowledge (no live search)"}</span>
              {s.keywords.sources.map((src) => (
                <a key={src.url} href={src.url} target="_blank" rel="noreferrer" className="inline-flex max-w-48 items-center gap-1 truncate rounded-full border px-2 py-0.5 hover:bg-accent"><ExternalLink className="size-3 shrink-0" /><span className="truncate">{src.title}</span></a>
              ))}
            </div>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">No keyword search yet.</p>
        )}
      </Card>
    </div>
  );
}

function ScoreRing({ score }: { score: number }) {
  const r = 34;
  const c = 2 * Math.PI * r;
  const color = score >= 75 ? "stroke-emerald-500" : score >= 45 ? "stroke-amber-500" : "stroke-red-500";
  return (
    <div className="relative size-24 shrink-0">
      <svg viewBox="0 0 80 80" className="size-24 -rotate-90">
        <circle cx="40" cy="40" r={r} className="fill-none stroke-muted" strokeWidth="8" />
        <circle cx="40" cy="40" r={r} className={cn("fill-none transition-all", color)} strokeWidth="8" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - score / 100)} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-display text-2xl font-semibold leading-none">{score}</span>
        <span className="text-[10px] text-muted-foreground">/ 100</span>
      </div>
    </div>
  );
}
