import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQuery } from '../src/query.js';
import { resolveTldBase } from '../src/config.js';

// parseQuery decides sweep-vs-single for a run. It is pure and total: bad input
// yields { ok: false, message }, never a throw.

test('a bare name sweeps every TLD (tld: null)', () => {
  assert.deepEqual(parseQuery('myidea'), { ok: true, name: 'myidea', tld: null });
  assert.deepEqual(parseQuery('  MyIdea  '), { ok: true, name: 'myidea', tld: null });
  assert.deepEqual(parseQuery('my-idea-2'), { ok: true, name: 'my-idea-2', tld: null });
});

test('name.tld narrows the run to that one extension', () => {
  assert.deepEqual(parseQuery('myidea.com'), { ok: true, name: 'myidea', tld: 'com' });
  assert.deepEqual(parseQuery('MyIdea.COM'), { ok: true, name: 'myidea', tld: 'com' });
  assert.deepEqual(parseQuery('myidea.tv'), { ok: true, name: 'myidea', tld: 'tv' });
});

test('multi-label extensions stay whole', () => {
  assert.deepEqual(parseQuery('myidea.co.uk'), { ok: true, name: 'myidea', tld: 'co.uk' });
});

test('a trailing dot (fully-qualified form) is stripped, not an error', () => {
  assert.deepEqual(parseQuery('myidea.com.'), { ok: true, name: 'myidea', tld: 'com' });
  assert.deepEqual(parseQuery('myidea.'), { ok: true, name: 'myidea', tld: null });
});

test('missing name / missing extension / junk are rejected with a message', () => {
  for (const bad of ['', '   ', '.com', 'my idea', 'my_idea', '-lead.com', 'myidea.c', 'myidea..com']) {
    const r = parseQuery(bad);
    assert.equal(r.ok, false, `expected ${JSON.stringify(bad)} to be rejected`);
    assert.equal(typeof r.message, 'string');
    assert.ok(r.message.length > 0);
  }
  assert.equal(parseQuery(undefined).ok, false);
});

// resolveTldBase backs single-TLD mode: same custom-over-bundled precedence as
// resolveEffectiveTlds, but an explicit request is NOT filtered by `disabled`.

const BUNDLED = { com: 'https://rdap.verisign.com/com/v1/', gg: null };

test('bundled TLD resolves to its bundled base', () => {
  assert.deepEqual(resolveTldBase(BUNDLED, { disabled: [], custom: {} }, 'com'), {
    base: 'https://rdap.verisign.com/com/v1/',
    known: true,
    disabled: false,
    custom: false,
  });
});

test('a custom base overrides the bundled one', () => {
  const r = resolveTldBase(BUNDLED, { disabled: [], custom: { com: 'https://custom.example/' } }, 'com');
  assert.equal(r.base, 'https://custom.example/');
  assert.equal(r.custom, true);
  assert.equal(r.known, true);
});

test('an explicitly requested TLD is still checked when disabled, and says so', () => {
  const r = resolveTldBase(BUNDLED, { disabled: ['com'], custom: {} }, 'com');
  assert.equal(r.base, 'https://rdap.verisign.com/com/v1/');
  assert.equal(r.disabled, true);
  assert.equal(r.known, true);
});

test('a disabled CUSTOM TLD keeps its custom base', () => {
  const r = resolveTldBase(BUNDLED, { disabled: ['zip'], custom: { zip: 'https://rdap.example/' } }, 'zip');
  assert.deepEqual(r, { base: 'https://rdap.example/', known: true, disabled: true, custom: true });
});

test('a null bundled base survives (the "no RDAP server" path), still known', () => {
  const r = resolveTldBase(BUNDLED, { disabled: [], custom: {} }, 'gg');
  assert.equal(r.base, null);
  assert.equal(r.known, true);
});

test('an unknown TLD resolves to a null base rather than an error', () => {
  const r = resolveTldBase(BUNDLED, { disabled: [], custom: {} }, 'quux');
  assert.deepEqual(r, { base: null, known: false, disabled: false, custom: false });
});

test('overrides default to empty (no throw on a bare call)', () => {
  assert.equal(resolveTldBase(BUNDLED, undefined, 'com').base, 'https://rdap.verisign.com/com/v1/');
});
