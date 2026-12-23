/**
 * The database read against a real Postgres engine (PGlite, in memory, local
 * only) with the real Prisma client. The connection string is always the
 * throwaway one built here, never one from the environment.
 */
import assert from "node:assert/strict";
import { createCipheriv, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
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
      INSERT INTO "SocialAccount" VALUES ('a1','u','instagram','@My_Brand','active','555','${enc}'), ('a2','v','instagram','myxbrand','active','777','not-a-token');
    `);
    await server.start();
    const { PrismaClient } = (await import(pathToFileURL(prismaClientPath({})).href)).default;
    prisma = new PrismaClient({ datasourceUrl: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres?pgbouncer=true&connection_limit=1&sslmode=disable`, log: [] });

    await checkDatabase(prisma);

    // "myxbrand" matches "my_brand" if "_" acts as a wildcard; it must not be used.
    const out = await loadAccount(prisma, { handle: "my_brand", keyHex: KEY });
    assert.deepEqual(out, { token: "fake-token", igUserId: "555", ownHandle: "my_brand", rivals: ["rival_one", "rival_two"] });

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
    const after = await db.query(`SELECT status, "accessTokenEnc" FROM "SocialAccount" WHERE id = 'a1'`);
    assert.deepEqual(after.rows, [{ status: "active", accessTokenEnc: enc }]);
  } finally {
    await prisma?.$disconnect();
    await server.stop();
    await db.close();
  }
});
