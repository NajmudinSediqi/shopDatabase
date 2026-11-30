import { useCurrencyState } from "@/lib/currency";

export function HistoricalRateNotice({ missing }: { missing: boolean }) {
  const { display } = useCurrencyState();
  if (!missing || display === "original") return null;
  return <p role="status" className="mb-3 rounded-lg border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">نرخ ارز بعضی سوابق قدیمی ثبت نشده است؛ مبالغ نامشخص و مجموع وابسته به آن‌ها به واحد اصلی نمایش داده می‌شود. نرخ امروز جایگزین نرخ تاریخی نمی‌شود.</p>;
}
