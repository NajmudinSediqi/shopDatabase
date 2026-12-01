import type { Database } from "./types";
import { offlineDb, ownerId, setOfflineUser, stableJson } from "@/lib/offline/database";
import { isQueuedMutation, isRead, reliableRequest } from "@/lib/offline/transport";

type Schema = Database["public"];
type Resources = Schema["Tables"] & Schema["Views"];
type Resource = keyof Resources;
type Row<K extends Resource> = Resources[K]["Row"];
type Joined = {
  customer_balances: { converted_balance: number | null };
  supplier_balances: { converted_balance: number | null };
  product_stock: { avg_cost_usd: number | null; last_buy_exchange_rate: number | null };
  products: { categories: Row<"categories"> | null };
  user_roles: { roles: Row<"roles"> | null };
  sales: {
    customer_payments: Row<"customer_payments">[];
    customers: Row<"customers"> | null;
    sale_items: (Row<"sale_items"> & { products: Row<"products"> })[];
  };
  purchases: {
    supplier_payments: Row<"supplier_payments">[];
    suppliers: Row<"suppliers"> | null;
    purchase_items: (Row<"purchase_items"> & { products: Row<"products"> })[];
  };
  sale_items: { products: Row<"products">; sales: Row<"sales"> };
  purchase_items: { products: Row<"products">; purchases: Row<"purchases"> };
  stock_movements: { products: Row<"products"> };
  salary_payments: { employees: Row<"employees"> };
  expenses: { expense_categories: Row<"expense_categories"> | null };
};
type QueryRow<K extends Resource> = Row<K> & (K extends keyof Joined ? Joined[K] : object);
export type ApiError = { message: string; status?: number; pending?: boolean; submissionId?: string };
export type Result<T> = { data: T; error: null } | { data: null; error: ApiError };

export async function rawApiRequest<T>(path: string, body?: unknown, submissionId?: string, expectedOwner = ownerId()): Promise<Result<T>> {
  try {
    if (typeof navigator !== "undefined" && navigator.onLine === false) throw Error("Offline");
    const response = await fetch(`/api${path}`, {
      method: body === undefined ? "GET" : "POST",
      credentials: "same-origin",
      signal: AbortSignal.timeout(submissionId ? 25000 : 8000),
      ...(body === undefined
        ? {}
        : { headers: { "Content-Type": "application/json", ...(submissionId ? { "X-Submission-Id": submissionId } : {}), ...(expectedOwner ? { "X-Submission-Owner": expectedOwner } : {}) }, body: JSON.stringify(body) }),
    });
    const result = (await response.json()) as Result<T>;
    const actualOwner = response.headers?.get("X-Authenticated-User");
    if (actualOwner && expectedOwner && actualOwner !== expectedOwner) return { data: null, error: { status: 401, message: "حساب تغییر کرده است؛ صفحه را دوباره باز کنید" } };
    if (typeof window !== "undefined") window.dispatchEvent(new Event("noor-network-available"));
    if (!response.ok)
      return {
        data: null,
        error: result.error ?? { message: "درخواست ناموفق بود", status: response.status },
      };
    if (!result || typeof result !== "object" || !("data" in result)) throw Error("Invalid API response");
    return result;
  } catch {
    if (typeof window !== "undefined") window.dispatchEvent(new Event("noor-network-unavailable"));
    return { data: null, error: { message: "ارتباط با سرور ممکن نشد" } };
  }
}

export async function apiRequest<T>(path: string, body?: unknown, options?: { intent?: string }): Promise<Result<T>> {
  const owner = ownerId();
  if (owner && typeof indexedDB !== "undefined" && isQueuedMutation(path, body))
    return await reliableRequest(path, body, rawApiRequest, options?.intent) as Result<T>;
  const result = await rawApiRequest<T>(path, body);
  if (owner && typeof indexedDB !== "undefined" && isRead(path, body)) {
    const key = `${owner}:${stableJson({ path, body })}`;
    if (!result.error) await offlineDb.reads.put({ key, owner, data: result.data, savedAt: Date.now() }).catch(() => {});
    else if ((!result.error.status || [408, 429, 500, 502, 503, 504].includes(result.error.status)) && ownerId() === owner) {
      const cached = await offlineDb.reads.get(key).catch(() => undefined);
      if (cached) return { data: cached.data as T, error: null };
    }
  }
  return result;
}

type Filter = { column: string; op: string; value: unknown };
class Query<T> implements PromiseLike<Result<T[]>> {
  private request: {
    table: Resource;
    operation: string;
    selection: string;
    filters: Filter[];
    order: { column: string; ascending: boolean }[];
    limit: number;
    values?: unknown;
  };
  private intent?: string;
  withIntent(intent: string) { this.intent = intent; return this; }
  constructor(table: Resource) {
    this.request = {
      table,
      operation: "select",
      selection: "*",
      filters: [],
      order: [],
      limit: 1000,
    };
  }
  select(selection = "*") {
    this.request.selection = selection;
    return this;
  }
  insert(values: unknown, options?: { intent?: string }) {
    if (options?.intent) this.intent = options.intent;
    this.request.operation = "insert";
    this.request.values = values;
    return this;
  }
  update(values: unknown) {
    this.request.operation = "update";
    this.request.values = values;
    return this;
  }
  delete() {
    this.request.operation = "delete";
    return this;
  }
  private filter(column: string, op: string, value: unknown) {
    this.request.filters.push({ column, op, value });
    return this;
  }
  eq(column: string, value: unknown) {
    return this.filter(column, "eq", value);
  }
  neq(column: string, value: unknown) {
    return this.filter(column, "neq", value);
  }
  gte(column: string, value: unknown) {
    return this.filter(column, "gte", value);
  }
  lte(column: string, value: unknown) {
    return this.filter(column, "lte", value);
  }
  not(column: string, operator: string, value: unknown) {
    return this.filter(column, `not.${operator}`, value);
  }
  order(column: string, options?: { ascending?: boolean }) {
    this.request.order.push({ column, ascending: options?.ascending !== false });
    return this;
  }
  limit(count: number) {
    this.request.limit = count;
    return this;
  }
  single() {
    return apiRequest<T>("/data/query", { ...this.request, single: "required" }, this.intent ? { intent: this.intent } : undefined);
  }
  maybeSingle() {
    return apiRequest<T | null>("/data/query", { ...this.request, single: "optional" }, this.intent ? { intent: this.intent } : undefined);
  }
  then<TResult1 = Result<T[]>, TResult2 = never>(
    onfulfilled?: ((value: Result<T[]>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return apiRequest<T[]>("/data/query", this.request, this.intent ? { intent: this.intent } : undefined).then(onfulfilled, onrejected);
  }
}

export type User = {
  id: string;
  email: string;
  user_metadata: { full_name?: string; demo_private_shop?: number };
};
type AuthEvent = "SIGNED_IN" | "SIGNED_OUT" | "USER_UPDATED";
const listeners = new Set<(event: AuthEvent) => void>();
function emit(event: AuthEvent) {
  for (const listener of listeners) listener(event);
  if (typeof window !== "undefined") {
    try {
      localStorage.setItem("ledger-auth-event", JSON.stringify({ event, at: Date.now() }));
    } catch {
      /* Cookie authentication still works when browser storage is unavailable. */
    }
  }
}
if (typeof window !== "undefined")
  window.addEventListener("storage", (event) => {
    if (event.key !== "ledger-auth-event" || !event.newValue) return;
    try {
      const value = JSON.parse(event.newValue) as { event: AuthEvent };
      if (value.event === "SIGNED_IN" || value.event === "SIGNED_OUT") void setOfflineUser(null, false).catch(() => {});
      if (["SIGNED_IN", "SIGNED_OUT", "USER_UPDATED"].includes(value.event))
        for (const listener of listeners) listener(value.event);
    } catch {
      /* Ignore unrelated invalid storage values. */
    }
  });
async function authSession() {
  if (typeof indexedDB !== "undefined" && await offlineDb.accounts.get("blocked").catch(() => undefined))
    return { data: { user: null }, error: null };
  const result = await apiRequest<{ user: User | null }>("/auth/session");
  if (result.error && !result.error.status && typeof indexedDB !== "undefined") {
    const saved = await offlineDb.accounts.get("last").catch(() => undefined);
    if (saved?.user) { await setOfflineUser(saved.user).catch(() => {}); return { data: { user: saved.user }, error: null }; }
  }
  if (!result.error) await setOfflineUser(result.data?.user ?? null).catch(() => {});
  return { data: { user: result.data?.user ?? null }, error: result.error };
}
async function authenticate(path: string, body: unknown) {
  const result = await apiRequest<{ user: User }>(path, body);
  if (result.data) { if (typeof indexedDB !== "undefined") await offlineDb.accounts.delete("blocked").catch(() => {}); await setOfflineUser(result.data.user).catch(() => {}); emit("SIGNED_IN"); }
  return {
    data: {
      user: result.data?.user ?? null,
      session: result.data ? { user: result.data.user } : null,
    },
    error: result.error,
  };
}
export const api = {
  from<K extends Resource>(table: K) {
    return new Query<QueryRow<K>>(table);
  },
  rpc<K extends keyof Schema["Functions"]>(name: K, args: Schema["Functions"][K]["Args"], options?: { intent?: string }) {
    return apiRequest<Schema["Functions"][K]["Returns"]>(`/actions/${name}`, args, options);
  },
  async mutateBusiness(
    name: "update_sale" | "update_purchase" | "change_stock_movement",
    args: { id: string; payload?: unknown; values?: unknown; confirm_transfer?: boolean },
  ): Promise<Result<string>> {
    const result = await apiRequest<string>(`/actions/${name}`, args);
    if (result.error?.status === 404 && result.error.message === "Unknown action") {
      return {
        data: null,
        error: {
          status: 404,
          message:
            "سرور نسخه قدیمی را اجرا می‌کند. سرور backend را دوباره راه‌اندازی کنید (برای توسعه: npm run backend:dev).",
        },
      };
    }
    return result;
  },
  auth: {
    getUser: authSession,
    async getSession() {
      const { data, error } = await authSession();
      return { data: { session: data.user ? { user: data.user } : null }, error };
    },
    signInWithPassword(data: { email: string; password: string }) {
      return authenticate("/auth/login", data);
    },
    signUp(data: {
      email: string;
      password: string;
      options?: { emailRedirectTo?: string; data?: { full_name?: string } };
    }) {
      return authenticate("/auth/register", {
        email: data.email,
        password: data.password,
        fullName: data.options?.data?.full_name,
      });
    },
    async signOut() {
      const result = await apiRequest("/auth/logout", {});
      if (!result.error || !result.error.status) {
        if (typeof indexedDB !== "undefined") await offlineDb.accounts.put({ key: "blocked", user: null }).catch(() => {});
        await setOfflineUser(null).catch(() => {}); emit("SIGNED_OUT");
        return { data: {}, error: null };
      }
      return result;
    },
    async updateUser(data: {
      password: string;
      currentPassword?: string;
      invitationToken?: string;
    }) {
      const result = await apiRequest<{ user: User }>("/auth/password", data);
      if (result.data) emit("USER_UPDATED");
      return result;
    },
    async updateProfile(data: {
      fullName?: string;
      email?: string;
      avatarUrl?: string | null;
      currentPassword?: string;
    }) {
      const result = await apiRequest<{ ok: boolean }>("/profile/update", data);
      if (result.data) emit("USER_UPDATED");
      return result;
    },
    onAuthStateChange(callback: (event: AuthEvent) => void) {
      listeners.add(callback);
      return {
        data: {
          subscription: {
            unsubscribe: () => {
              listeners.delete(callback);
            },
          },
        },
      };
    },
  },
};
