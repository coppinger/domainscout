#!/usr/bin/env node
/**
 * Audit the seeded TLD registry: find rows that contradict themselves, rows the
 * dashboard presents misleadingly, and rows where we simply have no source.
 *
 *   node --env-file=.env.local scripts/audit-tlds.mjs           # human summary
 *   node --env-file=.env.local scripts/audit-tlds.mjs --json    # findings to stdout
 *   node --env-file=.env.local scripts/audit-tlds.mjs --strict  # exit 1 on any error-severity finding
 *
 * WHY THIS EXISTS, and why it is deliberately dumb.
 *
 * Enrichment without an objective function is just churn: a model proposes a
 * value, nothing measures whether the table got better, and the next run
 * proposes something else. This script is that measurement. It is the gate an
 * autonomous fixer closes against, so it must be reproducible and opinion-free —
 * every check below is a query over data we already hold, plus ONE network call
 * (the IANA RDAP bootstrap) whose absence is reported as `skipped`, never as
 * zero findings. A network blip that silently reads as "clean" would make the
 * whole loop worthless, which is the same reason src/ never lets a failure read
 * as `taken`.
 *
 * Severities are a workflow, not a mood:
 *   error — the row contradicts itself or contradicts an authoritative source.
 *           Fixable by correcting a derivation; needs no new data.
 *   warn  — the data is right but the dashboard reads wrong because of it.
 *   info  — we have no source. This is the enrichment backlog, and the only
 *           tier where a new provider (or an AI-proposed, machine-verified
 *           claim) is the answer.
 *
 * Reads Postgres rather than data/tld-registry.json on purpose: the database is
 * what /tld-list actually serves, so it is the thing whose correctness matters.
 * Read-only — this script never writes to the `tld` table.
 */
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { neon } from '@neondatabase/serverless';

// Shared with build-tlds.js and the runtime discovery path, so "what does IANA
// say this TLD's RDAP server is" has exactly one implementation.
import { bootstrapBase } from '../../src/rdap-verify.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_FILE = join(HERE, '..', 'data', 'tld-audit.json');
const BOOTSTRAP_URL = 'https://data.iana.org/rdap/dns.json';

const asJson = process.argv.includes('--json');
const strict = process.argv.includes('--strict');

/**
 * A renewal this much higher than the first year is a promotional registration
 * price. Three is low enough to catch the pattern and high enough to skip the
 * ordinary few-dollars-off first year.
 */
const PROMO_RATIO = 3;

/** Prices move; IANA delegations barely do. Hence two very different windows. */
const STALE_SEED_DAYS = 14;
const STALE_HARVEST_DAYS = 90;

/** Rows shown inline in the human summary. The JSON always carries every TLD. */
const SAMPLE = 8;

// ---------------------------------------------------------------- checks

/**
 * Each check gets `{ rows, meta, bootstrap }` and returns an array of flagged
 * rows — already shaped with the columns that make the finding legible, so a
 * consumer never has to go back to the database to understand it. A check that
 * cannot run returns `{ skipped: '<reason>' }`; it must never return [].
 *
 * `fix` is the handoff: it names the source or derivation that would resolve the
 * finding, which is what an enrichment step (human or agent) acts on.
 */
const CHECKS = [
  // ---- error: the row disagrees with itself or with an authority -----------
  {
    id: 'brand-flag-vs-retail',
    severity: 'error',
    title: 'Flagged as a brand TLD yet sold at retail',
    why:
      'brand_name_match is true while Porkbun quotes a public registration price. ' +
      'Anyone can buy these, so they are not .brand TLDs — the heuristic is firing on ' +
      'registries named after their own generic word (.xyz is "XYZ.COM LLC").',
    fix:
      'Replace brand_name_match with ICANN Specification 13 membership, which is ' +
      'contractual, published, and an exact set test rather than a string heuristic.',
    run: ({ rows }) =>
      rows
        .filter((r) => r.brand_name_match && r.has_retail_price)
        .map((r) => ({ tld: r.tld, manager: r.manager, price: r.price_registration })),
  },
  {
    id: 'unassigned-but-priced',
    severity: 'error',
    title: 'Not delegated by IANA yet quoted a retail price',
    why:
      'iana_delegated is false (IANA lists the manager as "Not assigned") but a ' +
      'registrar quotes a registration price. One of the two sources is stale — a ' +
      'name cannot be sold under a TLD that is not in the root zone.',
    fix: 'Re-run tlds:harvest to refresh the delegation, then re-seed to refresh prices.',
    run: ({ rows }) =>
      rows
        .filter((r) => !r.iana_delegated && r.has_retail_price)
        .map((r) => ({ tld: r.tld, manager: r.manager, price: r.price_registration })),
  },
  {
    id: 'unassigned-but-has-servers',
    severity: 'error',
    title: 'Not delegated by IANA yet publishes registry infrastructure',
    why:
      'IANA lists no manager, but the delegation page still carries an RDAP server, ' +
      'WHOIS server or registration URL. Either the withdrawal is recent and the page ' +
      'is inconsistent, or parseIndex() and parseDetail() disagree about the same TLD.',
    fix: 'Re-harvest the delegation page for these TLDs (--force) and compare the two parses.',
    run: ({ rows }) =>
      rows
        .filter((r) => !r.iana_delegated && (r.rdap_server || r.whois_server || r.registry_url))
        .map((r) => ({
          tld: r.tld,
          rdap_server: r.rdap_server,
          whois_server: r.whois_server,
          registry_url: r.registry_url,
        })),
  },
  {
    id: 'rdap-harvest-miss',
    severity: 'error',
    title: 'IANA bootstrap publishes an RDAP base we do not hold',
    why:
      'data.iana.org/rdap/dns.json — the authoritative RDAP registry — lists a base ' +
      'URL for this TLD, but our row has rdap_server null. That is provably a harvest ' +
      'miss rather than an upstream absence: the delegation page and the bootstrap ' +
      'disagree, and the bootstrap wins.',
    fix:
      'Backfill rdap_server from the bootstrap during harvest, so the delegation-page ' +
      'regex is a fallback rather than the only source.',
    run: ({ rows, bootstrap }) => {
      if (!bootstrap) return { skipped: `could not fetch ${BOOTSTRAP_URL}` };
      return rows
        .filter((r) => !r.rdap_server && bootstrapBase(bootstrap, r.tld))
        .map((r) => ({ tld: r.tld, bootstrap_rdap: bootstrapBase(bootstrap, r.tld) }));
    },
  },
  {
    id: 'cc-missing-country',
    severity: 'error',
    title: 'Country-code TLD with no country mapped',
    why:
      'type is country-code but country_code is null, so the row is invisible to the ' +
      'country and region facets. Usually an IDN ccTLD whose delegation page did not ' +
      'yield the "designated for two-letter country code XX" line.',
    fix: 'Extend countryCodeFor() in seed-tlds.mjs, or re-harvest the delegation page.',
    run: ({ rows }) =>
      rows
        .filter((r) => r.type === 'country-code' && !r.country_code)
        .map((r) => ({ tld: r.tld, unicode_name: r.unicode_name, manager: r.manager })),
  },
  {
    id: 'country-without-region',
    severity: 'error',
    title: 'Country mapped but no region',
    why:
      'country_code is set and REGION_BY_CC has no entry for it, so the row drops out ' +
      'of the region facet. The inline UN M49 table in seed-tlds.mjs is missing a code.',
    fix: 'Add the code to the REGIONS map in seed-tlds.mjs.',
    run: ({ rows }) =>
      rows
        .filter((r) => r.country_code && !r.region)
        .map((r) => ({ tld: r.tld, country_code: r.country_code, country_name: r.country_name })),
  },

  // ---- warn: correct data, misleading presentation ------------------------
  {
    id: 'promotional-first-year',
    severity: 'warn',
    title: 'First-year price is promotional',
    why:
      `Renewal is more than ${PROMO_RATIO}x registration, but the table shows the ` +
      'registration price as if it were the price. A $1.54 first year renewing at $30 ' +
      'reads as one of the cheapest TLDs available.',
    fix:
      'Surface renewal alongside registration in the price column, or sort on renewal — ' +
      'the recurring cost is the one that decides a purchase.',
    run: ({ rows }) =>
      rows
        .filter(
          (r) =>
            r.price_registration != null &&
            r.price_renewal != null &&
            r.price_renewal > r.price_registration * PROMO_RATIO,
        )
        .sort((a, b) => b.price_renewal / b.price_registration - a.price_renewal / a.price_registration)
        .map((r) => ({
          tld: r.tld,
          registration: r.price_registration,
          renewal: r.price_renewal,
          multiple: Number((r.price_renewal / r.price_registration).toFixed(1)),
        })),
  },
  {
    id: 'registration-without-renewal',
    severity: 'warn',
    title: 'Registration price with no renewal price',
    why:
      'The recurring cost is unknown, so this row cannot be checked by ' +
      'promotional-first-year and may be a promo we are presenting as a flat price.',
    fix: 'Fall back to a second price source for the renewal figure.',
    run: ({ rows }) =>
      rows
        .filter((r) => r.price_registration != null && r.price_renewal == null)
        .map((r) => ({ tld: r.tld, registration: r.price_registration })),
  },
  {
    id: 'registry-url-not-normalized',
    severity: 'warn',
    title: 'Registration URL is not in normal form',
    why:
      'registry_url does not start with a lowercase http:// or https:// scheme — IANA ' +
      'reproduces whatever the registry submitted (.tc is "HTTPS://WWW.NIC.TC"). It ' +
      'renders as typed and breaks any exact-match comparison.',
    fix: 'Lowercase the scheme and host in harvest-tlds.mjs, leaving the path untouched.',
    run: ({ rows }) =>
      rows
        .filter((r) => r.registry_url && !/^https?:\/\/[a-z0-9]/.test(r.registry_url))
        .map((r) => ({ tld: r.tld, registry_url: r.registry_url })),
  },
  {
    id: 'stale-registry',
    severity: 'warn',
    title: 'Registry data is stale',
    why:
      `Prices are re-fetched by tlds:seed and go stale within days; delegations change ` +
      `slowly. Flagged when the seed is over ${STALE_SEED_DAYS} days old or the harvest ` +
      `over ${STALE_HARVEST_DAYS}.`,
    fix: 'Run tlds:seed for prices; tlds:harvest --force for delegations.',
    run: ({ meta }) => {
      if (!meta) return { skipped: 'registry_meta is empty — has tlds:seed ever run?' };
      const out = [];
      const age = (d) => (d ? Math.floor((Date.now() - Date.parse(d)) / 86_400_000) : null);
      const seed = age(meta.seededAt);
      const harvest = age(meta.harvestedAt);
      if (seed == null || seed > STALE_SEED_DAYS)
        out.push({ what: 'seed', at: meta.seededAt, days_old: seed });
      if (harvest == null || harvest > STALE_HARVEST_DAYS)
        out.push({ what: 'harvest', at: meta.harvestedAt, days_old: harvest });
      return out;
    },
  },

  // ---- info: no source. This is the enrichment backlog. -------------------
  {
    id: 'live-registry-unpriced',
    severity: 'info',
    title: 'Registry answers queries, but we have no price for it',
    why:
      'Delegated, publishes an RDAP or WHOIS server, and no retail price — so the ' +
      'dashboard prints "not sold". For .fr, .it, .es, .ch and friends that is simply ' +
      'wrong: they are openly registerable and Porkbun does not carry them. ' +
      'has_retail_price is a fact about ONE registrar being rendered as a fact about ' +
      'the domain, and nothing in the schema distinguishes the two.',
    fix:
      'Turn has_retail_price into retail_sources text[] fed by two or more keyless ' +
      'price lists. Disagreement between sources is itself signal; absence from all of ' +
      'them is a much stronger claim than absence from one.',
    run: ({ rows }) =>
      rows
        .filter((r) => r.iana_delegated && !r.has_retail_price && (r.rdap_server || r.whois_server))
        .map((r) => ({ tld: r.tld, type: r.type, manager: r.manager })),
  },
  {
    id: 'unknown-zone',
    severity: 'info',
    title: 'Generic, delegated, unpriced, unflagged — status genuinely unknown',
    why:
      'Every signal we hold is silent on these. Not a brand by the heuristic, not sold ' +
      'by our one registrar, but live in the root zone. Brand held through a shell ' +
      'company? Restricted community TLD? Registry-only? The table shows "not sold" ' +
      'and implies an answer we do not have.',
    fix:
      'Two authoritative sources close most of this: ICANN Specification 13 (brand, ' +
      'exact) and multi-registrar price coverage (public sale, measurable). What ' +
      'survives both is the real long tail and is where an AI-proposed, ' +
      'machine-verified claim earns its place.',
    run: ({ rows }) =>
      rows
        .filter(
          (r) =>
            r.type === 'generic' && r.iana_delegated && !r.has_retail_price && !r.brand_name_match,
        )
        .map((r) => ({ tld: r.tld, manager: r.manager })),
  },
  {
    id: 'missing-whois',
    severity: 'info',
    title: 'No WHOIS server',
    why:
      'IANA published no WHOIS referral for this TLD. Excludes the ones the CLI can ' +
      'resolve another way — it only matters where there is also no RDAP base, because ' +
      'then no keyless source can answer for the TLD at all.',
    fix: 'Probe the conventional whois.nic.<tld> and keep it only if it answers.',
    run: ({ rows }) =>
      rows
        .filter((r) => r.iana_delegated && !r.whois_server && !r.rdap_server)
        .map((r) => ({ tld: r.tld, type: r.type, manager: r.manager })),
  },
  {
    id: 'missing-registry-url',
    severity: 'info',
    title: 'No registration URL',
    why: 'Delegated but IANA lists no "URL for registration services", so the row has no outbound link.',
    fix: 'Derive from the registry operator, then confirm the URL resolves before storing it.',
    run: ({ rows }) =>
      rows
        .filter((r) => r.iana_delegated && !r.registry_url)
        .map((r) => ({ tld: r.tld, manager: r.manager })),
  },
];

// ---------------------------------------------------------------- data

async function loadRows(sql) {
  // Deliberately wider than TldRecord: the audit checks columns the page does
  // not ship (rdap_server, whois_server), which is exactly why they still live
  // in Postgres. numeric arrives as a string over the HTTP driver, so cast.
  const rows = await sql`
    select
      tld, unicode_name, type, manager,
      registry_url, rdap_server, whois_server,
      country_code, country_name, region,
      iana_delegated, has_retail_price, brand_name_match,
      price_registration::float8 as price_registration,
      price_renewal::float8    as price_renewal
    from tld
    order by tld
  `;
  return rows;
}

async function loadMeta(sql) {
  const rows = await sql`
    select to_char(harvested_at, 'YYYY-MM-DD') as harvested_at,
           to_char(seeded_at,   'YYYY-MM-DD') as seeded_at,
           tld_count, priced_count
    from registry_meta where id
  `;
  const r = rows[0];
  return r
    ? {
        harvestedAt: r.harvested_at ?? null,
        seededAt: r.seeded_at ?? null,
        tldCount: Number(r.tld_count ?? 0),
        pricedCount: Number(r.priced_count ?? 0),
      }
    : null;
}

/**
 * The audit's only network call. Returns null on any failure — the one check
 * that needs it then reports itself SKIPPED. Reporting zero findings because the
 * fetch failed would be a clean bill of health manufactured from an outage,
 * which is the exact thing this project refuses to do with `taken`.
 */
async function loadBootstrap() {
  try {
    const res = await fetch(BOOTSTRAP_URL, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    const data = await res.json();
    return Array.isArray(data?.services) ? data.services : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- output

const COLOR = process.stderr.isTTY && !process.env.NO_COLOR;
const paint = (code, s) => (COLOR ? `\x1b[${code}m${s}\x1b[0m` : s);
const BADGE = {
  error: (s) => paint('31;1', s),
  warn: (s) => paint('33;1', s),
  info: (s) => paint('36;1', s),
};

function summarize(report) {
  const out = [];
  const w = (s = '') => out.push(s);

  w();
  w(paint('1', 'TLD registry audit'));
  const m = report.registry;
  w(
    `  ${m.tldCount} TLDs · harvested ${m.harvestedAt ?? '—'} · seeded ${m.seededAt ?? '—'}`,
  );

  for (const sev of ['error', 'warn', 'info']) {
    const group = report.findings.filter((f) => f.severity === sev);
    if (!group.length) continue;
    w();
    w(BADGE[sev](`${sev.toUpperCase()}  (${group.length})`));
    for (const f of group) {
      w(`  ${String(f.count).padStart(5)}  ${f.title}`);
      const names = f.tlds ?? [];
      if (names.length) {
        const shown = names.slice(0, SAMPLE).join(' ');
        w(paint('2', `         ${shown}${names.length > SAMPLE ? ` … +${names.length - SAMPLE}` : ''}`));
      }
    }
  }

  if (report.skipped.length) {
    w();
    w(paint('35;1', `SKIPPED  (${report.skipped.length})`));
    for (const s of report.skipped) w(`         ${s.id} — ${s.reason}`);
  }

  const { error, warn, info } = report.summary;
  w();
  w(
    `${report.summary.rowsFlagged} row-level findings across ${report.findings.length} checks ` +
      `(${error} error, ${warn} warn, ${info} info).`,
  );
  w(paint('2', `Full report: ${OUT_FILE}`));
  w();
  return out.join('\n');
}

// ---------------------------------------------------------------- main

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    process.stderr.write(
      'DATABASE_URL is not set. Run with --env-file=.env.local, or add it to web/.env.local.\n',
    );
    process.exit(1);
  }

  const sql = neon(url);
  const [rows, meta, bootstrap] = await Promise.all([loadRows(sql), loadMeta(sql), loadBootstrap()]);

  if (!rows.length) {
    process.stderr.write('The `tld` table is empty. Run tlds:harvest then tlds:seed first.\n');
    process.exit(1);
  }

  const ctx = { rows, meta, bootstrap };
  const findings = [];
  const skipped = [];

  for (const check of CHECKS) {
    const result = await check.run(ctx);
    if (result && !Array.isArray(result) && result.skipped) {
      skipped.push({ id: check.id, severity: check.severity, reason: result.skipped });
      continue;
    }
    if (!result.length) continue;
    findings.push({
      id: check.id,
      severity: check.severity,
      title: check.title,
      why: check.why,
      fix: check.fix,
      count: result.length,
      // Every affected TLD, so a consumer can act without re-querying. `rows`
      // carries the columns that make each one legible.
      tlds: result.map((r) => r.tld).filter(Boolean),
      rows: result,
    });
  }

  const order = { error: 0, warn: 1, info: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity] || b.count - a.count);

  const report = {
    auditedAt: new Date().toISOString(),
    registry: meta ?? { tldCount: rows.length, harvestedAt: null, seededAt: null },
    summary: {
      checksRun: CHECKS.length - skipped.length,
      checksSkipped: skipped.length,
      error: findings.filter((f) => f.severity === 'error').length,
      warn: findings.filter((f) => f.severity === 'warn').length,
      info: findings.filter((f) => f.severity === 'info').length,
      rowsFlagged: findings.reduce((n, f) => n + f.count, 0),
    },
    findings,
    skipped,
  };

  await writeFile(OUT_FILE, JSON.stringify(report, null, 2) + '\n');
  process.stderr.write(summarize(report));
  if (asJson) process.stdout.write(JSON.stringify(report, null, 2) + '\n');

  // Default exit 0 — this is a report, and a registry with an open enrichment
  // backlog is the normal state. --strict is the gate for CI and for an
  // autonomous fixer, where "no contradictions" is the condition to close on.
  if (strict && report.summary.error > 0) process.exit(1);
}

await main();
