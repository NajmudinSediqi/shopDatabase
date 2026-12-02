import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { rawApiRequest } from "@/integrations/api/client";
import { resourceLabels } from "@/lib/offline/presentation";
import { jDate, num } from "@/lib/format";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SearchInput } from "./widgets/search-input";
import { OptionSelect } from "./widgets/selects";
import { Pager, usePaged } from "./widgets/pager";

type Visitor = {
  id: string;
  shopId: string;
  email: string;
  full_name: string;
  created_at: string;
  latestLoginAt?: string | null;
  counts: Record<string, number>;
};
export function DemoAdmin() {
  const [search, setSearch] = useState("");
  const [person, setPerson] = useState<Visitor | null>(null);
  const [table, setTable] = useState("products");
  const [page, setPage] = useState(1);
  const users = useQuery({
    queryKey: ["demo-admin-users"],
    queryFn: async () => {
      const result = await rawApiRequest<Visitor[]>("/demo/admin/users");
      if (result.error) throw Error(result.error.message);
      return result.data ?? [];
    },
  });
  const records = useQuery({
    queryKey: ["demo-admin-records", person?.shopId, table, page],
    enabled: !!person,
    queryFn: async () => {
      const result = await rawApiRequest<{
        rows: Record<string, unknown>[];
        total: number;
        size: number;
      }>(
        `/demo/admin/records?shop=${encodeURIComponent(person!.shopId)}&table=${table}&page=${page}`,
      );
      if (result.error) throw Error(result.error.message);
      return result.data;
    },
  });
  const filtered = (users.data ?? []).filter((user) =>
    `${user.email} ${user.full_name}`.toLowerCase().includes(search.toLowerCase()),
  );
  const pg = usePaged(filtered);
  return (
    <div className="space-y-4" dir="rtl">
      <p className="text-sm text-muted-foreground">
        مدیریت اختصاصی دمو؛ اطلاعات هر کاربر در دکان جداگانه محفوظ است. بررسی اطلاعات فقط برای مدیر
        کل و بدون تغییر داده‌ها است.
      </p>
      <SearchInput
        value={search}
        onChange={(value) => {
          setSearch(value);
          pg.setPage(1);
        }}
        placeholder="جستجوی کاربران با نام یا ایمیل…"
      />
      {users.isLoading && <p>در حال دریافت کاربران…</p>}
      {users.error && <p role="alert">دریافت کاربران ممکن نشد.</p>}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>کاربر</TableHead>
            <TableHead>تاریخ ثبت‌نام</TableHead>
            <TableHead>اجناس</TableHead>
            <TableHead>فروش / خرید</TableHead>
            <TableHead>مصارف</TableHead>
            <TableHead>عملیات</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {pg.items.map((user) => (
            <TableRow key={user.id}>
              <TableCell>
                {user.full_name}
                <div className="text-xs text-muted-foreground" dir="ltr">
                  {user.email}
                </div>
              </TableCell>
              <TableCell>
                {jDate(user.created_at)}
                <div className="text-xs text-muted-foreground">
                  ????? ????: {user.latestLoginAt ? jDate(user.latestLoginAt) : "????? ????? ????"}
                </div>
              </TableCell>
              <TableCell>{num(user.counts["products"])}</TableCell>
              <TableCell>
                {num(user.counts["sales"])} / {num(user.counts["purchases"])}
              </TableCell>
              <TableCell>{num(user.counts["expenses"])}</TableCell>
              <TableCell>
                <Button
                  variant="outline"
                  onClick={() => {
                    setPerson(user);
                    setTable("products");
                    setPage(1);
                  }}
                >
                  جزئیات کاربر
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Pager {...pg} />
      <Dialog
        open={!!person}
        onOpenChange={(open) => {
          if (!open) setPerson(null);
        }}
      >
        <DialogContent className="sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>جزئیات کاربر: {person?.full_name || person?.email}</DialogTitle>
          </DialogHeader>
          <p dir="ltr" className="text-sm">
            {person?.email}
          </p>
          <OptionSelect
            value={table}
            onChange={(value) => {
              setTable(value);
              setPage(1);
            }}
            options={Object.keys(person?.counts ?? {}).map((value) => ({
              value,
              label: `${resourceLabels[value] ?? value} (${num(person?.counts[value])})`,
            }))}
          />
          {records.isLoading && <p>در حال دریافت اطلاعات…</p>}
          {records.error && <p role="alert">دریافت اطلاعات ممکن نشد.</p>}
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>تاریخ</TableHead>
                <TableHead>نام / شناسه</TableHead>
                <TableHead>اطلاعات ثبت</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {records.data?.rows.map((row, index) => (
                <TableRow key={String(row["id"] ?? index)}>
                  <TableCell>
                    {row["date"] || row["created_at"]
                      ? jDate(String(row["date"] ?? row["created_at"]))
                      : "—"}
                  </TableCell>
                  <TableCell className="max-w-48 break-all">
                    {String(row["name"] ?? row["invoice_no"] ?? row["person_name"] ?? row["id"])}
                  </TableCell>
                  <TableCell>
                    <dl className="grid min-w-64 gap-2 text-xs">
                      {Object.entries(row)
                        .filter(
                          ([key, value]) =>
                            !["id", "created_by"].includes(key) &&
                            value != null &&
                            typeof value !== "object",
                        )
                        .map(([key, value]) => (
                          <div
                            key={key}
                            className="flex flex-wrap justify-between gap-2 border-b pb-1"
                          >
                            <dt>
                              {(
                                {
                                  name: "نام",
                                  date: "تاریخ",
                                  amount: "مبلغ",
                                  total: "مجموع",
                                  qty: "تعداد",
                                  currency: "واحد پول",
                                  paid: "پرداخت",
                                  description: "شرح",
                                  note: "یادداشت",
                                  exchange_rate: "نرخ ثبت‌شده",
                                } as Record<string, string>
                              )[key] ?? key}
                            </dt>
                            <dd className="max-w-64 break-all">{String(value).slice(0, 500)}</dd>
                          </div>
                        ))}
                    </dl>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Pager
            page={page}
            pages={Math.max(1, Math.ceil((records.data?.total ?? 0) / 20))}
            total={records.data?.total ?? 0}
            size={20}
            setPage={setPage}
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}
