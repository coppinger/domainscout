import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// config.js computes its CONFIG_DIR from homedir() at import time, so we point
// HOME at a throwaway dir and set the env BEFORE importing the module. node
// --test runs each test file in its own process, so this env override is
// isolated to this file.
const home = mkdtempSync(join(tmpdir(), 'ds-cfg-'));
process.env.HOME = home;
// Both spellings must go: readEnv falls back to the pre-rename DOMAINSCOUT_*
// names, so clearing only SPELUNK_* would let a real key in the developer's
// environment leak in and decide these assertions.
delete process.env.SPELUNK_API_KEY;
delete process.env.DOMAINSCOUT_API_KEY;
const cfgFile = join(home, '.config', 'spelunk', 'config.json');

const { loadConfig, saveConfig, loadFastlyKey, resolveEffectiveTlds, categorizeTlds, resolveOutputDefaults } =
  await import('../src/config.js');
delete process.env.SPELUNK_FASTLY_KEY;
delete process.env.DOMAINSCOUT_FASTLY_KEY;

const writeCfg = (obj) => {
  rmSync(join(home, '.config'), { recursive: true, force: true });
  mkdirSync(join(home, '.config', 'spelunk'), { recursive: true });
  writeFileSync(cfgFile, JSON.stringify(obj));
};

// ── resolveEffectiveTlds (order is load-bearing) ─────────────────────────────

test('resolveEffectiveTlds: custom overrides, disabled removed last', () => {
  const eff = resolveEffectiveTlds(
    { com: 'A', tv: 'B' },
    { disabled: ['com'], custom: { io: 'C' } },
  );
  assert.deepEqual(eff, { tv: 'B', io: 'C' });
});

test('resolveEffectiveTlds: a custom base can repoint a bundled TLD', () => {
  const eff = resolveEffectiveTlds({ tv: 'B' }, { disabled: [], custom: { tv: 'X' } });
  assert.equal(eff.tv, 'X');
});

test('resolveEffectiveTlds: a null base survives the merge', () => {
  const eff = resolveEffectiveTlds({ co: null }, { disabled: [], custom: {} });
  assert.ok('co' in eff);
  assert.equal(eff.co, null);
});

test('resolveEffectiveTlds: disabling a custom TLD removes it (disabled last)', () => {
  const eff = resolveEffectiveTlds({}, { disabled: ['io'], custom: { io: 'C' } });
  assert.equal('io' in eff, false);
});

// ── categorizeTlds ───────────────────────────────────────────────────────────

test('categorizeTlds: checkable / cantCheck / disabled buckets', () => {
  const cats = categorizeTlds(
    { com: 'A', co: null },
    { disabled: ['com'], custom: { io: 'C' } },
  );
  assert.deepEqual(cats.checkable.map((e) => e.tld), ['io']);
  assert.deepEqual(cats.cantCheck.map((e) => e.tld), ['co']);
  assert.deepEqual(cats.disabled.map((e) => e.tld), ['com']);
  assert.equal(cats.checkable.find((e) => e.tld === 'io').custom, true);
});

// ── loadConfig normalization (never throws on a mangled file) ─────────────────

test('loadConfig: returns defaults when the file is missing', async () => {
  rmSync(join(home, '.config'), { recursive: true, force: true });
  const cfg = await loadConfig();
  assert.deepEqual(cfg.tldOverrides, { disabled: [], custom: {} });
  assert.equal(cfg.output.json, false);
  assert.equal(cfg.output.color, true);
  assert.equal(cfg.output.showTaken, false);
});

test('loadConfig: normalizes a hand-mangled file and preserves unknown keys', async () => {
  writeCfg({
    tldOverrides: { disabled: ['COM', ' ', 'com'], custom: { TV: 'x', bad: 123, n: null } },
    output: { json: 'yes', color: false },
    weird: 1,
  });
  const cfg = await loadConfig();
  assert.deepEqual(cfg.tldOverrides.disabled, ['com']); // lowercased + de-duped + trimmed
  assert.deepEqual(cfg.tldOverrides.custom, { tv: 'x', bad: null, n: null }); // non-string -> null
  assert.equal(cfg.output.json, false); // 'yes' is not a boolean -> default
  assert.equal(cfg.output.color, false); // boolean honored
  assert.equal(cfg.weird, 1); // unknown top-level key preserved
});

test('loadConfig: malformed JSON degrades to defaults rather than throwing', async () => {
  rmSync(join(home, '.config'), { recursive: true, force: true });
  mkdirSync(join(home, '.config', 'spelunk'), { recursive: true });
  writeFileSync(cfgFile, '{not json');
  const cfg = await loadConfig();
  assert.deepEqual(cfg.tldOverrides, { disabled: [], custom: {} });
});

// ── saveConfig (atomic; namespaces never clobber each other) ──────────────────

test('saveConfig: disjoint namespaces round-trip without clobbering', async () => {
  rmSync(join(home, '.config'), { recursive: true, force: true });
  await saveConfig({ apiKey: 'k' });
  await saveConfig({ tldOverrides: { disabled: ['io'], custom: {} } });
  await saveConfig({ output: { json: true } });
  const raw = JSON.parse(readFileSync(cfgFile, 'utf8'));
  assert.equal(raw.apiKey, 'k');
  assert.deepEqual(raw.tldOverrides, { disabled: ['io'], custom: {} });
  assert.deepEqual(raw.output, { json: true });
});

// ── loadFastlyKey (ENV-ONLY — never read from / written to config.json) ───────

test('loadFastlyKey: reads the env var only; the config file is ignored', async () => {
  // A stray token on disk must NOT be honored — the backstop key is env-only.
  rmSync(join(home, '.config'), { recursive: true, force: true });
  await saveConfig({ fastly: { key: 'from-config' } });
  assert.equal(await loadFastlyKey(), null);

  process.env.SPELUNK_FASTLY_KEY = 'from-env';
  try {
    assert.equal(await loadFastlyKey(), 'from-env');
  } finally {
    delete process.env.SPELUNK_FASTLY_KEY;
  }
});

test('loadFastlyKey: null when the env var is unset', async () => {
  delete process.env.SPELUNK_FASTLY_KEY;
  assert.equal(await loadFastlyKey(), null);
});

// The rename from `domainscout` to `spelunk` renamed every DOMAINSCOUT_* var.
// Dropping the old spelling would kill the Fastly backstop SILENTLY — no error,
// just stubborn TLDs quietly degrading to `unsupported`.
test('loadFastlyKey: honors the pre-rename DOMAINSCOUT_ name', async () => {
  process.env.DOMAINSCOUT_FASTLY_KEY = 'legacy-env';
  try {
    assert.equal(await loadFastlyKey(), 'legacy-env');
  } finally {
    delete process.env.DOMAINSCOUT_FASTLY_KEY;
  }
});

test('loadFastlyKey: the current SPELUNK_ name wins over the legacy one', async () => {
  process.env.DOMAINSCOUT_FASTLY_KEY = 'legacy-env';
  process.env.SPELUNK_FASTLY_KEY = 'current-env';
  try {
    assert.equal(await loadFastlyKey(), 'current-env');
  } finally {
    delete process.env.DOMAINSCOUT_FASTLY_KEY;
    delete process.env.SPELUNK_FASTLY_KEY;
  }
});

// Same hazard on disk: the config dir moved to ~/.config/spelunk, and a user
// who set TLD overrides under the old name must not silently revert to
// defaults. Reads fall back; writes always go to the new location.
test('loadConfig: falls back to the pre-rename ~/.config/domainscout file', async () => {
  rmSync(join(home, '.config'), { recursive: true, force: true });
  mkdirSync(join(home, '.config', 'domainscout'), { recursive: true });
  writeFileSync(
    join(home, '.config', 'domainscout', 'config.json'),
    JSON.stringify({ tldOverrides: { disabled: ['tv'], custom: {} } }),
  );

  const cfg = await loadConfig();
  assert.deepEqual(cfg.tldOverrides.disabled, ['tv']);
});

test('loadConfig: the current location wins when both exist', async () => {
  rmSync(join(home, '.config'), { recursive: true, force: true });
  mkdirSync(join(home, '.config', 'domainscout'), { recursive: true });
  mkdirSync(join(home, '.config', 'spelunk'), { recursive: true });
  writeFileSync(
    join(home, '.config', 'domainscout', 'config.json'),
    JSON.stringify({ tldOverrides: { disabled: ['tv'], custom: {} } }),
  );
  writeFileSync(cfgFile, JSON.stringify({ tldOverrides: { disabled: ['io'], custom: {} } }));

  const cfg = await loadConfig();
  assert.deepEqual(cfg.tldOverrides.disabled, ['io']);
});

// ── resolveOutputDefaults ─────────────────────────────────────────────────────

test('resolveOutputDefaults returns the populated output namespace', async () => {
  rmSync(join(home, '.config'), { recursive: true, force: true });
  const cfg = await loadConfig();
  assert.equal(resolveOutputDefaults(cfg), cfg.output);
});

process.on('exit', () => rmSync(home, { recursive: true, force: true }));
