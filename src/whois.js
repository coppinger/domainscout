import net from 'node:net';

// Zero-dependency WHOIS cross-check that catches reserved / blocked / premium
// names which RDAP reports as a bare 404 — and which the rest of domainscout
// would therefore call "available". A reserved name has no registration record,
// so checkAvailability() maps its 404 to 'available'; but the name is NOT
// registrable. WHOIS exposes that distinction ("Reserved Domain Name") where
// RDAP does not (the 404 bodies for a reserved and a genuinely-free name are
// byte-identical for some registries, e.g. nic.tv).
//
// Two roles, both governed by the same invariant (a failure NEVER reads as
// taken; a verdict is emitted ONLY on a confident WHOIS signal):
//   • verifyAvailable    — refines an RDAP 'available' DOWNWARD (the original
//     reserved/premium cross-check); ambiguity leaves RDAP's answer untouched.
//   • classifyAvailability — PRIMARY availability for TLDs with no RDAP server;
//     ambiguity stays 'unsupported' ("can't check"), never a guess.
// A timeout, unreachable server, or ambiguous response is "no signal" in both.
//
// WHOIS is plain TCP on port 43: connect, send "<query>\r\n", read until the
// server closes the socket. node:net keeps us dependency-free.

const WHOIS_PORT = 43;
const IANA_WHOIS = 'whois.iana.org';

// One WHOIS round-trip. Resolves to the response text, or '' on ANY failure
// (refused, timeout, reset, partial). Never rejects — mirrors fetchRetry's
// fail-soft contract so WHOIS can't derail the availability path.
export function whoisQuery(server, query, { ms = 6000, port = WHOIS_PORT } = {}) {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    const finish = (text) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(text);
    };
    const socket = net.createConnection({ host: server, port });
    socket.setTimeout(ms);
    socket.on('connect', () => socket.write(`${query}\r\n`));
    socket.on('data', (chunk) => {
      out += chunk.toString('utf8');
    });
    socket.on('end', () => finish(out));
    socket.on('close', () => finish(out));
    socket.on('timeout', () => finish('')); // incomplete read -> treat as no signal
    socket.on('error', () => finish(''));
  });
}

// Per-run memo of TLD -> whois server (or null). Discovery is the same idea as
// the RDAP bootstrap: prefer the bundled, build-time map; fall back to a live
// IANA referral for custom TLDs the bundle doesn't cover.
const serverCache = new Map();

// Find a TLD's authoritative WHOIS server. Bundled `data/whois.json` first, else
// a live IANA referral (query whois.iana.org for the TLD, read its `whois:` /
// `refer:` line). Memoized per run. Returns null when none can be determined.
export async function lookupWhoisServer(tld, bundledWhois = {}, opts = {}) {
  if (bundledWhois[tld]) return bundledWhois[tld];
  if (serverCache.has(tld)) return serverCache.get(tld);
  const text = await whoisQuery(IANA_WHOIS, tld, opts);
  // [ \t]* (not \s*) so an empty "whois:" line — Google gTLDs are RDAP-only and
  // expose no port-43 server — doesn't grab the next line's value.
  const m = text.match(/^(?:refer|whois):[ \t]*(\S+)/im);
  const server = m ? m[1].trim() : null;
  serverCache.set(tld, server);
  return server;
}

// Classify a registry WHOIS response. Conservative by design: only clear
// signals win; everything else is 'unknown' (the caller trusts RDAP's
// 'available' for both 'free' and 'unknown'). The reserved patterns are
// deliberately specific phrases — a bare /reserved/ would false-match the
// ubiquitous "All rights reserved" legalese and flip free names to reserved.
export function classifyDomain(text) {
  if (!text) return 'unknown';
  const t = text.toLowerCase();
  // Specific phrases only — a bare /reserved/ (or even "reserved by") would
  // false-match "All rights reserved [by …]" footers and flip free/registered
  // names to reserved.
  if (/(reserved domain name|status:\s*reserved|domain is reserved|name is reserved|registry[- ]reserved)/.test(t)) {
    return 'reserved';
  }
  if (/(no match|not found|no data found|no entries found|no object found|status:\s*free|status:\s*available|available for registration)/.test(t)) {
    return 'free';
  }
  // Registered: the queried name plus real registration metadata. Require a date
  // field (not just "registrar:", which appears in not-found boilerplate too).
  if (/domain name:/.test(t) &&
      /(creation date|created on|created:|registry expiry|expiry date|expiration date|registered on|registration time)/.test(t)) {
    return 'registered';
  }
  // Registries that don't echo a "Domain Name:" line (e.g. CIDR's .gg) still
  // signal registration with these specific, unambiguous phrases. Narrow on
  // purpose: a digit/"until" after "registered" avoids "registered trademark"
  // and "All rights reserved" footers.
  if (/registered until|registered on \d|registration status:\s+registered/.test(t)) {
    return 'registered';
  }
  // DENIC (.de) is terse: "Status: connect" == registered+delegated, "Status:
  // free" == available (the latter already caught by the free branch above).
  // "connect" is DENIC-specific jargon, so matching it can't misfire elsewhere.
  if (/status:\s*connect/.test(t)) return 'registered';
  return 'unknown';
}

// Cross-check an RDAP 'available' verdict against WHOIS. Returns the refined
// availability: 'reserved' or 'taken' on a confident positive signal, else
// 'available' (the RDAP answer stands). Never throws.
export async function verifyAvailable(name, tld, bundledWhois = {}, opts = {}) {
  const server = await lookupWhoisServer(tld, bundledWhois, opts);
  if (!server) return 'available';
  const text = await whoisQuery(server, `${name}.${tld}`, opts);
  const klass = classifyDomain(text);
  if (klass === 'reserved') return 'reserved';
  if (klass === 'registered') return 'taken';
  return 'available'; // 'free' / 'unknown' / '' — trust RDAP
}

// WHOIS as a PRIMARY availability source, used for TLDs with no RDAP server
// (a null base that would otherwise ship as 'unsupported'). Unlike
// verifyAvailable (which only refines an existing RDAP 'available' downward),
// this decides availability outright — but still ONLY on a confident WHOIS
// signal, so the invariant holds: a missing server, timeout, or ambiguous
// response stays 'unsupported' ("can't check"), never a guessed taken/available.
//   free       -> available
//   registered -> taken
//   reserved   -> reserved
//   unknown/'' -> unsupported
export async function classifyAvailability(name, tld, bundledWhois = {}, opts = {}) {
  const server = await lookupWhoisServer(tld, bundledWhois, opts);
  if (!server) return 'unsupported';
  const text = await whoisQuery(server, `${name}.${tld}`, opts);
  switch (classifyDomain(text)) {
    case 'free': return 'available';
    case 'registered': return 'taken';
    case 'reserved': return 'reserved';
    default: return 'unsupported'; // 'unknown' / '' — genuinely can't tell
  }
}
