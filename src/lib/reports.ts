import { useQuery } from "@tanstack/react-query";
import { api } from "@/integrations/api/client";
import { moneyTotals, sumKnown } from "./format";
import { useCurrencyState } from "./currency";

export type ReportSummary = {
  usd?: Partial<Record<"revenue_afn" | "cogs_afn" | "purchases_afn" | "expenses_afn" | "salaries_afn", number | null>>;
  revenue_afn: number;
  revenue_by_currency: Partial<Record<"AFN" | "USD", number>>;
  cogs_afn: number;
  purchases_afn: number;
  expenses_afn: number;
  salaries_afn: number;
  sales_count: number;
  expenses_by_category: { name: string; amount: number; amount_usd?: number | null }[];
};

export type SummaryMetric = "revenue_afn" | "cogs_afn" | "purchases_afn" | "expenses_afn" | "salaries_afn" | "gross" | "net";
export function summaryAmounts(s: ReportSummary | undefined, key: SummaryMetric) {
  const fields = key === "net" ? ["revenue_afn", "cogs_afn", "expenses_afn", "salaries_afn"] as const
    : key === "gross" ? ["revenue_afn", "cogs_afn"] as const : [key];
  const afn = fields.reduce((sum, field, i) => sum + Number(s?.[field] ?? 0) * (i === 0 ? 1 : -1), 0);
  const usd = sumKnown(fields.map((field, i) => s?.usd?.[field] == null ? null : Number(s.usd[field]) * (i === 0 ? 1 : -1)));
  return { afn, usd };
}
export function summaryMoney(s: ReportSummary | undefined, key: SummaryMetric, sign = 1) {
  const { afn, usd } = summaryAmounts(s, key);
  return moneyTotals(afn * sign, usd == null ? null : usd * sign);
}

export function useSummary(from: string, to: string, enabled = true) {
  return useQuery({
    queryKey: ["report-summary", from, to],
    enabled: enabled && (!from || !to || from <= to),
    queryFn: async () => {
      const { data, error } = await api.rpc("report_summary", { _from: from, _to: to });
      if (error) throw error;
      return data as unknown as ReportSummary;
    },
  });
}

export function useDaily(from: string, to: string, enabled = true) {
  const { display } = useCurrencyState();
  const query = useQuery({
    queryKey: ["report-daily", from, to],
    enabled: enabled && (!from || !to || from <= to),
    queryFn: async () => {
      const { data: rawData, error } = await api.rpc("report_daily", { _from: from, _to: to });
      const data = rawData as unknown as { day: string; revenue_afn: number; profit_afn: number; expenses_afn: number; revenue_usd?: number | null; profit_usd?: number | null; expenses_usd?: number | null }[] | null;
      if (error) throw error;
      return (data ?? []).map((d) => ({
        day: d.day,
        revenue: Number(d.revenue_afn),
        profit: Number(d.profit_afn),
        expenses: Number(d.expenses_afn),
        usd: { revenue: d.revenue_usd, profit: d.profit_usd, expenses: d.expenses_usd },
      }));
    },
  });
  const usd = display === "USD" && query.data?.every(d => Object.values(d.usd).every(v => v != null));
  return { ...query, data: query.data?.map(d => ({ ...d, ...(usd ? { revenue: Number(d.usd.revenue), profit: Number(d.usd.profit), expenses: Number(d.usd.expenses) } : {}), currency: usd ? "USD" as const : "AFN" as const })) };
}
