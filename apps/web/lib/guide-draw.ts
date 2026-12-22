/**
 * Drawing primitives shared by the camera preview (guide-engine) and the director
 * view (guide-director): shapes, arrows, prop icons, people colours.
 */
import type { PropIcon } from "@catgpt/types";

export const ACCENT = "#ff7a3d";
export const INK = "#1f2937";
export const FONT = "'Inter', 'Noto Sans', 'Noto Sans Devanagari', 'Noto Sans Telugu', 'Nirmala UI', 'Gautami', 'Mandali', 'Noto Sans Tamil', system-ui, sans-serif";
export const LW = 1000;

export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
export const easeOut = (t: number) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);

export type Ctx = CanvasRenderingContext2D;

export function rr(c: Ctx, x: number, y: number, w: number, h: number, r: number) {
  const rad = Math.min(r, w / 2, h / 2);
  c.beginPath();
  c.moveTo(x + rad, y);
  c.arcTo(x + w, y, x + w, y + h, rad);
  c.arcTo(x + w, y + h, x, y + h, rad);
  c.arcTo(x, y + h, x, y, rad);
  c.arcTo(x, y, x + w, y, rad);
  c.closePath();
}
export function box(c: Ctx, x: number, y: number, w: number, h: number, fill: string, r = 0, stroke?: string) {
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
export function circle(c: Ctx, x: number, y: number, r: number, fill: string) {
  c.fillStyle = fill;
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fill();
}
export function poly(c: Ctx, pts: number[][], fill: string) {
  c.fillStyle = fill;
  c.beginPath();
  pts.forEach((p, i) => (i ? c.lineTo(p[0]!, p[1]!) : c.moveTo(p[0]!, p[1]!)));
  c.closePath();
  c.fill();
}
export function wrap(c: Ctx, text: string, maxW: number): string[] {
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

/* ---------------------------------- icons ---------------------------------- */

/** Draws a prop centred on (x, y), about `s` px tall. */
export function drawIcon(c: Ctx, icon: PropIcon, x: number, y: number, s: number) {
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
    case "medical": box(c, -40, -40, 80, 80, "#fff", 14, "#ef4444"); box(c, -9, -28, 18, 56, "#ef4444", 4); box(c, -28, -9, 56, 18, "#ef4444", 4); break;
    case "stethoscope": c.strokeStyle = "#374151"; c.lineWidth = 6; c.beginPath(); c.moveTo(-22, -44); c.quadraticCurveTo(-26, 4, 0, 6); c.quadraticCurveTo(26, 4, 22, -44); c.stroke(); c.beginPath(); c.moveTo(0, 6); c.lineTo(0, 24); c.stroke(); circle(c, 0, 34, 13, "#9ca3af"); circle(c, 0, 34, 6, "#374151"); circle(c, -22, -46, 5, "#374151"); circle(c, 22, -46, 5, "#374151"); break;
    case "monitor": box(c, -48, -38, 96, 64, "#1f2937", 8); box(c, -42, -32, 84, 52, "#052e1c", 4); c.strokeStyle = "#4ade80"; c.lineWidth = 4; c.beginPath(); c.moveTo(-38, -6); c.lineTo(-20, -6); c.lineTo(-12, -26); c.lineTo(-2, 10); c.lineTo(8, -6); c.lineTo(38, -6); c.stroke(); box(c, -6, 26, 12, 16, "#6b7280"); box(c, -26, 42, 52, 7, "#6b7280", 3); break;
    case "wheelchair": c.strokeStyle = "#374151"; c.lineWidth = 7; c.beginPath(); c.arc(0, 22, 26, 0, 7); c.stroke(); c.beginPath(); c.moveTo(-10, -42); c.lineTo(-10, 4); c.lineTo(30, 4); c.stroke(); box(c, -20, -50, 14, 24, "#3b82f6", 4); circle(c, 34, 36, 8, "#374151"); break;
    case "logo": circle(c, 0, 0, 44, ACCENT); c.fillStyle = "#fff"; c.font = `bold 44px ${FONT}`; c.textAlign = "center"; c.textBaseline = "middle"; c.fillText("B", 0, 3); break;
  }
  c.restore();
}

export const SKIN = ["#f1c9a5", "#e0ac85", "#c68863", "#8d5a3c", "#f6d5b8", "#b87a52", "#d9a07a", "#6f4a30"];
export const HAIR = ["#2b1d14", "#4a2f1d", "#111111", "#7a4b21", "#2b2b3a", "#5a3a2a", "#1a1a1a", "#8a5a2b"];
export const SHIRT = ["#ff7a3d", "#3b82f6", "#10b981", "#a855f7", "#ef4444", "#14b8a6", "#f59e0b", "#6366f1"];
export const PANTS = ["#374151", "#1e3a5f", "#4b3b2a", "#2f3e46", "#3f3f46", "#27374d", "#4a4036", "#1f2937"];

export function arrow(c: Ctx, x1: number, y1: number, x2: number, y2: number, col: string, w: number, dashed = false) {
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

export function chip(c: Ctx, text: string, x: number, y: number, fill: string, fg = "#fff", size = 22) {
  c.font = `700 ${size}px ${FONT}`;
  c.textAlign = "left";
  c.textBaseline = "middle";
  const w = c.measureText(text).width + 22;
  box(c, x, y, w, size + 14, fill, (size + 14) / 2);
  c.fillStyle = fg;
  c.fillText(text, x + 11, y + (size + 14) / 2 + 1);
  return w;
}
