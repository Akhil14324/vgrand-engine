/**
 * Pure rules for the pre-post checker: turn the model's scores into ratings, a
 * post-now / test-first / fix-first decision and a platform-specific note. No IO.
 */
import type {
  ContentChannelDiagnosis,
  ContentCheckAction,
  ContentCheckDto,
  ContentCheckModelOutput,
  ContentCheckPlatform,
  ContentCheckRating,
  YoutubeBrandDto,
} from "@catgpt/types";

export const HOOK_STRONG = 70;
export const STORY_STRONG = 65;
export const WEAK_BELOW = 45;

export function rate(score: number, strongAt: number): ContentCheckRating {
  if (score >= strongAt) return "strong";
  if (score < WEAK_BELOW) return "weak";
  return "ok";
}

export function decide(
  hook: number,
  story: number,
  platform: ContentCheckPlatform,
): { action: ContentCheckAction; headline: string; reasons: string[]; platformNote: string } {
  const reasons: string[] = [];
  let action: ContentCheckAction;

  if (hook < WEAK_BELOW) reasons.push(`The hook is weak (${hook}/100): people decide in the first seconds and this one would not stop a scroll.`);
  if (story < WEAK_BELOW) reasons.push(`The story is weak (${story}/100): it is hard to follow or has no clear payoff.`);

  if (hook < WEAK_BELOW || story < WEAK_BELOW) {
    action = "fix_first";
  } else if (hook >= HOOK_STRONG && story >= STORY_STRONG) {
    action = "post_now";
    reasons.push(`Strong hook (${hook}/100) and a story that works (${story}/100).`);
  } else {
    action = "test_first";
    if (hook < HOOK_STRONG) reasons.push(`The hook is average (${hook}/100): it may not hold people long enough.`);
    if (story < STORY_STRONG) reasons.push(`The story is average (${story}/100): the payoff could be clearer.`);
    reasons.push("Good enough to try, not good enough to risk on your whole audience.");
  }

  const headline =
    action === "post_now" ? "Post it normally" : action === "test_first" ? (platform === "instagram" ? "Post it as a trial reel first" : "Test it quietly first") : "Fix it before posting";

  const platformNote =
    platform === "instagram"
      ? action === "test_first"
        ? "A Trial Reel is shown to people who don't follow you yet. If it does well, share it to your followers; if not, nothing is lost."
        : action === "post_now"
          ? "No need for a trial reel: post it to your followers and add it to the grid."
          : "Don't spend a trial reel on this: re-cut the first seconds and check again."
      : action === "test_first"
        ? "YouTube Shorts has no trial mode. Publish it at a quiet time or as Unlisted, check the first-day average view duration in YouTube Analytics, then promote it if people stay."
        : action === "post_now"
          ? "Publish it on your usual schedule."
          : "Re-cut the first seconds and check again before it goes public.";

  return { action, headline, reasons, platformNote };
}

/** Drop-off guesses kept inside the video, in order, one per second at most. */
export function cleanScrollOff(items: { atSec: number; reason: string }[], durationSec: number): { atSec: number; reason: string }[] {
  const seen = new Set<number>();
  return items
    .filter((i) => i.reason.trim() && i.atSec <= durationSec + 0.5)
    .map((i) => ({ atSec: Math.round(i.atSec * 10) / 10, reason: i.reason.trim() }))
    .sort((a, b) => a.atSec - b.atSec)
    .filter((i) => {
      const k = Math.floor(i.atSec);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, 4);
}

export function buildCheck(
  m: ContentCheckModelOutput,
  ctx: { platform: ContentCheckPlatform; niche: string; durationSec: number },
): ContentCheckDto {
  const fixes = [...new Set([m.hookFix, m.storyFix, ...m.fixes].filter((x): x is string => Boolean(x && x.trim())))].slice(0, 5);
  return {
    platform: ctx.platform,
    niche: ctx.niche,
    durationSec: ctx.durationSec,
    hook: { score: m.hookScore, rating: rate(m.hookScore, HOOK_STRONG), whatHappens: m.hookWhat, why: m.hookWhy, fix: m.hookFix, nicheFit: m.nicheFit },
    story: {
      score: m.storyScore,
      rating: rate(m.storyScore, STORY_STRONG),
      hook: m.storyHook,
      buildUp: m.storyBuildUp,
      payoff: m.storyPayoff,
      cta: m.storyCta,
      why: m.storyWhy,
      fix: m.storyFix,
    },
    scrollOff: cleanScrollOff(m.scrollOff, ctx.durationSec),
    decision: decide(m.hookScore, m.storyScore, ctx.platform),
    fixes,
    estimated: true,
    channelDiagnosis: null,
  };
}

/** Turns a Brand analyzer report into the short "what is wrong with the channel" block. */
export function diagnoseChannel(b: YoutubeBrandDto): ContentChannelDiagnosis {
  return {
    channelTitle: b.channel.title,
    overall: b.score.overall,
    parts: [...b.score.parts].sort((x, y) => x.score - y.score).map((p) => ({ label: p.label, score: p.score, note: p.note })),
    problems: b.improvements.slice(0, 4),
    strengths: b.strengths.slice(0, 2),
  };
}
