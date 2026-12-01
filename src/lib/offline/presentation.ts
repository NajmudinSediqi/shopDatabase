import type { Submission } from "./database";

export type LocalRecord = Record<string, unknown>;
export type OfflineFilters = {
  from?: string;
  to?: string;
  query?: string;
  person?: string;
  partyId?: string;
  expenseType?: string;
  category?: string;
  type?: string;
  currency?: string;
  productId?: string;
  location?: string;
  supplierType?: string;
  paymentStatus?: string;
};
export const resourceLabels: Record<string, string> = {
  sales: "فروش",
  purchases: "خرید",
  products: "جنس",
  customers: "مشتری",
  suppliers: "تأمین‌کننده",
  expenses: "مصرف / برداشت",
  employees: "کارمند",
  salary_payments: "پرداخت معاش",
  customer_payments: "پرداخت مشتری",
  supplier_payments: "پرداخت تأمین‌کننده",
  customer_debts: "باقی قبلی مشتری",
  supplier_debts: "باقی قبلی تأمین‌کننده",
  stock_movements: "حرکت موجودی",
  categories: "دسته‌بندی",
  expense_categories: "نوع مصرف",
  supplier_settlements: "ارسال جنس به تأمین‌کننده",
};
const actionResources: Record<string, string[]> = {
  create_sale: ["sales"],
  create_purchase: ["purchases"],
  save_supplier: ["suppliers"],
  create_purchase_product: ["products"],
  pay_supplier_products: ["sales", "supplier_settlements"],
  transfer_stock: ["stock_movements"],
};
export function submissionResources(entry: Submission): string[] {
  const body = entry.body as LocalRecord;
  return entry.path === "/data/query"
    ? [String(body["table"])]
    : (actionResources[entry.path.split("/").pop() ?? ""] ?? []);
}
export function submissionRecords(entry: Submission): LocalRecord[] {
  const body = entry.body as LocalRecord;
  if (entry.path === "/actions/transfer_stock")
    return [
      {
        product_id: body["_product_id"],
        qty: body["_qty"],
        from_location: body["_from"],
        to_location: body["_from"] === "warehouse" ? "shop" : "warehouse",
        date: body["_date"],
        note: body["_note"],
        type: "transfer",
      },
    ];
  const value = body["values"] ?? body["payload"] ?? body;
  return (Array.isArray(value) ? value : [value]).filter(
    (v) => v && typeof v === "object",
  ) as LocalRecord[];
}
export function resultIds(entry: Submission): string[] {
  const result = entry.result;
  if (typeof result === "string") return [result];
  return (Array.isArray(result) ? result : [result]).flatMap((value) => {
    if (!value || typeof value !== "object") return [];
    const row = value as LocalRecord;
    return typeof row["id"] === "string" ? [row["id"]] : [];
  });
}
export function recordTotal(row: LocalRecord): number | undefined {
  if (Array.isArray(row["items"]))
    return (
      row["items"].reduce(
        (sum, item) => sum + Number(item["qty"] || 0) * Number(item["unit_price"] || 0),
        0,
      ) - Number(row["discount"] || 0)
    );
  const value = row["amount"] ?? row["total"] ?? row["sell_price"] ?? row["salary"];
  return value == null ? undefined : Number(value);
}
export function matchesLocalRecord(
  row: LocalRecord,
  entry: Submission,
  filters: OfflineFilters,
  labels: Map<string, string> = new Map(),
) {
  const date = String(row["date"] ?? new Date(entry.createdAt).toISOString()).slice(0, 10);
  if ((filters.from && date < filters.from) || (filters.to && date > filters.to)) return false;
  const equals = (filter: string | undefined, value: unknown) =>
    !filter || filter === "all" || filter === String(value ?? "");
  if (
    !equals(filters.person, row["person_name"]) ||
    !equals(filters.expenseType, row["expense_type"] ?? "expense") ||
    !equals(filters.category, row["category_id"])
  )
    return false;
  if (
    !equals(filters.currency, row["currency"]) ||
    !equals(filters.supplierType, row["supplier_type"] ?? "supplier")
  )
    return false;
  const party = row["customer_id"] ?? row["supplier_id"] ?? row["party_id"];
  if (filters.partyId === "none" ? !!party : !equals(filters.partyId, party)) return false;
  const items = Array.isArray(row["items"]) ? (row["items"] as LocalRecord[]) : [];
  if (
    filters.productId &&
    filters.productId !== "all" &&
    row["product_id"] !== filters.productId &&
    !items.some((item) => item["product_id"] === filters.productId)
  )
    return false;
  const type = entry.path.endsWith("/transfer_stock") ? "transfer" : row["type"];
  if (!equals(filters.type, type)) return false;
  if (
    filters.location &&
    filters.location !== "all" &&
    row["location"] !== filters.location &&
    row["from_location"] !== filters.location &&
    row["to_location"] !== filters.location
  )
    return false;
  if (filters.paymentStatus && filters.paymentStatus !== "all") {
    const total = recordTotal(row) ?? 0,
      paid = Number(row["paid"] || 0);
    if (filters.paymentStatus === "settled" && paid < total) return false;
    if (filters.paymentStatus === "due" && paid >= total) return false;
    if (filters.paymentStatus === "unpaid" && paid > 0) return false;
  }
  const query = filters.query?.trim().toLocaleLowerCase();
  if (query) {
    const text = [
      row["name"],
      row["code"],
      row["description"],
      row["notes"],
      row["note"],
      row["person_name"],
      row["walk_in_name"],
      labels.get(String(row["product_id"])),
      labels.get(String(party)),
      ...items.map((item) => labels.get(String(item["product_id"]))),
    ]
      .join(" ")
      .toLocaleLowerCase();
    if (!text.includes(query)) return false;
  }
  return true;
}
export function collectRecordLabels(values: unknown[]): Map<string, string> {
  const result = new Map<string, string>();
  let count = 0;
  function visit(value: unknown) {
    if (++count > 100000 || !value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    const row = value as LocalRecord;
    if (typeof row["id"] === "string" && typeof row["name"] === "string")
      result.set(row["id"], row["name"]);
    Object.values(row).forEach(visit);
  }
  values.forEach(visit);
  return result;
}
