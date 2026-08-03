import { pool } from './pool.js';
import { checkAvailability } from './rdap.js';
import { verifyAvailable, classifyAvailability } from './whois.js';
import { backfill } from './fastly.js';
import { deriveStatus } from './render.js';

// The availability half of a run, extracted from bin/ so the CLI and the web
// app share one implementation of the source cascade rather than two that drift.
//
// This module deliberately knows NOTHING about price: prices come from one bulk
// fetch that can take ~15s cold, and coupling the two would make every
// availability verdict wait on it. Callers run the two concurrently and merge
// with mergeRows() — which is exactly what bin/ did inline before.

export const DEFAULT_CONCURRENCY = 8; // fast while spreading load across registries

// Per-TLD source cascade. Each layer emits a verdict ONLY on a confident signal;
// ambiguity or failure becomes 'unsupported'/'error', never a guess.
//   1. RDAP        — when a base exists; an 'available' is WHOIS-refined down.
//   2. WHOIS-primary — when there's no RDAP base, classify WHOIS outright
//                      (free->available / registered->taken / reserved), else
//                      'unsupported'. The Fastly backstop fills what's left.
//
// Never throws: every path returns a status string.
export async function checkOne(name, tld, base, {
  whoisMap = {}, noWhois = false, fetchImpl, whoisOpts = {},
} = {}) {
  if (base) {
    const availability = await checkAvailability(name, tld, base, { fetchImpl });
    // Only an RDAP 'available' needs the WHOIS reserved/premium cross-check:
    // RDAP can't see reserved names (they have no registration record, so the
    // query 404s exactly like a free name).
    if (availability === 'available' && !noWhois) {
      return verifyAvailable(name, tld, whoisMap, whoisOpts);
    }
    return availability;
  }
  // No RDAP base: use WHOIS as the primary signal (opt-out -> 'unsupported').
  return noWhois ? 'unsupported' : classifyAvailability(name, tld, whoisMap, whoisOpts);
}

// Fan checkOne over a { tld: rdapBase|null } map, then apply the Fastly backstop.
// Returns [{ tld, availability }] index-aligned with Object.keys(tldMap).
//
// onAvailability(row) fires as each verdict lands — and again for any row the
// backfill later changes — so a caller can stream results instead of waiting for
// the slowest registry. It is called with the same row objects that are returned.
export async function sweep(name, tldMap, {
  whoisMap = {},
  noWhois = false,
  fastlyKey = null,
  concurrency = DEFAULT_CONCURRENCY,
  onAvailability = null,
  fetchImpl,
  whoisOpts = {},
} = {}) {
  const tlds = Object.keys(tldMap);
  const opts = { whoisMap, noWhois, fetchImpl, whoisOpts };

  // The worker must NEVER reject: pool() relies on that so Promise.all can't
  // short-circuit and every TLD keeps its index-aligned slot.
  const availability = await pool(tlds, concurrency, async (tld) => {
    const row = { tld, availability: await checkOne(name, tld, tldMap[tld], opts) };
    if (onAvailability) {
      // A throwing callback is the caller's bug, not a reason to lose a TLD.
      try { onAvailability(row); } catch { /* ignore */ }
    }
    return row;
  });

  // Fastly backstop (keyed): resolve anything the keyless layers left as
  // 'unsupported'/'error'. Fill-only and fail-soft; a no-op without a key.
  // backfill mutates in place and doesn't report what it touched, so diff
  // against a snapshot to re-emit only the rows that actually changed.
  const before = onAvailability ? availability.map((r) => r.availability) : null;
  await backfill(availability, name, fastlyKey, { concurrency, ...(fetchImpl ? { fetchImpl } : {}) });
  if (onAvailability) {
    availability.forEach((row, i) => {
      if (row.availability !== before[i]) {
        try { onAvailability(row); } catch { /* ignore */ }
      }
    });
  }

  return availability;
}

// Merge the two independent halves into one row per TLD. deriveStatus owns the
// single derived status (available + no price -> no-price); reserved/taken/
// error/unsupported pass through untouched.
export function mergeRows(availability, priceMap = {}) {
  return availability.map(({ tld, availability: a }) => {
    const price = priceMap[tld] ?? null;
    return { tld, status: deriveStatus(a, price), price };
  });
}
