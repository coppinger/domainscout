// Build-time generator (NOT on the runtime path). Run via `npm run build`.
//
// Produces data/tlds.json: { tld: rdapBaseUrl | null } for the bundled starter
// TLD set. The RDAP base for each TLD is sourced from the IANA bootstrap
// (data.iana.org/rdap/dns.json), with manual ccTLD candidates merged in for the
// trendy extensions that are absent from the bootstrap (io, co, me, sh, gg,...).
//
// Each candidate base is VERIFIED live: it must answer a domain query with a
// clean RDAP status (200 or 404). A TLD with no working base is written as null
// — at RUNTIME the CLI then resolves it via WHOIS-primary (and the optional
// Fastly backstop) rather than guessing; only if those also can't tell does it
// show as 'unsupported'. So a null here is a "no bundled RDAP server" marker, not
// a dead end. This is the spec's coverage-risk safety net, widened by WHOIS.
import { writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { isLive, isAuthoritative, bootstrapBase } from '../src/rdap-verify.js';
import { lookupWhoisServer } from '../src/whois.js';

const BUILD_UA = 'domainscout-build/0.x';

const BOOTSTRAP_URL = 'https://data.iana.org/rdap/dns.json';

// Broad default set. gTLDs resolve their RDAP base from the IANA bootstrap;
// ccTLDs without RDAP ship as null and are resolved at runtime by WHOIS-primary
// (+ optional Fastly backstop), so it's safe to bundle them generously.
const STARTER_TLDS = [
  // Classic gTLDs
  'com', 'net', 'org', 'info', 'biz',
  // Tech / startup gTLDs
  'io', 'ai', 'dev', 'app', 'xyz', 'tech', 'cloud', 'co',
  // Product / content gTLDs
  'site', 'online', 'store', 'shop', 'blog', 'design', 'media',
  // Popular ccTLDs (several are RDAP-less -> WHOIS-primary)
  'me', 'tv', 'sh', 'gg', 'so', 'us', 'uk', 'ca', 'eu',
  'de', 'fr', 'nl', 'es', 'it',
];

// Fallback RDAP bases for ccTLDs that are not in the IANA bootstrap. Tried in
// order, after the bootstrap entry (if any). Anything that doesn't verify is
// dropped, so a stale guess here can never produce a wrong availability answer.
const MANUAL_CANDIDATES = {
  io: ['https://rdap.identitydigital.services/rdap/'],
  sh: ['https://rdap.identitydigital.services/rdap/'],
  ai: ['https://rdap.identitydigital.services/rdap/'],
  co: ['https://rdap.nic.co/', 'https://rdap.identitydigital.services/rdap/'],
  me: ['https://rdap.identitydigital.services/rdap/', 'https://rdap.nic.me/'],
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

// Authority checks (isLive / isAuthoritative) and the bootstrap lookup
// (bootstrapBase) live in src/rdap-verify.js so the build script and the runtime
// discovery path share one implementation. We pass the build-specific
// User-Agent through to the live checks.
async function resolveBase(services, tld) {
  const boot = bootstrapBase(services, tld);
  if (boot && (await isLive(boot, tld, { userAgent: BUILD_UA }))) return boot;
  for (const base of MANUAL_CANDIDATES[tld] ?? []) {
    if (await isAuthoritative(base, tld, CONTROL_DOMAINS[tld], { userAgent: BUILD_UA })) return base;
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

  // WHOIS servers for the reserved-name cross-check (src/whois.js). Sourced from
  // the IANA referral per TLD; TLDs absent here fall back to a live IANA lookup
  // at runtime, so this file is an optimization, not a hard requirement.
  console.log(`\nResolving WHOIS servers (IANA referral)…`);
  const whoisMap = {};
  for (const tld of STARTER_TLDS) {
    const server = await lookupWhoisServer(tld, {});
    if (server) whoisMap[tld] = server;
    console.log(`  whois .${tld.padEnd(4)} ${server ?? '(none — runtime IANA fallback)'}`);
  }
  const whoisPath = join(outDir, 'whois.json');
  await writeFile(whoisPath, JSON.stringify(whoisMap, null, 2) + '\n');
  console.log(`\nWrote ${whoisPath} (${Object.keys(whoisMap).length}/${STARTER_TLDS.length} TLDs with a WHOIS server).`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
