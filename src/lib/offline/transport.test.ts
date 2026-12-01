import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { offlineDb, setOfflineUser } from "./database";
import { deliver, enqueue, reliableRequest, syncPending, type Sender } from "./transport";

const owner = { id: "user-a", email: "a@example.test", user_metadata: {} };
const body = { table: "expenses", operation: "insert", values: { amount: 100, currency: "AFN", exchange_rate: 50 } };
const sender = (save: Sender): Sender => async (path, value, id) => path === "/auth/session" ? { data: { user: owner }, error: null } : path === "/health" ? { data: { reliableSubmissions: true }, error: null } : save(path, value, id);
beforeEach(async () => { await offlineDb.submissions.clear(); await setOfflineUser(owner); });
afterEach(() => vi.restoreAllMocks());
describe("persistent submission delivery", () => {
  it("keeps an uncertain form immutable and permits a corrected definitive rejection", async () => {
    const first = await enqueue("/data/query", body, "same-intent");
    const corrected = { ...body, values: { ...body.values, amount: 300 } };
    await expect(enqueue("/data/query", corrected, "same-intent")).rejects.toThrow();
    await offlineDb.submissions.update(first.id, { status: "attention", lastStatus: 400 });
    const second = await enqueue("/data/query", corrected, "same-intent");
    expect(second.id).not.toBe(first.id);
    expect((await offlineDb.submissions.get(first.id))?.status).toBe("discarded");
    await offlineDb.submissions.update(second.id, { status: "confirmed", result: [{ id: "saved" }] });
    expect((await enqueue("/data/query", corrected, "same-intent")).id).toBe(second.id);
    await expect(enqueue("/data/query", body, "same-intent")).rejects.toThrow();
  });
  it("keeps multiple rows on network failure and restores the original request ID after reopening IndexedDB", async () => {
    const failed = sender(async () => ({ data: null, error: { message: "network lost" } }));
    const result = await reliableRequest("/data/query", body, failed, "form-a");
    expect(result.error?.pending).toBe(true);
    const entry = (await offlineDb.submissions.toArray())[0]!;
    await reliableRequest("/data/query", { ...body, values: { ...body.values, amount: 200 } }, failed, "form-b");
    expect(await offlineDb.submissions.count()).toBe(2);
    offlineDb.close(); await offlineDb.open();
    await offlineDb.submissions.update(entry.id, { nextAttempt: 0 });
    const write = vi.fn<Sender>(async () => ({ data: [{ id: "server-record" }], error: null }));
    await deliver(entry.id, sender(write));
    expect(write.mock.calls[0]?.[2]).toBe(entry.id);
    expect((await offlineDb.submissions.get(entry.id))?.status).toBe("confirmed");
    expect((await reliableRequest("/data/query", body, sender(write), "form-a")).data).toEqual([{ id: "server-record" }]);
    expect(write).toHaveBeenCalledTimes(1);
  });
  it("claims one send across simultaneous workers and keeps validation failures for review", async () => {
    const entry = await enqueue("/data/query", body, "one-form");
    const write = vi.fn(async () => ({ data: null, error: { status: 400, message: "invalid amount" } }));
    await Promise.all([deliver(entry.id, sender(write)), deliver(entry.id, sender(write))]);
    expect(write).toHaveBeenCalledTimes(1);
    expect((await offlineDb.submissions.get(entry.id))?.status).toBe("attention");
    await syncPending(sender(write)); expect(write).toHaveBeenCalledTimes(1);
  });
  it("never uploads one user's queue with another user's session or to an old backend", async () => {
    const entry = await enqueue("/data/query", body);
    const other: Sender = async () => ({ data: { user: { id: "user-b" } }, error: null });
    expect((await deliver(entry.id, other))?.error?.status).toBe(401);
    await setOfflineUser({ ...owner, id: "user-b" });
    const write = vi.fn(); await syncPending(write); expect(write).not.toHaveBeenCalled();
    await setOfflineUser(owner); await offlineDb.submissions.update(entry.id, { status: "pending", leaseUntil: 0, nextAttempt: 0 });
    const old: Sender = async path => path === "/auth/session" ? { data: { user: owner }, error: null } : { data: {}, error: null };
    expect((await deliver(entry.id, old))?.error?.status).toBe(409);
  });
});
