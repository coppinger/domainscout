import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { checkOne, sweep, mergeRows } from '../src/scout.js';

// The cascade in scout.js used to live inline in bin/, where it was untestable
// (bin exports nothing). These tests pin the layer-ordering rules that the whole
// tool's correctness rests on — above all that no failure ever reads as 'taken'.

// ── A local stand-in for a WHOIS server ──────────────────────────────────────
// Same idiom as whois.test.js: a real socket on 127.0.0.1, so the TCP path is
// exercised rather than mocked away.

let server;
let port;
let whoisReply = '';

before(async () => {
  server = net.createServer((socket) => {
    socket.on('data', () => {
      socket.end(whoisReply);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
});

after(() => server?.close());

// Point every TLD at the local server and keep timeouts short so a hang fails fast.
const whoisMap = new Proxy({}, { get: () => '127.0.0.1' });
const whoisOpts = () => ({ port, ms: 2000 });

const REGISTERED = 'Domain Name: EXAMPLE.COM\nRegistrar: Foo\nCreation Date: 2001-01-01T00:00:00Z\n';
const RESERVED = 'Reserved Domain Name\n';
const FREE = 'No match for "EXAMPLE.COM"\n';

const rdap = (status) => async () => ({ status });
const RDAP_BASE = 'https://rdap.example/';

// ── checkOne: the RDAP layer ─────────────────────────────────────────────────

test('checkOne: RDAP 200 -> taken (no WHOIS call needed)', async () => {
  whoisReply = FREE; // would say "free" — must not be consulted for a 200
  const got = await checkOne('example', 'com', RDAP_BASE, {
    whoisMap, whoisOpts: whoisOpts(), fetchImpl: rdap(200),
  });
  assert.equal(got, 'taken');
});

test('checkOne: RDAP 500 -> error, NEVER taken (the load-bearing invariant)', async () => {
  for (const status of [403, 429, 500, 503]) {
    const got = await checkOne('example', 'com', RDAP_BASE, {
      whoisMap, whoisOpts: whoisOpts(), fetchImpl: rdap(status),
    });
    assert.equal(got, 'error', `HTTP ${status} must be 'error'`);
  }
});

test('checkOne: a thrown network error -> error, never a verdict', async () => {
  const boom = async () => { throw new Error('ECONNREFUSED'); };
  const got = await checkOne('example', 'com', RDAP_BASE, {
    whoisMap, whoisOpts: whoisOpts(), fetchImpl: boom,
  });
  assert.equal(got, 'error');
});

// ── checkOne: the WHOIS cross-check refines an RDAP 'available' DOWNWARD ─────

test('checkOne: RDAP 404 + WHOIS reserved -> reserved (the mahi.tv bug)', async () => {
  whoisReply = RESERVED;
  const got = await checkOne('mahi', 'tv', RDAP_BASE, {
    whoisMap, whoisOpts: whoisOpts(), fetchImpl: rdap(404),
  });
  assert.equal(got, 'reserved');
});

test('checkOne: RDAP 404 + WHOIS registered -> taken', async () => {
  whoisReply = REGISTERED;
  const got = await checkOne('example', 'com', RDAP_BASE, {
    whoisMap, whoisOpts: whoisOpts(), fetchImpl: rdap(404),
  });
  assert.equal(got, 'taken');
});

test("checkOne: RDAP 404 + ambiguous WHOIS -> available (RDAP's verdict stands)", async () => {
  whoisReply = 'something totally unexpected';
  const got = await checkOne('example', 'com', RDAP_BASE, {
    whoisMap, whoisOpts: whoisOpts(), fetchImpl: rdap(404),
  });
  assert.equal(got, 'available');
});

test('checkOne: noWhois skips the cross-check entirely', async () => {
  whoisReply = RESERVED; // would refine to 'reserved' if consulted
  const got = await checkOne('mahi', 'tv', RDAP_BASE, {
    whoisMap, whoisOpts: whoisOpts(), fetchImpl: rdap(404), noWhois: true,
  });
  assert.equal(got, 'available');
});

// ── checkOne: WHOIS as the PRIMARY source (null RDAP base) ───────────────────

test('checkOne: null base + WHOIS free -> available', async () => {
  whoisReply = FREE;
  assert.equal(await checkOne('example', 'co', null, { whoisMap, whoisOpts: whoisOpts() }), 'available');
});

test('checkOne: null base + WHOIS registered -> taken', async () => {
  whoisReply = REGISTERED;
  assert.equal(await checkOne('example', 'co', null, { whoisMap, whoisOpts: whoisOpts() }), 'taken');
});

test('checkOne: null base + ambiguous WHOIS -> unsupported, not a guess', async () => {
  whoisReply = 'blah blah blah';
  assert.equal(await checkOne('example', 'co', null, { whoisMap, whoisOpts: whoisOpts() }), 'unsupported');
});

test('checkOne: null base + noWhois -> unsupported', async () => {
  whoisReply = FREE;
  const got = await checkOne('example', 'co', null, { whoisMap, whoisOpts: whoisOpts(), noWhois: true });
  assert.equal(got, 'unsupported');
});

// ── sweep: fan-out, alignment, streaming ─────────────────────────────────────

test('sweep: returns one row per TLD, index-aligned with the map', async () => {
  whoisReply = FREE;
  const map = { com: RDAP_BASE, net: RDAP_BASE, co: null };
  const rows = await sweep('example', map, {
    whoisMap, whoisOpts: whoisOpts(), fetchImpl: rdap(200), concurrency: 2,
  });
  assert.deepEqual(rows.map((r) => r.tld), ['com', 'net', 'co']);
  assert.equal(rows.length, 3);
});

test('sweep: onAvailability fires once per TLD with the returned row objects', async () => {
  whoisReply = FREE;
  const seen = [];
  const map = { com: RDAP_BASE, net: RDAP_BASE, org: RDAP_BASE };
  const rows = await sweep('example', map, {
    whoisMap, whoisOpts: whoisOpts(), fetchImpl: rdap(200), onAvailability: (r) => seen.push(r),
  });
  assert.equal(seen.length, 3);
  assert.deepEqual(new Set(seen.map((r) => r.tld)), new Set(['com', 'net', 'org']));
  // Same objects, so a streaming caller can't observe a stale copy.
  for (const row of rows) assert.ok(seen.includes(row));
});

test('sweep: a throwing onAvailability callback cannot lose a TLD', async () => {
  whoisReply = FREE;
  const map = { com: RDAP_BASE, net: RDAP_BASE };
  const rows = await sweep('example', map, {
    whoisMap, whoisOpts: whoisOpts(), fetchImpl: rdap(200),
    onAvailability: () => { throw new Error('caller bug'); },
  });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.availability), ['taken', 'taken']);
});

test('sweep: no Fastly key -> gaps stay gaps (fill-only, fail-soft)', async () => {
  whoisReply = 'ambiguous';
  const rows = await sweep('example', { co: null }, { whoisMap, whoisOpts: whoisOpts() });
  assert.equal(rows[0].availability, 'unsupported');
});

test('sweep: the Fastly backstop fills a gap and re-emits only the changed row', async () => {
  whoisReply = 'ambiguous'; // -> 'unsupported', i.e. a gap for the backstop
  const seen = [];
  const fetchImpl = async (url) => {
    // The RDAP call for .com, then the Fastly status call for the .co gap.
    if (String(url).startsWith(RDAP_BASE)) return { status: 200 };
    return { status: 200, json: async () => ({ status: 'inactive' }) };
  };
  const rows = await sweep('example', { com: RDAP_BASE, co: null }, {
    whoisMap, whoisOpts: whoisOpts(), fetchImpl, fastlyKey: 'k',
    onAvailability: (r) => seen.push({ tld: r.tld, availability: r.availability }),
  });

  assert.deepEqual(rows.map((r) => r.availability), ['taken', 'available']);
  // 2 from the pool + 1 re-emit for the row the backfill actually changed.
  assert.equal(seen.length, 3);
  assert.deepEqual(seen[2], { tld: 'co', availability: 'available' });
});

test('sweep: an empty map yields an empty result, not a hang', async () => {
  assert.deepEqual(await sweep('example', {}, { whoisMap }), []);
});

// ── mergeRows ────────────────────────────────────────────────────────────────

test('mergeRows: attaches price and derives no-price', () => {
  const rows = mergeRows(
    [
      { tld: 'com', availability: 'available' },
      { tld: 'io', availability: 'available' },
      { tld: 'net', availability: 'taken' },
      { tld: 'tv', availability: 'reserved' },
    ],
    { com: 11.08, net: 12, tv: 26.26 },
  );
  assert.deepEqual(rows, [
    { tld: 'com', status: 'available', price: 11.08 },
    { tld: 'io', status: 'no-price', price: null }, // available with no price
    { tld: 'net', status: 'taken', price: 12 },
    { tld: 'tv', status: 'reserved', price: 26.26 }, // reserved never derives to no-price
  ]);
});

test('mergeRows: an absent price map leaves every row priceless, not broken', () => {
  const rows = mergeRows([{ tld: 'com', availability: 'available' }]);
  assert.deepEqual(rows, [{ tld: 'com', status: 'no-price', price: null }]);
});
