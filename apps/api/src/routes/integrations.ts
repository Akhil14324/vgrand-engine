import type { FastifyInstance, FastifyRequest } from "fastify";
import { prisma } from "@catgpt/db";
import { env } from "../env.js";
import { HttpError, notFound } from "../lib/errors.js";
import { checkAll, checkOne } from "../services/integrations/catalog.js";

/** Server configuration is for the operator only: the accounts listed in ADMIN_EMAILS. */
async function isAdmin(userId: string): Promise<boolean> {
  const admins = (env.ADMIN_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (!admins.length) return false;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
  return Boolean(user && admins.includes(user.email.toLowerCase()));
}

export async function integrationRoutes(app: FastifyInstance) {
  const auth = { preHandler: app.authenticate };
  const requireAdmin = async (req: FastifyRequest) => {
    if (!(await isAdmin(req.userId))) throw new HttpError(403, "Only an administrator can see integrations");
  };

  app.get("/integrations/access", auth, async (req) => ({ admin: await isAdmin(req.userId) }));

  app.get("/integrations", { ...auth, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } }, async (req) => {
    await requireAdmin(req);
    return { items: await checkAll(process.env) };
  });

  app.post<{ Params: { id: string } }>(
    "/integrations/:id/test",
    { ...auth, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (req) => {
      await requireAdmin(req);
      const result = await checkOne(req.params.id, process.env, true);
      if (!result) throw notFound("Unknown integration");
      return result;
    },
  );
}
