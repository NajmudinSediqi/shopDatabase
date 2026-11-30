// Outstanding balances retain the bill's historic quote; paid amounts must not
// revalue the remaining debt at today's rate (or the payment day's rate).
export async function balanceValuations(tx, table, rows) {
  const customer = table === "customer_balances", kind = customer ? "customer" : "supplier";
  const party = `${kind}_id`, invoices = customer ? "sales" : "purchases", invoiceKey = customer ? "sale_id" : "purchase_id";
  const ids = [...new Set(rows.map(r => r[party]))];
  if (!ids.length) return new Map();
  const marks = ids.map(() => "?").join(",");
  const bills = await tx.unsafe(`SELECT id,${party} AS party,currency,date,total-paid${customer ? "-discount" : ""} AS remaining,
    COALESCE(exchange_rate,CASE WHEN currency='USD' THEN rate END) AS quote,'invoice' AS kind
    FROM ${invoices} WHERE ${party} IN (${marks})
    UNION ALL SELECT id,${party},currency,date,amount,exchange_rate,'debt' FROM ${kind}_debts WHERE ${party} IN (${marks})
    ORDER BY date,id`, [...ids, ...ids]);
  const payments = await tx.unsafe(`SELECT id,${party} AS party,currency,date,amount,exchange_rate AS quote,debt_id,${invoiceKey} AS invoice_id
    FROM ${kind}_payments WHERE ${party} IN (${marks}) ORDER BY date,id`, ids);
  const allocations = customer ? [] : await tx.unsafe(`SELECT a.payment_id,a.purchase_id,a.amount FROM supplier_product_allocations a JOIN supplier_payments p ON p.id=a.payment_id WHERE p.supplier_id IN (${marks})`, ids);
  const allocationsByPayment = new Map();
  for (const a of allocations) {
    if (!allocationsByPayment.has(a.payment_id)) allocationsByPayment.set(a.payment_id, []);
    allocationsByPayment.get(a.payment_id).push(a);
  }
  const groups = new Map();
  for (const r of rows) groups.set(`${r[party]}:${r.currency}`, { bills: [], payments: [] });
  for (const bill of bills) groups.get(`${bill.party}:${bill.currency}`)?.bills.push({ ...bill, remaining: Math.round(Number(bill.remaining) * 100) });
  for (const payment of payments) groups.get(`${payment.party}:${payment.currency}`)?.payments.push({ ...payment, remaining: Math.round(Number(payment.amount) * 100) });
  const result = new Map();
  for (const [key, group] of groups) {
    const billById = new Map(group.bills.map(b => [`${b.kind}:${b.id}`, b]));
    // Apply explicitly linked payments first, then general credits to oldest bills.
    for (const p of group.payments) {
      const target = billById.get(p.debt_id ? `debt:${p.debt_id}` : `invoice:${p.invoice_id}`);
      if (target) { const used = Math.min(p.remaining, Math.max(0, target.remaining)); target.remaining -= used; p.remaining -= used; }
    }
    for (const p of group.payments) for (const a of allocationsByPayment.get(p.id) ?? []) {
      const b = billById.get(`invoice:${a.purchase_id}`);
      if (b) { const used = Math.min(p.remaining, Math.max(0, b.remaining), Math.round(Number(a.amount) * 100)); b.remaining -= used; p.remaining -= used; }
    }
    let nextBill = 0;
    for (const p of group.payments) while (p.remaining > 0 && nextBill < group.bills.length) {
      const b = group.bills[nextBill];
      const used = Math.min(p.remaining, Math.max(0, b.remaining)); b.remaining -= used; p.remaining -= used;
      if (b.remaining <= 0) nextBill++;
    }
    let converted = 0, known = true;
    for (const row of [...group.bills, ...group.payments.map(p => ({ ...p, remaining: -p.remaining }))]) {
      if (!row.remaining) continue;
      const quote = Number(row.quote);
      if (!Number.isFinite(quote) || quote <= 0) { known = false; break; }
      converted += row.remaining / 100 * (row.currency === "USD" ? quote : 1 / quote);
    }
    result.set(key, known ? converted : null);
  }
  return result;
}
