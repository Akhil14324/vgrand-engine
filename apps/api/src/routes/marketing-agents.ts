import type { FastifyInstance } from "fastify";
import { cardDecisionSchema, learningUpdateSchema, markPostedSchema, marketingChatSchema, marketingRuleSchema, teamPlanDecisionSchema, trackingLinkCreateSchema, visitUpdateSchema, type MarketingStreamEvent } from "@catgpt/types";
import { z } from "zod";
import { parseBody } from "../lib/errors.js";
import { createLinkForUser, listLinks } from "../services/marketing-agents/links.js";
import { sendReportNow } from "../services/marketing-agents/report.js";
import { latestObjections, refreshObjections } from "../services/marketing-agents/objections.js";
import { listVisits, updateVisit } from "../services/whatsapp/funnel.js";
import { getPerformance, markPosted, refreshPerformance } from "../services/marketing-agents/performance.js";
import { addRule, decideCard, decidePlan, deleteLearning, deleteRule, getState, getThread, runChat, toMessageDto, updateLearning } from "../services/marketing-agents/service.js";

const brandQuery = z.object({ brandId: z.string().min(1) });

/** Marketing Agents: five AI roles per brand, with chat, prediction cards and memory. */
export async function marketingAgentRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  app.get("/marketing-agents/state", async (req) => getState(req.userId, parseBody(brandQuery, req.query).brandId));

  app.get<{ Params: { id: string } }>("/marketing-agents/threads/:id", async (req) => getThread(req.userId, req.params.id));

  /**
   * Streams one agent turn as NDJSON (one MarketingStreamEvent per line):
   * status, thought and answer deltas, then "done" with the stored message.
   * Validation and access errors are normal JSON errors before the stream opens.
   */
  app.post("/marketing-agents/chat", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const input = parseBody(marketingChatSchema, req.body);
    let open = false;
    let closed = false;
    req.raw.on("close", () => {
      closed = true;
    });
    const send = (e: MarketingStreamEvent) => {
      if (!open) {
        open = true;
        void reply.hijack();
        reply.raw.writeHead(200, {
          "Content-Type": "application/x-ndjson; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          "X-Accel-Buffering": "no",
          "Access-Control-Allow-Origin": "*",
        });
      }
      // The browser may leave mid-answer; the turn still finishes and is saved.
      if (!closed) reply.raw.write(`${JSON.stringify(e)}\n`);
    };
    try {
      await runChat(req.userId, input, send);
    } catch (err) {
      if (!open) throw err; // nothing streamed yet: the normal error handler answers
      send({ type: "error", message: err instanceof Error ? err.message : "The agent failed" });
    }
    if (open) reply.raw.end();
    return reply;
  });

  app.post<{ Params: { id: string } }>("/marketing-agents/messages/:id/decision", async (req) =>
    decideCard(req.userId, req.params.id, parseBody(cardDecisionSchema, req.body)),
  );

  /** Tracking links: one WhatsApp link per reel/post/ad/QR, with leads, visits and sales per link. */
  app.get("/marketing-agents/links", async (req) => ({ items: await listLinks(req.userId, parseBody(brandQuery, req.query).brandId) }));
  app.post("/marketing-agents/links", async (req, reply) => {
    const b = parseBody(trackingLinkCreateSchema, req.body);
    return reply.code(201).send(await createLinkForUser(req.userId, b.brandId, b.label, b.kind));
  });

  /** Site visits booked through WhatsApp; the team marks visited / no-show / cancelled. */
  app.get("/marketing-agents/visits", async (req) => ({ items: await listVisits(req.userId, parseBody(brandQuery, req.query).brandId) }));
  app.patch<{ Params: { id: string } }>("/marketing-agents/visits/:id", async (req) => updateVisit(req.userId, req.params.id, parseBody(visitUpdateSchema, req.body).status));

  /** What buyers worry about, grouped from their WhatsApp messages. */
  app.get("/marketing-agents/objections", async (req) => {
    const { brandId } = parseBody(brandQuery, req.query);
    await getState(req.userId, brandId); // access check
    return { report: await latestObjections(brandId) };
  });
  app.post("/marketing-agents/objections", { config: { rateLimit: { max: 4, timeWindow: "1 minute" } } }, async (req) => ({
    report: await refreshObjections(req.userId, parseBody(brandQuery, req.body).brandId),
  }));

  /** Build and send this week's report now (it also goes out every Monday 9:00 India time). */
  app.post("/marketing-agents/report", { config: { rateLimit: { max: 3, timeWindow: "1 minute" } } }, async (req) =>
    sendReportNow(req.userId, parseBody(brandQuery, req.body).brandId),
  );

  /** Owner approves or rejects the Strategist's plan. Approving sends each agent its brief. */
  app.post<{ Params: { id: string } }>("/marketing-agents/messages/:id/plan", async (req) =>
    decidePlan(req.userId, req.params.id, parseBody(teamPlanDecisionSchema, req.body)),
  );

  /** Real post numbers (day 1 / day 7), competitor benchmarks, forecasts and the prediction track record. */
  app.get("/marketing-agents/performance", async (req) => getPerformance(req.userId, parseBody(brandQuery, req.query).brandId));

  app.post("/marketing-agents/performance/refresh", { config: { rateLimit: { max: 6, timeWindow: "1 minute" } } }, async (req) =>
    refreshPerformance(req.userId, parseBody(brandQuery, req.body).brandId),
  );

  /** Links a generated draft to the Instagram post it became, so its prediction is scored. */
  app.post<{ Params: { id: string } }>("/marketing-agents/messages/:id/posted", async (req) =>
    toMessageDto(await markPosted(req.userId, req.params.id, parseBody(markPostedSchema, req.body).mediaId)),
  );

  app.post("/marketing-agents/rules", async (req, reply) => {
    const b = parseBody(marketingRuleSchema, req.body);
    return reply.code(201).send(await addRule(req.userId, b.brandId, b.text));
  });

  app.delete<{ Params: { id: string } }>("/marketing-agents/rules/:id", async (req, reply) => {
    await deleteRule(req.userId, req.params.id);
    return reply.code(204).send();
  });

  app.patch<{ Params: { id: string } }>("/marketing-agents/learnings/:id", async (req) => {
    await updateLearning(req.userId, req.params.id, parseBody(learningUpdateSchema, req.body).status);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>("/marketing-agents/learnings/:id", async (req, reply) => {
    await deleteLearning(req.userId, req.params.id);
    return reply.code(204).send();
  });
}
