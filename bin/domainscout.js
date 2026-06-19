#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFile } from 'node:fs/promises';

import { pool } from '../src/pool.js';
import { checkAvailability } from '../src/rdap.js';
import { loadPriceMap } from '../src/price.js';
import { renderTable, toJson } from '../src/render.js';
import { loadKey, runSetup, loadConfig, resolveEffectiveTlds, resolveOutputDefaults } from '../src/config.js';
import { runConfigMenu } from '../src/config-menu.js';

const POOL_SIZE = 8; // fixed concurrency — fast while spreading load across registries
const __dirname = dirname(fileURLToPath(import.meta.url));
const TLDS_PATH = join(__dirname, '..', 'data', 'tlds.json');

// Porkbun's pricing/get is keyless, so no key is required to run. Flip this
// (and wire the key into loadPriceMap) if a keyed price provider is ever added;
// the setup command + DOMAINSCOUT_API_KEY mechanism already exists for that.
const PROVIDER_NEEDS_KEY = false;

function usage() {
  console.error(`Usage: domainscout <name> [--json|--no-json] [--color|--no-color]
       domainscout setup
       domainscout config

  <name>       project-name candidate to check across extensions (no dots)
  --json       machine-readable output (overrides the configured default)
  --no-json    force the table even when JSON is the configured default
  --color      colorize the table (overrides config)
  --no-color   plain table (overrides config)
  setup        store an API key (dormant; Porkbun pricing is keyless)
  config       interactive menu: TLD set, output defaults, behind-the-scenes view`);
}

async function loadTlds() {
  // { tld: rdapBaseUrl | null }. A null base means "no RDAP server bundled" ->
  // availability is reported as 'unsupported' rather than guessed.
  return JSON.parse(await readFile(TLDS_PATH, 'utf8'));
}

async function main() {
  const argv = process.argv.slice(2);

  // Reserved subcommands; dispatched before the main parse since they take no name.
  if (argv[0] === 'setup') {
    await runSetup();
    return;
  }
  if (argv[0] === 'config') {
    // bin/ owns TLDS_PATH; pass the bundled map in so config code stays path-agnostic.
    await runConfigMenu({ bundledTlds: await loadTlds() });
    return;
  }

  let values, positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: argv,
      // No defaults: an absent boolean flag is `undefined`, so a per-run flag is
      // distinguishable from the configured default it overrides.
      options: {
        json: { type: 'boolean' },
        'no-json': { type: 'boolean' },
        color: { type: 'boolean' },
        'no-color': { type: 'boolean' },
      },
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
  const config = await loadConfig();
  const apiKey = await loadKey();
  if (PROVIDER_NEEDS_KEY && !apiKey) {
    console.error('No API key found. Run: domainscout setup');
    process.exit(1);
  }

  // Effective TLD set = bundled map with the user's override layer applied
  // (disabled removed, custom added). Bundled data/tlds.json is never mutated.
  const tldMap = resolveEffectiveTlds(await loadTlds(), config.tldOverrides);
  const tlds = Object.keys(tldMap);
  if (tlds.length === 0) {
    console.error('All TLDs are disabled — run `domainscout config` to enable some.');
    process.exit(2);
  }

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

  // Output: explicit CLI flags beat the configured defaults per run. Color is
  // additionally force-disabled when stdout isn't a TTY so piped output stays clean.
  const od = resolveOutputDefaults(config);
  const useJson =
    values.json === true ? true : values['no-json'] === true ? false : od.json;
  const useColor =
    (values.color === true ? true : values['no-color'] === true ? false : od.color) &&
    Boolean(process.stdout.isTTY);

  const out = useJson
    ? toJson(normalized, rows)
    : renderTable(normalized, rows, {
        showTaken: od.showTaken,
        showError: od.showError,
        showUnsupported: od.showUnsupported,
        color: useColor,
      });
  console.log(out);
}

main().catch((err) => {
  console.error(err?.message ?? err);
  process.exit(1);
});
