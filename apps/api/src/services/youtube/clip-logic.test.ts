import { describe, expect, it } from "vitest";
import { clipRenderProblem, clipRenderSchema, clipSubmissionSchema, findCreditLine, creditLine, withCredit } from "@catgpt/types";
import { buildClipArgs, sniffVideo, type ClipPlan } from "./clip-logic.js";

const head = (tag: string) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from(tag, "latin1")]);

describe("creator clip uploads", () => {
  it("accepts video containers only, so a playlist is never handed to ffmpeg", () => {
    expect(sniffVideo(head("ftypisom"))?.demuxer).toBe("mov");
    expect(sniffVideo(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]))?.demuxer).toBe("matroska");
    expect(sniffVideo(Buffer.from("#EXTM3U\n#EXTINF:1,\n"))).toBeNull();
    expect(sniffVideo(Buffer.from("ffconcat version 1.0\n"))).toBeNull();
  });

  it("needs the consent box and a name", () => {
    const ok = { creatorName: "  Asha <b> ", creatorHandle: "@asha", consent: "yes" };
    expect(clipSubmissionSchema.parse(ok).creatorName).toBe("Asha b");
    expect(clipSubmissionSchema.safeParse({ ...ok, consent: undefined }).success).toBe(false);
    expect(clipSubmissionSchema.safeParse({ ...ok, creatorHandle: "" }).success).toBe(false);
  });

  it("keeps the credit line in any description", () => {
    const credit = creditLine("Asha", "@asha");
    expect(withCredit("", credit)).toBe(credit);
    expect(withCredit(withCredit("Nice", credit), credit)).toBe(`Nice\n\n${credit}`);
    const long = withCredit("x".repeat(6000), credit);
    expect(long.length).toBe(5000);
    expect(findCreditLine(long)).toBe(credit);
  });

  it("asks for a reaction and enough of the clip", () => {
    const s = clipRenderSchema.parse({ layout: "stacked", title: "My take" });
    expect(clipRenderProblem(s, 20, false)).toContain("reaction");
    expect(clipRenderProblem(s, 20, true)).toBeNull();
    expect(clipRenderProblem({ ...s, trimStartSec: 18 }, 20, true)).toContain("seconds");
  });

  it("never crops the creator's picture and reads only local files", () => {
    const plan: ClipPlan = { clip: { file: "/a/source.mp4", hasAudio: true }, reaction: { file: "/a/reaction.webm", hasVideo: true, hasAudio: true }, overlay: "/a/o.png", out: "/a/out.mp4", layout: "stacked", startSec: 1, durationSec: 5, clipVolume: 0.3, threads: 2 };
    const args = buildClipArgs(plan);
    const filter = args[args.indexOf("-filter_complex") + 1]!;
    const clipPart = filter.split(";").find((p) => p.startsWith("[0:v]"))!;
    expect(clipPart).toContain("force_original_aspect_ratio=decrease");
    expect(clipPart).not.toContain("crop=");
    expect(filter).toContain("volume=0.30");
    expect(args.join(" ")).toContain("-protocol_whitelist file -f mov -i /a/source.mp4");
    expect(args.join(" ")).toContain("-protocol_whitelist file -f matroska -i /a/reaction.webm");
  });
});
