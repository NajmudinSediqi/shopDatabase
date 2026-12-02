# Deployment release — 2026-12-02

Demo-only shared-database update: DEMO_TENANT_MODE=true replaces the pre-created database-slot setup. One explicitly named demo database stores indexed uid ownership on all business records, tenant-scoped reads/writes/reports, same-tenant reference checks, independent settings and invoice prefixes, automatic private-shop signup, and the read-only super-admin inspector. This DOES require demo schema preparation: back up the demo database, configure its one connection using configure-tenant-demo.mjs, then run npm run migrate. Do not run this conversion against the live shop. No per-visitor environment edits or databases are required. See docs/private-shop-demo.md.

Synchronization history now lives in Settings, with pagination, search, type/status/date filters, readable details, retry and export. The floating layout button is removed; background synchronization remains global. Staff can review only their own device-local history; shop settings still require settings.manage. This UI change requires no new migration.

Warehouse valuation follow-up: location filters include products present in that location even when also stocked elsewhere. Cards and row values use only the selected location's quantity; the combined view shows separate warehouse/shop values as well as their total. Search/product filters scope all cards. Recent movement counters respect location and include transfers only in a location-specific view. Valuation retains the existing weighted acquisition cost and historical USD quotes. No new migration is required for this change.

Automatic submission follow-up: new form contents create independent records without a manual synchronization review. Exact retries retain their ID and historical rate. Temporary failures and old server-readiness blocks resume automatically with bounded backoff while the app is open; earlier waiting/invalid records no longer block new saves. No new migration beyond 0021 is required.

Offline UI follow-up: queued records are now visible in their own tables with clear local/syncing/error states, readable review dialogs and retry controls. Synced server rows have green reviewable badges. Filters, owner isolation, confirmed totals and PDF exclusion are preserved. This UI follow-up adds no migration beyond the required 0021 receipt migration described below.

This release adds device-local drafts, persistent queued creation requests, offline app loading and transactional duplicate protection. **Apply the additive migration `0021_request_receipts.sql` before enabling these clients. Do not reset or seed an existing database.** See `docs/reliable-saving.md` for scope, tests, deployment and rollback. A queued record is shown as pending until the server confirms it.

This demo branch adds optional private-shop isolation. Enable it only in a separate demo application using `docs/private-shop-demo.md` and `deploy/demo/.env.example`. Each visitor needs one pre-created database with its own restricted account, plus a separate registry database. Demo preparation is a new, deliberate setup step for those NEW databases; do not run it on the live shop. Without `DEMO_PRIVATE_SHOPS=true`, existing single-shop behavior is preserved.

Warehouse/shop transfers can be deleted after explicit confirmation. Both linked stock movements are removed in one transaction; deletion is rejected if it would leave negative stock. Invoice-generated stock movements remain protected.

Display-currency preferences now apply to inventory, stock movements, reports and account totals using saved historical exchange rates. Inventory USD cost is weighted from inbound stock records. Remaining debts use their invoice rates; excess credits use their payment rates. Legacy records without a saved rate remain in their original currency rather than using today's rate. Those historical-currency changes use existing columns; the reliable-saving feature above DOES require migration 0021.

This release reduces repeated browser requests and includes bounded child-process cleanup.

Supplier product settlements can now dispatch from either **دکان** (shop) or **گدام** (warehouse), selected per transaction. Product choices show both stock quantities. Stock validation, edits, deletion and supplier history respect that source. Ordinary customer sales still draw only from shop stock. Location is recorded through existing stock movements; no schema migration is needed.

The default launcher includes `managed-service.cjs` for child-side IPC parent-loss handling. The updated isolated Ubuntu/Node 24 workflow passed all 13 tests, including five SIGKILL cycles and the proxy-disconnect regression; see `docs/process-lifecycle-ci.md` for the actual run and remaining Namecheap-specific limitations. Extract `app.cjs`, `launcher.cjs` and `managed-service.cjs` together with the rest of this release.

- Page queries reuse fresh data for one minute; inactive cache stays in browser memory for 15 minutes. No default interval polling. Stale queries can refresh on navigation, focus or reconnect. Local mutations retain their existing invalidations.
- Session requests are shared between route guards and the user hook, with a five-minute freshness window. Session/role/profile checks run every five minutes while visible; backend permission checks remain authoritative for every API request. Permission changes from another device can take up to five minutes to appear in navigation.
- Assistant settings no longer poll every 15 seconds. Branding no longer polls every minute. These refresh when stale on mount/focus/reconnect or after local updates.
- Manual currency settings no longer poll. Automatic exchange rates still refresh every five minutes while visible. Only users with settings permission attempt to publish the live rate.
- Login/logout clears the browser query cache. Session request errors are reported as errors instead of being mistaken for a signed-out session.

The old access poll alone requested session, roles and profile every 15 seconds: about 720 requests/hour per active tab, excluding navigation and other polls. Its five-minute equivalent is about 36 requests/hour (95% fewer scheduled access requests). This is a code-based estimate, not a production CPU benchmark. Requests consume CPU/database resources, but do not by themselves create the orphaned Node process pairs reported earlier. Both fixes matter independently.

## Update existing production installation

1. Back up your current application files and database. Keep the existing private root `.env` and production `node_modules`.
2. Extract this archive into the existing private application root `noordb.com`. Ensure hidden `.output` is extracted. It contains no real `.env`, database dump, uploads or development dependencies. Do not copy `.env.example` over your existing `.env`.
3. Run `npm run migrate` from this extracted deployment root using its existing production `.env`. This applies only missing migrations, including additive `0021_request_receipts.sql`; it preserves existing records. Back up first. Do not run setup, reset or seed. Private demo databases must each be migrated through the demo preparation procedure.
4. Keep cPanel Node.js 24, production mode, Application root `noordb.com`, URL `noordb.com`, startup **app.cjs**. Install dependencies with cPanel's npm install action or `npm install --omit=dev` only if needed. Restart once through cPanel.
5. Verify `/auth`, `/api/health` (including `reliableSubmissions: true`), login, navigation, saving an invoice and settings. Reload the browser to load the new assets. During an idle visible page, the previous 15-second session/role/settings request bursts should disappear. First visits, changed filters, saving data, stale focus refreshes and five-minute access checks still legitimately request data.

The worker-thread entry is optional and is not the default for this release. Its Namecheap staging requirements, SIGKILL limitations of the child launcher, and targeted process checks are documented in README.md.

Rollback: export any pending browser submissions first; keep the receipt table and IndexedDB data. Older versions cannot synchronize these queues. Restore the previous application files including their matching `.output`, preserve `.env` and the database, keep startup `app.cjs`, and restart through cPanel.
