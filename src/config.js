import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

// API-key handling for the keyed-price-source convention (spec: secrets via env
// var, populated by an interactive setup prompt). The default price source
// (Porkbun) is keyless, so this mechanism is currently dormant — see
// PROVIDER_NEEDS_KEY in bin/domainscout.js — but it exists for keyed providers.

const ENV_KEY = 'DOMAINSCOUT_API_KEY';
const CONFIG_DIR = join(homedir(), '.config', 'domainscout');
const CONFIG_FILE = join(CONFIG_DIR, 'config.json');

// Resolution order: env var wins (CI / power users), else the config file
// written by `domainscout setup`. Returns null when neither is set.
export async function loadKey() {
  if (process.env[ENV_KEY]) return process.env[ENV_KEY];
  try {
    const cfg = JSON.parse(await readFile(CONFIG_FILE, 'utf8'));
    return cfg.apiKey ?? null;
  } catch {
    return null;
  }
}

async function saveKey(apiKey) {
  await mkdir(CONFIG_DIR, { recursive: true });
  await writeFile(CONFIG_FILE, JSON.stringify({ apiKey }, null, 2) + '\n', { mode: 0o600 });
}

// Interactive setup. Because the default source is keyless, the key is optional
// here; the prompt + env-var/config mechanism is in place for keyed providers.
export async function runSetup() {
  const rl = readline.createInterface({ input, output });
  try {
    console.log('domainscout setup');
    console.log('The default price source (Porkbun) needs no API key — leave blank to skip.');
    const key = (await rl.question('API key (optional, stored for keyed price sources): ')).trim();
    if (key) {
      await saveKey(key);
      console.log(`Saved to ${CONFIG_FILE} (mode 0600).`);
      console.log(`You can also set ${ENV_KEY} in your environment instead.`);
    } else {
      console.log('No key entered — nothing stored. Porkbun pricing works without one.');
    }
  } finally {
    rl.close();
  }
}
