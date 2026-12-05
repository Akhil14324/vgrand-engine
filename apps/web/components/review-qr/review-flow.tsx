"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, Loader2, Star } from "lucide-react";
import type { PublicReviewLocationDto, PublicReviewRateResultDto } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { API_URL } from "@/lib/config";
import { cn } from "@/lib/utils";

/** The customer's side of the QR: unauthenticated, so plain fetch, not apiFetch. */
async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, body === undefined ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) {
    const j = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(j?.message || "Something went wrong. Please try again.");
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

const LABEL = ["Poor", "Fair", "Okay", "Good", "Excellent"];

export function ReviewFlow({ slug }: { slug: string }) {
  const [loc, setLoc] = useState<PublicReviewLocationDto | null>(null);
  const [result, setResult] = useState<PublicReviewRateResultDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [hover, setHover] = useState(0);
  const [done, setDone] = useState<"google" | "private" | null>(null);

  useEffect(() => {
    let live = true;
    call<PublicReviewLocationDto>(`/r/${encodeURIComponent(slug)}`).then((d) => live && setLoc(d), (e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [slug]);

  const rate = async (rating: number) => {
    setBusy(true);
    setError(null);
    try {
      setResult(await call<PublicReviewRateResultDto>(`/r/${encodeURIComponent(slug)}/rate`, { rating }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center px-4 py-8">
      <div className="rounded-2xl border bg-card p-6 text-center shadow-sm">
        {!loc && !error && <Loader2 className="mx-auto size-6 animate-spin text-muted-foreground" />}
        {error && !loc && <p className="text-sm text-muted-foreground">{error}</p>}
        {loc && (
          <>
            {loc.logoUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={loc.logoUrl} alt={loc.brandName} className="mx-auto mb-3 h-14 w-auto object-contain" />
            )}
            <h1 className="font-display text-xl font-semibold">{loc.brandName}</h1>
            {loc.name !== loc.brandName && <p className="text-xs text-muted-foreground">{loc.name}</p>}

            {done === "google" && <Thanks text="Thank you! Paste your review on Google and tap Post." />}
            {done === "private" && <Thanks text="Thank you for telling us. Our team will look into it." />}

            {!done && !result && (
              <div className="mt-5">
                <p className="text-sm">How was your experience?</p>
                <div className="mt-3 flex justify-center gap-1" onMouseLeave={() => setHover(0)}>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button key={n} type="button" disabled={busy} aria-label={`${n} star${n > 1 ? "s" : ""}`} onMouseEnter={() => setHover(n)} onClick={() => void rate(n)} className="p-1 disabled:opacity-50">
                      <Star className={cn("size-9 transition-colors", n <= hover ? "fill-amber-400 text-amber-400" : "text-muted-foreground/50")} />
                    </button>
                  ))}
                </div>
                <p className="mt-2 h-4 text-xs text-muted-foreground">{hover ? LABEL[hover - 1] : busy ? "One moment..." : ""}</p>
                {error && <p className="mt-2 text-xs text-destructive">{error}</p>}
              </div>
            )}

            {!done && result?.outcome === "google" && <Suggestions result={result} onError={setError} onDone={() => setDone("google")} error={error} />}
            {!done && result?.outcome === "private" && <PrivateForm id={result.submissionId} onDone={() => setDone("private")} />}
          </>
        )}
      </div>
    </div>
  );
}

function Thanks({ text }: { text: string }) {
  return (
    <div className="mt-6">
      <CheckCircle2 className="mx-auto size-10 text-emerald-500" />
      <p className="mt-3 text-sm">{text}</p>
    </div>
  );
}

function Suggestions({ result, onDone, onError, error }: { result: Extract<PublicReviewRateResultDto, { outcome: "google" }>; onDone: () => void; onError: (m: string | null) => void; error: string | null }) {
  const [i, setI] = useState(0);
  const [text, setText] = useState(result.suggestions[0] ?? "");
  const [busy, setBusy] = useState(false);
  const pick = (n: number) => {
    setI(n);
    setText(result.suggestions[n] ?? "");
  };
  const go = async () => {
    setBusy(true);
    onError(null);
    try {
      // Copy first: it must happen inside the tap, before any await.
      await navigator.clipboard?.writeText(text).catch(() => undefined);
      const { googleReviewUrl } = await call<{ googleReviewUrl: string }>(`/r/submissions/${result.submissionId}/copied`, { text });
      onDone();
      window.location.href = googleReviewUrl;
    } catch (e) {
      onError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="mt-5 text-left">
      <p className="text-center text-sm">Glad you enjoyed it! Pick a review, edit it if you like, then post it on Google.</p>
      <div className="mt-3 flex gap-2">
        {result.suggestions.map((_, n) => (
          <button key={n} type="button" onClick={() => pick(n)} className={cn("flex-1 rounded-lg border px-2 py-1 text-xs", n === i ? "border-primary bg-primary/10 font-medium" : "text-muted-foreground")}>
            Option {n + 1}
          </button>
        ))}
      </div>
      <Textarea className="mt-3 min-h-32" value={text} maxLength={1500} onChange={(e) => setText(e.target.value)} aria-label="Your review" />
      {error && <p className="mt-2 text-xs text-destructive">{error}</p>}
      <Button className="mt-3 w-full" disabled={busy || text.trim().length < 10} onClick={() => void go()}>
        {busy && <Loader2 className="animate-spin" />} Copy &amp; open Google
      </Button>
      <p className="mt-2 text-center text-[11px] text-muted-foreground">Your review is copied. On Google, paste it and tap Post.</p>
    </div>
  );
}

function PrivateForm({ id, onDone }: { id: string; onDone: () => void }) {
  const [message, setMessage] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await call(`/r/submissions/${id}/feedback`, { message, ...(name.trim() && { name }), ...(phone.trim() && { phone }) });
      onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="mt-5 text-left">
      <p className="text-center text-sm">We are sorry we fell short. Tell us what went wrong. This goes straight to the owner.</p>
      <Textarea className="mt-3 min-h-28" placeholder="What could we do better?" value={message} maxLength={2000} onChange={(e) => setMessage(e.target.value)} />
      <Input className="mt-2" placeholder="Your name (optional)" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
      <Input className="mt-2" placeholder="Phone (optional, if you want a call back)" inputMode="tel" value={phone} maxLength={32} onChange={(e) => setPhone(e.target.value)} />
      {error && <p className="mt-2 text-xs text-destructive">{error}</p>}
      <Button className="mt-3 w-full" disabled={busy || message.trim().length < 3} onClick={() => void send()}>
        {busy && <Loader2 className="animate-spin" />} Send feedback
      </Button>
    </div>
  );
}
