"use client";

/**
 * Publish to YouTube: preview and edit everything (title, description, tags,
 * category, privacy, playlists, thumbnail, audience and disclosures), then
 * Publish Now, Schedule (manual time + zone, or AI Smart Scheduling) or Save
 * as Draft. Also used to quick-edit an existing item.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarClock, ImagePlus, Loader2, Send, Sparkles, Upload, Youtube } from "lucide-react";
import {
  checkYoutubeMeta,
  cleanTags,
  tagsLength,
  YT_CATEGORIES,
  zonedTimeToUtc,
  type YoutubeKind,
  type YoutubePrivacy,
  type YoutubeSchedule,
  type YoutubeUploadDto,
} from "@catgpt/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { cn } from "@/lib/utils";
import { ContentCheckPanel } from "./content-check-panel";
import {
  browserZone,
  formatInZone,
  useConnectYoutube,
  useMetadataDraft,
  useCreateYoutubeUpload,
  useSuggestTimes,
  useUpdateYoutubeUpload,
  useYoutubeChannels,
  useYoutubeFileUpload,
  useYoutubePlaylists,
} from "@/lib/youtube-hooks";

export type PublishMode = "now" | "manual" | "smart" | "draft";

export interface PublishSource {
  /** A finished Reel Studio reel, or nothing (the user picks a video file in the dialog). */
  reelId?: string;
  previewUrl?: string | null;
  durationSec?: number | null;
  width?: number | null;
  height?: number | null;
  defaults?: { title?: string; description?: string; tags?: string[] };
}

const ZONES = ["Asia/Kolkata", "UTC", "Europe/London", "Europe/Berlin", "America/New_York", "America/Chicago", "America/Los_Angeles", "Asia/Dubai", "Asia/Singapore", "Australia/Sydney"];

function localInputValue(iso: string | null, tz: string): { ymd: string; time: string } {
  const d = iso ? new Date(iso) : new Date(Date.now() + 2 * 3_600_000);
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).map((p) => [p.type, p.value]));
  return { ymd: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

export function PublishDialog({
  open,
  onOpenChange,
  source,
  upload,
  initialMode = "now",
  onDone,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  source?: PublishSource;
  /** Edit an existing item instead of creating one. */
  upload?: YoutubeUploadDto | null;
  initialMode?: PublishMode;
  onDone?: (u: YoutubeUploadDto) => void;
}) {
  const editing = !!upload;
  const channels = useYoutubeChannels(open);
  const usable = (channels.data ?? []).filter((c) => c.status === "connected" && c.permissions.upload);
  const connect = useConnectYoutube();
  const [channelId, setChannelId] = useState<string>("");
  const channel = (channels.data ?? []).find((c) => c.id === channelId) ?? null;
  const playlists = useYoutubePlaylists(channel?.permissions.read ? channelId || null : null);

  const [kind, setKind] = useState<YoutubeKind>("short");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [tagText, setTagText] = useState("");
  const [categoryId, setCategoryId] = useState("22");
  const [privacy, setPrivacy] = useState<YoutubePrivacy>("public");
  const [playlistIds, setPlaylistIds] = useState<string[]>([]);
  const [madeForKids, setMadeForKids] = useState<boolean | null>(null);
  const [synthetic, setSynthetic] = useState(true);
  const [paid, setPaid] = useState(false);
  const [notifySubs, setNotifySubs] = useState(true);
  const [mode, setMode] = useState<PublishMode>(initialMode);
  const [tz, setTz] = useState(browserZone());
  const [ymd, setYmd] = useState("");
  const [time, setTime] = useState("");
  const [scheduleTouched, setScheduleTouched] = useState(false);
  const [videoFile, setVideoFile] = useState<{ id: string; name: string; durationSec: number | null; width: number | null; height: number | null } | null>(null);
  const [thumb, setThumb] = useState<{ id: string | null; preview: string | null } | null>(null);

  const fileUpload = useYoutubeFileUpload();
  const create = useCreateYoutubeUpload();
  const update = useUpdateYoutubeUpload();
  const draft = useMetadataDraft();
  // Description and tags the user has typed (or that came with the video) are never overwritten by auto-fill.
  const touched = useRef({ description: false, tags: false });
  const draftedFor = useRef("");
  const suggest = useSuggestTimes(channelId || null, upload?.id, open && (mode === "smart" || mode === "manual"));

  // Reset the form whenever the dialog opens.
  useEffect(() => {
    if (!open) return;
    const u = upload;
    const d = source?.defaults;
    setKind(u?.kind ?? ((source?.width ?? 0) > (source?.height ?? 1) || (source?.durationSec ?? 0) > 180 ? "video" : "short"));
    setTitle(u?.title ?? d?.title?.slice(0, 100) ?? "");
    setDescription(u?.description ?? d?.description ?? "");
    setTagText((u?.tags ?? d?.tags ?? []).join(", "));
    touched.current = { description: !!(u?.description ?? d?.description), tags: !!(u?.tags?.length ?? d?.tags?.length) };
    draftedFor.current = "";
    draft.reset();
    setCategoryId(u?.categoryId ?? "22");
    setPrivacy(u?.privacy ?? "public");
    setPlaylistIds(u?.playlistIds ?? []);
    setMadeForKids(u ? u.madeForKids : null);
    setSynthetic(u ? u.containsSyntheticMedia : true);
    setPaid(u?.paidPromotion ?? false);
    setNotifySubs(u?.notifySubscribers ?? true);
    setMode(u ? (u.status === "draft" ? "draft" : u.scheduleMode === "smart" ? "smart" : u.publishAt ? "manual" : "draft") : initialMode);
    const zone = u?.timezone ?? browserZone();
    setTz(zone);
    const local = localInputValue(u?.publishAt ?? null, zone);
    setYmd(local.ymd);
    setTime(local.time);
    setScheduleTouched(false);
    setVideoFile(null);
    setThumb(u?.thumbnailUrl ? { id: null, preview: u.thumbnailUrl } : null);
    setChannelId(u?.channelId ?? "");
    // Only when the dialog opens (or switches item): polling parents must not wipe the user's edits.
  }, [open, upload?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Default channel + its defaults once channels load.
  useEffect(() => {
    if (!open || editing || channelId || !usable.length) return;
    const c = usable[0]!;
    setChannelId(c.id);
  }, [open, editing, channelId, usable]);
  useEffect(() => {
    if (!channel || editing) return;
    setPrivacy(channel.settings.defaultPrivacy);
    setCategoryId(channel.settings.defaultCategoryId);
    setSynthetic(channel.settings.aiDisclosure || !!source?.reelId);
    setMadeForKids((m) => (m === null ? channel.settings.madeForKids : m));
    setPlaylistIds(channel.settings.defaultPlaylistId ? [channel.settings.defaultPlaylistId] : []);
    setTz(channel.settings.timezone);
  }, [channel?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const tags = useMemo(() => cleanTags(tagText.split(",")), [tagText]);

  const cleanTitle = title.trim();
  const editing0 = !!upload;
  function writeDraft(force: boolean) {
    const key = `${kind}|${channelId}|${cleanTitle}`;
    draftedFor.current = key;
    draft.mutate(
      { title: cleanTitle, kind, channelId: channelId || undefined },
      {
        onSuccess: (r) => {
          if (draftedFor.current !== key) return; // the title changed while it was being written
          if (force || !touched.current.description) setDescription(r.description);
          if (force || !touched.current.tags) setTagText(r.tags.join(", "));
        },
      },
    );
  }
  // Once the title stops changing, write the description and tags (only into fields still untouched).
  useEffect(() => {
    if (!open || editing0 || cleanTitle.length < 8) return;
    if (touched.current.description && touched.current.tags) return;
    if (`${kind}|${channelId}|${cleanTitle}` === draftedFor.current) return;
    const t = setTimeout(() => writeDraft(false), 1200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing0, cleanTitle, kind, channelId]);
  const media = upload
    ? { durationSec: upload.durationSec, width: upload.width, height: upload.height }
    : videoFile ?? { durationSec: source?.durationSec ?? null, width: source?.width ?? null, height: source?.height ?? null };
  const check = checkYoutubeMeta({ kind, title, description, tags, privacy }, media);
  const needsFile = !editing && !source?.reelId;
  const missing = [
    !channelId && "Choose a channel.",
    needsFile && !videoFile && "Choose a video file.",
    madeForKids === null && "Answer the audience question (made for kids or not).",
    ...check.errors,
  ].filter(Boolean) as string[];
  const busy = create.isPending || update.isPending || fileUpload.isPending;
  const preview = upload?.previewUrl ?? source?.previewUrl ?? null;

  function schedule(): YoutubeSchedule {
    if (mode === "draft") return { mode: "draft" };
    if (mode === "now") return { mode: "now" };
    if (mode === "smart") return { mode: "smart", timezone: tz };
    return { mode: "manual", publishAt: zonedTimeToUtc(ymd, time, tz).toISOString(), timezone: tz };
  }

  async function submit() {
    if (missing.length) return toast.error(missing[0]!);
    const meta = { kind, title: title.trim(), description, tags, categoryId, privacy, playlistIds, madeForKids: !!madeForKids, containsSyntheticMedia: synthetic, paidPromotion: paid, notifySubscribers: notifySubs, defaultLanguage: null };
    try {
      let result: YoutubeUploadDto;
      if (upload) {
        result = await update.mutateAsync({
          id: upload.id,
          body: { meta, ...(scheduleTouched ? { schedule: schedule() } : {}), ...(thumb?.id ? { thumbnailFileId: thumb.id } : thumb === null && upload.thumbnailUrl ? { thumbnailFileId: null } : {}) },
        });
        toast.success("Saved");
      } else {
        result = await create.mutateAsync({
          channelId,
          source: source?.reelId ? { type: "reel", reelId: source.reelId } : { type: "file", fileId: videoFile!.id },
          meta,
          schedule: schedule(),
          thumbnailFileId: thumb?.id ?? null,
        });
        toast.success(
          result.status === "awaiting_approval"
            ? "Sent for approval"
            : result.status === "draft"
              ? "Saved as a draft"
              : mode === "now"
                ? "Uploading to YouTube now"
                : `Scheduled for ${formatInZone(result.publishAt, result.timezone)}`,
        );
      }
      onDone?.(result);
      onOpenChange(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save");
    }
  }

  async function pickFile(kindOf: "video" | "thumbnail", f: File | undefined) {
    if (!f) return;
    try {
      const r = await fileUpload.mutateAsync({ file: f, kind: kindOf });
      if (kindOf === "video") {
        setVideoFile({ id: r.id, name: r.name, durationSec: r.durationSec, width: r.width, height: r.height });
        if (!title) setTitle(f.name.replace(/\.[^.]+$/, "").slice(0, 100));
        if (r.width && r.height && (r.width > r.height || (r.durationSec ?? 0) > 180)) setKind("video");
      } else setThumb({ id: r.id, preview: URL.createObjectURL(f) });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Upload failed");
    }
  }

  const remoteNote = upload?.onYoutube ? "This video is already on YouTube waiting for its publish time; changes are sent to YouTube." : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Youtube className="h-5 w-5 text-red-600" />
            {editing ? "Edit YouTube item" : "Publish to YouTube"}
          </DialogTitle>
          <DialogDescription>Check every detail before it goes out. Nothing is published until you confirm.</DialogDescription>
        </DialogHeader>

        {channels.data && channels.data.length === 0 ? (
          <div className="space-y-3 rounded-lg border p-4 text-sm">
            <p>No YouTube channel is connected yet.</p>
            <Button onClick={() => connect.mutate(null, { onError: (e) => toast.error(e instanceof Error ? e.message : "Could not start Google sign-in") })} disabled={connect.isPending}>
              {connect.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Youtube className="mr-2 h-4 w-4" />}
              Connect YouTube
            </Button>
          </div>
        ) : (
          <div className="grid gap-5 md:grid-cols-[220px_1fr]">
            {/* Preview */}
            <div className="space-y-3">
              <div className={cn("overflow-hidden rounded-lg border bg-black", kind === "short" ? "aspect-[9/16]" : "aspect-video")}>
                {preview ? <video src={preview} controls playsInline className="h-full w-full object-contain" /> : (
                  <div className="flex h-full items-center justify-center p-3 text-center text-xs text-white/70">{videoFile ? videoFile.name : "Choose a video to preview it"}</div>
                )}
              </div>
              {needsFile && (
                <label className="flex cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed px-3 py-2 text-sm hover:bg-accent">
                  {fileUpload.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                  {videoFile ? "Replace video" : "Choose video file"}
                  <input type="file" accept="video/*" className="hidden" onChange={(e) => void pickFile("video", e.target.files?.[0])} />
                </label>
              )}
              <div className="space-y-1">
                <p className="text-xs font-medium">Thumbnail</p>
                {thumb?.preview ? (
                  <div className="relative">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={thumb.preview} alt="Thumbnail" className="aspect-video w-full rounded border object-cover" />
                    <Button size="sm" variant="ghost" className="absolute right-1 top-1 h-6 px-2 text-xs" onClick={() => setThumb(null)}>Remove</Button>
                  </div>
                ) : (
                  <label className="flex cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed px-3 py-2 text-xs hover:bg-accent">
                    <ImagePlus className="h-4 w-4" /> Custom thumbnail (JPG/PNG)
                    <input type="file" accept="image/jpeg,image/png" className="hidden" onChange={(e) => void pickFile("thumbnail", e.target.files?.[0])} />
                  </label>
                )}
                <p className="text-[11px] text-muted-foreground">Custom thumbnails need a verified channel. Without one YouTube picks a frame.</p>
              </div>
            </div>

            {/* Details */}
            <div className="space-y-4">
              {!editing && <ContentCheckPanel source={source?.reelId ? { type: "reel", reelId: source.reelId } : videoFile ? { type: "file", fileId: videoFile.id } : null} channelId={channelId || null} defaultNiche={channel?.settings.categories.join(", ") ?? ""} />}
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Channel">
                  <Select value={channelId} onChange={(e) => setChannelId(e.target.value)} disabled={editing}>
                    <option value="" disabled>Choose…</option>
                    {(channels.data ?? []).map((c) => (
                      <option key={c.id} value={c.id} disabled={c.status !== "connected" || !c.permissions.upload}>
                        {c.title}{c.status !== "connected" ? " (reconnect needed)" : !c.canManage ? " (needs owner approval)" : ""}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Format">
                  <Select value={kind} onChange={(e) => setKind(e.target.value as YoutubeKind)}>
                    <option value="short">Short (vertical, up to 3 min)</option>
                    <option value="video">Regular video</option>
                  </Select>
                </Field>
              </div>
              <Field label={`Title (${title.length}/100)`}>
                <Input value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} placeholder="What is this video about?" />
              </Field>
              {!editing && (
                <div className="-mt-2 flex items-center gap-2 text-xs text-muted-foreground">
                  {draft.isPending ? (
                    <><Loader2 className="h-3 w-3 animate-spin" /> Writing description and tags…</>
                  ) : draft.isError ? (
                    <span>Could not auto-fill: {draft.error instanceof Error ? draft.error.message : "try again"}. You can type them yourself.</span>
                  ) : (
                    <span>Description and tags fill in automatically from your title. You can edit them.</span>
                  )}
                  <Button type="button" size="sm" variant="ghost" className="ml-auto h-6 px-2 text-xs" disabled={cleanTitle.length < 3 || draft.isPending} onClick={() => writeDraft(true)}>
                    <Sparkles className="mr-1 h-3 w-3" /> Write again
                  </Button>
                </div>
              )}
              <Field label={`Description (${description.length}/5000)`}>
                <Textarea value={description} rows={4} maxLength={5000} onChange={(e) => { touched.current.description = true; setDescription(e.target.value); }} />
              </Field>
              <Field label={`Tags, comma separated (${tagsLength(tags)}/500)`}>
                <Input value={tagText} onChange={(e) => { touched.current.tags = true; setTagText(e.target.value); }} placeholder="real estate, hyderabad, 3bhk" />
              </Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Category">
                  <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                    {YT_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                  </Select>
                </Field>
                <Field label="Visibility">
                  <Select value={privacy} onChange={(e) => setPrivacy(e.target.value as YoutubePrivacy)}>
                    <option value="public">Public</option>
                    <option value="unlisted">Unlisted</option>
                    <option value="private">Private</option>
                  </Select>
                </Field>
              </div>
              {(playlists.data?.length ?? 0) > 0 && (
                <Field label="Add to playlists">
                  <div className="flex flex-wrap gap-2">
                    {playlists.data!.map((p) => {
                      const on = playlistIds.includes(p.id);
                      return (
                        <button key={p.id} type="button" onClick={() => setPlaylistIds(on ? playlistIds.filter((x) => x !== p.id) : [...playlistIds, p.id].slice(0, 5))} className={cn("rounded-full border px-2.5 py-1 text-xs", on ? "border-primary bg-primary/10" : "hover:bg-accent")}>
                          {p.title}
                        </button>
                      );
                    })}
                  </div>
                </Field>
              )}

              {/* Audience & disclosures (required by YouTube) */}
              <div className="space-y-2 rounded-lg border p-3">
                <p className="text-sm font-medium">Audience and disclosures</p>
                <div className="flex flex-wrap items-center gap-3 text-sm">
                  <span>Made for kids?</span>
                  <label className="flex items-center gap-1"><input type="radio" checked={madeForKids === true} onChange={() => setMadeForKids(true)} /> Yes</label>
                  <label className="flex items-center gap-1"><input type="radio" checked={madeForKids === false} onChange={() => setMadeForKids(false)} /> No</label>
                </div>
                <Toggle label="Altered or synthetic content (AI voice, AI visuals that look real)" checked={synthetic} onChange={setSynthetic} />
                <Toggle label="Paid promotion (sponsorship, product placement, endorsement)" checked={paid} onChange={setPaid} />
                <Toggle label="Notify subscribers" checked={notifySubs} onChange={setNotifySubs} />
              </div>

              {/* When */}
              <div className="space-y-2 rounded-lg border p-3">
                <p className="text-sm font-medium">When</p>
                <div className="flex flex-wrap gap-2">
                  {([
                    ["now", "Publish now", Send],
                    ["manual", "Schedule", CalendarClock],
                    ["smart", "AI Smart Scheduling", Sparkles],
                    ["draft", "Save as draft", null],
                  ] as const).map(([m, label, Icon]) => (
                    <Button key={m} type="button" size="sm" variant={mode === m ? "default" : "outline"} disabled={upload?.onYoutube && m === "draft"} onClick={() => { setMode(m); setScheduleTouched(true); }}>
                      {Icon && <Icon className="mr-1.5 h-3.5 w-3.5" />}
                      {label}
                    </Button>
                  ))}
                </div>
                {mode === "manual" && (
                  <div className="grid gap-2 sm:grid-cols-3">
                    <Input type="date" value={ymd} onChange={(e) => { setYmd(e.target.value); setScheduleTouched(true); }} />
                    <Input type="time" value={time} onChange={(e) => { setTime(e.target.value); setScheduleTouched(true); }} />
                    <Select value={tz} onChange={(e) => { setTz(e.target.value); setScheduleTouched(true); }}>
                      {[...new Set([tz, ...ZONES])].map((z) => <option key={z} value={z}>{z}</option>)}
                    </Select>
                  </div>
                )}
                {(mode === "smart" || mode === "manual") && (
                  <Suggestions
                    loading={suggest.isLoading}
                    data={suggest.data}
                    tz={tz}
                    pick={(iso) => {
                      const l = localInputValue(iso, tz);
                      setYmd(l.ymd);
                      setTime(l.time);
                      setMode("manual");
                      setScheduleTouched(true);
                    }}
                  />
                )}
                {mode === "smart" && <p className="text-xs text-muted-foreground">The best free slot is chosen when you save, using only your channel&apos;s real data and your posting limits.</p>}
                {channel && !channel.canManage && mode !== "draft" && <p className="text-xs text-amber-700 dark:text-amber-300">You are not the channel owner, so this goes to the owner for approval first.</p>}
              </div>

              {remoteNote && <p className="text-xs text-muted-foreground">{remoteNote}</p>}
              {(missing.length > 0 || check.warnings.length > 0) && (
                <ul className="space-y-1 text-xs">
                  {missing.map((m) => <li key={m} className="text-destructive">{m}</li>)}
                  {check.warnings.map((w) => <li key={w} className="text-amber-700 dark:text-amber-300">{w}</li>)}
                </ul>
              )}
              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
                <Button onClick={() => void submit()} disabled={busy || missing.length > 0}>
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {editing ? "Save changes" : mode === "now" ? "Publish now" : mode === "draft" ? "Save draft" : "Schedule"}
                </Button>
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center justify-between gap-3 text-sm">
      <span>{label}</span>
      <Switch checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

function Suggestions({ loading, data, tz, pick }: { loading: boolean; data?: { items: { at: string; basis: string[]; reasons: string[] }[]; note: string | null }; tz: string; pick: (iso: string) => void }) {
  if (loading) return <p className="text-xs text-muted-foreground">Finding the best times…</p>;
  if (!data) return null;
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-medium">Recommended times</p>
      <div className="flex flex-wrap gap-1.5">
        {data.items.map((s) => (
          <button key={s.at} type="button" title={s.reasons.join(" ")} onClick={() => pick(s.at)} className="rounded-md border px-2 py-1 text-xs hover:bg-accent">
            {formatInZone(s.at, tz)}
            <span className="ml-1 text-muted-foreground">· {s.basis.join(", ")}</span>
          </button>
        ))}
      </div>
      {data.note && <p className="text-[11px] text-muted-foreground">{data.note}</p>}
    </div>
  );
}
