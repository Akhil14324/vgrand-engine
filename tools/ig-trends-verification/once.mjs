#!/usr/bin/env node
/**
 * One-time trigger, started in the background by the Railway start command.
 * It does nothing unless both IG_TRENDS_VERIFY_ACCOUNT and IG_TRENDS_VERIFY_RUN_ID
 * are set on the service. A run ID is used once: it is recorded on the Railway
 * volume before anything else happens. It never exits non-zero, so it cannot
 * stop the API from starting.
 */
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const PREFIX = "IGTV| ";
const NEEDED = ["DATABASE_URL", "SOCIAL_TOKEN_KEY", "META_APP_ID", "META_APP_SECRET"];
const REPORT = path.join(here, "output", "live-report.md");

function runVerify(account, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(here, "verify.mjs"), "--live", "--read-production-db", "--account", account], {
      env: { ...env, VERIFY_IN_RAILWAY: "1" },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 180_000,
    });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (d) => (output += d));
    child.on("error", () => resolve({ code: 1, output: "The verification process could not be started." }));
    child.on("close", (code) => resolve({ code, output }));
  });
}

/** `run` and `reportFile` are replaced by the tests. */
export async function once({ env = process.env, log = console.log, run = runVerify, reportFile = REPORT } = {}) {
  const account = String(env.IG_TRENDS_VERIFY_ACCOUNT ?? "").trim().replace(/^@/, "");
  const runId = String(env.IG_TRENDS_VERIFY_RUN_ID ?? "").trim();
  if (!account && !runId) return "off";
  const say = (text) => {
    for (const line of String(text).split(/\r?\n/)) if (line.trim()) log(PREFIX + line);
  };
  const refuse = (why) => {
    say(`Not run: ${why} No Meta request was made.`);
    return "refused";
  };

  if (!/^[A-Za-z0-9._]{1,30}$/.test(account)) return refuse("IG_TRENDS_VERIFY_ACCOUNT must be one Instagram handle.");
  if (!/^[A-Za-z0-9-]{6,40}$/.test(runId)) return refuse("IG_TRENDS_VERIFY_RUN_ID must be 6-40 letters, numbers or dashes.");
  const missing = NEEDED.filter((n) => !env[n]);
  if (missing.length) return refuse(`missing variables: ${missing.join(", ")}.`);
  const volume = env.RAILWAY_VOLUME_MOUNT_PATH;
  if (!volume) return refuse("this service has no volume, so a single run cannot be guaranteed.");

  try {
    const dir = path.join(volume, "ig-trends-verification");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, `run-${runId}`), new Date().toISOString(), { flag: "wx" });
  } catch (e) {
    return refuse(e.code === "EEXIST" ? "this run ID has already been used." : "the volume could not be written.");
  }

  say(`Starting run ${runId}.`);
  await rm(reportFile, { force: true });
  const { code, output } = await run(account, env);
  say(output);
  const report = await readFile(reportFile, "utf8").catch(() => null);
  if (report) {
    say("----- BEGIN REPORT -----");
    say(report);
    say("----- END REPORT -----");
    await rm(reportFile, { force: true });
  }
  say(`Run ${runId} finished ${code === 0 ? "successfully" : "with an error"}. Remove the IG_TRENDS_VERIFY_* variables now.`);
  return code === 0 ? "done" : "failed";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  once().catch(() => console.log(`${PREFIX}Not run: unexpected error. Details withheld.`));
}
