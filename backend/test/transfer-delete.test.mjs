import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { testDatabase } from "./database.mjs";
import { migrate } from "../src/migrate.mjs";
import { insertRecord } from "../src/db.mjs";
import { runAction, queryData, loadColumns } from "../src/data.mjs";

test("confirmed transfer deletion reverses both sides atomically and never creates negative stock", async () => {
  const db = await testDatabase();
  const { sql } = db;
  const user = { id: randomUUID(), admin: true, member: true, permissions: new Set() };
  try {
    await migrate(sql);
    const p = await insertRecord(sql, "products", { name: "Paired transfer" });
    for (const location of ["warehouse", "shop"]) await runAction(sql, user, "create_purchase", { payload: {
      location, currency: "AFN", rate: 1, paid: location === "warehouse" ? 1000 : 500,
      items: [{ product_id: p.id, qty: location === "warehouse" ? 10 : 5, unit_price: 100 }],
    } });
    const stock = async () => {
      const [s] = await sql`SELECT warehouse_qty,shop_qty FROM product_stock WHERE product_id=${p.id}`;
      return [Number(s.warehouse_qty), Number(s.shop_qty)];
    };
    const transfer = async from => {
      await runAction(sql, user, "transfer_stock", { _product_id: p.id, _qty: 2, _from: from });
      return sql`SELECT * FROM stock_movements WHERE ref_type='transfer' AND product_id=${p.id}`;
    };
    for (const from of ["warehouse", "shop"]) {
      const pair = await transfer(from);
      assert.equal(pair.length, 2);
      await assert.rejects(() => runAction(sql, user, "change_stock_movement", { id: pair[0].id }), { status: 409 });
      await assert.rejects(() => runAction(sql, { ...user, admin: false, permissions: new Set(["stock.view"]) }, "change_stock_movement", { id: pair[0].id, confirm_transfer: true }), { status: 403 });
      await runAction(sql, user, "change_stock_movement", { id: pair[1].id, confirm_transfer: true });
      assert.equal((await sql`SELECT id FROM stock_movements WHERE ref_id=${pair[0].ref_id}`).length, 0);
      assert.deepEqual(await stock(), [10, 5]);
    }
    const pair = await transfer("warehouse");
    const sale = await runAction(sql, user, "create_sale", { payload: { currency: "AFN", rate: 1, paid: 600,
      items: [{ product_id: p.id, qty: 6, unit_price: 100 }] } });
    await assert.rejects(() => runAction(sql, user, "change_stock_movement", { id: pair[0].id, confirm_transfer: true }), { status: 400 });
    assert.deepEqual(await stock(), [8, 1]);
    assert.equal((await sql`SELECT id FROM stock_movements WHERE ref_id=${pair[0].ref_id}`).length, 2);
    await queryData(sql, await loadColumns(sql), user, { table: "sales", operation: "delete", filters: [{ column: "id", op: "eq", value: sale }] });
    const outcomes = await Promise.allSettled(pair.map(m => runAction(sql, user, "change_stock_movement", { id: m.id, confirm_transfer: true })));
    assert.equal(outcomes.filter(o => o.status === "fulfilled").length, 1);
    assert.deepEqual(await stock(), [10, 5]);
    const broken = await transfer("warehouse");
    await sql`DELETE FROM stock_movements WHERE id=${broken[0].id}`;
    await assert.rejects(() => runAction(sql, user, "change_stock_movement", { id: broken[1].id, confirm_transfer: true }), { status: 409 });
    assert.equal((await sql`SELECT id FROM stock_movements WHERE ref_id=${broken[0].ref_id}`).length, 1);
  } finally { await db.close(); }
});
