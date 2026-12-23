import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describeError, describeUrl } from "../src/diagnose.mjs";
import { parseArgs } from "../verify.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PASS = "S3cretPassw0rd";

test("address problems are recognised", () => {
  for (const [value, expected] of [
    ["\u0016", /control character/],
    ["abc", /too short/],
    [`"postgresql://u:${PASS}@h/db"`, /quotes/],
    [`DATABASE_URL=postgresql://u:${PASS}@h/db`, /NAME=/],
    ["${{Postgres.DATABASE_URL}}", /reference/],
    [`https://example.com/${PASS}`, /must start/],
    [`postgresql://u:pa#${PASS}@h:5432/db`, /percent-encoded/],
    [`postgresql://u:${PASS}@postgres.railway.internal:5432/db`, /internal/],
  ]) {
    const out = describeUrl(value);
    assert.match(out.problem, expected);
    assert.ok(!out.problem.includes(PASS));
  }
  assert.deepEqual(describeUrl(`postgresql://u:${PASS}@x.proxy.rlwy.net:1234/railway?sslmode=require`), { problem: null, host: "Railway public", ssl: true });
  assert.equal(describeUrl(`postgres://u:${PASS}@aws-0.pooler.supabase.com:6543/postgres`).host, "Supabase");
});

test("errors are described without their message", () => {
  const e = Object.assign(new Error(`failed for ${PASS} at db.example`), { name: "PrismaClientInitializationError", errorCode: "P1000" });
  assert.match(describeError(e), /^Database \(P1000\)/);
  assert.ok(!describeError(e).includes(PASS) && !describeError(e).includes("db.example"));
  assert.equal(describeError(new Error("x")), null);
});

test("--in-railway is off unless asked for", () => {
  const live = ["--live", "--read-production-db", "--account", "me"];
  assert.equal(parseArgs(live).inRailway, false);
  assert.equal(parseArgs([...live, "--in-railway"]).inRailway, true);
  assert.throws(() => parseArgs([...live, "--in-railway", "--hashtag", "x"]), /disabled/);
});

test("check mode needs the confirmation flag and no other mode", () => {
  assert.throws(() => parseArgs(["--check-database"]), /read-production-db/);
  assert.throws(() => parseArgs(["--check-database", "--live", "--read-production-db"]));
  assert.equal(parseArgs(["--check-database", "--read-production-db"]).check, true);
});

test("an unreachable database gives P1001 and leaks nothing", async () => {
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DATABASE_URL: `postgresql://user1:${PASS}@127.0.0.1:1/secretdb?connect_timeout=3` };
  for (const argv of [["--check-database", "--read-production-db"]]) {
    await assert.rejects(promisify(execFile)(process.execPath, [path.join(root, "verify.mjs"), ...argv], { env }), (e) => {
      const text = e.stdout + e.stderr;
      assert.match(text, /Database \(P1001\)/);
      for (const s of [PASS, "user1", "secretdb", "127.0.0.1"]) assert.ok(!text.includes(s), s);
      return true;
    });
  }
});

test("the internal address is accepted only inside Railway", () => {
  const url = "postgresql://u:p@postgres.railway.internal:5432/db";
  assert.ok(describeUrl(url).problem);
  assert.equal(describeUrl(url, { insideRailway: true }).problem, null);
});
