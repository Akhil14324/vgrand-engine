"use client";

/**
 * Settings > Integrations. Everyone: connected YouTube channels (connect,
 * reconnect, disconnect, automation). Admins also see the server's API keys:
 * which are set and whether they work (never a value).
 */
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Loader2 } from "lucide-react";
import type { IntegrationDto, IntegrationState } from "@catgpt/types";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { RequireAuth } from "@/components/require-auth";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toaster";
import { cn } from "@/lib/utils";
import { ChannelsSection } from "@/components/youtube/channels-section";

const STATE: Record<IntegrationState, { label: string; className: string }> = {
  connected: { label: "Connected", className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" },
  not_configured: { label: "Not Configured", className: "bg-muted text-muted-foreground" },
  failed: { label: "Connection Failed", className: "bg-destructive/15 text-destructive" },
  untested: { label: "Configured, not tested", className: "bg-amber-500/15 text-amber-700 dark:text-amber-300" },
};

const KEY = ["integrations", "list"] as const;

export function IntegrationsView() {
  return (
    <RequireAuth>
      <div className="app-safe-screen flex flex-col">
        <header className="flex items-center gap-3 border-b px-3 py-2.5 sm:px-4">
          <Button variant="ghost" size="icon" asChild>
            <Link href="/" aria-label="Back to studio">
              <ArrowLeft />
            </Link>
          </Button>
          <h1 className="font-display text-2xl font-medium tracking-[-0.02em]">Integrations</h1>
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-2xl space-y-3 px-3 py-4 sm:px-4 sm:py-6">
            <ChannelsSection />
            <AdminList />
          </div>
        </main>
      </div>
    </RequireAuth>
  );
}

function AdminList() {
  const { user } = useAuth();
  const access = useQuery({
    queryKey: ["integrations", "access"],
    enabled: !!user,
    staleTime: 10 * 60_000,
    queryFn: () => apiFetch<{ admin: boolean }>("/integrations/access"),
  });
  if (!access.data?.admin) return null;
  return (
    <div className="space-y-3 border-t pt-4">
      <h2 className="text-base font-medium">Server API keys (admin)</h2>
      <List />
    </div>
  );
}

function List() {
  const { user } = useAuth();
  const list = useQuery({
    queryKey: KEY,
    enabled: !!user,
    retry: false,
    queryFn: async () => (await apiFetch<{ items: IntegrationDto[] }>("/integrations")).items,
  });
  if (list.isError) {
    return <p className="text-sm text-muted-foreground">{list.error instanceof Error ? list.error.message : "Could not load integrations."}</p>;
  }
  if (!list.data) return <Skeleton className="h-64 w-full" />;
  const missing = list.data.filter((i) => i.state === "not_configured").length;
  const failed = list.data.filter((i) => i.state === "failed").length;
  return (
    <>
      <p className="text-sm text-muted-foreground">
        {failed} failing, {missing} not configured. To set a key: Railway, your API service, Variables, add the name and value, then
        redeploy. Keys stay on the server and are never shown here.
      </p>
      {list.data.map((i) => (
        <Row key={i.id} item={i} />
      ))}
    </>
  );
}

function Row({ item }: { item: IntegrationDto }) {
  const qc = useQueryClient();
  const test = useMutation({
    mutationFn: () => apiFetch<IntegrationDto>(`/integrations/${item.id}/test`, { method: "POST" }),
    onSuccess: (next) => qc.setQueryData<IntegrationDto[]>(KEY, (old) => old?.map((i) => (i.id === next.id ? next : i))),
    onError: (err) => toast.error(err instanceof Error ? err.message : "The test could not run"),
  });
  const state = STATE[item.state];
  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="min-w-0 flex-1 text-base">{item.name}</CardTitle>
          <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium", state.className)}>{state.label}</span>
        </div>
        <CardDescription>{item.usedFor}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        <ul className="flex flex-wrap gap-1.5">
          {item.variables.map((v) => (
            <li key={v.name} className="max-w-full break-all rounded border px-1.5 py-0.5 font-mono text-[11px]">
              {v.name}
              <span className={cn("ml-1 font-sans", v.set ? "text-muted-foreground" : v.optional ? "text-muted-foreground" : "text-destructive")}>
                {v.set ? "set" : v.optional ? "optional" : "missing"}
              </span>
            </li>
          ))}
        </ul>
        {item.detail && <p className="text-xs text-muted-foreground">{item.detail}</p>}
        {item.state !== "connected" && <p className="text-xs text-muted-foreground">Where to get it: {item.help}</p>}
        {item.testable && item.state !== "not_configured" && (
          <Button size="sm" variant="outline" disabled={test.isPending} onClick={() => test.mutate()}>
            {test.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Test connection
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
