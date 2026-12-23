# Instagram Trends: one-time Meta verification

Checks what the Meta API returns for one connected Instagram account. **Nothing runs it automatically**: it is started by hand over Railway SSH, after this branch is merged and deployed. Delete this folder when the verification is finished.

It reads the database in a read-only transaction, sends at most 15 GET requests to Meta, never runs the hashtag test, and prints a sanitized report without writing any file.

## Before running

- The deployment that includes this folder has succeeded.
- The API service has `DATABASE_URL`, `SOCIAL_TOKEN_KEY`, `META_APP_ID` and `META_APP_SECRET` (`META_GRAPH_VERSION` is optional). No new variables or volume are needed.
- The Instagram account is saved on the app's Instagram page. If two users saved it, the script stops without reading a token.
- On your computer, once: `npm install -g @railway/cli`, `railway login`, `railway link` (choose the project, environment and API service). The first `railway ssh` may ask to register an SSH key.

## Run it once

```bash
railway ssh -- node /app/tools/ig-trends-verification/verify.mjs --live --read-production-db --in-railway --account vgrandinfra
```

Copy the output from `# Meta API verification` to the end. It holds results, counts, permission names and cleaned error messages, and no tokens, secrets, IDs or handles.

To check the database connection first, without any Meta request:

```bash
railway ssh -- node /app/tools/ig-trends-verification/verify.mjs --check-database --read-production-db --in-railway
```

"Once" is a matter of procedure: the script does not stop a second run. Each run is read-only and sends at most 15 requests.

## Not yet confirmed inside Railway

- That the app is at `/app` and `node` is on the SSH session's PATH.
- That the SSH session receives the service's variables. If one is missing, the script names it and stops.

## Tests (offline)

```bash
node --test tools/ig-trends-verification/test/*.test.mjs
```

The real-Postgres test, which runs the command above against a mocked Meta, is skipped unless `PGLITE_DIR` points to a folder holding `@electric-sql/pglite` and `pglite-socket`.
