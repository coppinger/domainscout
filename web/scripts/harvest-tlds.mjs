#!/usr/bin/env node
/**
 * Harvest every TLD in the IANA Root Zone Database into web/data/tld-registry.json.
 *
 * This is the SLOW half of seeding: the index page gives us the name, type and
 * manager for ~1,600 TLDs, but registration date / registry URL / RDAP+WHOIS
 * servers only exist on the per-TLD delegation page, so this makes one request
 * per TLD. Split from seed-db.mjs deliberately — scraping IANA is the part you
 * want to run rarely and cache on disk, while re-seeding the database from that
 * cache (plus fresh Porkbun prices) should stay cheap.
 *
 * Zero dependencies on purpose: this file is a build-time script, and the repo
 * root stays dependency-free. It parses HTML with regexes, which is fine here
 * because IANA's delegation pages are machine-generated from a fixed template.
 *
 *   node scripts/harvest-tlds.mjs           # incremental: keeps existing rows
 *   node scripts/harvest-tlds.mjs --force   # re-fetch every delegation page
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_FILE = join(HERE, '..', 'data', 'tld-registry.json');

const INDEX_URL = 'https://www.iana.org/domains/root/db';
const DETAIL_URL = (tld) => `https://www.iana.org/domains/root/db/${tld}.html`;
const CONCURRENCY = 10; // polite: IANA is a public good, not a CDN we pay for
const TIMEOUT_MS = 20_000;

const force = process.argv.includes('--force');

// ---------------------------------------------------------------- fetching

// Never throws. Returns the body text, or null once retries are exhausted —
// a TLD we couldn't reach keeps its index-level facts and null detail fields
// rather than aborting a 1,600-page run.
async function get(url, tries = 3) {
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'user-agent': 'spelunk-tld-registry/1.0 (+https://github.com/coppinger/spelunk)' },
      });
      if (res.ok) return await res.text();
      // 404 is a real answer (a delegation page that doesn't exist), not a blip.
      if (res.status === 404) return null;
    } catch {
      // network error / timeout — fall through to the backoff below
    }
    if (attempt < tries) await sleep(500 * attempt);
  }
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Bounded fan-out. Mirrors src/pool.js: the worker must never reject, so every
// item keeps its index-aligned slot and one bad page can't sink Promise.all.
async function pool(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor++;
      try {
        results[i] = await worker(items[i], i);
      } catch {
        results[i] = null;
      }
    }
  });
  await Promise.all(runners);
  return results;
}

// ---------------------------------------------------------------- parsing

const decode = (s) =>
  (s ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    // Strip bidi control marks IANA wraps around RTL IDNs; they'd otherwise
    // ride along into the database and break string comparisons.
    .replace(/[‎‏‪-‮⁦-⁩]/g, '')
    .trim();

/**
 * The index rows look like:
 *   <span class="domain tld"><a href="/domains/root/db/xn--fiqs8s.html">.中国</a></span></td>
 *   <td>country-code</td>
 *   <td>China Internet Network Information Center (CNNIC)</td>
 *
 * The href is the authoritative key (always A-label / punycode); the anchor text
 * is the display form, which for IDNs is the Unicode name.
 */
function parseIndex(html) {
  const rows = [];
  const re =
    /<span class="domain tld"><a href="\/domains\/root\/db\/([^"]+)\.html">\.?([^<]*)<\/a><\/span><\/td>\s*<td>([^<]*)<\/td>\s*<td>([^<]*)<\/td>/g;
  let m;
  while ((m = re.exec(html))) {
    const tld = decode(m[1]).toLowerCase();
    const display = decode(m[2]).replace(/^\./, '');
    rows.push({
      tld,
      // Only record a unicode form when it actually differs from the A-label.
      unicode_name: display && display.toLowerCase() !== tld ? display : null,
      type: decode(m[3]) || null,
      manager: decode(m[4]) || null,
    });
  }
  return rows;
}

/**
 * Delegation pages are one fixed template, e.g.:
 *   <p>(Country-code top-level domain designated for two-letter country code CN)</p>
 *   <h2>Sponsoring Organisation</h2><b>Nominet UK</b>
 *   <b>URL for registration services:</b> <a href="http://www.nic.uk/">…</a>
 *   <b>WHOIS Server:</b> whois.nic.uk
 *   <b>RDAP Server: </b> https://rdap.nominet.uk/uk/
 *   Record last updated 2023-03-07.  Registration date 1985-07-24.
 */
function parseDetail(html) {
  const one = (re, group = 1) => {
    const m = re.exec(html);
    return m ? decode(m[group]) || null : null;
  };

  return {
    // gTLD pages head this block "Sponsoring Organisation"; ccTLD pages head the
    // equivalent block "ccTLD Manager". Same field, two templates.
    sponsoring_org: one(
      /<h2>(?:Sponsoring Organisation|ccTLD Manager|Organisation)<\/h2>\s*<b>([^<]+)<\/b>/i,
    ),
    registration_date: one(/Registration date\s+(\d{4}-\d{2}-\d{2})/i),
    record_updated: one(/Record last updated\s+(\d{4}-\d{2}-\d{2})/i),
    registry_url: one(/<b>URL for registration services:<\/b>\s*<a href="([^"]+)"/i),
    whois_server: one(/<b>WHOIS Server:\s*<\/b>\s*([^\s<]+)/i),
    rdap_server: one(/<b>RDAP Server:\s*<\/b>\s*([^\s<]+)/i),
    // IDN ccTLDs don't carry their country in the TLD string, but the page's
    // subtitle names it: "…designated for two-letter country code CN".
    designated_cc: (() => {
      const m = /two-letter country code\s+([A-Za-z]{2})/i.exec(html);
      return m ? m[1].toUpperCase() : null;
    })(),
  };
}

const EMPTY_DETAIL = {
  sponsoring_org: null,
  registration_date: null,
  record_updated: null,
  registry_url: null,
  whois_server: null,
  rdap_server: null,
  designated_cc: null,
};

// ---------------------------------------------------------------- main

async function main() {
  process.stderr.write(`Fetching the IANA root zone index…\n`);
  const indexHtml = await get(INDEX_URL);
  if (!indexHtml) {
    process.stderr.write('Could not reach the IANA root zone database. Aborting.\n');
    process.exit(1);
  }

  const index = parseIndex(indexHtml);
  if (index.length < 1000) {
    // The index has had >1,000 entries since 2014. A short parse means the page
    // template moved and the regex above needs updating — fail loudly rather
    // than quietly seeding a truncated registry.
    process.stderr.write(
      `Parsed only ${index.length} TLDs from the index; expected >1000. ` +
        `The IANA page template has probably changed — check parseIndex().\n`,
    );
    process.exit(1);
  }
  process.stderr.write(`Found ${index.length} TLDs.\n`);

  const previous = force ? {} : await readPrevious();
  const reused = index.filter((r) => previous[r.tld]).length;
  if (reused) process.stderr.write(`Reusing ${reused} cached delegation records (--force to refetch).\n`);

  let done = 0;
  const records = await pool(index, CONCURRENCY, async (row) => {
    const cached = previous[row.tld];
    const detail = cached
      ? pick(cached, Object.keys(EMPTY_DETAIL))
      : parseDetailFor(await get(DETAIL_URL(row.tld)));

    done++;
    if (done % 100 === 0) process.stderr.write(`  …${done}/${index.length}\n`);
    return { ...row, ...detail };
  });

  const payload = {
    source: INDEX_URL,
    harvested_at: new Date().toISOString(),
    count: records.length,
    tlds: records.sort((a, b) => a.tld.localeCompare(b.tld)),
  };

  await mkdir(dirname(OUT_FILE), { recursive: true });
  await writeFile(OUT_FILE, JSON.stringify(payload, null, 2) + '\n');

  const withDate = records.filter((r) => r.registration_date).length;
  process.stderr.write(
    `\nWrote ${records.length} TLDs to ${OUT_FILE}\n` +
      `  ${withDate} have a registration date\n` +
      `  ${records.filter((r) => r.rdap_server).length} publish an RDAP server\n` +
      `  ${records.filter((r) => r.manager === 'Not assigned').length} are not assigned\n`,
  );
}

function parseDetailFor(html) {
  return html ? parseDetail(html) : { ...EMPTY_DETAIL };
}

function pick(obj, keys) {
  return Object.fromEntries(keys.map((k) => [k, obj[k] ?? null]));
}

async function readPrevious() {
  try {
    const json = JSON.parse(await readFile(OUT_FILE, 'utf8'));
    return Object.fromEntries((json.tlds ?? []).map((r) => [r.tld, r]));
  } catch {
    return {};
  }
}

await main();
