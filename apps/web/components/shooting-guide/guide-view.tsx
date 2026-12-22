"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, Clapperboard, Film, Loader2, Trash2 } from "lucide-react";
import { formatClock, type Guide, type GuideDetailDto } from "@catgpt/types";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { RequireAuth } from "@/components/require-auth";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { toast } from "@/components/ui/toaster";
import { ApiRequestError } from "@/lib/api";
import { analyzeScript, useDeleteGuide, useGuide, useGuideConfig, useGuideList } from "@/lib/guide-hooks";
import { DEFAULT_INPUT, InputPanel, type InputValues } from "./input-panel";
import { Workspace } from "./workspace";

const STAGES = ["Reading the script...", "Planning scenes and shots...", "Placing actors, props and camera...", "Building the animation..."];

export function ShootingGuideView() {
  return (
    <RequireAuth>
      <div className="app-safe-screen flex flex-col">
        <header className="flex items-center gap-3 border-b px-3 py-2.5 sm:px-4">
          <Button variant="ghost" size="icon" asChild><Link href="/" aria-label="Back to studio"><ArrowLeft /></Link></Button>
          <div className="min-w-0 flex-1">
            <h1 className="flex items-center gap-1.5 font-display text-lg font-semibold leading-tight tracking-tight"><Clapperboard className="size-5" /> AI Shooting Director</h1>
            <p className="truncate text-xs text-muted-foreground">Paste a script: get a virtual director with an animated director view, a camera preview and a scene-by-scene shooting plan</p>
          </div>
          <NotificationBell />
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-7xl space-y-4 px-3 py-4 sm:px-4 sm:py-6"><Body /></div>
        </main>
      </div>
    </RequireAuth>
  );
}

function Body() {
  const router = useRouter();
  const params = useSearchParams();
  const openId = params.get("id");
  const config = useGuideConfig();
  const list = useGuideList();
  const del = useDeleteGuide();
  const loaded = useGuide(openId);
  const [input, setInput] = useState<InputValues>(DEFAULT_INPUT);
  const [guide, setGuide] = useState<Guide | null>(null);
  const [saved, setSaved] = useState<GuideDetailDto | null>(null);
  const [script, setScript] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [stageIdx, setStageIdx] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  // the project the user just left with "New guide": the URL still names it until router.replace lands
  const [left, setLeft] = useState<string | null>(null);

  // opening a saved project
  useEffect(() => {
    if (loaded.data && loaded.data.id !== saved?.id && loaded.data.id !== left) {
      setSaved(loaded.data);
      setGuide(loaded.data.guide);
      setScript(loaded.data.script);
      setNote(null);
    }
  }, [loaded.data, saved?.id, left]);
  useEffect(() => { if (left && openId !== left) setLeft(null); }, [openId, left]);
  useEffect(() => () => { if (timer.current) clearInterval(timer.current); }, []);

  async function generate() {
    setBusy(true);
    setError(null);
    setStageIdx(0);
    timer.current = setInterval(() => setStageIdx((n) => Math.min(n + 1, STAGES.length - 1)), 3500);
    try {
      const r = await analyzeScript({ script: input.script, durationSec: input.durationSec, aspect: input.aspect, language: input.language, basic: input.basic, referenceNote: input.referenceNote || undefined });
      const g: Guide = input.referenceImage ? { ...r.guide, scenes: r.guide.scenes.map((s, i) => (i === 0 ? { ...s, refImage: input.referenceImage, refMode: "inset" } : s)) } : r.guide;
      setGuide(g);
      setScript(input.script);
      setSaved(null);
      setNote(r.note);
      if (openId) router.replace("/tools/shooting-guide");
    } catch (e) {
      const msg = e instanceof ApiRequestError ? e.message : "Something went wrong while analysing the script. Please try again.";
      setError(msg);
      toast.error(msg);
    } finally {
      if (timer.current) clearInterval(timer.current);
      setBusy(false);
    }
  }

  if (openId && loaded.isLoading) return <div className="flex justify-center py-20"><Loader2 className="animate-spin" /></div>;
  if (openId && loaded.isError) return <Card className="p-6 text-sm">This project could not be opened. <Link className="underline" href="/tools/shooting-guide">Back to the tool</Link></Card>;

  if (guide) {
    return (
      <Workspace
        guide={guide}
        setGuide={setGuide}
        script={script}
        saved={saved}
        onSaved={(d) => { setSaved(d); if (!openId) router.replace(`/tools/shooting-guide?id=${d.id}`); }}
        config={config.data}
        note={note}
        onBack={() => { if (openId) setLeft(openId); setGuide(null); setSaved(null); setNote(null); router.replace("/tools/shooting-guide"); }}
      />
    );
  }

  return (
    <div className="space-y-8">
      <InputPanel value={input} onChange={setInput} config={config.data} busy={busy} stage={STAGES[stageIdx]!} onGenerate={() => void generate()} error={error} />
      {!!list.data?.length && (
        <section className="mx-auto w-full max-w-3xl space-y-2">
          <h2 className="text-sm font-semibold">Saved projects</h2>
          {list.data.map((g) => (
            <Card key={g.id} className="flex items-center gap-3 p-3">
              <Film className="size-5 shrink-0 text-muted-foreground" />
              <Link href={`/tools/shooting-guide?id=${g.id}`} className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{g.title}</div>
                <div className="text-xs text-muted-foreground">{g.scenes} scenes · {formatClock(g.durationSec)} · {g.aspect}{g.shared ? " · shared" : ""} · {new Date(g.updatedAt).toLocaleDateString()}</div>
              </Link>
              <Button size="icon" variant="ghost" aria-label={`Delete ${g.title}`} onClick={() => { if (confirm(`Delete "${g.title}"? This cannot be undone.`)) del.mutate(g.id, { onSuccess: () => toast.success("Deleted"), onError: () => toast.error("Could not delete") }); }}><Trash2 /></Button>
            </Card>
          ))}
        </section>
      )}
    </div>
  );
}
