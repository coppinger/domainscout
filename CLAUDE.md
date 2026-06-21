# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A zero-dependency Node CLI (ESM, Node >= 26) that checks one bare name across a
bundled set of TLDs and prints an aligned table of available extensions with
first-year registration prices. No build step for runtime, no server — `bin/`
calls registry APIs directly.

## Commands

```sh
node bin/domainscout.js <name>          # run locally (no install)
node bin/domainscout.js <name> --json   # machine-readable: ALL statuses, not just available
                                        # --no-json / --color / --no-color override config defaults per run
node bin/domainscout.js config          # interactive arrow-key menu (TLD set, output defaults, transparency)
node bin/domainscout.js add <tld> [url] # add a custom TLD; omit url to let Claude find + verify the RDAP base
node bin/domainscout.js setup           # interactive API-key prompt (dormant — see below)
npm run build                           # regenerate data/tlds.json + data/whois.json (live, ~slow)
npm link                                # expose the `domainscout` bin globally
npm test                                # offline test suite (node:test, mocked fetch + local sockets)
npm run test:live                       # adds opt-in real-network checks (DOMAINSCOUT_LIVE=1)
```

Tests live in `test/` and use the built-in `node:test` runner (no dev deps).
`npm test` is fully offline/deterministic (global `fetch` stubbed; WHOIS tested
against an ephemeral local `net` server). `npm run test:live` additionally runs
`test/live.test.js`, which hits real RDAP/WHOIS — including the `mahi.tv`
reserved-name regression. There is **no linter**. For a quick manual smoke,
run the CLI against a known-taken name (e.g. `google`) and a likely-free one.

## Data flow

`bin/domainscout.js` is the orchestrator. Per invocation it runs two independent
lookups concurrently via `Promise.all` (wall time = the slower one, not the sum):

1. **Availability** — `pool()` (`src/pool.js`) fans out over every TLD in
   `data/tlds.json`, calling `checkAvailability()` (`src/rdap.js`) per TLD. A
   resulting `available` (RDAP 404) is then cross-checked via WHOIS
   (`verifyAvailable()`, `src/whois.js`) — see the WHOIS section below.
2. **Price** — `loadPriceMap()` (`src/price.js`) does one bulk fetch of Porkbun's
   pricing list, disk-cached 24h.

The two results are merged into one `{ tld, status, price }` row per TLD, then
handed to `renderTable()` / `toJson()` (`src/render.js`). All network calls go
through `fetchWithRetry()` (`src/fetchRetry.js`): retry-once + per-attempt
`AbortSignal.timeout`.

Before the lookups, `bin/` calls `loadConfig()` and `resolveEffectiveTlds()`
(`src/config.js`) to apply the per-user override layer to the bundled TLD map,
and `resolveOutputDefaults()` to pick display defaults (CLI flags override per
run). The pool/price/merge code is unchanged by this — it just consumes the
*effective* map.

## User config & the `config` menu

`domainscout config` (`src/config-menu.js`) is an interactive, **zero-dependency
raw-mode** arrow-key menu. `src/config.js` is the pure data layer:
`loadConfig`/`saveConfig` (atomic read-modify-write; namespaces never clobber
each other), `resolveEffectiveTlds`, `resolveOutputDefaults`, `categorizeTlds`.

`config.json` holds three optional namespaces: `apiKey` (dormant, see below),
`tldOverrides` (`{ disabled: string[], custom: { tld: rdapBase|null } }`), and
`output` (`{ json, color, showTaken, showError, showUnsupported }`). `loadConfig`
normalizes a hand-mangled file rather than throwing, and preserves unknown keys.

**`resolveEffectiveTlds` order is load-bearing:** copy bundled → overlay custom →
delete disabled *last* (so disabling a custom TLD removes it). A `null` base from
either source survives the merge and still hits `bin/`'s `if (!base)` →
`unsupported` branch — overrides never produce a guessed `taken`/`available`.

**`config-menu.js` invariants:** the terminal is ALWAYS restored — idempotent
`restore()` from `withRawMode`'s `finally`, plus `SIGINT`/`SIGTERM` handlers and
an in-band Ctrl-C (`\x03`) path (raw mode swallows the kernel SIGINT). It never
enters raw mode unless both stdin and stdout are TTYs; otherwise it prints the
read-only transparency view and exits 0. It writes only `config.json`, never
`data/tlds.json`.

**Adding custom TLDs — two entry points, one discovery path:** the `config` menu's
interactive "add custom" flow (`config-menu.js#addCustomInterlude`) and the
non-interactive `domainscout add <tld> [url]` command (`src/add-tld.js`) both end
in the same `discoverRdapBase()` and write the identical `tldOverrides.custom`
entry via `saveConfig`, so they stay interchangeable. `add` short-circuits (no
discovery at all) when the TLD is already bundled with a working base — it just
re-enables it if it was disabled.

**`discoverRdapBase()` is BOOTSTRAP-FIRST, then AI (`src/tld-discovery.js`):**
when the RDAP base is left blank, discovery tries two sources in order:
  1. **The IANA RDAP bootstrap** (`data.iana.org/rdap/dns.json`) — the
     authoritative registry. Covers every gTLD (`.day`, `.app`, `.dev`, …). A
     base found here is IANA-sanctioned, so it only needs an `isLive()`
     confirmation (no control domain) and **needs no API key**. This is the same
     source `build-tlds.js` uses; the `bootstrapBase()` lookup now lives in
     `src/rdap-verify.js`, shared by both.
  2. **Claude**, only for TLDs the bootstrap omits (many ccTLDs). SUGGEST then
     VERIFY, and verify is load-bearing: `discoverRdapBase()` asks Claude (via the
     keyless `fetch` call to the Anthropic Messages API — no SDK, zero-dependency
     preserved) for candidate RDAP base(s) each paired with a known-registered
     control domain, then runs each through `isAuthoritative()` (control 200 +
     gibberish 404) live.
**Only a verified base is stored**; an unverified guess, an API failure, or a
missing key (for a non-bootstrap TLD) all fall back to a `null` base
("can't check"). This holds Claude's guess to the exact bar `build-tlds.js` uses
for non-bootstrap bases — so the AI path can never manufacture a wrong
`taken`/`available`. The result carries `source: 'bootstrap' | 'ai'` so callers
can word the outcome correctly. The key is `ANTHROPIC_API_KEY` (env only), kept
deliberately separate from `config.json`'s dormant `apiKey` namespace (reserved
for a future keyed *price* provider); the model is `DOMAINSCOUT_AI_MODEL`
(default `claude-haiku-4-5` — a small factual lookup, and the answer is verified
live regardless). `src/rdap-verify.js` is the single home for the bootstrap lookup
and authority checks (`bootstrapBase`/`isLive`/`isAuthoritative`), shared by
`build-tlds.js` and the discovery path so the rules live in one place.

## WHOIS reserved-name cross-check (`src/whois.js`)

RDAP only knows *registered* names: a registry-**reserved**/blocked/premium name
has no registration record, so its RDAP query returns a bare `404` — identical to
a genuinely-free name (for some registries, e.g. nic.tv, byte-for-byte). RDAP
alone therefore reports reserved names as `available` (this was the `mahi.tv`
bug). The fix: after RDAP yields `available`, `bin/` calls `verifyAvailable()`
(zero-dep WHOIS over `node:net` TCP/43) to catch what RDAP can't see.

**It only ever REFINES `available` DOWNWARD, and only on a confident positive
signal** — `classifyDomain()` returns `reserved` (→ `reserved`) or `registered`
(→ `taken`) only for specific phrases; a timeout / unreachable server / ambiguous
/ "free" response leaves RDAP's `available` untouched. So the "a failure NEVER
reads as `taken`" invariant holds: WHOIS never manufactures a `taken`/`reserved`
from a failure, and never upgrades a non-`available` result. The reserved regex
is deliberately narrow (`reserved domain name`, `status: reserved`, …) so the
ubiquitous "All rights reserved" legalese can't flip free names to `reserved`.

WHOIS servers come from generated `data/whois.json` (`{ tld: whoisServer }`,
built by `build-tlds.js` from the IANA referral), with a live IANA-referral
fallback (`lookupWhoisServer`) for custom TLDs absent from the bundle. The check
runs inside the existing pool (concurrent, only on `available` results) and is
opt-out via `DOMAINSCOUT_NO_WHOIS` for a pure-RDAP run.

## Invariants — do not break these

- **A failure NEVER reads as `taken`.** Availability is decided *only* by HTTP
  status: `404 → available`, `200 → taken`, everything else (429/403/5xx,
  network error, timeout) → `error`. The WHOIS cross-check (above) extends this:
  it may only turn an `available` into `reserved`/`taken` on a confident WHOIS
  signal, never on a failure. This rule is load-bearing across `rdap.js`,
  `whois.js`, `fetchRetry.js`, and `build-tlds.js` — honor it in any change.
- **The pool worker must never throw/reject.** `pool()` relies on this so
  `Promise.all` can't short-circuit and every TLD keeps its index-aligned slot.
  Map failures to a result object instead of throwing.
- **`loadPriceMap()` always resolves**, falling back to a stale cache, then `{}`
  (every row degrades to `no-price`) rather than crashing the session.
- **TLDs are never silently dropped.** A TLD with no working RDAP server is
  `null` in `tlds.json` and surfaces as `unsupported` ("can't check", price
  shown) — never guessed. `renderTable` hides only confirmed-`taken` rows *by
  default* (the `output` toggles can reveal taken/error/unsupported but
  `available`/`no-price`/`reserved` are never hideable — surfacing a name that
  looks open but isn't is the whole point of the WHOIS check); `toJson` always
  emits everything.
  A user-*disabled* TLD is intentionally absent from the run but is surfaced in
  the `config` transparency view, not silently vanished.
- **`data/tlds.json` is generated and never edited at runtime.** All user TLD
  on/off + custom additions live in `config.json` under `tldOverrides` and are
  merged in-memory by `resolveEffectiveTlds`.

## Status lifecycle

RDAP/pool produce `available | taken | error | unsupported`; the WHOIS
cross-check can refine an `available` into `reserved` or `taken`. The merge step
in `bin/` (`deriveStatus`, exported from `render.js`) adds one derived status:
`available` + no price → **`no-price`** (reserved/taken never derive to
no-price). `render.js` owns display: `STATUS_ORDER` (available first,
reserved/taken last) and the `availabilityLabel` mapping (both `available` and
`no-price` display as "available" with the price cell carrying the difference;
`reserved` displays as "reserved").

## Price source — deliberate keyless choice

Prices come from **Porkbun's keyless public `pricing/get` endpoint** by design —
do **not** "fix" this back to a keyed provider. The API-key machinery
(`src/config.js`, `domainscout setup`, `DOMAINSCOUT_API_KEY`, and
`PROVIDER_NEEDS_KEY = false` in `bin/`) is intentionally dormant scaffolding kept
ready for a future keyed provider; with Porkbun it never gates a run.

## TLD list generation (`scripts/build-tlds.js`)

`data/tlds.json` (`{ tld: rdapBaseUrl | null }`) is generated, **not** hand-edited.
The script pulls the IANA RDAP bootstrap, merges manual ccTLD candidates, and
**verifies each base is authoritative** before including it: a guessed base must
return `200` for a known-registered control domain *and* `404` for a gibberish
name (a non-authoritative server that 404s everything would otherwise report
real domains as available). The same run also writes `data/whois.json`
(`{ tld: whoisServer }`, from the IANA referral) for the WHOIS cross-check.
To change the bundled set, edit `STARTER_TLDS` /
`MANUAL_CANDIDATES` / `CONTROL_DOMAINS` there and re-run `npm run build`. The
authoritative-base check itself (`isLive`/`isAuthoritative`) now lives in
`src/rdap-verify.js`, shared with the runtime AI-discovery path so both hold a
guessed base to the identical rule.

## On-disk state (two separate dirs)

- `~/.cache/domainscout/porkbun-prices.json` — price cache (24h TTL; delete to
  force refresh).
- `~/.config/domainscout/config.json` — mode 0600. Holds the API key (env var
  `DOMAINSCOUT_API_KEY` takes precedence) **and** the `tldOverrides` / `output`
  namespaces written by `config`. `setup` and `config` write disjoint namespaces
  through the same atomic `saveConfig`, so neither clobbers the other.
