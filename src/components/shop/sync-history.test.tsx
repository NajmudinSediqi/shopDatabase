import "fake-indexeddb/auto";
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { offlineDb, setOfflineUser, type Submission } from "@/lib/offline/database";
import { SyncHistory } from "./sync-history";

const mocks = vi.hoisted(() => ({ sync: vi.fn(async () => {}) }));
vi.mock("@/lib/offline/transport", () => ({ syncPending: mocks.sync }));
vi.mock("@/integrations/api/client", () => ({ rawApiRequest: vi.fn() }));
vi.mock("@/hooks/use-me", () => ({ useMe: () => ({ data: { can: () => true } }) }));
vi.mock("./widgets/selects", () => ({
  OptionSelect: ({
    value,
    onChange,
    options,
  }: {
    value: string;
    onChange: (v: string) => void;
    options: { value: string; label: string }[];
  }) => (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={options[0]?.label}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  ),
}));
vi.mock("@/components/shop", async (original) => ({
  ...(await original<typeof import("@/components/shop")>()),
  DateRangeFilter: ({
    from,
    to,
    onFromChange,
    onToChange,
  }: {
    from: string;
    to: string;
    onFromChange: (v: string) => void;
    onToChange: (v: string) => void;
  }) => (
    <>
      <input aria-label="from" value={from} onChange={(e) => onFromChange(e.target.value)} />
      <input aria-label="to" value={to} onChange={(e) => onToChange(e.target.value)} />
    </>
  ),
}));
configure({ asyncUtilTimeout: 15000 });
vi.setConfig({ testTimeout: 30000, hookTimeout: 30000 });
const account = { id: "history-a", email: "a@example.test", user_metadata: {} };
function entry(index: number, owner = account.id): Submission {
  return {
    id: `history-${owner}-${index}`,
    owner,
    path: "/data/query",
    body: {
      table: "expenses",
      values: { amount: index + 100, currency: "AFN", description: `Expense ${index}` },
    },
    fingerprint: `${index}`,
    status: index === 11 ? "attention" : "confirmed",
    createdAt: Date.parse(`2026-12-${index === 11 ? "02" : "01"}T10:00:00Z`) + index,
    attempts: 1,
    nextAttempt: 0,
    leaseUntil: 0,
    ...(index === 11 ? { error: "Please correct the amount" } : {}),
  };
}
beforeEach(async () => {
  await offlineDb.submissions.clear();
  await offlineDb.reads.clear();
  await setOfflineUser(account, false);
  await offlineDb.submissions.bulkPut([
    ...Array.from({ length: 12 }, (_, i) => entry(i)),
    entry(99, "history-b"),
  ]);
});
afterEach(async () => {
  cleanup();
  await setOfflineUser(null, false);
  vi.clearAllMocks();
});

it("paginates owner-scoped history, searches, filters status/date and displays readable details", async () => {
  render(<SyncHistory />);
  await screen.findByText("Expense 11");
  expect(screen.queryByText("Expense 99")).not.toBeInTheDocument();
  expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(11);
  fireEvent.click(screen.getByRole("button", { name: "صفحه بعدی" }));
  await screen.findByText("Expense 0");
  fireEvent.change(screen.getByPlaceholderText("جستجو با نام، شرح یا شناسه…"), {
    target: { value: "Expense 11" },
  });
  await screen.findByText("Expense 11");
  fireEvent.click(screen.getByRole("button", { name: "جزئیات" }));
  expect(screen.getByRole("dialog")).toHaveTextContent("Please correct the amount");
  expect(screen.getByRole("dialog")).toHaveTextContent("Expense 11");
  fireEvent.click(screen.getByRole("button", { name: "بررسی و تلاش دوباره با همان اطلاعات" }));
  await waitFor(() => expect(mocks.sync).toHaveBeenCalledOnce());
  expect((await offlineDb.submissions.get(entry(11).id))?.status).toBe("pending");
});

it("filters dates and status and drops the previous owner's rows when accounts switch", async () => {
  render(<SyncHistory />);
  await screen.findByText("Expense 11");
  fireEvent.change(screen.getByLabelText("همه وضعیت‌ها"), { target: { value: "confirmed" } });
  await waitFor(() => expect(screen.queryByText("Expense 11")).not.toBeInTheDocument());
  fireEvent.change(screen.getByLabelText("from"), { target: { value: "2026-12-02" } });
  await waitFor(() => expect(screen.queryByText("Expense 10")).not.toBeInTheDocument());
  fireEvent.click(screen.getByRole("button", { name: "پاک کردن فیلترها" }));
  await screen.findByText("Expense 11");
  await act(() => setOfflineUser({ ...account, id: "history-b" }, false));
  await screen.findByText("Expense 99");
  expect(screen.queryByText("Expense 11")).not.toBeInTheDocument();
});
