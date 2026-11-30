"use client";

import { Check, X } from "lucide-react";
import { MARKETING_AGENTS, MARKETING_AGENT_KEYS, TEAM_AGENT_KEYS, type MarketingAgentKey, type MarketingAgentStatusDto } from "@catgpt/types";
import { cn } from "@/lib/utils";
import { AGENT_LOOK } from "./agent-visuals";

export function AgentAvatar({ agent, size = "md", working = false }: { agent: MarketingAgentKey; size?: "sm" | "md" | "lg"; working?: boolean }) {
  const look = AGENT_LOOK[agent];
  const Icon = look.icon;
  const box = size === "lg" ? "size-14" : size === "sm" ? "size-7" : "size-9";
  const icon = size === "lg" ? "size-7" : size === "sm" ? "size-3.5" : "size-[18px]";
  return (
    <span className={cn("relative inline-flex shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-white shadow-sm", look.gradient, box)}>
      {working && <span className={cn("absolute inset-0 animate-ping rounded-full bg-gradient-to-br opacity-40", look.gradient)} />}
      <Icon className={cn("relative", icon)} />
    </span>
  );
}

const dot = (s?: MarketingAgentStatusDto) => (s ? (s.ready ? "bg-emerald-500" : "bg-amber-500") : "bg-muted-foreground/40");

/** Vertical agent list for the left sidebar: the Strategist on top, the team reporting to it. */
export function AgentRail({ selected, onSelect, statuses }: { selected: MarketingAgentKey; onSelect: (k: MarketingAgentKey) => void; statuses: MarketingAgentStatusDto[] }) {
  const row = (k: MarketingAgentKey, sub: string) => {
    const a = MARKETING_AGENTS[k];
    const s = statuses.find((x) => x.key === k);
    const active = k === selected;
    return (
      <button
        key={k}
        type="button"
        onClick={() => onSelect(k)}
        aria-current={active ? "page" : undefined}
        className={cn(
          "group flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left transition-colors",
          active ? cn("shadow-sm ring-1", AGENT_LOOK[k].soft, AGENT_LOOK[k].ring) : "hover:bg-accent",
        )}
      >
        <AgentAvatar agent={k} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-sm font-semibold">{a.name}</span>
            <span className={cn("size-1.5 shrink-0 rounded-full", dot(s))} title={s?.label} />
          </span>
          <span className={cn("block truncate text-xs", active ? AGENT_LOOK[k].text : "text-muted-foreground")}>
            {sub}
            {s && !s.ready ? " · needs setup" : s?.label === "Advice only" ? " · advice only" : ""}
          </span>
        </span>
      </button>
    );
  };
  return (
    <nav aria-label="Agents" className="space-y-1 p-2">
      <div className="px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Lead · reports to you</div>
      {row("strategist", "Strategist")}
      <div className="px-2 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Reports to {MARKETING_AGENTS.strategist.name}</div>
      <div className="ml-4 space-y-1 border-l pl-2">{TEAM_AGENT_KEYS.map((k) => row(k, MARKETING_AGENTS[k].role))}</div>
    </nav>
  );
}

/** Horizontal, scrollable agent chips for phones and tablets. */
export function AgentChips({ selected, onSelect, statuses }: { selected: MarketingAgentKey; onSelect: (k: MarketingAgentKey) => void; statuses: MarketingAgentStatusDto[] }) {
  return (
    <nav aria-label="Agents" className="flex gap-1.5 overflow-x-auto border-b px-3 py-2 [scrollbar-width:none]">
      {MARKETING_AGENT_KEYS.map((k) => {
        const active = k === selected;
        const s = statuses.find((x) => x.key === k);
        return (
          <button
            key={k}
            type="button"
            onClick={() => onSelect(k)}
            aria-current={active ? "page" : undefined}
            className={cn("flex shrink-0 items-center gap-1.5 rounded-full border py-1 pl-1 pr-3 text-sm transition-colors", active ? cn("font-semibold ring-1", AGENT_LOOK[k].soft, AGENT_LOOK[k].ring) : "text-muted-foreground")}
          >
            <AgentAvatar agent={k} size="sm" />
            {MARKETING_AGENTS[k].name}
            <span className={cn("size-1.5 rounded-full", dot(s))} />
          </button>
        );
      })}
    </nav>
  );
}

/** Compact profile that folds out under the chat header. */
export function AgentProfile({ agent, status, onClose }: { agent: MarketingAgentKey; status?: MarketingAgentStatusDto; onClose: () => void }) {
  const p = MARKETING_AGENTS[agent];
  const look = AGENT_LOOK[agent];
  return (
    <div className={cn("relative border-b px-4 py-3 text-sm", look.soft)}>
      <button type="button" onClick={onClose} aria-label="Close profile" className="absolute right-3 top-3 text-muted-foreground hover:text-foreground">
        <X className="size-4" />
      </button>
      <p className="pr-6 text-muted-foreground">{p.personality}</p>
      <div className="mt-2 grid gap-x-6 gap-y-1 md:grid-cols-2">
        <ul className="space-y-0.5">
          {p.does.map((d) => (
            <li key={d} className="flex gap-1.5"><Check className="mt-0.5 size-3.5 shrink-0 text-emerald-600" />{d}</li>
          ))}
        </ul>
        <ul className="space-y-0.5">
          {p.cannot.map((d) => (
            <li key={d} className="flex gap-1.5"><X className="mt-0.5 size-3.5 shrink-0 text-red-600" />Never: {d.charAt(0).toLowerCase() + d.slice(1)}</li>
          ))}
        </ul>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
        <span className="rounded-full bg-background/70 px-2 py-0.5"><b>Remembers:</b> {p.memory}</span>
        <span className="rounded-full bg-background/70 px-2 py-0.5"><b>Learns by:</b> {p.learns}</span>
        {status?.notes.map((n) => <span key={n} className="rounded-full border bg-background/70 px-2 py-0.5">{n}</span>)}
      </div>
    </div>
  );
}
