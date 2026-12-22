import { prisma } from "@catgpt/db";
import { findDuplicateGroups, type CrmDuplicateGroupDto, type CrmStage } from "@catgpt/types";
import { crmBrand } from "./service.js";

/*
 * The duplicates review: groups of active leads that look like one person (same phone in any
 * format, same email, same name and company, or the same name where nothing tells them apart).
 * Nothing is merged or deleted here: the team reviews each group and merges what is really one
 * person (mergeInto keeps every note, call, message link and score change).
 */

const MAX_LEADS = 20_000;
const MAX_GROUPS = 200;

export async function listDuplicates(userId: string, brandId: string): Promise<{ groups: CrmDuplicateGroupDto[]; scanned: number }> {
  await crmBrand(userId, brandId);
  const leads = await prisma.crmLead.findMany({
    where: { brandId, archivedAt: null },
    orderBy: { createdAt: "asc" },
    take: MAX_LEADS,
    select: { id: true, number: true, name: true, phone: true, email: true, company: true, stage: true, source: true, createdAt: true },
  });
  const found = findDuplicateGroups(leads).slice(0, MAX_GROUPS);
  const ids = [...new Set(found.flatMap((g) => g.ids))];
  const notes = ids.length
    ? await prisma.crmActivity.groupBy({ by: ["leadId"], where: { leadId: { in: ids }, kind: { in: ["note", "call"] } }, _count: { _all: true } })
    : [];
  const noteCount = new Map(notes.map((n) => [n.leadId, n._count._all]));
  const byId = new Map(leads.map((l) => [l.id, l]));
  return {
    scanned: leads.length,
    groups: found.map((g) => ({
      reason: g.reason,
      leads: g.ids.map((id) => {
        const l = byId.get(id)!;
        return {
          id: l.id,
          number: l.number,
          name: l.name,
          phone: l.phone,
          email: l.email,
          company: l.company,
          stage: l.stage as CrmStage,
          source: l.source,
          createdAt: l.createdAt.toISOString(),
          notes: noteCount.get(l.id) ?? 0,
        };
      }),
    })),
  };
}
