import { createWriteStream } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import type { FastifyInstance } from "fastify";
import { renderCreatorStripSchema, updateCreatorStripSchema } from "@catgpt/types";
import { HttpError, parseBody } from "../lib/errors.js";
import {
  createFromUpload,
  deleteStrip,
  getStrip,
  listStrips,
  maxUploadMb,
  previewStrip,
  startStripRender,
  stripFilePath,
  stripOptions,
  updateStrip,
} from "../services/creator-strip/service.js";
import { storageRoot, verifyFileSignature } from "../services/shorts/storage.js";
import { sendFile } from "./shorts-public.js";

/**
 * Creator Strip: a creator's video or post image in, the same file with our
 * brand strip burned in out. Rendering runs on the server as a background job.
 */
export async function creatorStripRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  app.get("/creator-strips/options", async (req) => stripOptions(req.userId));

  app.get("/creator-strips", async (req) => ({ items: await listStrips(req.userId) }));

  /** Upload the creator's video/image (multipart, one file). Creates a draft with last-used settings. */
  app.post("/creator-strips", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const limit = maxUploadMb() * 1024 * 1024;
    const dir = path.join(storageRoot(), ".uploads");
    await mkdir(dir, { recursive: true });
    const file = await req.file({ limits: { fileSize: limit, files: 1 } });
    if (!file) throw new HttpError(400, "No file in the upload");
    const tmp = path.join(dir, randomUUID());
    try {
      await pipeline(file.file, createWriteStream(tmp));
      if (file.file.truncated) throw new HttpError(413, `File is larger than ${maxUploadMb()} MB`);
      return reply.code(201).send(await createFromUpload(req.userId, tmp, file.filename || "upload"));
    } finally {
      await rm(tmp, { force: true });
    }
  });

  app.get<{ Params: { id: string } }>("/creator-strips/:id", async (req) => getStrip(req.userId, req.params.id));

  app.patch<{ Params: { id: string } }>("/creator-strips/:id", async (req) =>
    updateStrip(req.userId, req.params.id, parseBody(updateCreatorStripSchema, req.body)),
  );

  /** Saves settings and returns a still with every strip in place. */
  app.post<{ Params: { id: string } }>("/creator-strips/:id/preview", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) =>
    previewStrip(req.userId, req.params.id, parseBody(renderCreatorStripSchema, req.body)),
  );

  /** Saves settings and queues the render. Poll GET /creator-strips/:id. */
  app.post<{ Params: { id: string } }>("/creator-strips/:id/render", async (req, reply) =>
    reply.code(202).send(await startStripRender(req.userId, req.params.id, parseBody(renderCreatorStripSchema, req.body))),
  );

  app.delete<{ Params: { id: string } }>("/creator-strips/:id", async (req, reply) => {
    await deleteStrip(req.userId, req.params.id);
    return reply.code(204).send();
  });
}

/** Signed, expiring links for the source, preview and finished file (<video> can't send a Bearer header). */
export async function creatorStripPublicRoutes(app: FastifyInstance) {
  app.get<{ Params: { id: string; name: string }; Querystring: { exp?: string; sig?: string; download?: string } }>(
    "/creator-strip-files/:id/:name",
    async (req, reply) => {
      const { id, name } = req.params;
      if (!verifyFileSignature(`strip:${id}:${name}`, Number(req.query.exp), String(req.query.sig ?? ""))) {
        return reply.code(403).send({ statusCode: 403, error: "Forbidden", message: "Link expired or invalid; reload the page" });
      }
      const file = await stripFilePath(id, name);
      if (!file) return reply.code(404).send({ statusCode: 404, error: "Not Found", message: "No file" });
      const dl = req.query.download ? req.query.download.replace(/[^\w.-]+/g, "-").slice(0, 80) : undefined;
      return sendFile(req, reply, file, dl);
    },
  );
}
