# domainscout

A fast command-line tool for checking domain availability during a naming
session. Type one candidate name and instantly see which extensions are open,
each with its first-year registration price, in a clean terminal table.

```
$ domainscout quillstride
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
quillstride.co   can't check    $9.58
quillstride.gg   can't check   $51.80
quillstride.me   can't check    $8.80
```

## Install

Requires **Node.js >= 26**. No dependencies.

```sh
git clone <repo> && cd domainscout
npm link        # or: node bin/domainscout.js <name>
```

## Usage

```sh
domainscout <name>          # check one name across every bundled extension
domainscout <name> --json   # machine-readable output (all statuses)
domainscout <name> --no-json # force the table when JSON is your default
domainscout <name> --color  # / --no-color: override the configured color default
domainscout add <tld>       # add a custom TLD; Claude finds + verifies its RDAP server
domainscout add <tld> <url> # ...or give the RDAP base URL yourself
domainscout config          # interactive menu: TLD set, output defaults, transparency view
domainscout setup           # optional: store an API key for a keyed price source
```

`<name>` is the bare name with no extension (e.g. `myidea`, not `myidea.com`).
Confirmed-taken extensions are hidden — the point is spotting open names fast.

## Configuration

`domainscout config` opens an interactive, arrow-key menu (no dependencies) to
tailor a run. Settings are stored in `~/.config/domainscout/config.json` and
layered over the bundled defaults — the generated `data/tlds.json` is never
touched. Explicit CLI flags (`--json`, `--no-json`, `--color`, `--no-color`)
always override the saved defaults for a single run.

- **Manage TLDs** — enable/disable which extensions get checked, and add your own
  custom TLD. Give its RDAP base URL, or leave it blank to have domainscout find
  it. It first checks the **IANA RDAP bootstrap** — the authoritative registry
  that covers every gTLD (`.day`, `.app`, `.dev`, …), no API key needed. For the
  ccTLDs the bootstrap omits, if `ANTHROPIC_API_KEY` is set Claude looks up the
  server as a fallback. Either way domainscout **verifies the answer live** before
  trusting it (a bootstrap base must answer RDAP; a Claude guess must resolve a
  known-registered control domain *and* 404 a gibberish name) — an unverified
  result is stored as "can't check", never as a real availability source. Set
  `DOMAINSCOUT_AI_MODEL` to pick a different fallback model (default
  `claude-haiku-4-5`; e.g. `claude-opus-4-8` is more capable).

  Prefer one command? `domainscout add day` does the same from the shell —
  bootstrap first, Claude as fallback — or pass the base URL yourself with
  `domainscout add day https://pubapi.registry.google/rdap/`. Either way the
  verified-or-"can't check" rule above still holds.
- **Output defaults** — default to JSON, colorize the table, and choose whether
  `taken` / `error` / `can't check` rows appear (`available` is always shown).
- **Behind the scenes** — a read-only view of the effective set: which TLDs will
  actually be checked (RDAP base present), which can't be (no RDAP base), and
  which you've disabled. Piping `domainscout config` to a non-terminal prints
  this view directly.

## How it works

- **Availability** comes from **RDAP** (the modern WHOIS), queried directly
  against each registry. No API key. `404 → available`, `200 → taken`. A failed
  or timed-out check is reported as `error`, **never** as taken.
- **Price** comes from **Porkbun's** public pricing list (first-year
  registration price, USD). It is fetched once and cached locally for 24h, so
  the first run is slow (~15s) but every run after is sub-second.
- Both lookups run **concurrently** with a fixed concurrency pool; each request
  retries once then is skipped on error/timeout. The whole table is printed at
  once after every lookup finishes.

## Status markers

| Marker        | Meaning                                                              |
| ------------- | ------------------------------------------------------------------- |
| `available`   | RDAP says the domain is unregistered.                               |
| `can't check` | No working RDAP server for this TLD — availability is unknown. The price is still shown. |
| `error`       | The RDAP check failed (timeout / rate-limit / server error). Never means "taken". |
| `n/a` (price) | The domain is available but the price source has no entry for it.    |

Extensions are never silently dropped on failure — they appear with a marker so
you don't lose an option.

## Coverage & caveats

- **Bundled extensions:** `com net org io ai dev app xyz co me tv sh gg uk`.
  Of these, `.co`, `.me`, and `.gg` have no working public RDAP server, so they
  ship as **`can't check`** (price shown, availability unknown) rather than
  guessing — go confirm those manually.
- **Prices are Porkbun's retail rates**, not a market minimum. Treat them as a
  ballpark for the first-year cost.
- A `404` during a new-gTLD sunrise/landrush can read as `available` while
  registration is actually restricted; a domain in redemption/pending-delete
  reads as `taken` (it can't be freshly registered yet). Both are acceptable
  for a quick brainstorm check.
- To force a price refresh, delete the cache: `~/.cache/domainscout/`.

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
