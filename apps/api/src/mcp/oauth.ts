// OAuth 2.1 sign-in for Claude and ChatGPT: discovery, self-registration, the "Allow" page (the CatGPT email and
// password, checked by Supabase), tokens and revoke. Public clients with PKCE only.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import { createClient } from "@supabase/supabase-js";
import { prisma } from "@catgpt/db";
import { env } from "../env.js";

export const READ_SCOPE = "read";
export const WRITE_SCOPE = "write";
const ACCESS_SECONDS = 60 * 60;
const REFRESH_MS = 30 * 24 * 60 * 60 * 1000;
const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];
const APP_SCHEMES = ["cursor:", "vscode:", "vscode-insiders:"];

export const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
const newSecret = (prefix: string) => `${prefix}_${randomBytes(32).toString("base64url")}`;
const validChallenge = (c: unknown): c is string => typeof c === "string" && /^[A-Za-z0-9_-]{43}$/.test(c);

export function verifierMatches(verifier: unknown, challenge: string): boolean {
  if (typeof verifier !== "string" || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || !validChallenge(challenge)) return false;
  const made = createHash("sha256").update(verifier).digest("base64url");
  return timingSafeEqual(Buffer.from(made), Buffer.from(challenge));
}

export function validRedirect(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 600) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hash || url.username || url.password) return false;
  if (url.protocol === "https:") return true;
  if (url.protocol === "http:") return LOOPBACK.includes(url.hostname);
  return APP_SCHEMES.includes(url.protocol);
}

/** Exact match, except that an address on this computer may come back on another port (RFC 8252). */
export function redirectMatches(registered: string[], asked: string): boolean {
  if (!validRedirect(asked)) return false;
  return registered.some((r) => {
    if (r === asked) return true;
    const a = new URL(r);
    const b = new URL(asked);
    if (a.protocol !== "http:" || !LOOPBACK.includes(a.hostname)) return false;
    a.port = "";
    b.port = "";
    return a.href === b.href;
  });
}

const allowedEmails = () => (env.MCP_ALLOWED_EMAILS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
export const mayConnect = (email: string | undefined) => {
  const list = allowedEmails();
  return !!email && (list.includes("*") || list.includes(email.toLowerCase()));
};

/** { userId } for the right email and password, else null. The same check the web app's sign-in makes. */
export async function checkPassword(email: string, password: string): Promise<{ id: string; email: string } | null> {
  if (!env.SUPABASE_URL) return null;
  const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error || !data.user?.email) return null;
  return { id: data.user.id, email: data.user.email };
}

const esc = (v: unknown) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const shell = (body: string) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect to CatGPT</title>
<style>*{box-sizing:border-box}body{margin:0;padding:24px 16px;font-family:-apple-system,Segoe UI,Roboto,sans-serif}main{max-width:380px;margin:0 auto}h1{font-size:22px}p{font-size:14px;line-height:1.5}label{display:block;font-size:13px;font-weight:600;margin:12px 0 4px}input[type=email],input[type=password]{width:100%;padding:10px;font-size:16px;border:1px solid #ccc;border-radius:8px}.row{display:flex;gap:8px;margin-top:18px}button{flex:1;padding:11px;font-size:15px;font-weight:700;border-radius:8px;border:1px solid #ccc;cursor:pointer}button.go{background:#111;border-color:#111;color:#fff}.check{display:flex;gap:8px;align-items:flex-start}.err{color:#a3263b;font-weight:600}</style></head><body><main>${body}</main></body></html>`;

type Params = Record<string, string>;

function signInPage(params: Params, clientName: string, error?: string) {
  const hidden = Object.entries(params).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join("");
  return shell(`<h1>Connect to CatGPT</h1>
<p><strong>${esc(clientName)}</strong> asks to use your CatGPT account. Afterwards you go back to <strong>${esc(new URL(params.redirect_uri!).host || new URL(params.redirect_uri!).protocol)}</strong>. Continue only if you started this.</p>
${error ? `<p class="err" role="alert">${esc(error)}</p>` : ""}
<form method="post" action="/oauth/authorize">${hidden}
<label class="check"><input type="checkbox" name="allow_write" value="1" checked> Let it make changes: create, edit, delete, upload, schedule and publish posts as me</label>
<p>Untick to keep it read-only. Every change it makes is recorded.</p>
<label for="e">Email</label><input id="e" type="email" name="email" autocomplete="username" required>
<label for="p">Password</label><input id="p" type="password" name="password" autocomplete="current-password" required>
<div class="row"><button class="go" type="submit" name="action" value="allow">Allow</button><button type="submit" name="action" value="deny" formnovalidate>Cancel</button></div></form>`);
}

export async function oauthRoutes(app: FastifyInstance, opts: { base: string }) {
  const { base } = opts;
  const resource = `${base}/mcp`;
  const scopes = [READ_SCOPE, WRITE_SCOPE];
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 20_000 }, (_req, body, done) =>
    done(null, Object.fromEntries(new URLSearchParams(body as string))),
  );
  const limit = (max: number) => ({ config: { rateLimit: { max, timeWindow: "15 minutes" } } });
  const fail = (reply: FastifyReply, error: string, description: string, status = 400) =>
    reply.code(status).send({ error, error_description: description });

  const resourceMeta = { resource, authorization_servers: [base], scopes_supported: scopes, bearer_methods_supported: ["header"], resource_name: "CatGPT" };
  app.get("/.well-known/oauth-protected-resource", async () => resourceMeta);
  app.get("/.well-known/oauth-protected-resource/mcp", async () => resourceMeta);
  const serverMeta = {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: scopes,
    authorization_response_iss_parameter_supported: true,
  };
  app.get("/.well-known/oauth-authorization-server", async () => serverMeta);
  app.get("/.well-known/oauth-authorization-server/mcp", async () => serverMeta);

  app.post("/oauth/register", limit(30), async (req, reply) => {
    const b = (req.body ?? {}) as { redirect_uris?: unknown; client_name?: unknown };
    const uris = b.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 5 || !uris.every(validRedirect)) {
      return fail(reply, "invalid_redirect_uri", "Give 1 to 5 https, localhost or desktop-app redirect addresses.");
    }
    const name = String(b.client_name || "AI app").replace(/\p{Cc}/gu, " ").trim().slice(0, 80) || "AI app";
    // Registrations that never got connected are cleared after a day, so the table cannot just grow.
    await prisma.mcpClient.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 86_400_000) }, grants: { none: {} } } });
    const id = newSecret("app");
    await prisma.mcpClient.create({ data: { id, name, redirectUris: uris as string[] } });
    return reply.code(201).send({
      client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: name, redirect_uris: uris,
      grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", scope: scopes.join(" "),
    });
  });

  const page = (reply: FastifyReply, status: number, html: string) =>
    reply
      .code(status)
      .headers({
        "cache-control": "no-store",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
        "x-frame-options": "DENY",
      })
      .type("text/html; charset=utf-8")
      .send(html);

  const back = (reply: FastifyReply, p: Params, answer: Params) => {
    const url = new URL(p.redirect_uri!);
    for (const [k, v] of Object.entries({ ...answer, ...(p.state ? { state: p.state } : {}), iss: base })) url.searchParams.set(k, v);
    return reply.header("cache-control", "no-store").redirect(url.href, 302);
  };

  /** The request an app made, checked. Returns null when it has already been answered. */
  async function readRequest(reply: FastifyReply, source: unknown) {
    const p: Params = {};
    for (const k of ["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state", "resource", "scope"]) {
      const v = (source as Record<string, unknown> | undefined)?.[k];
      if (typeof v === "string" && v.length <= 1000) p[k] = v;
    }
    const client = p.client_id ? await prisma.mcpClient.findUnique({ where: { id: p.client_id } }) : null;
    if (!client || !p.redirect_uri || !redirectMatches(client.redirectUris, p.redirect_uri)) {
      page(reply, 400, shell("<h1>Connect to CatGPT</h1><p>This app could not be recognised. Remove the connector in your AI app and add it again.</p>"));
      return null;
    }
    const bad =
      (p.response_type !== "code" && "unsupported_response_type") ||
      ((p.code_challenge_method !== "S256" || !validChallenge(p.code_challenge)) && "invalid_request") ||
      (p.resource && ![resource, base].includes(p.resource.replace(/\/+$/, "")) && "invalid_target");
    if (bad) {
      back(reply, p, { error: bad });
      return null;
    }
    return { p, client };
  }

  app.get("/oauth/authorize", limit(100), async (req, reply) => {
    const ok = await readRequest(reply, req.query);
    if (!ok) return reply;
    return page(reply, 200, signInPage(ok.p, ok.client.name));
  });

  // Ten tries in 15 minutes from one address.
  app.post("/oauth/authorize", limit(10), async (req, reply) => {
    const origin = req.headers.origin;
    if (origin && origin !== base) return page(reply, 403, shell("<p>This sign-in did not come from CatGPT.</p>"));
    const body = (req.body ?? {}) as Record<string, string>;
    const ok = await readRequest(reply, body);
    if (!ok) return reply;
    if (body.action === "deny") return back(reply, ok.p, { error: "access_denied" });
    const user = await checkPassword(String(body.email ?? "").trim(), String(body.password ?? ""));
    if (!user) return page(reply, 401, signInPage(ok.p, ok.client.name, "Wrong email or password."));
    if (!mayConnect(user.email)) return page(reply, 401, signInPage(ok.p, ok.client.name, "The connector is not switched on for this account."));
    await prisma.user.upsert({ where: { id: user.id }, create: { id: user.id, email: user.email }, update: {} });
    const code = newSecret("code");
    await prisma.mcpCode.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    await prisma.mcpCode.create({
      data: {
        codeHash: sha256(code), clientId: ok.client.id, userId: user.id, redirectUri: ok.p.redirect_uri!,
        codeChallenge: ok.p.code_challenge!, scope: body.allow_write === "1" ? `${READ_SCOPE} ${WRITE_SCOPE}` : READ_SCOPE,
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    return back(reply, ok.p, { code });
  });

  const pair = () => ({ access: newSecret("cga"), refresh: newSecret("cgr") });
  const stored = (t: { access: string; refresh: string }) => ({
    accessHash: sha256(t.access), accessExpiresAt: new Date(Date.now() + ACCESS_SECONDS * 1000),
    refreshHash: sha256(t.refresh), refreshExpiresAt: new Date(Date.now() + REFRESH_MS),
  });
  const answer = (t: { access: string; refresh: string }, scope: string) => ({
    access_token: t.access, token_type: "Bearer", expires_in: ACCESS_SECONDS, refresh_token: t.refresh, scope,
  });

  app.post("/oauth/token", limit(300), async (req, reply) => {
    reply.header("cache-control", "no-store");
    const b = (req.body ?? {}) as Record<string, string>;
    const invalid = () => fail(reply, "invalid_grant", "The sign-in is no longer valid. Connect again.");
    if (b.grant_type === "authorization_code") {
      if (typeof b.code !== "string") return invalid();
      const codeHash = sha256(b.code);
      // Deleted on first use, right or wrong.
      const row = await prisma.mcpCode.delete({ where: { codeHash } }).catch(() => null);
      if (!row || row.expiresAt < new Date() || row.clientId !== b.client_id || row.redirectUri !== b.redirect_uri || !verifierMatches(b.code_verifier, row.codeChallenge)) {
        return invalid();
      }
      const t = pair();
      await prisma.mcpGrant.create({ data: { userId: row.userId, clientId: row.clientId, scope: row.scope, ...stored(t) } });
      return answer(t, row.scope);
    }
    if (b.grant_type === "refresh_token") {
      if (typeof b.refresh_token !== "string" || typeof b.client_id !== "string") return invalid();
      const old = sha256(b.refresh_token);
      const t = pair();
      const done = await prisma.mcpGrant.updateMany({
        where: { refreshHash: old, clientId: b.client_id, refreshExpiresAt: { gt: new Date() } },
        data: { ...stored(t), previousRefreshHash: old },
      });
      if (!done.count) {
        // A refresh token works once. Showing a used one again means it leaked, so the connection is removed.
        await prisma.mcpGrant.deleteMany({ where: { previousRefreshHash: old, clientId: b.client_id } });
        return invalid();
      }
      const grant = await prisma.mcpGrant.findUniqueOrThrow({ where: { refreshHash: sha256(t.refresh) } });
      return answer(t, grant.scope);
    }
    return fail(reply, "unsupported_grant_type", "Use authorization_code or refresh_token.");
  });

  app.post("/oauth/revoke", limit(100), async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, string>;
    if (typeof b.token === "string" && typeof b.client_id === "string") {
      const hash = sha256(b.token);
      await prisma.mcpGrant.deleteMany({ where: { clientId: b.client_id, OR: [{ accessHash: hash }, { refreshHash: hash }] } });
    }
    return reply.code(200).send({});
  });
}
