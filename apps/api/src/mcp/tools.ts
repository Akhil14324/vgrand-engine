// The connector's tools. Named tools cover the everyday jobs (upload, post, schedule, YouTube); four more reach every
// other route of the API. All of them run as the signed-in person, through the same routes the web app uses.
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { prisma, Prisma } from "@catgpt/db";
import { env } from "../env.js";
import { resolveRoute, type CatalogRoute } from "./catalog.js";
import { callApi, type CallOptions, type UploadFile } from "./internal.js";
import { safeFetch } from "./safeFetch.js";

export interface Connection {
  userId: string;
  clientName: string;
  canWrite: boolean;
}

export interface ToolContext {
  app: FastifyInstance;
  catalog: CatalogRoute[];
  who: Connection;
  /** How a named file is downloaded; tests hand in their own. */
  fetchFile?: typeof safeFetch;
}

const MAX_ANSWER = 60_000;
const SECRET_KEY = /password|secret|^token$|_token$|Token$|api_?key|Hash$|Enc$/;

export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) && typeof v === "string" && v ? "[hidden]" : redact(v)]));
  }
  return value;
}

export function hasSecretKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasSecretKey);
  if (value && typeof value === "object") return Object.entries(value).some(([k, v]) => SECRET_KEY.test(k) || hasSecretKey(v));
  return false;
}

const text = (value: unknown) => {
  const out = typeof value === "string" ? value : (JSON.stringify(value, null, 1) ?? "null");
  return out.length > MAX_ANSWER ? `${out.slice(0, MAX_ANSWER)}\n… cut at ${MAX_ANSWER} characters. Ask for less.` : out;
};

/** Runs one API call for the signed-in person; a refusal becomes the tool's error, in the app's own words. */
async function call(ctx: ToolContext, tool: string, method: string, url: string, options: CallOptions = {}) {
  const out = await callApi(ctx.app, ctx.who.userId, method, url, options);
  if (method !== "GET") {
    const request = { body: options.body ?? null, files: options.files?.map((f) => ({ field: f.field, name: f.filename, bytes: f.buffer.length })) ?? [] };
    await prisma.mcpAudit
      .create({
        data: {
          userId: ctx.who.userId, clientName: ctx.who.clientName, tool, method, path: url.slice(0, 500), status: out.status,
          request: redact(request) as Prisma.InputJsonValue,
        },
      })
      .catch((err) => ctx.app.log.error({ err }, "mcp audit failed"));
  }
  if (out.status >= 400) {
    const d = out.data as { message?: string; error?: string } | null;
    throw new Error(d?.message || d?.error || `The app refused it (${out.status}).`);
  }
  return redact(out.data);
}

const query = (params: Record<string, unknown>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
};

/** A file the person gave: ChatGPT passes its attachment here; other apps pass an https address. */
const fileParam = z.object({ download_url: z.string(), file_id: z.string(), mime_type: z.string().optional(), file_name: z.string().optional() }).passthrough();
const source = {
  file: fileParam.optional().describe("An attached file (ChatGPT fills this in)"),
  url: z.string().max(2000).optional().describe("A direct https address of the file, if not attached"),
  filename: z.string().max(120).optional(),
};

async function fileFrom(ctx: ToolContext, a: { file?: z.infer<typeof fileParam>; url?: string; filename?: string }, field: string): Promise<UploadFile> {
  const address = a.file?.download_url ?? a.url;
  if (!address) throw new Error("Give the file: attach it, or pass url with a direct https link to it.");
  const got = await (ctx.fetchFile ?? safeFetch)(address, env.MAX_VIDEO_UPLOAD_MB * 1024 * 1024);
  let filename = a.filename ?? a.file?.file_name ?? got.filename;
  const contentType = a.file?.mime_type ?? got.contentType;
  if (!/\.[a-z0-9]{2,4}$/i.test(filename)) filename += `.${contentType.split("/")[1]?.replace("quicktime", "mov") ?? "bin"}`;
  return { field, buffer: got.buffer, contentType, filename };
}

const uuid = z.string().uuid();
const postContent = z.object({
  accountId: uuid.describe("From list_social_accounts"),
  content: z.object({
    caption: z.string().max(5000).optional().describe("Instagram, Facebook and X"),
    hashtags: z.array(z.string().max(100)).max(30).optional(),
    title: z.string().max(100).optional().describe("YouTube"),
    description: z.string().max(5000).optional(),
    tags: z.array(z.string().max(100)).max(30).optional(),
  }),
});

export function registerTools(server: McpServer, ctx: ToolContext) {
  type Shape = z.ZodRawShape;
  const add = <S extends Shape>(
    name: string,
    spec: { title: string; description: string; inputSchema: S; write?: boolean; destructive?: boolean; meta?: Record<string, unknown> },
    run: (args: z.infer<z.ZodObject<S>>) => Promise<unknown>,
  ) => {
    // Write tools do not exist at all on a read-only connection.
    if (spec.write && !ctx.who.canWrite) return;
    server.registerTool(
      name,
      {
        title: spec.title,
        description: spec.description,
        inputSchema: spec.inputSchema as Shape,
        annotations: { readOnlyHint: !spec.write, destructiveHint: !!spec.destructive, openWorldHint: !!spec.write },
        ...(spec.meta ? { _meta: spec.meta } : {}),
      },
      async (args: unknown) => {
        try {
          return { content: [{ type: "text" as const, text: text(await run(args as z.infer<z.ZodObject<S>>)) }] };
        } catch (err) {
          return { content: [{ type: "text" as const, text: err instanceof Error ? err.message : "That did not work." }], isError: true };
        }
      },
    );
  };

  /* -------------------------------- everyday -------------------------------- */

  add("list_social_accounts", {
    title: "List connected social accounts",
    description: "The Instagram, Facebook, X and YouTube accounts that can be posted to, with their ids. Pass workspaceId for a workspace's accounts.",
    inputSchema: { workspaceId: uuid.optional() },
  }, async (a) => ({
    social: await call(ctx, "list_social_accounts", "GET", `/social/accounts${query(a)}`),
    youtubeChannels: await call(ctx, "list_social_accounts", "GET", "/youtube/channels"),
  }));

  add("upload_media", {
    title: "Upload a video or picture to the Library",
    description: "Adds a reel, video or picture to the Library. Returns generationId, which publish_post needs. MP4/MOV or PNG/JPEG/WebP/GIF.",
    inputSchema: source,
    write: true,
    meta: { "openai/fileParams": ["file"] },
  }, async (a) => call(ctx, "upload_media", "POST", "/library/uploads", { files: [await fileFrom(ctx, a, "file")] }));

  add("publish_post", {
    title: "Post or schedule to social accounts",
    description: "Publishes a Library item to one or more accounts, now or at scheduledFor. This goes public: only call it when the user asked to post or schedule, with the caption they saw or gave. For YouTube with full settings use youtube_upload.",
    inputSchema: {
      generationId: uuid.describe("From upload_media, or a generation in the Library"),
      posts: z.array(postContent).min(1).max(12),
      scheduledFor: z.string().datetime({ offset: true }).optional().describe("ISO time. Leave out to post now"),
      complianceOverride: z.boolean().optional(),
    },
    write: true,
  }, async (a) => {
    const { generationId, scheduledFor, ...rest } = a;
    return call(ctx, "publish_post", "POST", `/generations/${generationId}/social-posts`, {
      body: { ...rest, ...(scheduledFor ? { scheduledFor: new Date(scheduledFor).toISOString() } : {}) },
    });
  });

  add("list_posts", {
    title: "Scheduled and published posts",
    description: "Every social post between two dates, with status, account and link.",
    inputSchema: { from: z.string().datetime({ offset: true }), to: z.string().datetime({ offset: true }) },
  }, async (a) => call(ctx, "list_posts", "GET", `/social/calendar${query({ from: new Date(a.from).toISOString(), to: new Date(a.to).toISOString() })}`));

  add("manage_post", {
    title: "Reschedule, publish now, retry or cancel a post",
    description: "Changes one post from list_posts.",
    inputSchema: {
      postId: uuid,
      action: z.enum(["reschedule", "publish_now", "retry", "cancel"]),
      scheduledFor: z.string().datetime({ offset: true }).optional().describe("Needed for reschedule"),
    },
    write: true,
    destructive: true,
  }, async (a) => {
    const at = `/social-posts/${a.postId}`;
    if (a.action === "cancel") return (await call(ctx, "manage_post", "DELETE", at)) ?? { cancelled: true };
    if (a.action === "reschedule") {
      if (!a.scheduledFor) throw new Error("Give scheduledFor.");
      return call(ctx, "manage_post", "PATCH", at, { body: { scheduledFor: new Date(a.scheduledFor).toISOString() } });
    }
    return call(ctx, "manage_post", "POST", `${at}/${a.action === "publish_now" ? "publish-now" : "retry"}`);
  });

  add("youtube_upload", {
    title: "Upload a video or Short to YouTube",
    description: "Uploads to a connected channel as a draft, now, or at a set time. This can go public: only call it when the user asked. Ask whether it is made for kids and whether it has realistic AI content if they have not said.",
    inputSchema: {
      ...source,
      reelId: uuid.optional().describe("A reel made in the app, instead of a file"),
      thumbnailUrl: z.string().max(2000).optional(),
      channelId: uuid,
      kind: z.enum(["short", "video"]),
      title: z.string().min(1).max(100),
      description: z.string().max(5000).optional(),
      tags: z.array(z.string().max(100)).max(30).optional(),
      categoryId: z.string().optional(),
      privacy: z.enum(["public", "unlisted", "private"]),
      madeForKids: z.boolean(),
      containsSyntheticMedia: z.boolean(),
      paidPromotion: z.boolean().optional(),
      when: z.enum(["draft", "now", "at_time", "best_time"]),
      publishAt: z.string().datetime({ offset: true }).optional().describe("Needed for at_time"),
      timezone: z.string().optional().describe("e.g. Asia/Kolkata"),
    },
    write: true,
    meta: { "openai/fileParams": ["file"] },
  }, async (a) => {
    const timezone = a.timezone ?? "Asia/Kolkata";
    let schedule: Record<string, unknown>;
    if (a.when === "at_time") {
      if (!a.publishAt) throw new Error("Give publishAt for at_time.");
      schedule = { mode: "manual", publishAt: new Date(a.publishAt).toISOString(), timezone };
    } else schedule = a.when === "best_time" ? { mode: "smart", timezone } : { mode: a.when };
    const stored = async (kind: "video" | "thumbnail", file: UploadFile) =>
      ((await call(ctx, "youtube_upload", "POST", `/youtube/files?kind=${kind}`, { files: [file] })) as { id: string });
    let from: Record<string, unknown>;
    if (a.reelId) from = { type: "reel", reelId: a.reelId };
    else {
      const video = await stored("video", await fileFrom(ctx, a, "file"));
      from = { type: "file", fileId: video.id };
    }
    const thumb = a.thumbnailUrl ? await stored("thumbnail", await fileFrom(ctx, { url: a.thumbnailUrl }, "file")) : null;
    return call(ctx, "youtube_upload", "POST", "/youtube/uploads", {
      body: {
        channelId: a.channelId,
        source: from,
        meta: {
          kind: a.kind, title: a.title, description: a.description, tags: a.tags, categoryId: a.categoryId, privacy: a.privacy,
          madeForKids: a.madeForKids, containsSyntheticMedia: a.containsSyntheticMedia, paidPromotion: a.paidPromotion,
        },
        schedule,
        ...(thumb ? { thumbnailFileId: thumb.id } : {}),
      },
    });
  });

  /* ------------------------------- everything ------------------------------- */

  add("list_endpoints", {
    title: "List everything the app can do",
    description: "Every operation of the app (studio, brands, campaigns, calendar, Instagram trends and insights, YouTube, Shorts, CRM, WhatsApp, reviews, SEO, workspaces and more) as METHOD /path lines. Call with nothing to see the areas, then with area or search.",
    inputSchema: { search: z.string().max(80).optional(), area: z.string().max(40).optional() },
  }, async (a) => {
    if (!a.search && !a.area) {
      const areas: Record<string, number> = {};
      for (const r of ctx.catalog) areas[r.area] = (areas[r.area] ?? 0) + 1;
      return { areas, total: ctx.catalog.length };
    }
    const words = (a.search ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const found = ctx.catalog.filter((r) => (!a.area || r.area === a.area) && words.every((w) => `${r.method} ${r.path}`.toLowerCase().includes(w)));
    return found.slice(0, 300).map((r) => `${r.method} ${r.path}`).join("\n") || "Nothing matched.";
  });

  const pathArg = z.string().max(600).describe("A path from list_endpoints with the ids filled in");
  const queryArg = z.record(z.union([z.string(), z.number(), z.boolean()])).optional();
  const target = (method: string, path: string, extra?: Record<string, unknown>) => {
    const { route, pathname, params } = resolveRoute(ctx.catalog, method, path);
    for (const [k, v] of Object.entries(extra ?? {})) params.set(k, String(v));
    const qs = params.toString();
    return { route, url: qs ? `${pathname}?${qs}` : pathname };
  };

  add("describe_endpoint", {
    title: "What an operation expects",
    description: "The server code of one operation, to see which body and query fields it reads. Schema names it mentions (…Schema) are spelled out after the code.",
    inputSchema: { method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]), path: pathArg },
  }, async (a) => {
    const { route } = target(a.method, a.path);
    const code = route.source().slice(0, 8000);
    return `${route.method} ${route.path}\n\n${code}\n${await schemaNotes(code)}`;
  });

  add("api_read", {
    title: "Read anything in the app",
    description: "Runs a GET operation from list_endpoints as you. Use it for insights and analytics too.",
    inputSchema: { path: pathArg, query: queryArg },
  }, async (a) => call(ctx, "api_read", "GET", target("GET", a.path, a.query).url));

  add("api_change", {
    title: "Change anything in the app",
    description: "Runs a POST, PUT, PATCH or DELETE operation from list_endpoints as you. Check the fields with describe_endpoint first. Deleting, publishing, sending messages and anything that costs money need the user's agreement first.",
    inputSchema: {
      method: z.enum(["POST", "PUT", "PATCH", "DELETE"]),
      path: pathArg,
      query: queryArg,
      body: z.record(z.any()).optional(),
      files: z.array(z.object({ field: z.string().max(60), url: z.string().max(2000), filename: z.string().max(120).optional() })).max(3).optional(),
    },
    write: true,
    destructive: true,
  }, async (a) => {
    if (hasSecretKey(a.body)) throw new Error("Passwords, tokens and keys cannot be set from here. Do that in the app.");
    const files: UploadFile[] = [];
    for (const f of a.files ?? []) files.push(await fileFrom(ctx, f, f.field));
    return (await call(ctx, "api_change", a.method, target(a.method, a.path, a.query).url, { body: a.body, files })) ?? { ok: true };
  });
}

/** The fields of the shared schemas a handler names, so the caller does not have to guess them. */
export async function schemaNotes(code: string): Promise<string> {
  const names = [...new Set(code.match(/\b[a-zA-Z0-9]+Schema\b/g) ?? [])];
  const shared = (await import("@catgpt/types")) as Record<string, unknown>;
  const notes: string[] = [];
  for (const name of names) {
    const schema = shared[name];
    if (schema instanceof z.ZodType) notes.push(`${name} = ${describeZod(schema)}`);
  }
  return notes.join("\n");
}

export function describeZod(schema: z.ZodTypeAny, depth = 0): string {
  const d = schema._def;
  if (depth > 6) return "…";
  if (schema instanceof z.ZodObject) {
    return `{ ${Object.entries(schema.shape as Record<string, z.ZodTypeAny>).map(([k, v]) => `${k}${v.isOptional() ? "?" : ""}: ${describeZod(v, depth + 1)}`).join(", ")} }`;
  }
  if (schema instanceof z.ZodArray) return `${describeZod(d.type, depth + 1)}[]`;
  if (schema instanceof z.ZodEnum) return (d.values as string[]).map((v) => JSON.stringify(v)).join(" | ");
  if (schema instanceof z.ZodLiteral) return JSON.stringify(d.value);
  if (schema instanceof z.ZodUnion || schema instanceof z.ZodDiscriminatedUnion) return (d.options as z.ZodTypeAny[]).map((o) => describeZod(o, depth + 1)).join(" | ");
  if (schema instanceof z.ZodEffects) return describeZod(d.schema, depth);
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodDefault || schema instanceof z.ZodReadonly) return describeZod(d.innerType, depth);
  if (schema instanceof z.ZodNullable) return `${describeZod(d.innerType, depth)} | null`;
  return String(d.typeName ?? "unknown").replace("Zod", "").toLowerCase();
}
