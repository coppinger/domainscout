import type { Metadata } from "next";
import { connection } from "next/server";

import { TldTable } from "@/components/tld-table/tld-table";
import { getRegistryMeta, listTlds } from "@/lib/db";

export const metadata: Metadata = {
  title: "TLD list — spelunk",
  description: "Every top-level domain in the IANA root zone, with prices, dates and notes.",
};

// WHOIS/RDAP aren't touched here, but lib/db.ts uses the Neon driver and reads
// DATABASE_URL, so this stays on the Node runtime like the rest of the app.
export const runtime = "nodejs";

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border p-4">
      <div className="text-sm text-muted-foreground">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

export default async function TldListPage() {
  // Stop prerendering here. Without it the build would run the query and bake
  // 1,595 rows into a static page — the table would then be frozen at build time
  // and `npm run build` would need DATABASE_URL. Preferred over
  // `export const dynamic = "force-dynamic"`, which Next 16 drops once Cache
  // Components is enabled; `connection()` works under both models.
  await connection();

  const [rows, meta] = await Promise.all([listTlds(), getRegistryMeta()]);

  const retail = rows.filter((r) => r.hasRetailPrice);
  const ccTlds = rows.filter((r) => r.type === "country-code");
  const unassigned = rows.filter((r) => !r.ianaDelegated);
  const prices = retail.map((r) => r.priceRegistration!).sort((a, b) => a - b);
  const median = prices.length ? prices[Math.floor(prices.length / 2)] : null;

  return (
    <main className="mx-auto w-full max-w-[110rem] px-4 py-8 sm:px-6 lg:px-8">
      {/* No page heading: the site nav already says which page this is. The
          provenance the sub-header used to carry rides on the stats instead, so
          nobody reads a stale figure as a live one. */}
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="TLDs in the root zone"
          value={rows.length.toLocaleString()}
          hint={meta?.harvestedAt ? `harvested ${meta.harvestedAt}` : undefined}
        />
        <Stat
          label="Sold at retail"
          value={retail.length.toLocaleString()}
          hint={
            [median ? `median $${median.toFixed(2)}/yr` : null, meta?.seededAt ? `priced ${meta.seededAt}` : null]
              .filter(Boolean)
              .join(" · ") || undefined
          }
        />
        <Stat
          label="Country codes"
          value={ccTlds.length.toLocaleString()}
          hint={`${new Set(ccTlds.map((r) => r.region).filter(Boolean)).size} regions`}
        />
        <Stat
          label="Not assigned"
          value={unassigned.length.toLocaleString()}
          hint="delegated then withdrawn"
        />
      </div>

      <TldTable data={rows} />
    </main>
  );
}
