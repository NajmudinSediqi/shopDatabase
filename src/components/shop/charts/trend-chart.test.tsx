import type { ReactElement } from "react";
import { cloneElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TrendChart } from "./trend-chart";

vi.mock("recharts", async (original) => ({
  ...(await original<typeof import("recharts")>()),
  ResponsiveContainer: ({ children }: { children: ReactElement }) =>
    cloneElement(children, { width: 640, height: 320 } as object),
}));
afterEach(cleanup);

it("draws labelled negative ticks, zero baseline and loss data in the actual SVG", () => {
  const { container } = render(
    <TrendChart
      data={[
        { day: "2026-11-01", revenue: 95000, profit: 200, expenses: 8200 },
        { day: "2026-11-02", revenue: 10000, profit: 500, expenses: 100 },
        { day: "2026-11-03", revenue: 0, profit: 0, expenses: 2000 },
      ]}
    />,
  );
  const ticks = Array.from(
    container.querySelectorAll(".recharts-yAxis .recharts-cartesian-axis-tick-value"),
    (tick) => tick.textContent,
  );
  expect(ticks.some((tick) => tick?.startsWith("-"))).toBe(true);
  expect(ticks).toContain("0");
  expect(container.querySelector(".recharts-reference-line line")).toBeTruthy();
  expect(container.querySelectorAll(".recharts-area-curve")).toHaveLength(1);
  const zeroY = Number(
    container.querySelector(".recharts-reference-line line")?.getAttribute("y1"),
  );
  const netLine = container.querySelectorAll(".recharts-line")[1]!;
  const dots = netLine.querySelectorAll("circle.recharts-dot");
  expect(dots).toHaveLength(3);
  // SVG y increases downward: losses must actually be drawn BELOW zero.
  expect(Number(dots[0]?.getAttribute("cy"))).toBeGreaterThan(zeroY);
  expect(Number(dots[1]?.getAttribute("cy"))).toBeLessThan(zeroY);
  expect(Number(dots[2]?.getAttribute("cy"))).toBeGreaterThan(zeroY);
});

it("shows an empty-period message instead of an empty graph", () => {
  render(<TrendChart data={[]} />);
  expect(screen.getByText("برای این بازه اطلاعاتی موجود نیست.")).toBeInTheDocument();
});
