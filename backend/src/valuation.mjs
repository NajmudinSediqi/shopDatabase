/** A missing historic quote must not silently drop a nonzero amount from a total. */
export function usdSum(expression, rate = "exchange_rate") {
  return `CASE WHEN SUM(CASE WHEN (${expression})<>0 AND (${rate} IS NULL OR ${rate}<=0) THEN 1 ELSE 0 END)>0 THEN NULL ELSE COALESCE(SUM((${expression})/NULLIF(${rate},0)),0) END`;
}

export async function stockValuations(tx, ids) {
  if (!ids.length) return [];
  const marks = ids.map(() => "?").join(",");
  return tx.unsafe(`SELECT p.id AS product_id,
    COALESCE(v.avg_cost_usd,CASE WHEN COALESCE(v.buy_qty,0)=0 THEN 0 ELSE NULL END) AS avg_cost_usd,
    (SELECT COALESCE(pu.exchange_rate,CASE WHEN pu.currency='USD' THEN pu.rate END)
     FROM purchase_items pi JOIN purchases pu ON pu.id=pi.purchase_id WHERE pi.product_id=p.id
     ORDER BY pu.date DESC,pu.created_at DESC,pu.invoice_no DESC LIMIT 1) AS last_buy_exchange_rate
    FROM products p LEFT JOIN (
      SELECT product_id,SUM(qty) AS buy_qty,
        (${usdSum("qty*unit_cost_afn")})/NULLIF(SUM(qty),0) AS avg_cost_usd
      FROM stock_movements WHERE type='in' AND product_id IN (${marks}) GROUP BY product_id
    ) v ON v.product_id=p.id WHERE p.id IN (${marks})`, [...ids, ...ids]);
}
