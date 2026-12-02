# Single-database private visitor demo

This implementation belongs only to `demo/private-shops`. The real project on `main` is unchanged. The older database-slot approach is replaced: one dedicated MySQL database holds all demo users and business records. Signup automatically creates a private shop; adding visitors does not require changing environment values or creating databases.

## Deploy to demo.noordb.com

1. Back up the demo database and current application files. Keep the real project separate. Use only your demo database, such as `zabasxjk_demoshopdb`, with its own MySQL user assigned in cPanel. The user needs table, view, index and trigger privileges inside that database. No global database-creation privilege or stored function is required.
2. Deploy the matching demo archive to the separate `demo.noordb.com` application root. Preserve the private root `.env`. Install dependencies with `npm install --omit=dev`.
3. If root `.env` already has a valid MySQL `DATABASE_URL`, run:

   ```bash
   node backend/src/configure-tenant-demo.mjs zabasxjk_demoshopdb
   ```

   This preserves `DATABASE_URL` and its credentials, creates `DEMO_DATABASE_URL` using the same connection credentials and the specified demo database name, enables `DEMO_TENANT_MODE`, disables the legacy slot mode and opens signup. It does not connect to MySQL or print credentials. Ensure that MySQL user has access to the demo database. If it needs a different user/password, edit only the private `DEMO_DATABASE_URL`; never share it in chat.
4. Set `APP_ORIGIN=https://demo.noordb.com` in the demo root `.env`. Alternatively copy `deploy/demo/.env.example` and fill in the one demo connection privately. `DEMO_REGISTRY_DATABASE_URL` and `DEMO_SHOPS_JSON` are unused in tenant mode.
5. Run `npm run migrate` from the deployed root. It detects tenant mode and prepares the one database. The explicit equivalent is `node --env-file=.env backend/src/prepare-tenant-demo.mjs`. The existing `prepare-demo.mjs` command also detects the new mode. Do not reset, drop or re-seed databases.
6. Use Node.js 24, Production, startup file `app.cjs`, and restart only the demo application. `/api/health` must report `demo: true` and `tenantMode: "shared-database"`. Register two users and verify that their products, settings, invoices and reports remain separate.

## Ownership and enforcement

Each business table has a non-null indexed `uid`, equal to the authenticated owner's `auth_users.id`. A user cannot supply or edit this column through the data API. Backend SQL runs through one tenant-scoped database facade for all business queries, joins, reports, stock mutations, historical valuations, settings and AI. All query values stay parameterized; the tenant ID comes only from the authenticated session. Unknown SQL forms fail closed. Locking queries keep their real row locks, and business actions retain their READ COMMITTED transactions.

UUID entity keys remain globally unique. Natural keys such as product codes, category names, invoice codes and permission codes are unique per tenant. Settings and invoice sequence keys are composite with uid. Database triggers reject cross-tenant foreign references and ownership changes. Aggregate views expose their owning entity uid and are scoped by the same facade. Login identities, session tokens, schema bookkeeping and the identity lock remain internal system tables, not public business records. They are not exposed through the generic data API.

Registration creates the login, private settings/defaults, profile and owner role in one transaction. Every visitor owns their own shop and has all business permissions. Invitations remain disabled because this demo is private per visitor, rather than a shared staff workspace. AI uses only the requesting tenant's data when configured. No per-user databases, connections or Node processes are created; the backend uses a shared pool of five connections.

Existing demo data with zero users becomes private defaults; a single existing owner's data remains owned by that same user. Multiple existing accounts with unassigned shared records stop preparation for deliberate ownership review. The script does not guess ownership or merge databases from the old slot deployment. Existing private settings and categories are never copied to new visitors. Preparation is restartable; the server refuses to run until the completion marker is set. Back up first because MySQL DDL is not transactional.

## Super administrator

The intended owner account is `najmudin.sediqi2002@gmail.com`. Register and verify it, then obtain its immutable `auth_users.id` from the demo database in phpMyAdmin. You can bind it automatically from the cPanel terminal after verifying the account: `node --env-file=.env backend/src/set-demo-admin.mjs najmudin.sediqi2002@gmail.com`. This writes its UUID to `DEMO_SUPER_ADMIN_USER_ID` in the private demo `.env`; then restart only the demo app. Alternatively set that UUID manually. The UUID, not a public email or signup option, grants cross-tenant review. An empty value disables the inspector.

Only that authenticated account sees Settings → **مدیریت کاربران دمو**. It lists visitors, signup/latest retained-session dates and record counts. A user's detail dialog shows paginated read-only records for that selected uid. Ordinary demo owners receive 403 from the admin endpoints. Password hashes, session tokens and internal configuration are excluded by a business-table allowlist. The inspector does not impersonate users or change routing cookies. Session dates are not a durable login audit trail.

## Local verification and rollback

Tests use disposable databases and restricted MySQL accounts with `MYSQL_ADMIN_URL`, never the private application connection. Run `node --test backend/test/tenant-demo.test.mjs`. Cross-tenant IDs, joins, updates/deletes, stock/invoices, reports, settings, signup and admin-only review must pass before deployment.

Rollback requires matching pre-conversion demo files AND the demo database backup. Do not point older single-shop code at a converted tenant database. The stable app and its original database are unaffected. This schema preparation is demo-only and is deliberately outside `backend/migrations/`.
