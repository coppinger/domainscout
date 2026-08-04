import { ArrowUpRightIcon } from "@/components/icons";
import { cn } from "@/lib/utils";
import { isBuyable, registerUrl, type Row } from "@/lib/types";

// Wording is for someone who doesn't know what RDAP is. "reserved" and
// "couldn't check" are the two that matter: both look like "not available",
// but only one of them means the name is definitely out of reach.
const LABEL: Record<Row["status"], string> = {
  available: "available",
  "no-price": "available",
  reserved: "held back by the registry",
  taken: "taken",
  error: "couldn't check",
  unsupported: "couldn't check",
};

const HINT: Partial<Record<Row["status"], string>> = {
  reserved: "Not registered, but the registry won't sell it normally.",
  error: "The registry didn't answer. Try again in a moment.",
  unsupported: "No registry source could give a straight answer for this one.",
};

function price(row: Row) {
  if (row.price == null) return null;
  return `$${row.price.toFixed(2)}`;
}

export function ResultRow({ row }: { row: Row }) {
  const buyable = isBuyable(row.status);
  const amount = price(row);

  const Wrapper = buyable ? "a" : "div";
  const linkProps = buyable
    ? { href: registerUrl(row.domain), target: "_blank", rel: "noopener noreferrer" }
    : {};

  return (
    <Wrapper
      {...linkProps}
      className={cn(
        "group flex items-center gap-3 rounded-lg border px-4 py-3 transition-colors",
        buyable &&
          "border-available-border bg-available-surface/60 hover:bg-available-surface focus-visible:ring-available/50 focus-visible:ring-2 focus-visible:outline-hidden",
        row.status === "reserved" && "border-reserved-border bg-reserved-surface/50",
        (row.status === "taken" ||
          row.status === "error" ||
          row.status === "unsupported") &&
          "border-border bg-transparent",
      )}
    >
      <div className="min-w-0 flex-1">
        <div
          className={cn(
            "truncate font-mono text-[15px] tracking-tight",
            buyable ? "text-foreground font-medium" : "text-muted-foreground",
          )}
        >
          {row.domain}
        </div>
        <div
          className={cn(
            "mt-0.5 text-xs",
            buyable && "text-available",
            row.status === "reserved" && "text-reserved",
            row.status === "taken" && "text-taken",
            (row.status === "error" || row.status === "unsupported") && "text-unknown",
          )}
        >
          {LABEL[row.status]}
          {HINT[row.status] && (
            <span className="text-muted-foreground hidden sm:inline">
              {" — "}
              {HINT[row.status]}
            </span>
          )}
        </div>
      </div>

      {amount && (
        <div className="text-right">
          <div
            className={cn(
              "font-mono text-sm tabular-nums",
              buyable ? "text-foreground" : "text-muted-foreground",
            )}
          >
            {amount}
          </div>
          <div className="text-muted-foreground text-[11px]">first year</div>
        </div>
      )}

      {buyable && (
        <span className="text-available flex shrink-0 items-center gap-1 text-xs font-medium">
          <span className="hidden sm:inline">Register</span>
          <ArrowUpRightIcon className="size-3.5 transition-transform group-hover:-translate-y-px group-hover:translate-x-px" />
        </span>
      )}
    </Wrapper>
  );
}
