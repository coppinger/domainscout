#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFile } from 'node:fs/promises';

import { sweep, mergeRows } from '../src/scout.js';
import { loadPriceMap } from '../src/price.js';
import { renderTable, toJson } from '../src/render.js';
import { loadKey, loadFastlyKey, runSetup, loadConfig, resolveEffectiveTlds, resolveTldBase, resolveOutputDefaults } from '../src/config.js';
import { runConfigMenu } from '../src/config-menu.js';
import { runAdd } from '../src/add-tld.js';
import { parseQuery } from '../src/query.js';
import { readEnv } from '../src/env.js';

const POOL_SIZE = 8; // fixed concurrency — fast while spreading load across registries
const __dirname = dirname(fileURLToPath(import.meta.url));
const TLDS_PATH = join(__dirname, '..', 'data', 'tlds.json');
const WHOIS_PATH = join(__dirname, '..', 'data', 'whois.json');

// Porkbun's pricing/get is keyless, so no key is required to run. Flip this
// (and wire the key into loadPriceMap) if a keyed price provider is ever added;
// the setup command + SPELUNK_API_KEY mechanism already exists for that.
const PROVIDER_NEEDS_KEY = false;

function usage() {
  console.error(`Usage: spelunk <name>[.tld] [--json|--no-json] [--color|--no-color]
       spelunk add <tld> [rdapBaseUrl]
       spelunk setup
       spelunk config

  <name>       project-name candidate to check across every enabled extension
  <name>.<tld> check that ONE extension only, e.g. "myidea.com" (always shown,
               even when taken — and even if that TLD is disabled in config)
  --json       machine-readable output (overrides the configured default)
  --no-json    force the table even when JSON is the configured default
  --color      colorize the table (overrides config)
  --no-color   plain table (overrides config)
  add          add a custom TLD; omit the URL to let Claude find the RDAP server
  setup        store an API key (dormant; Porkbun pricing is keyless)
  config       interactive menu: TLD set, output defaults, behind-the-scenes view

  Installed as both "spelunk" and "sp" — the two are interchangeable.

  Availability uses RDAP, then WHOIS for TLDs without an RDAP server. Set
  SPELUNK_FASTLY_KEY (a Fastly Domain Research API token) to add a universal
  backstop for registries WHOIS can't resolve (e.g. .es/.eu/.it).`);
}

async function loadTlds() {
  // { tld: rdapBaseUrl | null }. A null base means "no RDAP server bundled" ->
  // availability is reported as 'unsupported' rather than guessed.
  return JSON.parse(await readFile(TLDS_PATH, 'utf8'));
}

async function loadWhois() {
  // { tld: whoisServer }. Generated alongside tlds.json; absent TLDs fall back
  // to a live IANA referral at runtime. Fail-soft to {} — WHOIS is a refinement,
  // never a hard dependency of a run.
  try {
    return JSON.parse(await readFile(WHOIS_PATH, 'utf8'));
  } catch {
    return {};
  }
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
  if (argv[0] === 'add') {
    // Non-interactive: add (and AI-discover) a custom TLD. bin/ owns TLDS_PATH,
    // so pass the bundled map in to skip discovery for already-checked TLDs.
    await runAdd(argv.slice(1), { bundledTlds: await loadTlds() });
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

  if (!positionals[0]) {
    usage();
    process.exit(2);
  }
  // "myidea" -> sweep every effective TLD; "myidea.com" -> that one extension.
  const query = parseQuery(positionals[0]);
  if (!query.ok) {
    console.error(query.message);
    process.exit(2);
  }
  const normalized = query.name;
  const onlyTld = query.tld; // string | null

  // Provider-conditional key gate. Keyless Porkbun never blocks; the read still
  // honors the env-var/config mechanism so a keyed provider would Just Work.
  const config = await loadConfig();
  const apiKey = await loadKey();
  if (PROVIDER_NEEDS_KEY && !apiKey) {
    console.error('No API key found. Run: spelunk setup');
    process.exit(1);
  }

  // Effective TLD set. Sweep mode = the bundled map with the user's override
  // layer applied (disabled removed, custom added); bundled data/tlds.json is
  // never mutated. Single-TLD mode narrows the run to exactly the requested
  // extension — resolveTldBase keeps the custom-over-bundled precedence but
  // ignores the disabled list (an explicit ask beats a default-sweep opt-out),
  // and an unknown TLD resolves to a null base, i.e. the ordinary
  // WHOIS-primary/backstop path rather than an error.
  const bundled = await loadTlds();
  let tldMap;
  let single = null;
  if (onlyTld) {
    single = resolveTldBase(bundled, config.tldOverrides, onlyTld);
    tldMap = { [onlyTld]: single.base };
  } else {
    tldMap = resolveEffectiveTlds(bundled, config.tldOverrides);
  }
  const tlds = Object.keys(tldMap);
  if (tlds.length === 0) {
    console.error('All TLDs are disabled — run `spelunk config` to enable some.');
    process.exit(2);
  }

  // Transparency: say when we're checking something the config had switched off,
  // rather than silently honoring or silently ignoring the disable. stderr keeps
  // stdout clean for `--json` consumers.
  if (single?.disabled) {
    console.error(`Note: .${onlyTld} is disabled in your config — checking it anyway because you asked for it.`);
  }

  // WHOIS cross-check: RDAP's 404 ('available') cannot see reserved/premium
  // names (they have no registration record), so we confirm 'available' verdicts
  // against WHOIS, which only ever refines them downward (-> reserved/taken) on a
  // confident signal. Opt out with SPELUNK_NO_WHOIS for a pure-RDAP run.
  const noWhois = Boolean(readEnv('NO_WHOIS'));
  const whoisMap = noWhois ? {} : await loadWhois();
  const fastlyKey = await loadFastlyKey();

  // Availability (the RDAP/WHOIS/Fastly cascade, per-TLD pool) and price (one
  // bulk fetch) are independent, so run them concurrently and wait for both —
  // wall time is the slower of the two, not their sum. sweep() never rejects
  // (every path returns a verdict) and loadPriceMap never rejects, so neither
  // half can take the run down. The cascade itself lives in src/scout.js, shared
  // with the web app.
  const [availability, priceMap] = await Promise.all([
    sweep(normalized, tldMap, { whoisMap, noWhois, fastlyKey, concurrency: POOL_SIZE }),
    loadPriceMap(),
  ]);

  const rows = mergeRows(availability, priceMap);

  // Output: explicit CLI flags beat the configured defaults per run. Color is
  // additionally force-disabled when stdout isn't a TTY so piped output stays clean.
  const od = resolveOutputDefaults(config);
  const useJson =
    values.json === true ? true : values['no-json'] === true ? false : od.json;
  const useColor =
    (values.color === true ? true : values['no-color'] === true ? false : od.color) &&
    Boolean(process.stdout.isTTY);

  // Asking for one extension means asking for its verdict whatever it is, so the
  // hide-toggles (which exist to keep a 30-TLD sweep readable) are overridden —
  // otherwise `spelunk google.com` would print "no available extensions".
  const out = useJson
    ? toJson(normalized, rows)
    : renderTable(normalized, rows, {
        showTaken: single ? true : od.showTaken,
        showError: single ? true : od.showError,
        showUnsupported: single ? true : od.showUnsupported,
        color: useColor,
      });
  console.log(out);

  // An unknown extension that no source could resolve is the one case worth a
  // pointer: adding it stores a verified RDAP base for next time.
  if (single && !single.known && rows[0]?.status === 'unsupported') {
    console.error(`\n.${onlyTld} isn't in the bundled TLD set and no source could resolve it.`);
    console.error(`Add it (Claude finds + verifies the RDAP server) with:  spelunk add ${onlyTld}`);
  }
}

main().catch((err) => {
  console.error(err?.message ?? err);
  process.exit(1);
});
