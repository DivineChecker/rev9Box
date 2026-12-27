/**
 * Offline tests for folder browsing: a directory link lists every item in the
 * folder (files with per-file play/download links, plus subfolders), and
 * /api/folder lists one directory on demand.
 */
import './isolate.js';
import test from 'node:test';
import assert from 'node:assert/strict';

const { route, decodeToken } = await import('../lib/app.js');
const { TeraboxClient } = await import('../lib/terabox.js');

const ORIGIN = 'http://localhost:3000';

/** Stub the share page + directory listing; no network. */
function stubShare(listing) {
  const origLoad = TeraboxClient.prototype.loadShare;
  const origList = TeraboxClient.prototype.listDir;
  TeraboxClient.prototype.loadShare = async function loadShare() {
    this.surl = 'DEMOtoken0001';
    this.shareInfo = { shareid: 1, uk: '1', sign: 's', timestamp: 1, filesTotal: 2 };
    this.jsToken = 'ABC';
    return this.shareInfo;
  };
  TeraboxClient.prototype.listDir = async function listDir(dir) {
    return listing[dir] || [];
  };
  return () => {
    TeraboxClient.prototype.loadShare = origLoad;
    TeraboxClient.prototype.listDir = origList;
  };
}

const LISTING = {
  '/': [{ server_filename: 'root', path: '/root', isdir: '1' }],
  '/root/': [
    { server_filename: 'b.mp4', path: '/root/b.mp4', isdir: '0', size: '20', fs_id: '2', category: '1' },
    { server_filename: 'a.mp4', path: '/root/a.mp4', isdir: '0', size: '10', fs_id: '1', category: '1' },
    { server_filename: 'deep', path: '/root/deep', isdir: '1' },
    { server_filename: 'notes.pdf', path: '/root/notes.pdf', isdir: '0', size: '30', fs_id: '3', category: '3' },
  ],
  '/root/deep/': [
    { server_filename: 'c.mp4', path: '/root/deep/c.mp4', isdir: '0', size: '40', fs_id: '4', category: '1' },
  ],
};

test('/api/folder lists every item in a directory, with per-file links', async () => {
  const restore = stubShare(LISTING);
  try {
    const res = await route({
      method: 'GET', path: '/api/folder', origin: ORIGIN,
      query: { url: 'https://terabox.com/s/1DEMOtoken0001', dir: '/root/' },
    });
    assert.equal(res.status, 200);
    const data = JSON.parse(res.body);
    assert.equal(data.success, true);
    assert.equal(data.dir, '/root/');
    assert.equal(data.total, 4);

    // Subfolders are reported so the caller can walk into them.
    assert.deepEqual(data.folders.map((f) => f.name), ['deep']);
    assert.equal(data.folders[0].path, '/root/deep');

    // Every file is listed, sorted, directories excluded.
    assert.deepEqual(data.files.map((f) => f.name), ['a.mp4', 'b.mp4', 'notes.pdf']);

    // Each file carries its own signed play + download link (absolute, like
    // /api/resolve returns).
    for (const f of data.files) {
      assert.match(f.proxy.playlist, new RegExp(`^${ORIGIN}/api/playlist\\.m3u8\\?t=`));
      assert.match(f.proxy.download, new RegExp(`^${ORIGIN}/api/download\\?t=`));
      const token = decodeToken(f.proxy.playlist.split('t=')[1]);
      assert.equal(token.s, 'DEMOtoken0001');
      assert.equal(token.f, f.fs_id);
      assert.equal(token.n, f.name);
    }
  } finally {
    restore();
  }
});

test('/api/folder defaults to the share root and walks into the shared folder', async () => {
  const restore = stubShare(LISTING);
  try {
    const res = await route({
      method: 'GET', path: '/api/folder', origin: ORIGIN,
      query: { url: 'https://terabox.com/s/1DEMOtoken0001' },
    });
    assert.equal(res.status, 200);
    const data = JSON.parse(res.body);
    assert.equal(data.dir, '/');
    // The root listing holds only the shared folder itself.
    assert.deepEqual(data.folders.map((f) => f.name), ['root']);
    assert.deepEqual(data.files, []);
  } finally {
    restore();
  }
});

test('/api/folder refuses bad input and non-GET', async () => {
  const restore = stubShare(LISTING);
  try {
    let res = await route({ method: 'GET', path: '/api/folder', query: {}, origin: ORIGIN });
    assert.equal(res.status, 400);
    assert.match(JSON.parse(res.body).error.message, /missing url/);

    res = await route({
      method: 'GET', path: '/api/folder', origin: ORIGIN,
      query: { url: 'https://terabox.com/s/1DEMOtoken0001', dir: '/root/../../etc' },
    });
    assert.equal(res.status, 400);
    assert.match(JSON.parse(res.body).error.message, /absolute path/);

    res = await route({
      method: 'GET', path: '/api/folder', origin: ORIGIN,
      query: { url: 'https://terabox.com/s/1DEMOtoken0001', dir: 'relative' },
    });
    assert.equal(res.status, 400);

    res = await route({
      method: 'POST', path: '/api/folder', origin: ORIGIN,
      query: { url: 'https://terabox.com/s/1DEMOtoken0001' },
    });
    assert.equal(res.status, 405);
  } finally {
    restore();
  }
});

test('a directory link resolves to every item in the folder', async () => {
  const origLoad = TeraboxClient.prototype.loadShare;
  const origList = TeraboxClient.prototype.listDir;
  const origDlink = TeraboxClient.prototype.dlink;
  const origMeta = TeraboxClient.prototype.mediameta;
  const origStream = TeraboxClient.prototype.resolveStream;
  TeraboxClient.prototype.loadShare = async function loadShare() {
    this.surl = 'DEMOfolder03';
    this.shareInfo = {
      errno: 0, shareid: 5, uk: '5', username: 'u', surl: 'DEMOfolder03',
      ctime: 1700000000, filesTotal: 2, filePathList: ['/root'], sign: 's', timestamp: 1,
    };
    this.jsToken = 'ABC';
    return this.shareInfo;
  };
  TeraboxClient.prototype.listDir = async function listDir(dir) { return LISTING[dir] || []; };
  TeraboxClient.prototype.dlink = async () => ({ url: null, error: null, attempts: [] });
  TeraboxClient.prototype.mediameta = async () => ({});
  let streamCalls = 0;
  TeraboxClient.prototype.resolveStream = async () => {
    streamCalls += 1;
    return { url: null, quality: null, segments: [], ended: false };
  };
  try {
    const client = new TeraboxClient({ delay: 0 });
    const flat = await client.fetchAll('https://terabox.com/s/DEMOfolder03');

    assert.equal(flat.success, true);
    assert.equal(flat.share.is_folder, true);
    assert.equal(flat.share.root_dir, '/root');
    // Everything in the shared folder, not just the first entry.
    assert.deepEqual(flat.files.map((f) => f.name), ['b.mp4', 'a.mp4', 'notes.pdf']);
    // Subfolders are listed even when they are not walked.
    assert.deepEqual(flat.folders.map((f) => f.path), ['/root', '/root/deep']);

    // Stream resolution stays bounded: two videos in, two calls out.
    assert.equal(streamCalls, 2);

    const deep = await client.fetchAll('https://terabox.com/s/DEMOfolder03', { recursive: true });
    assert.deepEqual(deep.files.map((f) => f.name), ['b.mp4', 'a.mp4', 'notes.pdf', 'c.mp4']);
  } finally {
    TeraboxClient.prototype.loadShare = origLoad;
    TeraboxClient.prototype.listDir = origList;
    TeraboxClient.prototype.dlink = origDlink;
    TeraboxClient.prototype.mediameta = origMeta;
    TeraboxClient.prototype.resolveStream = origStream;
  }
});

test('a single-file share is not reported as a folder', async () => {
  const client = new TeraboxClient({ delay: 0 });
  client.loadShare = async () => {
    client.surl = 'DEMOtoken0001';
    client.shareInfo = {
      errno: 0, shareid: 1, uk: '1', username: 'u', surl: 'DEMOtoken0001',
      ctime: 1700000000, filesTotal: 1, filePathList: ['/'], sign: 's', timestamp: 1,
      fileInfo: { server_filename: 'clip.mp4', path: '/clip.mp4', isdir: '0', size: '10', fs_id: '1', category: '1' },
    };
    client.jsToken = 'ABC';
    return client.shareInfo;
  };
  client.dlink = async () => ({ url: null, error: null, attempts: [] });
  client.mediameta = async () => ({});
  client.resolveStream = async () => ({ url: null, quality: null, segments: [], ended: false });

  const res = await client.fetchAll('https://terabox.com/s/1DEMOtoken0001');
  assert.equal(res.share.is_folder, false);
  assert.deepEqual(res.folders, []);
  assert.deepEqual(res.files.map((f) => f.name), ['clip.mp4']);
});
