import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { checkAvailability } from '../src/rdap.js';
import { verifyAvailable } from '../src/whois.js';

// Opt-in, real-network end-to-end checks: `npm run test:live` (sets
// DOMAINSCOUT_LIVE=1). Skipped by default so `npm test` stays offline and
// deterministic. These hit live RDAP + WHOIS, so they can be slow/flaky on a
// bad connection — that's the trade-off for proving the real bug is fixed.
const skip = process.env.DOMAINSCOUT_LIVE ? false : 'set DOMAINSCOUT_LIVE=1 to run live checks';

const __dirname = dirname(fileURLToPath(import.meta.url));
const whoisMap = JSON.parse(
  await readFile(join(__dirname, '..', 'data', 'whois.json'), 'utf8').catch(() => '{}'),
);
const tldMap = JSON.parse(await readFile(join(__dirname, '..', 'data', 'tlds.json'), 'utf8'));

test('live: google.com is taken (RDAP 200)', { skip }, async () => {
  assert.equal(await checkAvailability('google', 'com', tldMap.com), 'taken');
});

test('live: a random unregistered .com reads as available (RDAP + WHOIS agree)', { skip }, async () => {
  const name = 'ds-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  let a = await checkAvailability(name, 'com', tldMap.com);
  assert.equal(a, 'available');
  a = await verifyAvailable(name, 'com', whoisMap);
  assert.equal(a, 'available');
});

test('live REGRESSION: mahi.tv reads reserved, not available', { skip }, async () => {
  // RDAP alone (the old behavior) returns 404 -> 'available' for this reserved name…
  const rdap = await checkAvailability('mahi', 'tv', tldMap.tv);
  assert.equal(rdap, 'available');
  // …and the WHOIS cross-check corrects it to 'reserved' — the bug fix.
  const refined = await verifyAvailable('mahi', 'tv', whoisMap);
  assert.equal(refined, 'reserved');
});
