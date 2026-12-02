import { describe, expect, it } from "vitest";
import { inventoryMatches, inventoryMovementTotals, inventoryValue } from "./warehouse-summary";

const shared = { id: "both", stock: 10, warehouse_qty: 6, shop_qty: 4, min_stock: 1, avg_cost_afn: 100, avg_cost_usd: 1.5 };
const warehouse = { ...shared, id: "warehouse", stock: 2, warehouse_qty: 2, shop_qty: 0 };
const shop = { ...shared, id: "shop", stock: 3, warehouse_qty: 0, shop_qty: 3 };

describe("warehouse location valuation", () => {
  it("includes shared products but values only the selected location", () => {
    const products = [shared, warehouse, shop];
    const inWarehouse = products.filter(p => inventoryMatches(p, "warehouse"));
    const inShop = products.filter(p => inventoryMatches(p, "shop"));
    expect(inWarehouse.map(p => p.id)).toEqual(["both", "warehouse"]);
    expect(inShop.map(p => p.id)).toEqual(["both", "shop"]);
    expect(inventoryValue(inWarehouse, "warehouse")).toEqual({ afn: 800, usd: 12 });
    expect(inventoryValue(inShop, "shop")).toEqual({ afn: 700, usd: 10.5 });
    expect(inventoryValue(products, null)).toEqual({ afn: 1500, usd: 22.5 });
    // Search/product filtering scopes the cards to just the visible products.
    expect(inventoryValue([shared], "warehouse")).toEqual({ afn: 600, usd: 9 });
  });

  it("moves value between locations, conserves combined value and reflects exits and reversed transfers", () => {
    const transferred = { ...shared, warehouse_qty: 4, shop_qty: 6 };
    expect(inventoryValue([transferred], "warehouse").afn).toBe(400);
    expect(inventoryValue([transferred], "shop").afn).toBe(600);
    expect(inventoryValue([transferred], null)).toEqual(inventoryValue([shared], null));
    const afterExit = { ...transferred, stock: 9, shop_qty: 5 };
    expect(inventoryValue([afterExit], "warehouse").afn).toBe(400);
    expect(inventoryValue([afterExit], "shop").afn).toBe(500);
    const afterInput = { ...afterExit, stock: 11, warehouse_qty: 6 };
    expect(inventoryValue([afterInput], "warehouse").afn).toBe(600);
    expect(inventoryValue([afterInput], "shop").afn).toBe(500);
    const reversed = { ...transferred, warehouse_qty: 6, shop_qty: 4 };
    expect(inventoryValue([reversed], "warehouse")).toEqual(inventoryValue([shared], "warehouse"));
  });

  it("does not let a missing historic USD quote at an empty location poison its zero value", () => {
    const missing = { ...warehouse, avg_cost_usd: null };
    expect(inventoryValue([missing], "warehouse").usd).toBeNull();
    expect(inventoryValue([missing], "shop")).toEqual({ afn: 0, usd: 0 });
    expect(inventoryValue([], null)).toEqual({ afn: 0, usd: 0 });
  });

  it("scopes incoming, outgoing, adjustments and transfers to the chosen location", () => {
    const moves = [
      { product_id: "both", location: "warehouse", type: "in", qty: 10 },
      { product_id: "both", location: "warehouse", type: "transfer", qty: -4 },
      { product_id: "both", location: "shop", type: "transfer", qty: 4 },
      { product_id: "both", location: "shop", type: "out", qty: -1 },
      { product_id: "both", location: "shop", type: "adjust", qty: -1 },
      { product_id: "other", location: "warehouse", type: "in", qty: 100 },
    ];
    const ids = new Set(["both"]);
    expect(inventoryMovementTotals(moves, ids, "warehouse")).toEqual({ incoming: 10, outgoing: 4 });
    expect(inventoryMovementTotals(moves, ids, "shop")).toEqual({ incoming: 4, outgoing: 2 });
    expect(inventoryMovementTotals(moves, ids, null)).toEqual({ incoming: 10, outgoing: 2 });
  });
});
