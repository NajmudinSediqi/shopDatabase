import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { testDatabase } from "./database.mjs";
import { migrate } from "../src/migrate.mjs";
import { register } from "../src/auth.mjs";
import { loadColumns } from "../src/data.mjs";
import { createApiServer } from "../src/server.mjs";
import { withReceipt } from "../src/request-receipts.mjs";

test("durable receipts survive a lost response and server restart; duplicates, permissions and rollback remain correct", async () => {
  const db = await testDatabase(); let server;
  try {
    await migrate(db.sql);
    const account = await register(db.sql, { email: "receipt@example.test", password: "local-test-password" }, true);
    const columns = await loadColumns(db.sql);
    const options = { sql: db.sql, columns, config: { appOrigin: "http://localhost:8080", production: false } };
    server = createApiServer(options); server.listen(0, "127.0.0.1"); await once(server, "listening");
    let base = `http://127.0.0.1:${server.address().port}`;
    const id = randomUUID(), payload = { table: "expenses", operation: "insert", values: { amount: 125, currency: "AFN", exchange_rate: 70, expense_type: "expense", date: "2026-12-01" } };
    const submit = (data = payload, key = id) => fetch(base + "/api/data/query", { method: "POST", headers: { origin: "http://localhost:8080", "content-type": "application/json", "x-submission-id": key, cookie: `ledger_session=${account.token}` }, body: JSON.stringify(data) });
    let discard = true;
    server.prependListener("request", (req, res) => {
      if (discard && req.headers["x-submission-id"] === id) { discard = false; res.end = () => { res.destroy(); return res; }; }
    });
    await assert.rejects(() => submit());
    assert.equal(Number((await db.sql`SELECT COUNT(*) AS count FROM expenses`)[0].count), 1);
    await new Promise(resolve => server.close(resolve));
    server = createApiServer(options); server.listen(0, "127.0.0.1"); await once(server, "listening"); base = `http://127.0.0.1:${server.address().port}`;
    const results = await Promise.all(Array.from({ length: 5 }, async () => { const response = await submit(); assert.equal(response.status, 200); return (await response.json()).data[0].id; }));
    assert.equal(new Set(results).size, 1);
    assert.equal(Number((await db.sql`SELECT COUNT(*) AS count FROM expenses`)[0].count), 1);
    assert.equal((await submit({ ...payload, values: { ...payload.values, amount: 999 } })).status, 409);
    const wrongOwner = await fetch(base + "/api/data/query", { method: "POST", headers: { origin: "http://localhost:8080", "content-type": "application/json", "x-submission-id": randomUUID(), "x-submission-owner": randomUUID(), cookie: `ledger_session=${account.token}` }, body: JSON.stringify(payload) });
    assert.equal(wrongOwner.status, 401);
    assert.equal(Number((await db.sql`SELECT COUNT(*) AS count FROM expenses`)[0].count), 1);
    await db.sql`DELETE FROM user_roles WHERE user_id=${account.user.id}`;
    assert.equal((await submit()).status, 403);
    const brokenId = randomUUID();
    await assert.rejects(() => withReceipt(db.sql, { id: account.user.id }, brokenId, "/test", {}, async tx => {
      await tx`INSERT INTO customers(id,name) VALUES (${randomUUID()},'Should roll back')`;
      throw Error("injected failure");
    }));
    assert.equal(Number((await db.sql`SELECT COUNT(*) AS count FROM customers`)[0].count), 0);
    assert.equal(Number((await db.sql`SELECT COUNT(*) AS count FROM request_receipts WHERE request_id=${brokenId}`)[0].count), 0);
  } finally { if (server) await new Promise(resolve => server.close(resolve)); await db.close(); }
});
