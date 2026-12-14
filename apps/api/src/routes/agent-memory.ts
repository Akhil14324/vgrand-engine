import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  AGENT_PROFILES,
  MEMORY_CATEGORY_IDS,
  MEMORY_SCOPES,
  MEMORY_SOURCES,
  agentConfigEntrySchema,
  effectiveProfile,
  getAgentMeta,
  memoryClearSchema,
  memoryCreateSchema,
  memoryImportSchema,
  memoryPatchSchema,
  resolveMemoryAccess,
  type AgentProfileDto,
} from "@catgpt/types";
import { HttpError, notFound, parseBody } from "../lib/errors.js";
import { findAccessibleBrand, findManageableBrand } from "../lib/brand.js";
import { loadSettings } from "../services/agents/core.js";
import { updateSettings } from "../services/agents/engine.js";
import {
  clearMemories,
  createMemory,
  decideMemory,
  deleteMemory,
  exportMemories,
  getMemory,
  importMemories,
  listMemories,
  memoryCounts,
  memoryUsedByTask,
  memoryVersions,
  resetAgentMemory,
  restoreMemoryVersion,
  shareMemory,
  updateMemory,
  type Viewer,
} from "../services/agents/memory.js";

const id = z.object({ id: z.string().uuid() });
const brandQ = z.object({ brandId: z.string().uuid() });
const bool = z.enum(["true", "false"]).transform((v) => v === "true");
const listQ = brandQ.extend({
  tab: z.enum(["all", "shared", "business", "campaign", "agent", "pinned", "pending"]).optional(),
  scope: z.enum(MEMORY_SCOPES).optional(),
  category: z.enum(MEMORY_CATEGORY_IDS).optional(),
  agentId: z.string().max(40).optional(),
  source: z.enum(MEMORY_SOURCES).optional(),
  enabled: bool.optional(),
  campaignId: z.string().uuid().optional(),
  q: z.string().max(200).optional(),
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

/** The profile fields an owner can reset to the built-in definition. */
const PROFILE_FIELDS = ["purpose", "responsibilities", "systemPrompt", "limitations", "decisionLogic", "behavior", "canRequest"] as const;

/**
 * Memory management and agent profiles. Same boundary as the rest of the
 * agents module: every route resolves the business through the brand access
 * rules first, so memory of one business is never visible from another. Any
 * member can read, add and edit their own entries; only the owner approves
 * suggestions, imports, clears, resets and edits agent definitions.
 */
export async function agentMemoryRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);
  const write = { config: { rateLimit: { max: 40, timeWindow: "1 minute" } } };
  const bulk = { config: { rateLimit: { max: 8, timeWindow: "1 minute" } } };

  const viewer = async (userId: string, brandId: string): Promise<Viewer> => {
    await findAccessibleBrand(userId, brandId);
    try {
      await findManageableBrand(userId, brandId);
      return { userId, isOwner: true };
    } catch {
      return { userId, isOwner: false };
    }
  };
  const ownerOnly = async (userId: string, brandId: string): Promise<Viewer> => {
    await findManageableBrand(userId, brandId);
    return { userId, isOwner: true };
  };
  const queryViewer = async (req: { userId: string; query: unknown }) => {
    const { brandId } = parseBody(brandQ, req.query);
    return { brandId, v: await viewer(req.userId, brandId) };
  };

  app.get("/agents/memories", async (req) => {
    const q = parseBody(listQ, req.query);
    const v = await viewer(req.userId, q.brandId);
    const { brandId, ...f } = q;
    return listMemories(brandId, v, f);
  });

  app.get("/agents/memories/summary", async (req) => {
    const { brandId, v } = await queryViewer(req);
    const s = await loadSettings(brandId);
    return { counts: await memoryCounts(brandId, v), mode: s.memoryMode, policy: s.memoryPolicy, canManage: v.isOwner };
  });

  app.post("/agents/memories", write, async (req, reply) => {
    const body = parseBody(memoryCreateSchema, req.body);
    const v = await viewer(req.userId, body.brandId);
    return reply.code(201).send(await createMemory(v, body));
  });

  app.get("/agents/memories/export", bulk, async (req) => {
    const { brandId, v } = await queryViewer(req);
    return exportMemories(brandId, v);
  });

  app.post("/agents/memories/import", bulk, async (req) => {
    const body = parseBody(memoryImportSchema, req.body);
    const v = await ownerOnly(req.userId, body.brandId);
    return importMemories(v, body);
  });

  app.post("/agents/memories/clear", bulk, async (req) => {
    const body = parseBody(memoryClearSchema, req.body);
    const v = await ownerOnly(req.userId, body.brandId);
    return clearMemories(body.brandId, body, v);
  });

  app.post("/agents/memories/reset-agent", bulk, async (req) => {
    const body = parseBody(brandQ.extend({ agentId: z.string().max(40), confirm: z.boolean().default(false) }), req.body);
    if (!getAgentMeta(body.agentId)) throw notFound("Agent not found");
    const v = await ownerOnly(req.userId, body.brandId);
    return resetAgentMemory(body.brandId, body.agentId, body.confirm, v);
  });

  app.get("/agents/memories/used", async (req) => {
    const q = parseBody(brandQ.extend({ taskId: z.string().uuid() }), req.query);
    await findAccessibleBrand(req.userId, q.brandId);
    return { items: await memoryUsedByTask(q.brandId, q.taskId) };
  });

  app.get("/agents/memories/:id", async (req) => {
    const { brandId, v } = await queryViewer(req);
    return getMemory(brandId, parseBody(id, req.params).id, v);
  });

  app.patch("/agents/memories/:id", write, async (req) => {
    const { brandId, v } = await queryViewer(req);
    return updateMemory(brandId, parseBody(id, req.params).id, parseBody(memoryPatchSchema, req.body), v);
  });

  app.delete("/agents/memories/:id", write, async (req, reply) => {
    const { brandId, v } = await queryViewer(req);
    await deleteMemory(brandId, parseBody(id, req.params).id, v);
    return reply.code(204).send();
  });

  app.get("/agents/memories/:id/versions", async (req) => {
    const { brandId, v } = await queryViewer(req);
    return { items: await memoryVersions(brandId, parseBody(id, req.params).id, v) };
  });

  app.post("/agents/memories/:id/restore", write, async (req) => {
    const { brandId, v } = await queryViewer(req);
    const { version } = parseBody(z.object({ version: z.number().int().min(1) }), req.body);
    return restoreMemoryVersion(brandId, parseBody(id, req.params).id, version, v);
  });

  app.post("/agents/memories/:id/decide", write, async (req) => {
    const { brandId } = parseBody(brandQ, req.query);
    const v = await ownerOnly(req.userId, brandId);
    const { decision } = parseBody(z.object({ decision: z.enum(["approve", "reject"]) }), req.body);
    return decideMemory(brandId, parseBody(id, req.params).id, decision, v);
  });

  /** Turn one agent's private memory into shared business memory. */
  app.post("/agents/memories/:id/share", write, async (req) => {
    const { brandId, v } = await queryViewer(req);
    return shareMemory(brandId, parseBody(id, req.params).id, v);
  });

  /* ------------------------------- agent profiles ------------------------------ */

  const profileOf = async (brandId: string, agentId: string): Promise<AgentProfileDto> => {
    if (!getAgentMeta(agentId) || !AGENT_PROFILES[agentId]) throw notFound("Agent not found");
    const s = await loadSettings(brandId);
    const cfg = s.agentConfig[agentId];
    const access = resolveMemoryAccess(agentId, cfg, s.memoryMode, s.memoryPolicy);
    const { mode, ...rest } = access;
    void rest;
    return {
      ...effectiveProfile(agentId, cfg),
      overrides: cfg ?? {},
      memory: { mode, inherited: !cfg?.memory?.mode || cfg.memory.mode === "inherit", canRead: access.canRead, canCreate: access.canCreate, canUpdate: access.canUpdate, canShare: access.canShare, maxContextTokens: access.maxContextTokens },
    };
  };
  const agentParam = z.object({ agentId: z.string().max(40) });

  app.get("/agents/profile/:agentId", async (req) => {
    const { brandId } = parseBody(brandQ, req.query);
    await findAccessibleBrand(req.userId, brandId);
    return profileOf(brandId, parseBody(agentParam, req.params).agentId);
  });

  app.patch("/agents/profile/:agentId", write, async (req) => {
    const { brandId } = parseBody(brandQ, req.query);
    await ownerOnly(req.userId, brandId);
    const { agentId } = parseBody(agentParam, req.params);
    if (!getAgentMeta(agentId)) throw notFound("Agent not found");
    const patch = parseBody(agentConfigEntrySchema, req.body);
    if (patch.canRequest?.some((a) => !getAgentMeta(a) || a === agentId)) throw new HttpError(400, "canRequest must list other agents from the catalogue");
    await updateSettings(req.userId, brandId, { agentConfig: { [agentId]: patch } });
    return profileOf(brandId, agentId);
  });

  /** Reset an agent's purpose and behavior to the built-in definition (memory permissions are kept). */
  app.delete("/agents/profile/:agentId", write, async (req) => {
    const { brandId } = parseBody(brandQ, req.query);
    await ownerOnly(req.userId, brandId);
    const { agentId } = parseBody(agentParam, req.params);
    if (!getAgentMeta(agentId)) throw notFound("Agent not found");
    const clear = Object.fromEntries(PROFILE_FIELDS.map((k) => [k, k === "responsibilities" || k === "canRequest" ? [] : ""]));
    await updateSettings(req.userId, brandId, { agentConfig: { [agentId]: clear } });
    return profileOf(brandId, agentId);
  });
}
