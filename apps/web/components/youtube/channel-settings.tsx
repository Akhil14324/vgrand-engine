"use client";

/** Per-channel automation controls: Auto Publish, approval, posting limits, slots, targeting and spending limits. */
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { YT_CATEGORIES, type YoutubeChannelDto, type YoutubeChannelSettings } from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toaster";
import { useBrands } from "@/lib/hooks";
import { cn } from "@/lib/utils";
import { useUpdateChannelSettings, useYoutubePlaylists } from "@/lib/youtube-hooks";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

export function ChannelSettingsDialog({ channel, open, onOpenChange }: { channel: YoutubeChannelDto; open: boolean; onOpenChange: (o: boolean) => void }) {
  const [s, setS] = useState<YoutubeChannelSettings>(channel.settings);
  const [timesText, setTimesText] = useState("");
  const [catsText, setCatsText] = useState("");
  const [locText, setLocText] = useState("");
  const [langText, setLangText] = useState("");
  const save = useUpdateChannelSettings();
  const brands = useBrands();
  const playlists = useYoutubePlaylists(open && channel.permissions.read ? channel.id : null);

  useEffect(() => {
    if (!open) return;
    setS(channel.settings);
    setTimesText(channel.settings.preferredTimes.join(", "));
    setCatsText(channel.settings.categories.join(", "));
    setLocText(channel.settings.targetLocations.join(", "));
    setLangText(channel.settings.languages.join(", "));
  }, [open, channel]);

  const set = <K extends keyof YoutubeChannelSettings>(k: K, v: YoutubeChannelSettings[K]) => setS((p) => ({ ...p, [k]: v }));
  const submit = () =>
    save.mutate(
      { id: channel.id, patch: { ...s, preferredTimes: list(timesText), categories: list(catsText), targetLocations: list(locText).map((x) => x.toUpperCase()), languages: list(langText) } },
      { onSuccess: () => { toast.success("Channel settings saved"); onOpenChange(false); }, onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save") },
    );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Automation for {channel.title}</DialogTitle>
          <DialogDescription>Agents publish only within these rules. Every change is recorded in the publishing history.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 text-sm">
          <Section title="Auto Publish">
            <Row label="Business whose marketing agents may create content for this channel">
              <Select value={s.brandId ?? ""} onChange={(e) => set("brandId", e.target.value || null)}>
                <option value="">None</option>
                {(brands.data ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </Select>
            </Row>
            <SwitchRow label="Auto Publish (agents create and queue videos for your free slots)" checked={s.autoPublish} onChange={(v) => set("autoPublish", v)} />
            <SwitchRow label="Require my approval before anything an agent made is uploaded" checked={s.requireApproval} onChange={(v) => set("requireApproval", v)} />
            <SwitchRow label="Pause automation (agent uploads wait; your own uploads continue)" checked={s.paused} onChange={(v) => set("paused", v)} />
            {s.autoPublish && !s.requireApproval && <p className="text-xs text-amber-700 dark:text-amber-300">Agent videos will be uploaded without asking you. They still pass the brand and quality checks and your posting and spending limits.</p>}
          </Section>

          <Section title="Posting limits and slots">
            <div className="grid gap-3 sm:grid-cols-3">
              <Row label="Max uploads per day"><Input type="number" min={1} max={20} value={s.maxPerDay} onChange={(e) => set("maxPerDay", Number(e.target.value) || 1)} /></Row>
              <Row label="Max uploads per week"><Input type="number" min={1} max={100} value={s.maxPerWeek} onChange={(e) => set("maxPerWeek", Number(e.target.value) || 1)} /></Row>
              <Row label="Minimum gap (minutes)"><Input type="number" min={0} max={1440} value={s.minGapMinutes} onChange={(e) => set("minGapMinutes", Number(e.target.value) || 0)} /></Row>
            </div>
            <Row label="Preferred days">
              <div className="flex flex-wrap gap-1.5">
                {DAYS.map((d, i) => {
                  const on = s.preferredDays.includes(i);
                  return (
                    <button key={d} type="button" onClick={() => set("preferredDays", on ? s.preferredDays.filter((x) => x !== i) : [...s.preferredDays, i])} className={cn("rounded-full border px-2.5 py-1 text-xs", on ? "border-primary bg-primary/10" : "hover:bg-accent")}>
                      {d}
                    </button>
                  );
                })}
              </div>
            </Row>
            <div className="grid gap-3 sm:grid-cols-2">
              <Row label="Preferred times (HH:MM, comma separated)"><Input value={timesText} onChange={(e) => setTimesText(e.target.value)} placeholder="09:00, 18:00" /></Row>
              <Row label="Time zone"><Input value={s.timezone} onChange={(e) => set("timezone", e.target.value)} placeholder="Asia/Kolkata" /></Row>
            </div>
            <Row label="Default scheduling mode">
              <Select value={s.schedulingMode} onChange={(e) => set("schedulingMode", e.target.value as "manual" | "smart")}>
                <option value="manual">Manual (I pick the time)</option>
                <option value="smart">AI Smart Scheduling (best measured slot)</option>
              </Select>
            </Row>
          </Section>

          <Section title="Content">
            <div className="grid gap-3 sm:grid-cols-2">
              <Row label="Content categories (comma separated)"><Input value={catsText} onChange={(e) => setCatsText(e.target.value)} placeholder="property tours, home tips" /></Row>
              <Row label="Target locations (country codes)"><Input value={locText} onChange={(e) => setLocText(e.target.value)} placeholder="IN, AE" /></Row>
              <Row label="Languages"><Input value={langText} onChange={(e) => setLangText(e.target.value)} placeholder="en, te" /></Row>
              <Row label="Default category">
                <Select value={s.defaultCategoryId} onChange={(e) => set("defaultCategoryId", e.target.value)}>
                  {YT_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                </Select>
              </Row>
              <Row label="Default visibility">
                <Select value={s.defaultPrivacy} onChange={(e) => set("defaultPrivacy", e.target.value as YoutubeChannelSettings["defaultPrivacy"])}>
                  <option value="public">Public</option>
                  <option value="unlisted">Unlisted</option>
                  <option value="private">Private</option>
                </Select>
              </Row>
              <Row label="Default playlist">
                <Select value={s.defaultPlaylistId ?? ""} onChange={(e) => set("defaultPlaylistId", e.target.value || null)}>
                  <option value="">None</option>
                  {(playlists.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                </Select>
              </Row>
            </div>
            <SwitchRow label="Channel content is made for kids" checked={s.madeForKids} onChange={(v) => set("madeForKids", v)} />
            <SwitchRow label="Disclose AI-generated (synthetic) content on agent videos" checked={s.aiDisclosure} onChange={(v) => set("aiDisclosure", v)} />
          </Section>

          <Section title="Spending limits (AI cost of agent-made videos, USD)">
            <div className="grid gap-3 sm:grid-cols-2">
              <Row label="Daily limit"><Input type="number" min={0} step={0.5} value={s.dailySpendLimitUsd} onChange={(e) => set("dailySpendLimitUsd", Number(e.target.value) || 0)} /></Row>
              <Row label="Monthly limit"><Input type="number" min={0} step={1} value={s.monthlySpendLimitUsd} onChange={(e) => set("monthlySpendLimitUsd", Number(e.target.value) || 0)} /></Row>
            </div>
            <p className="text-xs text-muted-foreground">YouTube uploads themselves are free (official API). The limit covers the AI script, voice and visuals the agents use.</p>
          </Section>

          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button onClick={submit} disabled={save.isPending}>{save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2.5 rounded-lg border p-3">
      <p className="font-medium">{title}</p>
      {children}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

function SwitchRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span>{label}</span>
      <Switch checked={checked} onCheckedChange={onChange} />
    </div>
  );
}
