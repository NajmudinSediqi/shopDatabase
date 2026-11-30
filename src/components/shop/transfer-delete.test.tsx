import type { ComponentType, ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Route } from "@/routes/_authenticated/stock-moves";
const mocks = vi.hoisted(() => ({ mutate: vi.fn() }));
vi.mock("@tanstack/react-router", async original => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useRouterState: () => "/stock-moves", Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}));
vi.mock("@/hooks/use-me", () => ({ useMe: () => ({ data: { can: () => true } }), useSettings: () => ({ data: { usd_to_afn: 70 } }) }));
vi.mock("@/lib/queries", () => ({ useProducts: () => ({ data: [] }), useInvalidate: () => vi.fn() }));
vi.mock("@/integrations/api/client", () => ({ api: {
  mutateBusiness: mocks.mutate,
  from: () => {
    const q = { select: () => q, order: () => q, limit: () => q,
      then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: [
        { id: "out", product_id: "p", type: "transfer", ref_type: "transfer", ref_id: "pair", location: "warehouse", qty: -2, unit_cost_afn: 100, exchange_rate: 50, date: "2026-11-28", products: { name: "جنس آزمایشی", unit: "دانه" } },
        { id: "in", product_id: "p", type: "transfer", ref_type: "transfer", ref_id: "pair", location: "shop", qty: 2, unit_cost_afn: 100, exchange_rate: 50, date: "2026-11-28", products: { name: "جنس آزمایشی", unit: "دانه" } },
      ], error: null }).then(resolve) };
    return q;
  },
} }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });
it("requires confirmation explaining both sides before sending a paired-delete request", async () => {
  mocks.mutate.mockResolvedValue({ data: "out", error: null });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Page = Route.options.component as ComponentType;
  try {
    render(<QueryClientProvider client={client}><Page /></QueryClientProvider>);
    const triggers = await screen.findAllByRole("button", { name: "حذف هر دو طرف انتقال" });
    fireEvent.click(triggers[0]!);
    expect(screen.getByRole("alertdialog")).toHaveTextContent("هر دو یک‌جا حذف می‌شوند");
    expect(mocks.mutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "انصراف" }));
    expect(mocks.mutate).not.toHaveBeenCalled();
    fireEvent.click(triggers[0]!);
    fireEvent.click(screen.getByRole("button", { name: /^حذف$/ }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith("change_stock_movement", { id: "out", confirm_transfer: true }));
  } finally { client.clear(); }
}, 15000);
