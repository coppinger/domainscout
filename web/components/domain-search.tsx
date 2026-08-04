"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { SearchIcon, SpinnerIcon } from "@/components/icons";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { ResultRow } from "@/components/result-row";
import { isBuyable, type Row, type ScoutEvent, type Status } from "@/lib/types";

// Same order the CLI renders in: what you can buy, then what you can't.
const ORDER: Record<Status, number> = {
  available: 0,
  "no-price": 1,
  reserved: 2,
  unsupported: 3,
  error: 4,
  taken: 5,
};

function sortRows(rows: Row[]) {
  return [...rows].sort(
    (a, b) => ORDER[a.status] - ORDER[b.status] || a.tld.localeCompare(b.tld),
  );
}

export function DomainSearch() {
  const [input, setInput] = useState("");
  const [name, setName] = useState<string | null>(null);
  const [rows, setRows] = useState<Map<string, Row>>(new Map());
  const [expected, setExpected] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  // Abort an in-flight sweep when a new one starts, so a slow first search
  // can't overwrite the results of a second.
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  const run = useCallback(async (raw: string) => {
    const query = raw.trim();
    if (!query) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setBusy(true);
    setError(null);
    setRows(new Map());
    setExpected(0);
    setName(null);

    try {
      const res = await fetch(`/api/scout?q=${encodeURIComponent(query)}`, {
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        const body = await res.json().catch(() => null);
        setError(body?.message ?? "Something went wrong. Try again.");
        return;
      }

      // Prices arrive as one late event, so hold the latest map and re-derive
      // every row's price from it rather than trusting arrival order.
      let prices: Record<string, number> = {};

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        // SSE frames are separated by a blank line; a partial tail stays buffered.
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";

        for (const frame of frames) {
          const line = frame.split("\n").find((l) => l.startsWith("data: "));
          if (!line) continue;

          let event: ScoutEvent;
          try {
            event = JSON.parse(line.slice(6));
          } catch {
            continue;
          }

          if (event.type === "start") {
            setName(event.name);
            setExpected(event.tlds.length);
          } else if (event.type === "row") {
            const row = event.row;
            const withPrice = applyPrice(row, prices);
            setRows((prev) => new Map(prev).set(row.tld, withPrice));
          } else if (event.type === "prices") {
            prices = event.prices;
            setRows((prev) => {
              const next = new Map(prev);
              for (const [tld, row] of next) next.set(tld, applyPrice(row, prices));
              return next;
            });
          } else if (event.type === "error") {
            setError(event.message);
          }
        }
      }
    } catch (err) {
      if ((err as Error)?.name !== "AbortError") {
        setError("Lost the connection. Try again.");
      }
    } finally {
      if (abortRef.current === controller) setBusy(false);
    }
  }, []);

  const all = sortRows([...rows.values()]);
  const buyable = all.filter((r) => isBuyable(r.status));
  const reserved = all.filter((r) => r.status === "reserved");
  const rest = all.filter((r) => !isBuyable(r.status) && r.status !== "reserved");
  const pending = Math.max(0, expected - all.length);
  const done = !busy && name !== null;

  return (
    <div className="w-full">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          run(input);
        }}
        className="flex gap-2"
      >
        <div className="relative flex-1">
          <SearchIcon className="text-muted-foreground pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2" />
          <Input
            autoFocus
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Try a name — like nightjar"
            aria-label="Name to check"
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            className="h-12 pl-10 text-base md:text-base"
          />
        </div>
        <Button type="submit" disabled={busy || !input.trim()} className="h-12 px-5">
          {busy ? <SpinnerIcon className="size-4 animate-spin" /> : "Check"}
        </Button>
      </form>

      <p className="text-muted-foreground mt-2.5 text-xs">
        One word, no dots — or add an extension like{" "}
        <code className="font-mono">nightjar.com</code> to check just that one.
      </p>

      {error && (
        <div className="border-destructive/40 bg-destructive/5 text-destructive mt-6 rounded-lg border px-4 py-3 text-sm">
          {error}
        </div>
      )}

      {name && !error && (
        <div className="mt-8">
          <div className="mb-4 flex items-center justify-between gap-4">
            <h2 className="text-sm font-medium">
              {busy ? (
                <span className="text-muted-foreground">
                  Checking <span className="text-foreground font-mono">{name}</span>…
                </span>
              ) : buyable.length > 0 ? (
                <>
                  <span className="text-available">{buyable.length} available</span>
                  <span className="text-muted-foreground font-normal">
                    {" "}
                    of {all.length} checked
                  </span>
                </>
              ) : (
                <span className="text-muted-foreground">
                  Nothing free for{" "}
                  <span className="text-foreground font-mono">{name}</span>
                </span>
              )}
            </h2>

            {(rest.length > 0 || busy) && (
              <label className="text-muted-foreground flex shrink-0 items-center gap-2 text-xs">
                <Switch
                  checked={showAll}
                  onCheckedChange={setShowAll}
                  aria-label="Show taken extensions"
                />
                Show everything
              </label>
            )}
          </div>

          <div className="space-y-1.5">
            {buyable.map((row) => (
              <ResultRow key={row.tld} row={row} />
            ))}

            {/* Reserved is never hidden: a name that looks free but isn't is
                exactly what someone would otherwise waste time on. */}
            {reserved.map((row) => (
              <ResultRow key={row.tld} row={row} />
            ))}

            {showAll && rest.map((row) => <ResultRow key={row.tld} row={row} />)}

            {busy &&
              Array.from({ length: Math.min(pending, 6) }).map((_, i) => (
                <Skeleton key={i} className="h-[58px] w-full rounded-lg" />
              ))}
          </div>

          {done && !showAll && rest.length > 0 && (
            <p className="text-muted-foreground mt-4 text-xs">
              {rest.length} more {rest.length === 1 ? "extension is" : "extensions are"}{" "}
              taken or unavailable.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

// Availability and price arrive independently, so a row's price — and whether
// it derives to "available with no known price" — is recomputed whenever either
// side updates. Mirrors deriveStatus() on the server.
function applyPrice(row: Row, prices: Record<string, number>): Row {
  if (!isBuyable(row.status)) return row;
  const price = prices[row.tld] ?? null;
  return { ...row, price, status: price == null ? "no-price" : "available" };
}
