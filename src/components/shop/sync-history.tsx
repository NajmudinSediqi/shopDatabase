import { useState, useSyncExternalStore } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Download, Eye, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { offlineDb, ownerId, subscribeOwner, type Submission } from "@/lib/offline/database";
import {
  collectRecordLabels,
  recordTotal,
  resourceLabels,
  submissionRecords,
  submissionResources,
} from "@/lib/offline/presentation";
import { syncPending } from "@/lib/offline/transport";
import { rawApiRequest } from "@/integrations/api/client";
import { headerDateTime, invoiceMoney, jDate, num } from "@/lib/format";
import { useMe } from "@/hooks/use-me";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { DateRangeFilter, EmptyRow, TableCard } from "@/components/shop";
import { SearchInput } from "./widgets/search-input";
import { OptionSelect } from "./widgets/selects";
import { Pager, usePaged } from "./widgets/pager";
import { RecordDetails, SubmissionStatus } from "./offline-table";

export function SyncHistory() {
  const owner = useSyncExternalStore(subscribeOwner, ownerId, () => null);
  const { data: me } = useMe();
  const entries = useLiveQuery(
    () =>
      owner ? offlineDb.submissions.where("owner").equals(owner).reverse().sortBy("createdAt") : [],
    [owner],
    [],
  );
  const reads = useLiveQuery(
    () => (owner ? offlineDb.reads.where("owner").equals(owner).toArray() : []),
    [owner],
    [],
  );
  const rows = (entries ?? []).filter((row) => row.owner === owner);
  const labels = collectRecordLabels(
    (reads ?? []).filter((row) => row.owner === owner).map((row) => row.data),
  );
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [resource, setResource] = useState("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const title = (row: Submission) =>
    submissionResources(row)
      .map((key) => resourceLabels[key] ?? "ثبت اطلاعات")
      .join(" / ");
  const summary = (row: Submission) =>
    submissionRecords(row)
      .map((record) =>
        String(
          record["name"] ??
            record["person_name"] ??
            record["walk_in_name"] ??
            labels.get(
              String(
                record["customer_id"] ??
                  record["supplier_id"] ??
                  record["employee_id"] ??
                  record["product_id"],
              ),
            ) ??
            record["description"] ??
            record["note"] ??
            "",
        ),
      )
      .filter(Boolean)
      .join("، ");
  const filtered = rows.filter((row) => {
    const day = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kabul",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(row.createdAt));
    return (
      (status === "all" || row.status === status) &&
      (resource === "all" || submissionResources(row).includes(resource)) &&
      (!from || day >= from) &&
      (!to || day <= to) &&
      `${title(row)} ${summary(row)} ${row.id}`
        .toLocaleLowerCase()
        .includes(search.trim().toLocaleLowerCase())
    );
  });
  const pg = usePaged(filtered);
  const entry = rows.find((row) => row.id === selected);
  const pending = rows.filter((row) => !["confirmed", "discarded"].includes(row.status));
  const resetPage = (set: (v: string) => void) => (v: string) => {
    set(v);
    pg.setPage(1);
  };
  async function sync(retry?: Submission) {
    if (busy || !owner || ownerId() !== owner) return;
    setBusy(true);
    try {
      if (retry)
        await offlineDb.submissions
          .where({ id: retry.id, owner })
          .modify({ status: "pending", attempts: 0, nextAttempt: 0, leaseUntil: 0 });
      await syncPending(rawApiRequest);
    } catch {
      toast.error("بررسی همگام‌سازی ممکن نشد؛ دوباره تلاش کنید.");
    } finally {
      setBusy(false);
    }
  }
  async function download() {
    if (!owner || ownerId() !== owner) return;
    const drafts = await offlineDb.drafts.where("owner").equals(owner).toArray();
    if (ownerId() !== owner) return;
    const url = URL.createObjectURL(
      new Blob([JSON.stringify({ version: 1, owner, submissions: pending, drafts }, null, 2)], {
        type: "application/json",
      }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "noor-pending-records.json";
    link.click();
    URL.revokeObjectURL(url);
  }
  return (
    <div className="space-y-4" dir="rtl">
      <div className="rounded-xl border bg-muted/20 p-4 text-sm">
        <h2 className="font-semibold">تاریخچهٔ همگام‌سازی</h2>
        <p className="mt-2 text-muted-foreground">
          فقط ثبت‌های حساب شما در همین مرورگر و دستگاه نمایش داده می‌شوند. تاریخ فیلتر، زمان ثبت در
          دستگاه است. ثبت‌های منتظر هنگام وصل‌شدن انترنت خودکار ارسال می‌شوند.
        </p>
        <div className="mt-3 flex flex-wrap gap-3 text-xs">
          <span>همه: {num(rows.length)}</span>
          <span className="text-success">
            همگام‌شده: {num(rows.filter((row) => row.status === "confirmed").length)}
          </span>
          <span>منتظر / نیاز به بررسی: {num(pending.length)}</span>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy} onClick={() => void sync()}>
            <RefreshCw className={busy ? "animate-spin" : ""} />
            ارسال موارد آماده
          </Button>
          <Button variant="outline" onClick={() => void download()}>
            <Download />
            دریافت نسخهٔ موارد منتظر
          </Button>
        </div>
      </div>
      <TableCard
        title="ثبت‌های محفوظ و همگام‌شده"
        count={filtered.length}
        printDisabled
        toolbar={
          <>
            <SearchInput
              value={search}
              onChange={resetPage(setSearch)}
              placeholder="جستجو با نام، شرح یا شناسه…"
            />
            <div className="w-full sm:w-44">
              <OptionSelect
                value={status}
                onChange={resetPage(setStatus)}
                options={[
                  { value: "all", label: "همه وضعیت‌ها" },
                  { value: "confirmed", label: "همگام‌شده" },
                  { value: "pending", label: "منتظر ارسال" },
                  { value: "sending", label: "در حال ارسال" },
                  { value: "attention", label: "نیاز به بررسی" },
                  { value: "discarded", label: "کنار گذاشته‌شده" },
                ]}
              />
            </div>
            <div className="w-full sm:w-44">
              <OptionSelect
                value={resource}
                onChange={resetPage(setResource)}
                options={[
                  { value: "all", label: "همه انواع ثبت" },
                  ...Array.from(new Set(rows.flatMap(submissionResources))).map((key) => ({
                    value: key,
                    label: resourceLabels[key] ?? key,
                  })),
                ]}
              />
            </div>
            <DateRangeFilter
              from={from}
              to={to}
              onFromChange={resetPage(setFrom)}
              onToChange={resetPage(setTo)}
            />
            <Button
              variant="ghost"
              onClick={() => {
                setSearch("");
                setStatus("all");
                setResource("all");
                setFrom("");
                setTo("");
                pg.setPage(1);
              }}
            >
              پاک کردن فیلترها
            </Button>
          </>
        }
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>نوع ثبت</TableHead>
              <TableHead>نام / شرح</TableHead>
              <TableHead>تاریخ و زمان ثبت</TableHead>
              <TableHead>مبلغ اصلی</TableHead>
              <TableHead>وضعیت</TableHead>
              <TableHead>عملیات</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!pg.items.length && <EmptyRow cols={6} />}
            {pg.items.map((row) => {
              const record = submissionRecords(row)[0];
              const total = record && recordTotal(record);
              const costHidden =
                !me?.can("costs.view") &&
                submissionResources(row).some((key) =>
                  ["purchases", "products", "stock_movements"].includes(key),
                );
              const time = headerDateTime(new Date(row.createdAt));
              return (
                <TableRow key={row.id}>
                  <TableCell className="font-medium">{title(row)}</TableCell>
                  <TableCell className="max-w-60 whitespace-normal">
                    {summary(row) || "—"}
                    <span className="mt-1 block text-[10px] text-muted-foreground" dir="ltr">
                      {row.id.slice(0, 8)}
                    </span>
                  </TableCell>
                  <TableCell className="tabular">
                    <div>{time.date}</div>
                    <div className="text-xs text-muted-foreground" dir="ltr">
                      {time.time}
                    </div>
                  </TableCell>
                  <TableCell className="tabular">
                    {costHidden || total == null
                      ? "—"
                      : invoiceMoney(total, record?.["currency"] === "USD" ? "USD" : "AFN")}
                  </TableCell>
                  <TableCell>
                    <SubmissionStatus entry={row} />
                  </TableCell>
                  <TableCell>
                    <Button size="sm" variant="ghost" onClick={() => setSelected(row.id)}>
                      <Eye />
                      جزئیات
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        <Pager {...pg} />
      </TableCard>
      <Dialog
        open={!!entry}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
      >
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>جزئیات ثبت و همگام‌سازی</DialogTitle>
          </DialogHeader>
          {entry && (
            <>
              <SubmissionStatus entry={entry} />
              <p className="text-xs text-muted-foreground">
                زمان ثبت در دستگاه: {jDate(new Date(entry.createdAt))} · تعداد تلاش:{" "}
                {num(entry.attempts)}
              </p>
              {entry.status === "confirmed" && (
                <p className="text-sm text-muted-foreground">
                  سرور این ثبت را تأیید کرده است. اطلاعات زیر مربوط به زمان ارسال است؛ تغییرات بعدی
                  را در جدول اصلی ببینید.
                </p>
              )}
              {entry.error && !["confirmed", "discarded"].includes(entry.status) && (
                <p
                  role="alert"
                  className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive"
                >
                  {entry.error}
                </p>
              )}
              {submissionRecords(entry).map((record, i) => (
                <div key={i} className="rounded-lg border p-3">
                  {!me?.can("costs.view") &&
                  submissionResources(entry).some((key) =>
                    ["purchases", "products", "stock_movements"].includes(key),
                  ) ? (
                    <p>برای مشاهدهٔ اطلاعات قیمت، اجازهٔ دیدن قیمت خرید لازم است.</p>
                  ) : (
                    <RecordDetails
                      row={record}
                      entry={entry}
                      labels={labels}
                      showCosts={me?.can("costs.view")}
                    />
                  )}
                </div>
              ))}
              <div>
                <p className="text-xs text-muted-foreground">شناسهٔ پیگیری</p>
                <code className="break-all text-xs" dir="ltr">
                  {entry.id}
                </code>
              </div>
              {entry.status === "attention" && (
                <Button disabled={busy} onClick={() => void sync(entry)}>
                  بررسی و تلاش دوباره با همان اطلاعات
                </Button>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
