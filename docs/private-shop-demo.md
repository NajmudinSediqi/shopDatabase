# Private shop demo

## Selected behavior

Each registered visitor owns one private demo shop. Visitors must never see or modify another visitor's records, including by guessing record IDs or calling the API directly. Shared staff invitations are outside the initial demo scope.

The stable single-shop application is preserved on `main`, tagged `v2026.11.30`. Demo development belongs on `demo/private-shops`. This document is a development specification, not an implemented isolation guarantee. Do not enable public demo signup against the existing single-shop backend.

## Deployment boundary

- Use a separate demo domain, application directory, MySQL database and restricted database account. Never connect the demo to the live shop database or import real customer/supplier data.
- Keep demo credentials in ignored environment files. Use generated fictional sample data only.
- Keep the current production deployment unchanged. Demo schema work needs its own deliberate migrations and tests; existing production data must not be reset or reseeded.
- Use one Node application for the demo, not a Node process or pool per visitor, to respect shared-hosting process and connection limits.

## Implementation requirements

1. Create a shop record and owner membership atomically during registration. The authenticated user determines the shop on the server. Never trust a client-supplied shop identifier.
2. Scope all business records to the shop: products, categories, stock movements, customers, suppliers, invoices/items, debts, cash payments, supplier product settlements/allocations, employees/salary payments, expenses/withdrawals, exchange-rate snapshots and assistant histories. Scope branding, invoice settings and sequences too. System permission definitions may remain global.
3. Enforce same-shop foreign relationships and per-shop unique invoice numbers. Preserve atomic stock/invoice operations, sorted product locks, historical currency quotes and snapshotted sale costs.
4. Audit direct SQL actions, joined data queries, reports, balance/stock valuations, PDF exports and AI context. An owner role means owner of the current shop, not administrator of every demo shop.
5. Scope login, session refresh, password/profile changes, settings and uploaded images. Clear frontend caches on logout/account change; do not cache private responses publicly.
6. Provision sample data only into that visitor's shop. A reset action may clear only that shop, with confirmation and transactional safeguards. Set reasonable per-shop limits and registration/reset rate limits.
7. Disable real outbound SMTP, AI calls and other paid integrations by default in the public demo unless deliberately configured. Offer a clearly marked demo banner and explain that sample data can be reset.

## Release gate

Use two independently registered visitors and prove that each sees only its own shop. Test reads, guessed IDs, nested joins, edits/deletes, cross-shop product references, transfers, reports, exports, assistant context, settings and reset operations. Verify equal invoice codes can exist in different shops, stock cannot cross shops, and changing accounts cannot display stale cached data. Run existing financial and process lifecycle checks as well.

The demo is ready for public use only after these backend isolation tests pass. The branch name and frontend filtering alone provide no data isolation.
