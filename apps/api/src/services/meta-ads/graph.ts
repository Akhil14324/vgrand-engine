import { graphBase } from "../social/oauth/meta.js";

/**
 * Marketing API calls. The token goes in the Authorization header, never the
 * URL, and is never logged. `endpoints.base` is overridable for a fake Meta.
 */
export const endpoints = { base: () => graphBase() };

export class AdsApiError extends Error {
  constructor(
    public auth: boolean,
    message: string,
  ) {
    super(message);
  }
}

/** No response: whether Meta applied a write is unknown. */
export class AdsNetworkError extends Error {}

type Json = Record<string, unknown>;

export async function adsCall(method: "GET" | "POST" | "DELETE", path: string, token: string, params: Record<string, unknown> = {}): Promise<Json> {
  const url = new URL(`${endpoints.base()}${path}`);
  const encoded = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) encoded.set(k, typeof v === "string" ? v : JSON.stringify(v));
  }
  if (method === "GET") url.search = encoded.toString();
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${token}` },
      body: method === "POST" ? encoded : undefined,
      signal: AbortSignal.timeout(60_000),
    });
  } catch (err) {
    throw new AdsNetworkError(`Could not reach Meta: ${err instanceof Error ? err.message : err}`);
  }
  const json = (await res.json().catch(() => ({}))) as Json;
  const error = json.error as { code?: number; message?: string; error_user_msg?: string } | undefined;
  if (!res.ok || error) {
    throw new AdsApiError(error?.code === 190, error?.error_user_msg ?? error?.message ?? `Meta answered ${res.status}`);
  }
  return json;
}

const MAX_PAGES = 20;

/** Follows cursors. Throws rather than return a partial list: the spending limit depends on seeing everything. */
export async function adsList(path: string, token: string, params: Record<string, unknown>): Promise<Json[]> {
  const out: Json[] = [];
  let after: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const json = await adsCall("GET", path, token, { limit: "200", ...params, after });
    out.push(...((json.data as Json[] | undefined) ?? []));
    const paging = json.paging as { next?: string; cursors?: { after?: string } } | undefined;
    if (!paging?.next) return out;
    after = paging.cursors?.after;
  }
  throw new AdsApiError(false, "This ad account has too many items to read safely");
}
