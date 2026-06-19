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
const CACHE_DIR = join(homedir(), '.cache', 'domainscout');
const CACHE_FILE = join(CACHE_DIR, 'porkbun-prices.json');
const TTL_MS = 24 * 60 * 60 * 1000; // prices change slowly; a day is plenty

// loadPriceMap() -> { [tld]: firstYearRegistrationPrice (number) }
// Always resolves (never throws). On total failure with no cache, returns {}
// so every row degrades to 'no-price' rather than crashing the session.
export async function loadPriceMap() {
  const cached = await readCache();
  if (cached && Date.now() - cached.fetchedAt < TTL_MS) {
    return cached.prices;
  }

  console.error('Fetching latest prices from Porkbun (first run / cache expired, ~15s)…');
  const fresh = await fetchPriceMap();
  if (fresh) {
    await writeCache(fresh);
    return fresh;
  }

  // Fetch failed — prefer a stale cache over nothing, else empty (all n/a).
  if (cached) {
    console.error('Could not refresh prices; using cached values.');
    return cached.prices;
  }
  return {};
}

// Returns the parsed { tld: price } map, or null on any failure.
async function fetchPriceMap() {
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
    const price = Number(info?.registration); // first-year registration price
    // Reject 0/blank/NaN: no real registration is free, so treat those as "no price known".
    if (Number.isFinite(price) && price > 0) map[tld] = price;
  }
  return map;
}

async function readCache() {
  try {
    const obj = JSON.parse(await readFile(CACHE_FILE, 'utf8'));
    if (obj && typeof obj.fetchedAt === 'number' && obj.prices) return obj;
  } catch {
    // missing / unreadable / malformed cache — treat as no cache
  }
  return null;
}

async function writeCache(prices) {
  try {
    await mkdir(CACHE_DIR, { recursive: true });
    await writeFile(CACHE_FILE, JSON.stringify({ fetchedAt: Date.now(), prices }));
  } catch {
    // a cache-write failure is non-fatal — we still return the fresh prices
  }
}
