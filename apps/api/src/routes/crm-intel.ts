import type { FastifyInstance } from "fastify";
import {
  crmAnalyticsQuerySchema,
  crmAssistantSchema,
  crmAutomationInputSchema,
  crmAutomationUpdateSchema,
  crmInsightSchema,
  crmLeadAiSchema,
  crmPipelineBoardSchema,
  crmPipelineInputSchema,
  crmPipelineUpdateSchema,
  crmSettingsSaveSchema,
} from "@catgpt/types";
import { z } from "zod";
import { parseBody } from "../lib/errors.js";
import { crmAnalytics, exportAnalytics } from "../services/crm/analytics.js";
import { crmAssistant, leadAi, saveInsight } from "../services/crm/assistant.js";
import { createAutomation, deleteAutomation, listAutomations, listRuns, updateAutomation } from "../services/crm/automation.js";
import { pipelineBoard } from "../services/crm/board.js";
import { listDuplicates } from "../services/crm/duplicates.js";
import { createPipeline, deletePipeline, getSettings, listPipelines, rescoreBrand, saveSettings, updatePipeline } from "../services/crm/intel.js";
import { completeFollowUp, getLead } from "../services/crm/service.js";

const brandQuery = z.object({ brandId: z.string().min(1) });

/**
 * CRM intelligence: settings (temperatures, scoring, colours, column rules), pipelines and the
 * Pipeline view, automations, duplicates, analytics and the CRM assistant. Access rules live in
 * the services: members read and work leads; the brand or workspace owner changes settings,
 * pipelines and automations, and exports reports.
 */
export async function crmIntelRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  app.get("/crm/settings", async (req) => getSettings(req.userId, parseBody(brandQuery, req.query).brandId));
  app.put("/crm/settings", async (req) => saveSettings(req.userId, parseBody(crmSettingsSaveSchema, req.body)));
  /** Work out every lead's score again now (owner). */
  app.post("/crm/rescore", async (req) => rescoreBrand(req.userId, parseBody(brandQuery, req.body).brandId));

  app.get("/crm/pipelines", async (req) => listPipelines(req.userId, parseBody(brandQuery, req.query).brandId));
  app.post("/crm/pipelines", async (req, reply) => reply.code(201).send(await createPipeline(req.userId, parseBody(crmPipelineInputSchema, req.body))));
  app.patch<{ Params: { id: string } }>("/crm/pipelines/:id", async (req) => updatePipeline(req.userId, req.params.id, parseBody(crmPipelineUpdateSchema, req.body)));
  app.delete<{ Params: { id: string } }>("/crm/pipelines/:id", async (req) => deletePipeline(req.userId, req.params.id));
  app.get("/crm/pipeline-board", async (req) => pipelineBoard(req.userId, parseBody(crmPipelineBoardSchema, req.query)));

  app.get("/crm/automations", async (req) => listAutomations(req.userId, parseBody(brandQuery, req.query).brandId));
  app.get("/crm/automations/runs", async (req) => {
    const q = parseBody(brandQuery.extend({ automationId: z.string().max(60).optional() }), req.query);
    return listRuns(req.userId, q.brandId, q.automationId);
  });
  app.post("/crm/automations", async (req, reply) => reply.code(201).send(await createAutomation(req.userId, parseBody(crmAutomationInputSchema, req.body))));
  app.patch<{ Params: { id: string } }>("/crm/automations/:id", async (req) => updateAutomation(req.userId, req.params.id, parseBody(crmAutomationUpdateSchema, req.body)));
  app.delete<{ Params: { id: string } }>("/crm/automations/:id", async (req, reply) => {
    await deleteAutomation(req.userId, req.params.id);
    return reply.code(204).send();
  });

  app.get("/crm/duplicates", async (req) => listDuplicates(req.userId, parseBody(brandQuery, req.query).brandId));

  app.post("/crm/analytics", async (req) => crmAnalytics(req.userId, parseBody(crmAnalyticsQuerySchema, req.body)));
  app.post("/crm/analytics/export", async (req, reply) => {
    const f = await exportAnalytics(req.userId, parseBody(crmAnalyticsQuerySchema, req.body));
    return reply
      .type(f.mime)
      .header("Content-Disposition", `attachment; filename="${f.fileName.replace(/[^\x20-\x7e]|"/g, "_")}"; filename*=UTF-8''${encodeURIComponent(f.fileName)}`)
      .send(f.file);
  });

  app.post("/crm/assistant", async (req) => crmAssistant(req.userId, parseBody(crmAssistantSchema, req.body)));
  app.post<{ Params: { id: string } }>("/crm/leads/:id/ai", async (req) => leadAi(req.userId, req.params.id, parseBody(crmLeadAiSchema, req.body)));
  app.post("/crm/insights", async (req, reply) => reply.code(201).send(await saveInsight(req.userId, parseBody(crmInsightSchema, req.body))));

  /** The follow-up is done: logged, and a repeating one moves to its next date. */
  app.post<{ Params: { id: string } }>("/crm/leads/:id/followup-done", async (req) => {
    const body = parseBody(z.object({ note: z.string().trim().max(1000).optional(), today: z.string().date() }), req.body);
    await completeFollowUp(req.userId, req.params.id, body);
    return getLead(req.userId, req.params.id);
  });
}
