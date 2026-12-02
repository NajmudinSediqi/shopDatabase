import { sumKnown } from "./format";

export type InventoryLocation = "warehouse" | "shop";
export type InventoryAvailability = "all" | InventoryLocation | "low" | "empty";
type Stock = {
  stock: number;
  warehouse_qty: number;
  shop_qty: number;
  avg_cost_afn: number;
  avg_cost_usd: number | null;
};

export function inventoryLocation(availability: InventoryAvailability): InventoryLocation | null {
  return availability === "warehouse" || availability === "shop" ? availability : null;
}

export function inventoryQuantity(product: Stock, location: InventoryLocation | null) {
  return Math.max(0, location === "warehouse" ? product.warehouse_qty : location === "shop" ? product.shop_qty : product.stock);
}

// Use the same weighted acquisition cost as product_stock, retaining historic USD quotes.
// Transfers change each location's quantity without introducing another purchase cost.
export function inventoryValue(products: Stock[], location: InventoryLocation | null) {
  return {
    afn: products.reduce((sum, p) => sum + inventoryQuantity(p, location) * p.avg_cost_afn, 0),
    usd: sumKnown(products.map(p => {
      const qty = inventoryQuantity(p, location);
      return qty === 0 ? 0 : p.avg_cost_usd == null ? null : qty * p.avg_cost_usd;
    })),
  };
}

export function inventoryMatches(p: Stock & { min_stock: number | string }, availability: InventoryAvailability) {
  const location = inventoryLocation(availability);
  if (location) return inventoryQuantity(p, location) > 0;
  if (availability === "low") return p.stock <= Number(p.min_stock);
  if (availability === "empty") return p.stock <= 0;
  return true;
}

export function inventoryMovementTotals(
  moves: { product_id: string; location: string; type: string; qty: number | string }[],
  productIds: Set<string>,
  location: InventoryLocation | null,
) {
  return moves.reduce((totals, m) => {
    if (!productIds.has(m.product_id) || (location && m.location !== location)) return totals;
    // Internal transfers count at the selected location, but cancel in the combined view.
    if (m.type === "transfer" && !location) return totals;
    const qty = Number(m.qty);
    if (qty > 0) totals.incoming += qty;
    if (qty < 0) totals.outgoing -= qty;
    return totals;
  }, { incoming: 0, outgoing: 0 });
}
