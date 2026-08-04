import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fetchWithRetry } from './fetchRetry.js';

// Porkbun's bulk pricing endpoint: unauthenticated, returns the full TLD price
// list in one call. It is correct but SLOW (~10-17s), so we cache the parsed
// price map on disk and only re-fetch past the TTL. That keeps the brainstorm
// loop sub-second after the first run, per the spec's "cache locally" decision.
const PORKBUN_PRICING_URL = 'https://api.porkbun.com/api/json/v3/pricing/get';
const FETCH_TIMEOUT_MS = 25_000; // the bulk list is slow; give it room (per-RDAP stays short)
const CACHE_DIR = join(homedir(), '.cache', 'spelunk');
const CACHE_FILE = join(CACHE_DIR, 'porkbun-prices.json');
const TTL_MS = 24 * 60 * 60 * 1000; // prices change slowly; a day is plenty

// loadPriceMap({ cache, log }) -> { [tld]: firstYearRegistrationPrice (number) }
// Always resolves (never throws). On total failure with no cache, returns {}
// so every row degrades to 'no-price' rather than crashing the session.
//
// `cache` is a { read(), write(prices) } pair, defaulting to the on-disk cache
// the CLI has always used. It's injectable because serverless hosts have no
// persistent disk — without a seam every cold start would re-pay the ~15s fetch.
// `log` is where the progress/degradation notices go (stderr for the CLI, so
// stdout stays clean for --json consumers).
export async function loadPriceMap({ cache = diskCache, log = console.error } = {}) {
  const cached = await cache.read();
  if (cached && Date.now() - cached.fetchedAt < TTL_MS) {
    return cached.prices;
  }

  log('Fetching latest prices from Porkbun (first run / cache expired, ~15s)…');
  const fresh = await fetchPriceMap();
  if (fresh) {
    await cache.write(fresh);
    return fresh;
  }

  // Fetch failed — prefer a stale cache over nothing, else empty (all n/a).
  if (cached) {
    log('Could not refresh prices; using cached values.');
    return cached.prices;
  }
  return {};
}

// Returns the parsed { tld: price } map, or null on any failure.
export async function fetchPriceMap() {
  let data;
  try {
    const res = await fetchWithRetry(PORKBUN_PRICING_URL, {
      tries: 2,
      ms: FETCH_TIMEOUT_MS,
      init: {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      },
    });
    if (res.status !== 200) return null;
    data = await res.json();
  } catch {
    return null;
  }

  if (!data || data.status !== 'SUCCESS' || !data.pricing) return null;

  const map = {};
  for (const [tld, info] of Object.entries(data.pricing)) {
    if (info?.specialType === 'handshake') continue; // keep normal ICANN extensions only
    const price = parsePrice(info?.registration); // first-year registration price
    if (price !== null) map[tld] = price;
  }
  return map;
}

// Porkbun quotes prices as STRINGS, and formats anything over $999 with a
// thousands separator — .car comes back as "2,060.25". A bare Number() yields
// NaN on those, which then reads as "no price known", i.e. the priciest TLDs in
// the catalogue looked like they weren't sold at all.
//
// Commas are stripped only from a value that is otherwise a well-formed decimal
// with correct 3-digit grouping. Anything else (a European "2.060,25", a range,
// stray text) returns null rather than being coerced into a number that would be
// wrong by 1000x — the same rule as the availability sources: no verdict from an
// ambiguous signal.
const MONEY = /^\d{1,3}(?:,\d{3})*(?:\.\d+)?$|^\d+(?:\.\d+)?$/;

// parsePrice(value) -> a positive number, or null for "no price known".
// Rejects 0/blank/NaN too: no real registration is free.
export function parsePrice(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!MONEY.test(trimmed)) return null;
  const n = Number(trimmed.replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

// The default cache: a JSON blob under ~/.cache. Both halves are fail-soft —
// a missing/corrupt/unwritable cache degrades to "no cache", never an error.
export const diskCache = {
  async read() {
    try {
      const obj = JSON.parse(await readFile(CACHE_FILE, 'utf8'));
      if (obj && typeof obj.fetchedAt === 'number' && obj.prices) return obj;
    } catch {
      // missing / unreadable / malformed cache — treat as no cache
    }
    return null;
  },

  async write(prices) {
    try {
      await mkdir(CACHE_DIR, { recursive: true });
      await writeFile(CACHE_FILE, JSON.stringify({ fetchedAt: Date.now(), prices }));
    } catch {
      // a cache-write failure is non-fatal — we still return the fresh prices
    }
  },
};
