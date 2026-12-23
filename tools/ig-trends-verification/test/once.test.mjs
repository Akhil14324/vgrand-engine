import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { once, PREFIX } from "../once.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SECRET = "S3cretValue0123456789";

async function setup(over = {}) {
  const volume = await mkdtemp(path.join(os.tmpdir(), "igv-vol-"));
  const reportFile = path.join(volume, "report.md");
  const lines = [];
  const calls = [];
  const env = {
    IG_TRENDS_VERIFY_ACCOUNT: "vgrandinfra",
    IG_TRENDS_VERIFY_RUN_ID: "run-0001",
    DATABASE_URL: SECRET,
    SOCIAL_TOKEN_KEY: SECRET,
    META_APP_ID: SECRET,
    META_APP_SECRET: SECRET,
    RAILWAY_VOLUME_MOUNT_PATH: volume,
    ...over,
  };
  const run = async (account) => {
    calls.push(account);
    await mkdir(path.dirname(reportFile), { recursive: true });
    await writeFile(reportFile, "# report\n\nall fine\n");
    return { code: 0, output: "token      pass\n" };
  };
  const go = () => once({ env, run, reportFile, log: (l) => lines.push(l) });
  return { go, lines, calls, reportFile, done: () => rm(volume, { recursive: true, force: true }) };
}

test("without the two variables it does and prints nothing", async () => {
  const s = await setup({ IG_TRENDS_VERIFY_ACCOUNT: undefined, IG_TRENDS_VERIFY_RUN_ID: undefined });
  assert.equal(await s.go(), "off");
  assert.deepEqual([s.lines, s.calls], [[], []]);
  await s.done();
});

test("a run ID works once, even when started twice together", async () => {
  const s = await setup();
  assert.deepEqual((await Promise.all([s.go(), s.go()])).sort(), ["done", "refused"]);
  assert.equal(await s.go(), "refused");
  assert.equal(s.calls.length, 1);
  await s.done();
});

test("the report is printed with a filterable prefix, then deleted", async () => {
  const s = await setup();
  await s.go();
  assert.ok(s.lines.every((l) => l.startsWith(PREFIX)));
  assert.ok(s.lines.includes(`${PREFIX}all fine`));
  assert.ok(!s.lines.join("\n").includes(SECRET));
  assert.ok(!existsSync(s.reportFile));
  await s.done();
});

test("it refuses when incomplete, invalid or without a volume", async () => {
  for (const over of [
    { IG_TRENDS_VERIFY_RUN_ID: undefined },
    { IG_TRENDS_VERIFY_ACCOUNT: "two words" },
    { IG_TRENDS_VERIFY_RUN_ID: "../../x" },
    { META_APP_SECRET: "" },
    { RAILWAY_VOLUME_MOUNT_PATH: undefined },
  ]) {
    const s = await setup(over);
    assert.equal(await s.go(), "refused");
    assert.equal(s.calls.length, 0);
    await s.done();
  }
});

test("as a process it always exits successfully, so the API still starts", async () => {
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, IG_TRENDS_VERIFY_ACCOUNT: "me" };
  const { stdout } = await promisify(execFile)(process.execPath, [path.join(root, "once.mjs")], { env });
  assert.match(stdout, /Not run/);
});

test("the Railway start command runs it in the background, just before the API", () => {
  const cmd = JSON.parse(readFileSync(path.join(root, "..", "..", "railway.json"), "utf8")).deploy.startCommand;
  assert.ok(cmd.endsWith("&& (node tools/ig-trends-verification/once.mjs &) && pnpm --filter @catgpt/api start"));
});
