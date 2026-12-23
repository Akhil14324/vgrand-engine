/**
 * The database read against a real Postgres engine (PGlite, in memory, local
 * only) with the real Prisma client. The connection string is always the
 * throwaway one built here, never one from the environment.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createCipheriv, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { loadAccount } from "../src/db.mjs";
import { checkDatabase } from "../src/diagnose.mjs";
import { prismaClientPath } from "../verify.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
// PGlite is not a repo dependency: point PGLITE_DIR at an installed node_modules/@electric-sql to run this.
const pkg = (name) => path.join(process.env.PGLITE_DIR ?? path.join(here, "missing"), name, "dist", "index.js");
const KEY = "c".repeat(64);
const PORT = 5591;

test("real Postgres: account is read, writes are rejected, rows unchanged", { skip: !existsSync(pkg("pglite")) }, async () => {
  const { PGlite } = await import(pathToFileURL(pkg("pglite")).href);
  const { PGLiteSocketServer } = await import(pathToFileURL(pkg("pglite-socket")).href);
  const db = new PGlite();
  const server = new PGLiteSocketServer({ db, port: PORT, host: "127.0.0.1" });
  let prisma;
  try {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", Buffer.from(KEY, "hex"), iv);
    const data = Buffer.concat([c.update("fake-token", "utf8"), c.final()]);
    const enc = Buffer.from([iv, c.getAuthTag(), data].map((b) => b.toString("base64")).join(".")).toString("base64");
    await db.exec(`
      CREATE TABLE "InstagramSetup" (id text PRIMARY KEY, "scopeKey" text, "accountId" text, competitors text[], "updatedAt" timestamp DEFAULT now(), "createdAt" timestamp DEFAULT now());
      CREATE TABLE "SocialAccount" (id text PRIMARY KEY, "userId" text, platform text, handle text, status text, "externalAccountId" text, "accessTokenEnc" text);
      INSERT INTO "InstagramSetup" (id, "scopeKey", "accountId", competitors) VALUES ('s1','user:u','a1', ARRAY['rival_one','rival_two']), ('s2','user:v','a2', ARRAY['not_mine']);
      INSERT INTO "SocialAccount" VALUES ('a1','u','instagram','@My_Brand','active','17841400000000001','${enc}'), ('a2','v','instagram','myxbrand','active','777','not-a-token');
    `);
    await server.start();
    const { PrismaClient } = (await import(pathToFileURL(prismaClientPath({})).href)).default;
    prisma = new PrismaClient({ datasourceUrl: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres?pgbouncer=true&connection_limit=1&sslmode=disable`, log: [] });

    await checkDatabase(prisma);

    // "myxbrand" matches "my_brand" if "_" acts as a wildcard; it must not be used.
    const out = await loadAccount(prisma, { handle: "my_brand", keyHex: KEY });
    assert.deepEqual(out, { token: "fake-token", igUserId: "17841400000000001", ownHandle: "my_brand", rivals: ["rival_one", "rival_two"] });

    // The same guard loadAccount sets: Postgres itself refuses a write.
    await assert.rejects(
      prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
        await tx.$executeRawUnsafe(`UPDATE "SocialAccount" SET status = 'reauth_required'`);
      }),
      /read-only transaction/,
    );
    await prisma.$disconnect();
    prisma = null;

    // The manual SSH command as a real process. Meta is replaced by the mock before it starts.
    const dir = await mkdtemp(path.join(os.tmpdir(), "igv-e2e-"));
    try {
      const preload = path.join(dir, "mock.mjs");
      const mock = pathToFileURL(path.join(here, "mock-meta.mjs")).href;
      await writeFile(preload, `import { mockMeta } from ${JSON.stringify(mock)};\nglobalThis.fetch = mockMeta().fetchImpl;\n`);
      const report = path.join(here, "..", "output", "live-report.md");
      const had = existsSync(report);
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ["--import", pathToFileURL(preload).href, path.join(here, "..", "verify.mjs"), "--live", "--read-production-db", "--in-railway", "--account", "my_brand"],
        {
          env: {
            PATH: process.env.PATH,
            SystemRoot: process.env.SystemRoot,
            DATABASE_URL: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres?pgbouncer=true&connection_limit=1&sslmode=disable`,
            SOCIAL_TOKEN_KEY: KEY,
            META_APP_ID: "1234567890123",
            META_APP_SECRET: "fakeappsecret0123456789abcdef",
          },
        },
      );
      assert.match(stdout, /# Meta API verification: live results/);
      assert.match(stdout, /no file written/);
      assert.ok(Number(stdout.match(/(\d+) GET requests/)[1]) <= 15);
      for (const secret of ["fake-token", "fakeappsecret", KEY, "rival_one", "postgres:postgres"]) assert.ok(!stdout.includes(secret), secret);
      assert.equal(existsSync(report), had);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    const after = await db.query(`SELECT status, "accessTokenEnc" FROM "SocialAccount" WHERE id = 'a1'`);
    assert.deepEqual(after.rows, [{ status: "active", accessTokenEnc: enc }]);
  } finally {
    await prisma?.$disconnect();
    await server.stop();
    await db.close();
  }
});
