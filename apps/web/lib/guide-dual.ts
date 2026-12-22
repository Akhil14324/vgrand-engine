/**
 * Composes the two synchronized views of the AI Shooting Director: the director
 * view (floor plan + side view + notes) and the camera preview. Both are drawn
 * from the same clock, so the camera on the plan moves exactly as the preview does.
 */
import { guideLang, labelsFor, type Guide } from "@catgpt/types";
import { canvasSize, renderGuide, sceneFrameTime, type RenderOpts } from "./guide-engine";
import { renderDirector } from "./guide-director";
import { chip } from "./guide-draw";

export type GuideView = "dual" | "camera" | "director";
export const VIEW_LABEL: Record<GuideView, string> = { dual: "Both views", camera: "Camera preview", director: "Director view" };

/** Side by side for tall and square videos, stacked for wide ones, so both panels stay large. */
export function viewSize(g: Pick<Guide, "aspect">, view: GuideView): { w: number; h: number } {
  const b = canvasSize(g);
  if (view !== "dual") return b;
  return b.w > b.h ? { w: b.w, h: b.h * 2 } : { w: b.w * 2, h: b.h };
}

let camCv: HTMLCanvasElement | null = null;
let dirCv: HTMLCanvasElement | null = null;
function scratch(cv: HTMLCanvasElement | null, w: number, h: number): HTMLCanvasElement {
  const c = cv ?? document.createElement("canvas");
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  return c;
}

export function renderView(canvas: HTMLCanvasElement, g: Guide, time: number, opts: RenderOpts, view: GuideView, onLoad?: () => void) {
  if (view === "camera") return renderGuide(canvas, g, time, opts, onLoad);
  if (view === "director") return renderDirector(canvas, g, time);
  const b = canvasSize(g);
  const c = canvas.getContext("2d");
  if (!c) return;
  camCv = scratch(camCv, b.w, b.h);
  dirCv = scratch(dirCv, b.w, b.h);
  renderGuide(camCv, g, time, { ...opts, inset: false }, onLoad);
  renderDirector(dirCv, g, time);
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.fillStyle = "#050a14";
  c.fillRect(0, 0, canvas.width, canvas.height);
  const wide = b.w > b.h;
  // Director first (left / top), camera second (right / bottom), as the crew reads them.
  const pos = wide ? { dx: 0, dy: 0, cx: 0, cy: b.h } : { dx: 0, dy: 0, cx: b.w, cy: 0 };
  c.drawImage(dirCv, pos.dx, pos.dy, b.w, b.h);
  c.drawImage(camCv, pos.cx, pos.cy, b.w, b.h);
  c.fillStyle = "#38bdf8";
  if (wide) c.fillRect(0, b.h - 2, b.w, 4);
  else c.fillRect(b.w - 2, 0, 4, b.h);
  // caption on the camera panel
  const L = labelsFor(guideLang(g));
  const size = Math.round(b.w * (wide ? 0.022 : 0.03));
  const w = chip(c, L.ui.cameraPreview, pos.cx + size, pos.cy + size, "rgba(14,165,233,0.95)", "#fff", size);
  if (Math.floor(time * 2) % 2 === 0) {
    c.fillStyle = "#ef4444";
    c.beginPath();
    c.arc(pos.cx + size + w + size, pos.cy + size + (size + 14) / 2, size * 0.4, 0, Math.PI * 2);
    c.fill();
  }
}

/** Storyboard frame (data URL) of one scene in the chosen view. */
export function sceneViewFrameDataUrl(g: Guide, index: number, opts: RenderOpts, view: GuideView = "dual", scale = 0.6, type: "image/png" | "image/jpeg" = "image/png"): string {
  const size = viewSize(g, view);
  const cv = document.createElement("canvas");
  cv.width = Math.round(size.w * scale);
  cv.height = Math.round(size.h * scale);
  const start = g.scenes.slice(0, index).reduce((n, s) => n + s.durationSec, 0);
  const sc = g.scenes[index]!;
  const end = start + sc.durationSec;
  // keep the frame inside its own scene (no transition blend)
  const t = Math.min(sceneFrameTime(g, index), end - 0.35 - Math.min(sc.transition.durationSec, 0.4));
  const time = Math.max(start + 0.05, t);
  renderView(cv, g, time, opts, view);
  return cv.toDataURL(type, 0.86);
}
