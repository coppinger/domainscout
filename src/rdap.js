import { fetchWithRetry } from './fetchRetry.js';

// Check availability of one name+TLD via its authoritative RDAP server.
//
// Availability is decided ONLY by HTTP status:
//   404 -> 'available'   (domain not registered)
//   200 -> 'taken'       (domain registered)
//   anything else -> 'error'   (429/403/5xx, unfollowed 3xx, etc.)
//
// Per the spec's hard rule, a failure NEVER reads as 'taken'. fetch does not
// throw on 4xx/5xx, so only the catch (network / TimeoutError / AbortError)
// maps to 'error'. `base` already ends in a trailing slash.
export async function checkAvailability(name, tld, base, { fetchImpl } = {}) {
  const url = `${base}domain/${name}.${tld}`;
  try {
    const res = await fetchWithRetry(url, {
      ...(fetchImpl ? { fetchImpl } : {}),
      init: {
        redirect: 'follow',
        headers: {
          Accept: 'application/rdap+json',
          'User-Agent': 'domainscout/0.x',
        },
      },
    });
    if (res.status === 404) return 'available';
    if (res.status === 200) return 'taken';
    return 'error';
  } catch {
    return 'error';
  }
}
