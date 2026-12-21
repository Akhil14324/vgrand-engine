import {
  ACTION_LABEL, ANGLE_LABEL, LOCATION_LABEL, MOVE_LABEL, POSITION_LABEL, SHOT_LABEL, TRANSITION_LABEL, formatClock, guideLanguageLabel, guideTimeline, guideTotalSec, type Guide,
} from "@catgpt/types";
import { apiFetchBlob } from "./api";
import { canvasSize, preloadGuideImages, renderGuide, sceneFrameDataUrl, type RenderOpts } from "./guide-engine";

export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export const fileSlug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "shooting-guide";

/** The guide without heavy media, for requests that only need the text. */
export function stripMedia(g: Guide): Guide {
  return { ...g, scenes: g.scenes.map((s) => ({ ...s, refImage: null })) };
}

const FRAME_OPTS: RenderOpts = { hud: true, subtitles: true };

export function downloadFrame(g: Guide, index: number) {
  const url = sceneFrameDataUrl(g, index, FRAME_OPTS, 1, "image/png");
  const a = document.createElement("a");
  a.href = url;
  a.download = `scene-${String(index + 1).padStart(2, "0")}-${fileSlug(g.scenes[index]!.title)}.png`;
  a.click();
}

export async function downloadFramesZip(g: Guide) {
  await preloadGuideImages(g);
  const frames = g.scenes.map((_, i) => sceneFrameDataUrl(g, i, FRAME_OPTS, 0.7, "image/png"));
  const blob = await apiFetchBlob("/shooting-guides/frames-zip", { method: "POST", json: { guide: stripMedia(g), frames } });
  saveBlob(blob, `${fileSlug(g.title)}-frames.zip`);
}

const latinish = (code: number) => code <= 0x24f || (code >= 0x2000 && code <= 0x206f) || (code >= 0x20a0 && code <= 0x20cf);
export const needsPrintView = (g: Guide) => g.scenes.some((s) => [...`${s.dialogue}${s.title}${s.visuals}${s.actorActions}${s.location}`].some((ch) => !latinish(ch.codePointAt(0)!)));

export async function downloadPdf(g: Guide) {
  await preloadGuideImages(g);
  const frames = g.scenes.map((_, i) => sceneFrameDataUrl(g, i, FRAME_OPTS, 0.5, "image/jpeg"));
  const blob = await apiFetchBlob("/shooting-guides/pdf", { method: "POST", json: { guide: stripMedia(g), frames } });
  saveBlob(blob, `${fileSlug(g.title)}-shooting-plan.pdf`);
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Printable plan in any script (the browser's own fonts); the user picks "Save as PDF". */
export async function openPrintView(g: Guide) {
  await preloadGuideImages(g);
  const slots = guideTimeline(g);
  const row = (k: string, v: string) => (v.trim() ? `<tr><th>${esc(k)}</th><td>${esc(v).replace(/\n/g, "<br>")}</td></tr>` : "");
  const scenes = g.scenes
    .map((s, i) => {
      const img = sceneFrameDataUrl(g, i, FRAME_OPTS, 0.45, "image/jpeg");
      return `<section><h2>Scene ${i + 1}: ${esc(s.title)} <small>${formatClock(slots[i]!.start)}-${formatClock(slots[i]!.end)} (${s.durationSec.toFixed(1)}s)</small></h2>
<div class="r"><img src="${img}"/><table>
${row(s.voice === "on_camera" ? "Dialogue (on camera)" : "Voiceover", s.dialogue)}${row("Visuals", s.visuals)}
${row("Camera", `${SHOT_LABEL[s.camera.shot]}, ${ANGLE_LABEL[s.camera.angle]}, ${MOVE_LABEL[s.camera.move]}, from ${POSITION_LABEL[s.camera.position]}${s.camera.lens ? ", " + s.camera.lens : ""}. ${s.camera.notes}`)}
${row("Actors", s.characters.map((c) => `${c.name}${c.role ? ` (${c.role})` : ""}: ${ACTION_LABEL[c.action]}`).join("; "))}
${row("Actor actions", s.actorActions)}${row("Location", `${s.location} (${LOCATION_LABEL[s.locationType]})`)}${row("Lighting", s.lighting)}${row("Props", s.props.join(", "))}
${row("Text on screen", s.overlays.map((o) => `"${o.text}"`).join("; "))}${row("Editing", s.editing)}${row("Sound", s.sound)}
${i < g.scenes.length - 1 ? row("Transition", TRANSITION_LABEL[s.transition.type]) : ""}
</table></div></section>`;
    })
    .join("");
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(g.title)}</title><style>
body{font-family:system-ui,'Noto Sans','Noto Sans Devanagari','Noto Sans Telugu',sans-serif;margin:24px;color:#111}h1{margin:0}small{color:#666;font-weight:400;font-size:12px}
section{break-inside:avoid;margin:18px 0;border-top:1px solid #ddd;padding-top:10px}.r{display:flex;gap:14px;align-items:flex-start}img{width:200px;border-radius:6px}
table{border-collapse:collapse;font-size:12px}th{text-align:left;color:#666;padding:2px 10px 2px 0;vertical-align:top;white-space:nowrap}td{padding:2px 0}</style></head><body>
<h1>${esc(g.title)}</h1><p>${esc(g.summary)}</p><p><small>${g.scenes.length} scenes | ${formatClock(guideTotalSec(g))} | ${g.aspect} | ${esc(guideLanguageLabel(g.language))}</small></p>${scenes}
<script>window.onload=()=>setTimeout(()=>window.print(),400)</script></body></html>`;
  const w = window.open("", "_blank");
  if (!w) throw new Error("Allow pop-ups to open the print view");
  w.document.write(html);
  w.document.close();
}

/* ----------------------------------- MP4 ----------------------------------- */

export interface Mp4Progress {
  stage: "preparing" | "recording" | "converting" | "done";
  pct: number;
}

function pickMime(): { mime: string; ext: "mp4" | "webm" } | null {
  const cands: [string, "mp4" | "webm"][] = [
    ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "mp4"],
    ["video/mp4", "mp4"],
    ["video/webm;codecs=vp9,opus", "webm"],
    ["video/webm;codecs=vp8,opus", "webm"],
    ["video/webm", "webm"],
  ];
  for (const [m, ext] of cands) if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)) return { mime: m, ext };
  return null;
}

/**
 * Records the guide as it plays (in the browser, no server rendering cost). With
 * recorded AI voice the narration is mixed in; the result is converted to H.264
 * MP4 on the server when the browser can only record WebM.
 */
export async function exportMp4(g: Guide, opts: RenderOpts, onProgress: (p: Mp4Progress) => void, signal?: { cancelled: boolean }): Promise<{ blob: Blob; ext: "mp4" | "webm"; note?: string }> {
  const pick = pickMime();
  if (!pick) throw new Error("This browser cannot record video. Use a recent Chrome, Edge or Safari.");
  onProgress({ stage: "preparing", pct: 0 });
  await preloadGuideImages(g);
  const size = canvasSize(g);
  const canvas = document.createElement("canvas");
  canvas.width = size.w;
  canvas.height = size.h;
  const total = guideTotalSec(g);
  const stream = canvas.captureStream(30);
  const slots = guideTimeline(g);

  let actx: AudioContext | null = null;
  const sources: { buf: AudioBuffer; at: number }[] = [];
  const voiced = g.scenes.some((s) => s.audioUrl);
  if (voiced) {
    actx = new AudioContext();
    for (let i = 0; i < g.scenes.length; i++) {
      const u = g.scenes[i]!.audioUrl;
      if (!u) continue;
      try {
        const res = await fetch(u);
        sources.push({ buf: await actx.decodeAudioData(await res.arrayBuffer()), at: slots[i]!.start });
      } catch {
        /* a missing narration file leaves that scene silent */
      }
    }
    const dest = actx.createMediaStreamDestination();
    dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
    (actx as AudioContext & { _dest?: MediaStreamAudioDestinationNode })._dest = dest;
  }

  const rec = new MediaRecorder(stream, { mimeType: pick.mime, videoBitsPerSecond: 2_500_000 });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const stopped = new Promise<void>((res) => (rec.onstop = () => res()));
  renderGuide(canvas, g, 0, opts);
  rec.start(500);
  const t0 = performance.now();
  if (actx) {
    const dest = (actx as AudioContext & { _dest?: MediaStreamAudioDestinationNode })._dest!;
    for (const s of sources) {
      const node = actx.createBufferSource();
      node.buffer = s.buf;
      node.connect(dest);
      node.start(actx.currentTime + s.at);
    }
  }
  await new Promise<void>((resolve) => {
    const tick = () => {
      const t = (performance.now() - t0) / 1000;
      if (signal?.cancelled || t >= total) return resolve();
      renderGuide(canvas, g, Math.min(t, total - 0.001), opts);
      onProgress({ stage: "recording", pct: Math.round((t / total) * 100) });
      requestAnimationFrame(tick);
    };
    tick();
  });
  renderGuide(canvas, g, total - 0.001, opts);
  await new Promise((r) => setTimeout(r, 250));
  rec.stop();
  await stopped;
  stream.getTracks().forEach((t) => t.stop());
  void actx?.close();
  if (signal?.cancelled) throw new Error("Export cancelled");
  const raw = new Blob(chunks, { type: pick.mime.split(";")[0] });
  if (pick.ext === "mp4") {
    onProgress({ stage: "done", pct: 100 });
    return { blob: raw, ext: "mp4" };
  }
  onProgress({ stage: "converting", pct: 100 });
  try {
    const mp4 = await apiFetchBlob("/shooting-guides/mp4", { method: "POST", headers: { "Content-Type": "video/webm", "x-video-type": "webm" }, body: raw });
    onProgress({ stage: "done", pct: 100 });
    return { blob: mp4, ext: "mp4" };
  } catch {
    onProgress({ stage: "done", pct: 100 });
    return { blob: raw, ext: "webm", note: "MP4 conversion is not available on the server, so a WebM file was saved (plays in browsers and VLC)." };
  }
}
