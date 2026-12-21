/**
 * Director view of the AI Shooting Director: a top-down floor plan (where the
 * camera, actors, props and lights stand) and a side view (camera height and
 * distance), drawn from exactly the same camera rig as the camera preview so
 * both stay in step while the video plays.
 */
import {
  WORLD_D_M, WORLD_W_M, actorPosAt, describeSetup, effectiveLights, guideLang, guideTimeline, labelsFor, LIGHT_HINT, LIGHT_SIDE_LABEL, lensMm, mx, my, rigAt, sceneAt,
  type Guide, type GuideCharacter, type GuideLight, type GuideScene, type LocationType,
} from "@catgpt/types";
import { ACCENT, FONT, LW, SHIRT, arrow, box, chip, circle, clamp, drawIcon, rr, wrap, type Ctx } from "./guide-draw";

export interface Rect { x: number; y: number; w: number; h: number }

const FLOOR: Record<LocationType, string> = {
  studio: "#e2e6ee", office: "#dccaa9", meeting_room: "#c9d0d8", living_room: "#e6cfab", kitchen: "#e4dac8", bedroom: "#dccdb4", building_exterior: "#cdd2da", house_exterior: "#aad49c",
  street: "#bcc2cb", outdoor: "#aad49c", store: "#e3dcd0", hospital: "#dbe8ec",
};
const INDOOR = new Set<LocationType>(["studio", "office", "meeting_room", "living_room", "kitchen", "bedroom", "store", "hospital"]);
const COAT: Record<string, string> = { doctor: "#f8fafc", nurse: "#5eead4", suit: "#334155", patient: "#93c5fd" };
const SET_Y0 = my(0.35);
const SET_Y1 = my(1);

/* ------------------------------ view transform ------------------------------ */

interface View { k: number; ox: number; oy: number }

/** One zoom/offset for the whole scene (so the plan does not jump while the camera moves). */
function viewOf(s: GuideScene, r: Rect, pad: number): View {
  const pts: [number, number][] = [[0, SET_Y0], [WORLD_W_M, SET_Y1]];
  for (const f of [0, 0.5, 1]) {
    const rig = rigAt(s, s.durationSec * f);
    pts.push([rig.cam.x, rig.cam.y], [rig.subject.x, rig.subject.y]);
    if (rig.path) pts.push([rig.path.x0, rig.path.y0], [rig.path.x1, rig.path.y1]);
    // the far end of the field of view
    pts.push([rig.cam.x + Math.cos(rig.look) * 1.2, rig.cam.y + Math.sin(rig.look) * 1.2]);
  }
  for (const ch of s.characters) for (const f of [0, 1]) {
    const a = actorPosAt(ch, f);
    pts.push([mx(a.x), my(a.y)]);
  }
  for (const l of effectiveLights(s)) pts.push([mx(l.x), my(l.y)]);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of pts) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  const m = 0.9;
  x0 -= m; x1 += m; y0 -= m; y1 += m;
  const k = Math.min((r.w - pad * 2) / (x1 - x0), (r.h - pad * 2) / (y1 - y0), 120);
  return { k, ox: r.x + (r.w - (x1 - x0) * k) / 2 - x0 * k, oy: r.y + (r.h - (y1 - y0) * k) / 2 - y0 * k };
}

/* ------------------------------- set decoration ------------------------------ */

function decor(c: Ctx, type: LocationType, P: (x: number, y: number) => [number, number], k: number) {
  const R = (x0: number, y0: number, x1: number, y1: number, fill: string, rad = 0, stroke?: string) => {
    const [a, b] = P(x0, y0);
    const [d, e] = P(x1, y1);
    box(c, a, b, d - a, e - b, fill, rad * k, stroke);
  };
  const C = (x: number, y: number, rad: number, fill: string) => {
    const [a, b] = P(x, y);
    circle(c, a, b, rad * k, fill);
  };
  const y0 = SET_Y0;
  switch (type) {
    case "studio": R(0.2, y0, 7.8, y0 + 0.12, "#94a3b8"); R(2.4, y0 + 0.12, 5.6, y0 + 0.5, "#cbd5e1", 0.1); break;
    case "office": R(5.2, y0 + 0.2, 7.6, y0 + 1.1, "#a9855c", 0.1); R(0.4, y0 + 0.15, 3.0, y0 + 0.55, "#8a6a49", 0.05); C(6.4, y0 + 1.7, 0.3, "#475569"); break;
    case "meeting_room": R(1.6, y0 + 1.1, 6.4, y0 + 2.5, "#8a6a49", 0.15); for (const x of [2.2, 3.6, 5, 6]) { C(x, y0 + 0.8, 0.22, "#475569"); C(x, y0 + 2.8, 0.22, "#475569"); } break;
    case "living_room": R(0.6, y0 + 0.2, 3.8, y0 + 1.2, "#6f8fb5", 0.25); R(1.4, y0 + 1.9, 4.4, y0 + 3.0, "#d6b38a", 0.1); R(5.6, y0 + 0.05, 7.6, y0 + 0.2, "#7dd3fc"); break;
    case "kitchen": R(0.4, y0 + 0.1, 6.4, y0 + 0.8, "#c9935c", 0.05); R(2, y0 + 2, 5, y0 + 2.8, "#e8e2d6", 0.1, "#94a3b8"); R(6.6, y0 + 0.1, 7.6, y0 + 1.1, "#cfd6dd", 0.05); break;
    case "bedroom": R(0.8, y0 + 0.2, 4.2, y0 + 2.6, "#8e9fd0", 0.2); R(0.8, y0 + 0.2, 4.2, y0 + 0.7, "#6b7aa8", 0.1); R(5.6, y0 + 0.05, 7.4, y0 + 0.2, "#7dd3fc"); R(4.4, y0 + 0.3, 5, y0 + 0.9, "#8a6a49", 0.05); break;
    case "hospital": R(0.5, y0 + 0.3, 3.5, y0 + 2.3, "#ffffff", 0.2, "#94a3b8"); R(0.5, y0 + 0.3, 3.5, y0 + 0.8, "#cfe3ea", 0.1); R(5.9, y0 + 0.25, 7.5, y0 + 0.95, "#263238", 0.1); R(4, y0 + 0.1, 5.4, y0 + 0.18, "#7ccbc0"); break;
    case "store": R(0.4, y0 + 0.1, 4.8, y0 + 0.55, "#b08968", 0.05); R(5.2, y0 + 1.2, 7.6, y0 + 2.1, "#8a6a49", 0.1); R(0.4, y0 + 1.6, 2.4, y0 + 2.0, "#b08968", 0.05); break;
    case "building_exterior": R(0.3, y0 + 0.05, 7.7, y0 + 1.5, "#b7c2d3", 0.1, "#64748b"); for (let i = 0; i < 9; i++) R(0.7 + i * 0.8, y0 + 0.3, 1.1 + i * 0.8, y0 + 0.55, "#fef3c7"); R(3.5, y0 + 1.5, 4.5, y0 + 4, "#d8cdb9"); C(1.2, y0 + 2.4, 0.5, "#3fa35a"); C(6.8, y0 + 2.2, 0.55, "#3fa35a"); break;
    case "house_exterior": R(2.2, y0 + 0.2, 5.8, y0 + 1.7, "#f1e4cf", 0.1, "#b5543a"); R(3.7, y0 + 1.7, 4.3, y0 + 4, "#d8cdb9"); C(1, y0 + 1.2, 0.55, "#3fa35a"); C(7, y0 + 1.5, 0.6, "#3fa35a"); break;
    case "street": R(0, y0 + 2, WORLD_W_M, y0 + 4.2, "#5b6470"); for (let i = 0; i < 8; i++) R(i + 0.2, y0 + 3.05, i + 0.7, y0 + 3.15, "#f3f4f6"); R(0.2, y0 + 0.1, 2.8, y0 + 1.6, "#d8c3a5", 0.05); R(5, y0 + 0.1, 7.8, y0 + 1.6, "#b9c6d6", 0.05); break;
    case "outdoor": C(1, y0 + 0.9, 0.7, "#3fa35a"); C(7, y0 + 0.7, 0.8, "#3fa35a"); C(6.2, y0 + 2.3, 0.45, "#3fa35a"); R(3.3, y0 + 0.2, 4.7, y0 + 4, "#e3d3b0"); break;
  }
}

/* -------------------------------- lighting gear ------------------------------ */

function drawLight(c: Ctx, l: GuideLight, P: (x: number, y: number) => [number, number], subject: [number, number], k: number, label: string | null) {
  const [x, y] = P(mx(l.x), my(l.y));
  const ang = Math.atan2(subject[1] - y, subject[0] - x);
  // the beam
  const reach = Math.hypot(subject[0] - x, subject[1] - y);
  const spread = l.type === "sun" ? 0.5 : l.type === "back" ? 0.3 : 0.38;
  c.save();
  c.translate(x, y);
  c.rotate(ang);
  const g = c.createLinearGradient(0, 0, reach, 0);
  g.addColorStop(0, "rgba(253,224,71,0.5)");
  g.addColorStop(1, "rgba(253,224,71,0.06)");
  c.fillStyle = g;
  c.beginPath();
  c.moveTo(0, 0);
  c.lineTo(reach, -Math.tan(spread) * reach * 0.8);
  c.lineTo(reach, Math.tan(spread) * reach * 0.8);
  c.closePath();
  c.fill();
  const u = Math.max(0.2 * k, 7);
  switch (l.type) {
    case "key": box(c, -u * 0.6, -u * 1.3, u * 0.7, u * 2.6, "#fde047", u * 0.15, "#92400e"); box(c, -u * 1.0, -u * 0.5, u * 0.5, u, "#374151"); break;
    case "fill": box(c, -u * 0.5, -u * 0.9, u * 0.55, u * 1.8, "#fef9c3", u * 0.15, "#92400e"); box(c, -u * 0.9, -u * 0.35, u * 0.4, u * 0.7, "#374151"); break;
    case "back": circle(c, 0, 0, u * 0.8, "#fbbf24"); circle(c, 0, 0, u * 0.35, "#fff7ed"); box(c, -u * 1.6, -u * 0.25, u * 0.8, u * 0.5, "#374151"); break;
    case "sun": {
      circle(c, 0, 0, u * 1.2, "#fde047");
      c.strokeStyle = "#fde047";
      c.lineWidth = Math.max(2, u * 0.18);
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2;
        c.beginPath();
        c.moveTo(Math.cos(a) * u * 1.5, Math.sin(a) * u * 1.5);
        c.lineTo(Math.cos(a) * u * 2.1, Math.sin(a) * u * 2.1);
        c.stroke();
      }
      break;
    }
    case "reflector": box(c, -u * 0.3, -u * 1.5, u * 0.45, u * 3, "#f1f5f9", u * 0.2, "#64748b"); break;
    case "practical": circle(c, 0, 0, u * 0.9, "rgba(253,230,138,0.45)"); circle(c, 0, 0, u * 0.5, "#fde68a"); break;
    case "ring": c.strokeStyle = "#fde047"; c.lineWidth = Math.max(3, u * 0.35); c.beginPath(); c.arc(0, 0, u * 0.9, 0, Math.PI * 2); c.stroke(); break;
  }
  c.restore();
  if (label) {
    c.save();
    c.font = `700 17px ${FONT}`;
    c.textAlign = "center";
    c.textBaseline = "middle";
    const w = c.measureText(label).width + 12;
    rr(c, x - w / 2, y + Math.max(0.35 * k, 13) + 2, w, 22, 11);
    c.fillStyle = "rgba(120,53,15,0.9)";
    c.fill();
    c.fillStyle = "#fef3c7";
    c.fillText(label, x, y + Math.max(0.35 * k, 13) + 14);
    c.restore();
  }
}

/* --------------------------------- top view ---------------------------------- */

/** Top-down floor plan at `local` seconds. `detail` adds labels and the distance readout. */
export function drawTopView(c: Ctx, g: Guide, s: GuideScene, local: number, r: Rect, detail: boolean) {
  const L = labelsFor(guideLang(g));
  const p = clamp(local / s.durationSec, 0, 1);
  const pad = detail ? 14 : 8;
  c.save();
  rr(c, r.x, r.y, r.w, r.h, detail ? 18 : 14);
  c.clip();
  c.fillStyle = detail ? "#111c30" : "rgba(15,23,42,0.86)";
  c.fillRect(r.x, r.y, r.w, r.h);
  const inner: Rect = { x: r.x, y: r.y + (detail ? 34 : 22), w: r.w, h: r.h - (detail ? 34 : 22) };
  const v = viewOf(s, inner, pad);
  const P = (X: number, Y: number): [number, number] => [v.ox + X * v.k, v.oy + Y * v.k];
  c.font = `800 ${detail ? 18 : 12}px ${FONT}`;
  c.fillStyle = "#94a3b8";
  c.textAlign = "left";
  c.textBaseline = "middle";
  c.fillText(L.ui.planView, r.x + 12, r.y + (detail ? 18 : 12));

  // the set
  const [fx0, fy0] = P(0, SET_Y0);
  const [fx1, fy1] = P(WORLD_W_M, SET_Y1);
  box(c, fx0, fy0, fx1 - fx0, fy1 - fy0, FLOOR[s.locationType]);
  // 1 m grid
  c.strokeStyle = "rgba(15,23,42,0.10)";
  c.lineWidth = 1;
  for (let X = 0; X <= WORLD_W_M; X++) { const [gx] = P(X, 0); c.beginPath(); c.moveTo(gx, fy0); c.lineTo(gx, fy1); c.stroke(); }
  for (let Y = Math.ceil(SET_Y0); Y <= SET_Y1; Y++) { const [, gy] = P(0, Y); c.beginPath(); c.moveTo(fx0, gy); c.lineTo(fx1, gy); c.stroke(); }
  decor(c, s.locationType, P, v.k);
  if (INDOOR.has(s.locationType)) {
    c.strokeStyle = "#64748b";
    c.lineWidth = Math.max(3, 0.12 * v.k);
    c.lineJoin = "round";
    c.beginPath();
    c.moveTo(fx0, fy1);
    c.lineTo(fx0, fy0);
    c.lineTo(fx1, fy0);
    c.lineTo(fx1, fy1);
    c.stroke();
  }
  // front edge of the stage: the open side where the camera works
  c.setLineDash([8, 6]);
  c.strokeStyle = "rgba(148,163,184,0.7)";
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(fx0, fy1);
  c.lineTo(fx1, fy1);
  c.stroke();
  c.setLineDash([]);
  if (detail) {
    c.font = `700 15px ${FONT}`;
    c.fillStyle = "rgba(148,163,184,0.95)";
    c.textAlign = "right";
    c.fillText(`${L.ui.audience} ▼`, fx1 - 6, Math.min(fy1 + 14, r.y + r.h - 12));
  }

  // props
  for (const [pi, pr] of s.propIcons.entries()) {
    const [px, py] = P(mx(pr.x), my(pr.y));
    const sz = clamp(0.9 * v.k * pr.size, 22, 52);
    circle(c, px, py, sz * 0.62, "rgba(255,255,255,0.8)");
    drawIcon(c, pr.icon, px, py, sz * 0.9);
    if (detail && pr.label) {
      c.font = `600 15px ${FONT}`;
      c.textAlign = "center";
      c.fillStyle = "#1f2937";
      c.fillText(pr.label.length > 18 ? pr.label.slice(0, 17) + "…" : pr.label, px, py + sz * 0.62 + 10 + (pi % 2) * 16);
    }
  }

  const rig = rigAt(s, local);
  const sub = P(rig.subject.x, rig.subject.y);
  // lights
  for (const l of effectiveLights(s)) drawLight(c, l, P, sub, v.k, detail ? L.light[l.type] : null);

  // actors and their walks
  for (const ch of s.characters) {
    const a = actorPosAt(ch, p);
    const [ax, ay] = P(mx(a.x), my(a.y));
    const [sx, sy] = P(mx(ch.x), my(ch.y));
    if (ch.toX !== null && (Math.abs((ch.toX ?? ch.x) - ch.x) > 0.02 || Math.abs((ch.toY ?? ch.y) - ch.y) > 0.02)) {
      const [tx, ty] = P(mx(ch.toX ?? ch.x), my(ch.toY ?? ch.y));
      arrow(c, sx, sy, tx, ty, ACCENT, detail ? 3.5 : 2, true);
    }
    drawActorDot(c, ch, ax, ay, Math.max(0.3 * v.k, detail ? 11 : 7), detail);
  }

  // subject cross-hair
  c.strokeStyle = "rgba(248,250,252,0.7)";
  c.lineWidth = 1.5;
  c.beginPath();
  c.moveTo(sub[0] - 9, sub[1]);
  c.lineTo(sub[0] + 9, sub[1]);
  c.moveTo(sub[0], sub[1] - 9);
  c.lineTo(sub[0], sub[1] + 9);
  c.stroke();

  // camera: field of view, move path, distance line, body
  const cam = P(rig.cam.x, rig.cam.y);
  const fovLen = rig.distanceM * v.k + 1.1 * v.k;
  c.save();
  c.translate(cam[0], cam[1]);
  c.rotate(rig.look);
  c.beginPath();
  c.moveTo(0, 0);
  c.lineTo(fovLen, -Math.tan(rig.half) * fovLen);
  c.lineTo(fovLen, Math.tan(rig.half) * fovLen);
  c.closePath();
  const fg = c.createLinearGradient(0, 0, fovLen, 0);
  fg.addColorStop(0, "rgba(56,189,248,0.42)");
  fg.addColorStop(1, "rgba(56,189,248,0.08)");
  c.fillStyle = fg;
  c.fill();
  c.strokeStyle = "rgba(56,189,248,0.85)";
  c.lineWidth = 1.5;
  c.stroke();
  c.restore();
  if (rig.path) {
    const [a0, b0] = P(rig.path.x0, rig.path.y0);
    const [a1, b1] = P(rig.path.x1, rig.path.y1);
    arrow(c, a0, b0, a1, b1, "#38bdf8", detail ? 4 : 2.5, true);
  }
  // distance
  c.setLineDash([5, 5]);
  c.strokeStyle = "rgba(226,232,240,0.85)";
  c.lineWidth = 1.5;
  c.beginPath();
  c.moveTo(cam[0], cam[1]);
  c.lineTo(sub[0], sub[1]);
  c.stroke();
  c.setLineDash([]);
  c.save();
  c.translate(cam[0], cam[1]);
  c.rotate(rig.look);
  const cs = Math.max(0.28 * v.k, detail ? 13 : 9);
  box(c, -cs * 0.9, -cs * 0.6, cs * 1.5, cs * 1.2, "#0ea5e9", cs * 0.2, "#082f49");
  box(c, cs * 0.55, -cs * 0.4, cs * 0.7, cs * 0.8, "#0369a1", cs * 0.15);
  circle(c, -cs * 0.4, -cs * 0.95, cs * 0.35, "#0284c7");
  c.restore();
  if (detail) {
    // beside the line, so it never covers the actor's name
    const mxp = (cam[0] + sub[0]) / 2 + Math.cos(rig.look + Math.PI / 2) * 30;
    const myp = (cam[1] + sub[1]) / 2 + Math.sin(rig.look + Math.PI / 2) * 30;
    const txt = `${rig.distanceM.toFixed(1)} ${L.ui.metre}`;
    c.font = `800 19px ${FONT}`;
    c.textAlign = "center";
    const w = c.measureText(txt).width + 16;
    rr(c, mxp - w / 2, myp - 13, w, 26, 13);
    c.fillStyle = "rgba(15,23,42,0.92)";
    c.fill();
    c.strokeStyle = "#e2e8f0";
    c.lineWidth = 1.5;
    c.stroke();
    c.fillStyle = "#f8fafc";
    c.fillText(txt, mxp, myp + 1);
    chip(c, L.ui.camera.toUpperCase(), clamp(cam[0] - 36, r.x + 6, r.x + r.w - 110), clamp(cam[1] + cs + 8, r.y + 40, r.y + r.h - 34), "#0284c7", "#fff", 15);
    // scale bar
    const bx = r.x + 14;
    const by = r.y + r.h - 16;
    c.strokeStyle = "#e2e8f0";
    c.lineWidth = 3;
    c.beginPath();
    c.moveTo(bx, by);
    c.lineTo(bx + v.k, by);
    c.moveTo(bx, by - 5);
    c.lineTo(bx, by + 5);
    c.moveTo(bx + v.k, by - 5);
    c.lineTo(bx + v.k, by + 5);
    c.stroke();
    c.font = `700 15px ${FONT}`;
    c.textAlign = "left";
    c.fillStyle = "#e2e8f0";
    c.fillText(`1 ${L.ui.metre}`, bx + v.k + 8, by);
  }
  c.restore();
}

function drawActorDot(c: Ctx, ch: GuideCharacter, x: number, y: number, rad: number, detail: boolean) {
  const col = COAT[ch.outfit] ?? SHIRT[ch.look % 8]!;
  c.save();
  c.translate(x, y);
  const face = ch.facing === "left" ? Math.PI : ch.facing === "right" ? 0 : Math.PI / 2;
  c.rotate(face);
  c.fillStyle = "#f8fafc";
  c.beginPath();
  c.moveTo(rad + rad * 0.7, 0);
  c.lineTo(rad * 0.7, -rad * 0.55);
  c.lineTo(rad * 0.7, rad * 0.55);
  c.closePath();
  c.fill();
  c.restore();
  circle(c, x, y, rad, col);
  c.strokeStyle = "#0f172a";
  c.lineWidth = 2.5;
  c.beginPath();
  c.arc(x, y, rad, 0, 7);
  c.stroke();
  circle(c, x, y - rad * 0.1, rad * 0.45, "#f1c9a5");
  if (detail && ch.name) {
    c.font = `700 16px ${FONT}`;
    c.textAlign = "center";
    c.textBaseline = "middle";
    const w = c.measureText(ch.name).width + 12;
    rr(c, x - w / 2, y + rad + 4, w, 22, 11);
    c.fillStyle = "rgba(15,23,42,0.88)";
    c.fill();
    c.fillStyle = "#fff";
    c.fillText(ch.name, x, y + rad + 16);
  }
}

/* --------------------------------- side view ---------------------------------- */

/** Side elevation: camera height, tilt and distance to the standing subject. */
export function drawSideView(c: Ctx, g: Guide, s: GuideScene, local: number, r: Rect) {
  const L = labelsFor(guideLang(g));
  const rig = rigAt(s, local);
  const d = rig.distanceM;
  const h = rig.heightM;
  c.save();
  rr(c, r.x, r.y, r.w, r.h, 18);
  c.clip();
  c.fillStyle = "#111c30";
  c.fillRect(r.x, r.y, r.w, r.h);
  c.font = `800 18px ${FONT}`;
  c.fillStyle = "#94a3b8";
  c.textAlign = "left";
  c.textBaseline = "middle";
  c.fillText(L.ui.sideView, r.x + 12, r.y + 18);
  const pad = 16;
  const worldW = d + 2.4;
  const worldH = Math.max(h, 1.9) + 0.7;
  const k = Math.min((r.w - pad * 2) / worldW, (r.h - 36 - 36 - pad) / worldH);
  const ground = r.y + r.h - 40;
  const camX = r.x + pad + 1.1 * k + Math.max(0, (r.w - pad * 2 - worldW * k) / 2);
  const subX = camX + d * k;
  // ground
  c.fillStyle = "#334155";
  c.fillRect(r.x, ground, r.w, r.y + r.h - ground);
  c.strokeStyle = "#64748b";
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(r.x, ground);
  c.lineTo(r.x + r.w, ground);
  c.stroke();
  // 1 m height ticks
  c.font = `600 13px ${FONT}`;
  c.fillStyle = "#64748b";
  for (let m = 1; m <= Math.floor(worldH); m++) {
    c.beginPath();
    c.moveTo(r.x + 6, ground - m * k);
    c.lineTo(r.x + 18, ground - m * k);
    c.stroke();
    c.fillText(`${m}`, r.x + 22, ground - m * k);
  }
  // subject, 1.7 m tall
  const sc = "#f1c9a5";
  const coat = s.characters[0] ? COAT[s.characters[0].outfit] ?? SHIRT[s.characters[0].look % 8]! : "#f59e0b";
  c.strokeStyle = "#1f2937";
  c.lineWidth = Math.max(4, 0.11 * k);
  c.lineCap = "round";
  c.beginPath();
  c.moveTo(subX - 0.09 * k, ground);
  c.lineTo(subX - 0.05 * k, ground - 0.85 * k);
  c.moveTo(subX + 0.09 * k, ground);
  c.lineTo(subX + 0.05 * k, ground - 0.85 * k);
  c.stroke();
  box(c, subX - 0.2 * k, ground - 1.5 * k, 0.4 * k, 0.7 * k, coat, 0.1 * k, "#0f172a");
  circle(c, subX, ground - 1.62 * k, 0.12 * k, sc);
  // eye line / chest target
  c.setLineDash([4, 5]);
  c.strokeStyle = "rgba(226,232,240,0.5)";
  c.lineWidth = 1.5;
  c.beginPath();
  c.moveTo(subX + 0.4 * k, ground - 1.2 * k);
  c.lineTo(subX + 0.9 * k, ground - 1.2 * k);
  c.stroke();
  c.setLineDash([]);
  // tripod
  const camY = ground - h * k;
  c.strokeStyle = "#94a3b8";
  c.lineWidth = Math.max(2.5, 0.05 * k);
  c.beginPath();
  c.moveTo(camX, camY + 0.12 * k);
  c.lineTo(camX - 0.4 * k, ground);
  c.moveTo(camX, camY + 0.12 * k);
  c.lineTo(camX + 0.4 * k, ground);
  c.moveTo(camX, camY + 0.12 * k);
  c.lineTo(camX + 0.05 * k, ground);
  c.stroke();
  // field of view (vertical half angle is narrower than the horizontal one)
  const vHalf = rig.half * 0.56;
  const len = (d + 0.9) * k;
  c.save();
  c.translate(camX, camY);
  c.rotate(rig.tilt);
  c.beginPath();
  c.moveTo(0, 0);
  c.lineTo(len, -Math.tan(vHalf) * len);
  c.lineTo(len, Math.tan(vHalf) * len);
  c.closePath();
  const fg = c.createLinearGradient(0, 0, len, 0);
  fg.addColorStop(0, "rgba(56,189,248,0.42)");
  fg.addColorStop(1, "rgba(56,189,248,0.07)");
  c.fillStyle = fg;
  c.fill();
  c.strokeStyle = "rgba(56,189,248,0.85)";
  c.lineWidth = 1.5;
  c.stroke();
  box(c, -0.18 * k, -0.1 * k, 0.34 * k, 0.2 * k, "#0ea5e9", 0.03 * k, "#082f49");
  box(c, 0.14 * k, -0.07 * k, 0.12 * k, 0.14 * k, "#0369a1", 0.02 * k);
  c.restore();
  // dimension: camera height
  const dimX = camX - 0.7 * k;
  c.strokeStyle = "#fde68a";
  c.fillStyle = "#fde68a";
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(dimX, ground);
  c.lineTo(dimX, camY);
  c.moveTo(dimX - 6, camY);
  c.lineTo(dimX + 6, camY);
  c.moveTo(dimX - 6, ground);
  c.lineTo(dimX + 6, ground);
  c.stroke();
  c.font = `800 19px ${FONT}`;
  c.textAlign = "right";
  c.fillText(`${h.toFixed(1)} ${L.ui.metre}`, dimX - 8, (camY + ground) / 2);
  // dimension: distance
  const dy = ground + 31;
  arrow(c, camX, dy, subX, dy, "#e2e8f0", 2.5);
  arrow(c, subX, dy, camX, dy, "#e2e8f0", 2.5);
  c.fillStyle = "#e2e8f0";
  c.textAlign = "center";
  c.font = `800 19px ${FONT}`;
  c.fillText(`${d.toFixed(1)} ${L.ui.metre}`, (camX + subX) / 2, ground + 13);
  c.restore();
}

/* ---------------------------------- full panel -------------------------------- */

function drawInfo(c: Ctx, g: Guide, s: GuideScene, r: Rect, local: number) {
  const lang = guideLang(g);
  const L = labelsFor(lang);
  const rig = rigAt(s, local);
  const setup = describeSetup(s, L, LIGHT_SIDE_LABEL[lang], LIGHT_HINT[lang]);
  c.save();
  rr(c, r.x, r.y, r.w, r.h, 18);
  c.clip();
  c.fillStyle = "#111c30";
  c.fillRect(r.x, r.y, r.w, r.h);
  let y = r.y + 14;
  const x0 = r.x + 14;
  const innerW = r.w - 28;
  let x = x0;
  const row = (items: string[], fill: string, size: number) => {
    x = x0;
    let rowH = size + 14;
    for (const t of items) {
      c.font = `700 ${size}px ${FONT}`;
      const w = c.measureText(t).width + 22;
      if (x + w > x0 + innerW && x > x0) { x = x0; y += rowH + 6; }
      chip(c, t, x, y, fill, "#fff", size);
      x += w + 6;
    }
    y += rowH + 8;
  };
  row([L.shot[s.camera.shot], L.angle[s.camera.angle], L.move[s.camera.move]], "rgba(14,165,233,0.95)", 21);
  row([`${L.ui.distance}: ${rig.distanceM.toFixed(1)} ${L.ui.metre}`, `${L.ui.height}: ${rig.heightM.toFixed(1)} ${L.ui.metre}`, `${L.ui.lens}: ${s.camera.lens || `${lensMm(s.camera.shot)}mm`}`], "#475569", 20);
  c.textAlign = "left";
  c.textBaseline = "middle";
  c.font = `800 17px ${FONT}`;
  c.fillStyle = "#fbbf24";
  c.fillText(L.ui.lights.toUpperCase(), x0, y + 8);
  y += 22;
  c.font = `600 20px ${FONT}`;
  c.fillStyle = "#f1f5f9";
  for (const t of setup.lights.slice(0, 3)) {
    for (const ln of wrap(c, `● ${t}`, innerW).slice(0, 2)) {
      if (y + 24 > r.y + r.h - 8) break;
      c.fillText(ln, x0, y + 11);
      y += 26;
    }
  }
  if (s.actorActions && y + 54 < r.y + r.h) {
    y += 4;
    c.font = `800 17px ${FONT}`;
    c.fillStyle = "#fb923c";
    c.fillText(L.ui.actorActions.toUpperCase(), x0, y + 8);
    y += 22;
    c.font = `600 20px ${FONT}`;
    c.fillStyle = "#f1f5f9";
    for (const ln of wrap(c, s.actorActions, innerW).slice(0, 4)) {
      if (y + 24 > r.y + r.h - 6) break;
      c.fillText(ln, x0, y + 11);
      y += 26;
    }
  }
  c.restore();
}

/** Which scene the director view shows at `time`: it switches to the next scene halfway through a transition. */
export function directorMoment(g: Guide, time: number): { index: number; local: number } {
  const { index, local } = sceneAt(g, time);
  const s = g.scenes[index]!;
  const next = g.scenes[index + 1];
  const td = next && s.transition.type !== "cut" ? Math.min(s.transition.durationSec, s.durationSec * 0.5) : 0;
  const into = local - (s.durationSec - td);
  if (next && td > 0 && into > td * 0.5) return { index: index + 1, local: 0 };
  return { index, local };
}

/** Draws the whole director panel for a canvas of any aspect ratio. */
export function renderDirector(canvas: HTMLCanvasElement, g: Guide, time: number) {
  const c = canvas.getContext("2d");
  if (!c) return;
  const lh = (LW * canvas.height) / canvas.width;
  c.setTransform(canvas.width / LW, 0, 0, canvas.width / LW, 0, 0);
  c.clearRect(0, 0, LW, lh);
  c.fillStyle = "#0b1220";
  c.fillRect(0, 0, LW, lh);
  const { index, local } = directorMoment(g, time);
  const s = g.scenes[index]!;
  const L = labelsFor(guideLang(g));
  const start = guideTimeline(g)[index]!.start;
  // header
  let hx = 18;
  hx += chip(c, L.ui.directorView, hx, 14, "#0ea5e9", "#fff", 22) + 8;
  hx += chip(c, `${L.ui.scene.toUpperCase()} ${index + 1}/${g.scenes.length}`, hx, 14, ACCENT, "#fff", 22) + 8;
  const clock = `${Math.floor((start + local) / 60)}:${String(Math.floor(start + local) % 60).padStart(2, "0")}`;
  chip(c, clock, hx, 14, "rgba(255,255,255,0.14)", "#fff", 22);
  const top = 64;
  const gap = 12;
  const m = 14;
  if (LW >= lh * 1.1) {
    // landscape: plan on the left, side view and notes stacked on the right
    const leftW = (LW - m * 2 - gap) * 0.58;
    drawTopView(c, g, s, local, { x: m, y: top, w: leftW, h: lh - top - m }, true);
    const rx = m + leftW + gap;
    const rw = LW - rx - m;
    const sideH = (lh - top - m - gap) * 0.42;
    drawSideView(c, g, s, local, { x: rx, y: top, w: rw, h: sideH });
    drawInfo(c, g, s, { x: rx, y: top + sideH + gap, w: rw, h: lh - top - m - sideH - gap }, local);
  } else {
    const avail = lh - top - m - gap * 2;
    const topH = avail * 0.52;
    const sideH = avail * 0.2;
    drawTopView(c, g, s, local, { x: m, y: top, w: LW - m * 2, h: topH }, true);
    drawSideView(c, g, s, local, { x: m, y: top + topH + gap, w: LW - m * 2, h: sideH });
    drawInfo(c, g, s, { x: m, y: top + topH + sideH + gap * 2, w: LW - m * 2, h: avail - topH - sideH }, local);
  }
}
