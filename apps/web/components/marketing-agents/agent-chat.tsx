"use client";

import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Brain, ChevronDown, ExternalLink, Info, Loader2, Plus, SendHorizontal, ShieldCheck } from "lucide-react";
import { MARKETING_AGENTS, type MarketingAgentKey, type MarketingAgentStatusDto, type MarketingMessageDto, type MarketingStreamEvent, type MarketingThreadDto } from "@catgpt/types";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ApiRequestError, apiStream } from "@/lib/api";
import { useMarketingThread } from "@/lib/marketing-agents-hooks";
import { cn } from "@/lib/utils";
import { AgentAvatar, AgentProfile } from "./agent-roster";
import { AGENT_LOOK } from "./agent-visuals";
import { PlanView } from "./plan-card";
import { PredictionCard } from "./prediction-card";

interface Live {
  id: string;
  thoughts: string;
  text: string;
  status: string;
}

/** Chat with one agent: thoughts stream into a collapsible box, then a short answer. */
export function AgentChat({
  brandId,
  agent,
  threads,
  status,
  toolbar,
  seed,
  onHandOff,
}: {
  brandId: string;
  agent: MarketingAgentKey;
  threads: MarketingThreadDto[];
  status?: MarketingAgentStatusDto;
  /** Extra header buttons (e.g. the insights toggle on small screens). */
  toolbar?: React.ReactNode;
  /** Opens a new chat with this message ready to send (a hand-off from the Strategist's plan). */
  seed?: string;
  onHandOff?: (agent: MarketingAgentKey, text: string) => void;
}) {
  const [about, setAbout] = useState(false);
  const qc = useQueryClient();
  const mine = threads.filter((t) => t.agent === agent);
  const [threadId, setThreadId] = useState<string | null>(seed ? null : (mine[0]?.id ?? null));
  const thread = useMarketingThread(threadId);
  const [messages, setMessages] = useState<MarketingMessageDto[]>([]);
  const [live, setLive] = useState<Live | null>(null);
  const [draft, setDraft] = useState(seed ?? "");
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const profile = MARKETING_AGENTS[agent];
  const busy = !!live;

  useEffect(() => {
    if (thread.data && thread.data.id === threadId) setMessages(thread.data.messages);
  }, [thread.data, threadId]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, live?.text.length, live?.thoughts.length]);

  const startNew = () => {
    setThreadId(null);
    setMessages([]);
    setError(null);
  };

  const send = async (text: string) => {
    const message = text.trim();
    if (!message || busy) return;
    setDraft("");
    setError(null);
    let current: Live = { id: "pending", thoughts: "", text: "", status: "Thinking..." };
    setLive(current);
    const update = (p: Partial<Live>) => {
      current = { ...current, ...p };
      setLive(current);
    };
    try {
      await apiStream<MarketingStreamEvent>("/marketing-agents/chat", { brandId, agent, threadId, message }, (e) => {
        if (e.type === "start") {
          setThreadId(e.threadId);
          setMessages((m) => [...m, e.userMessage]);
          update({ id: e.agentMessageId });
        } else if (e.type === "status") update({ status: e.text });
        else if (e.type === "thought") update({ thoughts: current.thoughts + e.delta });
        else if (e.type === "answer") update({ text: current.text + e.delta, status: "" });
        else if (e.type === "done") {
          setMessages((m) => [...m, e.message]);
          setLive(null);
        } else if (e.type === "error") setError(e.message);
      });
    } catch (e) {
      setError(e instanceof ApiRequestError ? e.message : "Could not reach the agent. Check your connection and try again.");
      setDraft(message);
    } finally {
      setLive(null);
      void qc.invalidateQueries({ queryKey: ["marketing-agents"] });
    }
  };

  const replace = (m: MarketingMessageDto) => setMessages((list) => list.map((x) => (x.id === m.id ? m : x)));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2.5 border-b px-3 py-2 sm:px-4">
        <AgentAvatar agent={agent} working={busy} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="font-display font-semibold leading-tight">{profile.name}</span>
            <span className={cn("text-xs font-medium", AGENT_LOOK[agent].text)}>{profile.role}</span>
            {status && <span className={cn("size-1.5 rounded-full", status.ready ? "bg-emerald-500" : "bg-amber-500")} title={status.label} />}
          </div>
          <div className="hidden truncate text-xs text-muted-foreground sm:block">{busy ? "Working..." : profile.tagline}</div>
        </div>
        <Button size="sm" variant="ghost" onClick={() => setAbout(!about)} aria-expanded={about} className="hidden sm:inline-flex">
          <Info /> About
        </Button>
        {mine.length > 0 && (
          <Select className="hidden h-8 w-auto max-w-40 text-xs sm:block" value={threadId ?? ""} onChange={(e) => setThreadId(e.target.value || null)} aria-label="Past chats" disabled={busy}>
            <option value="">New chat</option>
            {mine.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
          </Select>
        )}
        <Button size="icon" variant="ghost" onClick={startNew} disabled={busy} aria-label="New chat" title="New chat"><Plus /></Button>
        {toolbar}
      </div>
      {about && <AgentProfile agent={agent} status={status} onClose={() => setAbout(false)} />}

      <div className="min-h-0 flex-1 overflow-y-auto" aria-live="polite">
       <div className="mx-auto w-full max-w-3xl space-y-5 px-3 py-4 sm:px-6">
        {!messages.length && !live && (
          <div className="mx-auto max-w-lg space-y-4 py-8 text-center sm:py-14">
            <div className="flex justify-center"><AgentAvatar agent={agent} size="lg" /></div>
            <div>
              <h2 className="font-display text-xl font-semibold">Ask {profile.name}</h2>
              <p className="text-sm text-muted-foreground">{profile.personality}</p>
            </div>
            <div className="grid gap-2">
              {profile.starters.map((s) => (
                <button key={s} type="button" onClick={() => void send(s)} className={cn("rounded-xl border px-3 py-2 text-left text-sm transition-colors hover:bg-accent", AGENT_LOOK[agent].soft)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m) =>
          m.role === "user" ? (
            <UserBubble key={m.id} text={m.text} />
          ) : (
            <AgentBubble key={m.id} agent={m.agent} thoughts={m.thoughts} streaming={false}>
              {m.status === "failed" ? (
                <p className="text-sm text-red-600">{m.error ?? "The agent failed."} Try again.</p>
              ) : (
                <>
                  <Markdown>{m.text}</Markdown>
                  {m.sources.length > 0 && <Sources sources={m.sources} />}
                  {m.guardNotes.map((n) => (
                    <p key={n} className="mt-2 flex gap-1.5 text-xs text-muted-foreground"><ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-violet-600" />{n}</p>
                  ))}
                  {m.card && <PredictionCard brandId={brandId} messageId={m.id} card={m.card} onChanged={replace} />}
                  {m.plan && <PlanView plan={m.plan} messageId={m.id} onChanged={replace} onHandOff={onHandOff} />}
                </>
              )}
            </AgentBubble>
          ),
        )}

        {live && (
          <AgentBubble agent={agent} thoughts={live.thoughts} streaming>
            {live.status && (
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />{live.status}</p>
            )}
            {live.text && <Markdown>{live.text}</Markdown>}
          </AgentBubble>
        )}
        {error && <p className="rounded-xl bg-red-500/10 p-2 text-sm text-red-700 dark:text-red-300">{error}</p>}
        <div ref={bottom} />
       </div>
      </div>

      <form
        className="mx-auto flex w-full max-w-3xl items-end gap-2 px-3 pb-3 pt-1 sm:px-6"
        onSubmit={(e) => {
          e.preventDefault();
          void send(draft);
        }}
      >
        <Textarea
          rows={2}
          className="min-h-0 flex-1 resize-none rounded-2xl shadow-sm"
          placeholder={`Ask ${profile.name}...`}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send(draft);
            }
          }}
          disabled={busy}
        />
        <Button type="submit" size="icon" disabled={busy || !draft.trim()} aria-label="Send">
          {busy ? <Loader2 className="animate-spin" /> : <SendHorizontal />}
        </Button>
      </form>
    </div>
  );
}

function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-primary px-3 py-2 text-sm text-primary-foreground">{text}</div>
    </div>
  );
}

function AgentBubble({ agent, thoughts, streaming, children }: { agent: MarketingAgentKey; thoughts: string; streaming: boolean; children: React.ReactNode }) {
  return (
    <div className="flex gap-2">
      <AgentAvatar agent={agent} size="sm" working={streaming} />
      <div className="min-w-0 flex-1 space-y-2">
        <div className={cn("text-xs font-semibold", AGENT_LOOK[agent].text)}>{MARKETING_AGENTS[agent].name}</div>
        {(thoughts || streaming) && <Thoughts text={thoughts} streaming={streaming} />}
        <div className="rounded-2xl rounded-tl-md border bg-background px-3 py-2">{children}</div>
      </div>
    </div>
  );
}

/** Collapsible thinking box: open while the agent thinks, folded once it answers. */
function Thoughts({ text, streaming }: { text: string; streaming: boolean }) {
  const [open, setOpen] = useState(streaming);
  useEffect(() => setOpen(streaming), [streaming]);
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  return (
    <div className="rounded-xl border border-dashed bg-muted/40">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-1.5 px-3 py-1.5 text-xs text-muted-foreground">
        <Brain className={cn("size-3.5", streaming && "animate-pulse text-violet-600")} />
        <span className="font-medium">{streaming ? "Thinking..." : `Thoughts${words ? ` · ${words} words` : ""}`}</span>
        <ChevronDown className={cn("ml-auto size-3.5 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div className="max-h-64 overflow-y-auto whitespace-pre-wrap border-t border-dashed px-3 py-2 text-xs leading-relaxed text-muted-foreground">
          {text || "..."}
        </div>
      )}
    </div>
  );
}

function Sources({ sources }: { sources: { url: string; title: string }[] }) {
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {sources.slice(0, 8).map((s) => (
        <a key={s.url} href={s.url} target="_blank" rel="noreferrer" className="inline-flex max-w-56 items-center gap-1 truncate rounded-full border px-2 py-0.5 text-[11px] hover:bg-accent">
          <ExternalLink className="size-3 shrink-0" />
          <span className="truncate">{s.title}</span>
        </a>
      ))}
    </div>
  );
}
