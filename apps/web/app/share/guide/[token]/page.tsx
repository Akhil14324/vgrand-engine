"use client";

import { use, useEffect, useState } from "react";
import Link from "next/link";
import { Clapperboard, Loader2 } from "lucide-react";
import type { PublicGuideDto } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { SharedGuide } from "@/components/shooting-guide/shared-guide";
import { API_URL } from "@/lib/config";

/** Public, read-only view of a shared shooting guide: no login needed. */
export default function SharedGuidePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const [data, setData] = useState<PublicGuideDto | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    fetch(`${API_URL}/shooting-guides/shared/${encodeURIComponent(token)}`)
      .then(async (r) => (r.ok ? setData((await r.json()) as PublicGuideDto) : setErr("This guide is no longer shared.")))
      .catch(() => setErr("Could not load this guide."));
  }, [token]);
  if (err) return <div className="mx-auto max-w-md p-10 text-center text-sm">{err} <Button asChild variant="link"><Link href="/">Open CatGPT</Link></Button></div>;
  if (!data) return <div className="flex h-dvh items-center justify-center"><Loader2 className="animate-spin" /></div>;
  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4">
      <h1 className="flex items-center gap-2 font-display text-xl font-semibold"><Clapperboard className="size-5" /> {data.title}</h1>
      <SharedGuide guide={data.guide} />
    </div>
  );
}
