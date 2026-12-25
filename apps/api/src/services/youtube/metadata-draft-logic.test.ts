import { describe, expect, it } from "vitest";
import { youtubeMetadataDraftSchema } from "@catgpt/types";
import { cleanDraft } from "./metadata-draft-logic.js";

describe("cleanDraft", () => {
  it("strips angle brackets and tidies blank lines", () => {
    const d = cleanDraft({ description: "Line <b>one</b>\r\n\r\n\r\n\r\nLine two", tags: [] }, "video");
    expect(d.description).toBe("Line bone/b\n\nLine two");
  });

  it("adds #Shorts to a short, once", () => {
    expect(cleanDraft({ description: "Cute pup", tags: [] }, "short").description).toBe("Cute pup\n\n#Shorts");
    expect(cleanDraft({ description: "Cute pup #shorts", tags: [] }, "short").description).toBe("Cute pup #shorts");
    expect(cleanDraft({ description: "Cute pup", tags: [] }, "video").description).toBe("Cute pup");
  });

  it("keeps at most five hashtags", () => {
    const d = cleanDraft({ description: "x #a #b #c #d #e #f #g", tags: [] }, "video");
    expect((d.description.match(/#\w+/g) ?? []).length).toBe(5);
  });

  it("cleans tags: no hashtags, no duplicates, 500 character cap", () => {
    const many = Array.from({ length: 80 }, (_, i) => `tag number ${i} with some words`);
    const d = cleanDraft({ description: "", tags: ["#Dogs", "dogs", "puppy", 7, ...many] }, "video");
    expect(d.tags.slice(0, 2)).toEqual(["Dogs", "puppy"]);
    expect(d.tags.join(",").length).toBeLessThanOrEqual(520);
  });

  it("copes with a malformed answer", () => {
    expect(cleanDraft({}, "video")).toEqual({ description: "", tags: [] });
    expect(cleanDraft({ description: 5, tags: "x" }, "video")).toEqual({ description: "", tags: [] });
  });
});

describe("youtubeMetadataDraftSchema", () => {
  it("needs a real title and a kind", () => {
    expect(youtubeMetadataDraftSchema.safeParse({ title: "Golden puppy meets the sea", kind: "short" }).success).toBe(true);
    expect(youtubeMetadataDraftSchema.safeParse({ title: "ab", kind: "short" }).success).toBe(false);
    expect(youtubeMetadataDraftSchema.safeParse({ title: "A fine title", kind: "reel" }).success).toBe(false);
  });
});
