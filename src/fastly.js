import { fetchWithRetry } from './fetchRetry.js';
import { pool } from './pool.js';

// Keyed UNIVERSAL availability backstop — Fastly's Domain Research API (the
// successor to the now-deprecated Domainr API; Fastly acquired Domainr). RDAP
// only covers TLDs that implement it and WHOIS-primary only resolves registries
// whose responses we can confidently classify; Fastly fills the remaining gaps
// with a single source that knows every TLD — including the premium / reserved /
// for-sale nuances a bare RDAP 404 cannot express.
//
// It is consulted ONLY for TLDs the keyless layers left as 'unsupported'/'error'
// (see bin/), and it NEVER overrides a confident RDAP/WHOIS verdict. Like every
// other source here it is fail-soft: any network/parse/credential failure yields
// 'unsupported' (no signal) so the run degrades to the keyless answer rather than
// crashing — preserving "a failure NEVER reads as taken".
//
// Unlike the old Domainr /v2/status (comma-separated batch), Fastly's
// /tools/status takes ONE domain per request, so bin/ fans these out through its
// existing pool. The `status` field is the same space-delimited token string
// Domainr used, so the mapping below is unchanged from that integration.

const BASE = 'https://api.fastly.com';
const STATUS_PATH = '/domain-management/v1/tools/status';
const FETCH_TIMEOUT_MS = 10_000;

// Map Fastly/Domainr space-separated status tokens to our availability
// vocabulary. CONSERVATIVE, mirroring the project invariant: only a clear
// positive token wins; anything ambiguous (undelegated-only, marketed
// aftermarket, unknown, disallowed) returns 'unsupported' so we never
// manufacture a wrong verdict.
//   active            -> taken      (registered)
//   reserved          -> reserved
//   inactive          -> available  (registrable now)
//   premium / priced  -> available  (registry-premium, still registrable)
//   anything else     -> unsupported
export function mapFastlyStatus(statusStr) {
  const toks = new Set(String(statusStr ?? '').toLowerCase().split(/\s+/).filter(Boolean));
  if (toks.has('active')) return 'taken';
  if (toks.has('reserved')) return 'reserved';
  if (toks.has('inactive')) return 'available';
  if (toks.has('premium') || toks.has('priced')) return 'available';
  return 'unsupported';
}

// Query Fastly for ONE domain. Returns an availability
// (available|taken|reserved|unsupported), or 'unsupported' on ANY failure or
// when no key is configured. Never throws.
export async function fastlyDomainStatus(domain, key, { ms = FETCH_TIMEOUT_MS, fetchImpl } = {}) {
  if (!key || !domain) return 'unsupported';
  let data;
  try {
    const res = await fetchWithRetry(`${BASE}${STATUS_PATH}?domain=${encodeURIComponent(domain)}`, {
      ms,
      ...(fetchImpl ? { fetchImpl } : {}),
      init: {
        headers: {
          Accept: 'application/json',
          'Fastly-Key': key,
        },
      },
    });
    if (res.status !== 200) return 'unsupported';
    data = await res.json();
  } catch {
    return 'unsupported';
  }
  return mapFastlyStatus(data?.status);
}

// Gap-fill the keyless verdicts with Fastly, mutating `rows` in place (each row
// is `{ tld, availability }`). This owns the backstop's cascade policy so it
// lives next to its source rather than in the orchestrator:
//   • a "gap" is a row the keyless layers left as 'unsupported'/'error';
//   • FILL-ONLY — a confident RDAP/WHOIS verdict is never queried or overwritten,
//     and a Fastly no-signal ('unsupported') leaves the gap as-is.
// No-op (and zero requests) without a key. Returns the same `rows` array.
export async function backfill(rows, name, key, { concurrency = 8, ...statusOpts } = {}) {
  if (!key) return rows;
  const gaps = rows.filter((r) => r.availability === 'unsupported' || r.availability === 'error');
  await pool(gaps, concurrency, async (r) => {
    const v = await fastlyDomainStatus(`${name}.${r.tld}`, key, statusOpts);
    if (v !== 'unsupported') r.availability = v;
  });
  return rows;
}
