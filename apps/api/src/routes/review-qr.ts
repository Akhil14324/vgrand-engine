import type { FastifyInstance } from "fastify";
import {
  reviewCopiedSchema,
  reviewFeedbackSchema,
  reviewFeedbackStatusSchema,
  reviewLocationCreateSchema,
  reviewLocationUpdateSchema,
  reviewRateSchema,
} from "@catgpt/types";
import { z } from "zod";
import { parseBody } from "../lib/errors.js";
import {
  createLocation,
  dashboard,
  deleteLocation,
  markCopied,
  openPublic,
  rate,
  setFeedbackStatus,
  submitFeedback,
  updateLocation,
} from "../services/review-qr/service.js";

const brandQuery = z.object({ brandId: z.string().min(1) });
/** Customers are anonymous, so they are limited per IP; rating spends an AI call. */
const publicLimit = (max: number) => ({ config: { rateLimit: { max, timeWindow: "1 minute" } } });

/** Owner side (authenticated). */
export async function reviewQrRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  app.get("/review-qr", async (req) => dashboard(req.userId, parseBody(brandQuery, req.query).brandId));
  app.post("/review-qr/locations", async (req, reply) => reply.code(201).send(await createLocation(req.userId, parseBody(reviewLocationCreateSchema, req.body))));
  app.patch<{ Params: { id: string } }>("/review-qr/locations/:id", async (req) => updateLocation(req.userId, req.params.id, parseBody(reviewLocationUpdateSchema, req.body)));
  app.delete<{ Params: { id: string } }>("/review-qr/locations/:id", async (req, reply) => {
    await deleteLocation(req.userId, req.params.id);
    return reply.code(204).send();
  });
  app.patch<{ Params: { id: string } }>("/review-qr/feedback/:id", async (req, reply) => {
    await setFeedbackStatus(req.userId, req.params.id, parseBody(reviewFeedbackStatusSchema, req.body).status);
    return reply.code(204).send();
  });
}

/** Customer side: opened from the QR code, no login. */
export async function reviewQrPublicRoutes(app: FastifyInstance) {
  app.get<{ Params: { slug: string } }>("/r/:slug", publicLimit(60), async (req) => openPublic(req.params.slug));
  app.post<{ Params: { slug: string } }>("/r/:slug/rate", publicLimit(12), async (req) => rate(req.params.slug, parseBody(reviewRateSchema, req.body).rating));
  app.post<{ Params: { id: string } }>("/r/submissions/:id/copied", publicLimit(20), async (req) => markCopied(req.params.id, parseBody(reviewCopiedSchema, req.body).text));
  app.post<{ Params: { id: string } }>("/r/submissions/:id/feedback", publicLimit(10), async (req, reply) => {
    await submitFeedback(req.params.id, parseBody(reviewFeedbackSchema, req.body));
    return reply.code(204).send();
  });
}
