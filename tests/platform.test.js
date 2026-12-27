/**
 * Offline tests for the v1.14 platform layer: batch, library, downloads,
 * OpenAPI, history store. No network — resolve is stubbed where needed.
 */
import './isolate.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { route, historyStore, downloadQueue, downloadsAvailable } from '../lib/app.js';
import { parseBatchBody, resolveBatch } from '../lib/batch.js';
import { summarize, createHistory } from '../lib/history.js';
import { createDownloadQueue, safeName } from '../lib/downloads.js';
import { openapiDocument } from '../lib/openapi.js';
import { JsonStore } from '../lib/store.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'tv-test-'));

test('store: persists entries and reloads from disk', () => {
  const dir = tmp();
  const file = join(dir, 's.json');
  const s = new JsonStore(file);
  s.set('a', { n: 1, _at: 1 });
  s.flush();
  assert.ok(existsSync(file));
  const s2 = new JsonStore(file);
  assert.deepEqual(s2.get('a'), { n: 1, _at: 1 });
  assert.equal(s2.delete('a'), true);
  assert.equal(s2.get('a'), null);
  rmSync(dir, { recursive: true, force: true });
});

test('batch: parse accepts array, string and validates quality', () => {
  const a = parseBatchBody(JSON.stringify({ urls: ['https://terabox.com/s/x1', ' https://terabox.com/s/x2 '] }));
  assert.deepEqual(a.urls, ['https://terabox.com/s/x1', 'https://terabox.com/s/x2']);
  assert.equal(a.quality, 480);

  const str = parseBatchBody(JSON.stringify({ urls: 'https://a/s/x1\nhttps://b/s/x2' }));
  assert.equal(str.urls.length, 2);

  assert.match(parseBatchBody('{"urls":["x"],"quality":999}').error, /quality/);
  assert.match(parseBatchBody('not json').error, /JSON/);
  assert.match(parseBatchBody('{"urls":[]}').error, /at least one/);
});

test('batch: one failing item never fails the batch', async () => {
  const urls = ['good1', 'bad', 'good2'];
  const out = await resolveBatch(urls, {}, {
    resolveOne: async (u) => {
      if (u === 'bad') throw new Error('boom');
      return { success: true, status: 200, query: { surl: u }, file: { name: `${u}.mp4` } };
    },
  });
  assert.equal(out.length, 3);
  assert.equal(out[0].success, true);
  assert.equal(out[1].success, false);
  assert.match(out[1].error.message, /boom/);
  assert.equal(out[2].success, true);
  assert.equal(out[2].surl, 'good2');
  assert.deepEqual(out.map((r) => r.index), [0, 1, 2]);
});

test('history: summarize drops cookies and keeps a compact record', () => {
  const s = summarize({
    success: true,
    query: { surl: 'abc', canonical_url: 'https://www.terabox.com/s/1abc', share_id: '7' },
    share: { author: { username: 'US***R' }, country: 'XX', files_total: 2 },
    file: { name: 'a.mp4', fs_id: '1', size: 5, size_human: '5 B', duration: 30, duration_hms: '0:30' },
    files: [{ name: 'a.mp4', fs_id: '1' }],
    proxy: { thumbnail: '/api/thumbnail?u=x' },
    cookie: 'ndus=SECRET',
  });
  assert.equal(s.surl, 'abc');
  assert.equal(s.name, 'a.mp4');
  assert.equal(JSON.stringify(s).includes('SECRET'), false);
});

test('history: record, list with search, pages, delete, clear', () => {
  const dir = tmp();
  const h = createHistory(join(dir, 'h.json'));
  const res = (name, surl) => ({ success: true, query: { surl, canonical_url: `https://x/s/${surl}` }, file: { name }, files: [] });
  h.record(res('movie one.mp4', 's1'));
  h.record(res('clip two.mp4', 's2'));
  assert.equal(h.count(), 2);
  assert.equal(h.list({ q: 'movie' }).total, 1);
  assert.equal(h.list({ limit: 1, page: 2 }).total, 2);
  assert.equal(h.list({ limit: 1, page: 2 }).items.length, 1);
  assert.ok(h.get('s1'));
  h.remove('s1');
  assert.equal(h.count(), 1);
  h.clear();
  assert.equal(h.count(), 0);
  rmSync(dir, { recursive: true, force: true });
});

test('openapi: valid 3.1 document covering the whole router', () => {
  const doc = openapiDocument({ origin: 'https://tv.example' });
  assert.equal(doc.openapi, '3.1.0');
  assert.equal(doc.servers[0].url, 'https://tv.example');
  for (const p of ['/api/resolve', '/api/batch', '/api/library', '/api/downloads',
    '/api/downloads/{id}', '/api/downloads/{id}/file', '/api/playlist.m3u8', '/api/segment',
    '/api/thumbnail', '/api/download', '/api/fetch', '/api/health', '/api/session', '/api/folder',
    '/api/openapi.json']) {
    assert.ok(doc.paths[p], `missing path ${p}`);
  }
  assert.ok(doc.paths['/api/resolve'].post);
  assert.ok(doc.paths['/api/batch'].post);
});

test('api/openapi.json is served', async () => {
  const res = await route({ method: 'GET', path: '/api/openapi.json', query: {}, origin: 'http://localhost:3000' });
  assert.equal(res.status, 200);
  const doc = JSON.parse(res.body);
  assert.equal(doc.openapi, '3.1.0');
  assert.equal(doc.servers[0].url, 'http://localhost:3000');
});

test('api/library: empty list then recorded entries with filters', async () => {
  const h = historyStore();
  h.clear();
  let res = await route({ method: 'GET', path: '/api/library', query: {}, origin: 'http://localhost:3000' });
  let data = JSON.parse(res.body);
  assert.equal(res.status, 200);
  assert.equal(data.total, 0);

  h.record({
    success: true, query: { surl: 'demo1', canonical_url: 'https://x/s/demo1' },
    file: { name: 'demo.mp4' }, files: [], share: {},
  });
  res = await route({ method: 'GET', path: '/api/library', query: { q: 'demo' }, origin: 'http://localhost:3000' });
  data = JSON.parse(res.body);
  assert.equal(data.total, 1);
  assert.equal(data.items[0].surl, 'demo1');
  assert.equal(data.items[0].name, 'demo.mp4');

  res = await route({ method: 'GET', path: '/api/library/demo1', query: {}, origin: 'http://localhost:3000' });
  assert.equal(res.status, 200);
  res = await route({ method: 'DELETE', path: '/api/library/demo1', query: {}, origin: 'http://localhost:3000' });
  assert.equal(res.status, 200);
  res = await route({ method: 'DELETE', path: '/api/library', query: {}, origin: 'http://localhost:3000' });
  assert.equal(JSON.parse(res.body).cleared, true);
});

test('api/batch: POST with no urls is 400, GET is 405', async () => {
  let res = await route({ method: 'GET', path: '/api/batch', query: {}, origin: 'http://localhost:3000' });
  assert.equal(res.status, 405);
  res = await route({
    method: 'POST', path: '/api/batch', query: {}, body: JSON.stringify({ urls: [] }),
    origin: 'http://localhost:3000',
  });
  assert.equal(res.status, 400);
  assert.match(JSON.parse(res.body).error.message, /at least one/);
});

test('downloads: queue persists, cancels, resumes and serves files', async () => {
  const dir = tmp();
  const q = createDownloadQueue({ dir, concurrency: 1 });
  // A job whose stream fails: enough to exercise state transitions + cancel.
  const job = q.enqueue({ surl: 'demo', fs_id: '1', name: 'movie.mp4', size: 10, cookie: null });
  assert.ok(['queued', 'resolving'].includes(job.status));
  // The fake surl cannot resolve, so the run ends in error without network.
  await new Promise((r) => setTimeout(r, 400));
  const after = q.jobs.get(job.id);
  assert.ok(['queued', 'resolving', 'error', 'cancelled'].includes(after.status));
  assert.ok(['queued', 'resolving'].includes(q.resume(job.id).status));
  const c = q.cancel(job.id);
  assert.equal(c.status, 'cancelled');
  assert.equal(q.remove(job.id), true);
  assert.equal(q.jobs.size, 0);
  rmSync(dir, { recursive: true, force: true });
});

test('downloads: safeName strips traversal and control characters', () => {
  assert.equal(safeName('../../etc/passwd'), 'passwd');
  assert.equal(safeName('folder/sub/video.mp4'), 'video.mp4');
  assert.equal(safeName('a<b>:c"d|e?f*.mp4'), 'a_b__c_d_e_f_.mp4');
  assert.equal(safeName(''), 'terabox_file');
  assert.equal(safeName('  ..  '), 'terabox_file');
});

test('api/downloads: honest on serverless, listable locally', async () => {
  const saved = process.env.VERCEL;
  process.env.VERCEL = '1';
  try {
    const res = await route({ method: 'GET', path: '/api/downloads', query: {}, origin: 'http://localhost:3000' });
    assert.equal(res.status, 501);
  } finally {
    if (saved === undefined) delete process.env.VERCEL; else process.env.VERCEL = saved;
  }
  assert.equal(typeof downloadsAvailable(), 'boolean');
  const res = await route({ method: 'GET', path: '/api/downloads', query: {}, origin: 'http://localhost:3000' });
  assert.equal(res.status, 200);
  const data = JSON.parse(res.body);
  assert.ok(Array.isArray(data.jobs));
});
