import { fetchWithRetry } from './fetchRetry.js';
import { readEnv } from './env.js';
import { isAuthoritative, isLive, bootstrapBase } from './rdap-verify.js';

// Discovery of the one "part" a custom TLD needs that the user otherwise has to
// know by heart: its authoritative RDAP base URL. Two sources, tried in order:
//
//   1. The IANA RDAP bootstrap (data.iana.org/rdap/dns.json) — the AUTHORITATIVE
//      registry. Covers every gTLD (.day, .app, .dev, …) and is sanctioned by
//      IANA, so a base found here only needs an isLive() confirmation, and works
//      with NO API key. This is the same source build-tlds.js uses.
//   2. Claude, for TLDs the bootstrap omits (many ccTLDs). The flow is SUGGEST
//      then VERIFY: ask for candidate RDAP base URL(s) each paired with a
//      well-known *registered* control domain, then verify each LIVE via
//      isAuthoritative() (control 200 + gibberish 404). Claude's answer is a
//      GUESS; only the live check makes it safe.
//
// An unverified guess is never stored as a usable base — that would violate the
// project invariant that overrides never produce a guessed taken/available. The
// caller falls back to a null base ("can't check") when nothing verifies.
//
// Zero-dependency by design: this calls the Anthropic Messages API directly with
// global fetch, matching how the rest of spelunk talks to registry APIs (no
// SDK, no build step). The key comes from ANTHROPIC_API_KEY — intentionally
// separate from config.json's dormant `apiKey` namespace, which is reserved for
// a future keyed *price* provider.

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
const BOOTSTRAP_URL = 'https://data.iana.org/rdap/dns.json';
// Default to a fast/cheap model — finding a TLD's RDAP server is a small factual
// lookup and the answer is verified live regardless. Override with
// SPELUNK_AI_MODEL (e.g. claude-opus-4-8) for a more capable model.
const DEFAULT_MODEL = 'claude-haiku-4-5';

// Structured-output schema: Claude must return concrete, verifiable parts, not
// prose. Each candidate carries its own control domain so step 2 can prove it.
const RESPONSE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    candidates: {
      type: 'array',
      description: 'Best-guess authoritative RDAP servers for this TLD, best first.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          rdapBase: {
            type: 'string',
            description:
              'HTTPS base URL of the authoritative RDAP server, such that ' +
              'appending "domain/<name>.<tld>" forms a valid lookup. Include any ' +
              'path prefix the server needs (e.g. https://rdap.example/rdap/).',
          },
          controlDomain: {
            type: 'string',
            description:
              'A well-known, currently REGISTERED domain under this exact TLD ' +
              '(e.g. google.<tld> or the registry operator\'s own site), used to ' +
              'verify the server is authoritative. Must be a real, live domain.',
          },
        },
        required: ['rdapBase', 'controlDomain'],
      },
    },
    notes: {
      type: 'string',
      description: 'One short line on the registry/operator, or "" if nothing useful.',
    },
  },
  required: ['candidates', 'notes'],
};

function prompt(tld) {
  return (
    `What is the authoritative RDAP (Registration Data Access Protocol) server ` +
    `for the .${tld} top-level domain?\n\n` +
    `Return the base URL(s) so that appending "domain/<name>.${tld}" is a valid ` +
    `RDAP domain query. Include any required path prefix and use https. For each ` +
    `candidate, also give a well-known domain that is currently registered under ` +
    `.${tld} so the server can be verified. If you are unsure, return your best ` +
    `guesses ordered most-likely first rather than nothing.`
  );
}

export function aiKey() {
  return process.env.ANTHROPIC_API_KEY || null;
}

export function aiModel() {
  return readEnv('AI_MODEL') || DEFAULT_MODEL;
}

// Normalize a model-suggested base to the stored shape (https + trailing slash),
// or null if it isn't a usable https URL. Mirrors the manual-entry validation in
// config-menu so a discovered base and a typed base are stored identically.
export function normalizeBase(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  const s = url.toString();
  return s.endsWith('/') ? s : s + '/';
}

// Stage 1: ask Claude. Returns { candidates: [{rdapBase, controlDomain}], notes }.
// Throws on transport/auth/parse failure (the caller turns that into a fallback).
export async function suggestRdapParts(tld, { apiKey = aiKey(), model = aiModel(), fetchImpl = fetch } = {}) {
  if (!apiKey) throw new Error('no ANTHROPIC_API_KEY');

  const res = await fetchWithRetry(ANTHROPIC_URL, {
    ms: 30000,
    init: {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
      },
      body: JSON.stringify({
        model,
        max_tokens: 1024,
        output_config: { format: { type: 'json_schema', schema: RESPONSE_SCHEMA } },
        messages: [{ role: 'user', content: prompt(tld) }],
      }),
    },
    fetchImpl,
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Anthropic API ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`);
  }

  const data = await res.json();
  if (data.stop_reason === 'refusal') throw new Error('model declined the request');

  // Structured output arrives as a JSON string in the first text block.
  const text = (data.content ?? []).filter((b) => b?.type === 'text').map((b) => b.text).join('');
  if (!text) throw new Error('empty model response');

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('model response was not valid JSON');
  }
  const candidates = Array.isArray(parsed?.candidates) ? parsed.candidates : [];
  return { candidates, notes: typeof parsed?.notes === 'string' ? parsed.notes : '' };
}

// Fetch + parse the IANA RDAP bootstrap. Returns the `services` array, or null
// on any failure (so the caller cleanly falls through to the AI path). Never
// throws.
export async function fetchBootstrapServices({ fetchImpl = fetch } = {}) {
  try {
    const res = await fetchWithRetry(BOOTSTRAP_URL, {
      ms: 15000,
      init: { headers: { Accept: 'application/json' } },
      fetchImpl,
    });
    if (!res.ok) return null;
    const data = await res.json();
    return Array.isArray(data?.services) ? data.services : null;
  } catch {
    return null;
  }
}

// Find a TLD's authoritative RDAP base. Tries the IANA bootstrap first, then
// Claude. Resolves to:
//   { ok: true,  base, source: 'bootstrap', controlDomain: null, notes: '' }
//   { ok: true,  base, source: 'ai', controlDomain, notes }     — Claude's guess, verified live
//   { ok: false, reason: 'no-key' }                             — not in bootstrap & no ANTHROPIC_API_KEY
//   { ok: false, reason: 'request-failed', error }              — couldn't reach/parse Claude
//   { ok: false, reason: 'unverified', candidates, notes }      — Claude answered, none proved authoritative
// Never throws; never returns an unverified base as usable.
export async function discoverRdapBase(tld, opts = {}) {
  // 1. IANA bootstrap — authoritative, no key required. A bootstrap base is
  //    authoritative for its TLDs by definition, so a live confirmation
  //    (answers RDAP) is enough — no control domain needed.
  const services = await fetchBootstrapServices(opts);
  if (services) {
    const boot = bootstrapBase(services, tld);
    if (boot && (await isLive(boot, tld))) {
      return { ok: true, base: boot, source: 'bootstrap', controlDomain: null, notes: '' };
    }
  }

  // 2. AI fallback — only for TLDs the bootstrap omits. Held to the stricter
  //    authoritative bar (control 200 + gibberish 404) since the guess isn't
  //    IANA-sanctioned.
  const apiKey = opts.apiKey ?? aiKey();
  if (!apiKey) return { ok: false, reason: 'no-key' };

  let suggestion;
  try {
    suggestion = await suggestRdapParts(tld, { ...opts, apiKey });
  } catch (error) {
    return { ok: false, reason: 'request-failed', error };
  }

  for (const cand of suggestion.candidates) {
    const base = normalizeBase(cand?.rdapBase);
    if (!base) continue;
    if (await isAuthoritative(base, tld, cand?.controlDomain)) {
      return { ok: true, base, source: 'ai', controlDomain: cand.controlDomain, notes: suggestion.notes };
    }
  }
  return { ok: false, reason: 'unverified', candidates: suggestion.candidates, notes: suggestion.notes };
}
