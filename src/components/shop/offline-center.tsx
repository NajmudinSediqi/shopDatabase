import { useEffect, useState, useSyncExternalStore } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { useQueryClient } from "@tanstack/react-query";
import { CloudUpload, Download, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { offlineDb, ownerId, subscribeOwner } from "@/lib/offline/database";
import { syncPending } from "@/lib/offline/transport";
import { rawApiRequest } from "@/integrations/api/client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { jDate, num } from "@/lib/format";
import { SubmissionStatus } from "./offline-table";

const labels: Record<string, string> = {
  expenses: "مصارف / برداشت",
  products: "اجناس",
  categories: "دسته‌بندی",
  customers: "مشتریان",
  suppliers: "تأمین‌کنندگان",
  employees: "کارمندان",
  salary_payments: "پرداخت معاش",
  customer_debts: "بدهی مشتری",
  supplier_debts: "بدهی تأمین‌کننده",
  customer_payments: "پرداخت مشتری",
  supplier_payments: "پرداخت تأمین‌کننده",
  stock_movements: "حرکت موجودی",
  create_sale: "فروش",
  create_purchase: "خرید",
  transfer_stock: "انتقال جنس",
  pay_supplier_products: "ارسال جنس به تأمین‌کننده",
  save_supplier: "تأمین‌کننده",
  create_purchase_product: "جنس جدید",
};
export function OfflineCenter() {
  const owner = useSyncExternalStore(subscribeOwner, ownerId, () => null);
  const rows = useLiveQuery(
    () => (owner ? offlineDb.submissions.where("owner").equals(owner).sortBy("createdAt") : []),
    [owner],
    [],
  );
  const drafts = useLiveQuery(
    () => (owner ? offlineDb.drafts.where("owner").equals(owner).toArray() : []),
    [owner],
    [],
  );
  const [open, setOpen] = useState(false);
  const [online, setOnline] = useState(true);
  const client = useQueryClient();
  useEffect(() => {
    const run = () => {
      if (!navigator.onLine) setOnline(false);
      void syncPending(rawApiRequest).catch(() =>
        toast.error("بررسی ثبت‌های محفوظ ممکن نشد؛ صفحه را نبندید و دوباره تلاش کنید"),
      );
    };
    const confirmed = (event: Event) => {
      if ((event as CustomEvent<{ owner: string }>).detail.owner === ownerId())
        void client.invalidateQueries();
    };
    const timer = setInterval(run, 15000);
    const unavailable = () => setOnline(false),
      available = () => setOnline(true);
    const workerMessage = (event: MessageEvent) => {
      if (event.data?.type === "sync-pending") run();
    };
    window.addEventListener("noor-network-unavailable", unavailable);
    window.addEventListener("noor-network-available", available);
    navigator.serviceWorker?.addEventListener("message", workerMessage);
    window.addEventListener("online", run);
    window.addEventListener("offline", run);
    window.addEventListener("focus", run);
    window.addEventListener("noor-submission-confirmed", confirmed);
    run();
    return () => {
      clearInterval(timer);
      window.removeEventListener("noor-network-unavailable", unavailable);
      window.removeEventListener("noor-network-available", available);
      navigator.serviceWorker?.removeEventListener("message", workerMessage);
      window.removeEventListener("online", run);
      window.removeEventListener("offline", run);
      window.removeEventListener("focus", run);
      window.removeEventListener("noor-submission-confirmed", confirmed);
    };
  }, [owner, client]);
  useEffect(() => {
    if (import.meta.env.PROD && "serviceWorker" in navigator)
      void navigator.serviceWorker.register("/sw.js").catch(() => {});
    if (owner && navigator.storage?.persist) void navigator.storage.persist().catch(() => {});
  }, [owner]);
  if (!owner) return null;
  const pending = (rows ?? []).filter(
    (row) => row.status !== "confirmed" && row.status !== "discarded",
  );
  function download() {
    const blob = new Blob(
      [JSON.stringify({ version: 1, owner, submissions: pending, drafts }, null, 2)],
      { type: "application/json" },
    );
    const url = URL.createObjectURL(blob),
      link = document.createElement("a");
    link.href = url;
    link.download = "noor-pending-records.json";
    link.click();
    URL.revokeObjectURL(url);
  }
  return (
    <>
      <div
        className="fixed bottom-3 left-3 z-40 flex items-center gap-2 rounded-xl border bg-background/95 p-2 shadow-lg"
        dir="rtl"
      >
        <Button
          size="sm"
          variant={pending.length || !online ? "default" : "outline"}
          onClick={() => setOpen(true)}
        >
          <CloudUpload className="size-4" /> همگام‌سازی {num(pending.length)}
        </Button>
        {!online && (
          <span className="px-1 text-xs text-amber-700">
            آفلاین؛ داده‌های نمایش‌داده‌شده ممکن است قدیمی باشند
          </span>
        )}
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>ثبت‌های محفوظ در این دستگاه</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            ثبت در دستگاه با ثبت در سرور متفاوت است. تنها موارد تأییدشده در موجودی و مجموع‌ها حساب
            می‌شوند. تا ارسال موارد باقی‌مانده، اطلاعات مرورگر را پاک نکنید.
          </p>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => void syncPending(rawApiRequest)}>
              <RefreshCw /> ارسال موارد آماده
            </Button>
            <Button variant="outline" onClick={download}>
              <Download /> دریافت نسخهٔ موارد منتظر
            </Button>
          </div>
          {!(rows ?? []).length && <p>موردی برای نمایش نیست.</p>}
          {(drafts ?? []).length > 0 && (
            <details className="rounded-lg border p-3 text-sm">
              <summary className="cursor-pointer font-semibold">
                پیش‌نویس‌های محفوظ؛ برای ادامه فرم مربوط را دوباره باز کنید
              </summary>
              {(drafts ?? []).map((draft) => (
                <div className="mt-2 space-y-2 border-t pt-2" key={draft.key}>
                  <code className="block break-all text-xs" dir="ltr">
                    {draft.key.split(":").slice(2).join(":")}
                  </code>
                  <p>{jDate(new Date(draft.updatedAt))}</p>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={async () => {
                      if (
                        window.confirm(
                          "پیش‌نویس پاک شود؟ این کار ارسال‌های منتظر یا اطلاعات ثبت‌شده در سرور را حذف نمی‌کند.",
                        )
                      )
                        await offlineDb.drafts.delete(draft.key);
                    }}
                  >
                    پاک‌کردن پیش‌نویس
                  </Button>
                </div>
              ))}
            </details>
          )}
          {(rows ?? [])
            .slice(-100)
            .reverse()
            .map((row) => (
              <div key={row.id} className="space-y-2 rounded-lg border p-3 text-sm">
                <div className="flex justify-between gap-3">
                  <strong>
                    {labels[row.path.split("/").pop() ?? ""] ??
                      labels[(row.body as { table?: string })?.table ?? ""] ??
                      "ثبت اطلاعات"}
                  </strong>
                  <span>{jDate(new Date(row.createdAt))}</span>
                </div>
                <SubmissionStatus entry={row} />
                {row.error && row.status !== "confirmed" && row.status !== "discarded" && (
                  <p className="text-destructive">{row.error}</p>
                )}
                {row.status === "attention" && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={async () => {
                      await offlineDb.submissions.update(row.id, {
                        status: "pending",
                        attempts: 0,
                        nextAttempt: 0,
                        leaseUntil: 0,
                      });
                      await syncPending(rawApiRequest);
                    }}
                  >
                    بررسی و تلاش دوباره با همان اطلاعات
                  </Button>
                )}
                <details>
                  <summary className="cursor-pointer text-muted-foreground">
                    اطلاعات ثبت و شناسهٔ پیگیری
                  </summary>
                  <code className="block break-all text-xs" dir="ltr">
                    {row.id}
                  </code>
                  <pre dir="ltr" className="max-h-48 overflow-auto whitespace-pre-wrap text-xs">
                    {JSON.stringify(row.body, null, 2)}
                  </pre>
                </details>
              </div>
            ))}
          <p className="text-xs text-muted-foreground">
            ثبت‌های منتظر هنگام وصل‌بودن انترنت خودکار ارسال می‌شوند. ثبت جدید، مورد جداگانه است؛
            تلاش دوباره برای یک مورد، همان شناسهٔ قبلی را نگه می‌دارد تا دوباره حساب نشود.
          </p>
        </DialogContent>
      </Dialog>
    </>
  );
}
