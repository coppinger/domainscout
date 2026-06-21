import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderTable, toJson } from '../src/render.js';

const rows = [
  { tld: 'com', status: 'taken', price: 9.99 },
  { tld: 'io', status: 'available', price: 32 },
  { tld: 'xyz', status: 'no-price', price: null },
  { tld: 'tv', status: 'reserved', price: 26.26 },
  { tld: 'co', status: 'unsupported', price: 5 },
  { tld: 'net', status: 'error', price: 8 },
];

// Plain (no color) so we assert on text, not SGR escapes.
const tableLines = (name, r, opts) => renderTable(name, r, { ...opts, color: false }).split('\n');

test('default table: hides taken, shows available/no-price/reserved/unsupported/error', () => {
  const out = renderTable('foo', rows, { color: false });
  assert.match(out, /foo\.io\s+available/);
  assert.match(out, /foo\.xyz\s+available/); // no-price labels as available
  assert.match(out, /foo\.tv\s+reserved/);
  assert.match(out, /foo\.co\s+can't check/);
  assert.match(out, /foo\.net\s+error/);
  assert.doesNotMatch(out, /foo\.com/); // taken hidden by default
});

test('reserved is always shown, even with showTaken/error/unsupported off', () => {
  const out = renderTable('foo', rows, {
    color: false, showTaken: false, showError: false, showUnsupported: false,
  });
  assert.match(out, /foo\.tv\s+reserved/);
  assert.match(out, /foo\.io\s+available/);
  assert.doesNotMatch(out, /foo\.co/); // unsupported hidden
  assert.doesNotMatch(out, /foo\.net/); // error hidden
});

test('showTaken reveals taken rows', () => {
  const out = renderTable('foo', rows, { color: false, showTaken: true });
  assert.match(out, /foo\.com\s+taken/);
});

test('no-price shows an n/a price cell; available shows the price', () => {
  const out = renderTable('foo', rows, { color: false });
  assert.match(out, /foo\.xyz\s+available\s+n\/a/);
  assert.match(out, /foo\.io\s+available\s+\$32\.00/);
});

test('sort order: available first, reserved/taken last', () => {
  const lines = tableLines('foo', rows, { showTaken: true }).slice(1); // drop header
  const order = lines.map((l) => l.split(/\s+/)[0]);
  assert.equal(order[0], 'foo.io'); // available leads
  assert.equal(order.at(-1), 'foo.com'); // taken trails
  assert.ok(order.indexOf('foo.tv') < order.indexOf('foo.com')); // reserved before taken
});

test('empty visible set -> friendly message', () => {
  const out = renderTable('foo', [{ tld: 'com', status: 'taken', price: 1 }], {
    color: false, showTaken: false,
  });
  assert.equal(out, 'No available extensions found for "foo".');
});

test('color paints the availability cell with an SGR escape', () => {
  const out = renderTable('foo', [{ tld: 'io', status: 'available', price: 1 }], { color: true });
  assert.match(out, /\x1b\[32m/); // green for available
});

test('toJson emits ALL statuses, sorted, with domain/tld/status/price', () => {
  const parsed = JSON.parse(toJson('foo', rows));
  assert.equal(parsed.name, 'foo');
  assert.equal(parsed.results.length, rows.length); // nothing hidden
  const com = parsed.results.find((r) => r.tld === 'com');
  assert.deepEqual(com, { domain: 'foo.com', tld: 'com', status: 'taken', price: 9.99 });
  const xyz = parsed.results.find((r) => r.tld === 'xyz');
  assert.equal(xyz.price, null); // no-price -> null price
});
