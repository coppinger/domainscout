# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A zero-dependency Node CLI (ESM, Node >= 26) that checks one bare name across a
bundled set of TLDs and prints an aligned table of available extensions with
first-year registration prices. No build step for runtime — `bin/` calls
registry APIs directly.

`web/` is a Next.js frontend over the same engine (see "The web app" below). It
is a separate npm project with its own dependencies; the CLI itself stays
zero-dependency and `files: ["bin","src","data"]` keeps `web/` out of any publish.

## Commands

```sh
node bin/spelunk.js <name>          # run locally (no install) — sweeps every enabled TLD
node bin/spelunk.js <name>.<tld>    # single-TLD mode: check just that extension
node bin/spelunk.js <name> --json   # machine-readable: ALL statuses, not just available
                                        # --no-json / --color / --no-color override config defaults per run
node bin/spelunk.js config          # interactive arrow-key menu (TLD set, output defaults, transparency)
node bin/spelunk.js add <tld> [url] # add a custom TLD; omit url to let Claude find + verify the RDAP base
node bin/spelunk.js setup           # interactive API-key prompt (dormant — see below)
npm run build                           # regenerate data/tlds.json + data/whois.json (live, ~slow)
npm link                                # expose the bin globally as `spelunk`
npm test                                # offline test suite (node:test, mocked fetch + local sockets)
npm run test:live                       # adds opt-in real-network checks (SPELUNK_LIVE=1)

cd web && npm install                   # the frontend is a SEPARATE npm project
cd web && portless run npm run dev      # -> https://web.localhost
cd web && npm run build                 # production build (also typechecks)
cd web && npm run lint
```

Tests live in `test/` and use the built-in `node:test` runner (no dev deps).
`npm test` is fully offline/deterministic (global `fetch` stubbed; WHOIS tested
against an ephemeral local `net` server). `npm run test:live` additionally runs
`test/live.test.js`, which hits real RDAP/WHOIS — including the `mahi.tv`
reserved-name regression. `test/scout.test.js` pins the cascade's layer ordering
(it was untestable while it lived inline in `bin/`, which exports nothing).
There is **no linter** for the CLI; `web/` has eslint. For a quick manual smoke,
run the CLI against a known-taken name (e.g. `google`) and a likely-free one.

## Data flow

**`src/scout.js` owns the availability cascade** and is the shared core: `bin/`
and the web app are both thin shells over it. It exports `checkOne` (the
per-TLD cascade), `sweep` (fan-out + Fastly backfill, with an `onAvailability`
callback so a caller can stream results as they land) and `mergeRows` (attach
prices, derive `no-price`). It deliberately knows nothing about price — prices
come from one bulk fetch that can take ~15s cold, and coupling them would make
every verdict wait on it.

`bin/spelunk.js` is the CLI orchestrator. Per invocation it runs two
independent lookups concurrently via `Promise.all` (wall time = the slower one,
not the sum):

1. **Availability** — `sweep()` → `pool()` (`src/pool.js`) fans out over every
   TLD in `data/tlds.json` through a **3-layer source cascade** (each layer emits
   a verdict ONLY on a confident signal; ambiguity/failure → `unsupported`/`error`,
   never a guess):
   1. **RDAP** — when the TLD has a bundled base, `checkAvailability()`
      (`src/rdap.js`); a resulting `available` (RDAP 404) is cross-checked via
      WHOIS (`verifyAvailable()`, `src/whois.js`) — see the WHOIS section.
   2. **WHOIS-primary** — when the base is `null` (no bundled RDAP server),
      `classifyAvailability()` (`src/whois.js`) decides availability from WHOIS
      directly (free→available / registered→taken / reserved→reserved; ambiguous
      → `unsupported`). This is what now resolves RDAP-less ccTLDs (`.co`, `.gg`,
      `.us`, `.so`, …) keylessly.
   3. **Fastly backstop** (optional, keyed) — after the pool, `sweep()` fans
      per-domain `fastlyDomainStatus()` calls (`src/fastly.js`) through the same
      pool to resolve any TLD the keyless layers left as `unsupported`/`error`.
      It only fills gaps (never overrides a confident RDAP/WHOIS verdict) and is
      fail-soft (no key / any failure → no signal, keyless answer stands).
      Enabled by `SPELUNK_FASTLY_KEY` (a Fastly API token) — see below.
2. **Price** — `loadPriceMap()` (`src/price.js`) does one bulk fetch of Porkbun's
   pricing list, cached 24h. The cache is **injectable** —
   `loadPriceMap({ cache, log })` defaults to the exported `diskCache`
   (`~/.cache`, what the CLI has always used); the web app passes an in-memory
   one because serverless has no persistent disk. `log` defaults to
   `console.error` so CLI notices stay off stdout.

The availability + price results are merged by `mergeRows()` into one
`{ tld, status, price }` row per TLD, then handed to `renderTable()` /
`toJson()` (`src/render.js`). All
network calls go through `fetchWithRetry()` (`src/fetchRetry.js`): retry-once +
per-attempt `AbortSignal.timeout`.

Before the lookups, `bin/` calls `loadConfig()` and `resolveEffectiveTlds()`
(`src/config.js`) to apply the per-user override layer to the bundled TLD map,
and `resolveOutputDefaults()` to pick display defaults (CLI flags override per
run). The pool/price/merge code is unchanged by this — it just consumes the
*effective* map.

## Sweep vs. single-TLD mode

The one positional argument goes through `parseQuery()` (`src/query.js`, pure +
total): a bare name (`myidea`) sweeps the effective TLD set; `name.tld`
(`myidea.com`, `myidea.co.uk`) narrows the run to that ONE extension. Everything
downstream (pool, cascade, price merge, render) is mode-agnostic — single-TLD
mode just hands the pool a one-entry map. Three deliberate behaviors:

- **The map entry comes from `resolveTldBase()`, not `resolveEffectiveTlds()`** —
  same custom-over-bundled precedence, but *without* the disable step: naming an
  extension outright beats having switched it off for the default sweep. `bin/`
  prints a stderr note when it checks a disabled TLD so the override is visible.
- **An unknown TLD is not an error.** It resolves to a `null` base, i.e. the
  existing no-RDAP path (WHOIS-primary → Fastly backstop → `unsupported`), so
  `myidea.day` still gets a real answer. Only when nothing resolves it does
  `bin/` point at `spelunk add <tld>`.
- **The render hide-toggles are forced on** in single-TLD mode. `showTaken` &c.
  exist to keep a 30-row sweep readable; asking about one domain means asking for
  its verdict whatever it is (otherwise `spelunk google.com` would print "no
  available extensions found").

## The web app (`web/`)

Next.js 16 (App Router, Turbopack) + Tailwind v4 + shadcn. A separate npm
project with its own `package-lock.json` — **not** an npm workspace, so the root
package stays dependency-free and Vercel installs only what the frontend needs.

**`web/lib/spelunk.ts` is the only file that reaches across the repo
boundary.** It imports `../../src/*.js` and `../../data/*.json`, and — because
those are plain JS with no declarations — it is also where their signatures get
typed (via casts). If a signature in `src/` changes, fix it there and every call
site follows. Two config entries make the out-of-root imports work, and both are
required: `turbopack.root` (Turbopack won't resolve modules outside the project
root) and `outputFileTracingRoot` (the serverless bundle is traced from the
project dir, so `../src` and `../data` would otherwise be silently omitted).

`app/api/scout/route.ts` streams **SSE**, because a sweep takes seconds and a
blank spinner reads as broken. It must stay on `runtime = 'nodejs'` — WHOIS uses
`node:net` on port 43, which Edge cannot do. Events: `start`, `row`, `prices`,
`done`, `error`. **The client keys rows by TLD and upserts**, which is what makes
the ordering-free design work — the Fastly backstop re-emits rows it resolves,
and prices arrive as one late event that patches every row already on screen.
Prices are a separate event precisely so a cold ~15s Porkbun fetch never holds
back an availability verdict; the payload is trimmed to the sweep's TLDs (Porkbun
quotes ~1500).

Three deliberate differences from the CLI:

- **`config.json` is ignored entirely.** Per-user TLD overrides are a CLI concept;
  there is no "the user" on a shared server. The web app always uses the bundled
  set.
- **Rate limiting** (`lib/rate-limit.ts`) is an in-memory sliding window, ~10
  sweeps/min/IP. Per-instance and therefore leaky by design — it stops a naive
  script hammering registries in our name without adding Redis for a tool with a
  handful of users. Vercel's firewall is the upgrade path.
- **`reserved` rows are never hidden**, and only `taken`/`error`/`unsupported`
  sit behind the "Show everything" switch. Same reasoning as `renderTable`:
  surfacing a name that looks open but isn't is the whole point of the WHOIS
  cross-check.

Deploy: Vercel, **Root Directory `web/`**, with *Include source files outside of
the Root Directory* enabled. `web/package.json` pins `engines.node` to `24.x` —
the newest Vercel offers. The root package declares `node >= 26`, which Vercel
cannot satisfy; nothing the web app imports actually needs it, and Root
Directory = `web` means Vercel reads the web engines field, not the root one.

## User config & the `config` menu

`spelunk config` (`src/config-menu.js`) is an interactive, **zero-dependency
raw-mode** arrow-key menu. `src/config.js` is the pure data layer:
`loadConfig`/`saveConfig` (atomic read-modify-write; namespaces never clobber
each other), `resolveEffectiveTlds`, `resolveOutputDefaults`, `categorizeTlds`.

`config.json` holds three optional namespaces: `apiKey` (dormant, see below),
`tldOverrides` (`{ disabled: string[], custom: { tld: rdapBase|null } }`), and
`output` (`{ json, color, showTaken, showError, showUnsupported }`). `loadConfig`
normalizes a hand-mangled file rather than throwing, and preserves unknown keys.
The Fastly backstop token is **env-only** (`SPELUNK_FASTLY_KEY`) and is never
written here; the `config` menu surfaces whether it's set but cannot store it.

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
non-interactive `spelunk add <tld> [url]` command (`src/add-tld.js`) both end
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
for a future keyed *price* provider); the model is `SPELUNK_AI_MODEL`
(default `claude-haiku-4-5` — a small factual lookup, and the answer is verified
live regardless). `src/rdap-verify.js` is the single home for the bootstrap lookup
and authority checks (`bootstrapBase`/`isLive`/`isAuthoritative`), shared by
`build-tlds.js` and the discovery path so the rules live in one place.

## WHOIS — two roles (`src/whois.js`)

WHOIS (zero-dep, plain TCP/43 over `node:net`) serves two distinct purposes, both
governed by the same rule: **a verdict is emitted ONLY on a confident WHOIS
signal; a timeout / unreachable server / ambiguous response is "no signal".**
`classifyDomain()` is the shared pure classifier (→ `reserved` / `registered` /
`free` / `unknown`); the two entry points differ in what they do with it.

1. **`verifyAvailable()` — reserved-name cross-check (refine DOWNWARD).** RDAP
   only knows *registered* names: a registry-**reserved**/blocked/premium name has
   no registration record, so its RDAP query returns a bare `404` — identical to a
   genuinely-free name (for some registries, e.g. nic.tv, byte-for-byte). RDAP
   alone therefore reports reserved names as `available` (this was the `mahi.tv`
   bug). After RDAP yields `available`, `bin/` calls `verifyAvailable()` to catch
   what RDAP can't see. It only ever refines `available` → `reserved`/`taken`;
   ambiguous/free/failure leaves RDAP's `available` untouched.

2. **`classifyAvailability()` — WHOIS as a PRIMARY source.** For TLDs with no RDAP
   base (`null` in `tlds.json`), `bin/` decides availability from WHOIS outright:
   `free`→`available`, `registered`→`taken`, `reserved`→`reserved`, and crucially
   `unknown`/empty→`unsupported` ("can't check"). This is what resolves RDAP-less
   ccTLDs (`.co`, `.gg`, `.us`, `.so`, …) keylessly. It never manufactures a
   `taken`/`available` from a failure — ambiguity stays `unsupported`.

The reserved/registered regexes in `classifyDomain()` are deliberately narrow
(`reserved domain name`, `status: reserved`, dated registration metadata, plus a
few registry-specific phrases like CIDR's `registered until` and DENIC's
`status: connect`) so the ubiquitous "All rights reserved" legalese can't flip
free names, and a not-found boilerplate can't read as registered.

WHOIS servers come from generated `data/whois.json` (`{ tld: whoisServer }`,
built by `build-tlds.js` from the IANA referral), with a live IANA-referral
fallback (`lookupWhoisServer`) for custom TLDs absent from the bundle. Both roles
run inside the existing pool and are opt-out via `SPELUNK_NO_WHOIS` (which
makes null-base TLDs go straight to `unsupported` / the Fastly backstop).

## Fastly backstop (`src/fastly.js`) — optional keyed universal source

When RDAP and WHOIS-primary both leave a TLD as `unsupported`/`error` (stubborn
ccTLD registries with an unparseable WHOIS format, e.g. `.de`/`.it`/`.eu`/`.es`),
an optional **Fastly Domain Research API** lookup fills the gap. This is the
successor to the now-deprecated Domainr API (Fastly acquired Domainr); it serves
the same `status` token vocabulary. After the pool, `bin/` collects every gap and
fans a **per-domain `fastlyDomainStatus()` call** through the same pool —
`GET https://api.fastly.com/domain-management/v1/tools/status?domain=<d>` with a
`Fastly-Key` header (Fastly takes ONE domain per request, unlike Domainr's old
comma-separated `/v2/status`). It maps the space-delimited tokens conservatively
(`mapFastlyStatus`: `active`→taken, `reserved`→reserved,
`inactive`/`premium`/`priced`→available, anything else→`unsupported`).

It is **gap-fill only**: it never overrides a confident RDAP/WHOIS verdict, and
it is fail-soft (no key, non-200, or any error → `unsupported` (no signal) → the
keyless answer stands). The token is **env-only** — `SPELUNK_FASTLY_KEY`,
read by `loadFastlyKey()` and deliberately **never written to `config.json`** (a
secret stays in the environment where the user controls its lifetime); it's kept
separate from the dormant price `apiKey` and from `ANTHROPIC_API_KEY`. The
`config` menu's "Fastly backstop" entry is read-only: it reports whether the env
var is set and how to export it, but cannot store it. Note the Fastly Domain
Research product is disabled by default and must be enabled on a Fastly account
before a token works. Without a token the tool runs RDAP + WHOIS exactly as
before.

## Invariants — do not break these

- **A failure NEVER reads as `taken`.** RDAP availability is decided *only* by
  HTTP status: `404 → available`, `200 → taken`, everything else (429/403/5xx,
  network error, timeout) → `error`. Every other source is held to the same bar:
  the WHOIS cross-check may only refine `available` → `reserved`/`taken` on a
  confident signal; WHOIS-primary and the Fastly backstop only emit a verdict on
  a confident signal and otherwise yield `unsupported`. No source ever
  manufactures a `taken`/`available`/`reserved` from a failure or ambiguity. This
  rule is load-bearing across `scout.js`, `rdap.js`, `whois.js`, `fastly.js`,
  `fetchRetry.js`, and `build-tlds.js` — honor it in any change.
- **`bin/` and `web/` must never fork the cascade.** Both go through
  `src/scout.js`. If you find yourself reimplementing the RDAP → WHOIS → Fastly
  ordering in a route handler, put it in `scout.js` instead.
- **The pool worker must never throw/reject.** `pool()` relies on this so
  `Promise.all` can't short-circuit and every TLD keeps its index-aligned slot.
  Map failures to a result object instead of throwing.
- **`loadPriceMap()` always resolves**, falling back to a stale cache, then `{}`
  (every row degrades to `no-price`) rather than crashing the session.
- **TLDs are never silently dropped.** A TLD with no working RDAP server is
  `null` in `tlds.json`; at runtime it is resolved by WHOIS-primary (then the
  Fastly backstop if keyed), and only surfaces as `unsupported` ("can't check",
  price shown) when *no* source returns a confident verdict — never guessed.
  `renderTable` hides only confirmed-`taken` rows *by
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

The source cascade produces `available | taken | error | unsupported`: RDAP/pool
and WHOIS-primary set the base verdict, the WHOIS cross-check can refine an RDAP
`available` into `reserved` or `taken`, and the Fastly backstop can turn an
`unsupported`/`error` into `available`/`taken`/`reserved`. The merge step
in `bin/` (`deriveStatus`, exported from `render.js`) adds one derived status:
`available` + no price → **`no-price`** (reserved/taken never derive to
no-price). `render.js` owns display: `STATUS_ORDER` (available first,
reserved/taken last) and the `availabilityLabel` mapping (both `available` and
`no-price` display as "available" with the price cell carrying the difference;
`reserved` displays as "reserved").

## Price source — deliberate keyless choice

Prices come from **Porkbun's keyless public `pricing/get` endpoint** by design —
do **not** "fix" this back to a keyed provider. The API-key machinery
(`src/config.js`, `spelunk setup`, `SPELUNK_API_KEY`, and
`PROVIDER_NEEDS_KEY = false` in `bin/`) is intentionally dormant scaffolding kept
ready for a future keyed provider; with Porkbun it never gates a run.

**Parse every price through `parsePrice()` (`src/price.js`) — never `Number()`.**
Porkbun quotes prices as **strings** and comma-groups anything over $999
(`.car` → `"2,060.25"`). A bare `Number()` yields `NaN` on those, which reads as
"no price known" — so the ten priciest TLDs in the catalogue (`.car`, `.cars`,
`.auto`, `.security`, `.protection`, `.country`, `.sexy`, `.vana`, `.lotto`,
`.pr`) silently showed as `no-price` in the CLI and **"not sold"** in `/tld-list`.
`parsePrice` strips separators only from a correctly-grouped decimal and returns
`null` for anything else (a European `"2.060,25"`, stray text), because a price
wrong by 1000x is worse than a missing one — the same "no verdict from an
ambiguous signal" rule the availability sources follow. It is the one thing
`web/scripts/seed-tlds.mjs` imports from `src/`: a private copy of this parser is
exactly how the bug came to live in two places at once. `test/price.test.js`
pins it.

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

- `~/.cache/spelunk/porkbun-prices.json` — price cache (24h TTL; delete to
  force refresh).
- `~/.config/spelunk/config.json` — mode 0600. Holds the dormant price
  `apiKey` (env `SPELUNK_API_KEY` precedence) and the `tldOverrides` /
  `output` namespaces written by `config`. The Fastly backstop token is NOT
  stored here — it's env-only (`SPELUNK_FASTLY_KEY`). `setup` and `config`
  write disjoint namespaces through the same atomic `saveConfig`, so neither
  clobbers the other.

The web app writes neither: prices live in module memory (`web/lib/prices.ts`)
and there is no per-user config. It reads `SPELUNK_FASTLY_KEY` and
`SPELUNK_NO_WHOIS` from the environment like the CLI does.

Relevant env vars: `SPELUNK_FASTLY_KEY` (Fastly Domain Research backstop token),
`SPELUNK_NO_WHOIS` (skip all WHOIS — null-base TLDs go straight to the
backstop/`unsupported`), `SPELUNK_API_KEY` (dormant price key),
`ANTHROPIC_API_KEY` + `SPELUNK_AI_MODEL` (custom-TLD RDAP discovery).
