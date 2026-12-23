"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  IG_PRODUCTION_FORMAT_LABELS,
  IG_PRODUCTION_FORMATS,
  type IgBrief,
  type IgIdeaDto,
  type IgIdeaScene,
  type IgProductionDto,
  type IgProductionFormat,
} from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useProductionAction, useStartCarousel } from "@/lib/ig-trends-hooks";
import { useStudio } from "@/lib/store";
import { Notice } from "./parts";
import { Paid, rupees } from "./paid";

interface Props {
  idea: IgIdeaDto;
  workspaceId: string | null;
  brandId: string;
  isOwner: boolean;
  usdInr: number;
}

/** Sending an approved idea to the Shorts Factory and the other production tools. */
export function Productions({ idea, workspaceId, brandId, isOwner, usdInr }: Props) {
  const act = useProductionAction(workspaceId, brandId);
  const [picking, setPicking] = useState(false);
  const [format, setFormat] = useState<IgProductionFormat>("reel");
  const ready = idea.status === "approved" && !!idea.content.full;
  const free = IG_PRODUCTION_FORMATS.filter((f) => !idea.productions.some((p) => p.format === f));
  const chosen = free.includes(format) ? format : free[0];
  if (!idea.productions.length && idea.status !== "approved") return null;
  return (
    <div className="space-y-2 border-t pt-3">
      {idea.status === "approved" && !idea.content.full && <p className="text-muted-foreground">Write the full script to send this to the Shorts Factory.</p>}
      {ready && chosen && !picking && (
        <Button type="button" size="sm" onClick={() => setPicking(true)}>
          Send to Shorts Factory
        </Button>
      )}
      {ready && chosen && picking && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2">
            Format
            <Select value={chosen} onChange={(e) => setFormat(e.target.value as IgProductionFormat)} className="h-9 w-auto">
              {free.map((f) => (
                <option key={f} value={f}>
                  {IG_PRODUCTION_FORMAT_LABELS[f]}
                </option>
              ))}
            </Select>
          </label>
          <Button
            type="button"
            size="sm"
            disabled={act.isPending}
            onClick={() => act.mutate({ path: "", body: { ideaId: idea.id, format: chosen } }, { onSuccess: () => setPicking(false) })}
          >
            Make draft (free)
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setPicking(false)}>
            Cancel
          </Button>
        </div>
      )}
      {act.isError && <Notice tone="error">{act.error.message}</Notice>}
      {idea.productions.map((p) => (
        <Draft key={p.id} production={p} idea={idea} workspaceId={workspaceId} brandId={brandId} isOwner={isOwner} usdInr={usdInr} />
      ))}
    </div>
  );
}

const STATUS = { draft: "Draft", in_production: "In production", completed: "Completed" } as const;

function Draft({ production: p, idea, workspaceId, brandId, isOwner, usdInr }: Props & { production: IgProductionDto }) {
  const act = useProductionAction(workspaceId, brandId);
  const carousel = useStartCarousel(workspaceId, brandId);
  const openConversation = useStudio((s) => s.openConversation);
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const approved = idea.status === "approved";
  const max = p.estimate?.maxUsd ?? 0;
  const cost = !max ? "₹0" : max * usdInr < 1 ? "under ₹1" : `${rupees(p.estimate!.minUsd, usdInr)}–${rupees(max, usdInr)}`;
  const error = act.error ?? carousel.error;
  return (
    <details className="rounded-md border p-2">
      <summary className="cursor-pointer">
        <b>{IG_PRODUCTION_FORMAT_LABELS[p.format]}</b> · {STATUS[p.status]}
      </summary>
      <div className="mt-2 space-y-2">
        {p.notes.map((n) => (
          <p key={n} className="text-xs text-muted-foreground">
            {n}
          </p>
        ))}
        {error && <Notice tone="error">{error.message}</Notice>}
        {!p.projectId && !approved && <Notice tone="warn">The idea changed or is no longer approved. Approve it again before making the project.</Notice>}
        {editing ? (
          <BriefEditor
            key={p.updatedAt}
            brief={p.brief}
            busy={act.isPending}
            onCancel={() => setEditing(false)}
            onSave={(brief) => act.mutate({ path: `/${p.id}`, method: "PATCH", body: { brief, base: p.updatedAt } }, { onSuccess: () => setEditing(false) })}
          />
        ) : (
          <Brief brief={p.brief} />
        )}
        <details>
          <summary className="cursor-pointer text-muted-foreground">Trend evidence sent with it ({idea.evidence.items.length})</summary>
          <p className="mt-1">{idea.content.why}</p>
          <ul className="mt-1 list-disc pl-5">
            {idea.evidence.items.map((e) => (
              <li key={e.id} className="break-words">
                {e.handle && `@${e.handle}: `}
                {e.label} — {e.detail}
              </li>
            ))}
          </ul>
        </details>

        {!p.projectId && !editing && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setEditing(true)}>
                Edit draft
              </Button>
              {isOwner && approved && p.format === "carousel" && p.carousel && (
                <Paid label={`Make ${p.carousel.slides} slides`} cost={`up to ${rupees(p.estimate?.maxUsd ?? 0, usdInr)}`} disabled={carousel.isPending} onConfirm={() => carousel.mutate(p.carousel!)} />
              )}
              {isOwner && approved && p.format !== "carousel" && (
                <Button type="button" size="sm" disabled={act.isPending} onClick={() => act.mutate({ path: `/${p.id}/project` })}>
                  Create {p.format === "guide" ? "shooting guide" : "reel project"}
                </Button>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {!isOwner
                ? "Only the workspace owner can make the project."
                : p.format === "guide"
                  ? "Free."
                  : p.format === "carousel"
                    ? "Slide images are paid and count against today's image limit."
                    : `Creating it is free. Rendering, which you start in Reel Studio, is estimated at ${cost}.`}
            </p>
          </div>
        )}

        {p.projectId && (
          <div className="flex flex-wrap items-center gap-2">
            {p.href && (
              <Button asChild size="sm">
                <Link href={p.href}>Open {p.format === "guide" ? "shooting guide" : "in Reel Studio"}</Link>
              </Button>
            )}
            {p.conversationId && (
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  openConversation(p.conversationId!);
                  router.push("/");
                }}
              >
                Open carousel
              </Button>
            )}
            {!p.href && !p.conversationId && <span className="text-muted-foreground">Made in the owner&apos;s account.</span>}
            {p.format === "guide" && p.status !== "completed" && (
              <Button type="button" size="sm" variant="outline" disabled={act.isPending} onClick={() => act.mutate({ path: `/${p.id}/complete` })}>
                Mark complete
              </Button>
            )}
          </div>
        )}
      </div>
    </details>
  );
}

const FIELDS: { key: Exclude<keyof IgBrief, "scenes" | "hashtags">; label: string; rows: number }[] = [
  { key: "title", label: "Title", rows: 1 },
  { key: "concept", label: "Concept", rows: 3 },
  { key: "hook", label: "Opening hook", rows: 2 },
  { key: "script", label: "Full script", rows: 6 },
  { key: "editing", label: "Editing and transitions", rows: 3 },
  { key: "audio", label: "Suggested audio", rows: 2 },
  { key: "caption", label: "Caption", rows: 4 },
  { key: "cta", label: "Call to action", rows: 1 },
];

const SCENE_FIELDS: [Exclude<keyof IgIdeaScene, "durationSec">, string][] = [
  ["visual", "Visual"],
  ["camera", "Camera"],
  ["movement", "Movement"],
  ["narration", "Voice"],
  ["onScreenText", "On-screen text"],
];

function Brief({ brief }: { brief: IgBrief }) {
  return (
    <dl className="space-y-1">
      {FIELDS.map((f) => (
        <div key={f.key}>
          <dt className="text-xs text-muted-foreground">{f.label}</dt>
          <dd className="whitespace-pre-wrap break-words">{brief[f.key] || "—"}</dd>
        </div>
      ))}
      <dt className="text-xs text-muted-foreground">Hashtags</dt>
      <dd className="break-words">{brief.hashtags.join(" ") || "—"}</dd>
      <dt className="text-xs text-muted-foreground">Shooting plan</dt>
      <dd>
        <ol className="list-decimal pl-5">
          {brief.scenes.map((s, i) => (
            <li key={i} className="break-words">
              {s.durationSec}s · {SCENE_FIELDS.flatMap(([k, label]) => (s[k] ? [`${label}: ${s[k]}`] : [])).join(" · ")}
            </li>
          ))}
        </ol>
      </dd>
    </dl>
  );
}

function BriefEditor({ brief, busy, onSave, onCancel }: { brief: IgBrief; busy: boolean; onSave: (b: IgBrief) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState(brief);
  const [tags, setTags] = useState(brief.hashtags.join(" "));
  const scene = (i: number, patch: Partial<IgIdeaScene>) => setDraft({ ...draft, scenes: draft.scenes.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  return (
    <div className="space-y-2">
      {FIELDS.map((f) => (
        <label key={f.key} className="block">
          <span className="text-xs text-muted-foreground">{f.label}</span>
          <Textarea rows={f.rows} value={draft[f.key]} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} />
        </label>
      ))}
      <label className="block">
        <span className="text-xs text-muted-foreground">Hashtags</span>
        <Input value={tags} onChange={(e) => setTags(e.target.value)} />
      </label>
      {draft.scenes.map((s, i) => (
        <fieldset key={i} className="space-y-1 rounded-md border p-2">
          <legend className="px-1">Scene {i + 1}</legend>
          <label className="block">
            <span className="text-xs text-muted-foreground">Seconds</span>
            <Input type="number" min={1} max={60} value={s.durationSec} onChange={(e) => scene(i, { durationSec: Number(e.target.value) })} />
          </label>
          {SCENE_FIELDS.map(([k, label]) => (
            <label key={k} className="block">
              <span className="text-xs text-muted-foreground">{label}</span>
              <Input value={s[k]} onChange={(e) => scene(i, { [k]: e.target.value })} />
            </label>
          ))}
          {draft.scenes.length > 1 && (
            <Button type="button" size="sm" variant="ghost" onClick={() => setDraft({ ...draft, scenes: draft.scenes.filter((_, j) => j !== i) })}>
              Remove scene
            </Button>
          )}
        </fieldset>
      ))}
      <div className="flex gap-2">
        <Button type="button" size="sm" disabled={busy} onClick={() => onSave({ ...draft, hashtags: tags.split(/[\s,]+/).filter(Boolean) })}>
          Save draft
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
