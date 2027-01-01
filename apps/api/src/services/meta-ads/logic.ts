import type { MetaAdsCreateRequest, MetaAdsResults, MetaCampaignDto } from "@catgpt/types";

/* Pure mapping between the Marketing API and our shapes. */

type Raw = Record<string, unknown>;

const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** `spend` comes in major units; `actions` is a list of {action_type, value}. */
export function parseResults(row: Raw | undefined, factor: number): MetaAdsResults {
  const actions = (row?.actions as { action_type?: string; value?: string }[] | undefined) ?? [];
  const count = (type: string) => Number(actions.find((a) => a.action_type === type)?.value ?? 0);
  return {
    spendMinor: Math.round(Number(row?.spend ?? 0) * factor),
    impressions: Number(row?.impressions ?? 0),
    clicks: Number(row?.clicks ?? 0),
    // "lead" is Meta's total across forms and website; adding the sub-types would count twice.
    leads: count("lead"),
    chats: count("onsite_conversion.messaging_conversation_started_7d"),
  };
}

export function buildTree(input: { campaigns: Raw[]; adSets: Raw[]; ads: Raw[]; insights: Raw[]; factor: number; awaiting: Set<string> }): MetaCampaignDto[] {
  const base = (r: Raw) => ({ id: String(r.id), name: String(r.name ?? ""), status: String(r.status ?? ""), effectiveStatus: String(r.effective_status ?? r.status ?? "") });
  const budget = (r: Raw) => ({ dailyBudgetMinor: num(r.daily_budget), lifetimeBudgetMinor: num(r.lifetime_budget) });
  const results = new Map(input.insights.map((r) => [String(r.campaign_id), r]));
  return input.campaigns.map((c) => ({
    ...base(c),
    ...budget(c),
    objective: String(c.objective ?? ""),
    startTime: str(c.start_time),
    endTime: str(c.stop_time),
    awaitingApproval: input.awaiting.has(String(c.id)),
    results: parseResults(results.get(String(c.id)), input.factor),
    adSets: input.adSets
      .filter((s) => s.campaign_id === c.id)
      .map((s) => ({
        ...base(s),
        ...budget(s),
        startTime: str(s.start_time),
        endTime: str(s.end_time),
        ads: input.ads.filter((a) => a.adset_id === s.id).map(base),
      })),
  }));
}

const GOALS = {
  whatsapp: { objective: "OUTCOME_ENGAGEMENT", destination: "WHATSAPP", optimization: "CONVERSATIONS" },
  lead_form: { objective: "OUTCOME_LEADS", destination: "ON_AD", optimization: "LEAD_GENERATION" },
  traffic: { objective: "OUTCOME_TRAFFIC", destination: "WEBSITE", optimization: "LINK_CLICKS" },
} as const;

/** Everything is created PAUSED; only the approval step switches it on. */
export function campaignParams(req: MetaAdsCreateRequest) {
  return {
    name: req.name,
    objective: GOALS[req.goal].objective,
    status: "PAUSED",
    special_ad_categories: req.housing ? ["HOUSING"] : [],
    ...(req.housing ? { special_ad_category_country: req.countries } : {}),
    is_adset_budget_sharing_enabled: false,
  };
}

export function adSetParams(req: MetaAdsCreateRequest, campaignId: string, pageId: string) {
  const goal = GOALS[req.goal];
  return {
    name: `${req.name} - ad set`,
    campaign_id: campaignId,
    status: "PAUSED",
    daily_budget: String(req.dailyBudgetMinor),
    billing_event: "IMPRESSIONS",
    bid_strategy: "LOWEST_COST_WITHOUT_CAP",
    optimization_goal: goal.optimization,
    destination_type: goal.destination,
    ...(req.goal === "traffic" ? {} : { promoted_object: { page_id: pageId } }),
    ...(req.startTime ? { start_time: req.startTime } : {}),
    ...(req.endTime ? { end_time: req.endTime } : {}),
    targeting: {
      geo_locations: req.area
        ? { custom_locations: [{ latitude: req.area.latitude, longitude: req.area.longitude, radius: req.area.radiusKm, distance_unit: "kilometer" }] }
        : { countries: req.countries },
      // Housing ads may not narrow by age or gender.
      age_min: req.housing ? 18 : req.ageMin,
      age_max: req.housing ? 65 : req.ageMax,
      ...(req.housing || req.gender === "all" ? {} : { genders: [req.gender === "male" ? 1 : 2] }),
      targeting_automation: { advantage_audience: 0 },
    },
  };
}

export function creativeParams(req: MetaAdsCreateRequest, imageHash: string, pageId: string, instagramUserId: string | null) {
  const action =
    req.goal === "whatsapp"
      ? { link: "https://api.whatsapp.com/send", call_to_action: { type: "WHATSAPP_MESSAGE", value: { app_destination: "WHATSAPP" } } }
      : req.goal === "lead_form"
        ? { link: "https://fb.me/", call_to_action: { type: "SIGN_UP", value: { lead_gen_form_id: req.leadFormId } } }
        : { link: req.link, call_to_action: { type: "LEARN_MORE", value: { link: req.link } } };
  return {
    name: `${req.name} - creative`,
    object_story_spec: {
      page_id: pageId,
      ...(instagramUserId ? { instagram_user_id: instagramUserId } : {}),
      link_data: { image_hash: imageHash, message: req.message, ...(req.headline ? { name: req.headline } : {}), ...action },
    },
  };
}
