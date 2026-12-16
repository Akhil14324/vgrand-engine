import { CRM_FIELDS, timeLabel } from "@catgpt/types";
import { advanceStage } from "../whatsapp/logic.js";

/** CRM pure rules used by the API. No I/O. */

export const CLOSED_STAGES = ["won", "lost"];

export const stageLabel = (s: string) => s.replace("_", " ");

/** Stored field values: non-empty strings only (the JSON column may hold anything). */
export function cleanFields(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if ((typeof v === "string" || typeof v === "number") && String(v).trim()) out[k] = String(v).trim();
  }
  return out;
}

/** Applies an edit: only the keys sent change, and an empty value removes the field. */
export function editFields(current: unknown, edit: Partial<Record<string, string>>): { fields: Record<string, string>; cleared: string[] } {
  const fields = cleanFields(current);
  const cleared: string[] = [];
  for (const key of CRM_FIELDS) {
    const value = edit[key];
    if (value === undefined) continue;
    if (value.trim()) fields[key] = value.trim();
    else {
      delete fields[key];
      cleared.push(key);
    }
  }
  return { fields, cleared };
}

export interface Mergeable {
  name: string | null;
  phone: string | null;
  igUserId: string | null;
  igUsername: string | null;
  stage: string;
  ownerId: string | null;
  followUpOn: Date | null;
  fields: unknown;
  lastActivityAt: Date;
  createdAt: Date;
}

/**
 * Two records of one person (typically Instagram + WhatsApp) combined into `keep`.
 * Returns a reason instead when they carry two different phones or Instagram
 * accounts: merging would drop one, and the next message would recreate it.
 */
export function mergeLeads(keep: Mergeable, other: Mergeable): { problem: string } | { data: Mergeable } {
  if (keep.phone && other.phone && keep.phone !== other.phone) return { problem: "These leads have two different phone numbers" };
  if (keep.igUserId && other.igUserId && keep.igUserId !== other.igUserId) return { problem: "These leads are two different Instagram accounts" };
  const followUps = [keep.followUpOn, other.followUpOn].filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime());
  return {
    data: {
      name: keep.name || other.name,
      phone: keep.phone || other.phone,
      igUserId: keep.igUserId || other.igUserId,
      igUsername: keep.igUsername || other.igUsername,
      stage: advanceStage(keep.stage, other.stage),
      ownerId: keep.ownerId || other.ownerId,
      followUpOn: followUps[0] ?? null,
      fields: { ...cleanFields(other.fields), ...cleanFields(keep.fields) },
      lastActivityAt: keep.lastActivityAt > other.lastActivityAt ? keep.lastActivityAt : other.lastActivityAt,
      createdAt: keep.createdAt < other.createdAt ? keep.createdAt : other.createdAt,
    },
  };
}

const IST_MS = 5.5 * 3_600_000;

/** Next 09:00 India time strictly after `now` (UTC Date). */
export function nextMorningIst(now: Date): Date {
  const ist = new Date(now.getTime() + IST_MS);
  let t = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), 9, 0) - IST_MS;
  if (t <= now.getTime()) t += 86_400_000;
  return new Date(t);
}

/** Today's date in India as YYYY-MM-DD. */
export const istDay = (now: Date) => new Date(now.getTime() + IST_MS).toISOString().slice(0, 10);

/** 09:00 India time on a YYYY-MM-DD date. */
export const morningIst = (day: string) => new Date(Date.parse(`${day}T09:00:00Z`) - IST_MS);

/** The date whose follow-ups may be announced now: today in India, from 09:00. Null before that. */
export function followUpSweepDay(now: Date): string | null {
  const day = istDay(now);
  return now >= morningIst(day) ? day : null;
}

export interface DigestLead {
  name: string | null;
  phone: string | null;
  igUsername: string | null;
  followUpOn: string;
  followUpTime?: string | null;
}

/** The moment of a promised call: an India-time date and "HH:MM". */
export const callAt = (day: string, time: string) => new Date(Date.parse(`${day}T${time}:00Z`) - IST_MS);

export const HEADS_UP_MS = 2 * 3_600_000;
export const CALL_NOW_MS = 10 * 60_000;
/** A reminder is still worth sending this long after the call time. */
export const CALL_GRACE_MS = 30 * 60_000;

/**
 * Which reminder is due for a promised call: "heads_up" from 2 h before, "call_now" from
 * 10 min before until 30 min after. Each is sent once per (date, time): `sent` holds the
 * "YYYY-MM-DD HH:MM" key it was last sent for.
 */
export function callReminderStage(
  now: Date,
  day: string,
  time: string,
  sent: { headsUpFor: string | null; callNowFor: string | null },
): "heads_up" | "call_now" | null {
  const key = `${day} ${time}`;
  const left = callAt(day, time).getTime() - now.getTime();
  if (left > HEADS_UP_MS || left < -CALL_GRACE_MS) return null;
  if (left <= CALL_NOW_MS) return sent.callNowFor === key ? null : "call_now";
  return sent.headsUpFor === key ? null : "heads_up";
}

/** The daily WhatsApp text: overdue first, capped so it stays readable. */
export function followUpDigestText(brand: string, today: string, leads: DigestLead[], max = 15): string {
  const label = (l: DigestLead) => l.name || (l.igUsername ? `@${l.igUsername}` : l.phone ? `+${l.phone}` : "Lead");
  const at = (l: DigestLead) => (l.followUpTime && l.followUpOn === today ? `today at ${timeLabel(l.followUpTime)}` : "today");
  const ordered = [...leads].sort((a, b) => a.followUpOn.localeCompare(b.followUpOn) || (a.followUpTime ?? "99").localeCompare(b.followUpTime ?? "99"));
  const lines = ordered.slice(0, max).map((l) => `• ${label(l)}${l.phone ? ` (+${l.phone})` : ""} - ${l.followUpOn < today ? `overdue since ${l.followUpOn}` : at(l)}`);
  const more = leads.length > max ? `\n…and ${leads.length - max} more in the CRM` : "";
  return `🔔 ${brand}: ${leads.length} lead follow-up${leads.length === 1 ? "" : "s"} due\n${lines.join("\n")}${more}`;
}
