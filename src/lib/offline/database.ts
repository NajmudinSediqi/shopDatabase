import Dexie, { type EntityTable } from "dexie";
import { resetCurrencyRateSnapshot } from "@/lib/currency";

export type Owner = {
  id: string;
  email: string;
  user_metadata: { full_name?: string; demo_private_shop?: number };
};
export type Submission = {
  id: string;
  owner: string;
  path: string;
  body: unknown;
  fingerprint: string;
  status: "pending" | "sending" | "attention" | "confirmed" | "discarded";
  createdAt: number;
  attempts: number;
  nextAttempt: number;
  leaseUntil: number;
  error?: string;
  result?: unknown;
  intent?: string;
  lastStatus?: number;
  autoRetry?: boolean;
};
export type Draft = { key: string; owner: string; value: unknown; updatedAt: number };
export const offlineDb = new Dexie("noor-reliable-v1") as Dexie & {
  submissions: EntityTable<Submission, "id">;
  drafts: EntityTable<Draft, "key">;
  reads: EntityTable<{ key: string; owner: string; data: unknown; savedAt: number }, "key">;
  accounts: EntityTable<{ key: string; user: Owner | null }, "key">;
};
offlineDb.version(1).stores({
  submissions: "id,owner,[owner+fingerprint],[owner+intent],[owner+createdAt],status,nextAttempt",
  drafts: "key,owner,updatedAt",
  reads: "key,owner,savedAt",
  accounts: "key",
});

let account: Owner | null = null;
const listeners = new Set<() => void>();
export function ownerId() {
  return account?.id ?? null;
}
export function currentOfflineUser() {
  return account;
}
export function subscribeOwner(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export async function setOfflineUser(user: Owner | null, persist = true) {
  if (account?.id !== user?.id) resetCurrencyRateSnapshot();
  account = user;
  listeners.forEach((fn) => fn());
  if (persist && typeof indexedDB !== "undefined")
    await offlineDb.accounts.put({ key: "last", user });
}
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}
