/**
 * Neon access for the TLD registry behind /tld-list.
 *
 * Separate from lib/spelunk.ts on purpose: that file is the seam onto the CLI's
 * live availability cascade, this one is a plain database read of a table that a
 * build script fills (see scripts/harvest-tlds.mjs and scripts/seed-tlds.mjs).
 * The dashboard never performs a live lookup, and the lookup never touches Postgres.
 *
 * Server-only — DATABASE_URL must not reach the client bundle.
 */
import "server-only";

import { neon } from "@neondatabase/serverless";
import { unstable_cache } from "next/cache";

/**
 * Cache tag for everything read out of the `tld` table.
 *
 * The registry changes in exactly two ways: a `tlds:seed` run (out of band, so
 * only the time-based revalidate below can notice it) and a row edit through
 * the UI (in band — `saveTldRecord` calls `updateTag` with this).
 */
export const TLD_REGISTRY_TAG = "tld-registry";

/**
 * Five minutes. The read is ~700KB over Neon's HTTP driver and 0.5-2s cold, and
 * it sits in front of first paint, so caching it is the difference between the
 * page appearing and the page arriving. Kept short deliberately: a `tlds:seed`
 * run writes straight to Postgres and cannot invalidate anything, so this is the
 * longest a fresh seed can stay invisible.
 */
const REGISTRY_TTL_SECONDS = 300;

export type TldType =
  | "generic"
  | "country-code"
  | "sponsored"
  | "generic-restricted"
  | "infrastructure"
  | "test";

/**
 * One row as the table needs it — NOT the whole `tld` table.
 *
 * Every one of the ~1,595 rows is serialized into the RSC payload and shipped to
 * the client, so a column nobody renders or searches is pure page weight:
 * `record_updated`, `rdap_server`, `whois_server`, `price_transfer` and
 * `updated_at` together were 220KB of a 928KB payload, read by nothing. They stay
 * in Postgres (seed-tlds.mjs still writes them); they just don't travel. Add a
 * field here only alongside the UI that reads it.
 *
 * `sponsoring_org` is gone for a second reason: it is not independent data.
 * `manager` comes from IANA's root zone index and `sponsoring_org` from the
 * "Sponsoring Organisation" / "ccTLD Manager" block of the delegation page —
 * IANA prints the same organisation in both, and it is identical in every row
 * where both are set. Searching it could never match anything `manager` didn't.
 */
export type TldRecord = {
  tld: string;
  /** The Unicode form, for IDN TLDs only (`.中国` for `xn--fiqs8s`). */
  unicodeName: string | null;
  type: TldType;
  /** IANA's "TLD Manager" from the root zone index. */
  manager: string | null;
  /** IANA delegation date, `YYYY-MM-DD`. The closest thing to "when was this TLD created". */
  registrationDate: string | null;
  registryUrl: string | null;
  countryCode: string | null;
  countryName: string | null;
  region: string | null;

  // The three raw availability signals. There is deliberately no single
  // "is it public" verdict — IANA does not publish one, so the dashboard shows
  // the evidence instead of a guess. See scripts/seed-tlds.mjs.
  /** False when IANA lists the manager as "Not assigned" (delegated then withdrawn). */
  ianaDelegated: boolean;
  /** True when Porkbun quotes a retail registration price. */
  hasRetailPrice: boolean;
  /** HEURISTIC: the TLD matches its manager's name or acronym. A hint, not a fact. */
  brandNameMatch: boolean;

  priceRegistration: number | null;
  priceRenewal: number | null;

  /** Derived at seed time; overwritten on every re-seed. */
  autoTags: string[];
  /** User-owned. Seeding never touches these. */
  tags: string[];
  notes: string | null;
};

export type RegistryMeta = {
  harvestedAt: string | null;
  seededAt: string | null;
  tldCount: number;
  pricedCount: number;
};

function db() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      "DATABASE_URL is not set. Copy it from the Neon project into web/.env.local " +
        "(and into the Vercel project's environment variables to deploy).",
    );
  }
  return neon(url);
}

/**
 * Every TLD, ordered for the table's default view.
 *
 * The select list is the projection in `TldRecord` and nothing more — see the
 * note there on why unread columns are expensive.
 *
 * Dates are cast to text and numerics to float8 in SQL rather than converted in
 * JS: `date` would otherwise arrive as a `Date` pinned to UTC midnight and could
 * render as the previous day west of Greenwich, and `numeric` arrives as a string.
 */
async function queryTlds(): Promise<TldRecord[]> {
  const sql = db();
  const rows = (await sql`
    select
      tld,
      unicode_name,
      type,
      manager,
      to_char(registration_date, 'YYYY-MM-DD') as registration_date,
      registry_url,
      country_code,
      country_name,
      region,
      iana_delegated,
      has_retail_price,
      brand_name_match,
      price_registration::float8 as price_registration,
      price_renewal::float8 as price_renewal,
      auto_tags,
      tags,
      notes
    from tld
    order by tld
  `) as Record<string, unknown>[];

  return rows.map(
    (r): TldRecord => ({
      tld: r.tld as string,
      unicodeName: (r.unicode_name as string | null) ?? null,
      type: r.type as TldType,
      manager: (r.manager as string | null) ?? null,
      registrationDate: (r.registration_date as string | null) ?? null,
      registryUrl: (r.registry_url as string | null) ?? null,
      countryCode: (r.country_code as string | null) ?? null,
      countryName: (r.country_name as string | null) ?? null,
      region: (r.region as string | null) ?? null,
      ianaDelegated: Boolean(r.iana_delegated),
      hasRetailPrice: Boolean(r.has_retail_price),
      brandNameMatch: Boolean(r.brand_name_match),
      priceRegistration: (r.price_registration as number | null) ?? null,
      priceRenewal: (r.price_renewal as number | null) ?? null,
      autoTags: (r.auto_tags as string[] | null) ?? [],
      tags: (r.tags as string[] | null) ?? [],
      notes: (r.notes as string | null) ?? null,
    }),
  );
}

/** Provenance for the "data as of" line, so a stale table is visibly stale. */
async function queryRegistryMeta(): Promise<RegistryMeta | null> {
  const sql = db();
  const rows = (await sql`
    select
      to_char(harvested_at, 'YYYY-MM-DD') as harvested_at,
      to_char(seeded_at, 'YYYY-MM-DD') as seeded_at,
      tld_count,
      priced_count
    from registry_meta
    where id
  `) as Record<string, unknown>[];

  const row = rows[0];
  if (!row) return null;
  return {
    harvestedAt: (row.harvested_at as string | null) ?? null,
    seededAt: (row.seeded_at as string | null) ?? null,
    tldCount: Number(row.tld_count ?? 0),
    pricedCount: Number(row.priced_count ?? 0),
  };
}

/**
 * Both reads are cached, because the registry is a build artefact that happens
 * to live in Postgres: it changes when someone runs `tlds:seed` or edits a row,
 * not per request. Uncached, every visit paid 0.5-2s of Neon round-trip before
 * the page could start rendering.
 *
 * `unstable_cache` rather than `use cache`: the latter needs the `cacheComponents`
 * flag, which is a whole-app migration and would also change how `/` renders.
 *
 * Both share `TLD_REGISTRY_TAG` so a row edit refreshes the counts as well as
 * the table — the "sold at retail" stat is derived from the same rows.
 */
export const listTlds = unstable_cache(queryTlds, ["tld-list"], {
  tags: [TLD_REGISTRY_TAG],
  revalidate: REGISTRY_TTL_SECONDS,
});

export const getRegistryMeta = unstable_cache(queryRegistryMeta, ["registry-meta"], {
  tags: [TLD_REGISTRY_TAG],
  revalidate: REGISTRY_TTL_SECONDS,
});

/**
 * Writes the two user-owned columns. Everything else on the row is derived from
 * IANA/Porkbun and is replaced wholesale by the next seed run, so those columns
 * are intentionally not writable from the UI.
 */
export async function saveTldEdits(
  tld: string,
  edits: { notes: string | null; tags: string[] },
): Promise<void> {
  const sql = db();
  await sql`
    update tld
    set notes = ${edits.notes},
        tags = ${edits.tags},
        updated_at = now()
    where tld = ${tld}
  `;
}
