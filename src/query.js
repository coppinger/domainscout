// Parses the single positional argument into what the run should check:
//   "myidea"      -> { name: 'myidea', tld: null }  — sweep every effective TLD
//   "myidea.com"  -> { name: 'myidea', tld: 'com' } — check that ONE extension
//   "myidea.co.uk"-> { name: 'myidea', tld: 'co.uk' } — multi-label TLDs pass through
//
// Pure and total: it never throws and never touches the network or the TLD map.
// Whether the requested TLD is one we can actually check is decided later
// (config.js#resolveTldBase -> bin's source cascade), so an unknown extension
// still gets a real answer where WHOIS/backstop can give one.

const NAME_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/; // one label, no leading/trailing hyphen
const TLD_RE = /^[a-z0-9-]{2,}(?:\.[a-z0-9-]{2,})*$/; // one or more labels, e.g. com / co.uk

// -> { ok: true, name, tld: string|null } | { ok: false, message }
export function parseQuery(input) {
  // Trailing dot = fully-qualified form ("myidea.com."); harmless, so strip it.
  const raw = String(input ?? '').trim().toLowerCase().replace(/\.$/, '');
  if (!raw) return { ok: false, message: 'Provide a name to check, e.g. "myidea" or "myidea.com".' };

  const dot = raw.indexOf('.');
  const name = dot === -1 ? raw : raw.slice(0, dot);
  const tld = dot === -1 ? null : raw.slice(dot + 1);

  if (!name) {
    return { ok: false, message: `Provide a name before the extension, e.g. "myidea${raw}".` };
  }
  if (!NAME_RE.test(name)) {
    return { ok: false, message: `"${name}" isn't a usable domain name (letters, digits and hyphens only).` };
  }
  if (tld !== null && !TLD_RE.test(tld)) {
    return { ok: false, message: `"${tld}" isn't a usable extension — try e.g. "${name}.com".` };
  }
  return { ok: true, name, tld };
}
