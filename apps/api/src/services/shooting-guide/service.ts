import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import PDFDocument from "pdfkit";
import { prisma } from "@catgpt/db";
import {
  LIGHT_HINT, LIGHT_SIDE_LABEL, describeSetup, estimateVoiceCost, formatClock, guideLang, guideLanguageLabel, guideSchema, guideTimeline, guideTotalSec, labelsFor,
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
const FONT_TE = fileURLToPath(new URL("../../../assets/fonts/NotoSansTelugu-Regular.woff", import.meta.url));
const FONT_TE_BOLD = fileURLToPath(new URL("../../../assets/fonts/NotoSansTelugu-Bold.woff", import.meta.url));

const isTelugu = (code: number) => (code >= 0x0c00 && code <= 0x0c7f) || code === 0x200c || code === 0x200d;
/** Latin text, punctuation and Telugu are printable; other alphabets would print as boxes. */
const printable = (code: number) => code === 10 || (code >= 32 && code <= 0x24f) || (code >= 0x2010 && code <= 0x2022) || code === 0x2026 || code === 0x20ac || code === 0x25cf || isTelugu(code);
export function pdfSafe(s: string): string {
  let out = "";
  for (const ch of s.replace(/\u20b9/g, "Rs ").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"')) out += printable(ch.codePointAt(0)!) ? ch : "?";
  return out;
}
const latinish = (code: number) => code <= 0x24f || (code >= 0x2000 && code <= 0x206f) || (code >= 0x20a0 && code <= 0x20cf) || isTelugu(code);
/** True when the guide uses an alphabet the bundled PDF fonts cannot print (anything but Latin and Telugu). */
export const hasNonLatin = (g: Guide) => g.scenes.some((s) => [...`${s.dialogue}${s.title}${s.visuals}${s.actorActions}${s.location}${s.lighting}`].some((ch) => !latinish(ch.codePointAt(0)!)));

/** Splits text into runs that use the Latin font and runs that use the Telugu font. */
export function fontRuns(text: string): { te: boolean; text: string }[] {
  const runs: { te: boolean; text: string }[] = [];
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    // spaces and punctuation stay with the run before them so words are not split
    const te = isTelugu(code) ? true : /[\s.,;:!?()"'\-/%]/.test(ch) && runs.length ? runs[runs.length - 1]!.te : false;
    const last = runs[runs.length - 1];
    if (last && last.te === te) last.text += ch;
    else runs.push({ te, text: ch });
  }
  return runs;
}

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
    doc.registerFont("Telugu", FONT_TE);
    doc.registerFont("TeluguBold", FONT_TE_BOLD);
    // fontkit throws on some Telugu conjuncts (e.g. ఆసుపత్రి) in the "abvm" mark-positioning lookup; layout without it
    for (const name of ["Telugu", "TeluguBold"]) {
      const f = (doc.font(name) as unknown as { _font: { font: { layout: (t: string, feat?: unknown) => unknown } } })._font.font;
      const layout = f.layout.bind(f);
      f.layout = (t, feat) => layout(t, Array.isArray(feat) || feat === undefined ? { abvm: false } : { abvm: false, ...(feat as object) });
    }
    doc.font("Body");
    const W = doc.page.width - 80;
    const lang = guideLang(guide);
    const L = labelsFor(lang);
    /** Writes text that may mix Latin and Telugu, switching font per run. */
    const put = (text: string, size: number, color: string, opts: { width?: number; x?: number; y?: number; bold?: boolean } = {}) => {
      const runs = fontRuns(pdfSafe(text));
      const width = opts.width ?? W;
      doc.fontSize(size).fillColor(color);
      runs.forEach((r, i) => {
        doc.font(r.te ? (opts.bold ? "TeluguBold" : "Telugu") : "Body");
        const o: PDFKit.Mixins.TextOptions = { width, continued: i < runs.length - 1 };
        if (i === 0 && opts.x !== undefined) doc.text(r.text, opts.x, opts.y ?? doc.y, o);
        else doc.text(r.text, o);
      });
      if (!runs.length) doc.text("", { width });
    };
    const label = (k: string, v: string, width = W, x = 40) => {
      if (!v.trim()) return;
      put(k.toUpperCase(), 8, "#6b7280", { width, x, y: doc.y });
      put(v, 10, "#111827", { width, x, y: doc.y });
      doc.moveDown(0.35);
    };
    const slots = guideTimeline(guide);
    put(guide.title, 22, "#111827", { x: 40, y: 40, bold: true });
    put(`${L.ui.shootingGuide}  |  ${guide.scenes.length} ${L.ui.scenes}  |  ${formatClock(guideTotalSec(guide))}  |  ${guide.aspect}  |  ${guideLanguageLabel(guide.language)}`, 10, "#6b7280", { x: 40, y: doc.y });
    doc.moveDown(0.6);
    if (guide.summary) {
      put(guide.summary, 11, "#111827", { x: 40, y: doc.y });
      doc.moveDown(0.6);
    }
    put(L.ui.shotList, 12, "#111827", { x: 40, y: doc.y, bold: true });
    doc.moveDown(0.3);
    guide.scenes.forEach((s, i) => {
      put(`${i + 1}. ${formatClock(slots[i]!.start)}-${formatClock(slots[i]!.end)}  ${s.title}  |  ${L.shot[s.camera.shot]}, ${L.move[s.camera.move]}  |  ${s.location || L.location[s.locationType]}`, 9, "#111827", { x: 40, y: doc.y });
    });
    const side = LIGHT_SIDE_LABEL[lang];
    guide.scenes.forEach((s, i) => {
      doc.addPage();
      const setup = describeSetup(s, L, side, LIGHT_HINT[lang]);
      put(`${L.ui.scene} ${i + 1}: ${s.title}`, 16, "#111827", { x: 40, y: 40, bold: true });
      put(`${formatClock(slots[i]!.start)} - ${formatClock(slots[i]!.end)}  (${s.durationSec.toFixed(1)} s)  |  ${s.role === "hook" ? L.ui.hook : s.role === "cta" ? L.ui.cta : L.ui.scene}`, 10, "#6b7280", { x: 40, y: doc.y });
      doc.moveDown(0.4);
      const img = frames[i] ? dataUrlBuffer(frames[i]!) : null;
      if (img) {
        try {
          const top = doc.y;
          const box = { w: W, h: 330 };
          doc.image(img, 40, top, { fit: [box.w, box.h], align: "center" });
          doc.y = top + box.h + 8;
        } catch {
          /* unreadable frame: text only */
        }
      }
      doc.x = 40;
      label(s.voice === "on_camera" ? L.ui.dialogueOnCamera : s.voice === "voiceover" ? L.ui.voiceover : L.ui.spoken, s.dialogue);
      label(L.ui.camera, `${L.shot[s.camera.shot]}, ${L.angle[s.camera.angle]}, ${L.move[s.camera.move]}, ${L.position[s.camera.position]}, ${setup.lens}${s.camera.notes ? `. ${s.camera.notes}` : ""}`);
      label(`${L.ui.distance} / ${L.ui.height}`, `${setup.distance} / ${setup.height}`);
      label(L.ui.lights, setup.lights.join("; "));
      label(L.ui.lighting, s.lighting);
      label(L.ui.actors, s.characters.map((c) => `${c.name}${c.role ? ` (${c.role})` : ""}: ${L.action[c.action]}`).join("; "));
      label(L.ui.actorActions, s.actorActions);
      label(L.ui.location, `${s.location} (${L.location[s.locationType]})`);
      label(L.ui.props, s.props.join(", "));
      label(L.ui.visuals, s.visuals);
      label(L.ui.textOnScreen, s.overlays.map((o) => `"${o.text}" (${o.position}, ${o.at.toFixed(1)}s)`).join("; "));
      label(L.ui.editing, s.editing);
      label(L.ui.sound, s.sound);
      if (i < guide.scenes.length - 1) label(L.ui.transitionToNext, `${L.transition[s.transition.type]}${s.transition.type === "cut" ? "" : ` (${s.transition.durationSec.toFixed(1)} s)`}`);
    });
    doc.end();
  });
}
