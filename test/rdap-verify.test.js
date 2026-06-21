import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { bootstrapBase, isLive, isAuthoritative, gibberish } from '../src/rdap-verify.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

// ── bootstrapBase (pure: no network) ─────────────────────────────────────────

const SERVICES = [
  [['com', 'net'], ['https://rdap.verisign.com/com/v1']], // no trailing slash
  [['org'], ['https://rdap.pir.org/rdap/']],
];

test('bootstrapBase finds a TLD and normalizes the trailing slash', () => {
  assert.equal(bootstrapBase(SERVICES, 'com'), 'https://rdap.verisign.com/com/v1/');
  assert.equal(bootstrapBase(SERVICES, 'org'), 'https://rdap.pir.org/rdap/');
});

test('bootstrapBase returns null for a TLD not in the bootstrap', () => {
  assert.equal(bootstrapBase(SERVICES, 'tv'), null);
  assert.equal(bootstrapBase(undefined, 'com'), null);
});

// ── isLive (bootstrap base: 200 or 404 both prove the server answers) ─────────

for (const [status, expected] of [[200, true], [404, true], [403, false], [500, false], [0, false]]) {
  test(`isLive: status ${status} -> ${expected}`, async () => {
    globalThis.fetch = status === 0
      ? async () => { throw new Error('down'); }
      : async () => ({ status });
    assert.equal(await isLive('https://x/', 'com'), expected);
  });
}

// ── isAuthoritative (guessed base: control 200 AND gibberish 404) ─────────────

// Route by URL: the gibberish probe vs. the control domain hit the same base.
const routed = (controlStatus, gibberishStatus) => async (url) => ({
  status: url.includes('zzz-domainscout-probe') ? gibberishStatus : controlStatus,
});

test('isAuthoritative: control 200 + gibberish 404 -> true', async () => {
  globalThis.fetch = routed(200, 404);
  assert.equal(await isAuthoritative('https://x/', 'co', 'google.co'), true);
});

test('isAuthoritative: control 200 + gibberish 200 (404s nothing) -> false', async () => {
  globalThis.fetch = routed(200, 200);
  assert.equal(await isAuthoritative('https://x/', 'co', 'google.co'), false);
});

test('isAuthoritative: control 404 -> false', async () => {
  globalThis.fetch = routed(404, 404);
  assert.equal(await isAuthoritative('https://x/', 'co', 'google.co'), false);
});

test('isAuthoritative: no control domain -> false (cannot prove authority)', async () => {
  globalThis.fetch = routed(200, 404);
  assert.equal(await isAuthoritative('https://x/', 'co', undefined), false);
});

test('gibberish() yields an unregistered-looking name under the TLD', () => {
  assert.match(gibberish('tv'), /\.tv$/);
});
