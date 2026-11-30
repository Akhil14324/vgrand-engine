import type { FastifyInstance } from "fastify";
import { handleMissedCall } from "../services/whatsapp/missed-call.js";

/**
 * Public missed-call webhook for call providers. The secret token in the path
 * identifies the WhatsApp number; GET (query string), JSON and form posts all work.
 */
export async function missedCallWebhookRoutes(app: FastifyInstance) {
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(String(body))));
  });

  const handle = async (token: string, params: Record<string, unknown>) => {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return { ok: false };
    try {
      return await handleMissedCall(token, params);
    } catch (err) {
      app.log.error({ err }, "missed-call webhook failed");
      return { ok: false };
    }
  };

  app.get<{ Params: { token: string }; Querystring: Record<string, unknown> }>("/webhooks/missed-call/:token", async (req) => handle(req.params.token, req.query ?? {}));
  app.post<{ Params: { token: string } }>("/webhooks/missed-call/:token", async (req) =>
    handle(req.params.token, { ...((req.query as Record<string, unknown>) ?? {}), ...((req.body as Record<string, unknown> | null) ?? {}) }),
  );
}
