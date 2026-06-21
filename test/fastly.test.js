import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapFastlyStatus, fastlyDomainStatus, backfill } from '../src/fastly.js';

// ── mapFastlyStatus (pure token mapping) ──────────────────────────────────────

test('mapFastlyStatus: conservative token mapping', () => {
  assert.equal(mapFastlyStatus('active transferable'), 'taken');
  assert.equal(mapFastlyStatus('inactive'), 'available');
  assert.equal(mapFastlyStatus('undelegated inactive'), 'available');
  assert.equal(mapFastlyStatus('reserved'), 'reserved');
  assert.equal(mapFastlyStatus('priced premium'), 'available');
  // active wins over everything (registered is registered).
  assert.equal(mapFastlyStatus('active premium'), 'taken');
  // Nothing confident -> unsupported, never a guess.
  assert.equal(mapFastlyStatus('marketed'), 'unsupported');
  assert.equal(mapFastlyStatus('unknown'), 'unsupported');
  assert.equal(mapFastlyStatus('disallowed'), 'unsupported');
  assert.equal(mapFastlyStatus(''), 'unsupported');
  assert.equal(mapFastlyStatus(undefined), 'unsupported');
});

// ── fastlyDomainStatus (single domain, fail-soft) ─────────────────────────────

function stubFetch(handler) {
  return async (url, init) => handler(url, init);
}
const ok = (body) => ({ status: 200, json: async () => body });

test('fastlyDomainStatus: maps a 200 status response', async () => {
  const fetchImpl = stubFetch((url, init) => {
    assert.match(url, /api\.fastly\.com\/domain-management\/v1\/tools\/status\?domain=foo\.it/);
    assert.equal(init.headers['Fastly-Key'], 'tok');
    return ok({ domain: 'foo.it', zone: 'it', status: 'active', offers: [] });
  });
  assert.equal(await fastlyDomainStatus('foo.it', 'tok', { fetchImpl }), 'taken');
});

test('fastlyDomainStatus: inactive -> available', async () => {
  const fetchImpl = stubFetch(() => ok({ domain: 'foo.eu', status: 'undelegated inactive' }));
  assert.equal(await fastlyDomainStatus('foo.eu', 'tok', { fetchImpl }), 'available');
});

test('fastlyDomainStatus: no key -> unsupported (no call)', async () => {
  let called = false;
  const fetchImpl = stubFetch(() => { called = true; return ok({ status: 'inactive' }); });
  assert.equal(await fastlyDomainStatus('foo.it', null, { fetchImpl }), 'unsupported');
  assert.equal(called, false);
});

test('fastlyDomainStatus: non-200 -> unsupported (fail-soft)', async () => {
  const fetchImpl = stubFetch(() => ({ status: 403, json: async () => ({}) }));
  assert.equal(await fastlyDomainStatus('foo.it', 'tok', { fetchImpl }), 'unsupported');
});

test('fastlyDomainStatus: network error -> unsupported (never throws)', async () => {
  const fetchImpl = stubFetch(() => { throw new Error('boom'); });
  assert.equal(await fastlyDomainStatus('foo.it', 'tok', { fetchImpl }), 'unsupported');
});

// ── backfill (gap-fill policy: fill-only, never override) ─────────────────────

test('backfill: fills only gaps, never overrides a confident verdict, fail-soft', async () => {
  const rows = [
    { tld: 'com', availability: 'taken' },       // confident -> never queried/overwritten
    { tld: 'it', availability: 'unsupported' },  // gap -> active -> taken
    { tld: 'eu', availability: 'error' },         // gap -> inactive -> available
    { tld: 'de', availability: 'unsupported' },   // gap -> no signal -> stays unsupported
  ];
  const fetchImpl = stubFetch((url) => {
    if (url.includes('mahi.it')) return ok({ status: 'active' });
    if (url.includes('mahi.eu')) return ok({ status: 'inactive' });
    return ok({ status: 'unknown' }); // mahi.de
  });
  await backfill(rows, 'mahi', 'tok', { fetchImpl });
  assert.deepEqual(rows.map((r) => r.availability), ['taken', 'taken', 'available', 'unsupported']);
});

test('backfill: no key -> rows untouched, zero requests', async () => {
  const rows = [{ tld: 'it', availability: 'unsupported' }];
  let called = false;
  await backfill(rows, 'mahi', null, { fetchImpl: stubFetch(() => { called = true; return ok({}); }) });
  assert.equal(called, false);
  assert.equal(rows[0].availability, 'unsupported');
});
