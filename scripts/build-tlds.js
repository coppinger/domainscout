// Build-time generator (NOT on the runtime path). Run via `npm run build`.
//
// Produces data/tlds.json: { tld: rdapBaseUrl | null } for the bundled starter
// TLD set. The RDAP base for each TLD is sourced from the IANA bootstrap
// (data.iana.org/rdap/dns.json), with manual ccTLD candidates merged in for the
// trendy extensions that are absent from the bootstrap (io, co, me, sh, gg,...).
//
// Each candidate base is VERIFIED live: it must answer a domain query with a
// clean RDAP status (200 or 404). A TLD with no working base is written as null
// so the CLI ships it as 'unsupported' (price-only) — never implying
// available/taken. This is exactly the spec's coverage-risk safety net.
import { writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const BOOTSTRAP_URL = 'https://data.iana.org/rdap/dns.json';

const STARTER_TLDS = [
  'com', 'net', 'org', 'io', 'ai', 'dev', 'app',
  'xyz', 'co', 'me', 'tv', 'sh', 'gg', 'uk',
];

// Fallback RDAP bases for ccTLDs that are not in the IANA bootstrap. Tried in
// order, after the bootstrap entry (if any). Anything that doesn't verify is
// dropped, so a stale guess here can never produce a wrong availability answer.
const MANUAL_CANDIDATES = {
  io: ['https://rdap.identitydigital.services/rdap/'],
  sh: ['https://rdap.identitydigital.services/rdap/'],
  ai: ['https://rdap.identitydigital.services/rdap/'],
  co: ['https://rdap.nic.co/', 'https://rdap.identitydigital.services/rdap/'],
  me: ['https://rdap.nic.me/'],
  gg: ['https://rdap.channelisles.net/rdap/'],
};

// Known-registered control domains, used to prove a GUESSED base is actually
// authoritative for the TLD (not a server that 404s every name it doesn't
// serve — which would falsely report all such domains as available). Required
// for any non-bootstrap candidate; bootstrap bases are authoritative already.
const CONTROL_DOMAINS = {
  io: 'github.io',
  ai: 'openai.ai',
  co: 'google.co',
  me: 'nic.me',
  sh: 'nic.sh',
  gg: 'nic.gg',
};

function bootstrapBase(services, tld) {
  for (const [tlds, urls] of services) {
    if (tlds.includes(tld) && urls?.length) {
      const u = urls[0];
      return u.endsWith('/') ? u : u + '/';
    }
  }
  return null;
}

const gibberish = (tld) => `zzz-domainscout-probe-9173.${tld}`;

async function rdapStatus(base, domain) {
  try {
    const res = await fetch(`${base}domain/${domain}`, {
      redirect: 'follow',
      headers: { Accept: 'application/rdap+json', 'User-Agent': 'domainscout-build/0.x' },
      signal: AbortSignal.timeout(8000),
    });
    return res.status;
  } catch {
    return 0; // network error / timeout
  }
}

// Bootstrap bases are authoritative by IANA definition — only confirm the server
// answers a domain query with RDAP semantics (200 or 404).
async function isLive(base, tld) {
  const s = await rdapStatus(base, gibberish(tld));
  return s === 200 || s === 404;
}

// A GUESSED base must PROVE it is authoritative for this TLD: a known-registered
// control returns 200 AND a free name returns 404. A non-authoritative server
// 404s everything, so the control's non-200 rejects it.
async function isAuthoritative(base, tld) {
  const control = CONTROL_DOMAINS[tld];
  if (!control) return false; // can't verify a guess without a control
  const [c, g] = await Promise.all([rdapStatus(base, control), rdapStatus(base, gibberish(tld))]);
  return c === 200 && g === 404;
}

async function resolveBase(services, tld) {
  const boot = bootstrapBase(services, tld);
  if (boot && (await isLive(boot, tld))) return boot;
  for (const base of MANUAL_CANDIDATES[tld] ?? []) {
    if (await isAuthoritative(base, tld)) return base;
  }
  return null;
}

async function main() {
  console.log(`Downloading IANA RDAP bootstrap (${BOOTSTRAP_URL})…`);
  const res = await fetch(BOOTSTRAP_URL, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`bootstrap fetch failed: ${res.status}`);
  const { services } = await res.json();

  const map = {};
  for (const tld of STARTER_TLDS) {
    const base = await resolveBase(services, tld);
    map[tld] = base;
    console.log(`  .${tld.padEnd(4)} ${base ?? '(no working RDAP — ships as unsupported)'}`);
  }

  const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
  await mkdir(outDir, { recursive: true });
  const outPath = join(outDir, 'tlds.json');
  await writeFile(outPath, JSON.stringify(map, null, 2) + '\n');

  const withRdap = Object.values(map).filter(Boolean).length;
  console.log(`\nWrote ${outPath} (${withRdap}/${STARTER_TLDS.length} TLDs with a verified RDAP base).`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
