import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePrice, fetchPriceMap } from '../src/price.js';

// parsePrice is the single money parser shared by the CLI/web live path
// (fetchPriceMap) and the admin seed script. It exists because Porkbun quotes
// prices as strings and comma-groups anything over $999, so the naive Number()
// this replaced turned every four-figure TLD into "no price known" — which the
// UI then showed as "not sold". .car ($2,060.25) was the reported case.

test('comma-grouped prices parse', () => {
  assert.equal(parsePrice('2,060.25'), 2060.25); // .car / .cars / .auto
  assert.equal(parsePrice('1,030.18'), 1030.18); // .pr
  assert.equal(parsePrice('2,575.18'), 2575.18); // .sexy
  assert.equal(parsePrice('1,234,567.89'), 1234567.89);
});

test('plain prices still parse', () => {
  assert.equal(parsePrice('11.08'), 11.08);
  assert.equal(parsePrice('2.04'), 2.04);
  assert.equal(parsePrice(' 78.99 '), 78.99);
  assert.equal(parsePrice(360.97), 360.97);
});

test('no price known -> null, never a guess', () => {
  for (const v of [null, undefined, '', '   ', '0', '0.00', -5, NaN, {}, []]) {
    assert.equal(parsePrice(v), null, `expected null for ${JSON.stringify(v)}`);
  }
});

// A misgrouped or non-US-formatted value must reject rather than be coerced:
// stripping the separators from "2.060,25" would yield a price wrong by 1000x,
// and a wrong price is worse than a missing one.
test('ambiguous formats reject rather than coerce', () => {
  for (const v of ['2.060,25', '1,23', '1,2345.00', '12,34,567', '$2,060.25', '2,060.25 USD', '1e3']) {
    assert.equal(parsePrice(v), null, `expected null for ${v}`);
  }
});

test('fetchPriceMap keeps four-figure TLDs', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        status: 'SUCCESS',
        pricing: {
          com: { registration: '11.08' },
          car: { registration: '2,060.25' },
          free: { registration: '0.00' },
          hns: { registration: '5.00', specialType: 'handshake' },
        },
      }),
      { status: 200 },
    );
  try {
    const map = await fetchPriceMap();
    assert.deepEqual(map, { com: 11.08, car: 2060.25 });
  } finally {
    globalThis.fetch = original;
  }
});
