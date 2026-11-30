import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { testDatabase } from "./database.mjs";
import { migrate } from "../src/migrate.mjs";
import { insertRecord } from "../src/db.mjs";
import { runAction, queryData, loadColumns } from "../src/data.mjs";

test("inventory, reports and remaining balances use historical quotes and preserve unknown legacy rates", async () => {
  const db = await testDatabase(), { sql } = db;
  const user = { id: randomUUID(), admin: true, member: true, permissions: new Set() };
  try {
    await migrate(sql);
    const columns = await loadColumns(sql);
    const supplier = await insertRecord(sql, "suppliers", { name: "Historical supplier" });
    const customer = await insertRecord(sql, "customers", { name: "Historical customer" });
    const product = await insertRecord(sql, "products", { name: "Historic cost" });
    const purchaseIds = [];
    for (const [date, exchange_rate] of [["2026-11-01", 50], ["2026-11-02", 100]]) {
      purchaseIds.push(await runAction(sql, user, "create_purchase", { payload: { supplier_id: supplier.id, date,
        currency: "AFN", rate: 1, exchange_rate, paid: 0, items: [{ product_id: product.id, qty: 10, unit_price: 100 }] } }));
      await queryData(sql, columns, user, { table: "expenses", operation: "insert", values: {
        date, amount: 100, currency: "AFN", rate: 1, exchange_rate, expense_type: "expense",
      } });
    }
    const read = table => queryData(sql, columns, user, { table });
    let [stock] = await read("product_stock");
    assert.equal(Number(stock.avg_cost_afn), 100);
    assert.equal(Number(stock.avg_cost_usd), 1.5);
    assert.equal(Number(stock.last_buy_exchange_rate), 100);
    const saleIds = [];
    for (const [date, exchange_rate, unit_price] of [["2026-11-01", 50, 200], ["2026-11-02", 100, 100]]) {
      saleIds.push(await runAction(sql, user, "create_sale", { payload: { customer_id: customer.id, date,
        currency: "AFN", rate: 1, exchange_rate, paid: 0, items: [{ product_id: product.id, qty: 5, unit_price }] } }));
    }
    for (const [kind, party, bill] of [["customer", customer, saleIds[0]], ["supplier", supplier, purchaseIds[0]]]) {
      await queryData(sql, columns, user, { table: `${kind}_payments`, operation: "insert", values: {
        [`${kind}_id`]: party.id, [kind === "customer" ? "sale_id" : "purchase_id"]: bill,
        amount: 900, currency: "AFN", exchange_rate: 5, date: "2026-11-03",
      } });
    }
    assert.equal(Number((await read("customer_balances"))[0].converted_balance), 7);
    assert.equal(Number((await read("supplier_balances"))[0].converted_balance), 12);
    const summary = await runAction(sql, user, "report_summary", {});
    assert.equal(summary.usd.revenue_afn, 25);
    assert.equal(summary.usd.cogs_afn, 15);
    assert.equal(summary.usd.expenses_afn, 3);
    const daily = await runAction(sql, user, "report_daily", {});
    assert.equal(daily[0].revenue_usd, 20);
    assert.equal(daily[0].expenses_usd, 2);
    const ledger = await runAction(sql, user, "expense_ledger", { expense_type: "expense", today: "2026-11-02", month_from: "2026-11-01", month_to: "2026-11-30" });
    assert.equal(ledger.stats.total_usd, 3);
    assert.equal(ledger.stats.today_usd, 1);
    for (const action of ["sales_lines", "purchase_lines"]) {
      const lines = await runAction(sql, user, action, {});
      assert.equal(lines.stats.afn_other, action === "sales_lines" ? 25 : 30);
      assert.ok(lines.rows.every(r => r.exchange_rate > 0));
    }
    await sql`UPDATE settings SET usd_to_afn=999 WHERE id=1`;
    assert.deepEqual(await runAction(sql, user, "report_summary", {}), summary);
    assert.equal(Number((await read("product_stock"))[0].avg_cost_usd), 1.5);
    assert.equal(Number((await read("customer_balances"))[0].converted_balance), 7);
    const staff = { ...user, admin: false, permissions: new Set(["stock.view"]) };
    const hidden = await queryData(sql, columns, staff, { table: "product_stock" });
    assert.equal(Object.hasOwn(hidden[0], "avg_cost_usd"), false);
    await sql`UPDATE stock_movements SET exchange_rate=NULL WHERE ref_type='purchase' AND ref_id=${purchaseIds[0]}`;
    [stock] = await read("product_stock");
    assert.equal(stock.avg_cost_usd, null);
    await sql`UPDATE expenses SET exchange_rate=NULL WHERE date='2026-11-01'`;
    assert.equal((await runAction(sql, user, "report_summary", {})).usd.expenses_afn, null);
  } finally { await db.close(); }
});
