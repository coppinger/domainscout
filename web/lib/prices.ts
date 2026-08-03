import "server-only";
import { loadPriceMap } from "./domainscout";

/**
 * Porkbun's bulk pricing endpoint is keyless and correct but slow (~15s), so the
 * CLI caches it to ~/.cache. Serverless has no persistent disk, so we cache in
 * module memory instead — it survives for the life of a warm instance, and a
 * cold start costs one extra fetch.
 *
 * That cold cost is why prices stream as their own SSE event: availability rows
 * are already on screen while this resolves.
 */

const TTL_MS = 24 * 60 * 60 * 1000; // prices change slowly; matches the CLI

type Prices = Record<string, number>;
type Entry = { fetchedAt: number; prices: Prices };

let entry: Entry | null = null;
// Concurrent cold requests must share one fetch rather than each firing their
// own 15s request at Porkbun.
let inflight: Promise<Prices> | null = null;

const memoryCache = {
  async read() {
    return entry;
  },
  async write(prices: Prices) {
    entry = { fetchedAt: Date.now(), prices };
  },
};

export function getPrices(): Promise<Prices> {
  if (entry && Date.now() - entry.fetchedAt < TTL_MS) {
    return Promise.resolve(entry.prices);
  }
  if (inflight) return inflight;

  // loadPriceMap never rejects — it falls back to a stale cache, then {} — so a
  // price failure degrades every row to "price unknown" rather than failing the
  // search. Notices go to the server log, not stdout.
  inflight = loadPriceMap({ cache: memoryCache, log: console.warn })
    .finally(() => {
      inflight = null;
    });

  return inflight;
}
