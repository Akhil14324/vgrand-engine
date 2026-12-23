#!/usr/bin/env node
/**
 * Read-only Meta API verification for Instagram Trends.
 *
 *   node verify.mjs --offline
 *       mocked responses only: no network, no database.
 *
 *   node verify.mjs --check-database --read-production-db
 *       connects only: no Meta request, needs only DATABASE_URL.
 *
 *   node verify.mjs --live --read-production-db --account yourhandle [--in-railway]
 *       needs DATABASE_URL, SOCIAL_TOKEN_KEY, META_APP_ID, META_APP_SECRET
 *       (optional META_GRAPH_VERSION, PRISMA_CLIENT_DIR).
 *       --in-railway: run by hand inside the Railway service (see README.md). Accepts
 *       the internal database address, prints the report and writes no file.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runChecks } from "./src/checks.mjs";
import { loadAccount } from "./src/db.mjs";
import { checkDatabase, describeError, describeUrl } from "./src/diagnose.mjs";
import { renderReport } from "./src/report.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const USAGE = "Use --offline, or --live --read-production-db --account handle [--in-railway]";

export function parseArgs(argv) {
  const out = { offline: false, live: false, check: false, readDb: false, inRailway: false, account: null, hashtag: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--offline") out.offline = true;
    else if (a === "--live") out.live = true;
    else if (a === "--check-database") out.check = true;
    else if (a === "--read-production-db") out.readDb = true;
    else if (a === "--in-railway") out.inRailway = true;
    else if ((a === "--account" || a === "--hashtag") && argv[i + 1] && !argv[i + 1].startsWith("--")) out[a.slice(2)] = argv[++i];
    else throw new Error(`Unknown or incomplete option. ${USAGE}`);
  }
  if ([out.offline, out.live, out.check].filter(Boolean).length !== 1) throw new Error(USAGE);
  if (out.check && !out.readDb) throw new Error("Live mode reads your production database: add --read-production-db to confirm.");
  if (out.live && !out.readDb) throw new Error("Live mode reads your production database: add --read-production-db to confirm.");
  if (out.live && !out.account) throw new Error("Live mode needs --account yourhandle.");
  if (out.live && out.hashtag) throw new Error("Live mode: the hashtag test is disabled.");
  return out;
}

export function prismaClientPath(env) {
  const base = env.PRISMA_CLIENT_DIR ?? path.join(here, "..", "..", "packages", "db");
  return createRequire(path.join(base, "package.json")).resolve("@prisma/client");
}

async function openDatabase(env, insideRailway) {
  const url = describeUrl(env.DATABASE_URL, { insideRailway });
  console.log(`Database address type: ${url.host}; sslmode ${url.ssl ? "set" : "not set"}.`);
  if (url.problem) throw new Error(`Database (address): ${url.problem}`);
  const { PrismaClient } = (await import(pathToFileURL(prismaClientPath(env)).href)).default;
  return new PrismaClient({ datasourceUrl: env.DATABASE_URL, log: [] });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.check) {
    const env = { ...process.env };
    if (!env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
    const prisma = await openDatabase(env, args.inRailway);
    try {
      await checkDatabase(prisma);
    } finally {
      await prisma.$disconnect();
    }
    console.log("Database connection OK (read-only). No Meta request was made.");
    return;
  }
  let input;
  if (args.offline) {
    const { mockMeta, FAKE, SCOPES_PAGE, err } = await import("./test/mock-meta.mjs");
    // A realistic pessimistic case: no insights permission, hashtag access not approved.
    const refuse = () => err(10, "(#10) Application does not have permission for this action");
    const { fetchImpl } = mockMeta({ scopes: SCOPES_PAGE, over: { accountInsights: refuse, reelInsights: refuse, discovery: refuse, views: refuse, hashtagSearch: refuse } });
    input = { ...FAKE, fetchImpl, hashtag: args.hashtag ?? "ongole" };
  } else {
    // Capture the environment BEFORE Prisma loads, which may read a .env file.
    const env = { ...process.env };
    for (const k of ["DATABASE_URL", "SOCIAL_TOKEN_KEY", "META_APP_ID", "META_APP_SECRET"]) {
      if (!env[k]) throw new Error(`${k} is not set`);
    }
    const prisma = await openDatabase(env, args.inRailway);
    try {
      const account = await loadAccount(prisma, { handle: args.account, keyHex: env.SOCIAL_TOKEN_KEY });
      input = { ...account, appId: env.META_APP_ID, appSecret: env.META_APP_SECRET, version: env.META_GRAPH_VERSION };
    } finally {
      await prisma.$disconnect();
    }
  }
  const run = await runChecks(input);
  const mode = args.live ? "live" : "offline";
  const report = renderReport(run, { mode, date: new Date().toISOString().slice(0, 10) });
  if (args.inRailway && args.live) {
    console.log(report);
  } else {
    const file = path.join(here, "output", `${mode}-report.md`);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, report);
  }
  for (const [key, r] of Object.entries(run.results)) console.log(`${key.padEnd(10)} ${r.status}`);
  const where = args.inRailway && args.live ? "Report printed above; no file written." : `Report: output/${mode}-report.md`;
  console.log(`${run.requests} GET requests${mode === "offline" ? " (mocked)" : ""}. ${where}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    // Database and library errors can contain connection strings: show our own messages only.
    const own = /^(Use --|Unknown or|Live mode|No saved|Several|That account|Stored token|SOCIAL_TOKEN_KEY|[A-Z_]+ is not set|Hashtag may|The stored|Database \()/;
    console.error(own.test(e.message) ? e.message : describeError(e) ?? `Stopped (${e.name}). Details withheld because they may contain secrets.`);
    process.exitCode = 1;
  });
}
