import { loadConfig, saveConfig, CONFIG_FILE } from './config.js';
import { discoverRdapBase, normalizeBase, aiKey, aiModel } from './tld-discovery.js';

// Non-interactive `domainscout add <tld> [rdapBase]` — the scriptable sibling of
// the config menu's "add custom" flow (config-menu.js#addCustomInterlude). Same
// SUGGEST-then-VERIFY contract, just without raw mode or prompts:
//
//   • An explicit base is stored only if it's a valid https URL.
//   • A blank base lets Claude find it (src/tld-discovery.js), and the discovered
//     base is stored ONLY if it verifies live as authoritative.
//   • Anything unverified, any failure, or a missing ANTHROPIC_API_KEY falls back
//     to a null base ("can't check") — never a guessed taken/available.
//
// Writes config.json's tldOverrides namespace through saveConfig (read-modify-
// write), exactly like the menu, so the two entry points stay interchangeable.

const TLD_RE = /^[a-z0-9-]{2,}$/; // same shape the menu's manual entry accepts

// Bare host for display only (the stored base keeps its full path + trailing /).
function hostOf(base) {
  try {
    return new URL(base).host;
  } catch {
    return base;
  }
}

// Persist `tld -> base` into tldOverrides.custom and re-enable it (adding a TLD
// that was previously disabled turns it back on, matching the menu).
async function persist(tld, base) {
  const config = await loadConfig();
  const custom = { ...config.tldOverrides.custom, [tld]: base };
  const disabled = config.tldOverrides.disabled.filter((t) => t !== tld);
  await saveConfig({ tldOverrides: { ...config.tldOverrides, custom, disabled } });
}

export async function runAdd(argv, { bundledTlds = {} } = {}) {
  const tld = (argv[0] ?? '').trim().toLowerCase().replace(/^\./, '');
  if (!TLD_RE.test(tld)) {
    console.error('Usage: domainscout add <tld> [rdapBaseUrl]');
    console.error('  <tld>  bare extension, no dot, e.g. "tv" or "ai"');
    console.error('  leave the URL off to have Claude find the RDAP server (needs ANTHROPIC_API_KEY)');
    process.exit(2);
  }

  const rawBase = (argv[1] ?? '').trim();

  // Already bundled with a working RDAP base and no override requested: nothing
  // to discover. Re-enable it if the user had disabled it, else just say so —
  // never burn a Claude call on a TLD we already check.
  if (!rawBase && bundledTlds[tld] != null) {
    const config = await loadConfig();
    if (config.tldOverrides.disabled.includes(tld)) {
      const disabled = config.tldOverrides.disabled.filter((t) => t !== tld);
      await saveConfig({ tldOverrides: { ...config.tldOverrides, disabled } });
      console.log(`.${tld} is already bundled — re-enabled it (was disabled).`);
    } else {
      console.log(`.${tld} is already bundled and enabled (${hostOf(bundledTlds[tld])}). Nothing to do.`);
    }
    return;
  }

  let base;
  if (rawBase) {
    // Explicit base: validate to the stored shape (https + trailing slash). Not
    // verified live here — the user asserted it, same as typing it in the menu.
    base = normalizeBase(rawBase);
    if (!base) {
      console.error(`"${rawBase}" is not a valid https RDAP base URL.`);
      process.exit(2);
    }
    console.log(`Adding .${tld} -> ${hostOf(base)} (as given).`);
  } else {
    // No base given: discover it. The IANA bootstrap is tried first (covers all
    // gTLDs, no key needed); Claude is the fallback for TLDs it omits.
    console.log(
      aiKey()
        ? `Looking up .${tld}'s RDAP server (IANA bootstrap, then Claude ${aiModel()} if needed), verifying it live…`
        : `Looking up .${tld}'s RDAP server in the IANA bootstrap, verifying it live…`,
    );
    const result = await discoverRdapBase(tld);
    if (result.ok) {
      if (result.source === 'bootstrap') {
        console.log(`Found in the IANA bootstrap: ${hostOf(result.base)} (verified live).`);
      } else {
        console.log(`Verified: ${hostOf(result.base)} (Claude's guess, checked against ${result.controlDomain}).`);
        if (result.notes) console.log(`Note: ${result.notes}`);
      }
      base = result.base;
    } else if (result.reason === 'no-key') {
      console.log(`.${tld} isn't in the IANA bootstrap and no ANTHROPIC_API_KEY is set — adding it as "can't check".`);
      console.log('Set ANTHROPIC_API_KEY to have Claude find it, or pass the RDAP base URL explicitly:');
      console.log(`  domainscout add ${tld} https://rdap.example/`);
      base = null;
    } else if (result.reason === 'unverified') {
      const guess = result.candidates?.[0]?.rdapBase;
      console.log(`Claude suggested a server but it did not verify as authoritative — adding .${tld} as "can't check" to stay safe.`);
      if (guess) console.log(`(unverified guess: ${guess} — pass it explicitly if you trust it: domainscout add ${tld} <url>)`);
      base = null;
    } else {
      const why = result.reason === 'request-failed' ? (result.error?.message ?? 'request failed') : result.reason;
      console.log(`Couldn't determine an RDAP server (${why}) — adding .${tld} as "can't check".`);
      base = null;
    }
  }

  await persist(tld, base);

  if (base) {
    console.log(`\nAdded .${tld}. It will be checked on your next run.`);
  } else {
    console.log(`\nAdded .${tld} as "can't check" (no verified RDAP base). It shows as "can't check" until you set one:`);
    console.log(`  domainscout add ${tld} https://rdap.example/`);
  }
  console.log(`Saved to ${CONFIG_FILE}.`);
}
