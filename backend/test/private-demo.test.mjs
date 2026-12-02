import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { testDatabase } from "./database.mjs";
import { preparePrivateDemo } from "../src/prepare-demo.mjs";
import {
  createPrivateDemo,
  demoConfiguration,
  assertRestrictedDatabase,
  startPrivateDemo,
} from "../src/private-demo.mjs";

test("demo configuration rejects missing, duplicated and production databases", () => {
  const id = randomUUID(),
    registry = "mysql://demo@localhost/registry",
    url = "mysql://demo@localhost/shop";
  const config = {
    DEMO_REGISTRY_DATABASE_URL: registry,
    DEMO_SHOPS_JSON: JSON.stringify([{ id, url }]),
  };
  assert.equal(demoConfiguration(config).shops.length, 1);
  assert.throws(() => demoConfiguration({}));
  assert.throws(() => demoConfiguration({ ...config, DATABASE_URL: url }));
  assert.throws(() => demoConfiguration({ ...config, DATABASE_URL: registry }));
  assert.throws(() =>
    demoConfiguration({
      ...config,
      DEMO_SHOPS_JSON: JSON.stringify([
        { id, url },
        { id: randomUUID(), url },
      ]),
    }),
  );
});

test("database grant checks reject global privileges, grant option and cross-schema access", async () => {
  for (const grant of [
    "GRANT ALL PRIVILEGES ON *.* TO 'demo'@'localhost'",
    "GRANT SELECT ON `other`.* TO 'demo'@'localhost'",
    "GRANT USAGE ON *.* TO 'demo'@'localhost' WITH GRANT OPTION",
    "GRANT `shared_role` TO 'demo'@'localhost'",
  ]) {
    const sql = async () => [{ name: "shop" }];
    sql.unsafe = async () => [{ grant }];
    await assert.rejects(() => assertRestrictedDatabase(sql), { status: 500 });
  }
});

test("two visitor shops isolate reads, guessed IDs, stock, reports, branding, sessions and registration capacity", async () => {
  const registryDb = await testDatabase(),
    first = await testDatabase(),
    second = await testDatabase();
  const databases = [registryDb, first, second];
  let server;
  try {
    for (const db of databases) await assertRestrictedDatabase(db.sql);
    const slots = [
      { id: randomUUID(), sql: first.sql },
      { id: randomUUID(), sql: second.sql },
    ];
    const env = {
      DEMO_PRIVATE_SHOPS: "true",
      DEMO_REGISTRY_DATABASE_URL: registryDb.url,
      DEMO_SHOPS_JSON: JSON.stringify(
        slots.map((slot, index) => ({ id: slot.id, url: [first.url, second.url][index] })),
      ),
      APP_ORIGIN: "http://localhost:8080",
      ALLOW_SIGNUP: "true",
      PORT: "0",
      HOST: "127.0.0.1",
    };
    await preparePrivateDemo(env);
    const options = {
      registry: registryDb.sql,
      shops: slots,
      config: { appOrigin: "http://localhost:8080", production: false, allowSignup: true },
    };
    server = await startPrivateDemo(env);
    let base = `http://127.0.0.1:${server.address().port}`;
    const request = async (path, data, cookie = "") => {
      const response = await fetch(base + "/api" + path, {
        method: data === undefined ? "GET" : "POST",
        headers: {
          origin: "http://localhost:8080",
          "content-type": "application/json",
          cookie,
        },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      });
      return {
        status: response.status,
        body: response.status === 204 ? null : await response.json(),
        cookie: response.headers
          .getSetCookie()
          .map((c) => c.split(";")[0])
          .join("; "),
      };
    };
    const signup = (email) =>
      request("/auth/register", { email, password: "demo-test-password", fullName: email });
    assert.equal(
      (await request("/auth/register", { email: "bad@example.test", password: "short" })).status,
      400,
    );
    assert.equal(
      Number(
        (await registryDb.sql`SELECT COUNT(*) AS count FROM demo_shops WHERE state='free'`)[0]
          .count,
      ),
      2,
    );
    const [a, b] = await Promise.all([signup("a@example.test"), signup("b@example.test")]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    const query = (cookie, table, extra = {}) =>
      request("/data/query", { table, ...extra }, cookie);
    const action = (cookie, name, data) => request(`/actions/${name}`, data, cookie);
    for (const person of [a, b]) {
      const roles = await query(person.cookie, "user_roles");
      assert.equal(roles.body.data.length, 1);
      assert.equal(roles.body.data[0].role, "admin");
      assert.equal(roles.body.data[0].user_id, person.body.data.user.id);
    }
    const product = await query(a.cookie, "products", {
      operation: "insert",
      values: { name: "Only visitor A" },
    });
    assert.equal(product.status, 200);
    const pid = product.body.data[0].id;
    assert.equal((await query(b.cookie, "products")).body.data.length, 0);
    const filter = [{ column: "id", op: "eq", value: pid }];
    for (const operation of ["select", "update", "delete"]) {
      const response = await query(b.cookie, "products", {
        operation,
        filters: filter,
        ...(operation === "update" ? { values: { name: "stolen" } } : {}),
      });
      assert.equal(response.status, 200);
      assert.equal(response.body.data.length, 0);
    }
    assert.equal((await query(a.cookie, "products")).body.data[0].name, "Only visitor A");
    const buy = {
      payload: {
        location: "shop",
        currency: "AFN",
        exchange_rate: 70,
        rate: 1,
        paid: 1000,
        items: [{ product_id: pid, qty: 10, unit_price: 100 }],
      },
    };
    assert.equal((await action(b.cookie, "create_purchase", buy)).status, 400);
    assert.equal((await action(a.cookie, "create_purchase", buy)).status, 200);
    assert.equal((await query(b.cookie, "stock_movements")).body.data.length, 0);
    assert.equal(
      (await query(b.cookie, "purchases", { selection: "*,purchase_items(*)" })).body.data.length,
      0,
    );
    const sale = {
      payload: {
        currency: "AFN",
        exchange_rate: 70,
        rate: 1,
        paid: 200,
        items: [{ product_id: pid, qty: 1, unit_price: 200 }],
      },
    };
    assert.equal((await action(a.cookie, "create_sale", sale)).status, 200);
    assert.equal(Number((await action(a.cookie, "report_summary", {})).body.data.revenue_afn), 200);
    assert.equal(Number((await action(b.cookie, "report_summary", {})).body.data.revenue_afn), 0);
    assert.equal(
      (await action(b.cookie, "transfer_stock", { _product_id: pid, _qty: 1, _from: "shop" }))
        .status,
      400,
    );
    await request("/branding/update", { title: "Private visitor A" }, a.cookie);
    assert.equal(
      (await request("/branding", undefined, a.cookie)).body.data.platform_title,
      "Private visitor A",
    );
    assert.notEqual(
      (await request("/branding", undefined, b.cookie)).body.data.platform_title,
      "Private visitor A",
    );
    const forged = a.cookie.replace(
      /ledger_demo_shop=[^;]+/,
      b.cookie.match(/ledger_demo_shop=[^;]+/)[0],
    );
    assert.equal((await query(forged, "products")).status, 401);
    assert.notEqual(
      (await request("/branding", undefined, forged)).body.data.platform_title,
      "Private visitor A",
    );
    assert.equal((await query("", "products")).status, 401);
    for (const path of ["/users/invite", "/users/role"])
      assert.equal((await request(path, {}, a.cookie)).status, 403);
    assert.equal(
      (await request("/profile/update", { email: "b@example.test" }, a.cookie)).status,
      403,
    );
    assert.equal((await signup("c@example.test")).status, 503);
    assert.equal((await signup("a@example.test")).status, 409);
    const signedIn = await request("/auth/login", {
      email: "a@example.test",
      password: "demo-test-password",
    });
    assert.equal(signedIn.status, 200);
    assert.equal((await query(signedIn.cookie, "products")).body.data[0].id, pid);
    await request("/auth/logout", {}, signedIn.cookie);
    assert.equal((await query(signedIn.cookie, "products")).status, 401);
    // Registry mapping persists across server restart; no visitor is assigned another shop.
    await new Promise((resolve) => server.close(resolve));
    server = await createPrivateDemo({ ...options, superAdminUserId: a.body.data.user.id });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    base = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await query(a.cookie, "products")).body.data[0].id, pid);
    assert.equal((await query(b.cookie, "products")).body.data.length, 0);
    assert.equal((await request("/demo/access", undefined, a.cookie)).body.data.superAdmin, true);
    assert.equal((await request("/demo/access", undefined, b.cookie)).body.data.superAdmin, false);
    assert.equal((await request("/demo/admin/users", undefined, b.cookie)).status, 403);
    assert.equal((await request("/demo/admin/users")).status, 401);
    const visitors = await request("/demo/admin/users", undefined, a.cookie);
    assert.equal(visitors.status, 200);
    assert.equal(visitors.body.data.length, 2);
    assert.equal(visitors.body.data.find((u) => u.id === a.body.data.user.id).counts.products, 1);
    assert.equal(JSON.stringify(visitors.body).includes("password_hash"), false);
    const aid = a.cookie.match(/ledger_demo_shop=([^;]+)/)[1];
    const detail = await request(
      `/demo/admin/records?shop=${aid}&table=products&page=1`,
      undefined,
      a.cookie,
    );
    assert.equal(detail.status, 200);
    assert.equal(detail.body.data.rows[0].id, pid);
    assert.equal(
      (await request(`/demo/admin/records?shop=${aid}&table=auth_users`, undefined, a.cookie))
        .status,
      400,
    );
    assert.equal((await request("/demo/admin/users", {}, a.cookie)).status, 405);
    // Simulate an account appearing in a reserved slot unexpectedly. Never give it
    // to a new visitor or recycle it after the failed registration.
    const bid = b.cookie.match(/ledger_demo_shop=([^;]+)/)[1];
    await registryDb.sql`UPDATE demo_shops SET state='free',email=NULL WHERE id=${bid}`;
    assert.equal((await signup("replacement@example.test")).status, 409);
    assert.equal(
      (await registryDb.sql`SELECT state FROM demo_shops WHERE id=${bid}`)[0].state,
      "quarantined",
    );
    assert.equal((await signup("another@example.test")).status, 503);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await Promise.all(databases.map((db) => db.close()));
  }
});
