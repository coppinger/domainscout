import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { classifyDomain, whoisQuery, verifyAvailable, classifyAvailability } from '../src/whois.js';

// ── classifyDomain (pure) ─────────────────────────────────────────────────────

// The real nic.tv response for the reported bug (mahi.tv) — the regression anchor.
const NIC_TV_RESERVED =
  'Reserved Domain Name\n' +
  'URL of the ICANN Whois Inaccuracy Complaint Form: https://www.icann.org/wicf/\n' +
  '>>> Last update of WHOIS database: 2026-06-21T22:00:45Z <<<\n';

test('classifyDomain: nic.tv "Reserved Domain Name" -> reserved (the mahi.tv bug)', () => {
  assert.equal(classifyDomain(NIC_TV_RESERVED), 'reserved');
});

test('classifyDomain: "status: reserved" -> reserved', () => {
  assert.equal(classifyDomain('Domain Status: reserved\n'), 'reserved');
});

test('classifyDomain: not-found phrasings -> free', () => {
  for (const t of ['No match for "FOO.TV"', 'NOT FOUND', 'No Data Found', 'No entries found']) {
    assert.equal(classifyDomain(t), 'free', t);
  }
});

test('classifyDomain: real registration metadata -> registered', () => {
  const reg = 'Domain Name: GOOGLE.COM\nRegistrar: MarkMonitor\nCreation Date: 1997-09-15T04:00:00Z\n';
  assert.equal(classifyDomain(reg), 'registered');
});

test('classifyDomain: "All rights reserved" legalese alone -> unknown (no false reserved)', () => {
  assert.equal(classifyDomain('Copyright 2026. All rights reserved by the registry.'), 'unknown');
});

test('classifyDomain: a registered domain with a rights-reserved footer stays registered', () => {
  const reg = 'Domain Name: EXAMPLE.TV\nCreation Date: 2001-01-01\n... All rights reserved by VeriSign.';
  assert.equal(classifyDomain(reg), 'registered');
});

test('classifyDomain: empty / unrecognized -> unknown', () => {
  assert.equal(classifyDomain(''), 'unknown');
  assert.equal(classifyDomain('something totally unexpected'), 'unknown');
});

test('classifyDomain: registries without a "Domain Name:" line still detect registration', () => {
  // CIDR (.gg) style — no "Domain Name:" echo, just status prose.
  assert.equal(classifyDomain('Domain:\n   nic.gg\nRegistered on 24th April 1997\n'), 'registered');
  assert.equal(classifyDomain('Registration status:\n   Registered until cancelled\n'), 'registered');
  // DENIC (.de) terse status.
  assert.equal(classifyDomain('Domain: example.de\nStatus: connect\n'), 'registered');
  assert.equal(classifyDomain('Status: free\n'), 'free');
});

// ── whoisQuery (real sockets against a local fake server) ─────────────────────

// Spin up an ephemeral WHOIS-like server that replies based on the query.
function fakeWhois(responder) {
  const server = net.createServer((sock) => {
    sock.on('data', (buf) => sock.end(responder(buf.toString().trim())));
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })),
  );
}

test('whoisQuery: sends the query and returns the server response', async () => {
  const { server, port } = await fakeWhois((q) => `you asked: ${q}`);
  try {
    const text = await whoisQuery('127.0.0.1', 'foo.tv', { port });
    assert.equal(text, 'you asked: foo.tv');
  } finally {
    server.close();
  }
});

test('whoisQuery: connection refused -> "" (fail-soft, never throws)', async () => {
  const text = await whoisQuery('127.0.0.1', 'foo.tv', { port: 1, ms: 1000 });
  assert.equal(text, '');
});

// ── verifyAvailable (only refines available downward) ─────────────────────────

async function withServer(responder, fn) {
  const { server, port } = await fakeWhois(responder);
  try {
    return await fn(port);
  } finally {
    server.close();
  }
}

test('verifyAvailable: reserved WHOIS -> reserved', async () => {
  await withServer(() => NIC_TV_RESERVED, (port) =>
    verifyAvailable('mahi', 'tv', { tv: '127.0.0.1' }, { port }).then((r) =>
      assert.equal(r, 'reserved'),
    ),
  );
});

test('verifyAvailable: registered WHOIS -> taken', async () => {
  const reg = 'Domain Name: GOOGLE.TV\nCreation Date: 2005-01-01\n';
  await withServer(() => reg, (port) =>
    verifyAvailable('google', 'tv', { tv: '127.0.0.1' }, { port }).then((r) =>
      assert.equal(r, 'taken'),
    ),
  );
});

test('verifyAvailable: free WHOIS -> stays available', async () => {
  await withServer(() => 'No match for "FREENAME.TV"', (port) =>
    verifyAvailable('freename', 'tv', { tv: '127.0.0.1' }, { port }).then((r) =>
      assert.equal(r, 'available'),
    ),
  );
});

test('verifyAvailable: WHOIS unreachable -> stays available (failure never reserves/takes)', async () => {
  const r = await verifyAvailable('foo', 'tv', { tv: '127.0.0.1' }, { port: 1, ms: 1000 });
  assert.equal(r, 'available');
});

test('verifyAvailable: no WHOIS server known -> stays available', async () => {
  // No bundled entry for .zz and (with a bogus opts) the IANA referral yields
  // nothing reachable, so the RDAP verdict stands.
  const r = await verifyAvailable('foo', 'zz', {}, { port: 1, ms: 1000 });
  assert.equal(r, 'available');
});

// ── classifyAvailability (WHOIS as a PRIMARY source for RDAP-less TLDs) ────────

test('classifyAvailability: free WHOIS -> available', async () => {
  await withServer(() => 'The queried object does not exist: DOMAIN NOT FOUND', (port) =>
    classifyAvailability('openname', 'co', { co: '127.0.0.1' }, { port }).then((r) =>
      assert.equal(r, 'available'),
    ),
  );
});

test('classifyAvailability: registered WHOIS -> taken', async () => {
  const reg = 'Domain Name: GOOGLE.CO\nDomain Status: clientTransferProhibited\nCreation Date: 1999-09-13\n';
  await withServer(() => reg, (port) =>
    classifyAvailability('google', 'co', { co: '127.0.0.1' }, { port }).then((r) =>
      assert.equal(r, 'taken'),
    ),
  );
});

test('classifyAvailability: .gg-style registration prose -> taken', async () => {
  await withServer(() => 'Domain:\n  nic.gg\nRegistered on 24th April 1997\n', (port) =>
    classifyAvailability('nic', 'gg', { gg: '127.0.0.1' }, { port }).then((r) =>
      assert.equal(r, 'taken'),
    ),
  );
});

test('classifyAvailability: reserved WHOIS -> reserved', async () => {
  await withServer(() => NIC_TV_RESERVED, (port) =>
    classifyAvailability('mahi', 'co', { co: '127.0.0.1' }, { port }).then((r) =>
      assert.equal(r, 'reserved'),
    ),
  );
});

test('classifyAvailability: ambiguous WHOIS -> unsupported (never a guess)', async () => {
  await withServer(() => 'Status: ok\nsome registry blurb', (port) =>
    classifyAvailability('foo', 'it', { it: '127.0.0.1' }, { port }).then((r) =>
      assert.equal(r, 'unsupported'),
    ),
  );
});

test('classifyAvailability: WHOIS unreachable -> unsupported (failure never reads as taken)', async () => {
  const r = await classifyAvailability('foo', 'co', { co: '127.0.0.1' }, { port: 1, ms: 1000 });
  assert.equal(r, 'unsupported');
});

test('classifyAvailability: no WHOIS server known -> unsupported', async () => {
  const r = await classifyAvailability('foo', 'zz', {}, { port: 1, ms: 1000 });
  assert.equal(r, 'unsupported');
});
