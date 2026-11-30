import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { money, moneyTotals, sumAfnInUsd } from "./format";
import { setCurrencyState, useCurrencyState } from "./currency";

afterEach(() => { cleanup(); setCurrencyState({ display: "original", rate: 70 }); });
it("updates mounted amounts immediately using saved quotes and sums mixed-rate rows separately", () => {
  const rows = [{ amount: 100, quote: 50 }, { amount: 100, quote: 100 }];
  function View() {
    useCurrencyState();
    return <><output data-testid="row">{money(100, "AFN", 50)}</output><output data-testid="total">{moneyTotals(200, sumAfnInUsd(rows, r => r.amount, r => r.quote))}</output></>;
  }
  render(<View />);
  expect(screen.getByTestId("total")).toHaveTextContent("200 ؋");
  act(() => setCurrencyState({ display: "USD", rate: 500 }));
  expect(screen.getByTestId("row")).toHaveTextContent("2 $");
  expect(screen.getByTestId("total")).toHaveTextContent("3 $");
  act(() => setCurrencyState({ rate: 999 }));
  expect(screen.getByTestId("total")).toHaveTextContent("3 $");
  expect(sumAfnInUsd([{ amount: 100, quote: null }], r => r.amount, r => r.quote)).toBeNull();
  expect(moneyTotals(100, null)).toContain("100 ؋");
});
