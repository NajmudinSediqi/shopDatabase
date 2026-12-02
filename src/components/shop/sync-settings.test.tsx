import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentType } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Route } from "@/routes/_authenticated/settings";
import { OfflineCenter } from "./offline-center";

const mocks = vi.hoisted(() => ({ manage: false, sync: vi.fn(async () => {}) }));
vi.mock("@/hooks/use-me", () => ({ useMe: () => ({ data: { can: () => mocks.manage } }) }));
vi.mock("./shop-settings", () => ({ ShopSettings: () => <div>SHOP SETTINGS FORM</div> }));
vi.mock("./sync-history", () => ({ SyncHistory: () => <div>ACCOUNT SYNC HISTORY</div> }));
vi.mock("@/lib/offline/transport", () => ({ syncPending: mocks.sync }));
vi.mock("@/integrations/api/client", () => ({ rawApiRequest: vi.fn() }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useRouterState: () => "/settings",
}));
afterEach(() => {
  cleanup();
  mocks.manage = false;
  vi.clearAllMocks();
});

it("lets staff see sync history without exposing shop-setting forms", () => {
  const Page = Route.options.component as ComponentType;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Page />
    </QueryClientProvider>,
  );
  expect(screen.getByText("ACCOUNT SYNC HISTORY")).toBeInTheDocument();
  expect(screen.queryByText("SHOP SETTINGS FORM")).not.toBeInTheDocument();
  expect(screen.getAllByRole("tab")).toHaveLength(1);
});

it("keeps the settings form available for permitted users", () => {
  mocks.manage = true;
  const Page = Route.options.component as ComponentType;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Page />
    </QueryClientProvider>,
  );
  expect(screen.getByText("SHOP SETTINGS FORM")).toBeInTheDocument();
  expect(screen.getAllByRole("tab")).toHaveLength(2);
});

it("keeps global synchronization running without any floating UI", () => {
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <OfflineCenter />
    </QueryClientProvider>,
  );
  expect(container).toBeEmptyDOMElement();
  expect(mocks.sync).toHaveBeenCalledOnce();
  window.dispatchEvent(new Event("online"));
  expect(mocks.sync).toHaveBeenCalledTimes(2);
});
