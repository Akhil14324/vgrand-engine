/**
 * Invented Meta responses, modelled on Meta's documentation. They are NOT
 * captured from Meta: error codes and wording in particular are assumptions.
 */
export const FAKE = {
  token: "EAAFAKEpageTOKENdoNotUse1234567890abcdefghij",
  appId: "1234567890123",
  appSecret: "fakeappsecret0123456789abcdef",
  igUserId: "17841400000000001",
  ownHandle: "my_own_brand",
  rivals: ["rival_alpha", "rival_beta", "rival_gamma"],
};

const ok = (body) => [200, body];
export const err = (code, message, status = 400) => [status, { error: { message, code } }];

const post = (extra = {}) => ({ id: "18000000000000001", media_type: "VIDEO", media_product_type: "REELS", timestamp: "2026-12-20T10:00:00+0000", like_count: 10, comments_count: 2, ...extra });

export const SCOPES_PAGE = ["instagram_basic", "instagram_content_publish", "pages_show_list", "pages_read_engagement"];
export const SCOPES_ALL = [...SCOPES_PAGE, "instagram_manage_insights"];

/** Every route succeeds. `over` replaces routes: { name: (url) => [status, body] }. */
export function mockMeta({ scopes = SCOPES_ALL, over = {} } = {}) {
  const calls = [];
  const routes = {
    debug: () => ok({ data: { is_valid: true, type: "PAGE", scopes, granular_scopes: [{ scope: "instagram_basic", target_ids: [FAKE.igUserId] }] } }),
    profile: () => ok({ username: FAKE.ownHandle, followers_count: 3000, media_count: 80 }),
    media: () => ok({ data: [post()] }),
    accountInsights: () => ok({ data: [{ name: "reach", total_value: { value: 500 } }] }),
    reelInsights: () => ok({ data: [{ name: "views", values: [{ value: 100 }] }, { name: "shares", values: [{ value: 1 }] }] }),
    discovery: () => ok({ business_discovery: { followers_count: 9000, media_count: 200, media: { data: [post()] } } }),
    views: () => ok({ business_discovery: { media: { data: [post({ view_count: 4000 })] } } }),
    recentHashtags: () => ok({ data: [] }),
    hashtagSearch: () => ok({ data: [{ id: "17843800000000009" }] }),
    topMedia: () => ok({ data: [post()] }),
    recentMedia: () => ok({ data: [post()] }),
    audio: () => ok({ data: [{ audio_id: "99900011122233", title: "A song", duration_in_ms: 30000, display_artist: "Someone", download_url: "https://cdn.example/secret.m4a" }] }),
    audioDetails: () => ok({ audio_id: "99900011122233", title: "A song" }),
    ...over,
  };
  function pick(url) {
    const path = url.pathname.replace(/^\/v\d+\.\d+/, "");
    const fields = url.searchParams.get("fields") ?? "";
    if (path === "/debug_token") return "debug";
    if (path === "/ig_hashtag_search") return "hashtagSearch";
    if (path === "/ig_audio") return "audio";
    if (path === "/99900011122233") return "audioDetails";
    if (path.endsWith("/recently_searched_hashtags")) return "recentHashtags";
    if (path.endsWith("/top_media")) return "topMedia";
    if (path.endsWith("/recent_media")) return "recentMedia";
    if (path === `/${FAKE.igUserId}/media`) return "media";
    if (path === `/${FAKE.igUserId}/insights`) return "accountInsights";
    if (path.endsWith("/insights")) return "reelInsights";
    if (fields.includes("view_count")) return "views";
    if (fields.startsWith("business_discovery")) return "discovery";
    if (path === `/${FAKE.igUserId}`) return "profile";
    throw new Error("mock: unexpected request");
  }
  const fetchImpl = async (url, init) => {
    const route = pick(url);
    calls.push({ route, method: init.method, host: url.host, path: url.pathname, redirect: init.redirect, hasBody: init.body !== undefined, auth: init.headers.Authorization, url: String(url) });
    const [status, body] = routes[route](url);
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  };
  return { fetchImpl, calls };
}
