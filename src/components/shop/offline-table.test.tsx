import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { offlineDb, setOfflineUser, type Submission } from "@/lib/offline/database";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { preparePrintTable } from "@/lib/print-design";
import type { OfflineFilters } from "@/lib/offline/presentation";

const mocks = vi.hoisted(() => ({ sync: vi.fn(async () => {}) }));
vi.mock("@/lib/offline/transport", () => ({ syncPending: mocks.sync }));
vi.mock("@/integrations/api/client", () => ({ rawApiRequest: vi.fn() }));
const owner = { id: "account-a", email: "a@example.test", user_metadata: {} };
const queued: Submission = {
  id: "original-request",
  owner: owner.id,
  path: "/data/query",
  body: {
    table: "expenses",
    values: {
      amount: 123,
      currency: "AFN",
      exchange_rate: 70,
      date: "2026-12-01",
      expense_type: "withdrawal",
      person_name: "Ali",
      description: "Local withdrawal",
    },
  },
  fingerprint: "original-payload",
  status: "pending",
  createdAt: Date.now(),
  nextAttempt: 0,
  attempts: 0,
  leaseUntil: 0,
};
beforeEach(async () => {
  await offlineDb.submissions.clear();
  await offlineDb.reads.clear();
  await setOfflineUser(owner);
  mocks.sync.mockClear();
});
afterEach(async () => {
  cleanup();
  await setOfflineUser(null);
});
function View({ rows = [], filters = {} }: { rows?: string[]; filters?: OfflineFilters }) {
  return (
    <Table offline={{ resource: "expenses", columns: 2, filters }}>
      <TableHeader>
        <TableRow>
          <TableHead>نام</TableHead>
          <TableHead>مبلغ</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((id) => (
          <TableRow key={id} recordId={id}>
            <TableCell>Server record</TableCell>
            <TableCell>123</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
it("shows the local record in its own filtered table, with readable review and print exclusion", async () => {
  await offlineDb.submissions.add(queued);
  const view = render(
    <View
      filters={{ expenseType: "withdrawal", person: "Ali", from: "2026-12-01", to: "2026-12-01" }}
    />,
  );
  expect(await screen.findByText("Local withdrawal")).toBeInTheDocument();
  expect(screen.getByText("آفلاین · منتظر ارسال")).toBeInTheDocument();
  expect(preparePrintTable(view.container.querySelector("table")!).textContent).not.toContain(
    "Local withdrawal",
  );
  fireEvent.click(screen.getByRole("button", { name: "بررسی ثبت" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByText("نام شخص")).toBeInTheDocument();
  expect(dialog.getByText("original-request")).toBeInTheDocument();
  cleanup();
  render(<View filters={{ person: "Someone else" }} />);
  await waitFor(() => expect(screen.queryByText("Local withdrawal")).not.toBeInTheDocument());
});
it("replaces a queued row with one confirmed server row and makes its synced badge reviewable", async () => {
  await offlineDb.submissions.add(queued);
  const view = render(<View />);
  await screen.findByText("Local withdrawal");
  await act(async () => {
    await offlineDb.submissions.update(queued.id, { status: "sending" });
  });
  expect(await screen.findByText("در حال همگام‌سازی")).toBeInTheDocument();
  await act(async () => {
    await offlineDb.submissions.update(queued.id, {
      status: "confirmed",
      result: [{ id: "server-id" }],
    });
  });
  view.rerender(<View rows={["server-id"]} />);
  expect(await screen.findByText("همگام‌شده")).toBeInTheDocument();
  expect(view.container.querySelectorAll("[data-offline-record]")).toHaveLength(0);
  expect(view.container.querySelectorAll("tbody tr")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "بررسی ثبت همگام‌شده" }));
  expect(within(screen.getByRole("dialog")).getByText("original-request")).toBeInTheDocument();
});
it("shows server setup failures honestly and retries the original entry without changing its payload", async () => {
  await offlineDb.submissions.add({
    ...queued,
    status: "attention",
    lastStatus: 409,
    error: "سرور باید همراه با مهاجرت ثبت مطمئن به‌روز شود؛ اطلاعات ارسال نشد",
  });
  render(<View />);
  expect(await screen.findByText("سرور نیاز به به‌روزرسانی دارد")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "بررسی ثبت" }));
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "بررسی و تلاش دوباره" }),
  );
  await waitFor(() => expect(mocks.sync).toHaveBeenCalledTimes(1));
  const saved = await offlineDb.submissions.get(queued.id);
  expect(saved?.status).toBe("pending");
  expect(saved?.body).toEqual(queued.body);
  expect(await offlineDb.submissions.count()).toBe(1);
});
it("hides another account's queue and closes its open review on account changes", async () => {
  await offlineDb.submissions.add(queued);
  render(<View />);
  await screen.findByText("Local withdrawal");
  fireEvent.click(screen.getByRole("button", { name: "بررسی ثبت" }));
  await act(async () => {
    await setOfflineUser({ ...owner, id: "account-b" });
  });
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(screen.queryByText("Local withdrawal")).not.toBeInTheDocument();
});
