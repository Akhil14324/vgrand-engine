# CatGPT notifications

In-app (live), push (desktop and mobile browsers) and optional email notifications for CatGPT.

## 1. Architecture

```
CatGPT event (image ready, post failed, team message, ...)
        │
services/notifications/triggers.ts     what to say, to whom, dedupe key
        │
service.ts notify()                    preferences, dedupe, never throws
        │  one transaction
        ├── Notification                       the in-app record
        └── NotificationDelivery               outbox: one row per device / email
        │
        ├── services/events.ts ─► GET /notifications/stream ─► bell, badge, alert
        └── delivery.ts ─► fcm.ts ─► Firebase Cloud Messaging ─► public/sw.js
                       └─► Resend (email)
```

**Push goes through Firebase Cloud Messaging (FCM).** The browser gets a registration token from the Firebase web SDK, using CatGPT's own service worker. The API sends data-only messages through the FCM HTTP v1 API, signed in with a service account, using only `fetch` and the existing `jose` (no `firebase-admin`). The web app has one new package, `firebase`, loaded only when push is used.

**The earlier direct Web Push (VAPID signing and encryption done by CatGPT) is retired.** `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` are no longer read and can be deleted from the host. A browser that registered the old way registers with Firebase the next time CatGPT is opened there; a leftover old row is deleted on the first attempt to send to it.

**Technologies reused:** Fastify, Prisma/Postgres, the existing Redis pub/sub or in-process event emitter, Server-Sent Events, the existing service worker and PWA manifest, React Query, Zustand, the existing UI components, Resend's HTTP API.

**Reliability**

- A unique `(userId, dedupeKey)` makes repeated triggers create one notification.
- Delivery goes through an outbox. A row is claimed with a conditional update, so several API/worker processes never send it twice. Temporary failures retry after 30 s, 2 min, 10 min and 1 h (5 attempts). A 15 s sweep also recovers work left by a restart.
- FCM answering that a token is unregistered (or belongs to another project) deletes the device.
- Anything already read, deleted, muted or switched off by the time of sending is skipped. Email waits 5 minutes and is dropped if the notification was read.
- Sending never blocks the request or job that caused it.
- Push is "at least once": if a process dies after the push service accepts a message but before the row is saved, it is sent again. The service worker tags by notification id, so it replaces rather than stacks.

**Live updates.** One stream per browser (Web Locks elects a tab, BroadcastChannel shares events). Authenticated with the `Authorization` header, so no token is put in a URL. 25 s heartbeat, closed after 15 minutes so the client re-authenticates. No polling. With more than one API process, `REDIS_URL` must be set so events cross processes (same requirement as the rest of CatGPT's live updates).

**Security**

- Every query is scoped to the signed-in user; another user's id answers 404.
- The service account key stays on the API. The browser only receives the public web settings and the certificate public key.
- Browsers register an opaque token. The server only ever posts to Google, at fixed addresses.
- A browser belongs to one account at a time; signing out removes it. Adding a new device raises a security notification.
- Notification links must be paths inside the app.
- Announcements need a server-side admin token and are disabled when it is unset.

## 2. What triggers a notification

| Event | Category | Opens |
|---|---|---|
| Image or carousel ready; text reply that took 30 s or more | AI results | the chat |
| Image or reply failed | Failures | the chat |
| Campaign creatives finished (one summary per batch) | AI results / Failures | the chat |
| Scheduled campaign draft failed | Failures | calendar |
| Document ready (slow ones) or failed | Processing / Failures | chat, workspace or brand |
| Scheduled social post published; any post failed | Processing / Failures | chat or calendar |
| Social account connected, or needs reconnecting | Account and security | account page |
| Instagram automation failed (once per account per day) | Failures | automations |
| Brand diagnosis or Instagram content review finished or failed | AI results / Failures | brand strategist |
| Reel rendered or failed; YouTube channel needs reconnecting | AI results / Failures / Security | reel or shorts |
| Team chat message (at most one per 10 minutes per workspace) | Messages | team tab |
| Added to, joined or removed from a workspace | Account and security | workspace |
| Client approval response; Execution Center submission or decision | Messages | chat or execution |
| New push device; admin announcement; test notification | Security / Announcements | notifications |

Individual carousel slides, "post now" successes and quick replies are deliberately silent.

To add a trigger: write it in `triggers.ts` with a dedupe key and call it where the record settles.

## 3. User features

- Header bell with unread badge, dropdown and "View all".
- `/notifications`: history with paging, unread and category filters, mark one/all read, delete one, clear all, relative times.
- Live in-app alert with an optional chime; installed-app icon badge where supported.
- Settings tab: in-app, push, sound, email, each category, push on this device, device list, test button. Saved per account. A muted category creates nothing on any channel.

### Settings, popup and integrations

- **Settings > Notifications** (sidebar gear): All Notifications (master), Browser Push, In-App, Sounds, Email, and one switch per type. "Important Alerts" covers failures and security. Saved per account (`NotificationPreference.enabled` and `mutedCategories`) and announced to open tabs as a `preferences` stream event.
- **First-visit popup:** once per account and browser, only when push is configured and supported and not blocked. The browser's permission prompt opens only from "Enable Notifications". The answer is kept through sign-out; push turned on is restored at the next sign-in.
- **Settings > Integrations:** visible only to the sign-in emails in `ADMIN_EMAILS`. Shows Connected, Not Configured, Connection Failed, or "Configured, not tested" (no free check exists). Only variable names and states are returned, never values.
- Video studio renders now notify (`video.ready` / `video.failed`); reels and videos use the `video` type, carousels the `carousel` type.
- Migration `20261211120000_notification_master_switch` adds one column.

## 4. Environment variables (API only)

| Variable | Required | Purpose |
|---|---|---|
| `FIREBASE_SERVICE_ACCOUNT` | for push | service account key: the JSON on one line, or base64 (**secret**) |
| `FIREBASE_API_KEY` | for push | web app `apiKey` |
| `FIREBASE_APP_ID` | for push | web app `appId` |
| `FIREBASE_MESSAGING_SENDER_ID` | for push | web app `messagingSenderId` |
| `FIREBASE_VAPID_PUBLIC_KEY` | for push | public key under Cloud Messaging, Web Push certificates |
| `NOTIFY_ADMIN_TOKEN` | optional | 32+ characters; enables announcements |
| `NOTIFICATION_RETENTION_DAYS` | optional | default 90; read or deleted notifications older than this are removed |
| `RESEND_API_KEY`, `EMAIL_FROM` | for email | already declared in CatGPT |
| `WEB_ORIGIN` | existing | used for links in email |

The web app needs no new variables: it reads the public settings from `GET /notifications/config`. The certificate's *private* key is not used (FCM signs the push itself). Without all five Firebase variables, in-app notifications work and the settings page says push is not configured.

## 5. Database

Migration `packages/db/prisma/migrations/20261205120000_notifications`. It only **adds** four tables (`Notification`, `NotificationDelivery`, `PushDevice`, `NotificationPreference`) with their indexes and foreign keys. No existing table or row is changed. In `PushDevice`, the `endpoint` column holds the FCM token; `p256dh` and `auth` are unused leftovers of the old Web Push and are left empty.

## 6. API

All routes need the Supabase bearer token except the admin one.

| Method and path | Purpose |
|---|---|
| `GET /notifications?cursor&limit&unread&category` | history (limit up to 50) |
| `GET /notifications/unread-count` | badge |
| `GET /notifications/stream` | live events (SSE) |
| `POST /notifications/:id/read` | mark one read |
| `POST /notifications/read-all` | mark all read |
| `DELETE /notifications/:id` | delete one |
| `DELETE /notifications` | clear all |
| `POST /notifications/test` | notify yourself (5 per minute) |
| `GET /notifications/config` | public Firebase settings, email availability |
| `GET`, `PUT /notifications/preferences` | preferences |
| `GET /notifications/devices` | list devices |
| `POST /notifications/devices` (body `{token}`) | register or refresh a browser |
| `DELETE /notifications/devices` (body `{token}`), `DELETE /notifications/devices/:id` | remove |
| `POST /admin/notifications/announcements` (`x-admin-token`) | announcement to all users, or to `userIds`; the same `id` never notifies twice |

Notifications are created only by the server. There is no public "create" endpoint.

Announcement example:

```bash
curl -X POST "$API_URL/admin/notifications/announcements" \
  -H "x-admin-token: $NOTIFY_ADMIN_TOKEN" -H "content-type: application/json" \
  -d '{"id":"2026-12-maintenance","title":"Maintenance tonight","body":"CatGPT will be briefly unavailable at 11pm."}'
```

## 7. Code map

- API: `apps/api/src/services/notifications/`, `routes/notifications.ts`, generic per-user publish/subscribe in `services/events.ts`; scheduler started with the generation worker; trigger calls in the modules listed in section 2.
- Shared types: `packages/types/src/notifications.ts`.
- Web: `components/notifications/`, `app/notifications/`, `lib/push.ts`, `lib/notification-hooks.ts`, `lib/notification-links.ts`, `public/sw.js` (push, click, token rotation), bell added to page headers, runtime mounted in `app/providers.tsx`, push removed on sign-out in `lib/auth.tsx`.

## 8. Deployment

1. In the Firebase console, for one project:
   - Project settings, General, Your apps: add a **Web** app and note `apiKey`, `appId`, `messagingSenderId`.
   - Project settings, Cloud Messaging, Web Push certificates: generate a key pair and note the **public** key.
   - Project settings, Service accounts: **Generate new private key** (downloads a JSON file). Check "Firebase Cloud Messaging API (V1)" is enabled.
2. Add the five `FIREBASE_*` variables (and optionally `NOTIFY_ADMIN_TOKEN`) to the **API** service on Railway, and to the worker service if it runs separately. Never commit them; delete the downloaded JSON file afterwards.
3. Deploy the API. `railway.json` runs `prisma migrate deploy`, which creates the new tables. Check the deploy log shows the migration applied: the start command falls back to `migrate status` if deploy fails.
4. Deploy the web app. It must be served over HTTPS. The service worker version moved to `v4`.
5. Verify: sign in, open Notifications then Settings, turn push on, press "Send a test notification" with the app in another tab or minimised.

Rollback: redeploy the previous version. The new tables can stay.

## 9. Platform support

| Platform | In-app | Push |
|---|---|---|
| Chrome, Edge, Firefox on desktop | yes | yes, while the browser is running (including in the background, if the browser allows it) |
| Chrome and others on Android | yes | yes |
| Safari on macOS 16+ | yes | yes |
| iPhone and iPad (iOS 16.4+) | yes | only after "Add to Home Screen" |

Push needs the user's permission. The operating system's focus modes and battery savers can delay or hide it. If a CatGPT window is focused, the in-app alert is shown instead of a system notification (except on Safari/iOS, which requires every push to be shown).

## 10. Testing

**After the move to Firebase:** the results below that mention real Web Push describe the retired transport. Delivery through a real Firebase project has not been tested yet.

Run on 2026-12-03 against local throwaway databases. Production was not touched.

```bash
pnpm typecheck
pnpm --filter @catgpt/api test
# end to end through the real API and a LOCAL database (schema already applied):
NOTIFY_IT=1 NOTIFY_IT_DATABASE_URL="postgresql://...@127.0.0.1:5544/postgres" \
  pnpm --filter @catgpt/api exec vitest run src/services/notifications/
```

Results:

- Typecheck: all packages pass. Lint of the source folders: no errors.
- API tests: 537 passed, 40 opt-in tests skipped. One existing PDF test (`brand-guidelines-doc.test.ts`) failed in 2 of 4 full runs and passed in the other 2 and on its own.
- Notification tests: 11 unit (including the RFC 8291 published test vector) and 15 end-to-end, all pass. The push and email services are stubbed here; the stub verifies the VAPID signature and decrypts each push.
- Migration: applied to a database holding the previous schema; Prisma then reported no drift.
- Browser, production web build, headless Edge: 33 of 33 checks pass, with **real Web Push** through the Windows push service to two separate browser profiles. The AI image provider and Supabase auth were local stand-ins.
- Service worker click handling: checked by running `sw.js` against a fake worker scope.

| Requirement | Verified by |
|---|---|
| Appears on an event, without refresh; unread count updates | browser, API |
| Mark read, mark all, delete, clear | browser, API |
| Click opens the right page | browser (dropdown, push link, open app), service worker check |
| Push with permission; background and closed tab | browser (real push) |
| Multiple devices | browser (two profiles), API |
| No cross-user access | API (read, delete, stream, push, devices), browser |
| Expired tokens, retries, no duplicates | API (stubbed push service) |
| Preferences respected | API, browser |
| Email opt-in, delay, skip if read, sent once | API (stubbed Resend) |
| Existing features | typecheck, existing tests |

After merging with the newer `main` (CRM, WhatsApp, marketing agents, SEO): typecheck passes, lint has no errors, API tests 650 passed and 42 opt-in skipped, the 26 notification tests pass, the migration applies to the current `main` schema with no drift, and the web production build succeeds. The browser run above was not repeated after the merge. `video-motion-ffmpeg.test.ts` needs port 3000 to be free.

### Lead deadlines

From 09:00 India time on a lead's follow-up date (checked every 2 minutes, so a date set later that day is picked up too):

- The lead's owner (else the brand owner) gets a "Lead follow-ups" notification: bell, live alert, push, and email if opted in.
- The broker handling the lead gets a WhatsApp message; with no broker, the brand owner's number does. Leads the owner already had in the 09:00 digest are not sent to the owner again.
- Outside WhatsApp's 24-hour window the brand needs an approved alert template. Each attempt, delivered or not, is written to the lead's history.

This sends WhatsApp messages, not voice calls. The CRM sidebar bell stays; its own pop-ups now cover only overdue leads.

**Not verified**

- Real devices: Android, iPhone/iPad, macOS Safari, Firefox, Chrome.
- A physical click on an operating-system notification, and hearing the chime.
- A real email through Resend.
- A deployment on Railway, and two or more API processes sharing Redis.
- Fired end to end: image generation (ready and failed), new device, team chat, workspace add and remove, client approval response, failed document, announcement, test. The other triggers (campaigns, Execution Center, social publishing, Instagram, YouTube, reels, brand reviews, workspace join, social account events) were type-checked and reviewed but not fired.
