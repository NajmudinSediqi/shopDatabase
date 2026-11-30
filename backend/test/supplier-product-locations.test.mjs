import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { testDatabase } from "./database.mjs";
import { migrate } from "../src/migrate.mjs";
import { insertRecord } from "../src/db.mjs";
import { runAction } from "../src/data.mjs";

test("supplier goods use the chosen stock location through retries, edits, rollback and deletion", async () => {
  const db = await testDatabase();
  const { sql } = db;
  const owner = { id: randomUUID(), admin: true, member: true, permissions: new Set() };
  try {
    await migrate(sql);
    const supplier = await insertRecord(sql, "suppliers", { name: "Location test supplier" });
    const product = await insertRecord(sql, "products", { name: "Location product", pack_size: 6 });
    for (const location of ["warehouse", "shop"])
      await runAction(sql, owner, "create_purchase", {
        payload: {
          supplier_id: supplier.id,
          location,
          date: "2026-11-24",
          currency: "AFN",
          rate: 1,
          paid: 0,
          items: [
            { product_id: product.id, qty: location === "warehouse" ? 20 : 3, unit_price: 10 },
          ],
        },
      });
    const payload = {
      request_id: randomUUID(),
      supplier_id: supplier.id,
      location: "warehouse",
      date: "2026-11-24",
      currency: "AFN",
      rate: 1,
      items: [{ product_id: product.id, qty: 2, unit_kind: "pack", unit_price: 70 }],
    };
    const stock = async () => {
      const [s] =
        await sql`SELECT shop_qty,warehouse_qty FROM product_stock WHERE product_id=${product.id}`;
      return [Number(s.shop_qty), Number(s.warehouse_qty)];
    };
    const id = await runAction(sql, owner, "pay_supplier_products", { payload });
    assert.deepEqual(await stock(), [3, 8]);
    assert.equal(await runAction(sql, owner, "pay_supplier_products", { payload }), id);
    await assert.rejects(
      () =>
        runAction(sql, owner, "pay_supplier_products", {
          payload: { ...payload, location: "shop" },
        }),
      { status: 409 },
    );
    assert.equal(
      (await runAction(sql, owner, "supplier_product_history", { supplier_id: supplier.id }))[0]
        .location,
      "warehouse",
    );
    const update = {
      id,
      supplier_id: supplier.id,
      payload: {
        ...payload,
        location: "shop",
        items: [{ product_id: product.id, qty: 4, unit_price: 10 }],
      },
    };
    await assert.rejects(() => runAction(sql, owner, "update_supplier_products", update), {
      status: 400,
    });
    assert.deepEqual(await stock(), [3, 8]);
    update.payload.items[0].qty = 2;
    await runAction(sql, owner, "update_supplier_products", update);
    assert.deepEqual(await stock(), [1, 20]);
    update.payload.location = "warehouse";
    await runAction(sql, owner, "update_supplier_products", update);
    assert.deepEqual(await stock(), [3, 18]);
    delete update.payload.location;
    await runAction(sql, owner, "update_supplier_products", update);
    assert.deepEqual(await stock(), [3, 18]);
    await assert.rejects(
      () =>
        runAction(sql, owner, "create_sale", {
          payload: {
            ...payload,
            paid: 40,
            items: [{ product_id: product.id, qty: 4, unit_price: 10 }],
          },
        }),
      { status: 400 },
    );
    await runAction(sql, owner, "delete_supplier_products", { id, supplier_id: supplier.id });
    assert.deepEqual(await stock(), [3, 20]);
    await assert.rejects(
      () =>
        runAction(sql, owner, "pay_supplier_products", {
          payload: { ...payload, request_id: randomUUID(), location: "invalid" },
        }),
      { status: 400 },
    );
    const results = await Promise.allSettled(
      [1, 2].map(() =>
        runAction(sql, owner, "pay_supplier_products", {
          payload: {
            ...payload,
            request_id: randomUUID(),
            items: [{ product_id: product.id, qty: 15, unit_price: 10 }],
          },
        }),
      ),
    );
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.deepEqual(await stock(), [3, 5]);
  } finally {
    await db.close();
  }
});
