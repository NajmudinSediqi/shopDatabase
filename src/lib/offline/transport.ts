import { offlineDb, ownerId, stableJson, type Submission } from "./database";
import { getCurrencyState, hasCurrencyRateSnapshot } from "@/lib/currency";

export type TransportResult = {
  data: unknown;
  error: null | { message: string; status?: number; pending?: boolean; submissionId?: string };
};
export type Sender = (
  path: string,
  body?: unknown,
  submissionId?: string,
  expectedOwner?: string,
) => Promise<TransportResult>;
const actions = new Set([
  "create_sale",
  "create_purchase",
  "save_supplier",
  "create_purchase_product",
  "pay_supplier_products",
  "transfer_stock",
]);
const tables = new Set([
  "products",
  "categories",
  "customers",
  "suppliers",
  "expenses",
  "expense_categories",
  "employees",
  "salary_payments",
  "customer_debts",
  "supplier_debts",
  "customer_payments",
  "supplier_payments",
  "stock_movements",
]);
export function isQueuedMutation(path: string, body: unknown) {
  if (path === "/actions/save_supplier" && (body as { id?: string })?.id) return false;
  const data = body as { operation?: string; table?: string } | undefined;
  return path === "/data/query"
    ? data?.operation === "insert" && tables.has(data.table ?? "")
    : path.startsWith("/actions/") && actions.has(path.slice(9));
}
export function isRead(path: string, body: unknown) {
  if (path === "/data/query")
    return (
      !body ||
      !(body as { operation?: string }).operation ||
      (body as { operation?: string }).operation === "select"
    );
  return [
    "sales_lines",
    "purchase_lines",
    "expense_ledger",
    "report_daily",
    "report_summary",
    "supplier_product_history",
  ].some((name) => path === `/actions/${name}`);
}
export function pendingResult(entry: Submission): TransportResult {
  return {
    data: null,
    error: {
      status: 202,
      pending: true,
      submissionId: entry.id,
      message:
        "اطلاعات در این دستگاه محفوظ است؛ همگام‌سازی خودکار ادامه دارد و ثبت در سرور هنوز تأیید نشده است.",
    },
  };
}
export async function enqueue(path: string, body: unknown, intent?: string) {
  const owner = ownerId();
  if (!owner) throw Error("برای نگهداری اطلاعات ابتدا وارد شوید");
  const fingerprint = stableJson({ path, body, intent: intent ?? "" });
  return offlineDb.transaction("rw", offlineDb.submissions, async () => {
    // A restored form may share an intent with an earlier submission. Different
    // contents are a NEW immutable record; exact retries reuse the original ID.
    const entries = await offlineDb.submissions
      .where("[owner+fingerprint]")
      .equals([owner, fingerprint])
      .toArray();
    const previous = entries.find(
      (e) => e.status !== "discarded" && (e.status !== "confirmed" || !!intent),
    );
    if (previous) return previous;
    const entry: Submission = {
      id: crypto.randomUUID(),
      owner,
      path,
      body,
      fingerprint,
      ...(intent ? { intent } : {}),
      status: "pending",
      createdAt: Date.now(),
      attempts: 0,
      nextAttempt: 0,
      leaseUntil: 0,
    };
    await offlineDb.submissions.add(entry);
    return entry;
  });
}
const transient = (status?: number) =>
  !status || [408, 425, 429, 500, 502, 503, 504].includes(status);
export async function deliver(id: string, send: Sender): Promise<TransportResult | null> {
  const owner = ownerId();
  if (!owner) return null;
  const entry = await offlineDb.transaction("rw", offlineDb.submissions, async () => {
    const row = await offlineDb.submissions.get(id);
    if (
      !row ||
      row.owner !== owner ||
      (row.status === "attention" && !automaticallyRetryable(row)) ||
      row.status === "confirmed" ||
      row.status === "discarded" ||
      row.nextAttempt > Date.now() ||
      row.leaseUntil > Date.now()
    )
      return null;
    await offlineDb.submissions.update(id, { status: "sending", leaseUntil: Date.now() + 60000 });
    return row;
  });
  if (!entry) return null;
  let result: TransportResult;
  let waitingForServer = false;
  const session = await send("/auth/session");
  if (session.error) result = session;
  else if ((session.data as { user?: { id: string } })?.user?.id !== owner || ownerId() !== owner)
    result = {
      data: null,
      error: { status: 401, message: "برای ارسال، با همان حساب دوباره وارد شوید" },
    };
  else {
    const health = await send("/health");
    if (health.error) result = health;
    else if (!(health.data as { reliableSubmissions?: boolean })?.reliableSubmissions) {
      waitingForServer = true;
      result = {
        data: null,
        error: {
          status: 409,
          message: "سرور باید همراه با مهاجرت ثبت مطمئن به‌روز شود؛ اطلاعات ارسال نشد",
        },
      };
    } else result = await send(entry.path, entry.body, entry.id, entry.owner);
  }
  if (!result.error) {
    await offlineDb.submissions.update(id, {
      status: "confirmed",
      result: result.data,
      error: "",
      leaseUntil: 0,
    });
    window.dispatchEvent(new CustomEvent("noor-submission-confirmed", { detail: { owner, id } }));
  } else {
    const attempts = entry.attempts + 1;
    await offlineDb.submissions.update(id, {
      status: transient(result.error.status) ? "pending" : "attention",
      attempts,
      autoRetry: waitingForServer || result.error.status === 401 || transient(result.error.status),
      error: result.error.message,
      leaseUntil: 0,
      nextAttempt:
        Date.now() +
        (waitingForServer || result.error.status === 401
          ? 60000
          : Math.min(300000, 2000 * 2 ** Math.min(attempts, 10))) +
        Math.floor(Math.random() * 1000),
    });
    await offlineDb.submissions.update(id, { lastStatus: result.error.status ?? 0 });
  }
  return ownerId() === owner
    ? result
    : {
        data: null,
        error: { status: 401, message: "حساب تغییر کرده است؛ وضعیت در حساب اصلی محفوظ است" },
      };
}
function automaticallyRetryable(entry: Submission) {
  return (
    entry.autoRetry === true ||
    entry.lastStatus === 401 ||
    (entry.lastStatus !== undefined && transient(entry.lastStatus)) ||
    (entry.lastStatus === 409 && entry.error?.includes("مهاجرت"))
  );
}
// Ignore only rates added by the client, never rates explicitly supplied by the
// form. A repeated click after a quote changes must replay the original snapshot.
function withoutAddedRates(saved: unknown, source: unknown): unknown {
  if (Array.isArray(saved))
    return saved.map((value, index) =>
      withoutAddedRates(value, Array.isArray(source) ? source[index] : undefined),
    );
  if (!saved || typeof saved !== "object") return saved;
  const template = source && typeof source === "object" ? (source as Record<string, unknown>) : {};
  return Object.fromEntries(
    Object.entries(saved)
      .filter(([key]) => key !== "exchange_rate" || Object.hasOwn(template, key))
      .map(([key, value]) => [key, withoutAddedRates(value, template[key])]),
  );
}
export async function reliableRequest(
  path: string,
  body: unknown,
  send: Sender,
  intent?: string,
): Promise<TransportResult> {
  body = JSON.parse(JSON.stringify(body)) as unknown;
  const owner = ownerId();
  if (owner && intent) {
    const related = await offlineDb.submissions
      .where("[owner+intent]")
      .equals([owner, intent])
      .toArray()
      .catch(() => []);
    const previous = related.find(
      (entry) =>
        entry.path === path &&
        entry.status !== "discarded" &&
        stableJson(withoutAddedRates(entry.body, body)) === stableJson(body),
    );
    if (previous) body = JSON.parse(JSON.stringify(previous.body)) as unknown;
  }
  const data = body as {
    table?: string;
    values?: Record<string, unknown> | Record<string, unknown>[];
    payload?: Record<string, unknown>;
  };
  const quoted = new Set([
    "products",
    "employees",
    "stock_movements",
    "expenses",
    "salary_payments",
    "customer_debts",
    "supplier_debts",
    "customer_payments",
    "supplier_payments",
  ]);
  const freeze = (row: Record<string, unknown>) => {
    if (row["exchange_rate"] != null) return true;
    const rate =
      row["currency"] === "USD" && Number(row["rate"]) > 0
        ? Number(row["rate"])
        : hasCurrencyRateSnapshot()
          ? getCurrencyState().rate
          : null;
    if (!rate) return false;
    row["exchange_rate"] = rate;
    return true;
  };
  const rows =
    data.table && quoted.has(data.table)
      ? Array.isArray(data.values)
        ? data.values
        : [data.values ?? {}]
      : [];
  if (
    data.payload &&
    [
      "/actions/create_sale",
      "/actions/create_purchase",
      "/actions/pay_supplier_products",
      "/actions/create_purchase_product",
    ].includes(path)
  )
    rows.push(data.payload);
  if (data.payload?.["opening_debt"])
    rows.push(data.payload["opening_debt"] as Record<string, unknown>);
  if (!rows.every(freeze))
    return {
      data: null,
      error: {
        status: 422,
        message: "نرخ ارز هنوز آماده نیست؛ پیش‌نویس را نگه دارید و نرخ را مشخص کنید",
      },
    };
  let entry: Submission;
  if (ownerId() !== owner) return { data: null, error: { status: 401, message: "حساب تغییر کرده است؛ فورم را در حساب اصلی دوباره باز کنید" } };
  try {
    entry = await enqueue(path, body, intent);
  } catch {
    return {
      data: null,
      error: {
        status: 507,
        message: "نگهداری اطلاعات در دستگاه ممکن نشد؛ ارسال انجام نشد. فضای مرورگر را بررسی کنید.",
      },
    };
  }
  if (entry.status === "confirmed") return { data: entry.result, error: null };
  if (entry.status === "attention" && !automaticallyRetryable(entry))
    return {
      data: null,
      error: {
        status: entry.lastStatus || 409,
        message: entry.error || "وضعیت این ثبت را در همگام‌سازی بررسی کنید",
        submissionId: entry.id,
      },
    };
  const result = await deliver(entry.id, send);
  if (result && !result.error) return result;
  if (
    result?.error &&
    !transient(result.error.status) &&
    !(await offlineDb.submissions.get(entry.id))?.autoRetry
  )
    return { ...result, error: { ...result.error, submissionId: entry.id } };
  return pendingResult(entry);
}
let syncing = false;
export async function syncPending(send: Sender) {
  if (typeof navigator !== "undefined" && !navigator.onLine) return;
  const owner = ownerId();
  if (!owner || syncing) return;
  syncing = true;
  try {
    const rows = await offlineDb.submissions.where("owner").equals(owner).sortBy("createdAt");
    for (const entry of rows) {
      if (ownerId() !== owner) break;
      if (
        entry.status === "confirmed" ||
        (entry.status === "attention" && !automaticallyRetryable(entry)) ||
        entry.status === "discarded"
      )
        continue;
      if (entry.nextAttempt > Date.now() || entry.leaseUntil > Date.now()) continue;
      const result = await deliver(entry.id, send);
      // An invalid record must not block unrelated records. Authentication or
      // server-wide readiness failures apply to the whole queue; retry later.
      if (
        (result?.error && transient(result.error.status)) ||
        result?.error?.status === 401 ||
        (result?.error?.status === 409 && (await offlineDb.submissions.get(entry.id))?.autoRetry)
      )
        break;
    }
  } finally {
    syncing = false;
  }
}
