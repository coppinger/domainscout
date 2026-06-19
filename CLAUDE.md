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
node bin/domainscout.js setup           # interactive API-key prompt (dormant — see below)
npm run build                           # regenerate data/tlds.json (live network calls, ~slow)
npm link                                # expose the `domainscout` bin globally
```

There are **no tests and no linter**. Verify changes by running the CLI against a
known-taken name (e.g. `google`) and a likely-free one.

## Data flow

`bin/domainscout.js` is the orchestrator. Per invocation it runs two independent
lookups concurrently via `Promise.all` (wall time = the slower one, not the sum):

1. **Availability** — `pool()` (`src/pool.js`) fans out over every TLD in
   `data/tlds.json`, calling `checkAvailability()` (`src/rdap.js`) per TLD.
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

## Invariants — do not break these

- **A failure NEVER reads as `taken`.** Availability is decided *only* by HTTP
  status: `404 → available`, `200 → taken`, everything else (429/403/5xx,
  network error, timeout) → `error`. This rule is load-bearing across `rdap.js`,
  `fetchRetry.js`, and `build-tlds.js` — honor it in any change to those.
- **The pool worker must never throw/reject.** `pool()` relies on this so
  `Promise.all` can't short-circuit and every TLD keeps its index-aligned slot.
  Map failures to a result object instead of throwing.
- **`loadPriceMap()` always resolves**, falling back to a stale cache, then `{}`
  (every row degrades to `no-price`) rather than crashing the session.
- **TLDs are never silently dropped.** A TLD with no working RDAP server is
  `null` in `tlds.json` and surfaces as `unsupported` ("can't check", price
  shown) — never guessed. `renderTable` hides only confirmed-`taken` rows *by
  default* (the `output` toggles can reveal taken/error/unsupported but
  `available`/`no-price` are never hideable); `toJson` always emits everything.
  A user-*disabled* TLD is intentionally absent from the run but is surfaced in
  the `config` transparency view, not silently vanished.
- **`data/tlds.json` is generated and never edited at runtime.** All user TLD
  on/off + custom additions live in `config.json` under `tldOverrides` and are
  merged in-memory by `resolveEffectiveTlds`.

## Status lifecycle

RDAP/pool produce `available | taken | error | unsupported`. The merge step in
`bin/` adds one derived status: `available` + no price → **`no-price`**.
`render.js` owns display: `STATUS_ORDER` (available first, taken last) and the
`availabilityLabel` mapping (both `available` and `no-price` display as
"available"; the price cell carries the difference).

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
real domains as available). To change the bundled set, edit `STARTER_TLDS` /
`MANUAL_CANDIDATES` / `CONTROL_DOMAINS` there and re-run `npm run build`.

## On-disk state (two separate dirs)

- `~/.cache/domainscout/porkbun-prices.json` — price cache (24h TTL; delete to
  force refresh).
- `~/.config/domainscout/config.json` — mode 0600. Holds the API key (env var
  `DOMAINSCOUT_API_KEY` takes precedence) **and** the `tldOverrides` / `output`
  namespaces written by `config`. `setup` and `config` write disjoint namespaces
  through the same atomic `saveConfig`, so neither clobbers the other.
