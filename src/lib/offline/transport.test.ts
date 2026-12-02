import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { offlineDb, setOfflineUser } from "./database";
import { deliver, enqueue, reliableRequest, syncPending, type Sender } from "./transport";
import { setCurrencyState } from "@/lib/currency";

const owner = { id: "user-a", email: "a@example.test", user_metadata: {} };
const body = {
  table: "expenses",
  operation: "insert",
  values: { amount: 100, currency: "AFN", exchange_rate: 50 },
};
const sender =
  (save: Sender): Sender =>
  async (path, value, id) =>
    path === "/auth/session"
      ? { data: { user: owner }, error: null }
      : path === "/health"
        ? { data: { reliableSubmissions: true }, error: null }
        : save(path, value, id);
beforeEach(async () => {
  await offlineDb.submissions.clear();
  await setOfflineUser(owner);
});
afterEach(() => vi.restoreAllMocks());
describe("persistent submission delivery", () => {
  it("does not move an in-flight form to another account while checking its saved request", async () => {
    const write = vi.fn<Sender>(async () => ({ data: [], error: null }));
    const request = reliableRequest("/data/query", body, sender(write), "account-switch");
    await setOfflineUser({ ...owner, id: "different-account" });
    expect((await request).error?.status).toBe(401);
    expect(await offlineDb.submissions.count()).toBe(0);
    expect(write).not.toHaveBeenCalled();
  });
  it("accepts a form locally while the backend is old and resumes automatically after it is ready", async () => {
    const old: Sender = async path => path === "/auth/session" ? { data: { user: owner }, error: null } : { data: {}, error: null };
    expect((await reliableRequest("/data/query", body, old, "waiting-server")).error?.pending).toBe(true);
    const queued = (await offlineDb.submissions.toArray())[0]!;
    expect(queued.status).toBe("attention"); expect(queued.autoRetry).toBe(true);
    await offlineDb.submissions.update(queued.id, { nextAttempt: 0 });
    const write = vi.fn<Sender>(async () => ({ data: [{ id: "confirmed-row" }], error: null }));
    await syncPending(sender(write));
    expect(write.mock.calls[0]?.[2]).toBe(queued.id);
    expect((await offlineDb.submissions.get(queued.id))?.status).toBe("confirmed");
    expect(await offlineDb.submissions.count()).toBe(1);
  });
  it("reconciles a lost response automatically without duplicating either the old or new submission", async () => {
    const receipts = new Map<string, unknown>();
    let loseResponse = true;
    const save: Sender = async (_path, _body, id) => {
      if (!receipts.has(id!)) receipts.set(id!, [{ id: `saved-${receipts.size + 1}` }]);
      if (loseResponse) {
        loseResponse = false;
        return { data: null, error: { message: "response lost after commit" } };
      }
      return { data: receipts.get(id!), error: null };
    };
    expect(
      (await reliableRequest("/data/query", body, sender(save), "same-restored-form")).error
        ?.pending,
    ).toBe(true);
    const first = (await offlineDb.submissions.toArray())[0]!;
    const next = { ...body, values: { ...body.values, amount: 200 } };
    expect(
      (await reliableRequest("/data/query", next, sender(save), "same-restored-form")).error,
    ).toBeNull();
    await offlineDb.submissions.update(first.id, { nextAttempt: 0 });
    await syncPending(sender(save));
    expect(receipts.size).toBe(2);
    expect((await offlineDb.submissions.toArray()).every((row) => row.status === "confirmed")).toBe(
      true,
    );
  });
  it("continues past a server validation rejection to upload other valid queued records", async () => {
    const invalid = await enqueue("/data/query", body, "invalid-first");
    const valid = await enqueue(
      "/data/query",
      { ...body, values: { ...body.values, amount: 200 } },
      "valid-next",
    );
    const write: Sender = async (_path, _body, id) =>
      id === invalid.id
        ? { data: null, error: { status: 400, message: "invalid" } }
        : { data: [{ id: "valid-saved" }], error: null };
    await syncPending(sender(write));
    expect((await offlineDb.submissions.get(invalid.id))?.status).toBe("attention");
    expect((await offlineDb.submissions.get(valid.id))?.status).toBe("confirmed");
  });
  it("accepts changed contents from a restored form without blocking or changing its earlier record", async () => {
    const first = await enqueue("/data/query", body, "same-intent");
    const corrected = { ...body, values: { ...body.values, amount: 300 } };
    const second = await enqueue("/data/query", corrected, "same-intent");
    expect(second.id).not.toBe(first.id);
    expect((await offlineDb.submissions.get(first.id))?.status).toBe("pending");
    expect((await offlineDb.submissions.get(first.id))?.body).toEqual(body);
    await offlineDb.submissions.update(second.id, {
      status: "confirmed",
      result: [{ id: "saved" }],
    });
    expect((await enqueue("/data/query", corrected, "same-intent")).id).toBe(second.id);
    expect((await enqueue("/data/query", body, "same-intent")).id).toBe(first.id);
  });
  it("retries an unchanged form with its original rate after the current quote changes", async () => {
    const raw = { ...body, values: { amount: 100, currency: "AFN" } };
    const failed = sender(async () => ({ data: null, error: { message: "network lost" } }));
    setCurrencyState({ rate: 70 });
    await reliableRequest("/data/query", raw, failed, "restored-form");
    const first = (await offlineDb.submissions.toArray())[0]!;
    setCurrencyState({ rate: 999 });
    await reliableRequest("/data/query", raw, failed, "restored-form");
    expect(await offlineDb.submissions.count()).toBe(1);
    expect((await offlineDb.submissions.get(first.id))?.body).toMatchObject({
      values: { exchange_rate: 70 },
    });
  });
  it("saves new data immediately even when an older record is waiting for retry", async () => {
    const old = await enqueue("/data/query", body, "old-form");
    await offlineDb.submissions.update(old.id, { nextAttempt: Date.now() + 300000 });
    const write = vi.fn<Sender>(async () => ({ data: [{ id: "new-server-row" }], error: null }));
    const fresh = { ...body, values: { ...body.values, amount: 300 } };
    expect(
      (await reliableRequest("/data/query", fresh, sender(write), "new-form")).error,
    ).toBeNull();
    expect(write).toHaveBeenCalledTimes(1);
    expect((await offlineDb.submissions.get(old.id))?.status).toBe("pending");
  });
  it("automatically recovers legacy server-update errors and skips unrelated deferred/invalid records", async () => {
    const deferred = await enqueue("/data/query", body, "deferred");
    await offlineDb.submissions.update(deferred.id, { nextAttempt: Date.now() + 300000 });
    const rejected = await enqueue("/data/query", body, "invalid");
    await offlineDb.submissions.update(rejected.id, { status: "attention", lastStatus: 400 });
    const blocked = await enqueue("/data/query", body, "old-backend");
    await offlineDb.submissions.update(blocked.id, {
      status: "attention",
      lastStatus: 409,
      error: "سرور باید همراه با مهاجرت ثبت مطمئن به‌روز شود",
    });
    const write = vi.fn<Sender>(async () => ({ data: [{ id: "saved" }], error: null }));
    await syncPending(sender(write));
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]?.[2]).toBe(blocked.id);
    expect((await offlineDb.submissions.get(blocked.id))?.status).toBe("confirmed");
  });
  it("keeps retrying transient failures with bounded backoff after eight attempts", async () => {
    const entry = await enqueue("/data/query", body, "unreliable-network");
    await offlineDb.submissions.update(entry.id, { attempts: 8 });
    const start = Date.now();
    await deliver(
      entry.id,
      sender(async () => ({ data: null, error: { status: 503, message: "temporary" } })),
    );
    const saved = (await offlineDb.submissions.get(entry.id))!;
    expect(saved.status).toBe("pending");
    expect(saved.attempts).toBe(9);
    expect(saved.nextAttempt - start).toBeLessThan(302000);
  });
  it("keeps multiple rows on network failure and restores the original request ID after reopening IndexedDB", async () => {
    const failed = sender(async () => ({ data: null, error: { message: "network lost" } }));
    const result = await reliableRequest("/data/query", body, failed, "form-a");
    expect(result.error?.pending).toBe(true);
    const entry = (await offlineDb.submissions.toArray())[0]!;
    await reliableRequest(
      "/data/query",
      { ...body, values: { ...body.values, amount: 200 } },
      failed,
      "form-b",
    );
    expect(await offlineDb.submissions.count()).toBe(2);
    offlineDb.close();
    await offlineDb.open();
    await offlineDb.submissions.update(entry.id, { nextAttempt: 0 });
    const write = vi.fn<Sender>(async () => ({ data: [{ id: "server-record" }], error: null }));
    await deliver(entry.id, sender(write));
    expect(write.mock.calls[0]?.[2]).toBe(entry.id);
    expect((await offlineDb.submissions.get(entry.id))?.status).toBe("confirmed");
    expect((await reliableRequest("/data/query", body, sender(write), "form-a")).data).toEqual([
      { id: "server-record" },
    ]);
    expect(write).toHaveBeenCalledTimes(1);
  });
  it("claims one send across simultaneous workers and keeps validation failures for review", async () => {
    const entry = await enqueue("/data/query", body, "one-form");
    const write = vi.fn(async () => ({
      data: null,
      error: { status: 400, message: "invalid amount" },
    }));
    await Promise.all([deliver(entry.id, sender(write)), deliver(entry.id, sender(write))]);
    expect(write).toHaveBeenCalledTimes(1);
    expect((await offlineDb.submissions.get(entry.id))?.status).toBe("attention");
    await syncPending(sender(write));
    expect(write).toHaveBeenCalledTimes(1);
  });
  it("never uploads one user's queue with another user's session or to an old backend", async () => {
    const entry = await enqueue("/data/query", body);
    const other: Sender = async () => ({ data: { user: { id: "user-b" } }, error: null });
    expect((await deliver(entry.id, other))?.error?.status).toBe(401);
    await setOfflineUser({ ...owner, id: "user-b" });
    const write = vi.fn();
    await syncPending(write);
    expect(write).not.toHaveBeenCalled();
    await setOfflineUser(owner);
    await offlineDb.submissions.update(entry.id, {
      status: "pending",
      leaseUntil: 0,
      nextAttempt: 0,
    });
    const old: Sender = async (path) =>
      path === "/auth/session" ? { data: { user: owner }, error: null } : { data: {}, error: null };
    expect((await deliver(entry.id, old))?.error?.status).toBe(409);
  });
});
