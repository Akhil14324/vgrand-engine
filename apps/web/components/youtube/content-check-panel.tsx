"use client";

/**
 * Inside the publish dialog: as soon as the video is on the server (a file the
 * user chose, or a reel CatGPT made) it is checked automatically, and the verdict
 * shows before anything is scheduled. Advice only: it never blocks publishing.
 */
import { useEffect, useRef, useState } from "react";
import { Clapperboard, Loader2 } from "lucide-react";
import type { ContentCheckSourceRequest } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useContentCheckSource } from "@/lib/youtube-hooks";
import { Result } from "./content-check-tab";

type Source = ContentCheckSourceRequest["source"];
const NICHE_KEY = "catgpt.contentCheck.niche";
const ACTION = { post_now: "bg-green-500/15 text-green-800 dark:text-green-200", test_first: "bg-amber-500/15 text-amber-800 dark:text-amber-200", fix_first: "bg-red-500/15 text-red-800 dark:text-red-200" } as const;

export function ContentCheckPanel({ source, channelId, defaultNiche }: { source: Source | null; channelId: string | null; defaultNiche: string }) {
  const [niche, setNiche] = useState("");
  const [open, setOpen] = useState(false);
  const check = useContentCheckSource();
  const lastKey = useRef<string | null>(null);

  // Niche: what the user typed last, else the channel's categories.
  useEffect(() => {
    if (niche) return;
    let saved = "";
    try {
      saved = localStorage.getItem(NICHE_KEY) ?? "";
    } catch {
      // not remembered
    }
    setNiche(defaultNiche || saved);
  }, [defaultNiche, niche]);

  const key = source ? `${source.type}:${source.type === "file" ? source.fileId : source.reelId}:${channelId ?? ""}` : null;
  const run = () => {
    if (!source || niche.trim().length < 2) return;
    lastKey.current = key;
    try {
      localStorage.setItem(NICHE_KEY, niche.trim());
    } catch {
      // not remembered
    }
    check.mutate({ platform: "youtube", niche: niche.trim(), channelId: channelId || undefined, source });
  };

  // A new video (or channel) is checked on its own once a niche is known.
  useEffect(() => {
    if (key && key !== lastKey.current && niche.trim().length >= 2 && !check.isPending) run();
  }, [key, niche]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!source) return null;
  const d = check.data;
  return (
    <div className="space-y-2 rounded-lg border p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex items-center gap-1.5 font-medium"><Clapperboard className="h-4 w-4" />Content check</p>
        <Input className="h-8 w-52 text-xs" value={niche} onChange={(e) => setNiche(e.target.value)} placeholder="Niche, e.g. real estate" aria-label="Niche" />
        <Button size="sm" variant="outline" className="h-8" onClick={run} disabled={check.isPending || niche.trim().length < 2}>
          {check.isPending ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}{d ? "Check again" : "Check"}
        </Button>
        {check.isPending && <span className="text-xs text-muted-foreground">Watching the video, about a minute…</span>}
        {d && <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-medium", ACTION[d.decision.action])}>{d.decision.headline}</span>}
        {d && <Button size="sm" variant="ghost" className="ml-auto h-8 text-xs" onClick={() => setOpen((o) => !o)}>{open ? "Hide details" : "Show details"}</Button>}
      </div>
      {check.isError && <p className="text-xs text-destructive">{check.error instanceof Error ? check.error.message : "The check failed"} You can still publish.</p>}
      {d && !open && <p className="text-xs text-muted-foreground">Hook {d.hook.score}/100 · Story {d.story.score}/100. {d.decision.platformNote}</p>}
      {d && open && <Result d={d} />}
    </div>
  );
}
