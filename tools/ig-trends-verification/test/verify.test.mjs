import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createCipheriv, randomBytes } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { runChecks } from "../src/checks.mjs";
import { decryptToken, loadAccount } from "../src/db.mjs";
import { classify, createGraph, createRedactor } from "../src/graph.mjs";
import { renderReport } from "../src/report.mjs";
import { parseArgs, prismaClientPath } from "../verify.mjs";
import { err, FAKE, mockMeta, SCOPES_PAGE } from "./mock-meta.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const run = (mock = {}, input = {}) => {
  const m = mockMeta(mock);
  return runChecks({ ...FAKE, fetchImpl: m.fetchImpl, ...input }).then((r) => ({ ...r, calls: m.calls }));
};
const statuses = (r) => Object.fromEntries(Object.entries(r.results).map(([k, v]) => [k, v.status]));
const refuse = () => err(10, "(#10) Application does not have permission for this action");

/** Rivals are left out here so a run with the hashtag test stays within the limit. */
const TAG = { hashtag: "ongole", rivals: [] };

test("all features pass when Meta answers everything", async () => {
  const r = await run();
  assert.deepEqual(statuses(r), { token: "pass", account: "pass", media: "pass", insights: "pass", discovery: "pass", views: "pass", hashtag: "not_run", audio: "pass" });
  assert.equal((await run({}, TAG)).results.hashtag.status, "pass");
});

test("only GET, only graph.facebook.com, no body, no redirects, under the cap", async () => {
  const r = await run();
  assert.ok(r.calls.length > 10 && r.calls.length <= 15);
  for (const c of r.calls) assert.deepEqual([c.method, c.host, c.hasBody, c.redirect], ["GET", "graph.facebook.com", false, "error"]);
});

test("the access token travels in the header, not the URL (except debug_token's input_token)", async () => {
  const r = await run();
  for (const c of r.calls) assert.equal(c.url.includes(FAKE.token), c.route === "debug");
});

test("no token, secret, id, handle, hashtag id or media URL reaches the report", async () => {
  const leak = () => err(100, `bad ${FAKE.token} ${FAKE.appSecret} ${FAKE.igUserId} @${FAKE.ownHandle} ${FAKE.rivals[0]} https://graph.facebook.com/x?access_token=abc`);
  for (const over of [{}, { profile: leak, discovery: leak, views: leak, audio: leak, hashtagSearch: leak }]) {
   for (const input of [{}, TAG]) {
    const r = await run({ over }, input);
    const text = renderReport(r, { mode: "offline", date: "2026-12-23" }) + JSON.stringify(r.results) + JSON.stringify(r.trail);
    for (const secret of [FAKE.token, FAKE.appSecret, FAKE.appId, FAKE.igUserId, FAKE.ownHandle, ...(input.rivals ?? FAKE.rivals), "17843800000000009", "99900011122233", "18000000000000001", "secret.m4a", "access_token="]) {
      assert.ok(!text.includes(secret), `leaked ${secret.slice(0, 6)}...`);
    }
   }
  }
});

test("own account is tested separately from media and insights", async () => {
  const r = await run({ over: { accountInsights: refuse, reelInsights: refuse } });
  assert.deepEqual([r.results.account.status, r.results.media.status, r.results.insights.status], ["pass", "pass", "fail"]);
});

test("missing permission is named", async () => {
  const r = await run({ scopes: SCOPES_PAGE, over: { accountInsights: refuse, reelInsights: refuse } });
  assert.deepEqual(r.results.insights.missingPermissions, ["instagram_manage_insights"]);
});

test("account insights working but Reel insights refused is partial", async () => {
  const r = await run({ over: { reelInsights: refuse } });
  assert.equal(r.results.insights.status, "partial");
});

test("one unreadable rival makes discovery partial", async () => {
  const over = { discovery: (url) => (url.searchParams.get("fields").includes(FAKE.rivals[1]) ? err(110, "Invalid user id") : [200, { business_discovery: { followers_count: 1, media: { data: [] } } }]) };
  const r = await run({ over });
  assert.equal(r.results.discovery.status, "partial");
  assert.equal(r.results.discovery.rivals[1].status, "fail");
});

test("a refused feature is asked only once", async () => {
  const r = await run({ over: { discovery: refuse, views: refuse, audio: refuse, topMedia: refuse, recentMedia: refuse } }, { hashtag: "ongole" });
  const count = (route) => r.calls.filter((c) => c.route === route).length;
  assert.deepEqual(["discovery", "views", "audio", "topMedia", "recentMedia"].map(count), [1, 0, 1, 1, 0]);
  assert.deepEqual([r.results.discovery.status, r.results.views.status, r.results.hashtag.status, r.results.audio.status], ["fail", "not_run", "fail", "fail"]);
});

test("never more than 15 requests, even when more are wanted or a higher cap is asked", async () => {
  const good = [200, { data: [{ audio_id: "99900011122233" }] }];
  const over = { audio: (url) => (url.pathname.startsWith("/v23.0") ? err(2500, "Unknown path components") : good) };
  const usual = await run({ over });
  assert.equal(usual.calls.length, 15);
  assert.equal(usual.results.audio.status, "pass");
  const more = await run({ over }, { hashtag: "ongole", cap: 100 });
  assert.equal(more.calls.length, 15);
});

test("no saved rivals: discovery and views are not run", async () => {
  const r = await run({}, { rivals: [] });
  assert.deepEqual([r.results.discovery.status, r.results.views.status], ["not_run", "not_run"]);
});

test("an invalid rival handle is never put into a request", async () => {
  const r = await run({}, { rivals: ["bad){id}", "rival_alpha"] });
  assert.ok(r.calls.every((c) => !decodeURIComponent(c.url).includes("bad)")));
});

test("view_count refused as a field fails views only, after one attempt", async () => {
  const r = await run({ over: { views: () => err(100, "(#100) Tried accessing nonexisting field (view_count)") } });
  assert.deepEqual([r.results.discovery.status, r.results.views.status], ["pass", "fail"]);
  assert.equal(r.calls.filter((c) => c.route === "views").length, 1);
});

test("Reels without view_count fail; some with it are partial", async () => {
  const reel = (v) => ({ media_product_type: "REELS", like_count: 1, ...(v ? { view_count: v } : {}) });
  const none = await run({ over: { views: () => [200, { business_discovery: { media: { data: [reel()] } } }] } });
  assert.equal(none.results.views.status, "fail");
  const some = await run({ over: { views: () => [200, { business_discovery: { media: { data: [reel(5), reel()] } } }] } });
  assert.equal(some.results.views.status, "partial");
  assert.equal(some.results.views.fields.view_count, "3/6");
});

test("hashtag: not run without a hashtag, and never searches when 30 slots are used", async () => {
  const none = await run();
  assert.equal(none.results.hashtag.status, "not_run");
  assert.ok(!none.calls.some((c) => c.route === "hashtagSearch"));
  const full = await run({ over: { recentHashtags: () => [200, { data: Array.from({ length: 30 }, (_, i) => ({ id: String(i) })) }] } }, TAG);
  assert.equal(full.results.hashtag.status, "inconclusive");
  assert.ok(!full.calls.some((c) => c.route === "hashtagSearch"));
});

test("hashtag refused for lack of Public Content Access fails", async () => {
  const r = await run({ over: { hashtagSearch: refuse } }, TAG);
  assert.equal(r.results.hashtag.status, "fail");
});

test("audio: a user-token requirement is inconclusive, not unsupported", async () => {
  const r = await run({ over: { audio: () => err(100, "A User access token is required") } });
  assert.equal(r.results.audio.status, "inconclusive");
  assert.match(r.results.audio.summary, /User access token/);
});

test("audio: unknown path retries once on the newer version", async () => {
  const good = [200, { data: [{ audio_id: "99900011122233", title: "t" }] }];
  const r = await run({ over: { audio: (url) => (url.pathname.startsWith("/v23.0") ? err(2500, "Unknown path components: /ig_audio") : good) } });
  assert.equal(r.results.audio.status, "pass");
  assert.equal(r.results.audio.version, "v26.0");
  assert.equal(r.calls.filter((c) => c.route === "audio").length, 3);
});

test("audio: an empty answer is inconclusive", async () => {
  const r = await run({ over: { audio: () => [200, { data: [] }] } });
  assert.equal(r.results.audio.status, "inconclusive");
});

test("an invalid token stops everything after debug_token", async () => {
  const r = await run({ over: { debug: () => [200, { data: { is_valid: false, type: "PAGE", scopes: [] } }] } });
  assert.equal(r.calls.length, 1);
  assert.equal(r.results.audio.status, "not_run");
});

test("error 190 or a rate limit stops further requests", async () => {
  for (const [code, message] of [[190, "Invalid OAuth access token"], [4, "Application request limit reached"]]) {
    const r = await run({ over: { profile: () => err(code, message) } });
    assert.equal(r.calls.length, 2);
    assert.equal(r.results.discovery.status, "inconclusive");
  }
});

test("request cap is enforced", async () => {
  const r = await run({}, { cap: 3 });
  assert.equal(r.calls.length, 3);
});

test("network failures and HTML answers are inconclusive and leak nothing", async () => {
  const boom = await runChecks({ ...FAKE, fetchImpl: async (url) => { throw new Error(`failed ${url}`); } });
  assert.equal(boom.results.account.status, "inconclusive");
  assert.ok(!JSON.stringify(boom.results).includes(FAKE.token));
  const html = await runChecks({ ...FAKE, fetchImpl: async () => new Response("<html>", { status: 502 }) });
  assert.equal(html.results.account.status, "inconclusive");
});

test("the client refuses other hosts, path tricks and odd versions", async () => {
  const g = createGraph({ version: "v23.0", token: "t", redactor: createRedactor(), fetchImpl: () => assert.fail("must not send") });
  for (const p of ["//evil.example/x", "https://evil.example", "/../x"]) await assert.rejects(g.get("x", p));
  await assert.rejects(g.get("x", "/me", {}, { version: "v1@evil.example" }));
});

test("error classification", () => {
  assert.equal(classify(400, { code: 190 }), "token_invalid");
  assert.equal(classify(403, { code: 200 }), "permission");
  assert.equal(classify(429, {}), "rate_limited");
  assert.equal(classify(500, { code: 1, message: "?" }), "other");
});

test("over real HTTP, the server only ever receives GET", async () => {
  const methods = [];
  const mock = mockMeta();
  const server = http.createServer(async (req, res) => {
    methods.push(req.method);
    const answer = await mock.fetchImpl(new URL(req.url, "https://graph.facebook.com"), { method: req.method, headers: { Authorization: req.headers.authorization } });
    res.writeHead(answer.status, { "Content-Type": "application/json" }).end(await answer.text());
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const local = (url, init) => fetch(`http://127.0.0.1:${server.address().port}${url.pathname}${url.search}`, init);
    const r = await runChecks({ ...FAKE, fetchImpl: local });
    assert.equal(r.results.audio.status, "pass");
    assert.ok(methods.length > 10 && methods.every((m) => m === "GET"));
  } finally {
    server.close();
  }
});

/* ---------------------------------- database ------------------------------- */

const KEY = "a".repeat(64);
function encrypt(plain) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", Buffer.from(KEY, "hex"), iv);
  const data = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return Buffer.from([iv, c.getAuthTag(), data].map((b) => b.toString("base64")).join(".")).toString("base64");
}
/** Answers like Prisma for the three reads; has no write methods, so any write would throw. */
function fakePrisma(accounts, setups) {
  const ops = [];
  const pick = (row, select) => Object.fromEntries(Object.keys(select).map((k) => [k, row[k]]));
  const tx = {
    $executeRawUnsafe: async (sql) => ops.push(sql),
    socialAccount: {
      findMany: async ({ where, select }) => {
        const names = where.handle.in.map((h) => h.toLowerCase());
        const rows = accounts.filter((a) => names.includes(a.handle.toLowerCase()));
        ops.push(`accounts:${rows.map((a) => a.id)}:${"accessTokenEnc" in select ? "with-token" : "no-token"}`);
        return rows.map((a) => pick(a, select));
      },
      findUnique: async ({ where, select }) => {
        ops.push(`token:${where.id}`);
        return pick(accounts.find((a) => a.id === where.id), select);
      },
    },
    instagramSetup: {
      findMany: async ({ where }) => {
        ops.push(`setups:${where.accountId.in}`);
        return setups.filter((s) => where.accountId.in.includes(s.accountId));
      },
    },
  };
  return { ops, $transaction: (fn) => fn(tx) };
}
const account = (over = {}) => ({ id: "a1", userId: "me", handle: "@My_Brand", status: "active", externalAccountId: "123", accessTokenEnc: encrypt("tok"), ...over });
const saved = (accountId, ...competitors) => ({ accountId, competitors });
const load = (prisma, handle = "my_brand") => loadAccount(prisma, { handle, keyHex: KEY });

test("database: read-only first, only the named account, one token read", async () => {
  const other = account({ id: "a2", userId: "someone", handle: "other_brand", externalAccountId: "456" });
  const p = fakePrisma([account(), other], [saved("a1", "x", "y"), saved("a2", "not_mine")]);
  assert.deepEqual(await load(p), { token: "tok", igUserId: "123", ownHandle: "my_brand", rivals: ["x", "y"] });
  assert.deepEqual(p.ops, ["SET TRANSACTION READ ONLY", "accounts:a1:no-token", "setups:a1", "token:a1"]);
});

test("database: two users with the same account stops before any token is read", async () => {
  const p = fakePrisma([account(), account({ id: "a2", userId: "someone" })], [saved("a1"), saved("a2")]);
  await assert.rejects(load(p), /Several users/);
  assert.ok(!p.ops.some((o) => o.startsWith("token:")));
});

test("database: unknown, unsaved, reconnect-needed and blank handles are refused", async () => {
  await assert.rejects(load(fakePrisma([account()], [saved("a1")]), "nobody"), /No saved/);
  await assert.rejects(load(fakePrisma([account()], [])), /No saved/);
  await assert.rejects(load(fakePrisma([account({ status: "reauth_required" })], [saved("a1")])), /reconnected/);
  const p = fakePrisma([account()], [saved("a1")]);
  await assert.rejects(loadAccount(p, { handle: null, keyHex: KEY }), /No saved/);
  assert.deepEqual(p.ops, []);
});

test("decryption matches the app's format and fails safely on a wrong key", () => {
  assert.equal(decryptToken(encrypt("hello"), KEY), "hello");
  assert.throws(() => decryptToken(encrypt("hello"), "b".repeat(64)), /could not be decrypted/);
});

test("the app's own encryption code is compatible", { skip: !existsSync(path.join(root, "..", "..", "apps")) }, () => {
  const src = readFileSync(path.join(root, "..", "..", "apps", "api", "src", "lib", "social-crypto.ts"), "utf8");
  assert.match(src, /aes-256-gcm/);
  assert.match(src, /\[iv, tag, ciphertext\]/);
});

test("the Prisma client needed for live mode can be found (not connected)", () => {
  assert.ok(prismaClientPath({}).includes("@prisma"));
});

/* --------------------------------- safety ---------------------------------- */

test("live mode needs both flags", () => {
  assert.throws(() => parseArgs([]));
  assert.throws(() => parseArgs(["--live"]), /read-production-db/);
  assert.throws(() => parseArgs(["--live", "--offline", "--read-production-db"]));
  assert.throws(() => parseArgs(["--live", "--read-production-db"]), /--account/);
  assert.throws(() => parseArgs(["--live", "--read-production-db", "--account", "me", "--hashtag", "x"]), /disabled/);
  assert.equal(parseArgs(["--live", "--read-production-db", "--account", "me"]).live, true);
});

test("live mode without environment variables stops before anything", async () => {
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
  await assert.rejects(promisify(execFile)(process.execPath, [path.join(root, "verify.mjs"), "--live", "--read-production-db", "--account", "me"], { env }), /DATABASE_URL is not set/);
});

test("source has no write verbs, write queries, token refresh or imports of app code", () => {
  const files = ["verify.mjs", ...readdirSync(path.join(root, "src")).map((f) => `src/${f}`)];
  for (const f of files) {
    const code = readFileSync(path.join(root, f), "utf8");
    assert.doesNotMatch(code, /method:\s*["'](POST|PUT|PATCH|DELETE)/i, f);
    assert.doesNotMatch(code, /\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(\{/, f);
    assert.doesNotMatch(code, /ensureFreshToken|fb_exchange_token|oauth\//, f);
    assert.doesNotMatch(code, /from ["'][^"']*apps\//, f);
  }
});
