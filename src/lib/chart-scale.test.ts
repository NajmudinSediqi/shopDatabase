import { expect, it } from "vitest";
import { financialChartScale } from "./chart-scale";

it("labels negative values even when losses are small compared with revenue", () => {
  const scale = financialChartScale([95000, -200, 8200]);
  expect(scale.domain[0]).toBeLessThanOrEqual(-200);
  expect(scale.domain[1]).toBeGreaterThanOrEqual(95000);
  expect(scale.ticks.some(tick => tick < 0)).toBe(true);
  expect(scale.ticks).toContain(0);
});

it("handles losses only, positive values, decimals and empty periods without clipping", () => {
  for (const values of [[-700, -10], [100, 120], [-0.03, 0.02], [0], []]) {
    const { domain, ticks } = financialChartScale(values);
    expect(domain[0]).toBeLessThan(domain[1]);
    expect(ticks).toContain(0);
    expect(ticks.length).toBeLessThanOrEqual(7);
    for (const value of values) {
      expect(value).toBeGreaterThanOrEqual(domain[0]);
      expect(value).toBeLessThanOrEqual(domain[1]);
    }
  }
});
