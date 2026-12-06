# Independent daily publishing

A daily puzzle is now published as `public/daily/YYYY-MM-DD.json` alongside
the existing `today.json` and bounded history ledger, in one Git commit.
Once a date exists it is never regenerated or replaced. The scheduled
publisher fetches the current main branch before each attempt, uses a
non-force push, and verifies the public Raw response after publication. Raw verification
failures are visible warnings and do not block legacy Pages delivery.
The midnight-adjacent primary is backed by idempotent reconciliation at
07 and 37 minutes of every UTC hour, not just a single retry. A manual
run always targets the current UTC date; the primary alone may target
tomorrow in the existing final minute before midnight. The primary repairs
the current date first, so even a full day of missed triggers cannot be
silently skipped if the primary finally runs. All publishing jobs
queue rather than cancelling an earlier pending recovery.
Manual recovery is restricted to the main branch.

Production clients request their exact UTC date from the public GitHub Raw
endpoint (override the directory with `VITE_DAILY_BASE_URL`). They also support
the Raw `today.json` and existing Pages path as date-validated migration
fallbacks. Explicit `VITE_DAILY_URL` and local development retain the legacy
endpoint. No custom request header is sent to a cross-origin endpoint.
An IndexedDB transaction keeps the first accepted puzzle per date across
tabs; a cached same-day puzzle works offline. A missing date is unavailable,
not a rollover to yesterday, and retries on connectivity/visibility changes.

## Migration

1. Deploy the new client once. The existing daily Pages workflow remains
   enabled by default for pinned older clients, but new clients do not
   depend on it. A recovery run skips that compatibility deployment if Pages
   already serves both the same application build identity and payload.
2. Verify the new production application and native clients on their target
   platforms (including UTC midnight, offline and updates).
3. Once the legacy client compatibility window is over, set the repository
   Actions variable `TETHER_LEGACY_DAILY_PAGES_DEPLOY=false`. Then a daily-only
   commit no longer triggers an application rebuild. Code changes and manual
   deployments still trigger Pages.
4. Keep `today.json` through the migration; do not edit dated JSON files.

GitHub Raw is a public CDN, not a guaranteed data service. Its observed
cache-control is 300 seconds. A delayed publisher or unavailable Raw endpoint
can still prevent first-time downloads, but cannot cause new clients to
accept an incorrect date. The retry schedule mitigates lost events but is
not independent of GitHub Actions. For stronger guarantees, an external
watchdog must check the exact UTC dated file and dispatch the workflow
when a date is missing, using a repository-scoped Actions write credential.
Do not expose the daily secret or publish future puzzles ahead of the
existing one-minute window. If the workflow does not run even after an
independent dispatch, a separate trusted publisher and data origin are
needed for outage tolerance. An external watchdog should alert rather
than repeatedly dispatching while a publication is already queued/running.

## Manual recovery

In Actions > daily-level, select Run workflow on main. Confirm the
successful run and the exact date file on main, then verify public Raw.
A late-evening manual run still repairs today, not tomorrow. A successful
workflow does not itself prove the public endpoint is serving fresh bytes.

## Validation

`pnpm test` covers publishing, client rollover, and conflict handling.
To test the production-browser path build and serve the dist directory,
then run:

```sh
E2E_BASE_URL=http://127.0.0.1:5174/ node --test tests/e2e/independent_daily_publish.e2e.test.js
```

The E2E test injects controlled Raw/Pages responses and verifies real
IndexedDB behavior across reloads and simultaneous tabs. Set
`E2E_CHROMIUM_EXECUTABLE` if using an existing Chromium executable.

## Time model

The daily identifier is the Gregorian UTC calendar date, independent of
device time zone, daylight-saving changes, locale, or local midnight.
JavaScript and the scheduler use POSIX epoch milliseconds (a day is
86,400,000 ms); an inserted UTC leap second is not a representable ISO
second in JavaScript Date. Repeated or smeared clock ticks do not create a
second date/puzzle. The exact four-digit Gregorian date is validated by
round-tripping, and an invalid/out-of-range clock cannot initiate daily
requests. The active client rechecks wall-clock date periodically and on
visibility/connectivity changes, without repeated same-day network traffic.
It re-evaluates both forward and backward jumps when a valid replacement
payload is available. A wildly inaccurate device clock cannot be corrected
without a trusted time source; no change is made to the system clock.
