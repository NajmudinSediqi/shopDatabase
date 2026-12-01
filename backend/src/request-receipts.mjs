import { createHash } from "node:crypto";
import { assert } from "./errors.mjs";

export const reliableActions = new Set(["create_sale", "create_purchase", "save_supplier", "create_purchase_product", "pay_supplier_products", "transfer_stock"]);
export const reliableTables = new Set(["products", "categories", "customers", "suppliers", "expenses", "expense_categories", "employees", "salary_payments", "customer_debts", "supplier_debts", "customer_payments", "supplier_payments", "stock_movements"]);
export function reliableMutation(path, data) {
  if (path === "/api/actions/save_supplier" && data.id) return false;
  return path === "/api/data/query"
    ? data.operation === "insert" && reliableTables.has(data.table)
    : path.startsWith("/api/actions/") && reliableActions.has(path.slice(13));
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  return value;
}
export async function withReceipt(sql, user, requestId, path, data, callback) {
  assert(typeof requestId === "string" && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(requestId), 400, "Invalid submission ID");
  const hash = createHash("sha256").update(JSON.stringify(canonical({ path, data }))).digest("hex");
  return sql.begin(async tx => {
    await tx`INSERT INTO request_receipts(user_id,request_id,payload_hash) VALUES (${user.id},${requestId},${hash}) ON DUPLICATE KEY UPDATE request_id=request_id`;
    const [receipt] = await tx`SELECT payload_hash,result_json FROM request_receipts WHERE user_id=${user.id} AND request_id=${requestId} FOR UPDATE`;
    assert(receipt.payload_hash === hash, 409, "این شناسه قبلاً برای اطلاعات دیگری استفاده شده است");
    if (receipt.result_json !== null) return JSON.parse(receipt.result_json);
    // Business code's begin/asUser reuses this transaction, never a second commit.
    const transactional = Object.assign((...args) => tx(...args), tx);
    transactional.begin = callback => callback(transactional);
    transactional.connection = callback => callback(transactional);
    const result = await callback(transactional);
    const encoded = JSON.stringify(result ?? null);
    await tx`UPDATE request_receipts SET result_json=${encoded} WHERE user_id=${user.id} AND request_id=${requestId}`;
    return result;
  });
}
