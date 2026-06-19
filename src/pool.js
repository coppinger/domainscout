// Fixed-concurrency async worker pool, dependency-free.
//
// Spawns min(concurrency, items.length) persistent workers that drain a shared
// cursor, keeping the pool saturated (better than chunking, which stalls on the
// slowest item per chunk). The `i = next++` claim is safe because JS is
// single-threaded between awaits — no lock needed.
//
// IMPORTANT: worker() must never reject. Callers map failures to a result
// object so Promise.all never short-circuits and every item gets a slot in the
// returned array (index-aligned with `items`).
export async function pool(items, concurrency, worker) {
  const results = new Array(items.length);
  let next = 0;

  async function run() {
    while (next < items.length) {
      const i = next++; // claim an index atomically (single-threaded JS)
      results[i] = await worker(items[i], i);
    }
  }

  const n = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: n }, run));
  return results;
}
