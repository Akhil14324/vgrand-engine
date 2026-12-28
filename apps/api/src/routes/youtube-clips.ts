/** Creator clips: owner routes, and the public page a creator sends their video through. */
import { createWriteStream } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { clipRenderSchema, clipSubmissionSchema, YT_CLIPS } from "@catgpt/types";
import { HttpError, parseBody } from "../lib/errors.js";
import { storageRoot, verifyFileSignature } from "../services/shorts/storage.js";
import { clipFilePath, deleteClip, listClips, publicClipLink, receiveClip, saveReaction, setClipLink, startClipRender } from "../services/youtube/clips.js";
import { sendFile } from "./shorts-public.js";

const idParam = z.object({ id: z.string().uuid() });
const tokenParam = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{32}$/, "This upload link is no longer active.") });
const linkBody = z.object({ on: z.boolean() });

/** Streams the one file of a multipart request to disk and hands over its path and the text fields sent before it. */
async function withUpload<T>(req: FastifyRequest, use: (file: string, fields: Record<string, string>) => Promise<T>): Promise<T> {
  const limit = YT_CLIPS.maxUploadMb * 1024 * 1024;
  const part = await req.file({ limits: { fileSize: limit, files: 1, fields: 5, fieldSize: 1000 } });
  if (!part) throw new HttpError(400, "No file in the upload");
  const dir = path.join(storageRoot(), ".uploads");
  await mkdir(dir, { recursive: true });
  const tmp = path.join(dir, randomUUID());
  try {
    await pipeline(part.file, createWriteStream(tmp));
    if (part.file.truncated) throw new HttpError(413, `The video is larger than ${YT_CLIPS.maxUploadMb} MB`);
    const fields = Object.fromEntries(Object.entries(part.fields).flatMap(([k, v]) => (v && !Array.isArray(v) && v.type === "field" ? [[k, String(v.value)]] : [])));
    return await use(tmp, fields);
  } finally {
    await rm(tmp, { force: true });
  }
}

export async function youtubeClipRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);

  app.get("/youtube/clips", async (req) => listClips(req.userId));

  app.put<{ Params: { id: string } }>("/youtube/clips/link/:id", async (req) => setClipLink(req.userId, parseBody(idParam, req.params).id, parseBody(linkBody, req.body).on));

  app.post<{ Params: { id: string } }>("/youtube/clips/:id/reaction", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const { id } = parseBody(idParam, req.params);
    await withUpload(req, (file) => saveReaction(req.userId, id, file));
    return reply.code(204).send();
  });

  app.post<{ Params: { id: string } }>("/youtube/clips/:id/render", async (req, reply) => {
    await startClipRender(req.userId, parseBody(idParam, req.params).id, parseBody(clipRenderSchema, req.body));
    return reply.code(202).send();
  });

  app.delete<{ Params: { id: string } }>("/youtube/clips/:id", async (req, reply) => {
    await deleteClip(req.userId, parseBody(idParam, req.params).id);
    return reply.code(204).send();
  });
}

/** No sign-in: a creator has no account. The link's random address is the permission to send. */
export async function youtubeClipPublicRoutes(app: FastifyInstance) {
  app.get<{ Params: { token: string } }>("/creator-clips/:token", { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req) =>
    publicClipLink(parseBody(tokenParam, req.params).token),
  );

  app.post<{ Params: { token: string } }>("/creator-clips/:token", { config: { rateLimit: { max: 10, timeWindow: "1 hour" } } }, async (req, reply) => {
    const { token } = parseBody(tokenParam, req.params);
    // Refuse a dead link before reading the file.
    await publicClipLink(token);
    await withUpload(req, (file, fields) => receiveClip(token, file, parseBody(clipSubmissionSchema, fields)));
    return reply.code(201).send({ received: true });
  });

  app.get<{ Params: { id: string; name: string }; Querystring: { exp?: string; sig?: string } }>("/youtube/clip-files/:id/:name", async (req, reply) => {
    const { id, name } = req.params;
    if (!verifyFileSignature(`clip:${id}:${name}`, Number(req.query.exp), String(req.query.sig ?? ""))) {
      return reply.code(403).send({ statusCode: 403, error: "Forbidden", message: "Link expired or invalid; reload the page" });
    }
    const file = await clipFilePath(id, name);
    if (!file) return reply.code(404).send({ statusCode: 404, error: "Not Found", message: "No file" });
    return sendFile(req, reply, file);
  });
}
