import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { CheckCircle2, CloudOff, AlertCircle, LoaderCircle, Eye, RotateCw } from "lucide-react";
import { toast } from "sonner";
import { offlineDb, ownerId, subscribeOwner, type Submission } from "@/lib/offline/database";
import {
  collectRecordLabels,
  matchesLocalRecord,
  recordTotal,
  resourceLabels,
  resultIds,
  submissionRecords,
  submissionResources,
  type LocalRecord,
  type OfflineFilters,
} from "@/lib/offline/presentation";
import { syncPending } from "@/lib/offline/transport";
import { rawApiRequest } from "@/integrations/api/client";
import { jDate, money, num, type Currency } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export type OfflineTableOptions = {
  resource: string | string[];
  columns: number;
  filters?: OfflineFilters;
  showCosts?: boolean | undefined;
};
type QueueRow = { entry: Submission; record: LocalRecord; index: number };
type TableState = {
  options: OfflineTableOptions;
  entries: Submission[];
  pending: QueueRow[];
  labels: Map<string, string>;
};
const TableContext = createContext<TableState | null>(null);
export const TableSectionContext = createContext<"head" | "body" | null>(null);
export function useOfflineTable() {
  return useContext(TableContext);
}

export function useHasLocalRecords(resource: string, filters: OfflineFilters = {}) {
  const owner = useSyncExternalStore(subscribeOwner, ownerId, () => null);
  const filterKey = JSON.stringify(filters);
  return useLiveQuery(
    async () => {
      if (!owner || typeof indexedDB === "undefined") return false;
      return (await offlineDb.submissions.where("owner").equals(owner).toArray()).some(
        (entry) =>
          entry.status !== "confirmed" &&
          entry.status !== "discarded" &&
          submissionResources(entry).includes(resource) &&
          submissionRecords(entry).some((record) => matchesLocalRecord(record, entry, filters)),
      );
    },
    [owner, resource, filterKey],
    false,
  );
}

export function OfflineTableNotice() {
  const table = useOfflineTable();
  if (!table?.pending.length) return null;
  return (
    <p data-noprint className="border-b bg-amber-50/60 px-4 py-3 text-xs leading-6 text-amber-950">
      {num(table.pending.length)} ثبت محلی مطابق فیلترها، در بالای جدول نمایش داده شده است. موجودی،
      مجموع‌ها، صفحه‌بندی و چاپ بر اساس ثبت‌های تأییدشدهٔ سرور هستند.
    </p>
  );
}

export function OfflineTableProvider({
  options,
  children,
}: {
  options: OfflineTableOptions;
  children: ReactNode;
}) {
  const owner = useSyncExternalStore(subscribeOwner, ownerId, () => null);
  const data = useLiveQuery(
    async () => {
      if (!owner || typeof indexedDB === "undefined")
        return { entries: [], labels: new Map<string, string>() };
      const entries = await offlineDb.submissions.where("owner").equals(owner).toArray();
      const reads =
        entries.length > 0 ? await offlineDb.reads.where("owner").equals(owner).toArray() : [];
      return { entries, labels: collectRecordLabels(reads.map((row) => row["data"])) };
    },
    [owner],
    { entries: [], labels: new Map<string, string>() },
  );
  // Do not retain a previous account's live-query result during an account switch.
  const resources = Array.isArray(options.resource) ? options.resource : [options.resource];
  const entries = (data?.entries ?? []).filter(
    (entry) =>
      entry.owner === owner &&
      submissionResources(entry).some((resource) => resources.includes(resource)),
  );
  const labels = data?.labels ?? new Map<string, string>();
  const pending = entries
    .filter((entry) => entry.status !== "confirmed" && entry.status !== "discarded")
    .sort((a, b) => b.createdAt - a.createdAt)
    .flatMap((entry) => submissionRecords(entry).map((record, index) => ({ entry, record, index })))
    .filter(({ entry, record }) =>
      matchesLocalRecord(record, entry, options.filters ?? {}, labels),
    );
  return (
    <TableContext.Provider value={{ options, entries, pending, labels }}>
      {children}
    </TableContext.Provider>
  );
}

export function SubmissionStatus({ entry }: { entry?: Submission | undefined }) {
  const status = entry?.status ?? "server";
  const Icon =
    status === "sending"
      ? LoaderCircle
      : status === "attention"
        ? AlertCircle
        : status === "pending"
          ? CloudOff
          : CheckCircle2;
  const text =
    entry?.status === "attention" && entry.lastStatus === 409 && entry.error?.includes("مهاجرت")
      ? "سرور نیاز به به‌روزرسانی دارد"
      : {
          pending: "آفلاین · منتظر ارسال",
          sending: "در حال همگام‌سازی",
          attention: "نیاز به بررسی",
          confirmed: "همگام‌شده",
          discarded: "جایگزین‌شده",
          server: "ثبت‌شده در سرور",
        }[status];
  const tone =
    status === "attention"
      ? "border-red-200 bg-red-50 text-red-800"
      : status === "sending"
        ? "border-blue-200 bg-blue-50 text-blue-800"
        : status === "pending"
          ? "border-amber-200 bg-amber-50 text-amber-900"
          : "border-emerald-200 bg-emerald-50 text-emerald-800";
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-1 text-[11px] font-medium ${tone}`}
    >
      <Icon className={`size-3.5 ${status === "sending" ? "animate-spin" : ""}`} />
      {text}
    </span>
  );
}
export function RecordSyncCell({ recordId }: { recordId: string }) {
  const table = useOfflineTable();
  const [open, setOpen] = useState(false);
  if (!table) return null;
  const entry = table.entries.find(
    (row) => row["status"] === "confirmed" && resultIds(row).includes(recordId),
  );
  const record = entry
    ? submissionRecords(entry)[Math.max(0, resultIds(entry).indexOf(recordId))]
    : undefined;
  return (
    <td data-noprint className="px-4 py-3 align-middle">
      {entry ? (
        <>
          <button
            type="button"
            className="rounded-full focus-visible:outline-2 focus-visible:outline-offset-2"
            aria-label="بررسی ثبت همگام‌شده"
            onClick={(event) => {
              event.stopPropagation();
              setOpen(true);
            }}
          >
            <SubmissionStatus entry={entry} />
          </button>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent className="sm:max-w-xl">
              <DialogHeader>
                <DialogTitle>ثبت همگام‌شده</DialogTitle>
              </DialogHeader>
              <SubmissionStatus entry={entry} />
              {record && (
                <RecordDetails
                  row={record}
                  entry={entry}
                  labels={table.labels}
                  showCosts={table.options.showCosts}
                />
              )}
              <p className="text-xs text-muted-foreground">
                ثبت در سرور تأیید شده است. مشخصات زیر مربوط به زمان ارسال است؛ تغییرات بعدی را در
                اطلاعات اصلی جدول ببینید.
              </p>
              <code className="break-all text-xs" dir="ltr">
                {entry.id}
              </code>
            </DialogContent>
          </Dialog>
        </>
      ) : (
        <SubmissionStatus />
      )}
    </td>
  );
}

function recordTitle(record: LocalRecord, entry: Submission, labels: Map<string, string>) {
  return String(
    record["name"] ||
      record["person_name"] ||
      record["walk_in_name"] ||
      labels.get(
        String(
          record["customer_id"] ??
            record["supplier_id"] ??
            record["employee_id"] ??
            record["product_id"],
        ),
      ) ||
      resourceLabels[submissionResources(entry)[0] ?? ""] ||
      "ثبت اطلاعات",
  );
}
const fieldLabels: Record<string, string> = {
  name: "نام",
  phone: "تلفن",
  address: "آدرس",
  person_name: "نام شخص",
  walk_in_name: "نام مشتری",
  walk_in_address: "آدرس مشتری",
  description: "شرح",
  notes: "یادداشت",
  note: "یادداشت",
  period: "ماه معاش",
  position: "وظیفه",
  code: "کد جنس",
  qty: "تعداد",
  unit: "واحد",
  pack_size: "تعداد در بسته",
  discount: "تخفیف",
  paid: "پرداخت",
  exchange_rate: "نرخ ثبت‌شدهٔ دالر",
};
export function RecordDetails({
  row,
  entry,
  labels,
  showCosts,
}: {
  row: LocalRecord;
  entry: Submission;
  labels: Map<string, string>;
  showCosts?: boolean | undefined;
}) {
  const total = recordTotal(row);
  const currency = (row["currency"] === "USD" ? "USD" : "AFN") as Currency;
  const rate = Number(row["exchange_rate"]) || undefined;
  const items = Array.isArray(row["items"]) ? (row["items"] as LocalRecord[]) : [];
  return (
    <div className="space-y-4 text-sm" dir="rtl">
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <dt className="text-xs text-muted-foreground">تاریخ</dt>
          <dd>
            {jDate(String(row["date"] ?? new Date(entry.createdAt).toISOString()).slice(0, 10))}
          </dd>
        </div>
        {total != null && (
          <div>
            <dt className="text-xs text-muted-foreground">مبلغ ثبت</dt>
            <dd className="font-semibold tabular">{money(total, currency, rate)}</dd>
          </div>
        )}
        {Object.entries(fieldLabels).flatMap(([key, label]) =>
          row[key] == null || row[key] === ""
            ? []
            : [
                <div key={key}>
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="break-words">
                    {typeof row[key] === "number" ? num(row[key] as number) : String(row[key])}
                  </dd>
                </div>,
              ],
        )}
        {Object.entries({
          customer_id: "مشتری",
          supplier_id: "تأمین‌کننده",
          employee_id: "کارمند",
          product_id: "جنس",
          category_id: "دسته",
        }).flatMap(([key, label]) =>
          !row[key]
            ? []
            : [
                <div key={key}>
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd>{labels.get(String(row[key])) ?? "انتخاب ثبت‌شده"}</dd>
                </div>,
              ],
        )}
        {Boolean(row["location"] || row["from_location"]) && (
          <div>
            <dt className="text-xs text-muted-foreground">محل</dt>
            <dd>
              {row["from_location"]
                ? `${row["from_location"] === "warehouse" ? "گدام" : "دکان"} ← ${row["to_location"] === "warehouse" ? "گدام" : "دکان"}`
                : row["location"] === "warehouse"
                  ? "گدام"
                  : "دکان"}
            </dd>
          </div>
        )}
      </dl>
      {items.length > 0 && (
        <div className="space-y-2 rounded-lg border p-3">
          <h4 className="font-semibold">اجناس این ثبت</h4>
          {items.map((item, index) => (
            <div key={index} className="flex flex-wrap justify-between gap-2 border-t pt-2">
              <span>{labels.get(String(item["product_id"])) ?? `جنس ${num(index + 1)}`}</span>
              <span className="tabular">
                {num(Number(item["qty"]))} {item["unit_kind"] === "pack" ? "بسته" : "عدد"}
                {(showCosts || !submissionResources(entry).includes("purchases")) &&
                  ` × ${money(Number(item["unit_price"] || 0), currency, rate)}`}
              </span>
            </div>
          ))}
        </div>
      )}
      {row["opening_debt"] != null && (
        <div className="rounded-lg border p-3">
          <h4 className="mb-2 font-semibold">باقی قبلی</h4>
          <RecordDetails row={row["opening_debt"] as LocalRecord} entry={entry} labels={labels} />
        </div>
      )}
    </div>
  );
}

export function PendingTableRows() {
  const table = useOfflineTable();
  const [review, setReview] = useState<QueueRow | null>(null);
  const [retrying, setRetrying] = useState(false);
  if (!table) return null;
  const { pending, options, labels } = table;
  const current = review ? table.entries.find((entry) => entry.id === review.entry.id) : undefined;
  const reviewed =
    review?.entry.owner === ownerId() ? (current ? { ...review, entry: current } : review) : null;
  async function retry(entry: Submission) {
    setRetrying(true);
    try {
      if (entry.owner !== ownerId()) return;
      const latest = await offlineDb.submissions.get(entry.id);
      if (!latest || latest.status === "confirmed" || latest.status === "discarded") return;
      if (latest.leaseUntil > Date.now()) return;
      await offlineDb.submissions.update(entry.id, {
        status: "pending",
        attempts: 0,
        nextAttempt: 0,
        leaseUntil: 0,
      });
      await syncPending(rawApiRequest);
      if (!navigator.onLine) toast.info("اطلاعات محفوظ است؛ پس از وصل‌شدن انترنت ارسال می‌شود");
    } catch {
      toast.error("بررسی ثبت ممکن نشد؛ اطلاعات مرورگر را پاک نکنید");
    } finally {
      setRetrying(false);
    }
  }
  return (
    <>
      {pending.map(({ entry, record, index }) => (
        <tr
          key={`${entry.id}:${index}`}
          data-offline-record={entry.id}
          data-noprint
          className={`border-b ${entry.status === "attention" ? "bg-red-50/40" : "bg-amber-50/40"}`}
        >
          <td colSpan={options.columns} className="px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <p className="font-semibold">{recordTitle(record, entry, labels)}</p>
                <p className="flex flex-wrap gap-x-4 text-xs text-muted-foreground">
                  <span>
                    {jDate(
                      String(record["date"] ?? new Date(entry.createdAt).toISOString()).slice(
                        0,
                        10,
                      ),
                    )}
                  </span>
                  {recordTotal(record) != null && (
                    <span className="tabular">
                      {money(
                        recordTotal(record)!,
                        record["currency"] === "USD" ? "USD" : "AFN",
                        Number(record["exchange_rate"]) || undefined,
                      )}
                    </span>
                  )}
                  {record["qty"] != null && <span>{num(Number(record["qty"]))} عدد</span>}
                  {Array.isArray(record["items"]) && (
                    <span>{num(record["items"].length)} قلم جنس</span>
                  )}
                </p>
                {(record["description"] || record["notes"] || record["note"]) != null && (
                  <p className="max-w-xl truncate text-xs text-muted-foreground">
                    {String(record["description"] || record["notes"] || record["note"] || "")}
                  </p>
                )}
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setReview({ entry, record, index })}
              >
                <Eye className="size-4" /> بررسی ثبت
              </Button>
            </div>
            {entry.status === "attention" && (
              <p className="mt-2 text-xs text-destructive">{entry.error}</p>
            )}
            <p className="mt-2 text-[11px] text-muted-foreground">
              محفوظ در این دستگاه؛ هنوز در موجودی و مجموع‌های سرور حساب نشده است.
            </p>
          </td>
          <td data-noprint className="px-4 py-3 align-middle">
            <SubmissionStatus entry={entry} />
          </td>
        </tr>
      ))}
      <Dialog
        open={!!reviewed}
        onOpenChange={(open) => {
          if (!open) setReview(null);
        }}
      >
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>
              بررسی {reviewed ? recordTitle(reviewed.record, reviewed.entry, labels) : "ثبت"}
            </DialogTitle>
          </DialogHeader>
          {reviewed && (
            <>
              <SubmissionStatus entry={reviewed.entry} />
              <RecordDetails
                row={reviewed.record}
                entry={reviewed.entry}
                labels={labels}
                showCosts={options.showCosts}
              />
              {reviewed.entry.error && reviewed.entry.status !== "confirmed" && (
                <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">
                  {reviewed.entry.error}
                </p>
              )}
              {reviewed.entry.status === "confirmed" ? (
                <p className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">
                  ثبت در سرور تأیید شد. اطلاعات اصلی در جدول نمایش داده می‌شود.
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  ثبت‌های منتظر هنگام وصل‌بودن انترنت خودکار همگام می‌شوند. خطای اطلاعات یا دسترسی
                  باید رفع شود. تلاش دوباره از همان شناسه استفاده می‌کند تا دوباره حساب نشود.
                </p>
              )}
              <details className="text-xs text-muted-foreground">
                <summary>شناسهٔ پیگیری</summary>
                <code dir="ltr" className="block break-all py-2">
                  {reviewed.entry.id}
                </code>
              </details>
              {!["confirmed", "discarded"].includes(reviewed.entry.status) && (
                <Button
                  disabled={retrying || reviewed.entry.status === "sending"}
                  onClick={() => void retry(reviewed.entry)}
                >
                  {retrying ? <LoaderCircle className="animate-spin" /> : <RotateCw />} بررسی و تلاش
                  دوباره
                </Button>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
