"use client";

import { use, useEffect, useState, type FormEvent } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import type { PublicClipLinkDto } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { API_URL } from "@/lib/config";

/** A creator sends their video and permission to a channel. No login needed. */
export default function SendClipPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const url = `${API_URL}/creator-clips/${encodeURIComponent(token)}`;
  const [link, setLink] = useState<PublicClipLinkDto | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [agree, setAgree] = useState(false);

  useEffect(() => {
    fetch(url)
      .then(async (r) => (r.ok ? setLink((await r.json()) as PublicClipLinkDto) : setGone("This upload link is no longer active.")))
      .catch(() => setGone("Could not open this page. Check your connection and try again."));
  }, [url]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!file || !agree || !link) return;
    if (file.size > link.maxUploadMb * 1024 * 1024) return setError(`The video is larger than ${link.maxUploadMb} MB.`);
    setSending(true);
    setError(null);
    // The text fields go before the file: the server reads them in that order.
    const body = new FormData();
    body.append("creatorName", name);
    body.append("creatorHandle", handle);
    body.append("consent", "yes");
    body.append("file", file);
    try {
      const r = await fetch(url, { method: "POST", body });
      if (r.ok) setSent(true);
      else setError(((await r.json().catch(() => null)) as { message?: string } | null)?.message ?? "Your video could not be sent.");
    } catch {
      setError("Your video could not be sent. Check your connection and try again.");
    }
    setSending(false);
  };

  if (gone) return <p className="mx-auto max-w-md p-10 text-center text-sm">{gone}</p>;
  if (!link) return <div className="flex h-dvh items-center justify-center"><Loader2 className="animate-spin" /></div>;
  if (sent) {
    return (
      <div className="mx-auto max-w-md space-y-3 p-10 text-center">
        <CheckCircle2 className="mx-auto h-10 w-10 text-green-600" />
        <h1 className="font-display text-xl font-semibold">Video sent</h1>
        <p className="text-sm text-muted-foreground">Thank you. {link.channelTitle} has received it, with your permission.</p>
      </div>
    );
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="mx-auto max-w-md space-y-4 p-4 py-8">
      <div>
        <h1 className="font-display text-xl font-semibold">Send your video to {link.channelTitle}</h1>
        <p className="text-sm text-muted-foreground">Up to {Math.round(link.maxSeconds / 60)} minutes and {link.maxUploadMb} MB. MP4, MOV or WebM.</p>
      </div>
      <label className="block space-y-1 text-sm">Your name<Input required minLength={2} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label className="block space-y-1 text-sm">Your channel or profile (@handle or link)<Input required minLength={2} maxLength={120} value={handle} onChange={(e) => setHandle(e.target.value)} /></label>
      <label className="block space-y-1 text-sm">Your video<input required type="file" accept="video/mp4,video/quicktime,video/webm" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="block w-full text-sm" /></label>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" required checked={agree} onChange={(e) => setAgree(e.target.checked)} className="mt-1" />
        <span>{link.consentText}</span>
      </label>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <Button type="submit" className="w-full" disabled={sending || !file || !agree}>
        {sending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
        {sending ? "Sending" : "Send video"}
      </Button>
    </form>
  );
}
