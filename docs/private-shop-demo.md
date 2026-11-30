# Private visitor shop demo

Implemented on `demo/private-shops`. The stable single-shop version remains on `main`, tagged `v2026.11.30`.

## Isolation

Each visitor claims one dedicated MySQL database and becomes its only owner. Existing queries, joins, invoices, stock actions, reports, PDF data, uploaded images stored as data URLs, settings and historical currency calculations run through that database's restricted account. The registry stores slot IDs, email addresses and provisioning state, never business records or database credentials.

The HttpOnly shop cookie is only a routing hint: the session token must authenticate inside the selected database. Changing the shop cookie does not grant access. Invitations, role assignment, email changes and AI endpoints are disabled for this initial demo. Password/profile changes remain available. Existing logout/account-change handling clears frontend caches. A Dari demo banner appears after login.

Registration reserves a slot under a row lock. Success activates it; failure quarantines it. A crash leaves provisioning slots unavailable. Slots are never automatically recycled. Visitors create their own records; automatic sample business data and public reset actions are not included.

## Separate cPanel application setup

1. Create a separate application directory/domain such as `demo.noordb.com`. Never point it at the live application's directory or database.
2. In cPanel create one NEW empty registry database and one NEW empty shop database per visitor slot. Create a DIFFERENT MySQL user for EACH database, with privileges on that database ONLY. Global privileges, cross-database grants, roles and GRANT OPTION are rejected. Include database-local privileges needed for existing migrations, views and triggers. The registry account must not access shop databases and vice versa.
3. Copy `deploy/demo/.env.example` to the private demo application's `.env`, replacing fictitious credentials and domain. Percent-encode URL credentials. Set `DEMO_PRIVATE_SHOPS=true`, `ALLOW_SIGNUP=true`, `DEMO_REGISTRY_DATABASE_URL` and `DEMO_SHOPS_JSON`. Leave `DATABASE_URL` unset in this separate application. If present it must differ from all demo databases. Never copy production credentials. Keep each slot UUID permanently paired with its database.
4. Install dependencies. From the demo root run `node --env-file=.env backend/src/prepare-demo.mjs`. It creates the separate registry tables and applies the existing shop migrations to demo databases. It does not reset databases or import business records. Startup rejects unused slots containing users/business records and active slots whose owner differs from the registry. Never register a populated database as a free slot.
5. Build locally with `npm run build`, deploy matching generated `.output`, backend source, `backend/demo-registry.sql`, shared files and cPanel launcher templates. Configure Node.js 24, production mode, startup `app.cjs`, the demo application root and demo URL. The maintained templates support both single-shop and explicit demo modes. Do not edit generated output.
6. Restart ONLY the demo application. Check `/api/health` (`demo: true`), register two visitors and verify separate products/settings.

The registry pool uses at most two connections; each slot uses at most one. Configure 1-20 slots: at most 22 connections per backend instance. Choose fewer slots if hosting quotas are lower. No per-visitor Node processes are spawned. Each slot holds one visitor account indefinitely. At capacity, signup returns an explanatory 503. Set `ALLOW_SIGNUP=false` to close registration while retaining logins. To add capacity, create another empty database/account, add a permanent slot UUID/configuration, prepare its schema and restart the demo. Public registration cannot create databases on cPanel.

If provisioning fails, do NOT change provisioning/quarantined slots back to free: an account may already have committed. Retire the slot and create a new empty database/UUID. Back up the registry together with its corresponding shop databases. Removing an existing registry slot from configuration fails startup closed. If cPanel cannot supply the required number of databases, this implementation needs hosting with a larger database quota; it does not provide unlimited tenants in one schema.

## Verification and rollback

Use only an isolated local MySQL/MariaDB server in `MYSQL_ADMIN_URL` for `node --test backend/test/private-demo.test.mjs`. It creates/drops disposable databases and restricted accounts. It checks two concurrent visitors, forged cookies, guessed IDs, cross-shop stock actions, reports, nested reads, branding, login/logout, persistence after restart and capacity limits. Run the regular single-shop tests too.

Production is untouched unless explicitly deployed there. Roll back the demo by stopping it and restoring matching files and registry/shop backups, keeping private environment files. The stable single-shop application continues with its existing database/environment and `app.cjs`; do not enable demo mode there. The separate registry schema is NOT a migration to run on the live shop.
