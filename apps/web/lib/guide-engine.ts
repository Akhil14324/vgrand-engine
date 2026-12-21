/**
 * 2D animation engine for the AI Visual Shooting Guide.
 *
 * Everything is drawn programmatically on a canvas (no AI video, no per-frame
 * cost): reusable backgrounds, props and stick-style people, a virtual camera
 * (shot size, angle, movement), director overlays and transitions. The same
 * pure function `renderGuide(ctx, guide, time)` drives the live preview, the
 * storyboard frames and the MP4 export, so they always match.
 */
import {
  ASPECT_SIZE, ANGLE_LABEL, MOVE_LABEL, SHOT_LABEL, SHOT_ZOOM, formatClock, guideTimeline, sceneAt,
  type CameraMove, type CameraPosition, type Guide, type GuideCharacter, type GuideOverlay, type GuideScene, type LocationType, type PropIcon, type TimeOfDay,
} from "@catgpt/types";

export interface RenderOpts {
  /** Director overlay: shot chips, camera arrows, plan-view map, actor note. */
  hud: boolean;
  subtitles: boolean;
}

const ACCENT = "#ff7a3d";
const INK = "#1f2937";
const FONT = "'Inter', 'Noto Sans', 'Noto Sans Devanagari', 'Noto Sans Telugu', 'Noto Sans Tamil', system-ui, sans-serif";
const LW = 1000;
/** Camera magnification of the scene being drawn, so labels keep one readable size. */
let curZoom = 1;

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
const easeOut = (t: number) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);

/* ------------------------------- image cache ------------------------------- */

const imgs = new Map<string, HTMLImageElement>();
export function cachedImage(src: string | null, onLoad?: () => void): HTMLImageElement | null {
  if (!src) return null;
  let im = imgs.get(src);
  if (!im) {
    im = new Image();
    im.onload = () => onLoad?.();
    im.src = src;
    imgs.set(src, im);
  }
  return im.complete && im.naturalWidth ? im : null;
}
/** Resolves once every reference picture of the guide is decoded (used before export). */
export async function preloadGuideImages(g: Guide): Promise<void> {
  await Promise.all(
    g.scenes.filter((s) => s.refImage).map(
      (s) => new Promise<void>((res) => {
        const im = cachedImage(s.refImage, () => res());
        if (im) res();
        else setTimeout(res, 4000);
      }),
    ),
  );
}

/* --------------------------------- helpers --------------------------------- */

type Ctx = CanvasRenderingContext2D;

function rr(c: Ctx, x: number, y: number, w: number, h: number, r: number) {
  const rad = Math.min(r, w / 2, h / 2);
  c.beginPath();
  c.moveTo(x + rad, y);
  c.arcTo(x + w, y, x + w, y + h, rad);
  c.arcTo(x + w, y + h, x, y + h, rad);
  c.arcTo(x, y + h, x, y, rad);
  c.arcTo(x, y, x + w, y, rad);
  c.closePath();
}
function box(c: Ctx, x: number, y: number, w: number, h: number, fill: string, r = 0, stroke?: string) {
  c.fillStyle = fill;
  if (r) {
    rr(c, x, y, w, h, r);
    c.fill();
    if (stroke) {
      c.strokeStyle = stroke;
      c.lineWidth = 2;
      c.stroke();
    }
  } else {
    c.fillRect(x, y, w, h);
    if (stroke) {
      c.strokeStyle = stroke;
      c.lineWidth = 2;
      c.strokeRect(x, y, w, h);
    }
  }
}
function circle(c: Ctx, x: number, y: number, r: number, fill: string) {
  c.fillStyle = fill;
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fill();
}
function poly(c: Ctx, pts: number[][], fill: string) {
  c.fillStyle = fill;
  c.beginPath();
  pts.forEach((p, i) => (i ? c.lineTo(p[0]!, p[1]!) : c.moveTo(p[0]!, p[1]!)));
  c.closePath();
  c.fill();
}
function wrap(c: Ctx, text: string, maxW: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (c.measureText(test).width > maxW && line) {
      lines.push(line);
      line = w;
    } else line = test;
  }
  if (line) lines.push(line);
  return lines;
}

/* ------------------------------- backgrounds -------------------------------- */

interface Sky { top: string; bottom: string; ink: string }
const SKY: Record<TimeOfDay, Sky> = {
  day: { top: "#8ecbff", bottom: "#e4f4ff", ink: "#ffffff" },
  golden_hour: { top: "#ff9f6e", bottom: "#ffe2a8", ink: "#fff3d6" },
  night: { top: "#0d1230", bottom: "#2a3470", ink: "#cfd8ff" },
  indoor: { top: "#f1ece4", bottom: "#f1ece4", ink: "#ffffff" },
};

function sky(c: Ctx, h: number, tod: TimeOfDay, floor: string) {
  const s = SKY[tod === "indoor" ? "day" : tod];
  const g = c.createLinearGradient(0, -LW, 0, h);
  g.addColorStop(0, s.top);
  g.addColorStop(1, s.bottom);
  c.fillStyle = g;
  c.fillRect(-LW, -LW * 2, LW * 3, LW * 2 + h);
  c.fillStyle = floor;
  c.fillRect(-LW, h, LW * 3, LW * 3);
  if (tod === "night") for (let i = 0; i < 40; i++) circle(c, ((i * 137) % 1000), ((i * 53) % Math.max(60, h - 40)), 1.6, "#fff");
  else if (tod === "golden_hour") circle(c, 780, h - 60, 70, "#fff0b8");
  else circle(c, 840, Math.max(60, h * 0.25), 46, "#fff6c9");
  for (const [x, y, w] of [[150, h * 0.22, 140], [460, h * 0.12, 190], [700, h * 0.32, 120]] as number[][]) {
    c.globalAlpha = tod === "night" ? 0.12 : 0.85;
    box(c, x!, y!, w!, 26, "#fff", 13);
    box(c, x! + 26, y! - 14, w! * 0.5, 30, "#fff", 15);
    c.globalAlpha = 1;
  }
}

function wall(c: Ctx, h: number, wallC: string, floorC: string, tod: TimeOfDay) {
  c.fillStyle = tod === "night" ? "#2b2f4a" : wallC;
  c.fillRect(-LW, -LW * 2, LW * 3, LW * 2 + h);
  c.fillStyle = floorC;
  c.fillRect(-LW, h, LW * 3, LW * 3);
  c.fillStyle = "rgba(0,0,0,0.08)";
  c.fillRect(-LW, h - 10, LW * 3, 10);
}

function windowPane(c: Ctx, x: number, y: number, w: number, h: number, tod: TimeOfDay) {
  const s = SKY[tod === "indoor" ? "day" : tod];
  const g = c.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, s.top);
  g.addColorStop(1, s.bottom);
  box(c, x - 8, y - 8, w + 16, h + 16, "#fafafa", 6);
  c.fillStyle = g;
  c.fillRect(x, y, w, h);
  c.fillStyle = "#fafafa";
  c.fillRect(x + w / 2 - 3, y, 6, h);
  c.fillRect(x, y + h / 2 - 3, w, 6);
}

function building(c: Ctx, x: number, base: number, w: number, h: number, col: string, lit: boolean, seed: number) {
  box(c, x, base - h, w, h, col, 4);
  box(c, x, base - h, w, 12, "rgba(0,0,0,0.12)");
  const cols = Math.max(2, Math.floor(w / 34));
  const rows = Math.max(2, Math.floor(h / 40));
  for (let i = 0; i < cols; i++)
    for (let j = 0; j < rows; j++) {
      const on = lit && (i * 7 + j * 13 + seed) % 3 !== 0;
      box(c, x + 14 + i * ((w - 28) / cols), base - h + 26 + j * ((h - 50) / rows), (w - 28) / cols - 10, (h - 50) / rows - 12, on ? "#ffe9a6" : "rgba(255,255,255,0.55)", 2);
    }
}

function tree(c: Ctx, x: number, base: number, s: number, tod: TimeOfDay) {
  box(c, x - 6 * s, base - 70 * s, 12 * s, 70 * s, "#7a5233");
  const g = tod === "night" ? "#1f5a3a" : "#3fa35a";
  circle(c, x, base - 100 * s, 44 * s, g);
  circle(c, x - 28 * s, base - 78 * s, 30 * s, g);
  circle(c, x + 28 * s, base - 80 * s, 32 * s, g);
}

const BG: Record<LocationType, (c: Ctx, h: number, tod: TimeOfDay) => void> = {
  studio(c, h, tod) {
    wall(c, h, "#e9edf5", "#c9ced9", tod);
    const g = c.createRadialGradient(500, h * 0.5, 40, 500, h * 0.5, 620);
    g.addColorStop(0, "rgba(255,255,255,0.75)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    c.fillStyle = g;
    c.fillRect(-LW, -LW, LW * 3, LW * 3);
    for (const x of [90, 910]) {
      box(c, x - 4, h - 250, 8, 250, "#444");
      box(c, x - 40, h - 330, 80, 90, "#fff", 8, "#999");
      box(c, x - 52, h, 104, 8, "#444", 4);
    }
  },
  office(c, h, tod) {
    wall(c, h, "#dfe7f0", "#b8a58c", tod);
    windowPane(c, 120, h - 330, 260, 200, tod);
    box(c, 640, h - 250, 240, 20, "#8a6a49");
    for (let i = 0; i < 3; i++) for (let j = 0; j < 5; j++) box(c, 650 + j * 44, h - 322 + i * 24 + 0, 36, 20, ["#d9644a", "#4a7bd9", "#e0b84a", "#55a36a", "#9a6fd6"][(i + j) % 5]!, 2);
    box(c, 640, h - 330, 240, 8, "#8a6a49");
    box(c, 460, h - 60, 300, 70, "#9c7b57", 8);
    box(c, 560, h - 120, 100, 60, "#222", 4);
    box(c, 600, h - 62, 20, 12, "#555");
  },
  meeting_room(c, h, tod) {
    wall(c, h, "#e8ecef", "#9aa3ad", tod);
    box(c, 200, h - 330, 600, 200, "#fff", 8, "#c8ccd2");
    c.strokeStyle = "#3b82f6";
    c.lineWidth = 6;
    c.beginPath();
    c.moveTo(250, h - 190);
    c.lineTo(380, h - 250);
    c.lineTo(500, h - 200);
    c.lineTo(700, h - 290);
    c.stroke();
    box(c, 150, h - 20, 700, 50, "#7b5a3c", 10);
    for (const x of [230, 400, 570, 740]) box(c, x, h - 70, 50, 56, "#334155", 10);
  },
  living_room(c, h, tod) {
    wall(c, h, "#f2e7da", "#a67c52", tod);
    windowPane(c, 640, h - 340, 240, 230, tod);
    box(c, 612, h - 350, 28, 270, "#d6a7a0", 6);
    box(c, 880, h - 350, 28, 270, "#d6a7a0", 6);
    box(c, 80, h - 300, 110, 140, "#fff", 4, "#b79");
    circle(c, 135, h - 230, 30, "#e8a87c");
    box(c, 140, h - 120, 340, 100, "#6f8fb5", 24);
    box(c, 130, h - 160, 360, 60, "#7fa1c8", 20);
    box(c, 300, h + 20, 300, 60, "#c9a27a", 30);
    box(c, 690, h - 90, 12, 110, "#555");
    poly(c, [[660, h - 90], [730, h - 90], [715, h - 150], [675, h - 150]], "#ffe6a8");
  },
  kitchen(c, h, tod) {
    wall(c, h, "#f5efe4", "#c7b9a4", tod);
    box(c, 60, h - 300, 380, 90, "#c9935c", 6);
    box(c, 60, h - 130, 560, 130, "#e8e2d6", 6);
    box(c, 60, h - 140, 560, 18, "#5b6770");
    box(c, 700, h - 340, 200, 340, "#cfd6dd", 10, "#aab");
    box(c, 880, h - 230, 8, 60, "#889", 3);
    circle(c, 250, h - 160, 14, "#c0392b");
    box(c, 380, h - 168, 60, 28, "#7f8c8d", 8);
  },
  bedroom(c, h, tod) {
    wall(c, h, "#e7e1f1", "#b09a80", tod);
    windowPane(c, 700, h - 330, 200, 200, tod);
    box(c, 140, h - 120, 460, 150, "#8e9fd0", 16);
    box(c, 140, h - 200, 70, 100, "#6b7aa8", 12);
    box(c, 230, h - 150, 150, 40, "#fff", 14);
    box(c, 640, h - 80, 60, 90, "#8a6a49", 6);
    circle(c, 670, h - 110, 22, "#ffe6a8");
  },
  building_exterior(c, h, tod) {
    sky(c, h, tod, tod === "night" ? "#3b3f55" : "#9aa0a8");
    const lit = tod !== "day";
    building(c, 40, h, 190, 330, "#c9d3e0", lit, 1);
    building(c, 250, h, 250, 500, "#e6d3bd", lit, 2);
    building(c, 520, h, 220, 400, "#d6dde8", lit, 3);
    building(c, 760, h, 200, 300, "#cdbfae", lit, 4);
    box(c, 330, h - 70, 90, 70, "#7a5c3d", 6);
    box(c, -LW, h, LW * 3, 22, "#6b7280");
    tree(c, 215, h + 6, 0.9, tod);
    tree(c, 770, h + 8, 0.8, tod);
    for (let i = 0; i < 12; i++) box(c, i * 90 - 60, h + 60, 40, 6, "#e5e7eb");
  },
  house_exterior(c, h, tod) {
    sky(c, h, tod, tod === "night" ? "#1f3b2a" : "#7dbb6f");
    box(c, 250, h - 190, 420, 200, "#f1e4cf", 4);
    poly(c, [[220, h - 190], [460, h - 330], [700, h - 190]], "#b5543a");
    box(c, 430, h - 120, 70, 130, "#6b4a2e", 6);
    for (const x of [290, 560]) box(c, x, h - 150, 70, 60, tod === "night" ? "#ffe9a6" : "#9fd0f0", 4, "#fff");
    box(c, 40, h - 70, 160, 14, "#fff");
    for (let i = 0; i < 6; i++) box(c, 46 + i * 28, h - 100, 8, 60, "#fff");
    box(c, 720, h - 80, 240, 12, "#fff");
    for (let i = 0; i < 8; i++) box(c, 726 + i * 30, h - 108, 8, 50, "#fff");
    tree(c, 130, h + 4, 0.9, tod);
    tree(c, 860, h + 4, 1, tod);
    poly(c, [[460, h + 10], [540, h + 10], [640, h + 220], [380, h + 220]], "#d8cdb9");
  },
  street(c, h, tod) {
    sky(c, h, tod, "#4b5563");
    const lit = tod !== "day";
    building(c, 0, h, 170, 380, "#d8c3a5", lit, 5);
    building(c, 180, h, 140, 250, "#b9c6d6", lit, 6);
    building(c, 640, h, 190, 330, "#e0d4c0", lit, 7);
    building(c, 840, h, 160, 430, "#c7d1dc", lit, 8);
    box(c, -LW, h, LW * 3, 40, "#9ca3af");
    for (let i = 0; i < 9; i++) box(c, i * 130 - 40, h + 130, 70, 8, "#f3f4f6");
    box(c, 360, h + 40, 220, 70, "#e11d48", 24);
    box(c, 400, h + 26, 140, 40, "#f87171", 16);
    circle(c, 400, h + 112, 18, "#222");
    circle(c, 540, h + 112, 18, "#222");
  },
  outdoor(c, h, tod) {
    sky(c, h, tod, tod === "night" ? "#1f3b2a" : "#78c26a");
    poly(c, [[-100, h], [150, h - 150], [400, h]], tod === "night" ? "#2c4a6b" : "#8fb9a8");
    poly(c, [[300, h], [620, h - 190], [940, h]], tod === "night" ? "#254060" : "#7aa896");
    tree(c, 120, h + 30, 1.1, tod);
    tree(c, 880, h + 20, 1.2, tod);
    tree(c, 760, h + 5, 0.7, tod);
    poly(c, [[470, h], [530, h], [700, h + 300], [300, h + 300]], "#e3d3b0");
    box(c, 680, h + 40, 120, 14, "#7b5a3c");
    box(c, 690, h + 54, 8, 30, "#444");
    box(c, 780, h + 54, 8, 30, "#444");
  },
  store(c, h, tod) {
    wall(c, h, "#f3efe9", "#c8c0b4", tod);
    for (let r = 0; r < 3; r++) {
      box(c, 60, h - 320 + r * 90, 340, 8, "#8a6a49");
      for (let i = 0; i < 6; i++) box(c, 76 + i * 52, h - 372 + r * 90 + 0, 40, 52, ["#ef4444", "#3b82f6", "#f59e0b", "#10b981", "#8b5cf6", "#ec4899"][(i + r) % 6]!, 4);
    }
    box(c, 520, h - 110, 380, 120, "#8a6a49", 8);
    box(c, 520, h - 118, 380, 14, "#5b4630");
    box(c, 560, h - 340, 300, 90, ACCENT, 14);
    circle(c, 710, h - 295, 22, "#fff");
  },
};

/* ---------------------------------- icons ---------------------------------- */

/** Draws a prop centred on (x, y), about `s` px tall. */
function drawIcon(c: Ctx, icon: PropIcon, x: number, y: number, s: number) {
  c.save();
  c.translate(x, y);
  c.scale(s / 100, s / 100);
  c.lineCap = "round";
  c.lineJoin = "round";
  const f = (col: string) => (c.fillStyle = col);
  switch (icon) {
    case "phone": box(c, -22, -48, 44, 96, "#1f2937", 10); box(c, -17, -40, 34, 78, "#60a5fa", 4); break;
    case "camera": box(c, -50, -28, 100, 60, "#374151", 10); circle(c, 0, 2, 22, "#111827"); circle(c, 0, 2, 12, "#60a5fa"); box(c, -36, -40, 28, 14, "#374151", 4); break;
    case "tripod": c.strokeStyle = "#374151"; c.lineWidth = 7; c.beginPath(); c.moveTo(0, -20); c.lineTo(-38, 50); c.moveTo(0, -20); c.lineTo(38, 50); c.moveTo(0, -20); c.lineTo(0, 50); c.stroke(); box(c, -32, -48, 64, 32, "#111827", 8); circle(c, 8, -32, 9, "#60a5fa"); break;
    case "ring_light": c.strokeStyle = "#fde68a"; c.lineWidth = 12; c.beginPath(); c.arc(0, -16, 30, 0, 7); c.stroke(); c.strokeStyle = "#374151"; c.lineWidth = 6; c.beginPath(); c.moveTo(0, 14); c.lineTo(0, 50); c.moveTo(-26, 50); c.lineTo(26, 50); c.stroke(); break;
    case "mic": box(c, -12, -46, 24, 52, "#374151", 12); c.strokeStyle = "#374151"; c.lineWidth = 6; c.beginPath(); c.arc(0, 4, 24, 0, Math.PI); c.stroke(); box(c, -3, 28, 6, 22, "#374151"); break;
    case "laptop": box(c, -44, -34, 88, 56, "#374151", 6); box(c, -38, -28, 76, 44, "#93c5fd", 3); box(c, -56, 22, 112, 10, "#9ca3af", 5); break;
    case "tv": box(c, -54, -40, 108, 68, "#111827", 6); box(c, -48, -34, 96, 56, "#38bdf8", 3); box(c, -16, 28, 32, 6, "#6b7280"); box(c, -28, 34, 56, 6, "#6b7280", 3); break;
    case "whiteboard": box(c, -56, -42, 112, 80, "#fff", 4, "#9ca3af"); c.strokeStyle = "#ef4444"; c.lineWidth = 4; c.beginPath(); c.moveTo(-40, -20); c.lineTo(10, -20); c.moveTo(-40, -4); c.lineTo(30, -4); c.moveTo(-40, 12); c.lineTo(-5, 12); c.stroke(); break;
    case "chart": box(c, -46, -44, 92, 88, "#fff", 8, "#d1d5db"); for (let i = 0; i < 4; i++) box(c, -34 + i * 20, 30 - (i + 1) * 17, 14, (i + 1) * 17, i === 3 ? "#10b981" : "#60a5fa", 2); break;
    case "document": box(c, -32, -46, 64, 92, "#fff", 4, "#9ca3af"); c.strokeStyle = "#9ca3af"; c.lineWidth = 3; for (let i = 0; i < 5; i++) { c.beginPath(); c.moveTo(-20, -28 + i * 14); c.lineTo(20, -28 + i * 14); c.stroke(); } break;
    case "key": circle(c, -20, 0, 20, "#f59e0b"); circle(c, -20, 0, 8, "#fff"); box(c, -4, -6, 52, 12, "#f59e0b", 4); box(c, 30, 4, 8, 16, "#f59e0b"); box(c, 42, 4, 8, 12, "#f59e0b"); break;
    case "house": poly(c, [[-50, -6], [0, -50], [50, -6]], "#dc2626"); box(c, -38, -6, 76, 50, "#fde68a"); box(c, -10, 14, 20, 30, "#92400e"); break;
    case "building": box(c, -34, -50, 68, 100, "#93a3b8", 4); for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) box(c, -26 + j * 20, -42 + i * 22, 12, 14, "#fef3c7", 2); break;
    case "car": box(c, -52, -6, 104, 32, "#ef4444", 10); box(c, -30, -30, 60, 28, "#ef4444", 10); box(c, -22, -26, 20, 18, "#bae6fd", 3); box(c, 2, -26, 20, 18, "#bae6fd", 3); circle(c, -28, 28, 12, "#111827"); circle(c, 28, 28, 12, "#111827"); break;
    case "couch": box(c, -52, -10, 104, 40, "#6f8fb5", 12); box(c, -44, -34, 88, 34, "#7fa1c8", 12); box(c, -58, -14, 18, 40, "#5d7da3", 8); box(c, 40, -14, 18, 40, "#5d7da3", 8); break;
    case "chair": box(c, -22, -44, 44, 46, "#92400e", 6); box(c, -26, 0, 52, 12, "#a16207", 4); box(c, -22, 12, 8, 36, "#78350f"); box(c, 14, 12, 8, 36, "#78350f"); break;
    case "table": box(c, -52, -10, 104, 12, "#92400e", 4); box(c, -44, 2, 10, 46, "#78350f"); box(c, 34, 2, 10, 46, "#78350f"); break;
    case "bed": box(c, -52, -8, 104, 36, "#818cf8", 8); box(c, -52, -34, 18, 62, "#6366f1", 4); box(c, -28, -16, 34, 16, "#fff", 8); box(c, -52, 28, 8, 18, "#444"); box(c, 44, 28, 8, 18, "#444"); break;
    case "plant": box(c, -18, 14, 36, 34, "#c2410c", 6); for (const [a, l] of [[-0.8, 40], [-0.3, 50], [0.3, 46], [0.8, 38]] as number[][]) { c.fillStyle = "#16a34a"; c.beginPath(); c.ellipse(Math.sin(a!) * l! * 0.5, 10 - Math.cos(a!) * l! * 0.6, 10, l! * 0.5, a!, 0, 7); c.fill(); } break;
    case "lamp": box(c, -3, -10, 6, 56, "#4b5563"); box(c, -22, 44, 44, 6, "#4b5563", 3); poly(c, [[-28, -10], [28, -10], [16, -46], [-16, -46]], "#fde68a"); break;
    case "coffee": box(c, -24, -22, 40, 50, "#fff", 8, "#9ca3af"); c.strokeStyle = "#9ca3af"; c.lineWidth = 6; c.beginPath(); c.arc(20, 4, 12, -1.5, 1.5); c.stroke(); box(c, -24, -22, 40, 12, "#92400e", 4); break;
    case "box": box(c, -36, -30, 72, 64, "#d9a566", 4, "#a9763c"); box(c, -8, -30, 16, 64, "#e8c28f"); break;
    case "bag": box(c, -32, -22, 64, 70, ACCENT, 8); c.strokeStyle = "#7c2d12"; c.lineWidth = 6; c.beginPath(); c.arc(0, -22, 16, Math.PI, 0); c.stroke(); break;
    case "sign": box(c, -4, -10, 8, 58, "#6b7280"); box(c, -44, -48, 88, 44, ACCENT, 8); box(c, -32, -38, 64, 6, "#fff", 3); box(c, -32, -26, 44, 6, "#fff", 3); break;
    case "money": circle(c, 0, 0, 40, "#fbbf24"); circle(c, 0, 0, 30, "#f59e0b"); c.fillStyle = "#fff"; c.font = `bold 44px ${FONT}`; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText("$", 0, 3); break;
    case "pin": poly(c, [[0, 48], [-26, -8], [26, -8]], "#ef4444"); circle(c, 0, -14, 28, "#ef4444"); circle(c, 0, -14, 11, "#fff"); break;
    case "heart": f("#ec4899"); c.beginPath(); c.moveTo(0, 40); c.bezierCurveTo(-60, -4, -30, -50, 0, -18); c.bezierCurveTo(30, -50, 60, -4, 0, 40); c.fill(); break;
    case "star": f("#fbbf24"); c.beginPath(); for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (i * Math.PI) / 5; const r = i % 2 ? 20 : 46; c.lineTo(Math.cos(a) * r, Math.sin(a) * r); } c.closePath(); c.fill(); break;
    case "check": circle(c, 0, 0, 42, "#22c55e"); c.strokeStyle = "#fff"; c.lineWidth = 10; c.beginPath(); c.moveTo(-18, 2); c.lineTo(-4, 16); c.lineTo(20, -14); c.stroke(); break;
    case "clock": circle(c, 0, 0, 42, "#fff"); c.strokeStyle = "#111827"; c.lineWidth = 6; c.beginPath(); c.arc(0, 0, 42, 0, 7); c.moveTo(0, 0); c.lineTo(0, -26); c.moveTo(0, 0); c.lineTo(18, 8); c.stroke(); break;
    case "door": box(c, -30, -50, 60, 100, "#92400e", 6); circle(c, 18, 4, 5, "#fbbf24"); box(c, -20, -40, 40, 34, "#78350f", 3); break;
    case "window": box(c, -38, -38, 76, 76, "#bae6fd", 4, "#fff"); box(c, -3, -38, 6, 76, "#fff"); box(c, -38, -3, 76, 6, "#fff"); break;
    case "tree": box(c, -7, 10, 14, 40, "#7a5233"); circle(c, 0, -14, 36, "#3fa35a"); circle(c, -22, 0, 24, "#3fa35a"); circle(c, 22, 0, 24, "#3fa35a"); break;
    case "logo": circle(c, 0, 0, 44, ACCENT); c.fillStyle = "#fff"; c.font = `bold 44px ${FONT}`; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText("B", 0, 3); break;
  }
  c.restore();
}

/* --------------------------------- people ---------------------------------- */

const SKIN = ["#f1c9a5", "#e0ac85", "#c68863", "#8d5a3c", "#f6d5b8", "#b87a52", "#d9a07a", "#6f4a30"];
const HAIR = ["#2b1d14", "#4a2f1d", "#111111", "#7a4b21", "#2b2b3a", "#5a3a2a", "#1a1a1a", "#8a5a2b"];
const SHIRT = ["#ff7a3d", "#3b82f6", "#10b981", "#a855f7", "#ef4444", "#14b8a6", "#f59e0b", "#6366f1"];
const PANTS = ["#374151", "#1e3a5f", "#4b3b2a", "#2f3e46", "#3f3f46", "#27374d", "#4a4036", "#1f2937"];

interface Pose { armR: [number, number]; armL: [number, number]; legPhase: number; bob: number; head: number; mouth: boolean; sitting?: boolean; phone?: boolean; eyes?: number }

function poseFor(action: GuideCharacter["action"], t: number): Pose {
  const sw = Math.sin(t * 2.2);
  switch (action) {
    case "talk": return { armR: [0.55 + sw * 0.35, 0.9 + Math.sin(t * 3) * 0.2], armL: [0.12, 0.2], legPhase: 0, bob: Math.sin(t * 2) * 1.2, head: Math.sin(t * 1.3) * 0.05, mouth: Math.sin(t * 11) > -0.2 };
    case "walk": return { armR: [Math.sin(t * 6) * 0.6, 0.2], armL: [-Math.sin(t * 6) * 0.6, 0.2], legPhase: t * 6, bob: Math.abs(Math.sin(t * 6)) * 5, head: 0, mouth: false };
    case "point": return { armR: [1.45 + Math.sin(t * 3) * 0.05, 0.05], armL: [0.1, 0.2], legPhase: 0, bob: Math.sin(t * 2) * 1.5, head: 0.04, mouth: Math.sin(t * 9) > 0 };
    case "wave": return { armR: [2.55, 0.5 + Math.sin(t * 9) * 0.6], armL: [0.1, 0.2], legPhase: 0, bob: Math.sin(t * 2) * 1.2, head: 0.05, mouth: Math.sin(t * 8) > 0 };
    case "present": return { armR: [0.95 + Math.sin(t * 2) * 0.1, 0.4], armL: [-0.95 - Math.sin(t * 2) * 0.1, 0.4], legPhase: 0, bob: Math.sin(t * 2) * 1.5, head: 0, mouth: Math.sin(t * 10) > -0.1 };
    case "hold_phone": return { armR: [1.2, 1.5], armL: [0.1, 0.2], legPhase: 0, bob: Math.sin(t * 2) * 1.2, head: -0.1, mouth: false, phone: true };
    case "sit": return { armR: [0.5, 0.9], armL: [-0.1, 0.7], legPhase: 0, bob: 0, head: Math.sin(t * 1.4) * 0.05, mouth: Math.sin(t * 9) > 0, sitting: true };
    case "celebrate": return { armR: [2.7 + Math.sin(t * 8) * 0.25, 0.1], armL: [-2.7 - Math.sin(t * 8) * 0.25, 0.1], legPhase: 0, bob: Math.abs(Math.sin(t * 6)) * 14, head: 0, mouth: true };
    case "think": return { armR: [0.6, 2.4], armL: [0.1, 0.2], legPhase: 0, bob: Math.sin(t * 1.5) * 1, head: 0.14, mouth: false, eyes: -1 };
    case "look_around": return { armR: [0.1, 0.2], armL: [0.1, 0.2], legPhase: 0, bob: Math.sin(t * 2) * 1, head: Math.sin(t * 1.6) * 0.15, mouth: false, eyes: Math.sin(t * 1.6) };
    default: return { armR: [0.12 + sw * 0.04, 0.2], armL: [0.12, 0.2], legPhase: 0, bob: Math.sin(t * 2) * 1, head: 0, mouth: false };
  }
}

function limb(c: Ctx, x: number, y: number, l1: number, l2: number, a1: number, a2: number, w: number, col: string, hand?: string) {
  const x1 = x + Math.sin(a1) * l1;
  const y1 = y + Math.cos(a1) * l1;
  const x2 = x1 + Math.sin(a1 + a2) * l2;
  const y2 = y1 + Math.cos(a1 + a2) * l2;
  c.strokeStyle = col;
  c.lineWidth = w;
  c.lineCap = "round";
  c.beginPath();
  c.moveTo(x, y);
  c.lineTo(x1, y1);
  c.lineTo(x2, y2);
  c.stroke();
  if (hand) circle(c, x2, y2, w * 0.62, hand);
  return [x2, y2] as const;
}

/** A simple illustrated person; `h` is the standing height in stage units. */
function drawPerson(c: Ctx, ch: GuideCharacter, x: number, feetY: number, h: number, t: number, hud: boolean) {
  const p = poseFor(ch.action, t);
  const dir = ch.facing === "left" ? -1 : 1;
  const side = ch.facing === "camera" ? 0 : 1;
  const k = h / 100;
  const skin = SKIN[ch.look % 8]!;
  const shirt = SHIRT[ch.look % 8]!;
  const pants = PANTS[ch.look % 8]!;
  c.save();
  c.translate(x, feetY);
  // shadow
  c.fillStyle = "rgba(0,0,0,0.18)";
  c.beginPath();
  c.ellipse(0, 2, 26 * k, 7 * k, 0, 0, 7);
  c.fill();
  const lift = p.sitting ? 0 : p.bob * k;
  const hipY = p.sitting ? -36 * k : -50 * k - lift;
  const shoulderY = hipY - 34 * k;
  // legs
  const lw = 9 * k;
  if (p.sitting) {
    box(c, -26 * k, -34 * k, 52 * k, 8 * k, "#92400e", 3);
    box(c, -22 * k, -34 * k, 6 * k, 34 * k, "#78350f");
    limb(c, -8 * k, hipY, 22 * k, 22 * k, Math.PI / 2 * dir, -Math.PI / 2 * dir, lw, pants);
    limb(c, 8 * k, hipY, 22 * k, 22 * k, Math.PI / 2 * dir, -Math.PI / 2 * dir, lw, pants);
  } else {
    const s1 = Math.sin(p.legPhase) * 0.55;
    limb(c, -7 * k, hipY, 25 * k, 25 * k, s1 * dir * (side ? 1 : 0.4), 0.05, lw, pants);
    limb(c, 7 * k, hipY, 25 * k, 25 * k, -s1 * dir * (side ? 1 : 0.4), 0.05, lw, pants);
  }
  // torso
  rr(c, -15 * k, shoulderY - 2 * k, 30 * k, 40 * k, 9 * k);
  c.fillStyle = shirt;
  c.fill();
  // back arm, torso, front arm
  const armW = 8 * k;
  limb(c, -14 * k, shoulderY + 6 * k, 18 * k, 18 * k, p.armL[0] * (ch.facing === "camera" ? -1 : dir), p.armL[1] * dir, armW, shirt, skin);
  const [hx, hy] = limb(c, 14 * k, shoulderY + 6 * k, 18 * k, 18 * k, p.armR[0] * (ch.facing === "camera" ? 1 : dir), p.armR[1] * dir, armW, shirt, skin);
  if (p.phone) box(c, hx - 5 * k, hy - 16 * k, 10 * k, 18 * k, "#111827", 2 * k);
  // head
  const hy0 = shoulderY - 17 * k;
  c.translate(0, 0);
  c.save();
  c.translate(0, hy0);
  c.rotate(p.head);
  c.strokeStyle = skin;
  c.lineWidth = 6 * k;
  c.beginPath();
  c.moveTo(0, 14 * k);
  c.lineTo(0, 22 * k);
  c.stroke();
  circle(c, 0, 0, 17 * k, skin);
  c.fillStyle = HAIR[ch.look % 8]!;
  c.beginPath();
  c.arc(0, -2 * k, 17.5 * k, Math.PI * 1.05, Math.PI * 1.95);
  c.fill();
  const ex = (ch.facing === "camera" ? 0 : 5 * dir) + (p.eyes ?? 0) * 3 * k;
  for (const o of [-6, 6]) circle(c, o * k + ex, -1 * k + (p.eyes === -1 ? -2 * k : 0), 1.9 * k, "#111827");
  c.strokeStyle = "#7c2d12";
  c.lineWidth = 1.6 * k;
  c.beginPath();
  if (p.mouth) c.ellipse(ex, 8 * k, 3.4 * k, 2.4 * k, 0, 0, 7);
  else {
    c.moveTo(ex - 4 * k, 8 * k);
    c.quadraticCurveTo(ex, 10 * k, ex + 4 * k, 8 * k);
  }
  c.stroke();
  c.restore();
  if (hud && ch.name) {
    c.save();
    c.translate(0, hy0 - 30 * k);
    c.scale(1 / curZoom, 1 / curZoom);
    c.font = `600 13px ${FONT}`;
    c.textAlign = "center";
    c.textBaseline = "middle";
    const w = c.measureText(ch.name).width + 14;
    rr(c, -w / 2, -9, w, 18, 9);
    c.fillStyle = "rgba(17,24,39,0.82)";
    c.fill();
    c.fillStyle = "#fff";
    c.fillText(ch.name, 0, 1);
    c.restore();
  }
  c.restore();
}

/* --------------------------------- camera ---------------------------------- */

interface Cam { z: number; cx: number; cy: number; rot: number }

function actorPos(ch: GuideCharacter, p: number): { x: number; y: number } {
  const e = ease(p);
  const tx = ch.action === "walk" || ch.toX !== null ? ch.toX ?? ch.x : ch.x;
  const ty = ch.toY ?? ch.y;
  return { x: lerp(ch.x, tx, e), y: lerp(ch.y, ty, e) };
}

function focusPoint(s: GuideScene, p: number, lh: number): { x: number; y: number } {
  if (s.camera.focusX !== null && s.camera.focusY !== null) return { x: s.camera.focusX * LW, y: s.camera.focusY * lh };
  if (!s.characters.length) return { x: LW / 2, y: lh * 0.55 };
  let x = 0;
  let y = 0;
  for (const c of s.characters) {
    const a = actorPos(c, p);
    x += a.x;
    y += a.y;
  }
  x /= s.characters.length;
  y /= s.characters.length;
  const unit = Math.min(LW, lh);
  return { x: x * LW, y: y * lh - unit * 0.5 * (0.62 + (y - 0.4) * 0.95) * 0.72 };
}

function cameraAt(s: GuideScene, local: number, lh: number): Cam {
  const p = clamp(local / s.durationSec, 0, 1);
  const e = ease(p);
  const m: CameraMove = s.camera.move;
  let z = SHOT_ZOOM[s.camera.shot];
  if (["pan_left", "pan_right", "track_left", "track_right", "tilt_up", "tilt_down", "whip_pan", "orbit", "crane_up"].includes(m)) z = Math.max(z, 1.18);
  const f = focusPoint(s, p, lh);
  let fx = f.x;
  let fy = f.y;
  let rot = s.camera.angle === "dutch" ? 0.1 : 0;
  switch (m) {
    case "push_in": z *= 1 + 0.28 * e; break;
    case "pull_out": z *= 1.28 - 0.28 * e; break;
    case "pan_left": fx += (0.5 - e) * 0.3 * LW; break;
    case "pan_right": fx -= (0.5 - e) * 0.3 * LW; break;
    case "track_left": fx += (0.5 - e) * 0.42 * LW; break;
    case "track_right": fx -= (0.5 - e) * 0.42 * LW; break;
    case "tilt_up": fy += (0.5 - e) * 0.28 * lh; break;
    case "tilt_down": fy -= (0.5 - e) * 0.28 * lh; break;
    case "crane_up": fy += (0.5 - e) * 0.34 * lh; z *= 1.1 - 0.1 * e; break;
    case "orbit": fx += Math.sin((e - 0.5) * 2.2) * 0.14 * LW; rot += (e - 0.5) * 0.09; break;
    case "whip_pan": fx -= (p < 0.75 ? 0 : easeOut((p - 0.75) / 0.25) * 0.5) * LW * 0.5 - 0.18 * LW; break;
    case "handheld": fx += Math.sin(local * 5.1) * 7 + Math.sin(local * 11) * 3; fy += Math.cos(local * 4.3) * 6; rot += Math.sin(local * 3.3) * 0.006; break;
    default: break;
  }
  const hx = LW / (2 * z);
  const hy = lh / (2 * z);
  const cx = z >= 1 ? clamp(fx, hx, LW - hx) : LW / 2;
  const cy = z >= 1 ? clamp(fy, hy, lh - hy) : lh / 2;
  return { z, cx, cy, rot };
}

/* ---------------------------------- scene ---------------------------------- */

function horizonFor(s: GuideScene, lh: number): number {
  const base = { eye_level: 0.52, low: 0.66, high: 0.4, overhead: 0.26, dutch: 0.52 }[s.camera.angle];
  return lh * base;
}

function drawWorld(c: Ctx, s: GuideScene, local: number, lh: number, hud: boolean, backdrop: HTMLImageElement | null) {
  const h = horizonFor(s, lh);
  if (backdrop) {
    const ar = backdrop.naturalWidth / backdrop.naturalHeight;
    const dw = Math.max(LW, lh * ar);
    const dh = dw / ar;
    c.fillStyle = "#111";
    c.fillRect(-LW, -LW, LW * 3, LW * 3);
    c.drawImage(backdrop, (LW - dw) / 2, (lh - dh) / 2, dw, dh);
    c.fillStyle = "rgba(0,0,0,0.1)";
    c.fillRect(0, 0, LW, lh);
  } else BG[s.locationType](c, h, s.timeOfDay);
  if (!backdrop && s.timeOfDay === "night" && s.locationType !== "building_exterior" && s.locationType !== "street") {
    c.fillStyle = "rgba(10,14,40,0.35)";
    c.fillRect(-LW, -LW, LW * 3, LW * 3);
  }
  const p = clamp(local / s.durationSec, 0, 1);
  // props sit on the floor, behind people
  for (const pr of [...s.propIcons].sort((a, b) => a.y - b.y)) {
    const size = 90 * pr.size * (0.7 + (pr.y - 0.4) * 0.8);
    drawIcon(c, pr.icon, pr.x * LW, Math.max(pr.y * lh - size * 0.3, h * 0.4), size);
    if (hud && pr.label) {
      c.font = `600 ${15}px ${FONT}`;
      c.textAlign = "center";
      c.textBaseline = "middle";
      const w = c.measureText(pr.label).width + 12;
      const y = pr.y * lh - size * 0.3 + size / 2 + 14;
      rr(c, pr.x * LW - w / 2, y - 10, w, 20, 10);
      c.fillStyle = "rgba(255,255,255,0.88)";
      c.fill();
      c.fillStyle = INK;
      c.fillText(pr.label, pr.x * LW, y);
    }
  }
  if (hud) {
    // floor arrows showing where each actor walks
    for (const ch of s.characters) {
      if (ch.toX === null && ch.action !== "walk") continue;
      const tx = ch.toX ?? ch.x;
      const ty = ch.toY ?? ch.y;
      if (Math.abs(tx - ch.x) + Math.abs(ty - ch.y) < 0.03) continue;
      arrow(c, ch.x * LW, ch.y * lh + 8, tx * LW, ty * lh + 8, ACCENT, 6, true);
    }
  }
  const unit = Math.min(LW, lh);
  const order = [...s.characters].map((ch) => ({ ch, pos: actorPos(ch, p) })).sort((a, b) => a.pos.y - b.pos.y);
  for (const { ch, pos } of order) {
    const hgt = unit * 0.5 * (0.62 + (pos.y - 0.4) * 0.95);
    const walking = ch.toX !== null && p > 0 && p < 1;
    const facing: GuideCharacter = walking && Math.abs((ch.toX ?? ch.x) - ch.x) > 0.02 ? { ...ch, facing: (ch.toX ?? ch.x) > ch.x ? "right" : "left" } : ch;
    const eff: GuideCharacter = walking && ch.action !== "walk" ? { ...facing, action: "walk" } : facing;
    drawPerson(c, eff, pos.x * LW, pos.y * lh, hgt, local, hud);
  }
}

function arrow(c: Ctx, x1: number, y1: number, x2: number, y2: number, col: string, w: number, dashed = false) {
  const a = Math.atan2(y2 - y1, x2 - x1);
  c.save();
  c.strokeStyle = col;
  c.fillStyle = col;
  c.lineWidth = w;
  c.lineCap = "round";
  if (dashed) c.setLineDash([w * 2, w * 1.6]);
  c.beginPath();
  c.moveTo(x1, y1);
  c.lineTo(x2 - Math.cos(a) * w * 2, y2 - Math.sin(a) * w * 2);
  c.stroke();
  c.setLineDash([]);
  c.beginPath();
  c.moveTo(x2, y2);
  c.lineTo(x2 - Math.cos(a - 0.45) * w * 3.2, y2 - Math.sin(a - 0.45) * w * 3.2);
  c.lineTo(x2 - Math.cos(a + 0.45) * w * 3.2, y2 - Math.sin(a + 0.45) * w * 3.2);
  c.closePath();
  c.fill();
  c.restore();
}

/* --------------------------------- overlays -------------------------------- */

function drawOverlay(c: Ctx, o: GuideOverlay, local: number, lh: number) {
  const t = local - o.at;
  if (t < 0 || t > o.dur) return;
  const inT = easeOut(t / 0.35);
  const outT = clamp((o.dur - t) / 0.3, 0, 1);
  const a = Math.min(inT, outT);
  const fs = o.style === "title" ? 62 : o.style === "price" ? 84 : o.style === "cta" ? 50 : o.style === "callout" ? 40 : 42;
  c.save();
  c.globalAlpha = a;
  c.font = `800 ${fs}px ${FONT}`;
  c.textAlign = "center";
  c.textBaseline = "middle";
  const maxW = LW * 0.82;
  const lines = wrap(c, o.text, maxW);
  const lh2 = fs * 1.18;
  const tw = Math.min(maxW, Math.max(...lines.map((l) => c.measureText(l).width)));
  const bw = tw + fs * 0.9;
  const bh = lines.length * lh2 + fs * 0.5;
  const cx = LW / 2;
  const cy = o.position === "top" ? lh * 0.2 : o.position === "bottom" ? lh * 0.72 : lh * 0.42;
  const slide = (1 - inT) * 40 * (o.position === "bottom" ? 1 : -1);
  c.translate(0, slide);
  const pulse = o.style === "cta" ? 1 + Math.sin(t * 6) * 0.03 : o.style === "price" ? 0.9 + easeOut(t / 0.4) * 0.1 : 1;
  c.translate(cx, cy);
  c.scale(pulse, pulse);
  c.translate(-cx, -cy);
  if (o.style === "lower_third") {
    box(c, 0, cy - bh / 2, bw + 80, bh, "rgba(17,24,39,0.88)");
    box(c, 0, cy - bh / 2, 14, bh, ACCENT);
    c.textAlign = "left";
    c.fillStyle = "#fff";
    lines.forEach((l, i) => c.fillText(l, 40, cy - bh / 2 + fs * 0.25 + lh2 * (i + 0.5)));
  } else {
    const fill = o.style === "price" ? ACCENT : o.style === "cta" ? "#16a34a" : o.style === "callout" ? "#fde047" : o.style === "title" ? "rgba(17,24,39,0.82)" : "rgba(17,24,39,0.7)";
    box(c, cx - bw / 2, cy - bh / 2, bw, bh, fill, o.style === "title" ? 22 : Math.min(bh / 2, 36));
    c.fillStyle = o.style === "callout" ? INK : "#fff";
    lines.forEach((l, i) => c.fillText(l, cx, cy - bh / 2 + fs * 0.25 + lh2 * (i + 0.5)));
  }
  c.restore();
}

/** Subtitle chunk for the current moment: the dialogue is paced across the scene. */
export function subtitleAt(s: GuideScene, local: number): string {
  const words = s.dialogue.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "";
  const speak = Math.max(1, s.durationSec - 0.4);
  const prog = clamp((local - 0.2) / speak, 0, 0.9999);
  const per = 7;
  const chunks = Math.ceil(words.length / per);
  const ci = Math.min(chunks - 1, Math.floor(prog * chunks));
  return words.slice(ci * per, ci * per + per).join(" ");
}

function drawSubtitle(c: Ctx, text: string, lh: number) {
  if (!text) return;
  c.save();
  c.font = `700 40px ${FONT}`;
  c.textAlign = "center";
  c.textBaseline = "middle";
  const lines = wrap(c, text, LW * 0.84).slice(0, 3);
  const lhh = 50;
  const h = lines.length * lhh + 20;
  const y = lh - 70 - h;
  const w = Math.max(...lines.map((l) => c.measureText(l).width)) + 44;
  box(c, LW / 2 - w / 2, y, w, h, "rgba(0,0,0,0.72)", 16);
  c.fillStyle = "#fff";
  lines.forEach((l, i) => c.fillText(l, LW / 2, y + 10 + lhh * (i + 0.5)));
  c.restore();
}

/* ----------------------------------- HUD ----------------------------------- */

function chip(c: Ctx, text: string, x: number, y: number, fill: string, fg = "#fff", size = 22) {
  c.font = `700 ${size}px ${FONT}`;
  c.textAlign = "left";
  c.textBaseline = "middle";
  const w = c.measureText(text).width + 22;
  box(c, x, y, w, size + 14, fill, (size + 14) / 2);
  c.fillStyle = fg;
  c.fillText(text, x + 11, y + (size + 14) / 2 + 1);
  return w;
}

function moveArrows(c: Ctx, m: CameraMove, lh: number, local: number) {
  const cx = LW / 2;
  const cy = lh / 2;
  const iy = Math.max(190, lh * 0.2);
  const ph = (local * 0.9) % 1;
  c.save();
  c.strokeStyle = "rgba(255,255,255,0.95)";
  c.fillStyle = "rgba(255,255,255,0.95)";
  c.shadowColor = "rgba(0,0,0,0.5)";
  c.shadowBlur = 6;
  c.lineWidth = 7;
  c.lineCap = "round";
  const lin = (dx: number, dy: number) => {
    const len = 110;
    const off = (ph - 0.5) * 40;
    arrow(c, cx - (dx * len) / 2 + dx * off, iy - (dy * len) / 2 + dy * off, cx + (dx * len) / 2 + dx * off, iy + (dy * len) / 2 + dy * off, "rgba(255,255,255,0.95)", 7);
  };
  switch (m) {
    case "pan_left": case "track_left": lin(-1, 0); break;
    case "pan_right": case "track_right": lin(1, 0); break;
    case "tilt_up": case "crane_up": lin(0, -1); break;
    case "tilt_down": lin(0, 1); break;
    case "whip_pan": lin(1, 0); break;
    case "follow": lin(1, 0); break;
    case "push_in": case "pull_out": {
      const sgn = m === "push_in" ? -1 : 1;
      const base = 120 + ph * 36 * -sgn;
      for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as number[][]) {
        const x0 = cx + sx! * (base + 40);
        const y0 = cy + sy! * (base + 40) * (lh / LW);
        arrow(c, x0 + (sx! * -sgn * -1) * 0, y0, x0 + sx! * -1 * -sgn * 36, y0 + sy! * -1 * -sgn * 36 * (lh / LW), "rgba(255,255,255,0.95)", 6);
      }
      break;
    }
    case "orbit": c.beginPath(); c.arc(cx, iy, 46, ph * 6.28, ph * 6.28 + 4.4); c.stroke(); break;
    case "handheld": c.font = `800 26px ${FONT}`; c.textAlign = "center"; c.fillText("~ handheld ~", cx, iy); break;
    default: break;
  }
  c.restore();
}

const POS_VEC: Record<CameraPosition, [number, number]> = { front: [0, 1], front_left: [-0.7, 0.7], front_right: [0.7, 0.7], side_left: [-1, 0], side_right: [1, 0], behind: [0, -1] };

function drawMap(c: Ctx, s: GuideScene, local: number, lh: number, x: number, y: number, w: number, hh: number) {
  c.save();
  rr(c, x, y, w, hh, 14);
  c.fillStyle = "rgba(15,23,42,0.82)";
  c.fill();
  c.clip();
  // stage floor
  const pad = 10;
  const fx = x + pad;
  const fy = y + pad + 16;
  const fw = w - pad * 2;
  const fh = hh - pad * 2 - 16;
  box(c, fx, fy, fw, fh, "#e2e8f0", 6);
  c.fillStyle = "#475569";
  c.font = `700 12px ${FONT}`;
  c.textAlign = "left";
  c.textBaseline = "middle";
  c.fillText("PLAN VIEW", x + pad, y + 15);
  const p = clamp(local / s.durationSec, 0, 1);
  const e = ease(p);
  const mx = (nx: number) => fx + clamp(nx, -0.2, 1.2) * fw;
  const my = (ny: number) => fy + clamp((ny - 0.35) / 0.65, -0.25, 1.25) * fh;
  for (const pr of s.propIcons) box(c, mx(pr.x) - 7, my(pr.y) - 7, 14, 14, "#94a3b8", 3);
  let sx = 0;
  let sy = 0;
  const people = s.characters.length ? s.characters : [];
  for (const ch of people) {
    const a = actorPos(ch, p);
    sx += a.x;
    sy += a.y;
    if (ch.toX !== null) arrow(c, mx(ch.x), my(ch.y), mx(ch.toX), my(ch.toY ?? ch.y), "rgba(255,122,61,0.8)", 2, true);
    circle(c, mx(a.x), my(a.y), 8, SHIRT[ch.look % 8]!);
    c.strokeStyle = "#0f172a";
    c.lineWidth = 2;
    c.beginPath();
    c.arc(mx(a.x), my(a.y), 8, 0, 7);
    c.stroke();
  }
  const n = Math.max(1, people.length);
  const sub = people.length ? { x: sx / n, y: sy / n } : { x: s.camera.focusX ?? 0.5, y: s.camera.focusY ?? 0.65 };
  const vec = POS_VEC[s.camera.position];
  const baseD = { extreme_wide: 0.8, wide: 0.7, full: 0.58, medium: 0.46, medium_close: 0.38, close_up: 0.3, extreme_close_up: 0.24, over_shoulder: 0.34, pov: 0.14, insert: 0.26 }[s.camera.shot];
  const m = s.camera.move;
  let d = baseD;
  let ang = 0;
  let lat = 0;
  if (m === "push_in") d = baseD * (1.15 - 0.3 * e);
  if (m === "pull_out") d = baseD * (0.85 + 0.3 * e);
  if (m === "orbit") ang = (e - 0.5) * 1.3;
  if (m === "track_left") lat = (0.5 - e) * 0.4;
  if (m === "track_right") lat = (e - 0.5) * 0.4;
  if (m === "handheld") lat = Math.sin(local * 5) * 0.012;
  const vx = vec[0] * Math.cos(ang) - vec[1] * Math.sin(ang);
  const vy = vec[0] * Math.sin(ang) + vec[1] * Math.cos(ang);
  const px = -vy;
  const py = vx;
  const camX = sub.x + (vx * d * 0.9) + px * lat;
  const camY = sub.y + vy * d * 0.9 + py * lat;
  const camSx = mx(camX);
  const camSy = my(camY);
  // look direction
  let look = Math.atan2(my(sub.y) - camSy, mx(sub.x) - camSx);
  if (m === "pan_left") look -= (0.5 - e) * 0.9 * -1 * -1 + 0;
  if (m === "pan_right") look += (e - 0.5) * 0.9;
  if (m === "pan_left") look = Math.atan2(my(sub.y) - camSy, mx(sub.x) - camSx) - (e - 0.5) * 0.9;
  if (m === "whip_pan") look += (p > 0.75 ? 0.7 : 0);
  const fov = 0.55 / Math.max(0.8, SHOT_ZOOM[s.camera.shot]) + 0.18;
  // path arrow of the camera move
  if (m === "push_in" || m === "pull_out" || m === "track_left" || m === "track_right" || m === "orbit") {
    const e0 = 0;
    const e1 = 1;
    const at = (ee: number) => {
      let dd = baseD;
      let aa = 0;
      let ll = 0;
      if (m === "push_in") dd = baseD * (1.15 - 0.3 * ee);
      if (m === "pull_out") dd = baseD * (0.85 + 0.3 * ee);
      if (m === "orbit") aa = (ee - 0.5) * 1.3;
      if (m === "track_left") ll = (0.5 - ee) * 0.4;
      if (m === "track_right") ll = (ee - 0.5) * 0.4;
      const ax = vec[0] * Math.cos(aa) - vec[1] * Math.sin(aa);
      const ay = vec[0] * Math.sin(aa) + vec[1] * Math.cos(aa);
      return [mx(sub.x + ax * dd * 0.9 + -ay * ll), my(sub.y + ay * dd * 0.9 + ax * ll)] as const;
    };
    const a = at(e0);
    const b = at(e1);
    arrow(c, a[0], a[1], b[0], b[1], "#38bdf8", 2.5, true);
  }
  c.save();
  c.translate(camSx, camSy);
  c.rotate(look);
  c.fillStyle = "rgba(56,189,248,0.28)";
  c.beginPath();
  c.moveTo(0, 0);
  c.lineTo(fw * 0.5, -fw * 0.5 * Math.tan(fov));
  c.lineTo(fw * 0.5, fw * 0.5 * Math.tan(fov));
  c.closePath();
  c.fill();
  box(c, -8, -6, 16, 12, "#0ea5e9", 3);
  box(c, 6, -4, 7, 8, "#0369a1", 2);
  c.restore();
  c.restore();
}

function drawHud(c: Ctx, g: Guide, s: GuideScene, index: number, local: number, tStart: number, lh: number) {
  // viewfinder corners
  c.save();
  c.strokeStyle = "rgba(255,255,255,0.9)";
  c.lineWidth = 5;
  const m = 26;
  const L = 52;
  for (const [x, y, dx, dy] of [[m, m, 1, 1], [LW - m, m, -1, 1], [m, lh - m, 1, -1], [LW - m, lh - m, -1, -1]] as number[][]) {
    c.beginPath();
    c.moveTo(x! + dx! * L, y!);
    c.lineTo(x!, y!);
    c.lineTo(x!, y! + dy! * L);
    c.stroke();
  }
  c.strokeStyle = "rgba(255,255,255,0.18)";
  c.lineWidth = 2;
  for (const f of [1 / 3, 2 / 3]) {
    c.beginPath();
    c.moveTo(LW * f, 0);
    c.lineTo(LW * f, lh);
    c.moveTo(0, lh * f);
    c.lineTo(LW, lh * f);
    c.stroke();
  }
  c.restore();
  moveArrows(c, s.camera.move, lh, local);
  // top chips
  let x = 44;
  const y = 44;
  x += chip(c, `SCENE ${index + 1}/${g.scenes.length}`, x, y, ACCENT) + 8;
  x += chip(c, formatClock(tStart + local), x, y, "rgba(17,24,39,0.82)") + 8;
  if (Math.floor(local * 2) % 2 === 0) circle(c, LW - 62, y + 18, 9, "#ef4444");
  c.font = `800 20px ${FONT}`;
  c.fillStyle = "#fff";
  c.textAlign = "right";
  c.textBaseline = "middle";
  c.fillText("REC", LW - 80, y + 19);
  let x2 = 44;
  const y2 = y + 52;
  for (const t of [SHOT_LABEL[s.camera.shot], ANGLE_LABEL[s.camera.angle], MOVE_LABEL[s.camera.move]]) x2 += chip(c, t, x2, y2, "rgba(14,165,233,0.92)", "#fff", 19) + 6;
  // map
  const mw = LW * 0.27;
  const mh = Math.min(lh * 0.2, mw * 0.82);
  drawMap(c, s, local, lh, LW - mw - 30, 118, mw, mh);
  // actor note for the first seconds
  if (s.actorActions && local < Math.min(4.5, s.durationSec - 0.2)) {
    c.save();
    c.globalAlpha = Math.min(easeOut(local / 0.3), clamp((Math.min(4.5, s.durationSec - 0.2) - local) / 0.3, 0, 1));
    c.font = `600 22px ${FONT}`;
    c.textAlign = "left";
    c.textBaseline = "middle";
    const lines = wrap(c, `ACTOR: ${s.actorActions}`, LW * 0.5).slice(0, 3);
    const h = lines.length * 28 + 16;
    const yy = y2 + 62;
    box(c, 44, yy, LW * 0.5 + 24, h, "rgba(255,122,61,0.92)", 12);
    c.fillStyle = "#fff";
    lines.forEach((l, i) => c.fillText(l, 56, yy + 8 + 28 * (i + 0.5)));
    c.restore();
  }
}

/* ------------------------------ one scene frame ----------------------------- */

function drawScene(c: Ctx, g: Guide, index: number, local: number, tStart: number, lh: number, opts: RenderOpts, onLoad?: () => void) {
  const s = g.scenes[index]!;
  const cam = cameraAt(s, local, lh);
  curZoom = cam.z;
  c.save();
  c.beginPath();
  c.rect(0, 0, LW, lh);
  c.clip();
  c.translate(LW / 2, lh / 2);
  c.rotate(cam.rot);
  c.scale(cam.z, cam.z);
  c.translate(-cam.cx, -cam.cy);
  const bg = s.refImage && s.refMode === "background" ? cachedImage(s.refImage, onLoad) : null;
  drawWorld(c, s, local, lh, opts.hud, bg);
  c.restore();
  // reference inset
  const ins = s.refImage && s.refMode === "inset" ? cachedImage(s.refImage, onLoad) : null;
  if (ins) {
    const w = LW * 0.3;
    const h = w * (ins.naturalHeight / ins.naturalWidth);
    const x = 40;
    const y = lh - 70 - h - (opts.subtitles ? 170 : 0);
    c.save();
    c.shadowColor = "rgba(0,0,0,0.4)";
    c.shadowBlur = 14;
    box(c, x - 6, y - 6, w + 12, h + 12, "#fff", 10);
    c.restore();
    c.save();
    rr(c, x, y, w, h, 6);
    c.clip();
    c.drawImage(ins, x, y, w, h);
    c.restore();
    if (opts.hud) chip(c, "REFERENCE", x, y - 38, "rgba(17,24,39,0.85)", "#fff", 16);
  }
  for (const o of s.overlays) drawOverlay(c, o, local, lh);
  if (opts.hud) drawHud(c, g, s, index, local, tStart, lh);
  if (opts.subtitles) drawSubtitle(c, subtitleAt(s, local), lh);
}

/* ------------------------------- full frame -------------------------------- */

/** Draws the guide at `time` seconds on a canvas whose size matches the guide's aspect ratio. */
export function renderGuide(canvas: HTMLCanvasElement, g: Guide, time: number, opts: RenderOpts, onLoad?: () => void) {
  const c = canvas.getContext("2d");
  if (!c) return;
  const lh = (LW * canvas.height) / canvas.width;
  c.setTransform(canvas.width / LW, 0, 0, canvas.width / LW, 0, 0);
  c.clearRect(0, 0, LW, lh);
  const slots = guideTimeline(g);
  const { index, local } = sceneAt(g, time);
  const s = g.scenes[index]!;
  const next = g.scenes[index + 1];
  const tr = s.transition;
  const td = next && tr.type !== "cut" ? Math.min(tr.durationSec, s.durationSec * 0.5) : 0;
  const into = local - (s.durationSec - td);
  drawScene(c, g, index, local, slots[index]!.start, lh, opts, onLoad);
  if (next && td > 0 && into > 0) {
    const k = clamp(into / td, 0, 1);
    const e = ease(k);
    c.save();
    switch (tr.type) {
      case "fade": case "dissolve": c.globalAlpha = e; break;
      case "wipe_left": c.beginPath(); c.rect(LW * (1 - e), 0, LW * e, lh); c.clip(); break;
      case "wipe_right": c.beginPath(); c.rect(0, 0, LW * e, lh); c.clip(); break;
      case "slide_left": c.translate(LW * (1 - e), 0); break;
      case "slide_right": c.translate(-LW * (1 - e), 0); break;
      case "zoom": c.globalAlpha = e; c.translate(LW / 2, lh / 2); c.scale(lerp(1.5, 1, e), lerp(1.5, 1, e)); c.translate(-LW / 2, -lh / 2); break;
      case "whip": c.translate(LW * (1 - easeOut(k)), 0); c.globalAlpha = clamp(k * 2, 0, 1); break;
      default: break;
    }
    drawScene(c, g, index + 1, 0, slots[index + 1]!.start, lh, opts, onLoad);
    c.restore();
  }
}

/** Canvas size for a guide's aspect ratio (preview and export use the same pixels). */
export function canvasSize(g: Pick<Guide, "aspect">) {
  return ASPECT_SIZE[g.aspect];
}

/** The most representative moment of a scene, used for storyboard frames. */
export function sceneFrameTime(g: Guide, index: number): number {
  const slots = guideTimeline(g);
  return slots[index]!.start + Math.min(g.scenes[index]!.durationSec * 0.45, 2.4) + 0.02;
}

/** Storyboard frame (PNG data URL) for one scene. */
export function sceneFrameDataUrl(g: Guide, index: number, opts: RenderOpts, scale = 0.6, type: "image/png" | "image/jpeg" = "image/png"): string {
  const size = canvasSize(g);
  const cv = document.createElement("canvas");
  cv.width = Math.round(size.w * scale);
  cv.height = Math.round(size.h * scale);
  // keep the frame inside its own scene (no transition blend)
  const slots = guideTimeline(g);
  const t = Math.min(sceneFrameTime(g, index), slots[index]!.end - 0.35 - Math.min(g.scenes[index]!.transition.durationSec, 0.4));
  renderGuide(cv, g, Math.max(slots[index]!.start + 0.05, t), opts);
  return cv.toDataURL(type, 0.86);
}
