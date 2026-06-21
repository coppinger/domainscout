import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveStatus } from '../src/render.js';

// deriveStatus owns the single derived status used by bin's merge step: an
// available name with no known price becomes 'no-price'. Everything else passes
// through unchanged — crucially, a WHOIS-refined 'reserved'/'taken' never turns
// into 'no-price' just because it lacks a price.

test('available + no price -> no-price', () => {
  assert.equal(deriveStatus('available', null), 'no-price');
  assert.equal(deriveStatus('available', undefined), 'no-price');
});

test('available + price -> available', () => {
  assert.equal(deriveStatus('available', 12.5), 'available');
  assert.equal(deriveStatus('available', 0), 'available'); // a real $0 price stays available
});

test('reserved/taken/error/unsupported pass through regardless of price', () => {
  for (const s of ['reserved', 'taken', 'error', 'unsupported']) {
    assert.equal(deriveStatus(s, null), s);
    assert.equal(deriveStatus(s, 9.99), s);
  }
});
