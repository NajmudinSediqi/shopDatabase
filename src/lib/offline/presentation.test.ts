import { describe, expect, it } from "vitest";
import type { Submission } from "./database";
import {
  collectRecordLabels,
  matchesLocalRecord,
  recordTotal,
  resultIds,
  submissionRecords,
  submissionResources,
} from "./presentation";
const entry: Submission = {
  id: "local",
  owner: "a",
  path: "/actions/create_purchase",
  body: {
    payload: {
      supplier_id: "supplier",
      date: "2026-12-01",
      currency: "USD",
      discount: 2,
      paid: 0,
      items: [{ product_id: "product", qty: 3, unit_price: 10 }],
    },
  },
  status: "pending",
  fingerprint: "test",
  createdAt: 1,
  attempts: 0,
  nextAttempt: 0,
  leaseUntil: 0,
};
describe("local table projection", () => {
  it("projects an invoice without changing its payload, reference or totals", () => {
    const before = JSON.stringify(entry);
    expect(submissionResources(entry)).toEqual(["purchases"]);
    expect(recordTotal(submissionRecords(entry)[0]!)).toBe(28);
    expect(JSON.stringify(entry)).toBe(before);
    expect(resultIds({ ...entry, result: "invoice-id" })).toEqual(["invoice-id"]);
    expect(
      resultIds({ ...entry, result: [{ id: "row-id", customer: { id: "unrelated" } }] }),
    ).toEqual(["row-id"]);
  });
  it("respects inclusive dates, product, person, currency and payment filters", () => {
    const row = submissionRecords(entry)[0]!;
    expect(
      matchesLocalRecord(row, entry, {
        from: "2026-12-01",
        to: "2026-12-01",
        productId: "product",
        partyId: "supplier",
        currency: "USD",
        paymentStatus: "due",
      }),
    ).toBe(true);
    for (const filters of [
      { from: "2026-12-02" },
      { to: "2026-11-30" },
      { productId: "other" },
      { partyId: "other" },
      { partyId: "none" },
      { currency: "AFN" },
      { paymentStatus: "settled" },
    ])
      expect(matchesLocalRecord(row, entry, filters)).toBe(false);
    expect(
      matchesLocalRecord({ person_name: "Ali", expense_type: "withdrawal" }, entry, {
        person: "Ali",
        expenseType: "expense",
      }),
    ).toBe(false);
  });
  it("normalizes stock transfers and searches cached product and party names", () => {
    const transfer = {
      ...entry,
      path: "/actions/transfer_stock",
      body: {
        _product_id: "product",
        _qty: 4,
        _from: "warehouse",
        _date: "2026-12-01",
        _note: "dispatch",
      },
    };
    const row = submissionRecords(transfer)[0]!;
    expect(row).toMatchObject({
      product_id: "product",
      qty: 4,
      from_location: "warehouse",
      to_location: "shop",
    });
    expect(
      matchesLocalRecord(row, transfer, { type: "transfer", location: "shop", from: "2026-12-01" }),
    ).toBe(true);
    const labels = collectRecordLabels([
      [{ id: "product", name: "Trimmer" }, { supplier: { id: "supplier", name: "Shopkeeper" } }],
    ]);
    expect(
      matchesLocalRecord(submissionRecords(entry)[0]!, entry, { query: "trimmer" }, labels),
    ).toBe(true);
    expect(
      matchesLocalRecord(submissionRecords(entry)[0]!, entry, { query: "shopkeeper" }, labels),
    ).toBe(true);
  });
});
