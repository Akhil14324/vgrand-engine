import { Prisma, prisma } from "@catgpt/db";
import type { CrmPipelineBoardDto, crmPipelineBoardSchema } from "@catgpt/types";
import type { z } from "zod";
import { badRequest } from "../../lib/errors.js";
import { defaultPipeline, prepareBrand } from "./intel.js";
import { crmBrand, members, toLeadDto } from "./service.js";

/**
 * The Pipeline view: one pipeline's stages as columns, each with its lead count, total and
 * weighted deal value, and its most recently active cards. Moving a card is an ordinary lead
 * update (PATCH /crm/leads/:id with pipelineStage), so the CRM and Sheets views see it at once.
 */
export async function pipelineBoard(userId: string, input: z.output<typeof crmPipelineBoardSchema>): Promise<CrmPipelineBoardDto> {
  const brand = await crmBrand(userId, input.brandId);
  const { pipelines, settings } = await prepareBrand(brand.id);
  const pipeline = input.pipelineId ? pipelines.find((p) => p.id === input.pipelineId) : defaultPipeline(pipelines);
  if (!pipeline) throw badRequest("That pipeline no longer exists");

  const parts: Prisma.Sql[] = [Prisma.sql`l."brandId" = ${brand.id}`, Prisma.sql`l."pipelineId" = ${pipeline.id}`, Prisma.sql`l."archivedAt" IS NULL`];
  if (input.owner) parts.push(input.owner === "none" ? Prisma.sql`l."ownerId" IS NULL` : Prisma.sql`l."ownerId" = ${input.owner}`);
  if (input.temperature) parts.push(Prisma.sql`l."temperature" = ${input.temperature}`);
  const q = input.q?.trim();
  if (q) {
    const like = `%${q.replace(/^@/, "").replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const digits = q.replace(/\D/g, "");
    const code = /^(?:l-?|#)?(\d{1,9})$/i.exec(q);
    parts.push(
      Prisma.sql`(l."name" ILIKE ${like} OR l."company" ILIKE ${like} OR l."igUsername" ILIKE ${like}${digits.length >= 3 ? Prisma.sql` OR l."phone" LIKE ${`%${digits}%`}` : Prisma.empty}${code ? Prisma.sql` OR l."number" = ${Number(code[1])}` : Prisma.empty})`,
    );
  }
  const where = Prisma.join(parts, " AND ");
  const [sums, ids, people] = await Promise.all([
    prisma.$queryRaw<{ stage: string | null; n: number; value: number | null; own: number | null; plain: number | null }[]>`
      SELECT l."pipelineStage" AS stage, count(*)::int AS n,
        sum(l."dealValue")::float AS value,
        sum(l."dealValue" * l."dealProbability" / 100.0) FILTER (WHERE l."dealProbability" IS NOT NULL)::float AS own,
        sum(l."dealValue") FILTER (WHERE l."dealProbability" IS NULL)::float AS plain
      FROM "CrmLead" l WHERE ${where} GROUP BY l."pipelineStage"`,
    prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM (
        SELECT l."id", row_number() OVER (PARTITION BY l."pipelineStage" ORDER BY l."lastActivityAt" DESC, l."number" DESC) AS rn FROM "CrmLead" l WHERE ${where}
      ) t WHERE rn <= ${input.limit}`,
    members(brand),
  ]);
  const leads = ids.length ? await prisma.crmLead.findMany({ where: { id: { in: ids.map((r) => r.id) } }, orderBy: [{ lastActivityAt: "desc" }, { number: "desc" }] }) : [];
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    pipeline,
    pipelines,
    members: people,
    canManage: brand.canManage,
    currency: settings.currency,
    columns: pipeline.stages.map((st) => {
      const s = sums.find((x) => x.stage === st.id);
      return {
        stageId: st.id,
        count: s?.n ?? 0,
        value: round(s?.value ?? 0),
        weighted: round((s?.own ?? 0) + ((s?.plain ?? 0) * st.probability) / 100),
        leads: leads.filter((l) => l.pipelineStage === st.id).map((l) => toLeadDto(l, people)),
      };
    }),
  };
}
