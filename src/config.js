import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { readEnv } from './env.js';

// User configuration for spelunk. One JSON file holds three independent
// concerns, all optional (absence => default):
//   apiKey        — dormant key machinery for a future keyed price source
//                   (the default Porkbun source is keyless; see
//                   PROVIDER_NEEDS_KEY in bin/spelunk.js).
//   tldOverrides  — a per-user LAYER over the generated, bundled data/tlds.json:
//                   which bundled TLDs are disabled, plus custom TLDs to add.
//                   data/tlds.json is generated and is NEVER edited by this code.
//   output        — display defaults (json/color/which statuses the table shows).
//
// Every reader here degrades rather than throwing: a missing or hand-mangled
// config file must never crash a session.

const ENV_KEY = 'API_KEY';
const CONFIG_DIR = join(homedir(), '.config', 'spelunk');
export const CONFIG_FILE = join(CONFIG_DIR, 'config.json');

// Pre-rename location, read-only. Someone who configured this tool back when it
// was `domainscout` keeps their TLD overrides and output prefs across the
// rename instead of silently reverting to defaults. Writes always target
// CONFIG_FILE, so the first save through `spelunk config` migrates them over.
const LEGACY_CONFIG_FILE = join(homedir(), '.config', 'domainscout', 'config.json');

// Config file as text, current location preferred. Rejects like readFile when
// neither exists — every caller already treats that as "no config".
async function readConfigText() {
  try {
    return await readFile(CONFIG_FILE, 'utf8');
  } catch {
    return await readFile(LEGACY_CONFIG_FILE, 'utf8');
  }
}

// Single source of truth for defaults. DEFAULT_OUTPUT reproduces today's
// no-config table behavior (taken hidden; error + unsupported shown). color is
// a default-on preference but bin/ force-disables it when stdout isn't a TTY, so
// piped output stays byte-identical to before this feature existed.
const DEFAULT_OUTPUT = {
  json: false,
  color: true,
  showTaken: false,
  showError: true,
  showUnsupported: true,
};
const DEFAULT_TLD_OVERRIDES = { disabled: [], custom: {} };

// ── API key (unchanged behavior) ───────────────────────────────────────────

// Resolution order: env var wins (CI / power users), else the config file
// written by `spelunk setup`. Returns null when neither is set.
export async function loadKey() {
  const fromEnv = readEnv(ENV_KEY);
  if (fromEnv) return fromEnv;
  try {
    const cfg = JSON.parse(await readConfigText());
    return cfg.apiKey ?? null;
  } catch {
    return null;
  }
}

// Fastly Domain Research API token — the universal availability backstop (the
// successor to the deprecated Domainr API). ENV-ONLY by design: it is never
// written to config.json (unlike the dormant price `apiKey`), so a secret stays
// in the environment where the user controls its lifetime. Returns null when
// unset, in which case the backstop is skipped and the run uses RDAP + WHOIS
// only. `config` surfaces whether it's set but cannot store it.
export async function loadFastlyKey() {
  return readEnv('FASTLY_KEY') ?? null;
}

// Interactive setup. Because the default source is keyless, the key is optional
// here; the prompt + env-var/config mechanism is in place for keyed providers.
export async function runSetup() {
  const rl = readline.createInterface({ input, output });
  try {
    console.log('spelunk setup');
    console.log('The default price source (Porkbun) needs no API key — leave blank to skip.');
    const key = (await rl.question('API key (optional, stored for keyed price sources): ')).trim();
    if (key) {
      await saveConfig({ apiKey: key });
      console.log(`Saved to ${CONFIG_FILE} (mode 0600).`);
      console.log(`You can also set SPELUNK_${ENV_KEY} in your environment instead.`);
    } else {
      console.log('No key entered — nothing stored. Porkbun pricing works without one.');
    }
  } finally {
    rl.close();
  }
}

// ── Config IO ───────────────────────────────────────────────────────────────

// loadConfig() -> fully-populated, normalized config. Never throws.
// Returns { apiKey?, tldOverrides: {disabled, custom}, output: {...}, ...unknown }.
// Unknown top-level keys are preserved so saveConfig can round-trip them.
export async function loadConfig() {
  let raw;
  try {
    raw = JSON.parse(await readConfigText());
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) raw = {};
  } catch {
    raw = {}; // missing / unreadable / malformed — treat as empty
  }

  // disabled: keep only non-empty strings, normalized + de-duped.
  const disabled = Array.isArray(raw.tldOverrides?.disabled)
    ? [...new Set(
        raw.tldOverrides.disabled
          .filter((e) => typeof e === 'string')
          .map((e) => e.trim().toLowerCase())
          .filter(Boolean),
      )]
    : [];

  // custom: { tld: string|null }. Non-string, non-null values are coerced to
  // null ("added but can't check") rather than dropped.
  const rawCustom = raw.tldOverrides?.custom;
  const custom = {};
  if (rawCustom && typeof rawCustom === 'object' && !Array.isArray(rawCustom)) {
    for (const [k, v] of Object.entries(rawCustom)) {
      const tld = String(k).trim().toLowerCase();
      if (!tld) continue;
      custom[tld] = v === null ? null : typeof v === 'string' ? v : null;
    }
  }

  // output: per-key, take the file value only if it's a boolean, else default.
  const output = {};
  for (const k of Object.keys(DEFAULT_OUTPUT)) {
    output[k] = typeof raw.output?.[k] === 'boolean' ? raw.output[k] : DEFAULT_OUTPUT[k];
  }

  // Preserve unknown keys at the top level AND nested inside tldOverrides/output
  // so a round-trip (load -> menu edit -> save) never drops forward-compat fields.
  // The normalized values overwrite their un-normalized raw counterparts.
  const isObj = (o) => o && typeof o === 'object' && !Array.isArray(o);
  const rawTld = isObj(raw.tldOverrides) ? raw.tldOverrides : {};
  const rawOut = isObj(raw.output) ? raw.output : {};
  return {
    ...raw,
    apiKey: raw.apiKey,
    tldOverrides: { ...rawTld, disabled, custom },
    output: { ...rawOut, ...output },
  };
}

// saveConfig(partial) — read-modify-write with an atomic rename. Callers pass
// whole namespaces (e.g. { tldOverrides, output } or { apiKey }); the shallow
// top-level merge means saving one namespace never clobbers the others (or any
// unknown keys already on disk).
export async function saveConfig(partial) {
  let raw;
  try {
    raw = JSON.parse(await readConfigText());
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) raw = {};
  } catch {
    raw = {};
  }
  const merged = { ...raw, ...partial };
  await mkdir(CONFIG_DIR, { recursive: true });
  const tmp = CONFIG_FILE + '.tmp';
  await writeFile(tmp, JSON.stringify(merged, null, 2) + '\n', { mode: 0o600 });
  await rename(tmp, CONFIG_FILE); // atomic on the same filesystem
}

// ── Pure helpers (TLD layering, output, transparency) ────────────────────────

// Merge the per-user override layer over the bundled map to get the effective
// { tld: rdapBaseUrl | null } set actually used for a run. Order is load-bearing:
//   1. copy bundled (preserves null bases),
//   2. custom adds/overrides (a custom base can even repoint a bundled TLD),
//   3. disabled deletes LAST, so disabling a custom TLD removes it too.
// A null base (bundled or custom) survives and reaches bin's `if (!base)` branch
// => reported as 'unsupported', never guessed.
export function resolveEffectiveTlds(bundled, overrides = DEFAULT_TLD_OVERRIDES) {
  const eff = { ...bundled };
  for (const [tld, base] of Object.entries(overrides.custom ?? {})) {
    eff[tld] = base;
  }
  for (const tld of overrides.disabled ?? []) {
    delete eff[tld];
  }
  return eff;
}

// Resolve ONE explicitly-requested TLD (`spelunk myidea.com`) to the base a
// run should use. Same precedence as resolveEffectiveTlds — custom overrides
// bundled — but WITHOUT the disable step: naming an extension outright is a
// stronger signal of intent than having switched it off for the default sweep,
// so it's checked anyway (bin surfaces that it was disabled). An unknown TLD
// resolves to a null base, which is the existing "no RDAP server" path
// (WHOIS-primary, then the backstop, else "can't check") — never a guess.
// -> { base: string|null, known: boolean, disabled: boolean, custom: boolean }
export function resolveTldBase(bundled, overrides = DEFAULT_TLD_OVERRIDES, tld) {
  const custom = overrides.custom ?? {};
  const isCustom = Object.prototype.hasOwnProperty.call(custom, tld);
  const isBundled = Object.prototype.hasOwnProperty.call(bundled, tld);
  return {
    base: isCustom ? custom[tld] : isBundled ? bundled[tld] : null,
    known: isCustom || isBundled,
    disabled: (overrides.disabled ?? []).includes(tld),
    custom: isCustom,
  };
}

// Thin accessor — config.output is already fully populated by loadConfig().
export function resolveOutputDefaults(config) {
  return config.output;
}

// Categorize every known TLD for the read-only "behind the scenes" view:
//   checkable  — in the effective set with a non-null RDAP base (WILL be checked)
//   cantCheck  — in the effective set but null base (shown as "can't check")
//   disabled   — turned off by the user (skipped entirely, never checked)
// Disabled wins (mutually exclusive): a disabled TLD is absent from the effective
// map, so the disabled branch is keyed off the disabled set, not the map. Each
// entry is { tld, base: string|null, custom: boolean }. Arrays are alpha-sorted.
export function categorizeTlds(bundled, overrides = DEFAULT_TLD_OVERRIDES) {
  const custom = overrides.custom ?? {};
  const disabled = overrides.disabled ?? [];
  const disabledSet = new Set(disabled);
  const eff = resolveEffectiveTlds(bundled, overrides);

  const names = [...new Set([...Object.keys(bundled), ...Object.keys(custom), ...disabled])].sort();
  const result = { checkable: [], cantCheck: [], disabled: [] };
  for (const tld of names) {
    const isCustom = Object.prototype.hasOwnProperty.call(custom, tld);
    if (disabledSet.has(tld)) {
      result.disabled.push({ tld, base: null, custom: isCustom });
    } else if (eff[tld] != null) {
      result.checkable.push({ tld, base: eff[tld], custom: isCustom });
    } else {
      result.cantCheck.push({ tld, base: null, custom: isCustom });
    }
  }
  return result;
}
