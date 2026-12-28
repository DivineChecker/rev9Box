/**
 * Offline tests for the host-held TeraBox session (v1.15): one-time connect
 * via POST /api/session, sealed at rest, then every URL plays in full.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DATA = mkdtempSync(join(tmpdir(), 'rev9box-session-'));
process.env.DATA_DIR = DATA;

const { createSessionStore } = await import('../lib/session.js');
const { route, sessionInfo, sessionStore, serverCookie, resetSessionVerdict } = await import('../lib/app.js');
const { openapiDocument } = await import('../lib/openapi.js');
const { TeraboxClient } = await import('../lib/terabox.js');

const ORIGIN = 'http://localhost:3000';
const JSON_HEADERS = { 'content-type': 'application/json' };
const savedDataDir = DATA;

test.after(() => {
  try { rmSync(savedDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('session store: set, get, persistence, meta, clear', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rev9box-store-'));
  const s = createSessionStore({ dir });
  assert.equal(s.get(), null);
  assert.equal(s.meta(), null);

  const meta = s.set('ndus=abc123; csrfToken=tok');
  assert.equal(meta.has_cookie, true);
  assert.ok(meta.saved_at);
  assert.equal(s.get(), 'ndus=abc123; csrfToken=tok');

  // A fresh instance (a restart) can still read it.
  assert.equal(createSessionStore({ dir }).get(), 'ndus=abc123; csrfToken=tok');

  // Plaintext must not be on disk.
  const onDisk = readFileSync(join(dir, 'session.json'), 'utf8');
  assert.doesNotMatch(onDisk, /abc123/);
  assert.match(onDisk, /"sealed"/);
  // 0600 on the store and the key file.
  assert.equal(statSync(join(dir, 'session.json')).mode & 0o777, 0o600);
  assert.equal(statSync(join(dir, '.session.key')).mode & 0o777, 0o600);

  s.clear();
  assert.equal(s.get(), null);
  assert.equal(s.meta(), null);
  rmSync(dir, { recursive: true, force: true });
});

test('session store: read paths never create files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rev9box-store2-'));
  const s = createSessionStore({ dir });
  assert.equal(s.get(), null);
  assert.equal(s.meta(), null);
  assert.equal(existsSync(join(dir, '.session.key')), false);
  rmSync(dir, { recursive: true, force: true });
});

test('session store: TOKEN_SECRET makes the key portable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rev9box-store3-'));
  const a = createSessionStore({ dir, tokenSecret: 'secret-one' });
  a.set('ndus=portable1234567890');
  const b = createSessionStore({ dir, tokenSecret: 'secret-two' });
  assert.equal(b.get(), null, 'a different secret must not open it');
  const c = createSessionStore({ dir, tokenSecret: 'secret-one' });
  // set() strips the ndus= prefix; the store holds the bare token
  assert.equal(c.get(), 'portable1234567890');
  rmSync(dir, { recursive: true, force: true });
});

test('api/session: POST stores, GET reports without leaking, DELETE clears', async () => {
  const secret = 'ndus=STORESECRET9990123456789';
  let res = await route({ method: 'GET', path: '/api/session', query: {}, origin: ORIGIN });
  assert.equal(res.status, 200);
  let data = JSON.parse(res.body);
  assert.equal(data.session.configured, false);

  // No cookie -> 400.
  res = await route({ method: 'POST', path: '/api/session', query: {}, body: '{}', origin: ORIGIN, headers: JSON_HEADERS });
  assert.equal(res.status, 400);

  // Not an ndus value -> 400.
  res = await route({
    method: 'POST', path: '/api/session', query: {}, origin: ORIGIN, headers: JSON_HEADERS,
    body: JSON.stringify({ cookie: 'not-a-cookie' }),
  });
  assert.equal(res.status, 400);

  // Cookie in the query string is ignored (POST body only).
  res = await route({
    method: 'POST', path: '/api/session', query: { cookie: secret }, body: '{}', origin: ORIGIN, headers: JSON_HEADERS,
  });
  assert.equal(res.status, 400);

  // A real paste: verify:false keeps this test offline.
  res = await route({
    method: 'POST', path: '/api/session', query: {}, origin: ORIGIN, headers: JSON_HEADERS,
    body: JSON.stringify({ cookie: secret, verify: false }),
  });
  assert.equal(res.status, 200);
  data = JSON.parse(res.body);
  assert.equal(data.success, true);
  assert.equal(data.stored, true);
  assert.equal(data.session.configured, true);
  assert.equal(data.session.source, 'stored session');
  assert.equal(data.session.stored, true);
  assert.doesNotMatch(res.body, /STORESECRET999/);

  // The bare ndus value works too.
  res = await route({
    method: 'POST', path: '/api/session', query: {}, origin: ORIGIN, headers: JSON_HEADERS,
    body: JSON.stringify({ cookie: 'plainvalue7770123456789', verify: false }),
  });
  assert.equal(res.status, 200);
  assert.equal(serverCookie(), 'plainvalue7770123456789');

  // GET and health never echo the cookie.
  res = await route({ method: 'GET', path: '/api/session', query: {}, origin: ORIGIN });
  assert.doesNotMatch(res.body, /plainvalue777/);
  res = await route({ method: 'GET', path: '/api/health', query: {}, origin: ORIGIN });
  assert.doesNotMatch(res.body, /plainvalue777/);
  assert.equal(JSON.parse(res.body).session.stored, true);

  // DELETE clears.
  res = await route({ method: 'DELETE', path: '/api/session', query: {}, origin: ORIGIN });
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).cleared, true);
  assert.equal(JSON.parse(res.body).session.configured, false);
  assert.equal(serverCookie(), null);
});

test('api/session: GET/POST/DELETE envelope and 405 on PUT', async () => {
  const res = await route({ method: 'PUT', path: '/api/session', query: {}, origin: ORIGIN });
  assert.equal(res.status, 405);
});

test('serverCookie: NDUS env wins over the stored session', async () => {
  // set() normalizes legacy prefixed records to the bare value
  sessionStore().set('ndus=storedvalue1234567890');
  assert.equal(sessionStore().get(), 'storedvalue1234567890');
  const saved = process.env.NDUS;
  delete process.env.NDUS;
  try {
    assert.equal(serverCookie(), 'storedvalue1234567890');
    process.env.NDUS = 'ndus=envvalue2';
    assert.equal(serverCookie(), 'envvalue2');
  } finally {
    if (saved === undefined) delete process.env.NDUS; else process.env.NDUS = saved;
    sessionStore().clear();
    resetSessionVerdict();
  }
});

test('sessionInfo: source is honest about stored vs env', () => {
  const saved = process.env.NDUS;
  delete process.env.NDUS;
  try {
    sessionStore().clear();
    resetSessionVerdict();
    let info = sessionInfo();
    assert.equal(info.configured, false);
    assert.equal(info.stored, false);
    assert.equal(info.source, null);
    assert.match(info.note, /connect/i);

    sessionStore().set('ndus=storedx1234567890');
    info = sessionInfo();
    assert.equal(info.configured, true);
    assert.equal(info.source, 'stored session');
    assert.equal(info.stored, true);
    assert.doesNotMatch(JSON.stringify(info), /storedx/);
  } finally {
    sessionStore().clear();
    if (saved === undefined) delete process.env.NDUS; else process.env.NDUS = saved;
    resetSessionVerdict();
  }
});

test('openapi lists /api/session with get, post and delete', () => {
  const doc = openapiDocument({ origin: 'https://x.example' });
  assert.ok(doc.paths['/api/session']);
  assert.ok(doc.paths['/api/session'].get);
  assert.ok(doc.paths['/api/session'].post);
  assert.ok(doc.paths['/api/session'].delete);
});

test('resolve with a bare URL uses the stored session (no per-request cookie)', async () => {
  const seen = [];
  const orig = TeraboxClient.prototype.fetchAll;
  TeraboxClient.prototype.fetchAll = function (...args) {
    seen.push({ ndus: this.ndus, url: args[0] });
    return Promise.resolve({ success: false, status: 400, error: { errno: -1, message: 'stub' } });
  };
  const saved = process.env.NDUS;
  delete process.env.NDUS;
  try {
    sessionStore().set('ndus=storedsession1234567890');
    const res = await route({
      method: 'POST', path: '/api/resolve', query: {}, origin: ORIGIN,
      body: JSON.stringify({ url: 'https://terabox.com/s/1DEMOtoken0001' }),
    });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].ndus, 'storedsession1234567890');
    // The stub fails, which is fine: the point is which cookie reached TeraBox.
    assert.equal(JSON.parse(res.body).success, false);

    // An explicit per-request cookie still wins.
    await route({
      method: 'POST', path: '/api/resolve', query: {}, origin: ORIGIN,
      body: JSON.stringify({ url: 'https://terabox.com/s/1DEMOtoken0002', cookie: 'ndus=visitorcookie1234567890' }),
    });
    assert.equal(seen[1].ndus, 'visitorcookie1234567890');
  } finally {
    TeraboxClient.prototype.fetchAll = orig;
    sessionStore().clear();
    resetSessionVerdict();
    if (saved === undefined) delete process.env.NDUS; else process.env.NDUS = saved;
  }
});

test('api/session: POST requires JSON and honours optional ADMIN_TOKEN', async () => {
  // Plain-text body is refused (a cross-site form cannot send JSON).
  let res = await route({
    method: 'POST', path: '/api/session', query: {}, origin: ORIGIN,
    headers: { 'content-type': 'text/plain' },
    body: JSON.stringify({ cookie: 'ndus=plaintext1234567890', verify: false }),
  });
  assert.equal(res.status, 415);

  const saved = process.env.ADMIN_TOKEN;
  process.env.ADMIN_TOKEN = 'owner-token-1';
  try {
    res = await route({
      method: 'POST', path: '/api/session', query: {}, origin: ORIGIN, headers: JSON_HEADERS,
      body: JSON.stringify({ cookie: 'ndus=needsadmin1234567890', verify: false }),
    });
    assert.equal(res.status, 401);
    res = await route({
      method: 'DELETE', path: '/api/session', query: {}, origin: ORIGIN, headers: JSON_HEADERS,
    });
    assert.equal(res.status, 401);
    res = await route({
      method: 'POST', path: '/api/session', query: {}, origin: ORIGIN,
      headers: { ...JSON_HEADERS, 'x-admin-token': 'owner-token-1' },
      body: JSON.stringify({ cookie: 'ndus=needsadmin1234567890', verify: false }),
    });
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.body).stored, true);
    // GET stays open (it never returns the secret).
    res = await route({ method: 'GET', path: '/api/session', query: {}, origin: ORIGIN });
    assert.equal(res.status, 200);
    await route({ method: 'DELETE', path: '/api/session', query: {}, origin: ORIGIN, headers: { 'x-admin-token': 'owner-token-1' } });
  } finally {
    if (saved === undefined) delete process.env.ADMIN_TOKEN; else process.env.ADMIN_TOKEN = saved;
    sessionStore().clear();
    resetSessionVerdict();
  }
});
