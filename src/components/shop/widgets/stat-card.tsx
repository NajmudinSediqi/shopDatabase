import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/**
 * کارت عددی (مثلاً «فروش امروز»).
 * tone = رنگ اختیاری نشان: default | success | danger | gold
 */
export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = "default",
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon?: LucideIcon;
  tone?: "default" | "success" | "danger" | "gold";
}) {
  const toneCls = {
    default: "text-muted-foreground",
    success: "text-success",
    danger: "text-destructive",
    gold: "text-muted-foreground",
  }[tone];
  return (
    <Card className="h-full min-w-0 p-3 sm:p-4 md:p-5">
      <div className="relative min-w-0 sm:flex sm:items-start sm:justify-between sm:gap-3">
        <div className="min-w-0 flex-1">
          <div className={cn("text-[11px] font-medium text-muted-foreground sm:text-xs", Icon && "pe-6 sm:pe-0")}>{label}</div>
          <div className="mt-2 [overflow-wrap:anywhere] text-base font-semibold leading-snug tracking-tight tabular sm:mt-3 sm:text-2xl md:text-[28px]">
            {value}
          </div>
          {hint && <div className="mt-1 [overflow-wrap:anywhere] text-[10px] text-muted-foreground sm:text-xs">{hint}</div>}
        </div>
        {Icon && (
          <div
              className={cn("absolute end-0 top-0 mt-0.5 flex size-5 shrink-0 items-center justify-center sm:static", toneCls)}
          >
            <Icon className="size-4" strokeWidth={1.5} />
          </div>
        )}
      </div>
    </Card>
  );
}
