/**
 * Pure helpers for the auto-written description and tags: whatever the model
 * returns is made safe for YouTube (no angle brackets, length limits, tag rules).
 */
import { cleanTags, type YoutubeKind, type YoutubeMetadataDraftDto } from "@catgpt/types";

const MAX_DESCRIPTION = 5000;
const MAX_HASHTAGS = 5;

export function cleanDraft(raw: { description?: unknown; tags?: unknown }, kind: YoutubeKind): YoutubeMetadataDraftDto {
  let description = typeof raw.description === "string" ? raw.description : "";
  // YouTube rejects < and > in descriptions.
  description = description.replace(/[<>]/g, "").replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();

  // Keep a few hashtags at the end only: YouTube ignores all of them past 15.
  const tags = cleanTags(Array.isArray(raw.tags) ? raw.tags.filter((t): t is string => typeof t === "string") : []);
  const hashtags = description.match(/#[\p{L}\p{N}_]+/gu) ?? [];
  if (hashtags.length > MAX_HASHTAGS) {
    let seen = 0;
    description = description.replace(/#[\p{L}\p{N}_]+/gu, (m) => (++seen <= MAX_HASHTAGS ? m : m.slice(1)));
  }
  if (kind === "short" && !/#shorts\b/i.test(description)) {
    description = description ? `${description}\n\n#Shorts` : "#Shorts";
  }
  return { description: description.slice(0, MAX_DESCRIPTION), tags };
}
