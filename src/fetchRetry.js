// Single home for the retry-once-then-skip + per-attempt timeout policy shared
// by the RDAP and price lookups. `tries: 2` means one retry. Each attempt gets
// its own AbortSignal.timeout (Node 26, stable).
//
// Note: global fetch does NOT throw on HTTP error statuses (404/429/5xx) — those
// resolve normally and callers branch on response.status. Only network errors
// and timeouts (TimeoutError / AbortError) throw, which is what we retry on; if
// every attempt throws, the final error propagates for the caller to catch.
export async function fetchWithRetry(url, { tries = 2, ms = 6000, init = {}, fetchImpl = fetch } = {}) {
  let lastErr;
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(ms) });
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}
