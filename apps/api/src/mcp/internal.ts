// How the connector calls this same API as the signed-in person: through Fastify's inject (nothing leaves the
// process), with a secret only this process knows. Routes then run with that person's own permissions.
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest, InjectOptions } from "fastify";

const SECRET = Buffer.from(randomBytes(32).toString("hex"));

/** The person an internal call is for, or null for every request from outside. */
export function internalUserId(req: FastifyRequest): string | null {
  const given = req.headers["x-mcp-internal"];
  const user = req.headers["x-mcp-user"];
  if (typeof given !== "string" || typeof user !== "string") return null;
  const bytes = Buffer.from(given);
  return bytes.length === SECRET.length && timingSafeEqual(bytes, SECRET) ? user : null;
}

export interface ApiAnswer {
  status: number;
  data: unknown;
}

export interface UploadFile {
  field: string;
  buffer: Buffer;
  contentType: string;
  filename: string;
}

export interface CallOptions {
  body?: unknown;
  /** Sent as multipart; `body` fields go first, as form fields. */
  files?: UploadFile[];
}

export async function callApi(
  app: FastifyInstance,
  userId: string,
  method: string,
  url: string,
  { body, files }: CallOptions = {},
): Promise<ApiAnswer> {
  const headers: Record<string, string> = { "x-mcp-internal": SECRET.toString(), "x-mcp-user": userId };
  let payload: InjectOptions["payload"];
  if (files?.length) {
    const form = new FormData();
    for (const [k, v] of Object.entries((body ?? {}) as Record<string, unknown>)) {
      form.append(k, typeof v === "string" ? v : JSON.stringify(v));
    }
    for (const f of files) form.append(f.field, new Blob([new Uint8Array(f.buffer)], { type: f.contentType }), f.filename);
    payload = form as unknown as InjectOptions["payload"];
  } else if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await app.inject({ method: method as "GET", url, headers, payload });
  const type = String(res.headers["content-type"] ?? "");
  let data: unknown = null;
  if (type.includes("json")) data = res.json();
  else if (type.startsWith("text/")) data = res.body;
  else if (res.rawPayload.length) data = { file: type, bytes: res.rawPayload.length };
  return { status: res.statusCode, data };
}
