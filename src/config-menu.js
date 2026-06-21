import * as readline from 'node:readline/promises';
import {
  loadConfig,
  saveConfig,
  categorizeTlds,
  CONFIG_FILE,
} from './config.js';
import { discoverRdapBase, aiKey, aiModel } from './tld-discovery.js';

// Interactive, zero-dependency config menu for `domainscout config`.
//
// Three things matter most in this file:
//   1. The terminal is ALWAYS restored — on normal exit, on a thrown error, on
//      SIGINT/SIGTERM, and on an in-band Ctrl-C byte (raw mode swallows the
//      kernel's Ctrl-C -> SIGINT translation, so we handle \x03 ourselves).
//   2. It never enters raw mode unless both stdin and stdout are TTYs; otherwise
//      it prints the read-only "behind the scenes" view and exits cleanly.
//   3. Nothing here writes data/tlds.json. All edits land in config.json under
//      tldOverrides, layered over the bundled set at runtime.

const out = process.stdout;
const stdin = process.stdin;

// ── small display helpers ────────────────────────────────────────────────────

const ESC = '\x1b';
const CLEAR = `${ESC}[2J${ESC}[H`; // clear screen + cursor home
const RULE = '─'.repeat(46);

function write(s) {
  out.write(s);
}

// Bare host for display only (the stored base keeps its full path + trailing /).
function hostOf(base) {
  try {
    return new URL(base).host;
  } catch {
    return base;
  }
}

function selected(line, on) {
  return on ? `${ESC}[7m${line}${ESC}[0m` : line; // reverse video for the cursor row
}

// ── read-only transparency view (shared by Screen 3 and the non-TTY fallback) ─

export function transparencyText(bundled, overrides) {
  const { checkable, cantCheck, disabled } = categorizeTlds(bundled, overrides);
  const hasBackstop = Boolean(process.env.DOMAINSCOUT_FASTLY_KEY);
  const lines = [];
  const tag = (e) => (e.custom ? '  (custom)' : '');

  lines.push('Behind the scenes — effective TLD set');
  lines.push(`Config: ${CONFIG_FILE}`);
  lines.push('');

  lines.push(`CHECKED VIA RDAP — bundled RDAP base (${checkable.length})`);
  if (checkable.length === 0) lines.push('  (none)');
  for (const e of checkable) lines.push(`  ${e.tld.padEnd(8)}${hostOf(e.base)}${tag(e)}`);
  lines.push('');

  lines.push(`CHECKED VIA WHOIS — no RDAP base, resolved by the WHOIS fallback (${cantCheck.length})`);
  if (cantCheck.length === 0) lines.push('  (none)');
  for (const e of cantCheck) lines.push(`  ${e.tld.padEnd(8)}(WHOIS-primary${hasBackstop ? ' + Fastly' : ''})${tag(e)}`);
  lines.push('');

  lines.push(`DISABLED BY YOU — skipped entirely, never checked (${disabled.length})`);
  if (disabled.length === 0) lines.push('  (none)');
  for (const e of disabled) lines.push(`  ${e.tld.padEnd(8)}${tag(e).trim() || ''}`.trimEnd());
  lines.push('');

  lines.push(
    `Note: WHOIS-only registries with an unparseable response still show "can't check"` +
      (hasBackstop ? ', then the Fastly backstop fills what it can.' : '; set DOMAINSCOUT_FASTLY_KEY for the Fastly backstop.'),
  );
  lines.push(
    `Summary: RDAP ${checkable.length} · WHOIS ${cantCheck.length} · disabled ${disabled.length}`,
  );
  return lines.join('\n');
}

// ── raw-mode lifecycle ───────────────────────────────────────────────────────

// Set during withRawMode so the in-band Ctrl-C handler can reuse the same
// restore-and-exit path as the signal handlers.
let activeSigint = null;

// Input is read through ONE persistent 'data' listener feeding a byte buffer,
// not one-shot reads: terminals coalesce keystrokes (paste, autorepeat,
// type-ahead) into a single chunk and can split a multi-byte escape sequence
// across chunks. readKey() peels exactly one logical key off the buffer and
// leaves the remainder for the next call.
let buf = '';
let waiter = null; // pending readKey resolver, or null
let escTimer = null; // disambiguates a lone ESC from the start of a split CSI

function onData(chunk) {
  buf += String(chunk);
  if (buf.includes('\x03')) {
    // Ctrl-C anywhere in the buffer aborts immediately (raw mode swallows the
    // kernel's Ctrl-C -> SIGINT, so we route through the same restore+exit).
    if (activeSigint) activeSigint();
    return;
  }
  drain();
}

function attachInput() {
  buf = '';
  stdin.on('data', onData);
}
function detachInput() {
  if (escTimer) {
    clearTimeout(escTimer);
    escTimer = null;
  }
  stdin.off('data', onData);
  buf = '';
}

// Pull one logical key off the front of buf. Returns the key string, or null if
// more bytes are needed to decide. Consumes the bytes it uses.
function peelKey() {
  if (buf.length === 0) return null;
  const c = buf[0];
  if (c !== ESC) {
    buf = buf.slice(1);
    return classifyChar(c);
  }
  if (buf.length === 1) return null; // lone ESC: standalone Esc, or start of a CSI
  const c1 = buf[1];
  if (c1 === '[' || c1 === 'O') {
    // CSI/SS3: consume up to and including the final byte (0x40–0x7e), so even
    // parameterized sequences (e.g. ESC[1;5A) are consumed as one unit.
    let i = 2;
    while (i < buf.length && !(buf.charCodeAt(i) >= 0x40 && buf.charCodeAt(i) <= 0x7e)) i++;
    if (i >= buf.length) return null; // final byte hasn't arrived yet
    const f = buf[i];
    buf = buf.slice(i + 1);
    if (f === 'A') return 'up';
    if (f === 'B') return 'down';
    if (f === 'C') return 'right';
    if (f === 'D') return 'left';
    return 'ignore';
  }
  buf = buf.slice(1); // ESC + other byte: treat ESC as standalone, keep the rest
  return 'esc';
}

function drain() {
  if (escTimer && buf !== ESC) {
    clearTimeout(escTimer);
    escTimer = null;
  }
  if (!waiter) return;
  const key = peelKey();
  if (key === null) {
    // A lone trailing ESC is ambiguous; if no continuation byte arrives shortly,
    // commit it as a real Esc keypress.
    if (buf === ESC && !escTimer) {
      escTimer = setTimeout(() => {
        escTimer = null;
        if (waiter && buf === ESC) {
          buf = '';
          const w = waiter;
          waiter = null;
          w('esc');
        }
      }, 50);
    }
    return;
  }
  const w = waiter;
  waiter = null;
  w(key);
}

async function withRawMode(fn) {
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    detachInput();
    try {
      stdin.setRawMode(false);
    } catch {
      // not a TTY / already torn down — nothing to restore
    }
    stdin.pause();
    write(`${ESC}[?25h`); // show cursor
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigint);
    activeSigint = null;
  };
  const onSigint = () => {
    restore();
    process.exit(130);
  };
  activeSigint = onSigint;

  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding('utf8');
  attachInput();
  write(`${ESC}[?25l`); // hide cursor
  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigint);
  try {
    return await fn();
  } finally {
    restore(); // normal return AND thrown error
  }
}

// Resolve one logical key. Buffered bytes (type-ahead / coalesced input) are
// consumed first, so nothing is lost between reads.
function readKey() {
  return new Promise((resolve) => {
    waiter = resolve;
    drain();
  });
}

// Classify a single non-escape byte.
function classifyChar(s) {
  if (s === '\r' || s === '\n') return 'enter';
  if (s === ' ') return 'space';
  if (s === '\x7f' || s === '\b') return 'delete';
  if (s === 'q' || s === 'Q') return 'quit';
  if (s === 'a' || s === 'A') return 'add';
  if (s === 'd' || s === 'D') return 'delete';
  if (s === 'y' || s === 'Y') return 'yes';
  if (s === 'n' || s === 'N') return 'no';
  return 'other';
}

// ── entry point ──────────────────────────────────────────────────────────────

export async function runConfigMenu({ bundledTlds }) {
  const config = await loadConfig();
  const draft = {
    tldOverrides: structuredClone(config.tldOverrides),
    output: { ...config.output },
  };

  // Non-interactive (pipe / CI / `config | cat`): show the read-only view, point
  // at the file, and exit 0 — never touch raw mode.
  if (!stdin.isTTY || !out.isTTY) {
    console.log(transparencyText(bundledTlds, draft.tldOverrides));
    process.stderr.write(
      `\nRun in an interactive terminal to edit, or edit ${CONFIG_FILE} directly.\n`,
    );
    return;
  }

  await withRawMode(() => mainMenuLoop({ bundledTlds, draft, baseline: config }));
}

// ── dirty tracking ───────────────────────────────────────────────────────────

function snapshot(o) {
  return JSON.stringify({ t: o.tldOverrides, o: o.output });
}
function isDirty(draft, baseline) {
  return snapshot(draft) !== snapshot({ tldOverrides: baseline.tldOverrides, output: baseline.output });
}

function allTldNames(bundledTlds, overrides) {
  return [
    ...new Set([
      ...Object.keys(bundledTlds),
      ...Object.keys(overrides.custom),
      ...overrides.disabled,
    ]),
  ].sort();
}

// ── top menu ─────────────────────────────────────────────────────────────────

async function mainMenuLoop({ bundledTlds, draft, baseline }) {
  const rows = [
    { key: 'tlds', label: 'Manage TLDs' },
    { key: 'output', label: 'Output defaults' },
    { key: 'backstop', label: 'Fastly backstop (env)' },
    { key: 'behind', label: 'Behind the scenes (read-only)' },
    { key: 'save', label: 'Save & exit' },
    { key: 'discard', label: 'Discard & exit' },
  ];
  let idx = 0;

  for (;;) {
    const names = allTldNames(bundledTlds, draft.tldOverrides);
    const enabled = names.length - draft.tldOverrides.disabled.length;
    const dirty = isDirty(draft, baseline);
    const backstopStatus = process.env.DOMAINSCOUT_FASTLY_KEY ? 'active' : 'not set';

    write(CLEAR);
    write(`domainscout config${dirty ? '   * unsaved changes' : ''}\n`);
    write(`${RULE}\n`);
    rows.forEach((r, i) => {
      let label = r.label;
      if (r.key === 'tlds') label += `   (${enabled} of ${names.length} enabled)`;
      else if (r.key === 'backstop') label += `   (${backstopStatus})`;
      write(selected(`${i === idx ? '>' : ' '} ${label}`, i === idx) + '\n');
    });
    write(`\n↑/↓ move · Enter select · q/Esc quit\n`);

    const key = await readKey();
    if (key === 'up') idx = (idx - 1 + rows.length) % rows.length;
    else if (key === 'down') idx = (idx + 1) % rows.length;
    else if (key === 'esc' || key === 'quit') {
      if (await confirmDiscardIfDirty(draft, baseline)) return;
    } else if (key === 'enter') {
      const choice = rows[idx].key;
      if (choice === 'tlds') await manageTldsScreen({ bundledTlds, draft });
      else if (choice === 'output') await outputDefaultsScreen({ draft });
      else if (choice === 'backstop') await backstopInfoScreen();
      else if (choice === 'behind') await behindScenesScreen({ bundledTlds, draft });
      else if (choice === 'save') {
        await saveConfig({ tldOverrides: draft.tldOverrides, output: draft.output });
        write(CLEAR);
        write(`Saved to ${CONFIG_FILE}.\n`);
        return;
      } else if (choice === 'discard') {
        if (await confirmDiscardIfDirty(draft, baseline)) return;
      }
    }
  }
}

// Returns true if the caller should exit (discarded or nothing to discard).
async function confirmDiscardIfDirty(draft, baseline) {
  if (!isDirty(draft, baseline)) return true;
  write(CLEAR);
  write('Discard unsaved changes? (y/N) ');
  const key = await readKey();
  if (key === 'yes') {
    write(CLEAR);
    write('Discarded — no changes written.\n');
    return true;
  }
  return false; // stay in the menu
}

// ── Screen 1: manage TLDs ────────────────────────────────────────────────────

async function manageTldsScreen({ bundledTlds, draft }) {
  let idx = 0;
  let msg = '';

  for (;;) {
    const names = allTldNames(bundledTlds, draft.tldOverrides);
    if (names.length === 0) {
      write(CLEAR);
      write('No TLDs known. Press "a" to add a custom one, or Esc to go back.\n');
    } else {
      if (idx >= names.length) idx = names.length - 1;
      const disabledSet = new Set(draft.tldOverrides.disabled);
      write(CLEAR);
      write('Manage TLDs\n');
      write(`${RULE}\n`);
      names.forEach((tld, i) => {
        const on = !disabledSet.has(tld);
        const isCustom = Object.prototype.hasOwnProperty.call(draft.tldOverrides.custom, tld);
        const base = isCustom ? draft.tldOverrides.custom[tld] : bundledTlds[tld];
        const baseLabel = base ? hostOf(base) : '(no RDAP — can\'t check)';
        const tags = [isCustom ? 'custom' : null, on ? null : 'disabled'].filter(Boolean);
        const tagStr = tags.length ? `   (${tags.join(', ')})` : '';
        const line = `${i === idx ? '>' : ' '} [${on ? 'x' : ' '}] ${tld.padEnd(8)}${baseLabel}${tagStr}`;
        write(selected(line, i === idx) + '\n');
      });
    }
    write(`\n↑/↓ move · Space toggle · a add custom · d delete custom · Esc back\n`);
    if (msg) write(`${msg}\n`);
    msg = '';

    const key = await readKey();
    if (key === 'esc' || key === 'quit') return;
    else if (key === 'up') idx = (idx - 1 + Math.max(names.length, 1)) % Math.max(names.length, 1);
    else if (key === 'down') idx = (idx + 1) % Math.max(names.length, 1);
    else if (key === 'add') await addCustomInterlude({ draft });
    else if (names.length === 0) continue;
    else if (key === 'space') {
      const tld = names[idx];
      const disabled = draft.tldOverrides.disabled;
      const at = disabled.indexOf(tld);
      if (at >= 0) disabled.splice(at, 1);
      else disabled.push(tld);
    } else if (key === 'delete') {
      const tld = names[idx];
      if (Object.prototype.hasOwnProperty.call(draft.tldOverrides.custom, tld)) {
        delete draft.tldOverrides.custom[tld];
        const at = draft.tldOverrides.disabled.indexOf(tld);
        if (at >= 0) draft.tldOverrides.disabled.splice(at, 1);
        msg = `Removed custom TLD "${tld}".`;
      } else {
        msg = 'Bundled TLDs can only be disabled (Space), not deleted.';
      }
    }
  }
}

// Line-input interlude (cooked mode) to add a custom TLD. Drops out of raw mode,
// runs a readline prompt, then restores raw mode for the caller's redraw.
//
// The RDAP base can be typed by hand or, when left blank, discovered by Claude
// (see src/tld-discovery.js) — but a discovered base is stored ONLY if it
// verifies live as authoritative. Anything unverified, or any failure, stores a
// null base ("can't check") rather than risk a guessed availability answer.
async function addCustomInterlude({ draft }) {
  detachInput(); // hand stdin to readline; our persistent listener must not compete
  try {
    stdin.setRawMode(false);
  } catch {
    // ignore
  }
  write(`${ESC}[?25h`); // show cursor for typing
  const rl = readline.createInterface({ input: stdin, output: out });
  try {
    write(CLEAR);
    write('Add a custom TLD\n\n');
    const rawTld = (await rl.question('TLD (no dot, e.g. ca): ')).trim().toLowerCase().replace(/^\./, '');
    if (!/^[a-z0-9-]{2,}$/.test(rawTld)) {
      await rl.question('Invalid TLD name. Press Enter to go back. ');
      return;
    }

    const aiHint = aiKey() ? 'blank = find it with Claude' : 'blank = can\'t check';
    const rawBase = (await rl.question(`RDAP base URL (${aiHint}): `)).trim();
    let base = null;
    if (rawBase) {
      let url;
      try {
        url = new URL(rawBase);
      } catch {
        await rl.question('Not a valid URL. Press Enter to go back. ');
        return;
      }
      if (url.protocol !== 'https:') {
        await rl.question('RDAP base must be https. Press Enter to go back. ');
        return;
      }
      base = rawBase.endsWith('/') ? rawBase : rawBase + '/'; // rdap.js appends "domain/..."
    } else {
      base = await discoverBaseInterlude(rl, rawTld);
    }

    draft.tldOverrides.custom[rawTld] = base;
    const at = draft.tldOverrides.disabled.indexOf(rawTld);
    if (at >= 0) draft.tldOverrides.disabled.splice(at, 1); // adding re-enables
  } finally {
    rl.close();
    try {
      stdin.setRawMode(true);
    } catch {
      // ignore
    }
    stdin.resume();
    attachInput(); // resume our buffered key reader
    write(`${ESC}[?25l`); // hide cursor again
  }
}

// Blank RDAP base -> discover it. Tries the IANA bootstrap first (no key needed),
// then Claude for TLDs it omits. Returns a verified base string, or null
// ("can't check") on no-key / failure / unverified. Runs inside the same cooked-
// mode readline as addCustomInterlude; prints what happened and waits for Enter.
async function discoverBaseInterlude(rl, tld) {
  write(
    aiKey()
      ? `\nLooking up .${tld}'s RDAP server (IANA bootstrap, then Claude ${aiModel()} if needed), verifying it…\n`
      : `\nLooking up .${tld}'s RDAP server in the IANA bootstrap, verifying it…\n`,
  );
  const result = await discoverRdapBase(tld);

  if (result.ok) {
    if (result.source === 'bootstrap') {
      write(`Found in the IANA bootstrap: ${hostOf(result.base)} (verified live).\n`);
    } else {
      write(`Verified: ${hostOf(result.base)} (checked against ${result.controlDomain}).\n`);
      if (result.notes) write(`Note: ${result.notes}\n`);
    }
  } else if (result.reason === 'no-key') {
    write(`".${tld}" isn't in the IANA bootstrap and no ANTHROPIC_API_KEY is set — adding it as can't-check.\n`);
    write('Set ANTHROPIC_API_KEY to have Claude find TLDs the bootstrap omits.\n');
  } else if (result.reason === 'unverified') {
    const guess = result.candidates?.[0]?.rdapBase;
    write('Claude suggested a server but it did not verify as authoritative — ');
    write(`adding ".${tld}" as can't-check to stay safe.\n`);
    if (guess) write(`(unverified guess: ${guess} — investigate manually if you trust it)\n`);
  } else {
    const why = result.reason === 'request-failed' ? (result.error?.message ?? 'request failed') : result.reason;
    write(`Couldn't determine an RDAP server (${why}) — adding ".${tld}" as can't-check.\n`);
  }
  await rl.question('Press Enter to continue. ');
  return result.ok ? result.base : null;
}

// ── Fastly backstop (read-only env-var status) ───────────────────────────────

// The Fastly token is ENV-ONLY by design (loadFastlyKey reads
// DOMAINSCOUT_FASTLY_KEY and the menu NEVER writes it to config.json), so this
// is purely informational: show whether it's active and how to enable it. Stays
// in raw mode — no readline, no draft, nothing to persist.
async function backstopInfoScreen() {
  for (;;) {
    const active = Boolean(process.env.DOMAINSCOUT_FASTLY_KEY);
    write(CLEAR);
    write('Fastly backstop (optional)\n');
    write(`${RULE}\n`);
    write(`Status: ${active ? 'ACTIVE — DOMAINSCOUT_FASTLY_KEY is set' : 'not set'}\n\n`);
    write("Fastly's Domain Research API (the successor to Domainr) is a universal\n");
    write("availability source. It resolves the few TLDs RDAP and WHOIS can't\n");
    write('(e.g. .es / .eu / .it). Without it the tool still checks everything\n');
    write('else via RDAP + WHOIS.\n\n');
    write('The token is read from the environment only — it is never written to\n');
    write('disk. Enable it by exporting the variable in your shell:\n\n');
    write('  export DOMAINSCOUT_FASTLY_KEY=<your-fastly-api-token>\n\n');
    write('Esc/q back\n');

    const key = await readKey();
    if (key === 'esc' || key === 'quit' || key === 'enter') return;
  }
}

// ── Screen 2: output defaults ────────────────────────────────────────────────

async function outputDefaultsScreen({ draft }) {
  const opts = [
    { key: 'json', label: 'Default to JSON output' },
    { key: 'color', label: 'Color in table' },
    { key: 'showTaken', label: 'Show taken rows' },
    { key: 'showError', label: 'Show error rows' },
    { key: 'showUnsupported', label: 'Show "can\'t check" rows' },
  ];
  let idx = 0;

  for (;;) {
    write(CLEAR);
    write('Output defaults\n');
    write(`${RULE}\n`);
    opts.forEach((o, i) => {
      const on = draft.output[o.key];
      const line = `${i === idx ? '>' : ' '} [${on ? 'x' : ' '}] ${o.label}`;
      write(selected(line, i === idx) + '\n');
    });
    write(`\n↑/↓ move · Space toggle · Esc back\n`);

    const key = await readKey();
    if (key === 'esc' || key === 'quit') return;
    else if (key === 'up') idx = (idx - 1 + opts.length) % opts.length;
    else if (key === 'down') idx = (idx + 1) % opts.length;
    else if (key === 'space') draft.output[opts[idx].key] = !draft.output[opts[idx].key];
  }
}

// ── Screen 3: behind the scenes (read-only, scrollable) ──────────────────────

async function behindScenesScreen({ bundledTlds, draft }) {
  let offset = 0;
  for (;;) {
    const lines = transparencyText(bundledTlds, draft.tldOverrides).split('\n');
    const viewport = Math.max(5, (out.rows || 24) - 2);
    const maxOffset = Math.max(0, lines.length - viewport);
    if (offset > maxOffset) offset = maxOffset;

    write(CLEAR);
    write(lines.slice(offset, offset + viewport).join('\n') + '\n');
    const more = maxOffset > 0 ? ' · ↑/↓ scroll' : '';
    write(`\nEsc/q back${more}\n`);

    const key = await readKey();
    if (key === 'esc' || key === 'quit' || key === 'enter') return;
    else if (key === 'up') offset = Math.max(0, offset - 1);
    else if (key === 'down') offset = Math.min(maxOffset, offset + 1);
  }
}
