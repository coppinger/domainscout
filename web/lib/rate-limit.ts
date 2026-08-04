import "server-only";

/**
 * A sliding-window limiter held in module memory.
 *
 * Deliberately per-instance, and therefore leaky: a client that lands on a
 * fresh serverless instance gets a fresh budget. That's the accepted trade —
 * it stops a naive script hammering registry APIs in our name, which is the
 * actual risk here, without adding a Redis dependency for a tool with a
 * handful of users. Vercel's firewall is the upgrade path if it ever matters.
 */

const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 10; // a sweep is ~35 outbound lookups, so this is generous
const MAX_KEYS = 10_000; // hard ceiling so the map can't grow without bound

const hits = new Map<string, number[]>();

export type RateLimitResult = {
  ok: boolean;
  retryAfter: number; // seconds until the next request would be allowed
};

export function rateLimit(key: string): RateLimitResult {
  const now = Date.now();
  const cutoff = now - WINDOW_MS;

  // Prune expired entries on write so stale keys can't accumulate forever.
  if (hits.size > MAX_KEYS) {
    for (const [k, times] of hits) {
      if (times.every((t) => t <= cutoff)) hits.delete(k);
    }
  }

  const recent = (hits.get(key) ?? []).filter((t) => t > cutoff);

  if (recent.length >= MAX_PER_WINDOW) {
    hits.set(key, recent);
    const oldest = recent[0];
    return { ok: false, retryAfter: Math.max(1, Math.ceil((oldest + WINDOW_MS - now) / 1000)) };
  }

  recent.push(now);
  hits.set(key, recent);
  return { ok: true, retryAfter: 0 };
}

// Vercel puts the real client IP first in x-forwarded-for; the rest of the chain
// is proxy hops. Fall back to a shared bucket rather than failing open per-request.
export function clientKey(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return headers.get("x-real-ip")?.trim() || "unknown";
}
