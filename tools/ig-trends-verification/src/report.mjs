import { FEATURES } from "./checks.mjs";

/** Things no result here can change: Meta does not offer them to this kind of connection. From Meta's docs, not from a test. */
export const UNSUPPORTED = [
  ["A global or India trending Reels feed", "Build from tracked rivals and hashtags"],
  ["A list of trending hashtags", "You choose hashtags to track; AI web search can suggest them"],
  ["Trending audio filtered by country or region", "Manual curation in the app, or a licensed data provider"],
  ["Rivals' shares, saves, reach and watch time", "No official source. Show a dash"],
  ["Who posted a hashtag result", "Open the permalink by hand. No official source"],
  ["Rivals' follower history before tracking starts", "Record snapshots from now on"],
  ["Personal (non-professional) accounts", "No official source"],
  ["Video files of others' Reels with licensed audio or downloads off", "Cover and caption only, or the user uploads the file"],
];

export function renderReport({ results, trail, requests, version }, { mode, date }) {
  const lines = [
    `# Meta API verification: ${mode === "live" ? "live results" : "OFFLINE results from MOCKED responses"}`,
    "",
    `Date: ${date}. API version: ${version}. Requests: ${requests} (all GET).`,
    mode === "live" ? "" : "**These results say nothing about your account.** The responses are invented to exercise the script.",
    "",
    "| Test | Result | What happened | Documented permissions | Not granted |",
    "|---|---|---|---|---|",
  ];
  const cell = (s) => String(s).replace(/\|/g, "\\|").replace(/\s+/g, " ");
  for (const [key, f] of Object.entries(FEATURES)) {
    const r = results[key];
    lines.push(`| ${f.title} | ${r.status.toUpperCase()} | ${cell(r.summary)} | ${f.permissions.join(", ") || "app id and secret"} | ${r.missingPermissions.join(", ") || "-"} |`);
  }
  lines.push("", "## Details", "");
  for (const [key, f] of Object.entries(FEATURES)) {
    const { status, summary, missingPermissions, ...detail } = results[key];
    if (!Object.keys(detail).length) continue;
    lines.push(`### ${f.title}`, "", "```json", JSON.stringify(detail, null, 2), "```", "");
  }
  lines.push("## Requests sent", "", "| Method | Request | HTTP | Meta code | Outcome |", "|---|---|---|---|---|");
  for (const t of trail) lines.push(`| ${t.method} | \`${t.label}\` | ${t.status ?? "-"} | ${t.code ?? "-"} | ${t.kind} |`);
  lines.push("", "## Not supported by the official API (from Meta's docs, not tested)", "", "| Feature | Alternative |", "|---|---|");
  for (const [a, b] of UNSUPPORTED) lines.push(`| ${a} | ${b} |`);
  return lines.join("\n") + "\n";
}
