import { useId } from "react";
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { jDate, num, invoiceMoney, CURRENCY_LABEL, type Currency } from "@/lib/format";
import { financialChartScale } from "@/lib/chart-scale";

export function TrendChart({ data }: { data: { day: string; revenue: number; profit: number; expenses: number; currency?: Currency }[] }) {
  const id = useId().replace(/:/g, "");
  const scale = financialChartScale(data.flatMap(row => [row.revenue, row.profit, row.expenses]));
  const currency = data[0]?.currency ?? "AFN";
  const width = Math.min(112, Math.max(48, ...scale.ticks.map(tick => num(tick).length * 7 + 12)));
  if (!data.length) return <div className="flex h-64 items-center justify-center rounded-xl bg-muted/30 text-sm text-muted-foreground">برای این بازه اطلاعاتی موجود نیست.</div>;
  return (
    <div className="min-w-0">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground" dir="rtl">
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {[["فروش", "bg-chart-1"], ["سود ناخالص / زیان", "bg-chart-2"], ["مصارف", "bg-chart-3"]].map(([label, color]) => <span key={label} className="inline-flex items-center gap-1.5"><span className={`size-2 rounded-full ${color}`} />{label}</span>)}
        </div>
        <span>{CURRENCY_LABEL[currency]}</span>
      </div>
    <div className="h-64 w-full min-w-0 sm:h-80" dir="ltr" role="img" aria-label="نمودار روزانه فروش، سود یا زیان و مصارف؛ مقادیر منفی پایین خط صفر نمایش داده می‌شوند">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ left: 0, right: 12, top: 12, bottom: 8 }} accessibilityLayer>
          <defs>
            <linearGradient id={`${id}-revenue`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.35} />
              <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0} />
            </linearGradient>
            <linearGradient id={`${id}-profit`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--chart-2)" stopOpacity={0.4} />
              <stop offset="100%" stopColor="var(--chart-2)" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
          <XAxis dataKey="day" tickFormatter={(d) => jDate(d).slice(5)} minTickGap={32} tickMargin={10} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} axisLine={false} tickLine={false} />
          <YAxis domain={scale.domain} ticks={scale.ticks} interval={0} tickFormatter={num} tickMargin={8} tick={{ fontSize: 11, fill: "var(--muted-foreground)", direction: "ltr", unicodeBidi: "isolate" }} axisLine={false} tickLine={false} width={width} />
          <ReferenceLine y={0} stroke="var(--muted-foreground)" strokeWidth={1.5} />
          <Tooltip
            contentStyle={{ background: "var(--popover)", border: "1px solid var(--border)", borderRadius: 12, direction: "rtl", fontFamily: "Vazirmatn" }}
            labelFormatter={(d) => jDate(d as string)}
            formatter={(v: number, name) => [invoiceMoney(v, currency), name === "revenue" ? "فروش" : name === "profit" ? (v < 0 ? "زیان ناخالص" : "سود ناخالص") : "مصارف"]}
          />
          <Area type="linear" dataKey="revenue" stroke="var(--chart-1)" strokeWidth={2.5} fill={`url(#${id}-revenue)`} baseValue={0} activeDot={{ r: 5 }} dot={data.length === 1} isAnimationActive={false} />
          <Area type="linear" dataKey="profit" stroke="var(--chart-2)" strokeWidth={2.5} fill={`url(#${id}-profit)`} baseValue={0} activeDot={{ r: 5 }} dot={data.length === 1} isAnimationActive={false} />
          <Area type="linear" dataKey="expenses" stroke="var(--chart-3)" strokeWidth={2} strokeDasharray="5 4" fill="transparent" baseValue={0} activeDot={{ r: 4 }} dot={data.length === 1} isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
    </div>
  );
}
