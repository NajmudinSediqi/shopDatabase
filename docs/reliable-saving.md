# Reliable saving and offline use

This release uses Dexie.js/IndexedDB, a persistent submission queue and retry manager, a PWA manifest/service worker, and MySQL transaction receipts. It supports both the stable single-shop application and the separate private-shop demo. Production deployment remains an explicit owner operation.

## User behavior

- Create forms for sales/purchases, expenses/withdrawals, stock entries/transfers, product settlements, payments, opening debts, products and staff keep drafts on this device. Reopen the same form (and person, when applicable) in the same tab after refresh to recover it. Drafts are also listed in the synchronization panel.
- A submission is written locally before it is sent. A pending toast means saved on this device, NOT committed to MySQL. Pending rows never change confirmed stock, report totals or payments. Only a successful server transaction confirms a record.
- The synchronization panel shows pending, sending, confirmed and needs-review states, stable submission IDs, original payloads, manual retry and JSON export. A corrected, definitively rejected submission replaces its old queue entry. An uncertain network outcome must be checked/retried unchanged before creating a replacement.
- Retry delivery runs while the application is open, on reconnect/focus and on a bounded timer, using exponential delay and jitter. Invalid requests and expired/changed permissions need review; the queue never retries them indefinitely. After eight transient failures, use the panel's manual retry. The browser is not guaranteed to run synchronization while closed.
- Updates/deletes/settings/authentication are deliberately not automatically queued: stale edits and deletes need a later version/conflict protocol. Keep a connection for those operations. This release's automated queue is for the explicitly listed create actions and inserts, not arbitrary HTTP POST requests.
- The PWA installs after a successful online visit. It precaches a public, anonymous SPA shell and public assets. After a disconnected refresh it can reopen the app using the last signed-in account's local data. Only previously fetched data is available; an uncached page/query may be unavailable. An offline banner warns that displayed data can be old. Stock and permission checks run again on the server before a queued action commits.
- Browser API/financial responses are NEVER stored by the service worker. Read snapshots, drafts and queued records are stored in IndexedDB under the authenticated user ID and browser origin. Demo users have separate IDs/databases. Server-verified sessions and an expected-user header prevent sending one account's queue under another account after a cookie/account change.
- Logout hides the local account and retains its pending records for that account's next explicit login. Offline logout blocks automatic restoration, even if the server cookie could not be revoked while disconnected. Do not share a browser profile containing private shop data: local storage is not encrypted at rest by this application.
- IndexedDB durability is best effort. Persistent-storage permission is requested where supported. Clearing site data, private browsing cleanup, disk failure or losing the device can remove unsent data. Export pending records and drafts before clearing data or changing devices. Server database backups remain necessary.

## Required migration — existing data is retained

1. Back up the application files and database. Keep all private environment files.
2. Apply the NEW additive migration `backend/migrations/0021_request_receipts.sql` using the maintained migration runner. It adds only an internal InnoDB receipt table. Do not reset, seed, recreate or import a replacement database. Earlier migration files are unchanged.
3. For the stable cPanel package run `npm run migrate` from that application's root (its script reads the existing root `.env`). For the source workspace, `npm run backend:migrate` uses backend configuration. Confirm the intended environment before running either.
4. For the private demo, apply the migrations to EACH configured shop database using the existing explicit demo preparation command: `node --env-file=.env backend/src/prepare-demo.mjs`. Keep the registry and slot configuration unchanged. Do not point it at the live shop.
5. Deploy the matching built `.output`, backend source, shared files and maintained launcher files together. Keep startup `app.cjs`, Node 24 and existing ports/environment. The launcher now also serves the three generated public offline files with correct lengths/cache headers; the worker must not be installed from mismatched build output.
6. Restart the intended application. `/api/health` must report `reliableSubmissions: true`. New queued clients will refuse to upload to an older backend lacking this capability. Reload open tabs after deployment.

The request receipt is keyed by authenticated user and submission UUID, checks a canonical payload hash, and commits in the SAME transaction as the record/items/stock changes. Concurrent retries return the original result. A different payload under the same key returns 409. Permissions are checked again before replay. Receipts are not automatically expired: deleting them can make an old retry create a duplicate.

## Additional proxy fix

The isolated browser test reproduced `ERR_STREAM_WRITE_AFTER_END` in the launcher while network requests were interrupted. Proxy error/disconnect handling now unpipes/destroys the affected streams and never writes another response after completion. A regression test repeatedly disconnects clients and truncates upstream responses while checking the launcher remains healthy. This establishes a local defect; it does not establish the cause of the historical Namecheap parent exits.

## Verification

Tests use only disposable databases on an isolated MySQL/MariaDB instance via `MYSQL_ADMIN_URL`. The receipt test drops a response AFTER the transaction commits, restarts the API and retries concurrently: exactly one row remains. It also checks permission revocation, changed payload rejection and transactional rollback. Queue tests use fake-indexeddb to check reload persistence, leases, account checks and failed-record retention. The opt-in real browser test uses an isolated Chrome profile, the actual built application and service worker, offline refresh, restored drafts, multiple pending records, a changed server rate and reconnection.

Commands: `node --test backend/test/request-receipts.test.mjs backend/test/proxy-disconnect.test.mjs`; `npx vitest run`; `npm run typecheck`; `npm run build`. For the real browser test set `RUN_OFFLINE_BROWSER=1` and run `node --test backend/test/offline-browser.test.mjs`. On Windows it uses installed Chrome by default; elsewhere install Playwright Chromium, or set `PLAYWRIGHT_EXECUTABLE`. No production credentials are needed. `RUN_CPANEL_SMOKE=1` enables the existing built-app/process lifecycle smoke test separately.

Rollback: preserve the receipt table, existing business records, private `.env` and local IndexedDB. Export/reconcile pending submissions before reverting to an older frontend, since it will not display the queue. Restore matching frontend/backend/launcher files and restart only that application. Do not downgrade/drop the database or erase pending browser data.
