/**
 * End-to-end through the real API and a real Postgres. Opt-in, like the other
 * integration tests, and only ever against a LOCAL throwaway database:
 *
 *   NOTIFY_IT=1 NOTIFY_IT_DATABASE_URL=postgresql://...@127.0.0.1:5544/postgres \
 *     pnpm --filter @catgpt/api exec vitest run src/services/notifications/notifications.it.test.ts
 *
 * Google is stood in for by a fetch stub: it checks the service account's
 * signature, hands out an access token and records each FCM message per device.
 */
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { importSPKI, jwtVerify, SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { NotificationPageDto, NotificationStreamEvent } from "@catgpt/types";

const RUN = process.env.NOTIFY_IT === "1";
const DB = process.env.NOTIFY_IT_DATABASE_URL ?? "";
if (RUN && !/@(127\.0\.0\.1|localhost)[:/]/.test(DB)) throw new Error("NOTIFY_IT_DATABASE_URL must be a local database");

const JWT_SECRET = "notification-it-secret-0000000000000000";
const ADMIN = "a".repeat(40);

interface Browser {
  token: string;
  received: Record<string, string>[];
  /** Status codes FCM answers with, consumed in order; then 200. */
  answers: number[];
}
const browsers = new Map<string, Browser>();

function newBrowser(): Browser {
  const b: Browser = { token: `${randomUUID()}:APA91b${randomUUID()}`, received: [], answers: [] };
  browsers.set(b.token, b);
  return b;
}

const subscription = (b: Browser) => ({ token: b.token });

async function until<T>(fn: () => Promise<T> | T, ok: (v: T) => boolean = Boolean, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`timed out; last value: ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
const settle = () => new Promise((r) => setTimeout(r, 600));

describe.skipIf(!RUN)("notifications end to end", () => {
  let app: FastifyInstance;
  let base: string;
  let prisma: (typeof import("@catgpt/db"))["prisma"];
  const emails: { to: string[]; subject: string }[] = [];
  const whatsapps: { to: string; type: string; text?: { body: string }; template?: { name: string } }[] = [];
  const alice = randomUUID();
  const bob = randomUUID();
  const tokens = new Map<string, string>();
  const realFetch = globalThis.fetch;

  const call = async <T = unknown>(user: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await realFetch(`${base}${path}`, {
      method,
      headers: {
        ...(user ? { authorization: `Bearer ${tokens.get(user)}` } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
  };
  const inbox = async (user: string, query = "") => (await call<NotificationPageDto>(user, "GET", `/notifications${query}`)).body;
  const ofType = async (user: string, type: string) => (await inbox(user, "?limit=50")).items.filter((n) => n.type === type);

  /** Opens the live stream the way the web app does. */
  async function openStream(user: string) {
    const abort = new AbortController();
    const res = await realFetch(`${base}/notifications/stream`, { headers: { authorization: `Bearer ${tokens.get(user)}` }, signal: abort.signal });
    expect(res.status).toBe(200);
    const events: NotificationStreamEvent[] = [];
    const reader = res.body!.getReader();
    void (async () => {
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buf += Buffer.from(value).toString();
        const frames = buf.split("\n\n");
        buf = frames.pop()!;
        for (const f of frames) if (f.startsWith("data: ")) events.push(JSON.parse(f.slice(6)));
      }
    })().catch(() => {});
    await until(() => events.length);
    return { events, close: () => abort.abort() };
  }

  async function makeImageTurn(userId: string, status: string, prompt: string) {
    const conversation = await prisma.conversation.create({ data: { userId, title: prompt } });
    return prisma.generation.create({
      data: { userId, conversationId: conversation.id, kind: "image", prompt, finalPrompt: prompt, provider: "openai", status },
    });
  }

  beforeAll(async () => {
    const keys = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    Object.assign(process.env, {
      DATABASE_URL: DB,
      SUPABASE_JWT_SECRET: JWT_SECRET,
      FIREBASE_SERVICE_ACCOUNT: JSON.stringify({
        project_id: "catgpt-it",
        client_email: "sender@catgpt-it.iam.gserviceaccount.com",
        private_key: keys.privateKey,
      }),
      FIREBASE_API_KEY: "test-web-api-key",
      FIREBASE_APP_ID: "1:123456:web:abc123",
      FIREBASE_MESSAGING_SENDER_ID: "123456",
      FIREBASE_VAPID_PUBLIC_KEY: "B".repeat(87),
      NOTIFY_ADMIN_TOKEN: ADMIN,
      RESEND_API_KEY: "re_test_not_real",
      EMAIL_FROM: "CatGPT <notify@catgpt.test>",
      OPENAI_API_KEY: "",
      SOCIAL_TOKEN_KEY: "b".repeat(64),
      ADMIN_EMAILS: "operator@catgpt.test",
    });

    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith("https://api.resend.com/")) {
        emails.push(JSON.parse(String(init!.body)));
        return new Response("{}", { status: 200 });
      }
      if (url.startsWith("https://graph.facebook.com/")) {
        whatsapps.push(JSON.parse(String(init!.body)));
        return new Response(JSON.stringify({ messages: [{ id: `wamid.${randomUUID()}` }] }), { status: 200 });
      }
      if (url === "https://oauth2.googleapis.com/token") {
        const assertion = new URLSearchParams(String(init!.body)).get("assertion")!;
        await jwtVerify(assertion, await importSPKI(keys.publicKey, "RS256"), { audience: url });
        return new Response(JSON.stringify({ access_token: "it-access-token", expires_in: 3600 }));
      }
      if (url !== "https://fcm.googleapis.com/v1/projects/catgpt-it/messages:send") return realFetch(input, init);
      expect((init!.headers as Record<string, string>).Authorization).toBe("Bearer it-access-token");
      const { message } = JSON.parse(String(init!.body)) as { message: { token: string; data: Record<string, string> } };
      const b = browsers.get(message.token);
      const answer = b ? b.answers.shift() : 404;
      if (answer) return new Response("{}", { status: answer });
      b!.received.push(message.data);
      return new Response(JSON.stringify({ name: "projects/catgpt-it/messages/1" }));
    });

    ({ prisma } = await import("@catgpt/db"));
    const { buildApp } = await import("../../app.js");
    app = await buildApp();
    base = await app.listen({ port: 0, host: "127.0.0.1" });
    for (const [id, name] of [[alice, "alice"], [bob, "bob"]] as const) {
      const email = `${name}-${id.slice(0, 8)}@catgpt.test`;
      tokens.set(id, await new SignJWT({ email, user_metadata: { name } }).setProtectedHeader({ alg: "HS256" }).setSubject(id).setAudience("authenticated").setExpirationTime("1h").sign(new TextEncoder().encode(JWT_SECRET)));
      expect((await call(id, "GET", "/notifications/unread-count")).status).toBe(200);
    }
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllGlobals();
    await prisma?.user.deleteMany({ where: { id: { in: [alice, bob] } } });
    await app?.close();
    await prisma?.$disconnect();
  });

  const laptop = RUN ? newBrowser() : (null as unknown as Browser);
  const phone = RUN ? newBrowser() : (null as unknown as Browser);
  const bobsPhone = RUN ? newBrowser() : (null as unknown as Browser);

  it("refuses every endpoint without a signed-in user", async () => {
    for (const [method, path] of [
      ["GET", "/notifications"],
      ["GET", "/notifications/unread-count"],
      ["GET", "/notifications/stream"],
      ["POST", "/notifications/read-all"],
      ["DELETE", "/notifications"],
      ["GET", "/notifications/preferences"],
      ["GET", "/notifications/devices"],
    ] as const) {
      expect((await call(null, method, path)).status, path).toBe(401);
    }
  });

  it("registers devices and rejects anything that is not a registration token", async () => {
    expect((await call(alice, "POST", "/notifications/devices", subscription(laptop))).status).toBe(201);
    expect((await call(alice, "POST", "/notifications/devices", subscription(phone))).status).toBe(201);
    expect((await call(bob, "POST", "/notifications/devices", subscription(bobsPhone))).status).toBe(201);
    const evil = { token: "https://127.0.0.1/steal-something" };
    expect((await call(alice, "POST", "/notifications/devices", evil)).status).toBe(400);
    expect((await call<{ items: unknown[] }>(alice, "GET", "/notifications/devices")).body.items).toHaveLength(2);
    // The second device raised a security alert.
    expect(await ofType(alice, "security.device_added")).toHaveLength(1);
    await settle();
  });

  it("delivers a finished AI task live and to every device, once", async () => {
    const mine = await openStream(alice);
    const theirs = await openStream(bob);
    const turn = await makeImageTurn(alice, "completed", "a cat chef");
    const { publishGenerationEvent } = await import("../events.js");
    publishGenerationEvent({ generationId: turn.id, status: "completed" });
    publishGenerationEvent({ generationId: turn.id, status: "completed" });

    const created = await until(() => mine.events.find((e) => e.kind === "created" && e.notification.type === "generation.completed"));
    if (created?.kind !== "created") throw new Error("no event");
    expect(created.notification.url).toBe(`/?chat=${turn.conversationId}`);
    await until(() => [laptop, phone].every((b) => b.received.some((p) => p.id === created.notification.id)));
    await settle();
    expect(await ofType(alice, "generation.completed")).toHaveLength(1);
    expect(laptop.received.filter((p) => p.id === created.notification.id)).toHaveLength(1);
    expect(laptop.received.at(-1)).toMatchObject({ title: "Your image is ready", url: `/?chat=${turn.conversationId}`, silent: "false" });
    // Nothing leaked to the other account, on any channel.
    expect(theirs.events.filter((e) => e.kind === "created")).toHaveLength(0);
    expect(bobsPhone.received).toHaveLength(0);
    expect((await inbox(bob)).items).toHaveLength(0);
    mine.close();
    theirs.close();
  });

  it("notifies when the real generation worker fails a job", async () => {
    const turn = await makeImageTurn(alice, "pending", "this render cannot work without a key");
    const { runGeneration } = await import("../generation-worker.js");
    await runGeneration(turn.id).catch(() => {});
    const [failed] = await until(() => ofType(alice, "generation.failed"), (l) => l.length === 1, 20_000);
    expect(failed).toMatchObject({ category: "failures", url: `/?chat=${turn.conversationId}` });
  }, 30_000);

  it("keeps unread counts right through read, read-all, delete and clear", async () => {
    const before = await inbox(alice);
    expect(before.unread).toBe(before.items.filter((n) => !n.read).length);
    const [first, second] = before.items;
    const live = await openStream(alice);

    expect((await call<{ unread: number }>(alice, "POST", `/notifications/${first!.id}/read`)).body.unread).toBe(before.unread - 1);
    expect((await call<{ unread: number }>(alice, "POST", `/notifications/${first!.id}/read`)).body.unread).toBe(before.unread - 1);
    // Other tabs and devices hear about it.
    await until(() => live.events.find((e) => e.kind === "changed" && e.unread === before.unread - 1));
    expect((await inbox(alice, "?unread=true")).items.map((n) => n.id)).not.toContain(first!.id);

    // Another account can neither read nor delete it.
    expect((await call(bob, "POST", `/notifications/${second!.id}/read`)).status).toBe(404);
    expect((await call(bob, "DELETE", `/notifications/${second!.id}`)).status).toBe(404);
    expect((await call(bob, "POST", "/notifications/read-all")).status).toBe(200);
    expect((await inbox(alice)).unread).toBe(before.unread - 1);
    expect((await inbox(bob, `?cursor=${second!.id}`)).items).toHaveLength(0);

    expect((await call<{ unread: number }>(alice, "POST", "/notifications/read-all")).body.unread).toBe(0);
    expect((await call(alice, "DELETE", `/notifications/${second!.id}`)).status).toBe(200);
    expect((await inbox(alice)).items.map((n) => n.id)).not.toContain(second!.id);
    await call(alice, "DELETE", "/notifications");
    expect(await inbox(alice)).toMatchObject({ items: [], unread: 0 });
    live.close();
  });

  it("pages through history without gaps or repeats", async () => {
    const { notify } = await import("./service.js");
    for (let i = 0; i < 7; i++) {
      await notify({ userId: alice, category: "ai_results", type: "test.page", title: `n${i}`, body: "x", module: "test", url: "/" });
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: NotificationPageDto = await inbox(alice, `?limit=3${cursor ? `&cursor=${cursor}` : ""}`);
      seen.push(...page.items.map((n) => n.title));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(["n6", "n5", "n4", "n3", "n2", "n1", "n0"]);
    await settle();
  });

  const send = async (title: string, userId = alice) => {
    const { notify } = await import("./service.js");
    return notify({ userId, category: "failures", type: "test.push", title, body: "x", module: "test", url: "/library" });
  };
  const deliveries = (notificationId: string) => prisma.notificationDelivery.findMany({ where: { notificationId }, orderBy: { target: "asc" } });

  it("retries a temporary push failure and sends it exactly once", async () => {
    laptop.answers = [503];
    const n = (await send("retry me"))!;
    const pending = await until(() => deliveries(n.id), (d) => d.some((x) => x.status === "pending" && x.attempts === 1));
    const waiting = pending.find((x) => x.status === "pending")!;
    expect(waiting.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 20_000);
    await prisma.notificationDelivery.update({ where: { id: waiting.id }, data: { nextAttemptAt: new Date() } });
    const { processDueDeliveries, runDelivery } = await import("./delivery.js");
    // Two processes sweeping at once must not double-send.
    await Promise.all([processDueDeliveries(), processDueDeliveries(), runDelivery(waiting.id)]);
    await until(() => deliveries(n.id), (d) => d.every((x) => x.status === "sent"));
    expect(laptop.received.filter((p) => p.id === n.id)).toHaveLength(1);
  });

  it("does not push something already read by the time of the retry", async () => {
    laptop.answers = [500];
    const n = (await send("read before retry"))!;
    await until(() => deliveries(n.id), (d) => d.some((x) => x.status === "pending" && x.attempts === 1));
    await call(alice, "POST", `/notifications/${n.id}/read`);
    await prisma.notificationDelivery.updateMany({ where: { notificationId: n.id, status: "pending" }, data: { nextAttemptAt: new Date() } });
    await (await import("./delivery.js")).processDueDeliveries();
    await until(() => deliveries(n.id), (d) => d.some((x) => x.status === "skipped"));
    expect(laptop.received.filter((p) => p.id === n.id)).toHaveLength(0);
  });

  it("drops a leftover direct Web Push subscription instead of sending to it", async () => {
    const old = await prisma.pushDevice.create({
      data: { userId: alice, endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`, p256dh: "old", auth: "old" },
    });
    const n = (await send("legacy device"))!;
    await until(() => prisma.pushDevice.count({ where: { id: old.id } }), (c) => c === 0);
    await until(() => laptop.received.find((p) => p.id === n.id));
  });

  it("removes a device whose token has expired", async () => {
    const stale = newBrowser();
    await call(alice, "POST", "/notifications/devices", subscription(stale));
    await settle();
    stale.answers = [404];
    const n = (await send("expired token"))!;
    await until(() => prisma.pushDevice.count({ where: { endpoint: stale.token } }), (c) => c === 0);
    await until(() => deliveries(n.id), (d) => d.every((x) => x.status !== "pending" && x.status !== "sending"));
    expect(laptop.received.some((p) => p.id === n.id)).toBe(true);
  });

  it("respects each user's preferences", async () => {
    const saved = await call(alice, "PUT", "/notifications/preferences", { sound: false });
    expect(saved.body).toMatchObject({ sound: false, push: true, inApp: true });
    const quiet = (await send("quiet"))!;
    await until(() => laptop.received.find((p) => p.id === quiet.id));
    expect(laptop.received.at(-1)).toMatchObject({ silent: "true" });

    await call(alice, "PUT", "/notifications/preferences", { push: false });
    const noPush = (await send("no push"))!;
    expect(await deliveries(noPush.id)).toHaveLength(0);

    await call(alice, "PUT", "/notifications/preferences", { mutedCategories: ["failures"] });
    expect(await send("muted")).toBeNull();

    await call(alice, "PUT", "/notifications/preferences", { mutedCategories: [], push: true, inApp: false });
    const pushOnly = (await send("push only"))!;
    await until(() => laptop.received.find((p) => p.id === pushOnly.id));
    expect((await inbox(alice, "?limit=50")).items.map((n) => n.id)).not.toContain(pushOnly.id);

    // Bob never changed anything.
    expect((await call(bob, "GET", "/notifications/preferences")).body).toMatchObject({ inApp: true, push: true, sound: true });
    expect((await call(alice, "PUT", "/notifications/preferences", { userId: bob, push: false })).status).toBe(400);
    expect((await call(alice, "PUT", "/notifications/preferences", { mutedCategories: ["nope"] })).status).toBe(400);
    await call(alice, "PUT", "/notifications/preferences", { inApp: true, sound: true });
  });

  it("notifies the right people from workspace, chat, approval and document events", async () => {
    const ws = await prisma.workspace.create({ data: { userId: alice, name: "Studio" } });
    const bobEmail = (await prisma.user.findUniqueOrThrow({ where: { id: bob } })).email;
    expect((await call(alice, "POST", `/workspaces/${ws.id}/members`, { email: bobEmail })).status).toBe(201);
    expect((await call(alice, "POST", `/workspaces/${ws.id}/members`, { email: bobEmail })).status).toBe(201);
    await until(() => ofType(bob, "workspace.added"), (l) => l.length === 1);

    expect((await call(bob, "POST", `/workspaces/${ws.id}/messages`, { body: "can you look at this?" })).status).toBe(201);
    expect((await call(bob, "POST", `/workspaces/${ws.id}/messages`, { body: "second message" })).status).toBe(201);
    const [msg] = await until(() => ofType(alice, "team.message"), (l) => l.length >= 1);
    expect(msg!.url).toBe(`/workspaces?ws=${ws.id}&tab=team`);
    await settle();
    expect((await ofType(alice, "team.message")).length).toBeLessThanOrEqual(2); // 2 only if a quiet window rolled over
    expect(await ofType(bob, "team.message")).toHaveLength(0);

    const turn = await makeImageTurn(alice, "completed", "poster");
    const link = await prisma.approvalLink.create({ data: { generationId: turn.id, token: randomUUID() } });
    expect((await call(null, "POST", `/approvals/${link.token}/respond`, { action: "request_changes", comment: "bigger logo" })).status).toBe(200);
    const [approval] = await until(() => ofType(alice, "approval.changes_requested"), (l) => l.length === 1);
    expect(approval!.body).toContain("bigger logo");

    const doc = await prisma.document.create({ data: { userId: alice, filename: "plan.pdf" } });
    await (await import("../documents.js")).runDocumentIngestion(doc.id, "application/pdf").catch(() => {});
    await until(() => ofType(alice, "document.failed"), (l) => l.length === 1);

    expect((await call(alice, "DELETE", `/workspaces/${ws.id}/members/${bob}`)).status).toBe(204);
    await until(() => ofType(bob, "workspace.removed"), (l) => l.length === 1);
    await prisma.workspace.delete({ where: { id: ws.id } });
  });

  it("sends announcements only with the server admin token, never twice", async () => {
    const body = { id: `it-${alice.slice(0, 8)}`, title: "Maintenance tonight", body: "Back in 5 minutes.", userIds: [alice, bob] };
    expect((await call(alice, "POST", "/admin/notifications/announcements", body)).status).toBe(401);
    expect((await call(null, "POST", "/admin/notifications/announcements", body, { "x-admin-token": "wrong" })).status).toBe(401);
    expect((await call(null, "POST", "/admin/notifications/announcements", { ...body, url: "https://evil.com" }, { "x-admin-token": ADMIN })).status).toBe(400);
    for (let i = 0; i < 2; i++) {
      expect((await call(null, "POST", "/admin/notifications/announcements", body, { "x-admin-token": ADMIN })).status).toBe(202);
    }
    await until(() => ofType(bob, "system.announcement"), (l) => l.length === 1);
    await settle();
    expect(await ofType(alice, "system.announcement")).toHaveLength(1);
  });

  it("moves a browser to whoever signed in on it, and removes it on sign-out", async () => {
    const shared = newBrowser();
    await call(alice, "POST", "/notifications/devices", subscription(shared));
    await call(bob, "POST", "/notifications/devices", subscription(shared));
    await settle();
    shared.received.length = 0;
    await send("for alice only");
    await settle();
    expect(shared.received).toHaveLength(0);

    // Alice cannot unregister Bob's registration; Bob can.
    await call(alice, "DELETE", "/notifications/devices", { token: shared.token });
    expect(await prisma.pushDevice.count({ where: { endpoint: shared.token } })).toBe(1);
    expect((await call(bob, "DELETE", "/notifications/devices", { token: shared.token })).status).toBe(204);
    await send("after sign out", bob);
    await settle();
    expect(shared.received).toHaveLength(0);
  });

  it("applies the master and per-type switches at once, saved per user and announced to open tabs", async () => {
    const tab = await openStream(alice);
    const { notify } = await import("./service.js");
    const raise = (category: "video" | "carousel" | "followups") =>
      notify({ userId: alice, category, type: `test.${category}`, title: category, body: "x", module: "test", url: "/library" });

    expect((await call(alice, "PUT", "/notifications/preferences", { enabled: false })).body).toMatchObject({ enabled: false });
    await until(() => tab.events.find((e) => e.kind === "preferences"));
    for (const category of ["video", "carousel", "followups"] as const) expect(await raise(category), category).toBeNull();
    // Saved server side: another device (a new request) sees it, the other user is untouched.
    expect((await call(alice, "GET", "/notifications/preferences")).body).toMatchObject({ enabled: false });
    expect((await call(bob, "GET", "/notifications/preferences")).body).toMatchObject({ enabled: true });

    await call(alice, "PUT", "/notifications/preferences", { enabled: true, mutedCategories: ["video"] });
    expect(await raise("video")).toBeNull();
    expect(await raise("carousel")).not.toBeNull();
    await call(alice, "PUT", "/notifications/preferences", { mutedCategories: ["carousel"] });
    expect(await raise("carousel")).toBeNull();
    expect(await raise("video")).not.toBeNull();
    await call(alice, "PUT", "/notifications/preferences", { mutedCategories: [] });
    tab.close();
    await settle();
  });

  it("does not send a queued push after the master switch is turned off", async () => {
    laptop.answers = [503];
    const n = (await send("queued then off"))!;
    await until(() => deliveries(n.id), (d) => d.some((x) => x.status === "pending" && x.attempts === 1));
    await call(alice, "PUT", "/notifications/preferences", { enabled: false });
    await prisma.notificationDelivery.updateMany({ where: { notificationId: n.id, status: "pending" }, data: { nextAttemptAt: new Date() } });
    await (await import("./delivery.js")).processDueDeliveries();
    await until(() => deliveries(n.id), (d) => d.some((x) => x.status === "skipped"));
    expect(laptop.received.filter((p) => p.id === n.id)).toHaveLength(0);
    await call(alice, "PUT", "/notifications/preferences", { enabled: true });
  });

  it("tells the owner once when a video finishes rendering", async () => {
    const brand = await prisma.brand.create({ data: { userId: alice, name: "Acme" } });
    const video = await prisma.videoProject.create({ data: { userId: alice, brandId: brand.id, title: "Launch", brief: {}, status: "review" } });
    const { notifyVideoRenderSettled } = await import("./triggers.js");
    await notifyVideoRenderSettled(video.id);
    await notifyVideoRenderSettled(video.id);
    const ready = await ofType(alice, "video.ready");
    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatchObject({ category: "video", url: "/reels" });
    await prisma.brand.delete({ where: { id: brand.id } });
  });

  it("shows integrations only to an operator, without any key value", async () => {
    expect((await call(null, "GET", "/integrations")).status).toBe(401);
    expect((await call(alice, "GET", "/integrations")).status).toBe(403);
    expect((await call(alice, "POST", "/integrations/openai/test")).status).toBe(403);
    expect((await call(alice, "GET", "/integrations/access")).body).toEqual({ admin: false });
    const { email } = await prisma.user.findUniqueOrThrow({ where: { id: alice } });
    await prisma.user.update({ where: { id: alice }, data: { email: "operator@catgpt.test" } });
    try {
      const one = await call<{ state: string }>(alice, "POST", "/integrations/firebase/test");
      expect(one.body.state).toBe("connected");
      expect(JSON.stringify(one.body)).not.toContain("PRIVATE KEY");
      expect((await call(alice, "POST", "/integrations/nope/test")).status).toBe(404);
    } finally {
      await prisma.user.update({ where: { id: alice }, data: { email } });
    }
  });

  it("emails only what is opted in, still unread after the delay, and only once", async () => {
    const { processDueDeliveries } = await import("./delivery.js");
    const emailRows = (id: string) => prisma.notificationDelivery.findMany({ where: { notificationId: id, channel: "email" } });
    const makeDue = (id: string) => prisma.notificationDelivery.updateMany({ where: { notificationId: id, channel: "email" }, data: { nextAttemptAt: new Date() } });

    expect(await emailRows((await send("not opted in"))!.id)).toHaveLength(0);
    await call(alice, "PUT", "/notifications/preferences", { email: true });
    const unread = (await send("email me"))!;
    const read = (await send("read first"))!;
    const [queued] = await emailRows(unread.id);
    expect(queued!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 4 * 60_000);
    await processDueDeliveries();
    expect(emails).toHaveLength(0);

    await call(alice, "POST", `/notifications/${read.id}/read`);
    await makeDue(unread.id);
    await makeDue(read.id);
    await processDueDeliveries();
    await processDueDeliveries();
    await until(() => emailRows(read.id), (d) => d[0]?.status === "skipped");
    expect(emails).toHaveLength(1);
    expect(emails[0]).toMatchObject({ subject: "CatGPT: email me", to: [(await prisma.user.findUniqueOrThrow({ where: { id: alice } })).email] });
    await call(alice, "PUT", "/notifications/preferences", { email: false });
  });

  it("returns from the caller without waiting for a slow push service", async () => {
    const slow = vi.fn();
    const stubbed = globalThis.fetch;
    vi.stubGlobal("fetch", async (i: string, init?: RequestInit) => {
      if (String(i).startsWith("https://fcm.")) {
        slow();
        await new Promise((r) => setTimeout(r, 2000));
      }
      return stubbed(i, init);
    });
    const started = Date.now();
    await send("do not block");
    expect(Date.now() - started).toBeLessThan(1500);
    await until(() => slow.mock.calls.length);
    await new Promise((r) => setTimeout(r, 2600));
    vi.stubGlobal("fetch", stubbed);
  });

  it("raises a notification and one WhatsApp message when a lead's deadline arrives", async () => {
    const { sweepDueFollowUps } = await import("../crm/followup-due.js");
    const { istDay, morningIst } = await import("../crm/logic.js");
    const { encryptToken } = await import("../../lib/social-crypto.js");
    const day = istDay(new Date());
    const morning = morningIst(day);
    const later = new Date(morning.getTime() + 3600_000);
    const owner = "919800000001";
    const broker = "919800000002";

    const brand = await prisma.brand.create({ data: { userId: alice, name: "Deadline Homes" } });
    const number = await prisma.whatsappNumber.create({
      data: { brandId: brand.id, createdById: alice, phoneNumberId: randomUUID(), wabaId: "waba", accessTokenEnc: encryptToken("test-token"), ownerPhone: owner, brokerPhones: [broker], alertTemplate: "lead_alert" },
    });
    await prisma.whatsappTemplate.create({ data: { numberId: number.id, name: "lead_alert", metaStatus: "approved", body: "{{1}} {{2}} {{3}}", variables: [], examples: [] } });
    // The broker has not messaged in 24 h (template); the owner has (free text).
    await prisma.whatsappContact.create({ data: { numberId: number.id, waId: owner, kind: "staff", lastInboundAt: new Date() } });
    await prisma.whatsappContact.create({ data: { numberId: number.id, waId: "919811111111", brokerPhone: broker } });

    const lead = (name: string, over: Record<string, unknown>, setAt: Date) =>
      prisma.crmLead.create({
        data: { brandId: brand.id, name, source: "call", followUpOn: new Date(`${day}T00:00:00Z`), activities: { create: { kind: "followup", text: "Follow-up set", createdAt: setAt } }, ...over },
      });
    const before = new Date(morning.getTime() - 86_400_000);
    const brokered = await lead("Asha", { phone: "919811111111" }, before);
    const inDigest = await lead("Ravi", {}, before);
    const setToday = await lead("Meena", {}, new Date(morning.getTime() + 60_000));
    const closed = await lead("Closed", { stage: "won" }, before);
    const tomorrow = await lead("Tomorrow", { followUpOn: new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000) }, before);

    // Nothing goes out before 09:00 India time.
    await sweepDueFollowUps(new Date(morning.getTime() - 60_000));
    expect(await ofType(alice, "crm.followup_due")).toHaveLength(0);
    expect(whatsapps).toHaveLength(0);

    laptop.received.length = 0;
    await sweepDueFollowUps(later);
    await sweepDueFollowUps(later);
    const got = await ofType(alice, "crm.followup_due");
    expect(got.map((n) => n.recordId).sort()).toEqual([brokered.id, inDigest.id, setToday.id].sort());
    expect(got.find((n) => n.recordId === brokered.id)).toMatchObject({ category: "followups", title: "Follow up today: Asha", url: `/crm?brand=${brand.id}&lead=${brokered.id}` });
    expect((await ofType(bob, "crm.followup_due"))).toHaveLength(0);
    await until(() => laptop.received.filter((p) => String(p.title).startsWith("Follow up today")).length, (n) => n === 3);

    expect(whatsapps.map((m) => [m.to, m.type]).sort()).toEqual([[owner, "text"], [broker, "template"]]);
    expect(whatsapps.find((m) => m.to === owner)!.text!.body).toContain("Meena");
    expect(whatsapps.find((m) => m.to === owner)!.text!.body).not.toContain("Ravi");
    const history = await prisma.crmActivity.findMany({ where: { leadId: { in: [brokered.id, setToday.id, inDigest.id, closed.id, tomorrow.id] }, text: { startsWith: "WhatsApp deadline" } } });
    expect(history.map((h) => h.leadId).sort()).toEqual([brokered.id, setToday.id].sort());
    expect(history.every((h) => h.text.includes("sent to +"))).toBe(true);
  }, 30_000);

  it("records an undeliverable deadline message once instead of retrying forever", async () => {
    const { sweepDueFollowUps } = await import("../crm/followup-due.js");
    const { istDay, morningIst } = await import("../crm/logic.js");
    const { encryptToken } = await import("../../lib/social-crypto.js");
    const day = istDay(new Date());
    const later = new Date(morningIst(day).getTime() + 3600_000);
    const brand = await prisma.brand.create({ data: { userId: alice, name: "No Template Co" } });
    await prisma.whatsappNumber.create({ data: { brandId: brand.id, createdById: alice, phoneNumberId: randomUUID(), wabaId: "waba", accessTokenEnc: encryptToken("test-token"), ownerPhone: "919800000009" } });
    const l = await prisma.crmLead.create({ data: { brandId: brand.id, name: "Kiran", source: "call", followUpOn: new Date(`${day}T00:00:00Z`), activities: { create: { kind: "created", text: "Added", createdAt: later } } } });
    const sent = whatsapps.length;
    await sweepDueFollowUps(later);
    await sweepDueFollowUps(later);
    expect(whatsapps).toHaveLength(sent);
    const rows = await prisma.crmActivity.findMany({ where: { leadId: l.id, text: { startsWith: "WhatsApp deadline" } } });
    expect(rows.map((r) => r.text)).toEqual([expect.stringContaining("could not be delivered")]);
    expect((await ofType(alice, "crm.followup_due")).some((n) => n.recordId === l.id)).toBe(true);
  }, 30_000);

});
