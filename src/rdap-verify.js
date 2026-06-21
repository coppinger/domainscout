import { fetchWithRetry } from './fetchRetry.js';

// Shared RDAP authority checks. Used by both the build-time TLD generator
// (scripts/build-tlds.js) and the runtime AI-assisted discovery path
// (src/tld-discovery.js) so a *guessed* RDAP base is held to one bar.
//
// The rule this file enforces is the spec's coverage-risk safety net: a base we
// did not get from the IANA bootstrap is authoritative for a TLD ONLY if it
// answers a known-registered control domain with 200 AND a gibberish name with
// 404. A non-authoritative server that 404s everything would otherwise report
// every real domain as available — so isLive() alone is NOT enough for a guess.

// An unregistered-looking name under the TLD; an authoritative server 404s it.
export const gibberish = (tld) => `zzz-domainscout-probe-9173.${tld}`;

// Look up a TLD's RDAP base in an IANA bootstrap `services` array
// (data.iana.org/rdap/dns.json). Returns the first URL for the TLD,
// trailing-slash-normalized, or null. A bootstrap base is authoritative for its
// TLDs by IANA definition — the caller still confirms the server answers (isLive)
// but does NOT need a control domain. Shared by build-tlds.js and the runtime
// discovery path so the lookup lives in one place.
export function bootstrapBase(services, tld) {
  for (const [tlds, urls] of services ?? []) {
    if (tlds.includes(tld) && urls?.length) {
      const u = urls[0];
      return u.endsWith('/') ? u : u + '/';
    }
  }
  return null;
}

// Query one RDAP base for one domain and return the HTTP status (0 on network
// error / timeout). `base` already ends in a trailing slash.
export async function rdapStatus(base, domain, { userAgent = 'domainscout/0.x', ms = 8000 } = {}) {
  try {
    const res = await fetchWithRetry(`${base}domain/${domain}`, {
      ms,
      init: {
        redirect: 'follow',
        headers: { Accept: 'application/rdap+json', 'User-Agent': userAgent },
      },
    });
    return res.status;
  } catch {
    return 0; // network error / timeout
  }
}

// Bootstrap bases are authoritative by IANA definition — only confirm the server
// answers a domain query with RDAP semantics (200 or 404).
export async function isLive(base, tld, opts) {
  const s = await rdapStatus(base, gibberish(tld), opts);
  return s === 200 || s === 404;
}

// A GUESSED base must PROVE it is authoritative for this TLD: a known-registered
// control returns 200 AND a free name returns 404. Without a control we cannot
// prove it, so we refuse (return false) rather than trust the guess.
export async function isAuthoritative(base, tld, controlDomain, opts) {
  if (!controlDomain) return false;
  const [c, g] = await Promise.all([
    rdapStatus(base, controlDomain, opts),
    rdapStatus(base, gibberish(tld), opts),
  ]);
  return c === 200 && g === 404;
}
