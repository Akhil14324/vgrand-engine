import type { FastifyInstance, FastifyReply } from "fastify";
import {
  crmSavedViewSchema,
  crmSavedViewUpdateSchema,
  crmSheetArchiveSchema,
  crmSheetChangesQuerySchema,
  crmSheetCreateSchema,
  crmSheetExportSchema,
  crmSheetGroupsSchema,
  crmSheetIdsSchema,
  crmSheetImportSchema,
  crmSheetQuerySchema,
  crmSheetUpdateSchema,
  type CrmStreamEvent,
} from "@catgpt/types";
import { z } from "zod";
import { parseBody } from "../lib/errors.js";
import { subscribeCrmEvents } from "../services/events.js";
import { crmBrand } from "../services/crm/service.js";
import {
  archiveSheetRows,
  createSheetRows,
  createView,
  deleteSheetRows,
  deleteView,
  exportSheet,
  importSheet,
  listAudit,
  querySheet,
  sheetChanges,
  sheetGroups,
  sheetMeta,
  sheetTemplate,
  updateSheet,
  updateView,
} from "../services/crm/sheet.js";

const brandQuery = z.object({ brandId: z.string().min(1) });
const HEARTBEAT_MS = 25_000;
const STREAM_MAX_MS = 15 * 60_000;

const download = (reply: FastifyReply, f: { file: Buffer; fileName: string; mime: string }) =>
  reply
    .type(f.mime)
    .header("Content-Disposition", `attachment; filename="${f.fileName.replace(/[^\x20-\x7e]|"/g, "_")}"; filename*=UTF-8''${encodeURIComponent(f.fileName)}`)
    .send(f.file);

/**
 * CRM Sheets View: the spreadsheet screen over the same leads as /crm/leads. Access rules
 * live in services/crm/sheet.ts (brand members work leads; the brand owner also imports,
 * exports, deletes, shares views and reads the audit trail).
 */
export async function crmSheetRoutes(app: FastifyInstance) {
  app.addHook("preHandler", app.authenticate);
  const streams = new Set<() => void>();
  app.addHook("preClose", async () => {
    for (const close of [...streams]) close();
  });

  app.get("/crm/sheet/meta", async (req) => sheetMeta(req.userId, parseBody(brandQuery, req.query).brandId));

  /** A window of rows, filtered and sorted in the database. POST because filters are structured. */
  app.post("/crm/sheet/query", async (req) => querySheet(req.userId, parseBody(crmSheetQuerySchema, req.body)));

  /** The groups of a grouped view, in row order, with their sizes. */
  app.post("/crm/sheet/groups", async (req) => sheetGroups(req.userId, parseBody(crmSheetGroupsSchema, req.body)));

  app.get("/crm/sheet/changes", async (req) => {
    const q = parseBody(crmSheetChangesQuerySchema, req.query);
    return sheetChanges(req.userId, q.brandId, q.since);
  });

  // A batch of up to 1,000 edits or rows is larger than Fastify's default body limit.
  app.post("/crm/sheet/update", { bodyLimit: 4 * 1024 * 1024 }, async (req) => updateSheet(req.userId, parseBody(crmSheetUpdateSchema, req.body)));
  app.post("/crm/sheet/rows", { bodyLimit: 4 * 1024 * 1024 }, async (req) => createSheetRows(req.userId, parseBody(crmSheetCreateSchema, req.body)));
  app.post("/crm/sheet/archive", async (req) => archiveSheetRows(req.userId, parseBody(crmSheetArchiveSchema, req.body)));
  app.post("/crm/sheet/delete", async (req) => deleteSheetRows(req.userId, parseBody(crmSheetIdsSchema, req.body)));
  app.post("/crm/sheet/import", { bodyLimit: 12 * 1024 * 1024 }, async (req) => importSheet(req.userId, parseBody(crmSheetImportSchema, req.body)));
  app.post("/crm/sheet/export", { bodyLimit: 4 * 1024 * 1024 }, async (req, reply) => download(reply, await exportSheet(req.userId, parseBody(crmSheetExportSchema, req.body))));
  app.get("/crm/sheet/template", async (req, reply) => {
    const q = parseBody(brandQuery.extend({ format: z.enum(["xlsx", "csv"]).default("xlsx") }), req.query);
    return download(reply, await sheetTemplate(req.userId, q.brandId, q.format));
  });

  app.post("/crm/sheet/views", async (req, reply) => reply.code(201).send(await createView(req.userId, parseBody(crmSavedViewSchema, req.body))));
  app.patch<{ Params: { id: string } }>("/crm/sheet/views/:id", async (req) => updateView(req.userId, req.params.id, parseBody(crmSavedViewUpdateSchema, req.body)));
  app.delete<{ Params: { id: string } }>("/crm/sheet/views/:id", async (req, reply) => {
    await deleteView(req.userId, req.params.id);
    return reply.code(204).send();
  });

  app.get("/crm/sheet/audit", async (req) => ({ items: await listAudit(req.userId, parseBody(brandQuery, req.query).brandId) }));

  /** Live: says which leads of the brand changed. Authenticated by header (read with fetch), access checked before subscribing. */
  app.get("/crm/sheet/stream", async (req, reply) => {
    const { brandId } = parseBody(brandQuery, req.query);
    await crmBrand(req.userId, brandId);
    await reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "Access-Control-Allow-Origin": "*",
    });
    let done = false;
    const send = (evt: CrmStreamEvent) => {
      if (!done) reply.raw.write(`data: ${JSON.stringify(evt)}\n\n`);
    };
    const unsubscribe = subscribeCrmEvents(brandId, send);
    const heartbeat = setInterval(() => reply.raw.write(": ping\n\n"), HEARTBEAT_MS);
    const expiry = setTimeout(() => close(), STREAM_MAX_MS);
    const close = () => {
      if (done) return;
      done = true;
      clearInterval(heartbeat);
      clearTimeout(expiry);
      unsubscribe();
      streams.delete(close);
      reply.raw.end();
    };
    streams.add(close);
    reply.raw.on("close", close);
    send({ kind: "ready" });
  });
}
