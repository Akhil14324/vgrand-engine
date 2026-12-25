# YouTube publishing: Google Cloud and Railway setup

CatGPT talks to YouTube only through Google's official APIs (YouTube Data API v3 and YouTube Analytics API) with the channel owner's OAuth consent. No third-party publishing service is used, and Google charges nothing for these APIs; the limit is quota (below).

Until the three required variables are set, the YouTube dashboard (`/youtube`) and Settings → Integrations show a notice and the Connect button stays disabled.

## 1. Google Cloud project

1. Open <https://console.cloud.google.com/> and create a project (or reuse the one used for Shorts Factory).
2. **APIs & Services → Library**: enable **YouTube Data API v3** and **YouTube Analytics API**.
3. **APIs & Services → OAuth consent screen** (Google Auth Platform):
   - User type **External**.
   - App name, support email, logo, the app's home page, privacy policy and terms URLs, and the authorized domain of your web app and API (e.g. your Railway domain or your own domain).
   - **Data access → Add scopes**, exactly these four:
     - `https://www.googleapis.com/auth/youtube.upload` (upload videos)
     - `https://www.googleapis.com/auth/youtube` (set thumbnails, playlists, privacy, schedule changes)
     - `https://www.googleapis.com/auth/youtube.readonly` (channel, playlists, video status)
     - `https://www.googleapis.com/auth/yt-analytics.readonly` (measured audience data for Smart Scheduling)
   - **Audience → Test users**: while the app is in *Testing*, add the Google account(s) that own the channels.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type **Web application**.
   - Authorized redirect URI: `<API_PUBLIC_URL>/social/callback/google`
     e.g. `https://catgpt-api.up.railway.app/social/callback/google` (must match `API_PUBLIC_URL` exactly, `https`, no trailing slash).
   - Copy the **Client ID** and **Client secret**.
5. Optional: **Credentials → Create credentials → API key**, restricted to YouTube Data API v3. Only used for the public "trending" list the autopilot reads; everything else uses the owner's OAuth token.

### Testing mode vs. production (important)

- In **Testing** mode Google expires refresh tokens after **7 days** and allows at most 100 test users. CatGPT then marks the channel "Reconnect needed" and sends a notification; scheduled items wait (they are not lost) and continue after you reconnect.
- For "connect once" behaviour, click **Publish app** (In production). Because the YouTube scopes are *sensitive*, Google requires **verification** before other people can connect without an "unverified app" warning: a privacy policy, a demo video of the OAuth flow and how each scope is used, and domain verification. Plan for a few days to a few weeks.
- Since 2 Nov 2026 uploads through unverified API projects are no longer forced to *private*, but completing the YouTube API Services compliance audit is still required to raise quota.

## 2. Railway variables (API service)

| Variable | Required | Value |
|---|---|---|
| `GOOGLE_CLIENT_ID` | yes | OAuth client ID from step 4 |
| `GOOGLE_CLIENT_SECRET` | yes | OAuth client secret from step 4 |
| `SOCIAL_TOKEN_KEY` | yes | 64 hex characters: `openssl rand -hex 32`. Encrypts OAuth tokens at rest (AES-256-GCM). Already set if Instagram/X are connected; **never change it once set**, or every connected account must reconnect. |
| `API_PUBLIC_URL` | yes | Public https URL of the API (used for the OAuth redirect and signed media links) |
| `WEB_ORIGIN` | yes | Public URL of the web app (the OAuth popup returns there) |
| `STORAGE_PATH` | yes | A path on a **Railway volume** (e.g. `/data/shorts-storage`). Upload copies and in-progress upload state live here, so it must survive redeploys. |
| `YOUTUBE_API_KEY` | no | API key from step 5 (trending titles for the autopilot) |
| `YOUTUBE_UPLOAD_LEAD_MINUTES` | no | Default `120`: public scheduled videos are uploaded this early and published by YouTube's own `publishAt`, so they go live on time even if CatGPT is down. |
| `YOUTUBE_AUTOPILOT_DISABLED` | no | `1` stops all agent auto-publishing campaigns (manual publishing keeps working). |

No new service, worker process or Redis is needed: the uploader, scheduler, retries and analytics sync run on the existing Postgres job queue inside the API service. The database migration `20261215120000_youtube_publishing` (new tables only) runs automatically on deploy (`prisma migrate deploy` in `pnpm start`).

## 3. Connect a channel

1. Settings → **Integrations** → YouTube → **Connect YouTube**, sign in with the Google account that owns (or manages) the channel and accept the four permissions. Brand Accounts: pick the channel in Google's chooser; connect again for each additional channel.
2. Open **Automation** on the channel card: link it to a business, set posting limits, preferred days/times, time zone, language, and whether agents may publish (Auto Publish, Require approval, daily/monthly spend limits).

## 4. Quota (verified 15 Dec 2026)

- `videos.insert` uses YouTube's separate **upload quota: 100 uploads per day per Google Cloud project** (shared with Shorts Factory). CatGPT keeps 5 in reserve and counts each upload *session* once, so a resumed upload is not counted twice.
- Every other call uses the 10,000 units/day project quota: `videos.update`, `thumbnails.set`, `playlistItems.insert` cost 50 units; list/read calls cost 1. CatGPT stops at 9,500.
- Both reset at midnight Pacific time. When a limit is hit, items wait and continue automatically after the reset; nothing is dropped. The dashboard shows today's usage.
- More quota: fill in the YouTube API Services audit and quota-extension form in Google Cloud (IAM & Admin → Quotas → YouTube Data API v3).

Sources: YouTube Data API quota calculator and revision history, `videos.insert`, `videos.update`, `thumbnails.set`, `playlistItems.insert`, the resumable upload guide (developers.google.com/youtube), and Google's sensitive-scope verification guide.

## 5. Insights, Viral finder, Discover and many channels

New tabs on `/youtube` (no new variables, no migration):

- **Insights**: all channels side by side (stored stats, no quota) plus one channel's YouTube Analytics (views, watch time, subscribers, top videos, change against the previous period). Needs the `yt-analytics.readonly` permission on the channel.
- **Viral finder**: breakout videos from YouTube's trending list (1 unit), from channels you watch (2-3 units per channel, each video scored against that channel's median views), or from a keyword search (101 units, cached 6 hours). Watched channels are saved in the browser.
- **Discover channels**: channel search by niche (101 units, cached 12 hours).
- **Searches never use the publishing reserve**: a 100-unit search is refused once fewer than 2,500 units of the day's budget remain, so scheduled uploads keep working.
- **Up to 50 channels** per account. The Connect button answers with an error at 50 (reconnecting an existing channel still works). The 100-uploads-per-day project quota is shared, so the Insights tab shows each channel's fair share (95 / active channels) and warns when the daily limits add up to more than that. "Change settings for many" applies daily/weekly limits, pause and approval to a selection of channels at once.
- Endpoints: `GET /youtube/fleet`, `GET /youtube/channels/:id/insights?days=`, `GET /youtube/viral`, `GET /youtube/discover`, `PATCH /youtube/channels-bulk`.

## 6. Brand analyzer

Tab **Brand analyzer** on `/youtube`. Pick one of your connected channels, or paste any public channel (link, `@handle` or `UC...` id, e.g. a competitor).

- Reads the channel profile and its latest 50 public videos: about **3 YouTube units**, cached for 6 hours. No new variables, no migration.
- Report: score out of 100 (posting consistency, title packaging, audience engagement, topic focus, channel profile), what works, what to fix first, posting rhythm and best weekdays (UTC), Shorts vs long videos, title habits, repeated topics and best videos.
- Rule-based and deterministic (no AI call): every number can be traced to the public data. It is a way to compare channels, not a YouTube ranking.
- Endpoint: `GET /youtube/brand?ref=<link|@handle|UC id>` or `?channelId=<connected channel uuid>`.

## 7. Reel and short checker (Instagram and YouTube)

Tab **Content checker** on `/youtube`. Upload a finished MP4/MOV (3 seconds to 3 minutes), pick the platform and type the niche.

- Gemini watches the video (needs `GOOGLE_AI_API_KEY`, the same key Guava uses) and CatGPT answers: hook score for that niche, storytelling score (promise, build-up, payoff, call to action), likely scroll-away moments (an estimate from the footage) and a decision: **post now**, **test first** or **fix first**.
- Instagram: "test first" means post it as a **Trial Reel**. YouTube Shorts has no trial mode, so the advice is to publish quietly or Unlisted and read the first-day retention in YouTube Analytics.
- Nothing is saved or posted: the video goes to Gemini for the one call and is deleted straight after. Limit: 10 checks per user per hour, files up to `MAX_VIDEO_UPLOAD_MB`.
- Endpoint: `POST /youtube/content-check` (multipart: `platform`, `niche`, then `file`).

Also runs **automatically in the Upload video dialog**: as soon as a video file is chosen, or when a reel made by CatGPT is sent to YouTube, it is checked and the verdict shows before scheduling (advice only: publishing is never blocked). The niche is pre-filled from the channel's categories. When a channel is selected the result also has **What is wrong with the channel** (the Brand analyzer's weakest areas and top fixes).

- Endpoint for videos already on the server: `POST /youtube/content-check/source` with `{ platform, niche, channelId?, source: { type: "file", fileId } | { type: "reel", reelId } }`.

## 8. Auto-written description and tags

In **Upload video**, once the title has been typed (8+ characters) and left alone for a moment, the **description** and **tags** are written automatically from it, in the title's language (Telugu, English or Telugu in English letters), using the channel's name and categories. Fields the user already typed in, or that came with the video, are never overwritten; **Write again** replaces both on request. Needs `GOOGLE_AI_API_KEY`; without it the dialog says auto-fill is unavailable and everything can still be typed by hand.

- Endpoint: `POST /youtube/metadata-draft` with `{ title, kind, channelId? }` returns `{ description, tags }` (60 per hour per user). Nothing is stored.
