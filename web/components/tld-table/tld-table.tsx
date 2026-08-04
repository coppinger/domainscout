"use client";

import { useMemo, useState } from "react";
import {
  flexRender,
  getCoreRowModel,
  getFacetedRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnFiltersState,
  type SortingState,
  type Table as TanstackTable,
  type VisibilityState,
} from "@tanstack/react-table";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronsLeftIcon,
  ChevronsRightIcon,
  SettingsIcon,
  XIcon,
} from "@/components/icons";

import { RowEditor } from "@/components/tld-table/row-editor";
import { FacetedFilter } from "@/components/tld-table/faceted-filter";
import { REGIONS, SIGNALS, TLD_TYPES, buildColumns, globalFilter } from "@/components/tld-table/columns";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { TldRecord } from "@/lib/db";

// Human-readable names for the columns whose ids aren't obvious in the
// visibility menu.
const COLUMN_LABELS: Record<string, string> = {
  tld: "TLD",
  type: "Type",
  registrationDate: "Created",
  priceRegistration: "Price",
  countryName: "Country",
  region: "Region",
  signals: "Signals",
  manager: "Registry",
  tags: "Tags",
  notes: "Notes",
};

/**
 * Faceted counts that understand array-valued cells.
 *
 * TanStack's built-in `getFacetedUniqueValues` keys the map on the cell value
 * itself, so a column whose accessor returns `["retail", "delegated"]` counts
 * that whole array as one opaque key and every option in the dropdown shows no
 * count. Flattening arrays into their members before counting is what makes the
 * Signals and Tags facets show numbers.
 *
 * Counts come from the column's faceted row model, which has the *other* active
 * filters applied — so a number is what you'd actually get by ticking that box.
 */
function facetedUniqueValues<TData>() {
  return (table: TanstackTable<TData>, columnId: string) => () => {
    const counts = new Map<string, number>();
    const rows = table.getColumn(columnId)?.getFacetedRowModel().flatRows ?? [];
    for (const row of rows) {
      const value = row.getValue(columnId);
      for (const member of Array.isArray(value) ? value : [value]) {
        if (member == null || member === "") continue;
        const key = String(member);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    return counts;
  };
}

export function TldTable({ data }: { data: TldRecord[] }) {
  const [editing, setEditing] = useState<TldRecord | null>(null);
  const [sorting, setSorting] = useState<SortingState>([]);
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  const [search, setSearch] = useState("");
  // `region` duplicates what the Country column already shows, so it ships as a
  // filter-only column: hidden, but its facet still drives the Region dropdown.
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({ region: false });

  const columns = useMemo(() => buildColumns(setEditing), []);

  const table = useReactTable({
    data,
    columns,
    state: { sorting, columnFilters, columnVisibility, globalFilter: search },
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    onColumnVisibilityChange: setColumnVisibility,
    onGlobalFilterChange: setSearch,
    globalFilterFn: globalFilter,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    getFacetedRowModel: getFacetedRowModel(),
    getFacetedUniqueValues: facetedUniqueValues<TldRecord>(),
    initialState: { pagination: { pageSize: 50 } },
  });

  const filtered = table.getFilteredRowModel().rows.length;
  const isFiltered = columnFilters.length > 0 || search.length > 0;

  return (
    <TooltipProvider>
      <div className="flex flex-col gap-4">
        {/* toolbar */}
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search TLD, registry, country, notes…"
            className="h-8 w-full sm:w-72"
          />
          <FacetedFilter column={table.getColumn("type")} title="Type" options={TLD_TYPES} />
          <FacetedFilter column={table.getColumn("region")} title="Region" options={REGIONS} />
          <FacetedFilter column={table.getColumn("signals")} title="Signals" options={SIGNALS} />
          {isFiltered && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setColumnFilters([]);
                setSearch("");
              }}
            >
              Reset
              <XIcon />
            </Button>
          )}

          <div className="ml-auto flex items-center gap-2">
            <span className="text-sm text-muted-foreground tabular-nums">
              {filtered.toLocaleString()} of {data.length.toLocaleString()}
            </span>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm">
                  <SettingsIcon />
                  Columns
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel>Visible columns</DropdownMenuLabel>
                <DropdownMenuSeparator />
                {table
                  .getAllColumns()
                  .filter((c) => c.getCanHide())
                  .map((column) => (
                    <DropdownMenuCheckboxItem
                      key={column.id}
                      checked={column.getIsVisible()}
                      onCheckedChange={(v) => column.toggleVisibility(Boolean(v))}
                      onSelect={(e) => e.preventDefault()}
                    >
                      {COLUMN_LABELS[column.id] ?? column.id}
                    </DropdownMenuCheckboxItem>
                  ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {/* table — scrolls horizontally on narrow screens rather than squashing */}
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader>
              {table.getHeaderGroups().map((group) => (
                <TableRow key={group.id}>
                  {group.headers.map((header) => (
                    <TableHead key={header.id} className="whitespace-nowrap">
                      {header.isPlaceholder
                        ? null
                        : flexRender(header.column.columnDef.header, header.getContext())}
                    </TableHead>
                  ))}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {table.getRowModel().rows.length ? (
                table.getRowModel().rows.map((row) => (
                  <TableRow key={row.id}>
                    {row.getVisibleCells().map((cell) => (
                      <TableCell key={cell.id} className="align-top">
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </TableCell>
                    ))}
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell
                    colSpan={table.getVisibleFlatColumns().length}
                    className="h-24 text-center text-muted-foreground"
                  >
                    No TLDs match those filters.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>

        {/* pagination */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">Rows per page</span>
            <Select
              value={String(table.getState().pagination.pageSize)}
              onValueChange={(v) => table.setPageSize(Number(v))}
            >
              <SelectTrigger size="sm" className="w-20">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[25, 50, 100, 250].map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {n}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground tabular-nums">
              Page {table.getState().pagination.pageIndex + 1} of{" "}
              {Math.max(1, table.getPageCount())}
            </span>
            <Button
              variant="outline"
              size="icon"
              className="size-8"
              onClick={() => table.setPageIndex(0)}
              disabled={!table.getCanPreviousPage()}
              aria-label="First page"
            >
              <ChevronsLeftIcon />
            </Button>
            <Button
              variant="outline"
              size="icon"
              className="size-8"
              onClick={() => table.previousPage()}
              disabled={!table.getCanPreviousPage()}
              aria-label="Previous page"
            >
              <ChevronLeftIcon />
            </Button>
            <Button
              variant="outline"
              size="icon"
              className="size-8"
              onClick={() => table.nextPage()}
              disabled={!table.getCanNextPage()}
              aria-label="Next page"
            >
              <ChevronRightIcon />
            </Button>
            <Button
              variant="outline"
              size="icon"
              className="size-8"
              onClick={() => table.setPageIndex(table.getPageCount() - 1)}
              disabled={!table.getCanNextPage()}
              aria-label="Last page"
            >
              <ChevronsRightIcon />
            </Button>
          </div>
        </div>

        <RowEditor record={editing} onOpenChange={(open) => !open && setEditing(null)} />
      </div>
    </TooltipProvider>
  );
}
