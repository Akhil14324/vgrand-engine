import { prisma } from "@catgpt/db";
import {
  applyChanges,
  committedDailyMinor,
  currencyFactor,
  dailyLimitProblem,
  type MetaAdLevel,
  type MetaAdsAccountDto,
  type MetaAdsChange,
  type MetaAdsConnectRequest,
  type MetaAdsCreateRequest,
  type MetaAdsOverviewDto,
  type MetaAdsRange,
  type MetaAdsSettingsRequest,
  type MetaCampaignDto,
} from "@catgpt/types";
import { findAccessibleBrand, findManageableBrand } from "../../lib/brand.js";
import { HttpError, badRequest, notFound } from "../../lib/errors.js";
import { decryptToken, encryptToken, hasValidTokenKey } from "../../lib/social-crypto.js";
import { AdsApiError, AdsNetworkError, adsCall, adsList } from "./graph.js";
import { adSetParams, buildTree, campaignParams, creativeParams } from "./logic.js";

/*
 * Rules: anyone who can use the brand may look, pause and draft (drafts are
 * PAUSED and spend nothing). Starting, changing budgets, approving and
 * connecting are for the brand or workspace owner. Nothing may be started or
 * raised past the daily limit; with no limit set, nothing may be started.
 */

type Account = NonNullable<Awaited<ReturnType<typeof prisma.metaAdAccount.findUnique>>>;

async function accountFor(brandId: string): Promise<Account> {
  const account = await prisma.metaAdAccount.findUnique({ where: { brandId } });
  if (!account) throw notFound("No ad account is connected for this brand");
  return account;
}

const canManage = (userId: string, brandId: string) => findManageableBrand(userId, brandId).then(() => true, () => false);

async function meta<T>(brandId: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof AdsNetworkError) throw new HttpError(502, `${err.message}. Refresh to see what Meta applied before trying again.`, "ADS_NETWORK");
    if (!(err instanceof AdsApiError)) throw err;
    if (err.auth) await prisma.metaAdAccount.updateMany({ where: { brandId }, data: { status: "reauth_required" } });
    throw new HttpError(502, `Meta: ${err.message}`, err.auth ? "ADS_AUTH" : "ADS_META");
  }
}

/** One change at a time per brand, so two starts can't both pass the limit check. */
const queues = new Map<string, Promise<unknown>>();
function exclusive<T>(brandId: string, run: () => Promise<T>): Promise<T> {
  const next = (queues.get(brandId) ?? Promise.resolve()).catch(() => {}).then(run);
  queues.set(brandId, next);
  return next;
}

async function log(brandId: string, userId: string, action: string, objectId: string, detail: object = {}) {
  await prisma.metaAdAction.create({ data: { brandId, userId, action, objectId, detail } });
}

/* ------------------------------- connection -------------------------------- */

export async function listAccounts(userId: string): Promise<MetaAdsAccountDto[]> {
  const rows = await prisma.metaAdAccount.findMany({ include: { brand: { select: { name: true } } }, orderBy: { createdAt: "asc" } });
  const out: MetaAdsAccountDto[] = [];
  for (const a of rows) {
    if (!(await findAccessibleBrand(userId, a.brandId).then(() => true, () => false))) continue;
    out.push({
      brandId: a.brandId,
      brandName: a.brand.name,
      adAccountId: a.adAccountId,
      name: a.name,
      currency: a.currency,
      pageId: a.pageId,
      instagramUserId: a.instagramUserId,
      dailyLimitMinor: a.dailyLimitMinor,
      status: a.status as MetaAdsAccountDto["status"],
      canManage: await canManage(userId, a.brandId),
    });
  }
  return out;
}

export async function connect(userId: string, req: MetaAdsConnectRequest): Promise<void> {
  await findManageableBrand(userId, req.brandId);
  if (!hasValidTokenKey()) throw new HttpError(503, "SOCIAL_TOKEN_KEY is not set, so the token can't be stored safely", "NOT_CONFIGURED");
  const adAccountId = req.adAccountId.replace(/^act_/, "");
  const info = await meta(req.brandId, () => adsCall("GET", `/act_${adAccountId}`, req.accessToken, { fields: "name,currency" }));
  const data = {
    adAccountId,
    name: String(info.name ?? ""),
    currency: String(info.currency ?? "INR"),
    accessTokenEnc: encryptToken(req.accessToken),
    status: "active",
    ...(req.pageId ? { pageId: req.pageId } : {}),
    ...(req.instagramUserId ? { instagramUserId: req.instagramUserId } : {}),
  };
  const old = await prisma.metaAdAccount.findUnique({ where: { brandId: req.brandId } });
  // A limit is in one account's currency; it does not carry to another account.
  const reset = old && old.adAccountId !== adAccountId ? { dailyLimitMinor: null } : {};
  await prisma.metaAdAccount.upsert({ where: { brandId: req.brandId }, create: { brandId: req.brandId, createdById: userId, ...data }, update: { ...data, ...reset } });
  await log(req.brandId, userId, "connect", adAccountId);
}

export async function updateSettings(userId: string, brandId: string, patch: MetaAdsSettingsRequest): Promise<void> {
  await findManageableBrand(userId, brandId);
  await accountFor(brandId);
  await prisma.metaAdAccount.update({ where: { brandId }, data: patch });
  await log(brandId, userId, "settings", brandId, patch);
}

export async function disconnect(userId: string, brandId: string): Promise<void> {
  await findManageableBrand(userId, brandId);
  await prisma.metaAdAccount.deleteMany({ where: { brandId } });
  await log(brandId, userId, "disconnect", brandId);
}

/* --------------------------------- reading --------------------------------- */

async function readTree(account: Account, range: MetaAdsRange): Promise<MetaCampaignDto[]> {
  const token = decryptToken(account.accessTokenEnc);
  const act = `/act_${account.adAccountId}`;
  const pending = await prisma.metaAdAction.findMany({ where: { brandId: account.brandId, action: "create", approvedAt: null }, select: { objectId: true } });
  return meta(account.brandId, async () => {
    const [campaigns, adSets, ads, insights] = await Promise.all([
      adsList(`${act}/campaigns`, token, { fields: "name,status,effective_status,objective,daily_budget,lifetime_budget,start_time,stop_time" }),
      adsList(`${act}/adsets`, token, { fields: "name,campaign_id,status,effective_status,daily_budget,lifetime_budget,start_time,end_time" }),
      adsList(`${act}/ads`, token, { fields: "name,adset_id,status,effective_status" }),
      adsList(`${act}/insights`, token, { level: "campaign", date_preset: range, fields: "campaign_id,spend,impressions,clicks,actions" }),
    ]);
    return buildTree({ campaigns, adSets, ads, insights, factor: currencyFactor(account.currency), awaiting: new Set(pending.map((p) => p.objectId)) });
  });
}

export async function overview(userId: string, brandId: string, range: MetaAdsRange): Promise<MetaAdsOverviewDto> {
  await findAccessibleBrand(userId, brandId);
  const campaigns = await readTree(await accountFor(brandId), range);
  return { range, campaigns, committedDailyMinor: committedDailyMinor(campaigns) };
}

/* -------------------------------- controls --------------------------------- */

/** The object must be in this brand's ad account: ids from the request are never trusted. */
function find(campaigns: MetaCampaignDto[], level: MetaAdLevel, id: string) {
  const sets = campaigns.flatMap((c) => c.adSets);
  const list = level === "campaign" ? campaigns : level === "adset" ? sets : sets.flatMap((s) => s.ads);
  const hit = list.find((x) => x.id === id);
  if (!hit) throw notFound("That item is not in this ad account");
  return hit;
}

function assertWithinLimit(account: Account, campaigns: MetaCampaignDto[], changes: MetaAdsChange[]) {
  const problem = dailyLimitProblem(campaigns, changes, account.dailyLimitMinor, currencyFactor(account.currency));
  if (problem) throw new HttpError(409, problem, "DAILY_LIMIT");
}

export function setStatus(userId: string, brandId: string, level: MetaAdLevel, id: string, status: "ACTIVE" | "PAUSED"): Promise<void> {
  return exclusive(brandId, async () => {
    // Pausing only lowers spend, so any member may do it.
    await (status === "ACTIVE" ? findManageableBrand(userId, brandId) : findAccessibleBrand(userId, brandId));
    const account = await accountFor(brandId);
    const campaigns = await readTree(account, "today");
    find(campaigns, level, id);
    if (status === "ACTIVE") {
      const draft = campaigns.find((c) => c.awaitingApproval && (c.id === id || c.adSets.some((s) => s.id === id || s.ads.some((a) => a.id === id))));
      if (draft) throw badRequest("This campaign is waiting for approval. Use Approve instead.");
      assertWithinLimit(account, campaigns, [{ level, id, status }]);
    }
    await meta(brandId, () => adsCall("POST", `/${id}`, decryptToken(account.accessTokenEnc), { status }));
    await log(brandId, userId, status === "ACTIVE" ? "start" : "pause", id, { level });
  });
}

export function setBudget(userId: string, brandId: string, level: "campaign" | "adset", id: string, dailyBudgetMinor: number): Promise<void> {
  return exclusive(brandId, async () => {
    await findManageableBrand(userId, brandId);
    const account = await accountFor(brandId);
    const campaigns = await readTree(account, "today");
    const target = find(campaigns, level, id) as { dailyBudgetMinor?: number | null };
    if (!target.dailyBudgetMinor) throw badRequest("This item has no daily budget here (it uses a lifetime budget, or the budget is set one level up or down)");
    assertWithinLimit(account, campaigns, [{ level, id, dailyBudgetMinor }]);
    await meta(brandId, () => adsCall("POST", `/${id}`, decryptToken(account.accessTokenEnc), { daily_budget: String(dailyBudgetMinor) }));
    await log(brandId, userId, "budget", id, { level, from: target.dailyBudgetMinor, to: dailyBudgetMinor });
  });
}

/* ------------------------------ create, approve ----------------------------- */

export async function createDraft(userId: string, brandId: string, req: MetaAdsCreateRequest): Promise<{ campaignId: string }> {
  await findAccessibleBrand(userId, brandId);
  const account = await accountFor(brandId);
  if (!account.pageId) throw badRequest("Add your Facebook Page id in the ad account settings first");
  const pageId = account.pageId;
  const token = decryptToken(account.accessTokenEnc);
  const act = `/act_${account.adAccountId}`;
  return meta(brandId, async () => {
    const uploaded = await adsCall("POST", `${act}/adimages`, token, { bytes: req.imageBase64 });
    const hash = Object.values((uploaded.images ?? {}) as Record<string, { hash?: string }>)[0]?.hash;
    if (!hash) throw new AdsApiError(false, "Meta did not accept the image");
    const campaignId = String((await adsCall("POST", `${act}/campaigns`, token, campaignParams(req))).id);
    try {
      // Recorded first, so a half-built campaign can never be started as an ordinary one.
      await log(brandId, userId, "create", campaignId, { name: req.name, goal: req.goal, dailyBudgetMinor: req.dailyBudgetMinor });
      const adSet = await adsCall("POST", `${act}/adsets`, token, adSetParams(req, campaignId, pageId));
      const creative = await adsCall("POST", `${act}/adcreatives`, token, creativeParams(req, hash, pageId, account.instagramUserId));
      await adsCall("POST", `${act}/ads`, token, { name: req.name, adset_id: String(adSet.id), creative: { creative_id: String(creative.id) }, status: "PAUSED" });
    } catch (err) {
      // Deleting the campaign removes what was made under it. It was paused, so nothing was spent.
      await adsCall("DELETE", `/${campaignId}`, token).catch(() => {});
      throw err;
    }
    return { campaignId };
  });
}

/** The owner's approval is what puts a CatGPT-made campaign live. */
export function approve(userId: string, brandId: string, campaignId: string): Promise<void> {
  return exclusive(brandId, async () => {
    await findManageableBrand(userId, brandId);
    const account = await accountFor(brandId);
    const campaigns = await readTree(account, "today");
    const campaign = campaigns.find((c) => c.id === campaignId && c.awaitingApproval);
    if (!campaign) throw notFound("Nothing is waiting for approval with that id");
    const sets = campaign.adSets;
    if (!sets.length || sets.some((s) => !s.ads.length)) throw badRequest("This campaign is incomplete. Check it in Ads Manager.");
    // Campaign last: nothing delivers until every step has worked.
    const changes: MetaAdsChange[] = [
      ...sets.flatMap((s) => s.ads.map((a) => ({ level: "ad" as const, id: a.id, status: "ACTIVE" as const }))),
      ...sets.map((s) => ({ level: "adset" as const, id: s.id, status: "ACTIVE" as const })),
      { level: "campaign" as const, id: campaign.id, status: "ACTIVE" as const },
    ];
    assertWithinLimit(account, applyChanges(campaigns, changes.slice(0, -1)), changes.slice(-1));
    const token = decryptToken(account.accessTokenEnc);
    await meta(brandId, async () => {
      for (const ch of changes) await adsCall("POST", `/${ch.id}`, token, { status: "ACTIVE" });
    });
    await prisma.metaAdAction.updateMany({ where: { brandId, action: "create", objectId: campaignId }, data: { approvedAt: new Date() } });
    await log(brandId, userId, "approve", campaignId);
  });
}
