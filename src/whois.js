import net from 'node:net';

// Zero-dependency WHOIS cross-check that catches reserved / blocked / premium
// names which RDAP reports as a bare 404 — and which the rest of domainscout
// would therefore call "available". A reserved name has no registration record,
// so checkAvailability() maps its 404 to 'available'; but the name is NOT
// registrable. WHOIS exposes that distinction ("Reserved Domain Name") where
// RDAP does not (the 404 bodies for a reserved and a genuinely-free name are
// byte-identical for some registries, e.g. nic.tv).
//
// SAFETY — honors the project's load-bearing invariant that a failure NEVER
// reads as taken: this only ever REFINES an RDAP 'available' DOWNWARD, and only
// on a confident positive signal. A timeout, unreachable server, ambiguous, or
// "free" WHOIS response leaves the RDAP answer untouched. WHOIS never upgrades a
// non-available result and never manufactures a taken/reserved from a failure.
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
