import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import PDFDocument from "pdfkit";
import { prisma } from "@catgpt/db";
import {
  ACTION_LABEL, ANGLE_LABEL, LOCATION_LABEL, MOVE_LABEL, POSITION_LABEL, SHOT_LABEL, TRANSITION_LABEL,
  estimateVoiceCost, formatClock, guideLanguageLabel, guideSchema, guideTimeline, guideTotalSec,
  type Guide, type GuideDetailDto, type GuideSummaryDto, type PublicGuideDto,
} from "@catgpt/types";
import { badRequest, notFound } from "../../lib/errors.js";
import { storeFile } from "../storage.js";
import { ffmpeg } from "../shorts/ffmpeg.js";
import { openaiTtsConfigured, elevenConfigured, synthesizeSpeech } from "../shorts/reel-providers.js";

type Row = { id: string; title: string; aspect: string; scenes: number; durationMs: number; shareToken: string | null; updatedAt: Date };
const summary = (r: Row): GuideSummaryDto => ({ id: r.id, title: r.title, aspect: r.aspect as GuideSummaryDto["aspect"], scenes: r.scenes, durationSec: r.durationMs / 1000, shared: !!r.shareToken, updatedAt: r.updatedAt.toISOString() });

export async function listGuides(userId: string): Promise<GuideSummaryDto[]> {
  const rows = await prisma.shootingGuide.findMany({ where: { userId }, orderBy: { updatedAt: "desc" }, take: 100, select: { id: true, title: true, aspect: true, scenes: true, durationMs: true, shareToken: true, updatedAt: true } });
  return rows.map(summary);
}

async function owned(userId: string, id: string) {
  const row = await prisma.shootingGuide.findFirst({ where: { id, userId } });
  if (!row) throw notFound("Guide not found");
  return row;
}

function detail(r: Awaited<ReturnType<typeof owned>>): GuideDetailDto {
  return { ...summary(r), script: r.script, guide: guideSchema.parse(r.data), shareToken: r.shareToken };
}

export async function getGuide(userId: string, id: string) {
  return detail(await owned(userId, id));
}

function fields(guide: Guide) {
  return { aspect: guide.aspect, scenes: guide.scenes.length, durationMs: Math.round(guideTotalSec(guide) * 1000), data: guide as object };
}

export async function createGuide(userId: string, input: { title?: string; script: string; guide: Guide }) {
  const title = input.title || input.guide.title;
  const row = await prisma.shootingGuide.create({ data: { userId, title, script: input.script, ...fields({ ...input.guide, title }) } });
  return detail(row);
}

export async function updateGuide(userId: string, id: string, input: { title?: string; script?: string; guide: Guide }) {
  await owned(userId, id);
  const title = input.title || input.guide.title;
  const row = await prisma.shootingGuide.update({ where: { id }, data: { title, ...(input.script !== undefined ? { script: input.script } : {}), ...fields({ ...input.guide, title }) } });
  return detail(row);
}

export async function deleteGuide(userId: string, id: string) {
  await owned(userId, id);
  await prisma.shootingGuide.delete({ where: { id } });
}

export async function setSharing(userId: string, id: string, on: boolean) {
  const row = await owned(userId, id);
  const shareToken = on ? row.shareToken ?? randomBytes(18).toString("base64url") : null;
  return detail(await prisma.shootingGuide.update({ where: { id }, data: { shareToken } }));
}

export async function publicGuide(token: string): Promise<PublicGuideDto> {
  const row = await prisma.shootingGuide.findUnique({ where: { shareToken: token } });
  if (!row) throw notFound("This link is no longer shared");
  const guide = guideSchema.parse(row.data);
  return { title: row.title, guide };
}

/* ------------------------------- voiceover ------------------------------- */

export function voiceInfo() {
  return { available: openaiTtsConfigured() || elevenConfigured(), provider: elevenConfigured() ? "ElevenLabs" : openaiTtsConfigured() ? "OpenAI" : null };
}

export async function makeVoice(input: { text: string; gender: "female" | "male"; language: string; quoteOnly: boolean }) {
  const estimate = estimateVoiceCost(input.text.length);
  if (input.quoteOnly) return { estimate, url: null, durationSec: null };
  if (!voiceInfo().available) throw badRequest("No voice provider is configured on the server (ELEVENLABS_API_KEY or OPENAI_API_KEY).");
  const dir = await mkdtemp(path.join(tmpdir(), "guide-voice-"));
  try {
    const dest = path.join(dir, "v.mp3");
    const r = await synthesizeSpeech({ text: input.text, dest, gender: input.gender, provider: "auto", voiceId: null, speech: input.language === "auto" ? "the language of the text" : guideLanguageLabel(input.language), style: "clear, friendly narration" });
    const url = await storeFile({ buffer: await readFile(dest), mimeType: "audio/mpeg", keyPrefix: "shooting-guides/voice", ext: "mp3" });
    return { estimate, url, durationSec: r.durationSec };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

let ffOk: boolean | null = null;
export async function ffmpegAvailable(): Promise<boolean> {
  ffOk ??= await ffmpeg(["-version"], { timeoutMs: 10_000 }).then((r) => r.code === 0, () => false);
  return ffOk;
}

/* ------------------------------ MP4 transcode ----------------------------- */

/** Browsers record WebM; this makes the H.264/AAC MP4 people can share. */
export async function transcodeToMp4(input: Buffer, ext: "webm" | "mp4"): Promise<Buffer> {
  const dir = await mkdtemp(path.join(tmpdir(), "guide-mp4-"));
  try {
    const src = path.join(dir, `in.${ext}`);
    const out = path.join(dir, "out.mp4");
    await writeFile(src, input);
    const args = ["-y", "-i", src, "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-r", "30", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-map", "0:v:0", "-map", "0:a:0?", out];
    const r = await ffmpeg(args, { timeoutMs: 10 * 60_000 });
    if (r.code !== 0) throw new Error(`ffmpeg failed: ${r.stderr.slice(-300)}`);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/* ---------------------------------- PDF ---------------------------------- */

const FONT = fileURLToPath(new URL("../../../assets/fonts/NotoSans-Regular.ttf", import.meta.url));

/** The bundled font covers Latin only; anything else would print as boxes, so say so. */
const printable = (code: number) => code === 10 || (code >= 32 && code <= 0x24f) || (code >= 0x2010 && code <= 0x2022) || code === 0x2026 || code === 0x20ac;
export function pdfSafe(s: string): string {
  let out = "";
  for (const ch of s.replace(/\u20b9/g, "Rs ").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"')) out += printable(ch.codePointAt(0)!) ? ch : "?";
  return out;
}
const latinish = (code: number) => code <= 0x24f || (code >= 0x2000 && code <= 0x206f) || (code >= 0x20a0 && code <= 0x20cf);
export const hasNonLatin = (g: Guide) => g.scenes.some((s) => [...`${s.dialogue}${s.title}${s.visuals}${s.actorActions}`].some((ch) => !latinish(ch.codePointAt(0)!)));

function dataUrlBuffer(u: string): Buffer | null {
  const m = /^data:image\/(png|jpe?g);base64,(.+)$/.exec(u);
  return m ? Buffer.from(m[2]!, "base64") : null;
}

export function buildPdf(guide: Guide, frames: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 40, info: { Title: guide.title } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.registerFont("Body", FONT);
    const W = doc.page.width - 80;
    const t = (s: string) => pdfSafe(s);
    const label = (k: string, v: string) => {
      if (!v.trim()) return;
      doc.font("Body").fontSize(8).fillColor("#6b7280").text(k.toUpperCase(), { continued: false });
      doc.fontSize(10).fillColor("#111827").text(t(v), { width: W }).moveDown(0.35);
    };
    const slots = guideTimeline(guide);
    doc.font("Body").fontSize(22).fillColor("#111827").text(t(guide.title), { width: W });
    doc.fontSize(10).fillColor("#6b7280").text(`Shooting guide  |  ${guide.scenes.length} scenes  |  ${formatClock(guideTotalSec(guide))}  |  ${guide.aspect}  |  ${guideLanguageLabel(guide.language)}`).moveDown(0.6);
    if (guide.summary) doc.fontSize(11).fillColor("#111827").text(t(guide.summary), { width: W }).moveDown(0.6);
    doc.fontSize(12).fillColor("#111827").text("Shot list").moveDown(0.3);
    guide.scenes.forEach((s, i) => {
      doc.fontSize(9).fillColor("#111827").text(t(`${i + 1}. ${formatClock(slots[i]!.start)}-${formatClock(slots[i]!.end)}  ${s.title}  |  ${SHOT_LABEL[s.camera.shot]}, ${MOVE_LABEL[s.camera.move]}  |  ${s.location || LOCATION_LABEL[s.locationType]}`), { width: W });
    });
    guide.scenes.forEach((s, i) => {
      doc.addPage();
      doc.font("Body").fontSize(16).fillColor("#111827").text(t(`Scene ${i + 1}: ${s.title}`), { width: W });
      doc.fontSize(10).fillColor("#6b7280").text(`${formatClock(slots[i]!.start)} - ${formatClock(slots[i]!.end)}  (${s.durationSec.toFixed(1)} s)  |  ${s.role === "hook" ? "Opening hook" : s.role === "cta" ? "Call to action" : "Scene"}`).moveDown(0.5);
      const img = frames[i] ? dataUrlBuffer(frames[i]!) : null;
      const top = doc.y;
      let textW = W;
      const textX = 40;
      if (img) {
        const maxW = 190;
        const maxH = 250;
        try {
          doc.image(img, 40 + W - maxW, top, { fit: [maxW, maxH], align: "right" });
          textW = W - maxW - 14;
        } catch {
          /* unreadable frame: text only */
        }
      }
      doc.x = textX;
      doc.y = top;
      const label2 = (k: string, v: string) => {
        if (!v.trim()) return;
        doc.font("Body").fontSize(8).fillColor("#6b7280").text(k.toUpperCase(), textX, doc.y, { width: textW });
        doc.fontSize(10).fillColor("#111827").text(t(v), textX, doc.y, { width: textW }).moveDown(0.3);
      };
      label2(s.voice === "on_camera" ? "Dialogue (on camera)" : s.voice === "voiceover" ? "Voiceover" : "Spoken", s.dialogue);
      label2("Visuals", s.visuals);
      label2("Camera", `${SHOT_LABEL[s.camera.shot]}, ${ANGLE_LABEL[s.camera.angle]}, ${MOVE_LABEL[s.camera.move]}, from ${POSITION_LABEL[s.camera.position]}${s.camera.lens ? `, ${s.camera.lens}` : ""}${s.camera.notes ? `. ${s.camera.notes}` : ""}`);
      label2("Actors", s.characters.map((c) => `${c.name}${c.role ? ` (${c.role})` : ""}: ${ACTION_LABEL[c.action]}`).join("; "));
      if (img) doc.y = Math.max(doc.y, top + 260);
      doc.x = 40;
      label("Actor actions", s.actorActions);
      label("Location", `${s.location} (${LOCATION_LABEL[s.locationType]})`);
      label("Lighting", s.lighting);
      label("Props", s.props.join(", "));
      label("Text on screen", s.overlays.map((o) => `"${o.text}" (${o.position}, from ${o.at.toFixed(1)}s)`).join("; "));
      label("Editing", s.editing);
      label("Sound", s.sound);
      if (i < guide.scenes.length - 1) label("Transition to next scene", `${TRANSITION_LABEL[s.transition.type]}${s.transition.type === "cut" ? "" : ` (${s.transition.durationSec.toFixed(1)} s)`}`);
    });
    doc.end();
  });
}
