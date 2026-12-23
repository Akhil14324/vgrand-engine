# Instagram Trends: one-time Meta verification

Checks what the Meta API returns for one connected Instagram account. It reads the database in a read-only transaction, sends at most 15 GET requests to Meta, and never runs the hashtag test. Delete this folder, and its line in `railway.json`, when the verification is finished.

## Run it (Railway dashboard only)

1. API service, **Settings**: confirm a **volume** is attached. Without one the script refuses to run.
2. API service, **Variables**: add the two below, then press **Deploy**.

   | Variable | Value |
   |---|---|
   | `IG_TRENDS_VERIFY_ACCOUNT` | the Instagram handle, for example `vgrandinfra` |
   | `IG_TRENDS_VERIFY_RUN_ID` | any new ID, for example `run-2026-12-23-a` |

3. Open the new deployment's **Deploy Logs** and search for `IGTV`.
4. Copy the lines from `BEGIN REPORT` to `END REPORT`.
5. Delete both variables and press **Deploy**.

To run again, use a new run ID. A used ID is refused, even after a redeploy.

The report holds results, counts, permission names and cleaned error messages. It holds no tokens, secrets, IDs or handles.

The account must be saved on the app's Instagram page. If two users saved the same account, nothing is sent.

## Tests (offline)

```bash
node --test tools/ig-trends-verification/test/*.test.mjs
```

The real-Postgres test is skipped unless `PGLITE_DIR` points to a folder holding `@electric-sql/pglite` and `pglite-socket`.
