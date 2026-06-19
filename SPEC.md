# domainscout — v0 spec

domainscout is a command-line tool for checking domain name availability. Type one candidate name and instantly see which extensions are open, each with its first-year registration price, in a clean terminal table. Built for the brainstorm loop: name in, available domains out.

## Who it's for
Indie hackers and founders who want a fast, go-to CLI for the minor annoyance of finding an open domain during a naming session. Published out in the open.

## Vision & v0 goal
Vision: a go-to command-line tool for indie hackers to quickly find available domains without leaving the terminal.
v0 goal: use it yourself for one real naming session — type a name, get every available extension with prices, fast enough to trust mid-brainstorm.

## Scope
**Ships in v0**
- Single-name lookup command — type one name, get availability across every extension.
- Availability check per extension — query each TLD, mark available or taken.
- Show registration price — display first-year price alongside each available extension.
- Concurrent extension queries — fetch all TLDs in parallel so a check stays fast.

**Deferred** (out of v0)
- Registrar deep links — direct buy link per available domain (next)
- Filter by extension set — limit to classics or a custom TLD list (next)
- Batch list input — pipe in multiple candidates and compare at once (next)
- Highlight cheap available domains — flag best-value open extensions (later)
- Clean ranked results output — sort available first, classics on top (later)

## User journeys
- An indie hacker types one project-name candidate and instantly sees every available domain extension with its price.

## Stack
- Backend — Node / Express: Node CLI ships fast and queries domain availability APIs easily. (No server runs in v0 — the CLI calls APIs directly.)

## Key decisions

### Data source
- Hybrid single provider for availability + price — bundling both in one source delivers the core promise without stitching two flaky sources together.
- Match the provider's extension coverage, with easy defaults to exclude some — 'every extension' is bounded by what the source can price anyway; matching it avoids dead queries and missing prices.
- RDAP plus a price source backs the checks — pins cost, rate limits, TLD coverage, and the price feature; hard to swap once output and parsing are built around it.
- Cache the fetched TLD list locally — a bundled list ships fastest for a single naming session; refresh later.

### Architecture
- Direct from CLI, no Express backend — for a personal v0, a server is dead weight; direct calls are simpler, faster, and nothing to deploy.

### Secrets
- Interactive setup prompt for the API key (env var convention) — published out in the open, so a bundled key would leak; an env var is the standard safe CLI pattern.

### Core loop
- Fixed concurrency pool for parallel queries — keeps it fast while respecting the API's rate limits.
- Wait then dump a single sorted table — one clean table scans easier than results flickering in random order; with a cap the wait stays sub-second.
- Retry once then skip on error/timeout — honest results matter; never imply a TLD is taken when it just failed.
- Show TLDs that error or lack a price, marked with status — silently dropping them hides options.

### Output
- Available-only list, aligned table — spotting an open name fast is the whole point; ranking and highlighting are later items.
- Positional argument for the name — fastest path for the one-name brainstorm loop.
- Add a --json flag for machine-readable output — keeps the door open for batch/pipe features without bloating v0.

## Open risks & unresolved
- RDAP-plus-price-source choice locks in cost, rate limits, and TLD coverage — confirm the chosen price source actually covers the RDAP-checkable TLDs before building output/parsing around it; it's hard to swap later.
