import { env } from "../../../env.js";
import type { ConnectedAccountInput } from "../accounts.js";
import { SocialConnectError } from "../errors.js";
import { form, readJson, socialFetch } from "../http.js";

/**
 * Scopes for one connected YouTube channel (verified against the method pages,
 * 2026-12-15): `youtube.upload` for videos.insert + thumbnails.set; `youtube`
 * for videos.update (reschedule/cancel a scheduled video) and
 * playlistItems.insert; `youtube.readonly` for channels/videos.list;
 * `yt-analytics.readonly` for views by day (smart scheduling). All YouTube
 * scopes are "sensitive": a public app needs Google's sensitive-scope
 * verification, and in "Testing" refresh tokens expire after 7 days.
 */
export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube",
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
] as const;

/** Google endpoints in one place so tests can point them at a local fake. */
export const googleEndpoints = {
  auth: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  revoke: "https://oauth2.googleapis.com/revoke",
  api: "https://www.googleapis.com/youtube/v3",
  upload: "https://www.googleapis.com/upload/youtube/v3",
  analytics: "https://youtubeanalytics.googleapis.com/v2/reports",
};

export function googleAuthUrl(state: string, redirectUri: string): string {
  const url = new URL(googleEndpoints.auth);
  url.searchParams.set("client_id", env.GOOGLE_CLIENT_ID!);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GOOGLE_SCOPES.join(" "));
  url.searchParams.set("access_type", "offline");
  // consent: always return a refresh token; select_account: pick the right (brand) channel.
  url.searchParams.set("prompt", "consent select_account");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("state", state);
  return url.toString();
}

export async function completeGoogleConnect(
  code: string,
  redirectUri: string,
): Promise<ConnectedAccountInput[]> {
  const res = await socialFetch(googleEndpoints.token, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
    }),
  });
  const token = await readJson(res);
  if (!res.ok || typeof token.access_token !== "string") {
    throw new SocialConnectError("token_exchange_failed", `Google token exchange failed (${res.status})`);
  }
  // Uploads happen long after the access token expires, so a refresh token is mandatory.
  if (typeof token.refresh_token !== "string") {
    throw new SocialConnectError("no_refresh_token", "Google returned no refresh token");
  }

  const chRes = await socialFetch(
    `${googleEndpoints.api}/channels?part=snippet&mine=true`,
    { headers: { Authorization: `Bearer ${token.access_token}` } },
  );
  const channel = ((await readJson(chRes)).items as any[] | undefined)?.[0] as
    | {
        id?: string;
        snippet?: {
          title?: string;
          customUrl?: string;
          thumbnails?: { default?: { url?: string } };
        };
      }
    | undefined;
  if (!chRes.ok) {
    throw new SocialConnectError("identity_failed", `YouTube channel lookup failed (${chRes.status})`);
  }
  if (!channel?.id) {
    throw new SocialConnectError("no_channel", "This Google account has no YouTube channel");
  }

  return [
    {
      platform: "youtube",
      externalAccountId: channel.id,
      handle: channel.snippet?.customUrl ?? null,
      displayName: channel.snippet?.title ?? null,
      avatarUrl: channel.snippet?.thumbnails?.default?.url ?? null,
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
      tokenExpiresAt:
        typeof token.expires_in === "number"
          ? new Date(Date.now() + token.expires_in * 1000)
          : null,
      scopes: typeof token.scope === "string" ? token.scope.split(" ") : [...GOOGLE_SCOPES],
      // Unverified Google apps are locked to private uploads; surface that to the UI.
      metadata: { channelId: channel.id, visibility: env.YOUTUBE_VISIBILITY },
    },
  ];
}
