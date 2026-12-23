"use client";

import { useState, type ReactNode } from "react";
import {
  IG_IDEA_BATCH,
  IG_IDEA_CARD_SECTIONS,
  IG_IDEA_LANGUAGES,
  IG_IDEA_SCRIPT_SECTIONS,
  IG_IDEA_SECTION_LABELS,
  type IgEvidence,
  type IgIdeaDto,
  type IgIdeaLanguage,
  type IgIdeaScene,
  type IgIdeaSection,
  type IgIdeasState,
  type IgIdeaStatus,
} from "@catgpt/types";
import { fmtDate } from "@/components/guava-report";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useReelIdeaAction, useReelIdeas } from "@/lib/ig-trends-hooks";
import { Notice } from "./parts";

type Action = ReturnType<typeof useReelIdeaAction>;
export interface IdeaBrand {
  id: string;
  name: string;
}

export function RecommendationsTab({ workspaceId, brands, activeId }: { workspaceId: string | null; brands: IdeaBrand[]; activeId: string | null }) {
  const [picked, setPicked] = useState<string | null>(null);
  const brandId = brands.find((b) => b.id === (picked ?? activeId))?.id ?? brands[0]?.id;
  if (!brandId) return <Notice tone="warn">Add a business in Brand Engine first, so ideas can be written for it.</Notice>;
  return (
    <div className="space-y-4">
      {brands.length > 1 && (
        <label className="flex items-center gap-2 text-sm">
          Business
          <Select value={brandId} onChange={(e) => setPicked(e.target.value)} className="h-9 w-auto">
            {brands.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        </label>
      )}
      <ForBrand key={brandId} workspaceId={workspaceId} brandId={brandId} />
    </div>
  );
}

const rupees = (usd: number, rate: number) => `₹${(usd * rate).toFixed(usd * rate < 10 ? 1 : 0)}`;

/** A paid button: the first press shows the estimate, the second spends. */
function Paid({ label, cost, onConfirm, disabled }: { label: string; cost: string; onConfirm: () => void; disabled?: boolean }) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => setAsking(true)}>
        {label}
      </Button>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-2 text-sm">
      Paid AI call, about {cost}.
      <Button
        type="button"
        size="sm"
        disabled={disabled}
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        Yes, {label.toLowerCase()}
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => setAsking(false)}>
        Cancel
      </Button>
    </span>
  );
}

function Evidence({ items }: { items: IgEvidence[] }) {
  return (
    <ul className="space-y-2">
      {items.map((e) => (
        <li key={e.id} className="rounded-md border p-2">
          <p className="break-words">
            {e.handle && <b>@{e.handle} </b>}
            {e.permalink ? (
              <a href={e.permalink} target="_blank" rel="noreferrer" className="underline underline-offset-2">
                {e.label}
              </a>
            ) : (
              e.label
            )}
          </p>
          <p className="text-xs text-muted-foreground">{e.detail}</p>
        </li>
      ))}
    </ul>
  );
}

function ForBrand({ workspaceId, brandId }: { workspaceId: string | null; brandId: string }) {
  const query = useReelIdeas(workspaceId, brandId);
  const act = useReelIdeaAction(workspaceId, brandId);
  const [status, setStatus] = useState<IgIdeaStatus>("suggested");
  const state = query.data;
  if (query.isError) return <Notice tone="error">Couldn&apos;t load recommendations. Please try again.</Notice>;
  if (!state) return <Skeleton className="h-72 w-full" />;
  const shown = state.ideas.filter((i) => i.status === status);
  return (
    <div className="space-y-4">
      {state.notes.map((n) => (
        <Notice key={n} tone="warn">
          {n}
        </Notice>
      ))}
      {state.running && (
        <p role="status" className="rounded-md border p-3 text-sm">
          Writing. This usually takes under a minute; you can leave this tab and come back.
        </p>
      )}
      {state.lastRun?.message && !state.running && <Notice tone={state.lastRun.status === "failed" ? "error" : "warn"}>{state.lastRun.message}</Notice>}
      {act.isError && <Notice tone="error">{act.error.message}</Notice>}

      <Card>
        <CardHeader>
          <CardTitle>Content opportunities</CardTitle>
          <p className="text-xs text-muted-foreground">Worked out from stored data, at no AI cost. Past results don&apos;t promise future ones.</p>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {!state.opportunities.length && <p className="text-muted-foreground">Not enough data yet to point to a gap or a working format.</p>}
          {state.opportunities.map((o) => (
            <details key={`${o.kind}:${o.label}`} className="rounded-md border p-2">
              <summary className="cursor-pointer">
                <b>{o.kind === "gap" ? "Gap" : o.kind === "working" ? "Working" : "Topic"}:</b> {o.label}
                <span className="block text-xs text-muted-foreground">{o.detail}</span>
              </summary>
              <div className="mt-2">
                <Evidence items={state.evidence.filter((e) => o.evidenceIds.includes(e.id))} />
              </div>
            </details>
          ))}
        </CardContent>
      </Card>

      <Generate state={state} brandId={brandId} act={act} />

      <div className="flex flex-wrap gap-2" role="group" aria-label="Ideas by status">
        {(["suggested", "approved", "rejected"] as const).map((s) => (
          <Button key={s} type="button" size="sm" variant={status === s ? "default" : "outline"} onClick={() => setStatus(s)} aria-pressed={status === s}>
            {s[0]!.toUpperCase() + s.slice(1)} ({state.ideas.filter((i) => i.status === s).length})
          </Button>
        ))}
      </div>
      {!shown.length && <p className="text-sm text-muted-foreground">No {status} ideas.</p>}
      {shown.map((idea) => (
        <Idea key={idea.id} idea={idea} state={state} act={act} />
      ))}
    </div>
  );
}

function Generate({ state, brandId, act }: { state: IgIdeasState; brandId: string; act: Action }) {
  const [language, setLanguage] = useState<IgIdeaLanguage>(state.language);
  const [audience, setAudience] = useState(state.audience);
  const [goal, setGoal] = useState(state.goal);
  const [same, setSame] = useState(false);
  if (!state.configured) return <p className="text-sm text-muted-foreground">Writing ideas isn&apos;t set up on this server.</p>;
  if (!state.canEdit) return <p className="text-sm text-muted-foreground">Only the workspace owner can generate, edit and approve ideas.</p>;
  const cost = rupees(state.estimate.batchUsd, state.usdInr);
  const run = (force: boolean) =>
    act.mutate({ path: "", body: { brandId, language, audience, goal, force } }, { onSuccess: (r) => setSame(!!r.cached) });
  const changed = (set: (v: string) => void) => (e: { target: { value: string } }) => {
    set(e.target.value);
    setSame(false);
  };
  const busy = act.isPending || !!state.running;
  return (
    <Card>
      <CardHeader>
        <CardTitle>New ideas</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="space-y-1">
            <span className="text-muted-foreground">Language</span>
            <Select value={language} onChange={(e) => (setLanguage(e.target.value as IgIdeaLanguage), setSame(false))}>
              {IG_IDEA_LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </Select>
          </label>
          <label className="space-y-1">
            <span className="text-muted-foreground">Target audience</span>
            <Input value={audience} maxLength={300} onChange={changed(setAudience)} placeholder="Who should watch" />
          </label>
          <label className="space-y-1">
            <span className="text-muted-foreground">Goal</span>
            <Input value={goal} maxLength={300} onChange={changed(setGoal)} placeholder="What it should lead to" />
          </label>
        </div>
        {same && <Notice tone="warn">Nothing has changed since your last ideas, which are below. Generating again costs another {cost}.</Notice>}
        <Paid label={same ? "Generate anyway" : `Generate ${IG_IDEA_BATCH} ideas`} cost={cost} disabled={busy} onConfirm={() => run(same)} />
        <p className="text-xs text-muted-foreground">
          Used this month: {rupees(state.monthSpentUsd, state.usdInr)} of {rupees(state.monthLimitUsd, state.usdInr)}.
        </p>
      </CardContent>
    </Card>
  );
}

function Idea({ idea, state, act }: { idea: IgIdeaDto; state: IgIdeasState; act: Action }) {
  const c = idea.content;
  const writable = state.canEdit && state.configured;
  const busy = act.isPending || !!state.running;
  const decide = (status: IgIdeaStatus) => act.mutate({ path: `/${idea.id}`, method: "PATCH", body: { status } });
  const section = (s: IgIdeaSection) => <Section key={s} idea={idea} section={s} state={state} act={act} />;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="break-words">{c.title}</CardTitle>
        <p className="text-xs text-muted-foreground">
          AI suggestion · {c.format || "format not stated"} · {IG_IDEA_LANGUAGES.find((l) => l.code === idea.language)?.label} · {fmtDate(idea.createdAt)} · AI cost{" "}
          {rupees(idea.costUsd, state.usdInr)}
        </p>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {c.warnings.map((w) => (
          <Notice key={w} tone="warn">
            {w}
          </Notice>
        ))}
        <p className="break-words">
          <b>Hook:</b> {c.hook}
        </p>
        <p className="break-words">{c.concept}</p>
        <details>
          <summary className="cursor-pointer font-medium">Verified data behind it ({idea.evidence.items.length})</summary>
          <div className="mt-2">
            {idea.evidence.items.length ? (
              <Evidence items={idea.evidence.items} />
            ) : (
              <p className="text-muted-foreground">No collected data supports this idea. Treat it as the AI&apos;s own suggestion.</p>
            )}
          </div>
        </details>
        <details>
          <summary className="cursor-pointer font-medium">{c.full ? "Idea and full script" : "Idea details"}</summary>
          <div className="mt-2 space-y-3">
            {IG_IDEA_CARD_SECTIONS.map(section)}
            {c.full && IG_IDEA_SCRIPT_SECTIONS.map(section)}
          </div>
        </details>
        {writable && (
          <div className="flex flex-wrap items-center gap-2">
            {!c.full && (
              <Paid
                label="Write full script"
                cost={rupees(state.estimate.scriptUsd, state.usdInr)}
                disabled={busy}
                onConfirm={() => act.mutate({ path: `/${idea.id}/script` })}
              />
            )}
            {idea.status !== "approved" && (
              <Button type="button" size="sm" disabled={busy} onClick={() => decide("approved")}>
                Approve
              </Button>
            )}
            {idea.status !== "rejected" && (
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => decide("rejected")}>
                Reject
              </Button>
            )}
            {idea.status !== "suggested" && (
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => decide("suggested")}>
                Move back to suggested
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

const valueOf = (idea: IgIdeaDto, s: IgIdeaSection): unknown =>
  (IG_IDEA_CARD_SECTIONS as readonly string[]).includes(s)
    ? idea.content[s as (typeof IG_IDEA_CARD_SECTIONS)[number]]
    : idea.content.full?.[s as (typeof IG_IDEA_SCRIPT_SECTIONS)[number]];

const SCENE_FIELDS: [keyof IgIdeaScene, string][] = [
  ["visual", "Visual"],
  ["camera", "Camera"],
  ["movement", "Movement"],
  ["narration", "Voice"],
  ["onScreenText", "On-screen text"],
];

function Section({ idea, section, state, act }: { idea: IgIdeaDto; section: IgIdeaSection; state: IgIdeasState; act: Action }) {
  const value = valueOf(idea, section);
  const [draft, setDraft] = useState<unknown>(undefined);
  const [instruction, setInstruction] = useState("");
  const editing = draft !== undefined;
  const busy = act.isPending || !!state.running;
  const save = () =>
    act.mutate(
      {
        path: `/${idea.id}`,
        method: "PATCH",
        body: { section, value: section === "hashtags" ? String(draft).split(/[\s,]+/).filter(Boolean) : draft },
      },
      { onSuccess: () => setDraft(undefined) },
    );

  let shown: ReactNode;
  if (section === "scenes") {
    shown = (
      <ol className="space-y-2">
        {(value as IgIdeaScene[]).map((scene, i) => (
          <li key={i} className="rounded-md border p-2">
            <b>
              Scene {i + 1} · {scene.durationSec}s
            </b>
            {SCENE_FIELDS.map(([k, label]) =>
              scene[k] ? (
                <p key={k} className="break-words">
                  <span className="text-muted-foreground">{label}:</span> {scene[k]}
                </p>
              ) : null,
            )}
          </li>
        ))}
      </ol>
    );
  } else if (section === "hashtags") {
    const seen = new Set(idea.evidence.observedTags.map((t) => t.toLowerCase()));
    shown = (
      <p className="flex flex-wrap gap-x-3 gap-y-1">
        {(value as string[]).map((t) => (
          <span key={t}>
            {t} <span className="text-xs text-muted-foreground">{seen.has(t.toLowerCase()) ? "seen on tracked Reels" : "AI suggestion"}</span>
          </span>
        ))}
      </p>
    );
  } else {
    shown = <p className="whitespace-pre-wrap break-words">{(value as string) || "—"}</p>;
  }

  const scenes = draft as IgIdeaScene[];
  return (
    <section className="space-y-1 border-t pt-2">
      <h3 className="font-medium">{IG_IDEA_SECTION_LABELS[section]}</h3>
      {!editing && shown}
      {section === "audio" && idea.evidence.offeredAudio.length > 0 && (
        <p className="text-xs text-muted-foreground">Tracks Instagram offers your account (not a trend chart): {idea.evidence.offeredAudio.join("; ")}</p>
      )}
      {editing &&
        (section === "scenes" ? (
          <div className="space-y-3">
            {scenes.map((scene, i) => (
              <fieldset key={i} className="space-y-1 rounded-md border p-2">
                <legend className="px-1">Scene {i + 1}</legend>
                {SCENE_FIELDS.map(([k, label]) => (
                  <label key={k} className="block">
                    <span className="text-xs text-muted-foreground">{label}</span>
                    <Input value={String(scene[k])} onChange={(e) => setDraft(scenes.map((s, j) => (j === i ? { ...s, [k]: e.target.value } : s)))} />
                  </label>
                ))}
              </fieldset>
            ))}
          </div>
        ) : (
          <Textarea aria-label={IG_IDEA_SECTION_LABELS[section]} rows={section === "script" || section === "caption" ? 8 : 3} value={String(draft)} onChange={(e) => setDraft(e.target.value)} />
        ))}
      {state.canEdit && (
        <div className="flex flex-wrap items-center gap-2">
          {editing ? (
            <>
              <Button type="button" size="sm" disabled={busy} onClick={save}>
                Save
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(undefined)}>
                Cancel
              </Button>
            </>
          ) : (
            <>
              <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(section === "hashtags" ? (value as string[]).join(" ") : value)}>
                Edit
              </Button>
              {state.configured && (
                <>
                  <Input
                    aria-label={`What to change in ${IG_IDEA_SECTION_LABELS[section]}`}
                    value={instruction}
                    maxLength={500}
                    onChange={(e) => setInstruction(e.target.value)}
                    placeholder="What to change (optional)"
                    className="h-8 w-48 text-xs"
                  />
                  <Paid
                    label="Regenerate"
                    cost={rupees(state.estimate.sectionUsd, state.usdInr)}
                    disabled={busy}
                    onConfirm={() => act.mutate({ path: `/${idea.id}/regenerate`, body: { section, instruction } })}
                  />
                </>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
