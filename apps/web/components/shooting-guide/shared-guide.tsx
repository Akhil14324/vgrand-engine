"use client";

import { useState } from "react";
import { FileText } from "lucide-react";
import type { Guide } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { openPrintView } from "@/lib/guide-export";
import { PlayerCanvas, PlayerControls, usePlayer } from "./guide-player";
import { SceneCard } from "./scene-card";
import { guideTimeline } from "@catgpt/types";

/** Read-only player and plan, for the share link. */
export function SharedGuide({ guide }: { guide: Guide }) {
  const player = usePlayer(guide);
  const [sel, setSel] = useState(0);
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,620px)_minmax(0,1fr)]">
      <div className="space-y-3 lg:sticky lg:top-2 lg:self-start">
        <PlayerCanvas guide={guide} player={player} />
        <PlayerControls guide={guide} player={player} selected={sel} onSelect={setSel} />
        <Button size="sm" variant="outline" onClick={() => void openPrintView(guide)}><FileText /> Print / save as PDF</Button>
      </div>
      <div className="space-y-3">
        {guide.summary && <p className="text-sm text-muted-foreground">{guide.summary}</p>}
        {guide.scenes.map((_, i) => <SceneCard key={i} guide={guide} index={i} active={i === sel} onSelect={() => { setSel(i); player.seek(guideTimeline(guide)[i]!.start + 0.05); }} />)}
      </div>
    </div>
  );
}
