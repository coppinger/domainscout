#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFile } from 'node:fs/promises';

import { pool } from '../src/pool.js';
import { checkAvailability } from '../src/rdap.js';
import { loadPriceMap } from '../src/price.js';
import { renderTable, toJson } from '../src/render.js';
import { loadKey, runSetup } from '../src/config.js';

const POOL_SIZE = 8; // fixed concurrency — fast while spreading load across registries
const __dirname = dirname(fileURLToPath(import.meta.url));
const TLDS_PATH = join(__dirname, '..', 'data', 'tlds.json');

// Porkbun's pricing/get is keyless, so no key is required to run. Flip this
// (and wire the key into loadPriceMap) if a keyed price provider is ever added;
// the setup command + DOMAINSCOUT_API_KEY mechanism already exists for that.
const PROVIDER_NEEDS_KEY = false;

function usage() {
  console.error(`Usage: domainscout <name> [--json]
       domainscout setup

  <name>   project-name candidate to check across extensions (no dots)
  --json   machine-readable output`);
}

async function loadTlds() {
  // { tld: rdapBaseUrl | null }. A null base means "no RDAP server bundled" ->
  // availability is reported as 'unsupported' rather than guessed.
  return JSON.parse(await readFile(TLDS_PATH, 'utf8'));
}

async function main() {
  const argv = process.argv.slice(2);

  // Reserved subcommand; dispatched before the main parse since it takes no name.
  if (argv[0] === 'setup') {
    await runSetup();
    return;
  }

  let values, positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: argv,
      options: { json: { type: 'boolean', default: false } },
      allowPositionals: true,
    }));
  } catch (err) {
    console.error(err.message);
    usage();
    process.exit(2);
  }

  const name = positionals[0];
  if (!name) {
    usage();
    process.exit(2);
  }
  if (name.includes('.')) {
    console.error('Provide just the name without an extension, e.g. "myidea" not "myidea.com".');
    process.exit(2);
  }
  const normalized = name.toLowerCase();

  // Provider-conditional key gate. Keyless Porkbun never blocks; the read still
  // honors the env-var/config mechanism so a keyed provider would Just Work.
  const apiKey = await loadKey();
  if (PROVIDER_NEEDS_KEY && !apiKey) {
    console.error('No API key found. Run: domainscout setup');
    process.exit(1);
  }

  const tldMap = await loadTlds();
  const tlds = Object.keys(tldMap);

  // Availability (RDAP, per-TLD pool) and price (one bulk fetch) are independent,
  // so run them concurrently and wait for both — wall time is the slower of the
  // two, not their sum. The worker NEVER throws (it always returns a result), so
  // the pool can't stall, and loadPriceMap never rejects.
  const [availability, priceMap] = await Promise.all([
    pool(tlds, POOL_SIZE, async (tld) => {
      const base = tldMap[tld];
      // No bundled RDAP base -> can't check availability (never guess taken/available).
      if (!base) return { tld, availability: 'unsupported' };
      return { tld, availability: await checkAvailability(normalized, tld, base) };
    }),
    loadPriceMap(),
  ]);

  // Merge the two independent results into one row per TLD.
  const rows = availability.map(({ tld, availability: a }) => {
    const price = priceMap[tld] ?? null;
    let status = a; // 'available' | 'taken' | 'error' | 'unsupported'
    if (a === 'available' && price == null) status = 'no-price'; // available but unpriced
    return { tld, status, price };
  });

  console.log(values.json ? toJson(normalized, rows) : renderTable(normalized, rows));
}

main().catch((err) => {
  console.error(err?.message ?? err);
  process.exit(1);
});
