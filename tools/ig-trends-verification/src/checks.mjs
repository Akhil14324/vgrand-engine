/**
 * The capability checks. Each one is independent: a failure in one never stops
 * the next (except a dead token or a rate limit, which halts all requests).
 * Results hold counts and field names only, never account data.
 */
import { createGraph, createRedactor } from "./graph.mjs";

export const RETRY_VERSION = "v26.0";
const USERNAME = /^[A-Za-z0-9._]{1,30}$/;
const MEDIA_FIELDS = "id,media_type,media_product_type,timestamp,like_count,comments_count";

export const FEATURES = {
  token: { title: "0. Token and granted permissions", permissions: [] },
  account: { title: "1. Own account information", permissions: ["instagram_basic", "pages_show_list", "pages_read_engagement"] },
  media: { title: "2a. Own media", permissions: ["instagram_basic", "pages_read_engagement"] },
  insights: { title: "2b. Own insights", permissions: ["instagram_basic", "instagram_manage_insights", "pages_read_engagement"] },
  discovery: { title: "3. Competitor Business Discovery", permissions: ["instagram_basic", "instagram_manage_insights", "pages_read_engagement"] },
  views: { title: "6. Competitor Reel views and engagement", permissions: ["instagram_basic", "instagram_manage_insights", "pages_read_engagement"] },
  hashtag: { title: "4. Hashtag search", permissions: ["instagram_basic", "Instagram Public Content Access (App Review feature)"] },
  audio: { title: "5. Trending audio", permissions: ["instagram_basic", "instagram_content_publish"] },
};

/** Refusals that would be identical if asked again: never repeat the request. */
const REFUSED = ["permission", "needs_user_token", "unknown_field", "unknown_path"];

/** pass | partial | fail | inconclusive | not_run */
const result = (status, summary, extra = {}) => ({ status, summary, ...extra });

const WHY = {
  permission: "Meta refused it for lack of permission or feature access.",
  needs_user_token: "Meta asks for a User access token; the app stores only Page tokens.",
  token_invalid: "Meta says the stored token is no longer valid.",
  rate_limited: "Meta rate limit reached; stopped sending requests.",
  unknown_path: "This API version does not recognise the endpoint.",
  unknown_field: "Meta does not expose this field here.",
  network: "Meta could not be reached.",
  cap: "The script's request cap was reached.",
  other: "Meta returned an error.",
};

function fromError(r) {
  const status = ["permission", "unknown_field", "unknown_path"].includes(r.kind) ? "fail" : "inconclusive";
  return result(status, WHY[r.kind] ?? WHY.other, { error: { kind: r.kind, http: r.status, code: r.code, subcode: r.subcode, message: r.message } });
}

const list = (r) => (Array.isArray(r.data?.data) ? r.data.data : []);
/** How many items actually carry each field. */
const coverage = (items, fields) => Object.fromEntries(fields.map((f) => [f, `${items.filter((i) => i[f] !== undefined && i[f] !== null).length}/${items.length}`]));

async function checkToken(g, ctx) {
  if (!ctx.appId || !ctx.appSecret) return result("not_run", "META_APP_ID / META_APP_SECRET not given.");
  const r = await g.get("/debug_token", "/debug_token", { input_token: ctx.token }, { bearer: `${ctx.appId}|${ctx.appSecret}` });
  if (!r.ok) return fromError(r);
  const d = r.data.data ?? {};
  // granular_scopes carry account ids: keep the names only.
  const scopes = [...new Set([...(d.scopes ?? []), ...(d.granular_scopes ?? []).map((s) => s.scope)])].filter((s) => /^[a-z_]{3,60}$/.test(s)).sort();
  const type = /^[A-Z_]{3,20}$/.test(d.type ?? "") ? d.type : "unknown";
  if (d.is_valid !== true) return result("fail", "The stored token is not valid.", { scopes, tokenType: type });
  return result("pass", `Valid ${type} token with ${scopes.length} permissions.`, { scopes, tokenType: type });
}

async function checkAccount(g, ctx) {
  const r = await g.get("/{ig-user-id}?fields=username,followers_count,media_count", `/${ctx.igUserId}`, { fields: "username,followers_count,media_count" });
  if (!r.ok) return fromError(r);
  const fields = coverage([r.data], ["username", "followers_count", "media_count"]);
  const missing = Object.entries(fields).filter(([, v]) => v === "0/1").map(([k]) => k);
  return result(missing.length ? "partial" : "pass", missing.length ? `Missing: ${missing.join(", ")}.` : "Profile and counts returned.", { fields });
}

async function checkMedia(g, ctx) {
  const r = await g.get("/{ig-user-id}/media", `/${ctx.igUserId}/media`, { fields: MEDIA_FIELDS, limit: "10" });
  if (!r.ok) return fromError(r);
  const items = list(r);
  const reel = items.find((m) => m.media_product_type === "REELS" && /^\d+$/.test(String(m.id)));
  ctx.reelId = reel ? String(reel.id) : null;
  if (ctx.reelId) ctx.redactor.add(ctx.reelId);
  if (!items.length) return result("inconclusive", "The account returned no posts.");
  return result("pass", `${items.length} posts returned.`, { fields: coverage(items, ["media_type", "media_product_type", "timestamp", "like_count", "comments_count"]) });
}

async function checkInsights(g, ctx) {
  const until = Math.floor(ctx.now() / 1000);
  const account = await g.get("/{ig-user-id}/insights (reach, 7 days)", `/${ctx.igUserId}/insights`, {
    metric: "reach", period: "day", metric_type: "total_value", since: String(until - 7 * 86400), until: String(until),
  });
  const parts = [["account reach", account]];
  if (ctx.reelId) {
    parts.push(["Reel metrics", await g.get("/{reel-id}/insights", `/${ctx.reelId}/insights`, { metric: "views,reach,likes,comments,shares,saved" })]);
  }
  const good = parts.filter(([, r]) => r.ok && list(r).length);
  const bad = parts.filter(([, r]) => !r.ok);
  const metrics = [...new Set(good.flatMap(([, r]) => list(r).map((m) => m.name)).filter((n) => /^[a-z_]{2,40}$/.test(n)))];
  if (!good.length) return bad.length ? fromError(bad[0][1]) : result("inconclusive", "No insight values returned.");
  const notes = [...bad.map(([n, r]) => `${n}: ${WHY[r.kind]}`), ...(ctx.reelId ? [] : ["Reel metrics not tested: no Reel found."])];
  return result(notes.length ? "partial" : "pass", notes.length ? notes.join(" ") : "Account and Reel insights returned.", { metrics });
}

async function discover(g, ctx, i, handle, mediaFields, label) {
  const fields = `business_discovery.username(${handle}){followers_count,media_count,media.limit(5){${mediaFields}}}`;
  return g.get(`/{ig-user-id}?fields=business_discovery ${label} (Rival ${i + 1})`, `/${ctx.igUserId}`, { fields });
}

async function checkDiscovery(g, ctx) {
  if (!ctx.rivals.length) return result("not_run", "No rival accounts are saved.");
  const rows = [];
  for (const [i, handle] of ctx.rivals.entries()) {
    const r = await discover(g, ctx, i, handle, "like_count,comments_count,media_product_type,timestamp", "basic");
    const bd = r.data?.business_discovery;
    if (r.ok && bd) {
      const media = bd.media?.data ?? [];
      rows.push({ rival: `Rival ${i + 1}`, status: "pass", followers: typeof bd.followers_count === "number", posts: media.length });
    } else {
      rows.push({ rival: `Rival ${i + 1}`, status: "fail", reason: r.ok ? "Nothing returned." : WHY[r.kind], error: r.ok ? null : r });
      if (REFUSED.includes(r.kind)) {
        ctx.discoveryRefused = true;
        break;
      }
    }
  }
  const good = rows.filter((r) => r.status === "pass");
  const rivals = rows.map(({ error, ...row }) => row);
  if (good.length === ctx.rivals.length) return result("pass", `All ${rows.length} rivals readable.`, { rivals });
  if (good.length) return result("partial", `${good.length} of ${ctx.rivals.length} rivals readable. A rival that is personal, private or misspelt cannot be read.`, { rivals });
  const first = rows.find((r) => r.error)?.error;
  return { ...(first ? fromError(first) : result("inconclusive", "No rival returned data.")), rivals };
}

async function checkViews(g, ctx) {
  if (!ctx.rivals.length) return result("not_run", "No rival accounts are saved.");
  if (ctx.discoveryRefused) return result("not_run", "Not sent: Meta already refused Business Discovery.");
  const reels = [];
  const errors = [];
  for (const [i, handle] of ctx.rivals.entries()) {
    const r = await discover(g, ctx, i, handle, "media_product_type,like_count,comments_count,view_count", "view_count");
    if (!r.ok) errors.push(r);
    else reels.push(...(r.data.business_discovery?.media?.data ?? []).filter((m) => m.media_product_type === "REELS"));
    if (REFUSED.includes(r.kind)) break; // the same answer for every rival
  }
  if (!reels.length) return errors.length ? fromError(errors[0]) : result("inconclusive", "No rival Reels in the sample.");
  const fields = coverage(reels, ["view_count", "like_count", "comments_count"]);
  const views = reels.filter((m) => typeof m.view_count === "number").length;
  if (views === 0) return result("fail", "Reels returned, but none carried view_count.", { fields });
  return result(views === reels.length ? "pass" : "partial", `view_count on ${views} of ${reels.length} rival Reels.`, { fields });
}

async function checkHashtag(g, ctx) {
  if (!ctx.hashtag) return result("not_run", "No --hashtag given (a lookup uses 1 of 30 weekly slots).");
  const who = { user_id: ctx.igUserId };
  const used = await g.get("/{ig-user-id}/recently_searched_hashtags", `/${ctx.igUserId}/recently_searched_hashtags`, { limit: "30" });
  const slotsUsed = used.ok ? list(used).length : null;
  if (slotsUsed >= 30) return result("inconclusive", "All 30 weekly hashtag slots are used; search not attempted.", { slotsUsed });
  const found = await g.get("/ig_hashtag_search", "/ig_hashtag_search", { ...who, q: ctx.hashtag });
  if (!found.ok) return { ...fromError(found), slotsUsed };
  const id = String(list(found)[0]?.id ?? "");
  if (!/^\d+$/.test(id)) return result("inconclusive", "The hashtag was not found.", { slotsUsed });
  ctx.redactor.add(id);
  const edges = {};
  const errors = [];
  for (const edge of ["top_media", "recent_media"]) {
    const r = await g.get(`/{hashtag-id}/${edge}`, `/${id}/${edge}`, { ...who, fields: "id,media_type,like_count,comments_count,timestamp,permalink", limit: "10" });
    if (r.ok) edges[edge] = { posts: list(r).length, fields: coverage(list(r), ["like_count", "comments_count", "timestamp", "permalink"]) };
    else {
      edges[edge] = { error: WHY[r.kind] };
      errors.push(r);
      if (REFUSED.includes(r.kind)) break;
    }
  }
  if (!Object.values(edges).some((e) => !e.error)) return { ...fromError(errors[0]), slotsUsed, edges };
  return result(errors.length ? "partial" : "pass", errors.length ? "Only one hashtag list could be read." : "Hashtag search and both lists returned.", { slotsUsed, edges });
}

async function checkAudio(g, ctx) {
  const types = {};
  const errors = [];
  let audioId = null;
  let versionUsed = ctx.version;
  for (const type of ["music", "original_sound"]) {
    const params = { audio_type: type, user_id: ctx.igUserId };
    let r = await g.get(`/ig_audio?audio_type=${type}`, "/ig_audio", params, { version: versionUsed });
    if (r.kind === "unknown_path" && versionUsed !== RETRY_VERSION) {
      versionUsed = RETRY_VERSION;
      r = await g.get(`/ig_audio?audio_type=${type} (retry ${RETRY_VERSION})`, "/ig_audio", params, { version: versionUsed });
    }
    if (r.ok) {
      const items = list(r).length ? list(r) : Array.isArray(r.data?.audio) ? r.data.audio : [];
      types[type] = { items: items.length, fields: coverage(items, ["title", "duration_in_ms", "display_artist", "ig_username"]) };
      const first = String(items[0]?.audio_id ?? "");
      if (!audioId && /^\d+$/.test(first)) audioId = first;
    } else {
      types[type] = { error: WHY[r.kind] };
      errors.push(r);
      if (REFUSED.includes(r.kind)) break;
    }
  }
  if (audioId) {
    ctx.redactor.add(audioId);
    const r = await g.get("/{audio-id}", `/${audioId}`, { user_id: ctx.igUserId }, { version: versionUsed });
    types.details = r.ok ? { returned: true } : { error: WHY[r.kind] };
  }
  const extra = { types, version: versionUsed };
  const returned = ["music", "original_sound"].filter((t) => types[t]?.items > 0);
  if (returned.length === 2) return result("pass", "Both lists returned audio offered to this account (not a global or regional chart).", extra);
  if (returned.length === 1) return result("partial", `Only ${returned[0]} returned audio.`, extra);
  if (errors.length) return { ...fromError(errors[0]), ...extra };
  return result("inconclusive", "Requests succeeded but returned no audio.", extra);
}

export async function runChecks(input) {
  const redactor = createRedactor();
  const rivals = (input.rivals ?? []).map((h) => String(h).replace(/^@/, "")).filter((h) => USERNAME.test(h)).slice(0, 3);
  const hashtag = String(input.hashtag ?? "").replace(/^#/, "");
  if (hashtag && !/^[\p{L}\p{N}_]{2,60}$/u.test(hashtag)) throw new Error("Hashtag may contain only letters, numbers and _");
  if (!/^\d+$/.test(String(input.igUserId ?? ""))) throw new Error("The stored Instagram user id is not numeric");
  if (!input.token) throw new Error("No token");
  redactor.add(input.token, input.appSecret, input.appId, input.igUserId, input.ownHandle, ...rivals);

  const version = input.version || "v23.0";
  const g = createGraph({ version, token: input.token, redactor, fetchImpl: input.fetchImpl, cap: input.cap });
  const ctx = { ...input, igUserId: String(input.igUserId), rivals, hashtag, version, redactor, now: input.now ?? Date.now, reelId: null };

  const checks = { token: checkToken, account: checkAccount, media: checkMedia, insights: checkInsights, discovery: checkDiscovery, views: checkViews, hashtag: checkHashtag, audio: checkAudio };
  const results = {};
  for (const [key, check] of Object.entries(checks)) {
    results[key] = await check(g, ctx);
    if (key === "token" && results.token.status === "fail") break;
  }
  for (const key of Object.keys(checks)) results[key] ??= result("not_run", "Skipped: the token is not usable.");

  // Which documented permissions were not in the granted list (only knowable if debug_token worked).
  const scopes = results.token.scopes;
  for (const [key, r] of Object.entries(results)) {
    r.missingPermissions = scopes && r.status !== "pass" ? FEATURES[key].permissions.filter((p) => /^[a-z_]+$/.test(p) && !scopes.includes(p)) : [];
  }
  return { results, trail: g.trail, requests: g.used(), version };
}
