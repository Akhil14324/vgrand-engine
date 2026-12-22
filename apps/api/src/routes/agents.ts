import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "@catgpt/db";
import {
  agentSettingsPatchSchema,
  answerTaskSchema,
  assignTaskSchema,
  decideApprovalSchema,
  startCampaignSchema,
  type ActivityDto,
  type AgentMessageDto,
} from "@catgpt/types";
import { parseBody } from "../lib/errors.js";
import { findAccessibleBrand, findManageableBrand } from "../lib/brand.js";
import { loadSettings } from "../services/agents/core.js";
import {
  answerTask,
  assignTask,
  campaignDetail,
  decideApproval,
  globalControl,
  listCampaigns,
  overview,
  retryTask,
  setCampaignState,
  startCampaign,
  toApprovalDto,
  toTaskDto,
  toTaskDtos,
  updateSettings,
  usageSummary,
} from "../services/agents/engine.js";

const id = z.object({ id: z.string().uuid() });
const brandQ = z.object({ brandId: z.string().uuid() });
const page = z.object({ brandId: z.string().uuid(), cursor: z.string().uuid().optional(), limit: z.coerce.number().int().min(1).max(50).default(25) });

/** True when the user owns the business (own brand, or owner of its workspace). */
async function canManage(userId: string, brandId: string): Promise<boolean> {
  try {
    await findManageableBrand(userId, brandId);
    return true;
  } catch {
    return false;
  }
}

async function managedBrandIds(userId: string): Promise<string[]> {
  const rows = await prisma.brand.findMany({ where: { OR: [{ userId }, { workspace: { userId } }] }, select: { id: true }, take: 200 });
  return rows.map((b) => b.id);
}

/**
 * Marketing Agents. Every route resolves the business through the existing
 * brand access rules first (404 for anything not yours), so one business or
 * workspace can never read or act on another's agents, memory or approvals.
 * Roles: any member can view, start campaigns and assign tasks; only the owner
 * can change settings/authorizations, decide approvals, resume and edit sensitive memory.
 */
export async function agentRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);
  const write = { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } };
  const heavy = { config: { rateLimit: { max: 8, timeWindow: "1 minute" } } };

  const read = async (req: { userId: string; query: unknown }) => {
    const { brandId } = parseBody(brandQ, req.query);
    await findAccessibleBrand(req.userId, brandId);
    return brandId;
  };
  const owner = async (req: { userId: string; query: unknown }) => {
    const { brandId } = parseBody(brandQ, req.query);
    await findManageableBrand(req.userId, brandId);
    return brandId;
  };

  app.get("/agents/overview", async (req) => {
    const brandId = await read(req);
    return overview(req.userId, brandId, await canManage(req.userId, brandId));
  });

  app.patch("/agents/settings", write, async (req) => {
    const brandId = await owner(req);
    await updateSettings(req.userId, brandId, parseBody(agentSettingsPatchSchema, req.body));
    return { ...(await loadSettings(brandId)), canManage: true };
  });

  /* campaigns */
  app.post("/agents/campaigns", heavy, async (req, reply) => {
    const body = parseBody(startCampaignSchema, req.body);
    await findAccessibleBrand(req.userId, body.brandId);
    const c = await startCampaign(req.userId, body.brandId, body.objective, { onlyAgents: body.onlyAgents, budgetUsd: body.budgetUsd, requestKey: body.requestKey });
    return reply.code(201).send(await campaignDetail(body.brandId, c.id));
  });

  app.get("/agents/campaigns", async (req) => listCampaigns(await read(req), 30));

  app.get("/agents/campaigns/:id", async (req) => {
    const brandId = await read(req);
    return campaignDetail(brandId, parseBody(id, req.params).id);
  });

  app.post("/agents/campaigns/:id/:action", write, async (req) => {
    const { action } = parseBody(z.object({ action: z.enum(["pause", "resume", "stop"]) }), req.params);
    const brandId = action === "resume" ? await owner(req) : await read(req);
    await setCampaignState(req.userId, brandId, parseBody(id, req.params).id, action);
    return campaignDetail(brandId, parseBody(id, req.params).id);
  });

  /* tasks */
  app.post("/agents/tasks", write, async (req, reply) => {
    const body = parseBody(assignTaskSchema, req.body);
    await findAccessibleBrand(req.userId, body.brandId);
    const t = await assignTask(req.userId, body.brandId, body.agentId, body.instruction, body.campaignId, body.requestKey);
    return reply.code(201).send(toTaskDto(t));
  });

  app.get("/agents/tasks", async (req) => {
    const q = parseBody(page.extend({ agentId: z.string().max(40).optional(), status: z.string().max(20).optional(), campaignId: z.string().uuid().optional() }), req.query);
    await findAccessibleBrand(req.userId, q.brandId);
    const rows = await prisma.agentTask.findMany({
      where: { brandId: q.brandId, ...(q.agentId ? { agentId: q.agentId } : {}), ...(q.status ? { status: q.status } : {}), ...(q.campaignId ? { campaignId: q.campaignId } : {}) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    });
    const more = rows.length > q.limit;
    const items = rows.slice(0, q.limit);
    return { items: await toTaskDtos(q.brandId, items), nextCursor: more ? items[items.length - 1]!.id : null };
  });

  app.post("/agents/tasks/:id/answer", write, async (req) => {
    const brandId = await read(req);
    await answerTask(req.userId, brandId, parseBody(id, req.params).id, parseBody(answerTaskSchema, req.body).answer);
    return { ok: true };
  });

  app.post("/agents/tasks/:id/retry", write, async (req) => {
    const brandId = await read(req);
    await retryTask(req.userId, brandId, parseBody(id, req.params).id);
    return { ok: true };
  });

  /* approvals */
  app.get("/agents/approvals", async (req) => {
    const q = parseBody(page.extend({ status: z.enum(["pending", "approved", "rejected"]).optional() }), req.query);
    await findAccessibleBrand(req.userId, q.brandId);
    const rows = await prisma.agentApproval.findMany({
      where: { brandId: q.brandId, ...(q.status ? { status: q.status } : {}) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    });
    const items = rows.slice(0, q.limit);
    return { items: items.map(toApprovalDto), nextCursor: rows.length > q.limit ? items[items.length - 1]!.id : null };
  });

  app.post("/agents/approvals/:id/decide", write, async (req) => {
    const brandId = await owner(req);
    const body = parseBody(decideApprovalSchema, req.body);
    await decideApproval(req.userId, brandId, parseBody(id, req.params).id, body.decision, body.note);
    return { ok: true };
  });

  /* communication history + activity feed */
  app.get("/agents/messages", async (req) => {
    const q = parseBody(page.extend({ campaignId: z.string().uuid().optional(), agentId: z.string().max(40).optional() }), req.query);
    await findAccessibleBrand(req.userId, q.brandId);
    const rows = await prisma.agentMessage.findMany({
      where: { brandId: q.brandId, ...(q.campaignId ? { campaignId: q.campaignId } : {}), ...(q.agentId ? { OR: [{ fromAgent: q.agentId }, { toAgent: q.agentId }] } : {}) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: q.limit + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    });
    const items = rows.slice(0, q.limit);
    const dto: AgentMessageDto[] = items.map((m) => ({ id: m.id, campaignId: m.campaignId, taskId: m.taskId, from: m.fromAgent, to: m.toAgent, kind: m.kind, subject: m.subject, body: m.body, createdAt: m.createdAt.toISOString() }));
    return { items: dto, nextCursor: rows.length > q.limit ? items[items.length - 1]!.id : null };
  });

  app.get("/agents/activity", async (req) => {
    const brandId = await read(req);
    const [msgs, appr] = await Promise.all([
      prisma.agentMessage.findMany({ where: { brandId }, orderBy: { createdAt: "desc" }, take: 40 }),
      prisma.agentApproval.findMany({ where: { brandId, status: { not: "pending" } }, orderBy: { decidedAt: "desc" }, take: 10 }),
    ]);
    const feed: ActivityDto[] = [
      ...msgs.map((m) => ({ id: `m${m.id}`, at: m.createdAt.toISOString(), kind: "message" as const, agentId: m.fromAgent, text: `${m.fromAgent} → ${m.toAgent}: ${m.subject}`, campaignId: m.campaignId })),
      ...appr.map((a) => ({ id: `a${a.id}`, at: (a.decidedAt ?? a.createdAt).toISOString(), kind: "approval" as const, agentId: a.agentId, text: `${a.status === "approved" ? "Approved" : "Rejected"}: ${a.summary}`, campaignId: a.campaignId })),
    ]
      .sort((x, y) => +new Date(y.at) - +new Date(x.at))
      .slice(0, 40);
    return { items: feed };
  });

  app.get("/agents/usage", async (req) => usageSummary(await read(req)));

  app.get("/agents/audit", async (req) => {
    const q = parseBody(page, req.query);
    await findManageableBrand(req.userId, q.brandId);
    const rows = await prisma.agentAudit.findMany({ where: { brandId: q.brandId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: q.limit + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}) });
    const items = rows.slice(0, q.limit);
    return { items: items.map((a) => ({ id: a.id, action: a.action, target: a.target, detail: a.detail, userId: a.userId, createdAt: a.createdAt.toISOString() })), nextCursor: rows.length > q.limit ? items[items.length - 1]!.id : null };
  });

  /* Pause, resume or stop everything, across every business the user owns */
  app.post("/agents/global/:action", write, async (req) => {
    const { action } = parseBody(z.object({ action: z.enum(["pause", "resume", "stop"]) }), req.params);
    const ids = await managedBrandIds(req.userId);
    await globalControl(req.userId, ids, action);
    return { ok: true, businesses: ids.length };
  });
}
