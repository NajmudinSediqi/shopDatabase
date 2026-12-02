import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { testDatabase } from "./database.mjs";
import { prepareTenantDemo } from "../src/prepare-tenant-demo.mjs";
import { createTenantDemo } from "../src/tenant-demo.mjs";
import { scopeSql, tenantSql } from "../src/tenant-sql.mjs";
import { migrate } from "../src/migrate.mjs";
import { register } from "../src/auth.mjs";
import { initializeTenant } from "../src/prepare-tenant-demo.mjs";
import { insertRecord } from "../src/db.mjs";

test("tenant SQL keeps strings intact, scopes nested joins and locks, and rejects ownership writes", () => {
  const uid = randomUUID();
  const read = scopeSql(
    "SELECT p.* FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE p.name='FROM suppliers'",
    uid,
  );
  assert(read.includes("'FROM suppliers'"));
  assert(read.includes(`WHERE uid='${uid}'`));
  assert(
    scopeSql("SELECT * FROM products WHERE id=? OR name=? FOR UPDATE", uid).includes(
      ") AND products.uid=",
    ),
  );
  assert.throws(() => scopeSql("UPDATE products SET uid=? WHERE id=?", uid));
  assert.throws(() => scopeSql("INSERT INTO products(id,uid) VALUES(?,?)", uid));
  assert.throws(() => scopeSql("SELECT * FROM unknown_table", uid));
});

test("conversion preserves a single owner's records without copying private defaults to another visitor", async () => {
  const db = await testDatabase({ triggers: true });
  try {
    await migrate(db.sql);
    const account = await register(
      db.sql,
      { email: "owner@example.test", password: "isolated-test-password" },
      true,
    );
    const product = await insertRecord(db.sql, "products", { name: "Existing private product" });
    await db.sql`UPDATE settings SET shop_phone='PRIVATE CONTACT',shop_name='PRIVATE SHOP' WHERE id=1`;
    await prepareTenantDemo(db.sql);
    const own = tenantSql(db.sql, account.user.id);
    assert.equal((await own`SELECT * FROM products`)[0].id, product.id);
    assert.equal((await own`SELECT * FROM settings`)[0].shop_phone, "PRIVATE CONTACT");
    const uid = randomUUID();
    await db.sql.begin(async (tx) => {
      await insertRecord(tx, "auth_users", {
        id: uid,
        email: "visitor@example.test",
        metadata: {},
      });
      await initializeTenant(tx, uid);
    });
    const visitor = tenantSql(db.sql, uid);
    assert.equal((await visitor`SELECT * FROM products`).length, 0);
    assert.notEqual((await visitor`SELECT * FROM settings`)[0].shop_phone, "PRIVATE CONTACT");
    assert.notEqual((await visitor`SELECT * FROM settings`)[0].shop_name, "PRIVATE SHOP");
  } finally {
    await db.close();
  }
});

test("ambiguous existing accounts stop conversion without assigning shared business rows", async () => {
  const db = await testDatabase({ triggers: true });
  try {
    await migrate(db.sql);
    for (const email of ["a@example.test", "b@example.test"])
      await register(db.sql, { email, password: "isolated-test-password" }, true);
    await assert.rejects(() => prepareTenantDemo(db.sql), { status: 409 });
    assert.equal(
      (await db.sql`SHOW COLUMNS FROM products`).some((c) => c.Field === "uid"),
      false,
    );
  } finally {
    await db.close();
  }
});

test("single database isolates signup, records, joins, mutations, invoices, stock, reports and super-admin inspection", async () => {
  const db = await testDatabase({ triggers: true });
  let server;
  try {
    await prepareTenantDemo(db.sql);
    await prepareTenantDemo(db.sql);
    const config = { appOrigin: "http://localhost:8080", production: false, allowSignup: true };
    server = await createTenantDemo({ sql: db.sql, config });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    let base = `http://127.0.0.1:${server.address().port}/api`;
    async function request(path, data, cookie = "") {
      const response = await fetch(base + path, {
        method: data === undefined ? "GET" : "POST",
        headers: { origin: config.appOrigin, "content-type": "application/json", cookie },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      });
      const text = await response.json();
      return {
        status: response.status,
        body: text,
        cookie: response.headers
          .getSetCookie()
          .map((c) => c.split(";")[0])
          .join("; "),
      };
    }
    const signup = (email) =>
      request("/auth/register", { email, password: "demo-test-password", fullName: email });
    const [a, b] = await Promise.all([signup("a@example.test"), signup("b@example.test")]);
    assert.equal(a.status, 200, JSON.stringify(a));
    assert.equal(b.status, 200, JSON.stringify(b));
    const query = (person, table, extra = {}) =>
      request("/data/query", { table, ...extra }, person.cookie);
    const action = (person, name, args) => request(`/actions/${name}`, args, person.cookie);
    for (const user of [a, b]) {
      const roles = await query(user, "user_roles");
      assert.equal(roles.status, 200, JSON.stringify(roles));
      assert.equal(roles.body.data.length, 1);
      assert.equal(roles.body.data[0].role, "admin");
      const settings = await query(user, "settings");
      assert.equal(settings.body.data.length, 1);
    }
    const product = await query(a, "products", {
      operation: "insert",
      values: { name: "A private product", code: "SAME" },
    });
    assert.equal(product.status, 200, JSON.stringify(product));
    const pid = product.body.data[0].id;
    const bProduct = await query(b, "products", {
      operation: "insert",
      values: { name: "B private product", code: "SAME" },
    });
    assert.equal(bProduct.status, 200);
    assert.equal((await query(b, "products")).body.data.length, 1);
    for (const operation of ["select", "update", "delete"]) {
      const response = await query(b, "products", {
        operation,
        filters: [{ column: "id", op: "eq", value: pid }],
        ...(operation === "update" ? { values: { name: "Stolen" } } : {}),
      });
      assert.equal(response.status, 200, JSON.stringify(response));
      assert.equal(response.body.data.length, 0);
    }
    assert.equal(
      (
        await query(a, "products", {
          operation: "insert",
          values: { name: "Forged", uid: b.body.data.user.id },
        })
      ).status,
      400,
    );
    const customer = await query(a, "customers", {
      operation: "insert",
      values: { name: "A customer" },
    });
    assert.equal(customer.status, 200);
    const cid = customer.body.data[0].id;
    // A cross-tenant reference is rejected by the database too, not just form checks.
    const category = await query(a, "categories", {
      operation: "insert",
      values: { name: "A private category" },
    });
    assert.equal(category.status, 200);
    await assert.rejects(() =>
      tenantSql(db.sql, b.body.data.user.id).unsafe(
        "INSERT INTO products(id,name,category_id) VALUES(?,?,?)",
        [randomUUID(), "Forbidden reference", category.body.data[0].id],
      ),
    );
    const quote = {
      currency: "AFN",
      rate: 1,
      exchange_rate: 70,
      paid: 1000,
      date: "2026-12-01",
      items: [{ product_id: pid, qty: 10, unit_price: 100 }],
    };
    assert.equal((await action(b, "create_purchase", { payload: quote })).status, 400);
    const buy = await action(a, "create_purchase", {
      payload: { ...quote, location: "warehouse" },
    });
    assert.equal(buy.status, 200, JSON.stringify(buy));
    const bBuy = await action(b, "create_purchase", {
      payload: {
        ...quote,
        items: [{ product_id: bProduct.body.data[0].id, qty: 10, unit_price: 100 }],
      },
    });
    assert.equal(bBuy.status, 200, JSON.stringify(bBuy));
    const [aBill, bBill] = await Promise.all([query(a, "purchases"), query(b, "purchases")]);
    assert.equal(aBill.body.data[0].invoice_code, "P-00001");
    assert.equal(bBill.body.data[0].invoice_code, "P-00001");
    const transfer = await action(a, "transfer_stock", {
      _product_id: pid,
      _qty: 5,
      _from: "warehouse",
    });
    assert.equal(transfer.status, 200, JSON.stringify(transfer));
    const sale = await action(a, "create_sale", {
      payload: {
        ...quote,
        customer_id: cid,
        paid: 300,
        items: [{ product_id: pid, qty: 2, unit_price: 150 }],
      },
    });
    assert.equal(sale.status, 200, JSON.stringify(sale));
    const stock = await query(a, "product_stock");
    assert.equal(stock.status, 200, JSON.stringify(stock));
    assert.equal(Number(stock.body.data[0].qty), 8);
    const otherStock = await query(b, "product_stock");
    assert.equal(Number(otherStock.body.data[0].qty), 10);
    const nested = await query(b, "sales", { selection: "*,sale_items(*),customers(*)" });
    assert.equal(nested.status, 200);
    assert.equal(nested.body.data.length, 0);
    const report = await action(b, "report_summary", {});
    assert.equal(report.status, 200, JSON.stringify(report));
    assert.equal(Number(report.body.data.revenue_afn), 0);
    const daily = await action(a, "report_daily", {});
    assert.equal(daily.status, 200, JSON.stringify(daily));
    assert.equal(daily.body.data.length, 1);
    for (const name of ["sales_lines", "purchase_lines", "report_daily"]) {
      const result = await action(b, name, {});
      assert.equal(result.status, 200, `${name}: ${JSON.stringify(result)}`);
    }
    const requestId = randomUUID(),
      expense = {
        table: "expenses",
        operation: "insert",
        values: {
          amount: 25,
          currency: "AFN",
          rate: 1,
          exchange_rate: 70,
          date: "2026-12-01",
          expense_type: "expense",
        },
      };
    const repeat = async () => {
      const response = await fetch(base + "/data/query", {
        method: "POST",
        headers: {
          origin: config.appOrigin,
          "content-type": "application/json",
          cookie: a.cookie,
          "x-submission-id": requestId,
          "x-submission-owner": a.body.data.user.id,
        },
        body: JSON.stringify(expense),
      });
      assert.equal(response.status, 200, await response.text());
    };
    await Promise.all([repeat(), repeat(), repeat()]);
    assert.equal((await query(a, "expenses")).body.data.length, 1);
    assert.equal((await query(b, "expenses")).body.data.length, 0);
    const settingsA = await query(a, "settings", {
      operation: "update",
      values: { shop_name: "Only A" },
      filters: [{ column: "id", op: "eq", value: 1 }],
    });
    assert.equal(settingsA.status, 200, JSON.stringify(settingsA));
    assert.notEqual((await query(b, "settings")).body.data[0].shop_name, "Only A");
    assert.equal((await request("/demo/admin/users", undefined, b.cookie)).status, 403);
    await new Promise((resolve) => server.close(resolve));
    server = await createTenantDemo({ sql: db.sql, config, superAdminUserId: a.body.data.user.id });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    base = `http://127.0.0.1:${server.address().port}/api`;
    const admin = await request("/demo/admin/users", undefined, a.cookie);
    assert.equal(admin.status, 200, JSON.stringify(admin));
    assert.equal(admin.body.data.length, 2);
    assert.equal(
      (
        await request(
          `/demo/admin/records?shop=${b.body.data.user.id}&table=products`,
          undefined,
          a.cookie,
        )
      ).body.data.rows.length,
      1,
    );
    assert.equal(
      (
        await request(
          `/demo/admin/records?shop=${b.body.data.user.id}&table=auth_users`,
          undefined,
          a.cookie,
        )
      ).status,
      400,
    );
    assert.equal((await query(a, "products")).body.data[0].name, "A private product");
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await db.close();
  }
});
