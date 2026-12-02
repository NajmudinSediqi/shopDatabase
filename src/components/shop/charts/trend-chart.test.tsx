import type { ReactElement } from "react";
import { cloneElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TrendChart } from "./trend-chart";

vi.mock("recharts", async original => ({
  ...(await original<typeof import("recharts")>()),
  ResponsiveContainer: ({ children }: { children: ReactElement }) => cloneElement(children, { width: 640, height: 320 } as object),
}));
afterEach(cleanup);

it("draws labelled negative ticks, zero baseline and loss data in the actual SVG", () => {
  const { container } = render(<TrendChart data={[
    { day: "2026-11-01", revenue: 95000, profit: -200, expenses: 8200 },
    { day: "2026-11-02", revenue: 10000, profit: 500, expenses: 1000 },
  ]} />);
  const ticks = Array.from(container.querySelectorAll(".recharts-yAxis .recharts-cartesian-axis-tick-value"), tick => tick.textContent);
  expect(ticks).toContain("-25,000");
  expect(ticks).toContain("0");
  expect(container.querySelector(".recharts-reference-line line")).toBeTruthy();
  expect(container.querySelectorAll(".recharts-area-curve")).toHaveLength(3);
});

it("shows an empty-period message instead of an empty graph", () => {
  render(<TrendChart data={[]} />);
  expect(screen.getByText("برای این بازه اطلاعاتی موجود نیست.")).toBeInTheDocument();
});
