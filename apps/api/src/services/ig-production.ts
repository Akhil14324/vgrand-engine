import { Prisma, prisma, type IgProduction } from "@catgpt/db";
import {
  briefFromIdea,
  estimateReelCost,
  REEL_COST_RATES,
  reelSettingsSchema,
  type IgBrief,
  type IgIdeaContent,
  type IgIdeaEvidence,
  type IgProductionDto,
  type IgProductionFormat,
  type IgProductionStatus,
} from "@catgpt/types";
import { badRequest, HttpError, notFound } from "../lib/errors.js";
import { setupScopeKey } from "./guava-content.js";
import { carouselPrompt, carouselSlidesFor, guideFrom, guideScript, productionNotes, reelScript } from "./ig-production-logic.js";
import { createReelFromScript, reelOptions } from "./shorts/reel-service.js";
import { createGuide } from "./shooting-guide/service.js";

/**
 * Sends approved Reel ideas to the tools that already make content. Nothing here calls
 * a paid service: the draft and the project are copies of text, and each tool asks
 * before it renders. A carousel is started by the web app through the image pipeline
 * with this draft's request key, then found here by that key.
 */

const CLAIM_MS = 2 * 60_000;
export const requestKeyFor = (id: string) => `igprod-${id}`;

/** Whose account a workspace's carousels are made in: its owner's. */
async function ownerOf(userId: string, workspaceId: string | null) {
  if (!workspaceId) return userId;
  return (await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { userId: true } })).userId;
}

async function own(userId: string, workspaceId: string | null, id: string) {
  const row = await prisma.igProduction.findFirst({ where: { id, scopeKey: setupScopeKey(userId, workspaceId) } });
  if (!row) throw notFound("Draft not found");
  return row;
}

/** An idea can only go to production while it is approved and has its full script. */
async function sendable(userId: string, workspaceId: string | null, ideaId: string) {
  const idea = await prisma.igReelIdea.findFirst({ where: { id: ideaId, scopeKey: setupScopeKey(userId, workspaceId) } });
  if (!idea) throw notFound("Idea not found");
  const content = idea.content as unknown as IgIdeaContent;
  if (idea.status !== "approved") throw badRequest("Approve the idea first.");
  if (!content.full) throw badRequest("Write the full script first.");
  return { idea, content: { ...content, full: content.full } };
}

export async function createProduction(userId: string, workspaceId: string | null, ideaId: string, format: IgProductionFormat): Promise<{ id: string }> {
  const existing = await prisma.igProduction.findFirst({ where: { ideaId, format, scopeKey: setupScopeKey(userId, workspaceId) } });
  if (existing) return { id: existing.id };
  const { idea, content } = await sendable(userId, workspaceId, ideaId);
  const where = { ideaId_format: { ideaId, format } };
  const row = await prisma.igProduction.upsert({
    where,
    update: {},
    create: {
      scopeKey: idea.scopeKey,
      brandId: idea.brandId,
      userId,
      ideaId,
      format,
      language: idea.language,
      brief: briefFromIdea(content) as unknown as Prisma.InputJsonValue,
      // A copy: later changes to the idea don't move the evidence this was based on.
      evidence: { ...(idea.evidence as unknown as IgIdeaEvidence), why: content.why } as unknown as Prisma.InputJsonValue,
    },
  });
  return { id: row.id };
}

export async function updateProduction(userId: string, workspaceId: string | null, id: string, brief: IgBrief, base: string) {
  const row = await own(userId, workspaceId, id);
  // Editable while nothing has been made from it, including after its project was deleted.
  const made = (await projectOf(row, await ownerOf(userId, workspaceId))).projectId;
  const saved = made
    ? { count: 0 }
    : await prisma.igProduction.updateMany({
        where: { id, updatedAt: new Date(base) },
        data: { brief: brief as unknown as Prisma.InputJsonValue, projectId: null, startedAt: null, startedById: null, completedAt: null },
      });
  if (!saved.count) throw new HttpError(409, "This draft was changed or sent by someone else. Reload and try again.");
}

/** Makes the reel or guide from the draft. Free: the tool's own button starts any paid work. */
export async function createProject(userId: string, workspaceId: string | null, id: string) {
  const row = await own(userId, workspaceId, id);
  if (row.format === "carousel") throw badRequest("Carousels are started from the draft itself.");
  if (row.projectId && (await exists(row))) return;
  await sendable(userId, workspaceId, row.ideaId);
  // Claimed first, so two presses make one project.
  const claimed = await prisma.igProduction.updateMany({
    // The version that was read, so an edit saved meanwhile isn't left out.
    where: { id, updatedAt: row.updatedAt, OR: [{ startedAt: null }, { startedAt: { lt: new Date(Date.now() - CLAIM_MS) } }, { projectId: { not: null } }] },
    data: { startedAt: new Date(), startedById: userId, completedAt: null },
  });
  if (!claimed.count) return;
  try {
    const brief = row.brief as unknown as IgBrief;
    let projectId: string;
    if (row.format === "guide") {
      projectId = (await createGuide(userId, { script: guideScript(brief), guide: guideFrom(brief, row.language) })).id;
    } else {
      const motion = row.format === "motion";
      const { script, durationSec } = reelScript(brief, motion);
      projectId = await createReelFromScript(userId, {
        brandId: row.brandId,
        topic: `${brief.title}. ${brief.concept}`.slice(0, 1000),
        language: row.language === "te" ? "te" : "en",
        durationSec,
        script,
        settings: motion ? { allowAiImages: false, allowAiVideo: false } : {},
      });
    }
    await prisma.igProduction.update({ where: { id }, data: { projectId } });
  } catch (err) {
    await prisma.igProduction.update({ where: { id }, data: { startedAt: null, startedById: null } });
    throw err;
  }
}

export async function completeProduction(userId: string, workspaceId: string | null, id: string) {
  const row = await own(userId, workspaceId, id);
  if (row.format !== "guide" || !row.projectId) throw badRequest("Only a created shooting guide is marked complete by hand.");
  await prisma.igProduction.update({ where: { id }, data: { completedAt: new Date() } });
}

async function exists(row: IgProduction) {
  const where = { id: row.projectId! };
  if (row.format === "guide") return !!(await prisma.shootingGuide.findUnique({ where, select: { id: true } }));
  if (row.format === "carousel") return !!(await prisma.carousel.findUnique({ where, select: { id: true } }));
  return !!(await prisma.shortsReel.findUnique({ where, select: { id: true } }));
}

interface Project {
  status: IgProductionStatus;
  projectId: string | null;
  userId: string | null;
  conversationId: string | null;
}

/** Where a draft stands, read from the project itself. A deleted project puts it back to draft. */
async function projectOf(row: IgProduction, ownerId: string): Promise<Project> {
  const none: Project = { status: "draft", projectId: null, userId: null, conversationId: null };
  const status = (done: boolean): IgProductionStatus => (done ? "completed" : "in_production");
  if (row.format === "carousel") {
    const c = await prisma.carousel.findFirst({
      where: { userId: ownerId, requestKey: requestKeyFor(row.id) },
      select: { id: true, userId: true, status: true, generation: { select: { conversationId: true } }, _count: { select: { slides: true } } },
    });
    if (!c) return none;
    // Planning failed before any slide: nothing to reopen, so free the key for another try.
    if (c.status === "failed" && !c._count.slides) {
      await prisma.carousel.update({ where: { id: c.id }, data: { requestKey: null } });
      return none;
    }
    if (row.projectId !== c.id) await prisma.igProduction.update({ where: { id: row.id }, data: { projectId: c.id, startedById: c.userId, startedAt: new Date() } });
    return { status: status(c.status === "completed"), projectId: c.id, userId: c.userId, conversationId: c.generation.conversationId };
  }
  if (!row.projectId) return none;
  const where = { id: row.projectId };
  if (row.format === "guide") {
    const g = await prisma.shootingGuide.findUnique({ where, select: { userId: true } });
    return g ? { status: status(!!row.completedAt), projectId: row.projectId, userId: g.userId, conversationId: null } : none;
  }
  const r = await prisma.shortsReel.findUnique({ where, select: { userId: true, status: true } });
  return r ? { status: status(r.status === "completed"), projectId: row.projectId, userId: r.userId, conversationId: null } : none;
}

const hrefFor = (format: string, id: string) => (format === "guide" ? `/tools/shooting-guide?id=${id}` : format === "carousel" ? null : `/shorts/reels/${id}?edit=1`);

/** The drafts of one business, for the Recommendations tab. */
export async function listProductions(userId: string, workspaceId: string | null, brandId: string): Promise<IgProductionDto[]> {
  const rows = await prisma.igProduction.findMany({ where: { scopeKey: setupScopeKey(userId, workspaceId), brandId }, orderBy: { createdAt: "asc" }, take: 400 });
  if (!rows.length) return [];
  const ownerId = await ownerOf(userId, workspaceId);
  const features = (await reelOptions(userId)).features;
  return Promise.all(
    rows.map(async (row) => {
      const format = row.format as IgProductionFormat;
      const brief = row.brief as unknown as IgBrief;
      const project = await projectOf(row, ownerId);
      const open = !project.projectId;
      let estimate: IgProductionDto["estimate"] = null;
      if (open && format === "guide") estimate = { minUsd: 0, maxUsd: 0 };
      else if (open && format === "carousel") estimate = { minUsd: 0, maxUsd: carouselSlidesFor(brief) * REEL_COST_RATES.aiImageUsd };
      else if (open) {
        const motion = format === "motion";
        const { script } = reelScript(brief, motion);
        const total = estimateReelCost({
          scenes: script.scenes.map((s) => ({ narrationChars: s.narration.length, source: s.visual.source, durationSec: s.durationSec, cachedVisual: false, cachedVoice: false })),
          settings: reelSettingsSchema.parse(motion ? { allowAiImages: false } : {}),
          features: { ...features, elevenlabs: features.voice.elevenlabs, openai: features.voice.openai },
          includeScript: false,
          aiVideoPerSecUsd: null,
        });
        estimate = { minUsd: total.minUsd, maxUsd: total.maxUsd };
      }
      return {
        id: row.id,
        ideaId: row.ideaId,
        format,
        status: project.status,
        brief,
        projectId: project.projectId,
        // Reels and guides are private to whoever made them.
        href: project.projectId && project.userId === userId ? hrefFor(format, project.projectId) : null,
        conversationId: project.userId === userId ? project.conversationId : null,
        notes: productionNotes(brief, format),
        estimate,
        carousel: format === "carousel" ? { prompt: carouselPrompt(brief, row.language), slides: carouselSlidesFor(brief), requestKey: requestKeyFor(row.id) } : null,
        updatedAt: row.updatedAt.toISOString(),
      };
    }),
  );
}
