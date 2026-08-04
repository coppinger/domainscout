#!/usr/bin/env node
/**
 * Seed Neon from web/data/tld-registry.json (see harvest-tlds.mjs) plus a live
 * Porkbun price fetch.
 *
 * This is the CHEAP half of seeding — no IANA scraping — so it is safe to re-run
 * whenever you want fresh prices. Run it as often as you like:
 *
 *   node scripts/seed-tlds.mjs
 *
 * Two rules this script must never break:
 *
 * 1. `notes` and `tags` are USER-OWNED. The upsert's DO UPDATE list deliberately
 *    omits them, so re-seeding refreshes IANA facts and prices underneath your
 *    editorial work without wiping it. Derived tags live in `auto_tags`, which
 *    IS overwritten, precisely so the two never fight.
 * 2. Availability is stored as RAW SIGNALS, not a verdict. IANA does not publish
 *    "can the public register this", so rather than guess we record the three
 *    things we actually know — is it delegated, is it sold at retail, does its
 *    name match its manager — and let the dashboard show them side by side.
 */
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { neon } from '@neondatabase/serverless';

// The one thing this script shares with the live engine. It is a pure string
// parser, not a piece of the availability cascade, so it does not blur the
// db.ts / spelunk.ts seam — but it MUST be the same parser, because a private
// copy of it is how the comma-formatted-price bug came to exist in two places.
import { parsePrice } from '../../src/price.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REGISTRY_FILE = join(HERE, '..', 'data', 'tld-registry.json');
const PORKBUN_PRICING_URL = 'https://api.porkbun.com/api/json/v3/pricing/get';
const CHUNK = 250;

// ------------------------------------------------------------ geography

// UN M49 continental grouping, keyed by ISO 3166-1 alpha-2. Kept inline because
// the alternative is a dependency, and this list changes roughly never. Only
// used to give ccTLDs a coarse region facet in the dashboard.
const REGIONS = {
  // IO sits in Africa here because UN M49 files British Indian Ocean Territory
  // under Eastern Africa. Reads oddly, but the alternative is inventing our own
  // grouping. UK is listed alongside GB: it is the ccTLD ISO never assigned.
  Africa:
    'DZ AO BJ BW BF BI CM CV CF TD KM CD CG CI DJ EG GQ ER SZ ET GA GM GH GN GW KE LS LR LY MG MW ML MR MU YT MA MZ NA NE NG RE RW SH ST SN SC SL SO ZA SS SD TZ TG TN UG EH ZM ZW AC TA IO',
  Americas:
    'AI AG AR AW BS BB BZ BM BO BQ BR CA KY CL CO CR CU CW DM DO EC SV FK GF GL GD GP GT GY HT HN JM MQ MX MS NI PA PY PE PR BL KN LC MF PM VC SX SR TT TC US UY VE VG VI GS AN',
  Asia: 'AF AM AZ BH BD BT BN KH CN CY GE HK IN ID IR IQ IL JP JO KZ KP KR KW KG LA LB MO MY MV MN MM NP OM PK PS PH QA SA SG LK SY TW TJ TH TL TR TM AE UZ VN YE TP',
  Europe:
    'AX AL AD AT BY BE BA BG HR CZ DK EE FO FI FR DE GI GR GG HU IS IE IM IT JE XK LV LI LT LU MT MD MC ME NL MK NO PL PT RO RU SM RS SK SI ES SJ SE CH UA GB UK VA EU SU YU CS',
  Oceania:
    'AS AU CK FJ PF GU HM KI MH FM NR NC NZ NU NF MP PW PG PN WS SB TK TO TV VU WF CC CX UM',
  Antarctica: 'AQ BV TF',
};

const REGION_BY_CC = Object.fromEntries(
  Object.entries(REGIONS).flatMap(([region, codes]) => codes.split(' ').map((cc) => [cc, region])),
);

const countryNames = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });

/**
 * The ISO alpha-2 for a ccTLD. Usually just the TLD itself, but IDN ccTLDs
 * (.中国, .рф) carry no code in the label — for those the delegation page says
 * "designated for two-letter country code CN", which harvest-tlds.mjs captured.
 */
function countryCodeFor(row) {
  if (row.type !== 'country-code') return null;
  if (row.designated_cc) return row.designated_cc;
  return /^[a-z]{2}$/.test(row.tld) ? row.tld.toUpperCase() : null;
}

function countryNameFor(cc) {
  if (!cc) return null;
  try {
    // Intl already aliases the handful of ccTLDs that diverge from ISO
    // (UK -> United Kingdom, SU -> Russia), so no special-casing needed.
    return countryNames.of(cc) ?? null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------ signals

const norm = (s) => (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * HEURISTIC, and labelled as one everywhere it surfaces. True when the TLD looks
 * like it names its own manager — either the manager's name contains it
 * (.aaa / "American Automobile Association") or the TLD is the acronym of that
 * name (.bmw / "Bayerische Motoren Werke AG"). It catches most .brand TLDs and
 * misses the ones registered through shell companies (.google is held by
 * "Charleston Road Registry Inc."), which is exactly why it is stored as a
 * signal next to `has_retail_price` rather than collapsed into a verdict.
 */
function brandNameMatch(tld, ...orgs) {
  if (tld.length < 3 || tld.startsWith('xn--')) return false;
  const t = norm(tld);
  for (const org of orgs) {
    if (!org || org === 'Not assigned') continue;
    if (norm(org).includes(t)) return true;
    const acronym = org
      .split(/[^A-Za-z0-9]+/)
      .filter(
        (w) =>
          w &&
          !/^(the|of|and|for|inc|llc|ltd|sa|ag|gmbh|co|corp|corporation|company|group|limited|bv|nv|sas|plc|kgaa|sarl|spa|srl|oy|ab|as|aps|pte|pty)$/i.test(
            w,
          ),
      )
      .map((w) => w[0])
      .join('')
      .toLowerCase();
    // Prefix, not equality: the legal-form word is often spelled out rather than
    // abbreviated, so "Bayerische Motoren Werke Aktiengesellschaft" acronymises
    // to "bmwa" and would otherwise miss .bmw.
    if (acronym.length >= 3 && acronym.startsWith(t)) return true;
  }
  return false;
}

function autoTagsFor(row, { hasPrice, isBrand, region }) {
  const tags = new Set([row.type]);
  if (row.unicode_name) tags.add('idn');
  if (region) tags.add(region.toLowerCase());
  if (row.manager === 'Not assigned') tags.add('unassigned');
  if (isBrand) tags.add('brand');
  if (hasPrice) tags.add('retail');
  if (row.rdap_server) tags.add('rdap');
  const year = Number(row.registration_date?.slice(0, 4));
  if (year && year < 1990) tags.add('legacy');
  if (year && year >= 2013 && row.type === 'generic') tags.add('new-gtld');
  return [...tags];
}

// ------------------------------------------------------------ prices

/**
 * Porkbun's keyless bulk pricing list — the same source the CLI uses (see
 * src/price.js and the "Price source" note in CLAUDE.md). Deliberately keyless;
 * do not swap this for a keyed provider. Returns {} on any failure so a seed run
 * still refreshes the IANA facts when Porkbun is down.
 */
async function fetchPrices() {
  try {
    const res = await fetch(PORKBUN_PRICING_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return {};
    const data = await res.json();
    if (data?.status !== 'SUCCESS' || !data.pricing) return {};

    const out = {};
    for (const [tld, info] of Object.entries(data.pricing)) {
      if (info?.specialType === 'handshake') continue; // ICANN extensions only
      out[tld.toLowerCase()] = {
        registration: parsePrice(info?.registration),
        renewal: parsePrice(info?.renewal),
        transfer: parsePrice(info?.transfer),
      };
    }
    return out;
  } catch {
    return {};
  }
}

// ------------------------------------------------------------ main

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    process.stderr.write('DATABASE_URL is not set. Add it to web/.env.local.\n');
    process.exit(1);
  }

  let registry;
  try {
    registry = JSON.parse(await readFile(REGISTRY_FILE, 'utf8'));
  } catch {
    process.stderr.write(`Missing ${REGISTRY_FILE}. Run: node scripts/harvest-tlds.mjs\n`);
    process.exit(1);
  }

  process.stderr.write('Fetching Porkbun prices (~15s)…\n');
  const prices = await fetchPrices();
  process.stderr.write(`  ${Object.keys(prices).length} TLDs quoted.\n`);

  const rows = registry.tlds.map((row) => {
    // IDN TLDs may be listed by either label; check the A-label first.
    const price = prices[row.tld] ?? (row.unicode_name ? prices[row.unicode_name.toLowerCase()] : null) ?? null;
    const hasPrice = Boolean(price?.registration);
    const isBrand = brandNameMatch(row.tld, row.manager, row.sponsoring_org);
    const cc = countryCodeFor(row);
    const region = cc ? (REGION_BY_CC[cc] ?? null) : null;

    return {
      tld: row.tld,
      unicode_name: row.unicode_name,
      type: row.type ?? 'generic',
      manager: row.manager,
      sponsoring_org: row.sponsoring_org,
      registration_date: row.registration_date,
      record_updated: row.record_updated,
      registry_url: row.registry_url,
      rdap_server: row.rdap_server,
      whois_server: row.whois_server,
      country_code: cc,
      country_name: countryNameFor(cc),
      region,
      iana_delegated: row.manager !== 'Not assigned',
      has_retail_price: hasPrice,
      brand_name_match: isBrand,
      price_registration: price?.registration ?? null,
      price_renewal: price?.renewal ?? null,
      price_transfer: price?.transfer ?? null,
      auto_tags: autoTagsFor(row, { hasPrice, isBrand, region }).join(','),
    };
  });

  const sql = neon(url);
  const COLUMNS = Object.keys(rows[0]);
  // Every column except the two the user owns. Re-seeding refreshes facts and
  // prices; it must never touch `notes` or `tags`.
  const UPDATABLE = COLUMNS.filter((c) => c !== 'tld');

  // unnest() turns one array-per-column into rows, so a chunk is a single
  // round-trip instead of 250. auto_tags rides along as a joined string and is
  // split back into text[] in SQL, because unnest can't take an array of arrays.
  const casts = {
    registration_date: 'date[]',
    record_updated: 'date[]',
    iana_delegated: 'boolean[]',
    has_retail_price: 'boolean[]',
    brand_name_match: 'boolean[]',
    price_registration: 'numeric[]',
    price_renewal: 'numeric[]',
    price_transfer: 'numeric[]',
  };
  const selectList = COLUMNS.map((c, i) =>
    c === 'auto_tags' ? `string_to_array(u.c${i}, ',')` : `u.c${i}`,
  ).join(', ');
  const unnestArgs = COLUMNS.map((c, i) => `$${i + 1}::${casts[c] ?? 'text[]'}`).join(', ');
  const alias = `u(${COLUMNS.map((_, i) => `c${i}`).join(', ')})`;
  const statement =
    `insert into tld (${COLUMNS.join(', ')}, price_checked_at, seeded_at)\n` +
    `select ${selectList}, now(), now() from unnest(${unnestArgs}) as ${alias}\n` +
    `on conflict (tld) do update set\n  ` +
    UPDATABLE.map((c) => `${c} = excluded.${c}`).join(',\n  ') +
    `,\n  price_checked_at = now(),\n  seeded_at = now()`;

  let written = 0;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK);
    const params = COLUMNS.map((c) => slice.map((r) => r[c]));
    await sql.query(statement, params);
    written += slice.length;
    process.stderr.write(`  …upserted ${written}/${rows.length}\n`);
  }

  // Drop TLDs IANA has removed from the root zone, so the dashboard can't show
  // a delegation that no longer exists.
  const removed = await sql.query('delete from tld where tld <> all($1::text[]) returning tld', [
    rows.map((r) => r.tld),
  ]);
  if (removed.length) process.stderr.write(`  removed ${removed.length} delisted TLDs\n`);

  const priced = rows.filter((r) => r.has_retail_price).length;
  await sql.query(
    `insert into registry_meta (id, harvested_at, seeded_at, tld_count, priced_count)
     values (true, $1, now(), $2, $3)
     on conflict (id) do update set
       harvested_at = excluded.harvested_at,
       seeded_at = excluded.seeded_at,
       tld_count = excluded.tld_count,
       priced_count = excluded.priced_count`,
    [registry.harvested_at, rows.length, priced],
  );

  process.stderr.write(
    `\nSeeded ${rows.length} TLDs (${priced} with a retail price, ` +
      `${rows.filter((r) => r.country_code).length} mapped to a country).\n`,
  );
}

await main();
