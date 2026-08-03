# spelunk

A fast command-line tool for checking domain availability during a naming
session. Type one candidate name and instantly see which extensions are open,
each with its first-year registration price, in a clean terminal table.

```
$ spelunk quillstride
DOMAIN           AVAILABILITY   PRICE
quillstride.ai   available     $82.70
quillstride.app  available     $10.81
quillstride.com  available     $11.08
quillstride.dev  available     $10.81
quillstride.io   available     $28.12
quillstride.net  available     $12.52
quillstride.org  available      $7.98
quillstride.sh   available     $31.20
quillstride.tv   available     $26.26
quillstride.uk   available      $5.66
quillstride.xyz  available      $1.00
quillstride.co   available      $9.58
quillstride.gg   available     $51.80
quillstride.me   available      $8.80
```

## Install

Requires **Node.js >= 26**. No dependencies.

```sh
git clone <repo> && cd spelunk
npm link        # or: node bin/spelunk.js <name>
```

`npm link` installs two names for the same command: **`spelunk`** (what the
examples below use) and the shorter `sp`. They're interchangeable.

## Usage

```sh
spelunk <name>          # check one name across every bundled extension
spelunk <name>.<tld>    # check just that one extension, e.g. myidea.com
spelunk <name> --json   # machine-readable output (all statuses)
spelunk <name> --no-json # force the table when JSON is your default
spelunk <name> --color  # / --no-color: override the configured color default
spelunk add <tld>       # add a custom TLD; Claude finds + verifies its RDAP server
spelunk add <tld> <url> # ...or give the RDAP base URL yourself
spelunk config          # interactive menu: TLD set, output defaults, transparency view
spelunk setup           # optional: store an API key for a keyed price source
```

Give a bare name (`spelunk myidea`) to sweep every enabled extension;
confirmed-taken ones are hidden — the point is spotting open names fast.

Add the extension (`spelunk myidea.com`) to check just that one domain. The
row is always shown, taken or not, and asking for an extension you've disabled in
`config` checks it anyway (it says so). Extensions that aren't in the bundled set
are still attempted via WHOIS; if nothing can resolve one, spelunk points you
at `spelunk add <tld>` instead of guessing.

## Configuration

`spelunk config` opens an interactive, arrow-key menu (no dependencies) to
tailor a run. Settings are stored in `~/.config/spelunk/config.json` and
layered over the bundled defaults — the generated `data/tlds.json` is never
touched. Explicit CLI flags (`--json`, `--no-json`, `--color`, `--no-color`)
always override the saved defaults for a single run.

- **Manage TLDs** — enable/disable which extensions get checked, and add your own
  custom TLD. Give its RDAP base URL, or leave it blank to have spelunk find
  it. It first checks the **IANA RDAP bootstrap** — the authoritative registry
  that covers every gTLD (`.day`, `.app`, `.dev`, …), no API key needed. For the
  ccTLDs the bootstrap omits, if `ANTHROPIC_API_KEY` is set Claude looks up the
  server as a fallback. Either way spelunk **verifies the answer live** before
  trusting it (a bootstrap base must answer RDAP; a Claude guess must resolve a
  known-registered control domain *and* 404 a gibberish name) — an unverified
  result is stored as "can't check", never as a real availability source. Set
  `SPELUNK_AI_MODEL` to pick a different fallback model (default
  `claude-haiku-4-5`; e.g. `claude-opus-4-8` is more capable).

  Prefer one command? `spelunk add day` does the same from the shell —
  bootstrap first, Claude as fallback — or pass the base URL yourself with
  `spelunk add day https://pubapi.registry.google/rdap/`. Either way the
  verified-or-"can't check" rule above still holds.
- **Output defaults** — default to JSON, colorize the table, and choose whether
  `taken` / `error` / `can't check` rows appear (`available` is always shown).
- **Behind the scenes** — a read-only view of the effective set: which TLDs will
  actually be checked (RDAP base present), which can't be (no RDAP base), and
  which you've disabled. Piping `spelunk config` to a non-terminal prints
  this view directly.

## How it works

- **Availability** is resolved by a three-layer cascade. Each layer only emits a
  verdict on a confident signal — anything ambiguous, failed, or timed out stays
  `can't check`/`error`, **never** a guess:
  1. **RDAP** (the modern WHOIS), queried directly against each registry for any
     TLD with a bundled RDAP server. No API key. `404 → available`,
     `200 → taken`. An RDAP `available` is then cross-checked over WHOIS to catch
     reserved/premium names that RDAP can't see.
  2. **WHOIS** (keyless) for TLDs with no RDAP server. spelunk queries the
     registry's WHOIS directly and classifies the response — not-found →
     `available`, registration metadata → `taken`, reserved phrases → `reserved`,
     anything ambiguous stays `can't check`. This now resolves most ccTLDs
     (`.co`, `.gg`, `.us`, `.ca`, `.so`, …) that previously read as `can't check`.
  3. **Fastly Domain Research** (optional, keyed) — a universal availability API
     that fills any TLD the keyless layers left as `can't check`/`error`. Set
     `SPELUNK_FASTLY_KEY` (a Fastly API token) to enable it; without the
     token, spelunk just uses RDAP + WHOIS. It only fills gaps — never
     overriding a confident RDAP/WHOIS verdict — and any failure is fail-soft (no
     signal). (This is the successor to the now-deprecated Domainr API, which
     Fastly acquired.)
- **Price** comes from **Porkbun's** public pricing list (first-year
  registration price, USD). It is fetched once and cached locally for 24h, so
  the first run is slow (~15s) but every run after is sub-second.
- Both lookups run **concurrently** with a fixed concurrency pool; each request
  retries once then is skipped on error/timeout. The whole table is printed at
  once after every lookup finishes.

## Status markers

| Marker        | Meaning                                                              |
| ------------- | ------------------------------------------------------------------- |
| `available`   | RDAP or WHOIS says the domain is unregistered.                      |
| `reserved`    | WHOIS reports the name as registry-reserved/blocked — not freely registrable. |
| `can't check` | No layer returned a confident signal for this TLD — availability is unknown. The price is still shown. |
| `error`       | The availability check failed (timeout / rate-limit / server error). Never means "taken". |
| `n/a` (price) | The domain is available but the price source has no entry for it.    |

Extensions are never silently dropped on failure — they appear with a marker so
you don't lose an option.

## Coverage & caveats

- **Bundled extensions** (34): `com net org io ai dev app xyz co me tv sh gg uk
  info biz tech cloud site online store shop blog design media so us ca eu de fr
  nl es it`. The ones without a public RDAP server (e.g. `.co`, `.gg`, `.us`,
  `.ca`) are now resolved keylessly over WHOIS instead of showing `can't check`.
  A TLD that no layer can confidently resolve still ships as **`can't check`**
  (price shown, availability unknown) rather than guessing — set
  `SPELUNK_FASTLY_KEY` for the optional Fastly Domain Research backstop to
  close most of those gaps.
- **Prices are Porkbun's retail rates**, not a market minimum. Treat them as a
  ballpark for the first-year cost.
- A `404` during a new-gTLD sunrise/landrush can read as `available` while
  registration is actually restricted; a domain in redemption/pending-delete
  reads as `taken` (it can't be freshly registered yet). Both are acceptable
  for a quick brainstorm check.
- To force a price refresh, delete the cache: `~/.cache/spelunk/`.

## Maintenance

The bundled `data/tlds.json` (extension → RDAP server) is generated and
**verified live** by:

```sh
npm run build
```

This downloads the IANA RDAP bootstrap, merges known ccTLD servers, and confirms
each one is authoritative (a known-registered control domain returns `200`)
before including it — so a stale or wrong server can never report a registered
domain as available.
