"use client";

import { Check, X } from "lucide-react";
import { MARKETING_AGENTS, MARKETING_AGENT_KEYS, type MarketingAgentKey, type MarketingAgentStatusDto } from "@catgpt/types";
import { cn } from "@/lib/utils";
import { AGENT_LOOK } from "./agent-visuals";

export function AgentAvatar({ agent, size = "md", working = false }: { agent: MarketingAgentKey; size?: "sm" | "md" | "lg"; working?: boolean }) {
  const look = AGENT_LOOK[agent];
  const Icon = look.icon;
  const box = size === "lg" ? "size-14" : size === "sm" ? "size-7" : "size-10";
  const icon = size === "lg" ? "size-7" : size === "sm" ? "size-3.5" : "size-5";
  return (
    <span className={cn("relative inline-flex shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-white shadow-md", look.gradient, box)}>
      {working && <span className={cn("absolute inset-0 animate-ping rounded-full bg-gradient-to-br opacity-40", look.gradient)} />}
      <Icon className={cn("relative", icon)} />
    </span>
  );
}

/** The five agents as cards; the selected one opens its full profile. */
export function AgentRoster({ selected, onSelect, statuses }: { selected: MarketingAgentKey; onSelect: (k: MarketingAgentKey) => void; statuses: MarketingAgentStatusDto[] }) {
  const profile = MARKETING_AGENTS[selected];
  const status = statuses.find((s) => s.key === selected);
  const look = AGENT_LOOK[selected];
  return (
    <section className="space-y-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {MARKETING_AGENT_KEYS.map((k) => {
          const a = MARKETING_AGENTS[k];
          const s = statuses.find((x) => x.key === k);
          const active = k === selected;
          return (
            <button
              key={k}
              type="button"
              onClick={() => onSelect(k)}
              aria-pressed={active}
              className={cn(
                "group relative flex flex-col items-start gap-2 overflow-hidden rounded-2xl border bg-card p-3 text-left transition-all hover:-translate-y-0.5 hover:shadow-md",
                active && cn("ring-2 shadow-md", AGENT_LOOK[k].ring),
              )}
            >
              <span className={cn("pointer-events-none absolute -right-6 -top-6 size-20 rounded-full bg-gradient-to-br opacity-15 blur-xl transition-opacity group-hover:opacity-30", AGENT_LOOK[k].gradient)} />
              <div className="flex w-full items-center gap-2">
                <AgentAvatar agent={k} />
                <div className="min-w-0">
                  <div className="font-display text-sm font-semibold leading-tight">{a.name}</div>
                  <div className={cn("text-xs font-medium", AGENT_LOOK[k].text)}>{a.role}</div>
                </div>
              </div>
              <p className="line-clamp-2 text-xs text-muted-foreground">{a.tagline}</p>
              {s && (
                <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium", s.ready ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-amber-500/15 text-amber-700 dark:text-amber-300")}>
                  <span className={cn("size-1.5 rounded-full", s.ready ? "bg-emerald-500" : "bg-amber-500")} />
                  {s.label}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className={cn("grid gap-3 rounded-2xl border p-4 sm:grid-cols-[auto_1fr]", look.soft)}>
        <AgentAvatar agent={selected} size="lg" />
        <div className="min-w-0 space-y-3">
          <div>
            <h2 className="font-display text-lg font-semibold leading-tight">
              {profile.name} <span className={cn("text-sm font-medium", look.text)}>· {profile.role}</span>
            </h2>
            <p className="text-sm text-muted-foreground">{profile.personality}</p>
          </div>
          <div className="grid gap-3 text-sm md:grid-cols-2">
            <div>
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Does</div>
              <ul className="space-y-1">
                {profile.does.map((d) => (
                  <li key={d} className="flex gap-1.5"><Check className="mt-0.5 size-3.5 shrink-0 text-emerald-600" />{d}</li>
                ))}
              </ul>
            </div>
            <div>
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Never</div>
              <ul className="space-y-1">
                {profile.cannot.map((d) => (
                  <li key={d} className="flex gap-1.5"><X className="mt-0.5 size-3.5 shrink-0 text-red-600" />{d}</li>
                ))}
              </ul>
            </div>
          </div>
          <div className="grid gap-2 text-xs text-muted-foreground sm:grid-cols-2">
            <p><span className="font-semibold text-foreground">Remembers:</span> {profile.memory}</p>
            <p><span className="font-semibold text-foreground">Learns by:</span> {profile.learns}</p>
          </div>
          {status && status.notes.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {status.notes.map((n) => (
                <span key={n} className="rounded-full border bg-background/70 px-2 py-0.5 text-[11px]">{n}</span>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
