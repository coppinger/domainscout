import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { checkAvailability } from '../src/rdap.js';

// checkAvailability decides availability ONLY from HTTP status, and a failure
// must NEVER read as 'taken'. It uses the global fetch (via fetchWithRetry), so
// we stub globalThis.fetch — no network.

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const stubStatus = (status) => { globalThis.fetch = async () => ({ status }); };

test('404 -> available', async () => {
  stubStatus(404);
  assert.equal(await checkAvailability('foo', 'com', 'https://x/'), 'available');
});

test('200 -> taken', async () => {
  stubStatus(200);
  assert.equal(await checkAvailability('foo', 'com', 'https://x/'), 'taken');
});

for (const status of [429, 403, 500, 503, 301]) {
  test(`${status} -> error (never taken/available)`, async () => {
    stubStatus(status);
    assert.equal(await checkAvailability('foo', 'com', 'https://x/'), 'error');
  });
}

test('network error / timeout -> error', async () => {
  globalThis.fetch = async () => { throw new Error('ECONNRESET'); };
  assert.equal(await checkAvailability('foo', 'com', 'https://x/'), 'error');
});

test('builds the RDAP domain URL from base + name.tld', async () => {
  let seen;
  globalThis.fetch = async (url) => { seen = url; return { status: 404 }; };
  await checkAvailability('foo', 'tv', 'https://rdap.nic.tv/');
  assert.equal(seen, 'https://rdap.nic.tv/domain/foo.tv');
});
