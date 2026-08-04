"use client";

import type { ColumnDef, Row, SortingFn } from "@tanstack/react-table";
import { ArrowDownIcon, ArrowUpIcon, ChevronsUpDownIcon, PencilIcon } from "@/components/icons";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { TldRecord, TldType } from "@/lib/db";
import { cn } from "@/lib/utils";

/** IANA's own type field. The descriptions are what the filter's info tooltips show. */
export const TLD_TYPES: { value: TldType; label: string; description: string }[] = [
  {
    value: "generic",
    label: "Generic",
    description: "Any gTLD — open generics and brand-only ones alike (.com, .xyz, .google).",
  },
  {
    value: "country-code",
    label: "Country code",
    description: "Two letters, assigned to a country or territory (.uk, .io).",
  },
  {
    value: "sponsored",
    label: "Sponsored",
    description: "Run for a specific community; registration is restricted (.gov, .museum).",
  },
  {
    value: "generic-restricted",
    label: "Generic (restricted)",
    description: "Generic, but with enforced eligibility rules (.biz, .pro, .name).",
  },
  {
    value: "infrastructure",
    label: "Infrastructure",
    description: "Internet plumbing — .arpa only. Not registrable.",
  },
  {
    value: "test",
    label: "Test",
    description: "Reserved for IDN testing. Never registrable.",
  },
];

export const REGIONS = ["Africa", "Americas", "Asia", "Europe", "Oceania", "Antarctica"].map(
  (r) => ({ value: r, label: r }),
);

/**
 * The three raw signals, surfaced as one filterable column. There is no derived
 * "publicly available" verdict anywhere in this table — IANA doesn't publish one,
 * so the dashboard shows the evidence and lets the reader judge. `retail` is the
 * strongest of the three: it means you can actually buy a name today.
 */
export const SIGNALS = [
  {
    value: "retail",
    label: "Sold at retail",
    description: "Porkbun quotes a price — you can buy a name in it today.",
  },
  {
    value: "no-retail",
    label: "Not sold at retail",
    description: "No Porkbun price. Usually brand, restricted or registry-only.",
  },
  {
    value: "delegated",
    label: "Delegated",
    description: "Live in the IANA root zone — it resolves.",
  },
  {
    value: "not-delegated",
    label: "Not assigned",
    description: "Withdrawn from the root zone; nothing under it resolves.",
  },
  {
    value: "brand",
    label: "Brand-name match",
    description: "Heuristic: the TLD matches its registry's name. Not authoritative.",
  },
  {
    value: "idn",
    label: "Internationalised",
    description: "Non-ASCII TLD, stored as Punycode (.xn--…).",
  },
];

function signalsFor(r: TldRecord): string[] {
  const s = [r.hasRetailPrice ? "retail" : "no-retail", r.ianaDelegated ? "delegated" : "not-delegated"];
  if (r.brandNameMatch) s.push("brand");
  if (r.unicodeName) s.push("idn");
  return s;
}

/** Nulls sort last in both directions — an unpriced TLD is missing data, not cheap. */
const nullsLast: SortingFn<TldRecord> = (a, b, columnId) => {
  const av = a.getValue(columnId) as number | string | null;
  const bv = b.getValue(columnId) as number | string | null;
  if (av == null && bv == null) return 0;
  if (av == null) return 1;
  if (bv == null) return -1;
  return av < bv ? -1 : av > bv ? 1 : 0;
};

function SortHeader({
  column,
  children,
  className,
}: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  column: any;
  children: React.ReactNode;
  className?: string;
}) {
  const sorted = column.getIsSorted();
  return (
    <Button
      variant="ghost"
      size="sm"
      className={cn("-ml-2 h-8 data-[state=open]:bg-accent", className)}
      onClick={() => column.toggleSorting(sorted === "asc")}
    >
      {children}
      {sorted === "asc" ? (
        <ArrowUpIcon />
      ) : sorted === "desc" ? (
        <ArrowDownIcon />
      ) : (
        <ChevronsUpDownIcon className="opacity-50" />
      )}
    </Button>
  );
}

const money = (n: number | null) =>
  n == null ? null : `$${n.toFixed(2)}`;

export function buildColumns(onEdit: (record: TldRecord) => void): ColumnDef<TldRecord>[] {
  return [
    {
      accessorKey: "tld",
      header: ({ column }) => <SortHeader column={column}>TLD</SortHeader>,
      cell: ({ row }) => {
        const r = row.original;
        return (
          <div className="flex flex-col">
            <span className="font-mono font-medium">.{r.unicodeName ?? r.tld}</span>
            {r.unicodeName && (
              <span className="font-mono text-xs text-muted-foreground">.{r.tld}</span>
            )}
          </div>
        );
      },
      enableHiding: false,
    },
    {
      accessorKey: "type",
      header: "Type",
      cell: ({ row }) => (
        <Badge variant="outline" className="font-normal">
          {TLD_TYPES.find((t) => t.value === row.original.type)?.label ?? row.original.type}
        </Badge>
      ),
      filterFn: "arrIncludesSome",
    },
    {
      accessorKey: "registrationDate",
      header: ({ column }) => <SortHeader column={column}>Created</SortHeader>,
      cell: ({ row }) => {
        const d = row.original.registrationDate;
        if (!d) return <span className="text-muted-foreground">—</span>;
        return (
          <span className="font-mono text-sm tabular-nums whitespace-nowrap">{d}</span>
        );
      },
      sortingFn: nullsLast,
    },
    {
      accessorKey: "priceRegistration",
      header: ({ column }) => <SortHeader column={column}>Price</SortHeader>,
      cell: ({ row }) => {
        const r = row.original;
        const reg = money(r.priceRegistration);
        if (!reg) {
          return (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="text-sm text-muted-foreground">not sold</span>
              </TooltipTrigger>
              <TooltipContent>
                No retail price at Porkbun. Usually a brand, restricted or
                registry-only TLD — not necessarily unregisterable elsewhere.
              </TooltipContent>
            </Tooltip>
          );
        }
        const renew = money(r.priceRenewal);
        return (
          <div className="flex flex-col whitespace-nowrap">
            <span className="font-mono text-sm tabular-nums">{reg}</span>
            {renew && renew !== reg && (
              <span className="font-mono text-xs text-muted-foreground tabular-nums">
                {renew}/yr
              </span>
            )}
          </div>
        );
      },
      sortingFn: nullsLast,
    },
    {
      accessorKey: "countryName",
      header: ({ column }) => <SortHeader column={column}>Country</SortHeader>,
      cell: ({ row }) => {
        const r = row.original;
        if (!r.countryName) return <span className="text-muted-foreground">—</span>;
        return (
          <div className="flex flex-col">
            <span className="text-sm">{r.countryName}</span>
            <span className="text-xs text-muted-foreground">{r.region}</span>
          </div>
        );
      },
      sortingFn: nullsLast,
    },
    {
      id: "region",
      accessorFn: (r) => r.region ?? "",
      header: "Region",
      filterFn: "arrIncludesSome",
      enableHiding: true,
    },
    {
      id: "signals",
      accessorFn: signalsFor,
      header: "Signals",
      enableSorting: false,
      filterFn: "arrIncludesSome",
      cell: ({ row }) => {
        const r = row.original;
        return (
          <div className="flex flex-wrap gap-1">
            {r.hasRetailPrice && (
              <Badge variant="secondary" className="font-normal">
                retail
              </Badge>
            )}
            {!r.ianaDelegated && (
              <Badge variant="destructive" className="font-normal">
                not assigned
              </Badge>
            )}
            {r.brandNameMatch && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Badge variant="outline" className="font-normal">
                    brand?
                  </Badge>
                </TooltipTrigger>
                <TooltipContent className="max-w-xs">
                  Derived, not authoritative: the TLD matches its manager&apos;s name
                  or acronym. Misses brands held through shell companies (.google)
                  and can flag a registry named after its own open TLD (.xyz).
                </TooltipContent>
              </Tooltip>
            )}
            {r.unicodeName && (
              <Badge variant="outline" className="font-normal">
                idn
              </Badge>
            )}
          </div>
        );
      },
    },
    {
      accessorKey: "manager",
      header: "Registry",
      enableSorting: false,
      cell: ({ row }) => {
        const r = row.original;
        if (!r.manager) return <span className="text-muted-foreground">—</span>;
        const body = (
          <span className="block max-w-[22ch] truncate text-sm" title={r.manager}>
            {r.manager}
          </span>
        );
        return r.registryUrl ? (
          <a
            href={r.registryUrl}
            target="_blank"
            rel="noreferrer noopener"
            className="underline-offset-4 hover:underline"
          >
            {body}
          </a>
        ) : (
          body
        );
      },
    },
    {
      id: "tags",
      accessorFn: (r) => [...r.tags, ...r.autoTags],
      header: "Tags",
      enableSorting: false,
      filterFn: "arrIncludesSome",
      cell: ({ row }) => {
        const r = row.original;
        return (
          <div className="flex max-w-[26ch] flex-wrap gap-1">
            {/* Curated first and visually louder — they're the ones a human chose. */}
            {r.tags.map((t) => (
              <Badge key={`c-${t}`} className="font-normal">
                {t}
              </Badge>
            ))}
            {r.autoTags.map((t) => (
              <Badge key={`a-${t}`} variant="outline" className="font-normal text-muted-foreground">
                {t}
              </Badge>
            ))}
          </div>
        );
      },
    },
    {
      accessorKey: "notes",
      header: "Notes",
      enableSorting: false,
      cell: ({ row }) => {
        const n = row.original.notes;
        if (!n) return <span className="text-muted-foreground">—</span>;
        return (
          <span className="block max-w-[32ch] truncate text-sm" title={n}>
            {n}
          </span>
        );
      },
    },
    {
      id: "actions",
      header: "",
      enableSorting: false,
      enableHiding: false,
      cell: ({ row }) => (
        <Button
          variant="ghost"
          size="icon"
          className="size-8"
          onClick={() => onEdit(row.original)}
          aria-label={`Edit notes and tags for .${row.original.tld}`}
        >
          <PencilIcon />
        </Button>
      ),
    },
  ];
}

/**
 * One search box across everything a person is likely to type: the extension,
 * its registry, its country, and their own notes and tags.
 */
export function globalFilter(row: Row<TldRecord>, _id: string, value: string) {
  const q = value.trim().toLowerCase();
  if (!q) return true;
  const r = row.original;
  return [
    r.tld,
    r.unicodeName,
    r.manager,
    r.countryName,
    r.countryCode,
    r.region,
    r.notes,
    ...r.tags,
    ...r.autoTags,
  ].some((field) => field?.toLowerCase().includes(q));
}
