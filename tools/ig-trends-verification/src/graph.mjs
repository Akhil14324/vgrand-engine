/**
 * The only door to Meta. GET only, one host, a hard request cap, no redirects,
 * and nothing it returns or throws contains a URL, token or secret.
 */
export const GRAPH_HOST = "graph.facebook.com";
export const REQUEST_CAP = 15;

export function createRedactor() {
  const secrets = new Set();
  return {
    add(...values) {
      for (const v of values) if (typeof v === "string" && v.length >= 3) secrets.add(v);
    },
    clean(text) {
      let out = String(text ?? "");
      // Longest first, so a secret that contains another is removed whole.
      for (const s of [...secrets].sort((a, b) => b.length - a.length)) {
        out = out.replace(new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "[redacted]");
      }
      return out
        .replace(/https?:\/\/\S+/gi, "[url]")
        .replace(/@[a-z0-9._]{2,}/gi, "[handle]")
        .replace(/\b\d{5,}\b/g, "[id]")
        .replace(/[A-Za-z0-9_\-|]{30,}/g, "[redacted]")
        .slice(0, 200);
    },
  };
}

export function classify(status, error) {
  const code = typeof error?.code === "number" ? error.code : null;
  const msg = String(error?.message ?? "");
  if (code === 190) return "token_invalid";
  if (/user access token/i.test(msg)) return "needs_user_token";
  if ([4, 17, 32, 613, 80002].includes(code) || status === 429) return "rate_limited";
  if (/nonexisting field/i.test(msg)) return "unknown_field";
  if (/unknown path|unsupported (get )?request/i.test(msg) || code === 2500) return "unknown_path";
  if (code === 10 || code === 3 || (code >= 200 && code < 300) || /permission|public content access/i.test(msg)) return "permission";
  return "other";
}

export function createGraph({ version, token, redactor, fetchImpl = fetch, cap = REQUEST_CAP }) {
  let used = 0;
  let halted = null;
  const trail = [];

  /** `label` is what the report shows; it never carries ids, handles or query values. */
  async function get(label, path, params = {}, opts = {}) {
    const fail = (kind, message, status = null, code = null, subcode = null) => {
      trail.push({ label, method: "GET", status, ok: false, code, subcode, kind });
      return { ok: false, kind, status, code, subcode, message: redactor.clean(message), data: null };
    };
    if (halted) return { ok: false, kind: halted, status: null, code: null, subcode: null, message: "Not sent: stopped earlier.", data: null };
    if (used >= Math.min(cap, REQUEST_CAP)) return { ok: false, kind: "cap", status: null, code: null, subcode: null, message: "Not sent: request cap reached.", data: null };

    const v = opts.version ?? version;
    if (!/^v\d+\.\d+$/.test(v)) throw new Error("Graph version must look like v23.0");
    if (!path.startsWith("/") || path.startsWith("//") || path.includes("..")) throw new Error("Bad Graph path");
    const url = new URL(`https://${GRAPH_HOST}/${v}${path}`);
    if (url.host !== GRAPH_HOST) throw new Error("Refusing to call another host");
    for (const [k, val] of Object.entries(params)) url.searchParams.set(k, val);

    used += 1;
    let res;
    try {
      res = await fetchImpl(url, {
        method: "GET",
        redirect: "error",
        headers: { Authorization: `Bearer ${opts.bearer ?? token}` },
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      return fail("network", "Could not reach Meta.");
    }
    const json = await res.json().catch(() => null);
    if (!json || typeof json !== "object") return fail("other", `Unreadable response (HTTP ${res.status})`, res.status);
    if (!res.ok || json.error) {
      const e = json.error ?? {};
      const kind = classify(res.status, e);
      // Do not keep hammering with a dead token or against a rate limit.
      if (kind === "token_invalid" || kind === "rate_limited") halted = kind;
      return fail(kind, e.message ?? `HTTP ${res.status}`, res.status, e.code ?? null, e.error_subcode ?? null);
    }
    trail.push({ label, method: "GET", status: res.status, ok: true, code: null, subcode: null, kind: "ok" });
    return { ok: true, kind: "ok", status: res.status, code: null, subcode: null, message: null, data: json };
  }

  return { get, trail, used: () => used };
}
