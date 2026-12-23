import { describe, expect, it } from "vitest";
import { ideaStage, igBriefSchema } from "@catgpt/types";
import { carouselPrompt, guideFrom, guideScript, productionNotes, reelScript } from "./ig-production-logic.js";

const scene = (over: object) => ({ durationSec: 4, visual: "gate opens", narration: "Welcome home", onScreenText: "Gate", camera: "wide, low angle", movement: "push in", ...over });
const brief = igBriefSchema.parse({
  title: "Morning walk",
  concept: "A parent walks to the park",
  hook: "Where will your children play?",
  script: "Welcome home. Kids play here.",
  scenes: [scene({}), scene({ camera: "close-up", movement: "follow", narration: "", onScreenText: "x".repeat(120), durationSec: 9 })],
  editing: "hard cuts",
  audio: "soft acoustic",
  caption: "Come and see",
  hashtags: ["#newhome"],
  cta: "DM us to visit",
});

describe("sending an idea to production", () => {
  it("builds a reel script with the written words and the nearest length", () => {
    const { script, durationSec } = reelScript(brief, false);
    expect(durationSec).toBe(15);
    expect(script).toMatchObject({ title: "Morning walk", hook: brief.hook, cta: brief.cta, caption: brief.caption, hashtags: ["#newhome"] });
    expect(script.scenes[0]).toMatchObject({ narration: "Welcome home", onScreenText: "Gate", visual: { source: "auto", prompt: "gate opens" } });
    expect(script.scenes[1]!.onScreenText.length).toBeLessThanOrEqual(90);
    expect(productionNotes(brief, "reel").join()).toContain("90 characters");
  });

  it("uses only brand cards for motion graphics", () => {
    expect(reelScript(brief, true).script.scenes.every((s) => s.visual.source === "graphic")).toBe(true);
  });

  it("maps camera words to the guide and keeps the original notes", () => {
    const guide = guideFrom(brief, "en");
    expect(guide.scenes[0]!.camera).toMatchObject({ shot: "wide", angle: "low", move: "push_in", notes: "wide, low angle. push in" });
    expect(guide.scenes[1]!.camera).toMatchObject({ shot: "close_up", move: "follow" });
    expect(guide.scenes[1]!.overlays.at(-1)).toMatchObject({ style: "cta", text: "DM us to visit" });
    expect(guide.scenes[0]).toMatchObject({ editing: "hard cuts", sound: "soft acoustic" });
    expect(guideScript(brief)).toContain("#newhome");
  });

  it("asks the carousel planner for the same points in the idea's language", () => {
    const prompt = carouselPrompt(brief, "te");
    expect(prompt).toContain("carousel of 4 slides");
    expect(prompt).toContain("in Telugu");
    expect(prompt).toContain("Gate: Welcome home");
  });

  it("reports the furthest stage reached", () => {
    expect(ideaStage({ status: "approved", productions: [] })).toBe("approved");
    expect(ideaStage({ status: "approved", productions: [{ status: "draft" }] })).toBe("approved");
    expect(ideaStage({ status: "suggested", productions: [{ status: "in_production" }] })).toBe("in_production");
    expect(ideaStage({ status: "approved", productions: [{ status: "in_production" }, { status: "completed" }] })).toBe("completed");
  });
});
