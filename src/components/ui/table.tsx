import * as React from "react";

import { cn } from "@/lib/utils";
import {
  OfflineTableProvider,
  OfflineTableNotice,
  PendingTableRows,
  RecordSyncCell,
  TableSectionContext,
  useOfflineTable,
  type OfflineTableOptions,
} from "@/components/shop/offline-table";

const Table = React.forwardRef<
  HTMLTableElement,
  React.HTMLAttributes<HTMLTableElement> & { offline?: OfflineTableOptions }
>(({ className, dir = "rtl", offline, ...props }, ref) => {
  const content = (
    <div
      dir={dir}
      data-slot="table-scroll"
      className="relative w-full min-w-0 overflow-x-auto overscroll-x-contain"
    >
        <OfflineTableNotice />
      <table
        ref={ref}
        dir={dir}
        className={cn("w-full border-collapse caption-bottom text-[13px]", className)}
        {...props}
      />
    </div>
  );
  return offline ? (
    <OfflineTableProvider options={offline}>{content}</OfflineTableProvider>
  ) : (
    content
  );
});
Table.displayName = "Table";

const TableHeader = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => (
  <TableSectionContext.Provider value="head">
    <thead
      ref={ref}
      className={cn(
        "bg-muted/35 [&_tr]:border-b [&_tr]:border-border [&_tr]:hover:bg-transparent [&_th]:h-10 [&_th]:text-[11px] [&_th]:font-medium [&_th]:text-muted-foreground md:[&_th]:text-xs",
        className,
      )}
      {...props}
    />
  </TableSectionContext.Provider>
));
TableHeader.displayName = "TableHeader";

const TableBody = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, children, ...props }, ref) => {
  const table = useOfflineTable();
  // A pending record is already a visible row, so suppress the empty-state row.
  const visible = table?.pending.length
    ? React.Children.toArray(children).filter(
        (child) =>
          !React.isValidElement<{ cols?: number }>(child) || child.props.cols === undefined,
      )
    : children;
  return (
    <TableSectionContext.Provider value="body">
      <tbody ref={ref} className={cn("[&_tr:last-child]:border-0", className)} {...props}>
        <PendingTableRows />
        {visible}
      </tbody>
    </TableSectionContext.Provider>
  );
});
TableBody.displayName = "TableBody";

const TableFooter = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => (
  <tfoot
    ref={ref}
    className={cn("border-t bg-muted/30 font-medium [&>tr]:last:border-b-0", className)}
    {...props}
  />
));
TableFooter.displayName = "TableFooter";

const TableRow = React.forwardRef<
  HTMLTableRowElement,
  React.HTMLAttributes<HTMLTableRowElement> & { recordId?: string }
>(({ className, children, recordId, ...props }, ref) => {
  const table = useOfflineTable();
  const section = React.useContext(TableSectionContext);
  return (
    <tr
      ref={ref}
      data-record-id={recordId}
      className={cn(
        "border-b border-border/70 transition-colors hover:bg-muted/40 data-[state=selected]:bg-muted/70 focus-within:bg-muted/40",
        className,
      )}
      {...props}
    >
      {children}
      {table && section === "head" && (
        <th
          data-noprint
          scope="col"
          className="px-4 py-3 text-start text-xs font-medium text-muted-foreground"
        >
          وضعیت ثبت
        </th>
      )}
      {recordId && section === "body" && <RecordSyncCell recordId={recordId} />}
    </tr>
  );
});
TableRow.displayName = "TableRow";

const TableHead = React.forwardRef<
  HTMLTableCellElement,
  React.ThHTMLAttributes<HTMLTableCellElement>
>(({ className, ...props }, ref) => (
  <th
    ref={ref}
    scope="col"
    className={cn(
      "h-10 whitespace-nowrap px-4 text-start align-middle font-medium text-muted-foreground md:px-5 [&:has([role=checkbox])]:pe-0 [&>[role=checkbox]]:translate-y-[2px]",
      className,
    )}
    {...props}
  />
));
TableHead.displayName = "TableHead";

const TableCell = React.forwardRef<
  HTMLTableCellElement,
  React.TdHTMLAttributes<HTMLTableCellElement>
>(({ className, ...props }, ref) => (
  <td
    ref={ref}
    className={cn(
      "h-14 px-4 py-3 text-start align-middle text-foreground/90 md:px-5 [&:has([role=checkbox])]:pe-0 [&>[role=checkbox]]:translate-y-[2px]",
      className,
    )}
    {...props}
  />
));
TableCell.displayName = "TableCell";

const TableCaption = React.forwardRef<
  HTMLTableCaptionElement,
  React.HTMLAttributes<HTMLTableCaptionElement>
>(({ className, ...props }, ref) => (
  <caption ref={ref} className={cn("mt-4 text-sm text-muted-foreground", className)} {...props} />
));
TableCaption.displayName = "TableCaption";

export { Table, TableHeader, TableBody, TableFooter, TableHead, TableRow, TableCell, TableCaption };
