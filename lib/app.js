/**
 * rev9Box web layer — one router, three adapters (node, Vercel, Netlify).
 *
 * route(ctx) -> { status, headers, body }
 *   body: string | Buffer | AsyncIterable<Buffer>
 *
 * Why a proxy instead of handing out the raw /share/streaming URL:
 * that URL is signed with the caller session's `browserid` cookie and a short
 * timestamp. Re-used from another browser/IP it answers
 * `{"errno":400141,"errmsg":"need verify"}`. Serving the playlist through this
 * server keeps the session, refreshes the signature and rewrites every segment
 * URL, so the player never sees a stale link.
 */

import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createHistory } from './history.js';
import { createDownloadQueue } from './downloads.js';
import { parseBatchBody, resolveBatch } from './batch.js';
import { openapiDocument } from './openapi.js';
import { createSessionStore } from './session.js';

import {
  TeraboxClient,
  TeraboxError,
  humanSize,
  parseLink,
  canonicalUrl as canonicalShareUrl,
  KNOWN_DOMAINS,
  QUALITY_TYPES,
  normalizeNdus,
  API_HOST,
} from './terabox.js';

/** A single server-side session (NDUS env var) makes full video + a real
 *  dlink work for every visitor without pasting a cookie. Read lazily so a
 *  host restart or a test can change it. */
export function envNdu() {
  return normalizeNdus(process.env.NDUS || '') || null;
}

let _session = null;
let _sessionDir = null;

/** The host-held TeraBox session, set once through POST /api/session and
 *  stored sealed under DATA_DIR. Rebuilt when DATA_DIR changes so tests can
 *  point at a temp folder. */
export function sessionStore() {
  const dir = dataDir();
  if (!_session || _sessionDir !== dir) {
    _session = createSessionStore({ dir });
    _sessionDir = dir;
  }
  return _session;
}

/** Cookie a request should use when the caller sent none: an explicit NDUS
 *  env var wins, otherwise the stored session. Either way a bare share URL
 *  then plays the full video with no per-visitor cookie. */
export function serverCookie() {
  return envNdu() || sessionStore().get() || null;
}

export function sessionConfigured() {
  return Boolean(serverCookie());
}

/** Last piece of evidence that the configured session actually works.
 *  A set NDUS is only a claim; a resolved dlink or a non-preview playlist is
 *  proof. Never advertise full video on the strength of an env var alone. */
let sessionVerdict = null; // { ok: boolean, at: number, detail: string }

export function noteSessionVerdict(result) {
  const stream = result?.stream || {};
  const file = result?.file || {};
  const dur = Number(file.duration) || 0;
  const win = Number(stream.window_seconds) || 0;

  // A real dlink is the strongest proof a session works.
  if (result?.download_url) {
    sessionVerdict = { ok: true, at: Date.now(), detail: 'direct dlink' };
    return sessionVerdict;
  }
  // A playlist shorter than the file is a preview, whatever session sent it.
  // Checked before the captcha gate: a signed-in session can still be asked
  // for verify_v2 on dlink while its playlist already covers the whole file.
  if (stream.anonymous_preview) {
    const of = dur ? ` (${Math.round(win)}s of ${Math.round(dur)}s)` : '';
    sessionVerdict = { ok: false, at: Date.now(), detail: `preview-only playlist${of}` };
    return sessionVerdict;
  }
  // A captcha gate on dlink only means downloads are gated. When the playlist
  // covers the full duration, the session is signed in and working.
  if (result?.verify_required) {
    const full = Boolean(win) && dur > 0 && win >= dur - 2;
    sessionVerdict = full
      ? { ok: true, at: Date.now(), detail: 'full playlist (dlink captcha-gated)' }
      : { ok: false, at: Date.now(), detail: 'need verify_v2' };
    return sessionVerdict;
  }
  // Otherwise inconclusive: a short clip is served whole even anonymously, so
  // it proves nothing either way. Leave the previous verdict untouched.
  return sessionVerdict;
}

export function resetSessionVerdict() {
  sessionVerdict = null;
}

/** Health/index view of the server session: configured, verified, and why. */
export function sessionInfo() {
  const configured = sessionConfigured();
  const verified = sessionVerdict ? sessionVerdict.ok : null;
  const meta = sessionStore().meta();
  const env = envNdu();
  return {
    configured,
    source: env ? 'NDUS env' : configured ? 'stored session' : null,
    stored: Boolean(meta?.has_cookie),
    unreadable: Boolean(meta?.unreadable),
    saved_at: meta?.saved_at || null,
    verified,
    last_check_at: sessionVerdict ? new Date(sessionVerdict.at).toISOString() : null,
    detail: sessionVerdict ? sessionVerdict.detail : null,
    note: !configured
      ? meta?.unreadable
        ? 'stored session could not be opened (key changed): reconnect the TeraBox account'
        : 'anonymous: ~30 s playlist preview — connect a TeraBox account for full video'
      : verified === true
        ? `session verified (${sessionVerdict.detail}): full-length video`
        : verified === false
          ? `session configured but rejected (${sessionVerdict.detail}): anonymous limits apply`
          : 'session configured: resolve a long share to verify it',
  };
}

/** Ask TeraBox whether the stored session is actually signed in. Updates the
 *  verdict so the UI can show a truthful state. */
export async function checkStoredSession() {
  const cookie = serverCookie();
  if (!cookie) return { success: false, error: { message: 'no session configured' }, session: sessionInfo() };
  const client = new TeraboxClient({ delay: 0.05 });
  client.setSession(cookie);
  try {
    const res = await client.request('GET', `${API_HOST}/api/check/login?app_id=250528&web=1&channel=dubox&clienttype=0`, {
      headers: { Referer: 'https://www.terabox.com/' },
      timeout: 20,
      retries: 1,
    });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* non-JSON */ }
    const errno = Number(data?.errno);
    if (errno === 0) {
      sessionVerdict = { ok: true, at: Date.now(), detail: 'login confirmed' };
      return { success: true, logged_in: true, session: sessionInfo() };
    }
    sessionVerdict = { ok: false, at: Date.now(), detail: `not signed in (errno ${Number.isFinite(errno) ? errno : '?'})` };
    return { success: true, logged_in: false, session: sessionInfo() };
  } catch (err) {
    return { success: false, error: { message: err.message || 'check failed' }, session: sessionInfo() };
  }
}

const SHARE_TTL_MS = 10 * 60 * 1000;

/** surl -> { client, at } */
const shareCache = new Map();

/** Resolve-result cache (success only, no cookie): key -> { result, at } */
const resolveCache = new Map();
const RESOLVE_CACHE_TTL_MS = Number(process.env.RESOLVE_CACHE_TTL_S || 300) * 1000;

/** Per-IP sliding-window rate limit for /api/resolve. */
const rateBuckets = new Map();
export const RATE_LIMIT_PER_MIN = Number(process.env.RATE_LIMIT_PER_MIN || 30);

export function clientIp(ctx) {
  const h = ctx?.headers || {};
  const fwd = h['x-forwarded-for'] || h['cf-connecting-ip'] || h['x-real-ip'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return ctx?.ip || 'unknown';
}

export function rateLimited(ctx, now = Date.now()) {
  const ip = clientIp(ctx);
  const windowMs = 60 * 1000;
  const hits = (rateBuckets.get(ip) || []).filter((t) => now - t < windowMs);
  if (hits.length >= RATE_LIMIT_PER_MIN) {
    rateBuckets.set(ip, hits);
    return Math.max(1, Math.ceil((windowMs - (now - hits[0])) / 1000));
  }
  hits.push(now);
  rateBuckets.set(ip, hits);
  if (rateBuckets.size > 5000) rateBuckets.clear();
  return 0;
}

export const API_VERSION = '1.15.0';

/** Where history + downloads live. Serverless filesystems are read-only outside
 *  /tmp, so those hosts fall back there (per-instance, cleaned by the platform). */
function dataDir() {
  if (process.env.DATA_DIR) return process.env.DATA_DIR;
  if (process.env.VERCEL || process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME) {
    return '/tmp/rev9box';
  }
  return fileURLToPath(new URL('../data', import.meta.url));
}

let _history = null;
/** Resolve history (the UI's library). Lazy: importing this module must not
 *  touch the filesystem. */
export function historyStore() {
  if (!_history) _history = createHistory(join(dataDir(), 'history.json'));
  return _history;
}

let _downloads = null;
/** Background download queue. Honest about platform limits: on serverless
 *  hosts the process ends after the response, so a long download cannot
 *  keep running — `downloadsAvailable()` says so and the route answers 501. */
export function downloadQueue() {
  if (!_downloads) {
    _downloads = createDownloadQueue({
      dir: process.env.DOWNLOAD_DIR || join(dataDir(), 'downloads'),
      concurrency: Number(process.env.DOWNLOAD_CONCURRENCY || 2),
      seal: encryptCookie,
      unseal: decryptCookie,
    });
  }
  return _downloads;
}

export function downloadsAvailable() {
  return !(process.env.VERCEL || process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME);
}

/**
 * CORS: same-origin by default. Set CORS_ORIGIN to a comma-separated list of
 * allowed origins, or '*' only if you really want a public API.
 */
export function corsHeaders(ctx) {
  const origin = ctx?.headers?.origin || ctx?.headers?.Origin;
  if (!origin) return {};
  const allowed = String(process.env.CORS_ORIGIN || '')
    .split(',').map((x) => x.trim()).filter(Boolean);
  if (allowed.includes('*')) return { 'access-control-allow-origin': '*' };
  if (allowed.includes(origin) || origin === ctx.origin) {
    return { 'access-control-allow-origin': origin, vary: 'Origin' };
  }
  return {};
}

const json = (status, data, extra = {}, ctx = null) => ({
  status,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...corsHeaders(ctx),
    ...extra,
  },
  body: `${JSON.stringify(data, null, 2)}\n`,
});

const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64url');
const unb64 = (s) => Buffer.from(String(s || ''), 'base64url').toString('utf8');

/**
 * Stream tokens are HMAC-signed and expire. Set TOKEN_SECRET in the
 * environment for multi-instance/serverless deployments; without it a
 * random per-process secret is used (tokens die on restart, by design).
 */
const TOKEN_SECRET = process.env.TOKEN_SECRET || crypto.randomBytes(32).toString('hex');
export const TOKEN_TTL_S = Number(process.env.TOKEN_TTL_S || 3600);

function signPayload(payloadB64) {
  return crypto.createHmac('sha256', TOKEN_SECRET).update(payloadB64).digest('base64url');
}

export function encodeToken(obj) {
  const payload = Buffer.from(
    JSON.stringify({ ...obj, exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_S }),
    'utf8',
  ).toString('base64url');
  return `${payload}.${signPayload(payload)}`;
}

export function decodeToken(token) {
  try {
    const [payload, sig] = String(token || '').split('.');
    if (!payload || !sig) throw new Error('bad token');
    const expected = signPayload(payload);
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new Error('bad signature');
    }
    const obj = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!obj || typeof obj !== 'object' || (!obj.s && !obj.dl)) throw new Error('bad token');
    if (!obj.exp || obj.exp < Math.floor(Date.now() / 1000)) throw new Error('expired');
    return obj;
  } catch {
    throw new TeraboxError(-1, 'invalid, expired or missing stream token', 400);
  }
}

function truthy(v) {
  if (v === undefined || v === null) return false;
  return !['0', 'false', 'no', 'off', ''].includes(String(v).toLowerCase());
}

/* Optional signed-in cookie (user's own ndus) is carried inside the stream
 * token AES-256-GCM encrypted with a key derived from TOKEN_SECRET, so
 * playlist/download re-resolves keep the same session that resolve used.
 * Without it they fell back to anonymous and TeraBox served only the
 * ~20-30 s preview window again. Plaintext never leaves the server. */
const COOKIE_KEY = crypto.createHash('sha256').update(`cookie:${TOKEN_SECRET}`).digest();
export function encryptCookie(cookie) {
  if (!cookie) return undefined;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', COOKIE_KEY, iv);
  const enc = Buffer.concat([cipher.update(String(cookie), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), enc]).toString('base64url');
}
export function decryptCookie(blob) {
  if (!blob) return null;
  try {
    const buf = Buffer.from(String(blob), 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', COOKIE_KEY, buf.subarray(0, 12));
    decipher.setAuthTag(buf.subarray(12, 28));
    return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
  } catch { return null; }
}

/** A loaded page is cached per session: anonymous and signed-in sessions see
 *  different data (full playlist vs preview), so they must never share an
 *  entry. The cookie itself is never stored as a key, only its hash. */
function sessionTag(cookie) {
  if (!cookie) return 'anon';
  return `s${crypto.createHash('sha256').update(String(cookie)).digest('hex').slice(0, 16)}`;
}

async function withClient(surl, fn, cookie = null) {
  const key = `${sessionTag(cookie)}|${surl}`;
  const hit = shareCache.get(key);
  if (hit && Date.now() - hit.at < SHARE_TTL_MS) {
    hit.at = Date.now();
    return fn(hit.client);
  }
  const client = new TeraboxClient({ delay: 0.6 });
  if (cookie) client.setSession(cookie);
  await client.loadShare(surl);
  shareCache.set(key, { client, at: Date.now() });
  if (shareCache.size > 200) {
    const oldest = [...shareCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) shareCache.delete(oldest[0]);
  }
  return fn(client);
}

function withProxyLinks(result, origin, cookie = null) {
  if (!result || !result.success || !result.file) return result;
  const served = result.stream?.quality_served || result.stream?.quality_requested || 480;
  const tokenFor = (f, quality) => encodeToken({
    s: result.query.surl,
    f: f.fs_id,
    q: quality,
    n: f.name,
    r: result.query.canonical_url,
    d: f.duration || null,
    c: encryptCookie(cookie),
  });
  const token = tokenFor(result.file, served);
  result.proxy = {
    playlist: `${origin}/api/playlist.m3u8?t=${token}`,
    download: `${origin}/api/download?t=${token}`,
    resolve: `${origin}/api/resolve?url=${encodeURIComponent(result.query.canonical_url)}`,
  };
  if (result.download_url) result.proxy.direct = result.download_url;
  const thumb = result.file.thumbnails?.url3 || result.file.thumbnails?.url2
    || result.file.thumbnail;
  if (thumb && isAllowedSegmentUrl(thumb)) {
    result.proxy.thumbnail = `${origin}/api/thumbnail?u=${b64(thumb)}`;
  }
  result.stream = result.stream || {};
  result.stream.playlist_proxy = result.proxy.playlist;
  result.stream.download_proxy = result.proxy.download;
  if (Array.isArray(result.stream.segments)) {
    result.stream.segments_proxy = result.stream.segments.map(
      (u) => `${origin}/api/segment?u=${b64(u)}`,
    );
    // keep the payload small: full segment list stays on the proxy
    delete result.stream.segments;
  }
  if (Array.isArray(result.files)) {
    for (const f of result.files) delete f.stream_segments;
    // Every file in a folder share gets its own signed links, so a listed item
    // plays or downloads without re-resolving the whole share. Capped so a
    // huge directory cannot blow up the response with tokens.
    const PER_FILE_TOKEN_CAP = 300;
    let issued = 0;
    for (const f of result.files) {
      if (issued >= PER_FILE_TOKEN_CAP) break;
      if (!f || f.is_dir || !f.fs_id) continue;
      issued += 1;
      const q = f.stream_quality || served;
      const t = tokenFor(f, q);
      f.proxy = {
        playlist: `${origin}/api/playlist.m3u8?t=${t}`,
        download: `${origin}/api/download?t=${t}`,
      };
    }
  }
  return result;
}

const ENDPOINTS = [
  {
    method: 'GET',
    path: '/api',
    description: 'This index: version, endpoints, supported domains.',
  },
  {
    method: 'GET',
    path: '/api/health',
    description: 'Liveness probe. Always cheap, never touches TeraBox.',
  },
  {
    method: 'GET',
    path: '/api/session',
    description: 'Stored-session state: configured, verified, stored, saved_at — never the cookie.',
  },
  {
    method: 'GET',
    path: '/api/folder',
    description: 'List one directory of a share: ?url=<share link>&dir=/path. Returns files and subfolders with per-file proxy links.',
  },
  {
    method: 'POST',
    path: '/api/session',
    body: '{ "cookie": "ndus=..." }',
    description: 'Host-held TeraBox session: connect once (cookie in the body only), then every share URL plays the full video. Sealed at rest.',
  },
  {
    method: 'DELETE',
    path: '/api/session',
    description: 'Forget the stored TeraBox session; anonymous limits return.',
  },
  {
    method: 'POST',
    path: '/api/resolve',
    body: '{ "url": "<share link>", "quality": 480, "recursive": false, "dlink": true }',
    description: 'Resolve any share link to metadata, stream URL and direct URL when available.',
  },
  {
    method: 'GET',
    path: '/api/resolve?url=<share link>&quality=480',
    description: 'Same as POST, for quick curl testing.',
  },
  {
    method: 'GET',
    path: '/api/playlist.m3u8?t=<token>',
    description: 'Signed HLS playlist with every segment rewritten through /api/segment.',
  },
  {
    method: 'GET',
    path: '/api/segment?u=<base64url segment>',
    description: 'Byte proxy for one media segment (carries the right Referer).',
  },
  {
    method: 'GET',
    path: '/api/thumbnail?u=<base64url image>',
    description: 'Thumbnail image proxy (allowlisted TeraBox hosts only), so posters load where the CDN domain is blocked.',
  },
  {
    method: 'GET',
    path: '/api/download?t=<token>',
    description: 'Streams the media as a file download. Full when the session can see the whole playlist.',
  },
  {
    method: 'POST',
    path: '/api/fetch',
    body: '{ "url": "<download link you copied>", "filename": "optional.mp4", "cookie": "optional ndus" }',
    description: 'Wraps a TeraBox file link into a signed, Range-capable proxy download. No captcha is solved server-side.',
  },
  {
    method: 'POST',
    path: '/api/batch',
    body: '{ "urls": ["<share link>", "..."], "quality": 480, "recursive": false }',
    description: 'Resolve up to 50 links in one request; per-link results in input order.',
  },
  {
    method: 'GET',
    path: '/api/library',
    description: 'Resolved-link history (the UI library), newest first. ?q=, ?limit=, ?page=.',
  },
  {
    method: 'GET',
    path: '/api/downloads',
    description: 'Background download jobs (local/server only). POST to queue, /{id}/cancel, /{id}/resume, /{id}/file.',
  },
  {
    method: 'GET',
    path: '/api/openapi.json',
    description: 'OpenAPI 3.1 document for every endpoint.',
  },
];

/** Hosts the segment proxy may fetch from: TeraBox mirrors + their CDNs only. */
const SEGMENT_HOST_SUFFIXES = [
  // every known mirror domain (segments are served from e.g. v4.freeterabox.com)
  ...new Set([...KNOWN_DOMAINS].map((d) => d.replace(/^www\./, ''))),
  'dubox.com', 'baidupcs.com', 'bdstatic.com',
];

export function isAllowedSegmentUrl(raw) {
  let url;
  try {
    url = new URL(String(raw || ''));
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')) return false; // no raw IPs
  return SEGMENT_HOST_SUFFIXES.some((sfx) => host === sfx || host.endsWith(`.${sfx}`));
}

function safeReferer(raw) {
  try {
    const url = new URL(String(raw || ''));
    if (url.protocol === 'https:' && KNOWN_DOMAINS.has(url.hostname.toLowerCase())) {
      return url.toString();
    }
  } catch { /* fall through */ }
  return 'https://www.terabox.com/';
}

async function resolveRequest(ctx) {
  const retryAfter = rateLimited(ctx);
  if (retryAfter) {
    return json(429, {
      status: 429,
      success: false,
      error: { errno: -1, message: 'too many resolve requests, slow down' },
    }, { 'retry-after': String(retryAfter) }, ctx);
  }

  let payload = {};
  if (ctx.method === 'POST') {
    const raw = typeof ctx.body === 'string' ? ctx.body : ctx.body ? String(ctx.body) : '';
    if (raw.trim()) {
      try {
        payload = JSON.parse(raw);
      } catch {
        return json(400, {
          status: 400,
          success: false,
          error: { errno: -1, message: 'body must be JSON: {"url": "..."}' },
        });
      }
    }
  } else {
    payload = ctx.query || {};
  }

  const link = payload.url || payload.link || payload.share_url;
  if (!link) {
    return json(400, {
      status: 400,
      success: false,
      error: { errno: -1, message: 'missing url: pass ?url= or {"url": "..."}' },
    });
  }

  const quality = Number(payload.quality || 480);
  if (!QUALITY_TYPES[quality]) {
    return json(400, {
      status: 400,
      success: false,
      error: { errno: -1, message: `quality must be one of ${Object.keys(QUALITY_TYPES).join(', ')}` },
    });
  }

  // Cookie only ever via POST body — a ?cookie= in the URL would land in
  // logs and browser history.
  // A pasted cookie always wins; otherwise the host's stored session (set
  // once through POST /api/session) or NDUS env is used, so any URL entered
  // afterwards serves the full video.
  // Keep the pasted text whole: a full Cookie header carries companion cookies
  // (csrfToken, lang, ...) that a signed-in TeraBox session needs, and
  // setSession() splits it. NDUS from the environment is accepted the same way.
  const raw = ctx.method === 'POST' && payload.cookie ? String(payload.cookie).trim() : '';
  const cookie = raw || serverCookie();

  const cacheKey = (() => {
    try {
      return [sessionTag(cookie), parseLink(link), quality, truthy(payload.recursive),
        payload.dlink === undefined ? true : truthy(payload.dlink)].join('|');
    } catch {
      return null;
    }
  })();
  if (cacheKey) {
    const hit = resolveCache.get(cacheKey);
    if (hit && Date.now() - hit.at < RESOLVE_CACHE_TTL_MS) {
      const cached = structuredClone(hit.result);
      cached.cached = true;
      withProxyLinks(cached, ctx.origin, cookie);
      return json(cached.status || 200, cached, {}, ctx);
    }
  }

  const client = new TeraboxClient({ delay: 0.35 });
  if (cookie) client.setSession(cookie);

  let result;
  try {
    result = await client.fetchAll(link, {
      quality,
      wantDlink: payload.dlink === undefined ? true : truthy(payload.dlink),
      recursive: truthy(payload.recursive),
    });
  } catch (err) {
    const e = err instanceof TeraboxError ? err : new TeraboxError(-1, err.message, 502);
    return json(e.status, {
      status: e.status,
      success: false,
      error: { errno: e.errno, message: e.detail || e.message, reason: e.reason },
      query: { input: link },
    });
  }

  // Only a server-session resolve proves anything about the server session;
  // a visitor's own pasted cookie says nothing about ours.
  if (sessionConfigured() && !raw && result.success) noteSessionVerdict(result);

  if (cacheKey && result.success) {
    resolveCache.set(cacheKey, { result: structuredClone(result), at: Date.now() });
    if (resolveCache.size > 200) {
      const oldest = [...resolveCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (oldest) resolveCache.delete(oldest[0]);
    }
  }
  withProxyLinks(result, ctx.origin, cookie);
  if (result.success && result.query?.surl) {
    try { historyStore().record(result, { input: link }); } catch { /* history is best-effort */ }
  }
  return json(result.status || 200, result, {}, ctx);
}

async function playlistRequest(ctx) {
  const desc = decodeToken(ctx.query.t);
  const quality = Number(desc.q) || 480;

  return withClient(desc.s, async (client) => {
    const st = await client.resolveStream({ fs_id: desc.f }, quality);
    if (!st.url) {
      return json(403, {
        status: 403,
        success: false,
        error: {
          errno: st.errno || 130,
          message: 'stream is not available for this file / quality',
          hint: 'anonymous sessions are served 480p and 360p only',
        },
      });
    }
    const segCookie = desc.c ? `&c=${encodeURIComponent(desc.c)}` : '';
    const res = await client.request('GET', st.url, { headers: { Referer: client.referer } });
    const text = await res.text();
    const out = text
      .split(/\r?\n/)
      .map((line) => {
        const l = line.trim();
        if (!l || l.startsWith('#')) return line;
        if (!l.startsWith('http')) return line;
        return `${ctx.origin}/api/segment?u=${b64(l)}&r=${b64(client.referer)}${segCookie}`;
      })
      .join('\n');
    return {
      status: 200,
      headers: {
        'content-type': 'application/vnd.apple.mpegurl; charset=utf-8',
        'cache-control': 'no-store',
        'x-window-seconds': String(st.window_seconds ?? ''),
        'x-segment-count': String(st.segments.length),
        ...corsHeaders(ctx),
      },
      body: out,
    };
  }, decryptCookie(desc.c) || serverCookie());
}

async function segmentRequest(ctx) {
  const target = unb64(ctx.query.u);
  if (!isAllowedSegmentUrl(target)) {
    return json(403, {
      status: 403,
      success: false,
      error: { message: 'segment host not allowed' },
    }, {}, ctx);
  }
  const referer = safeReferer(ctx.query.r ? unb64(ctx.query.r) : '');
  const range = ctx.headers?.range || ctx.headers?.Range;
  const client = new TeraboxClient({ delay: 0.2 });
  const segCookie = decryptCookie(ctx.query.c) || serverCookie();
  if (segCookie) client.setSession(segCookie);
  const res = await client.request('GET', target, {
    headers: { Referer: referer, ...(range ? { Range: range } : {}) },
  });
  if (!res.ok && res.status !== 206) {
    return json(502, {
      status: 502,
      success: false,
      error: { message: `segment upstream ${res.status}` },
    }, {}, ctx);
  }

  const MAX_SEGMENT_BYTES = Number(process.env.MAX_SEGMENT_MB || 64) * 1024 * 1024;
  async function* body() {
    let sent = 0;
    for await (const chunk of res.body) {
      sent += chunk.length;
      if (sent > MAX_SEGMENT_BYTES) break; // hard cap, never buffer unbounded
      yield Buffer.from(chunk);
    }
  }

  const headers = {
    'content-type': res.headers.get('content-type') || 'application/octet-stream',
    'cache-control': 'public, max-age=3600, stale-while-revalidate=86400',
    'cdn-cache-control': 'public, max-age=3600',
    'accept-ranges': res.headers.get('accept-ranges') || 'bytes',
    ...corsHeaders(ctx),
  };
  const len = res.headers.get('content-length');
  if (len) headers['content-length'] = len;
  const cr = res.headers.get('content-range');
  if (cr) headers['content-range'] = cr;
  return { status: res.status === 206 ? 206 : 200, headers, body: body() };
}

async function thumbnailRequest(ctx) {
  const target = unb64(ctx.query.u);
  if (!isAllowedSegmentUrl(target)) {
    return json(403, {
      status: 403,
      success: false,
      error: { message: 'thumbnail host not allowed' },
    }, {}, ctx);
  }
  const client = new TeraboxClient({ delay: 0.2 });
  const res = await client.request('GET', target, {
    headers: { Referer: 'https://www.terabox.com/' },
  });
  const type = res.headers.get('content-type') || '';
  if (!res.ok || !type.startsWith('image/')) {
    return json(502, {
      status: 502,
      success: false,
      error: { message: `thumbnail upstream ${res.status}` },
    }, {}, ctx);
  }
  const MAX_THUMB_BYTES = 5 * 1024 * 1024;
  async function* body() {
    let sent = 0;
    for await (const chunk of res.body) {
      sent += chunk.length;
      if (sent > MAX_THUMB_BYTES) break;
      yield Buffer.from(chunk);
    }
  }
  const headers = {
    'content-type': type,
    'cache-control': 'public, max-age=86400, stale-while-revalidate=604800',
    ...corsHeaders(ctx),
  };
  const len = res.headers.get('content-length');
  if (len && Number(len) <= MAX_THUMB_BYTES) headers['content-length'] = len;
  return { status: 200, headers, body: body() };
}

/** Honest content-length only when EVERY segment declares len>0. A partial
 *  sum would make the browser truncate the download at that many bytes. */
export function totalSegmentBytes(segments) {
  let total = 0;
  for (const seg of segments) {
    let len = 0;
    try { len = Number(new URL(seg).searchParams.get('len')) || 0; } catch { return null; }
    if (!len) return null;
    total += len;
  }
  return total || null;
}

/** Stream every segment in order, retrying a failed segment instead of
 *  silently skipping it (a skipped segment = truncated file). */
export async function* assembleSegmentStream(segments, fetchOne) {
  for (const seg of segments) {
    let res = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      res = await fetchOne(seg);
      if (res && res.ok) break;
      res = null;
    }
    if (!res) throw new Error('segment fetch failed after retries');
    for await (const chunk of res.body) yield Buffer.from(chunk);
  }
}

/** Wrap a download URL the visitor obtained in their own browser (after
 *  TeraBox's verify check) into a signed proxy token. We never solve the
 *  check for them; we only stream the bytes they already have access to. */
async function fetchRequest(ctx) {
  if (ctx.method !== 'POST') {
    return json(405, { status: 405, success: false, error: { message: 'use POST' } }, {}, ctx);
  }
  let payload = {};
  const raw = typeof ctx.body === 'string' ? ctx.body : ctx.body ? String(ctx.body) : '';
  if (raw.trim()) {
    try { payload = JSON.parse(raw); } catch {
      return json(400, { status: 400, success: false, error: { message: 'body must be JSON' } }, {}, ctx);
    }
  }
  const url = String(payload.url || payload.dlink || '').trim();
  if (!isAllowedSegmentUrl(url)) {
    return json(400, {
      status: 400,
      success: false,
      error: { message: 'only https TeraBox/Dubox file links are accepted (no other hosts, no IPs)' },
    }, {}, ctx);
  }
  const cookie = payload.cookie ? String(payload.cookie).trim() : serverCookie();
  let name = String(payload.filename || '').trim();
  if (!name) {
    try {
      name = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() || '');
    } catch { name = ''; }
  }
  name = (name || 'terabox_file').replace(/["\r\n]/g, '_');
  const token = encodeToken({ dl: url, n: name, c: encryptCookie(cookie || null) });
  return json(200, {
    status: 200,
    success: true,
    proxied: true,
    download: `${ctx.origin}/api/download?t=${encodeURIComponent(token)}`,
    filename: name,
    expires_in: TOKEN_TTL_S,
    note: 'streamed through this server with Range support; no captcha is solved here.',
  }, {}, ctx);
}

async function downloadRequest(ctx) {
  const desc = decodeToken(ctx.query.t);
  const quality = Number(desc.q) || 480;
  const cookie = decryptCookie(desc.c) || serverCookie();
  const range = ctx.headers?.range || ctx.headers?.Range;

  let name = String(desc.n || 'terabox_file').replace(/["\r\n]/g, '_');
  const asciiOf = (n) => n.replace(/[^\x20-\x7e]/g, '_');
  const disposition = (n) =>
    `attachment; filename="${asciiOf(n)}"; filename*=UTF-8''${encodeURIComponent(n)}`;

  // Pasted-link route: the visitor solved TeraBox's browser check themselves
  // and handed us the resulting file URL. We only proxy the bytes — Range is
  // forwarded, so the download is resumable and never buffered whole.
  if (desc.dl) {
    if (!isAllowedSegmentUrl(desc.dl)) {
      throw new TeraboxError(-1, 'this download link is not a TeraBox/Dubox file URL', 400);
    }
    const client = new TeraboxClient({ delay: 0.2 });
    if (cookie) client.setSession(cookie);
    const upstream = await client.request('GET', desc.dl, {
      headers: { Referer: client.referer, ...(range ? { Range: range } : {}) },
      timeout: 30,
      retries: 2,
    });
    if (!(upstream.ok || upstream.status === 206)) {
      throw new TeraboxError(upstream.status, `the pasted link answered ${upstream.status}; it may be expired`, 502);
    }
    async function* directBody() {
      for await (const chunk of upstream.body) yield Buffer.from(chunk);
    }
    const headers = {
      'content-type': upstream.headers.get('content-type') || 'application/octet-stream',
      'content-disposition': disposition(name),
      'cache-control': 'no-store',
      'accept-ranges': upstream.headers.get('accept-ranges') || 'bytes',
      'x-preview': '0',
      'x-full-file': '1',
      ...corsHeaders(ctx),
    };
    const upLen = upstream.headers.get('content-length');
    if (upLen) headers['content-length'] = upLen;
    const upRange = upstream.headers.get('content-range');
    if (upRange) headers['content-range'] = upRange;
    return { status: upstream.status === 206 ? 206 : 200, headers, body: directBody() };
  }

  // Legit full-file route: with the user's own signed-in session the
  // official /share/download dlink serves the ORIGINAL file. Stream it
  // with Range forwarded, so a 698 MB download is resumable and never
  // buffered (Vercel 60 s function limit makes segment assembly of a
  // long video unreliable; a ranged dlink stream is the right shape).
  if (cookie) {
    const direct = await withClient(desc.s, async (client) => {
      const dl = await client.dlink([{ fs_id: desc.f }]);
      if (!dl.url || !isAllowedSegmentUrl(dl.url)) return null;
      const res = await client.request('GET', dl.url, {
        headers: { Referer: client.referer, ...(range ? { Range: range } : {}) },
        timeout: 30, retries: 1,
      });
      return res.ok || res.status === 206 ? res : null;
    }, cookie).catch(() => null);
    if (direct) {
      async function* body() {
        for await (const chunk of direct.body) yield Buffer.from(chunk);
      }
      const headers = {
        'content-type': direct.headers.get('content-type') || 'application/octet-stream',
        'content-disposition': disposition(name),
        'cache-control': 'no-store',
        'accept-ranges': direct.headers.get('accept-ranges') || 'bytes',
        'x-preview': '0',
        'x-full-file': '1',
        ...corsHeaders(ctx),
      };
      const len = direct.headers.get('content-length');
      if (len) headers['content-length'] = len;
      const cr = direct.headers.get('content-range');
      if (cr) headers['content-range'] = cr;
      return { status: direct.status === 206 ? 206 : 200, headers, body: body() };
    }
    // dlink unavailable even with session: fall through to full playlist
  }

  const plan = await withClient(desc.s, async (client) => {
    const st = await client.resolveStream({ fs_id: desc.f }, quality);
    if (!st.url) {
      throw new TeraboxError(st.errno || 130, 'no downloadable stream for this file', 403);
    }
    return { client, segments: st.segments, windowSeconds: st.window_seconds };
  }, cookie);

  const isPreview = Boolean(desc.d && plan.windowSeconds && plan.windowSeconds < desc.d - 2);
  if (isPreview) name = name.replace(/(\.[^.]+)?$/, '_preview$1');
  const segmentBytes = totalSegmentBytes(plan.segments);

  return {
    status: 200,
    headers: {
      'content-type': 'application/octet-stream',
      'content-disposition': disposition(name),
      'cache-control': 'no-store',
      'x-window-seconds': String(plan.windowSeconds ?? ''),
      'x-preview': isPreview ? '1' : '0',
      'x-segment-count': String(plan.segments.length),
      ...(segmentBytes ? { 'content-length': String(segmentBytes) } : {}),
      ...corsHeaders(ctx),
    },
    body: assembleSegmentStream(plan.segments, (seg) =>
      plan.client.request('GET', seg, { headers: { Referer: plan.client.referer } })),
  };
}

/* ───────────────────── batch / library / downloads ───────────────────── */

function parseJsonBody(ctx) {
  const raw = typeof ctx.body === 'string' ? ctx.body : ctx.body ? String(ctx.body) : '';
  if (!raw.trim()) return { payload: {} };
  try {
    return { payload: JSON.parse(raw) };
  } catch {
    return { error: 'body must be JSON' };
  }
}

/** Resolve one link for batch (no history side effects beyond the normal path). */
async function resolveOneForBatch(link, { quality, recursive, dlink, cookie }) {
  const client = new TeraboxClient({ delay: 0.25 });
  if (cookie) client.setSession(cookie);
  const result = await client.fetchAll(link, { quality, recursive, wantDlink: dlink });
  if (result?.success) withProxyLinks(result, '', cookie);
  return result;
}

async function batchRequest(ctx) {
  if (ctx.method !== 'POST') {
    return json(405, { status: 405, success: false, error: { message: 'use POST' } }, {}, ctx);
  }
  const retryAfter = rateLimited(ctx);
  if (retryAfter) {
    return json(429, { status: 429, success: false, error: { message: 'too many requests, slow down' } },
      { 'retry-after': String(retryAfter) }, ctx);
  }
  const raw = typeof ctx.body === 'string' ? ctx.body : ctx.body ? String(ctx.body) : '';
  const parsed = parseBatchBody(raw);
  if (parsed.error) {
    return json(400, { status: 400, success: false, error: { errno: -1, message: parsed.error } }, {}, ctx);
  }
  const cookie = parsed.cookie || serverCookie();
  const results = await resolveBatch(parsed.urls, {
    quality: parsed.quality, recursive: parsed.recursive, dlink: parsed.dlink, cookie,
  }, {
    resolveOne: resolveOneForBatch,
    concurrency: Number(process.env.BATCH_CONCURRENCY || 3),
  });
  // withProxyLinks ran with an empty origin for batch, so link paths came
  // out relative. Point every one of them at the caller's origin.
  const abs = (u) => {
    if (!u) return u;
    const rest = String(u).replace(/^https?:\/\/[^/]+/, '');
    return rest.startsWith('/') ? `${ctx.origin}${rest}` : u;
  };
  for (const r of results) {
    if (r.proxy) {
      for (const k of ['playlist', 'download', 'resolve', 'thumbnail', 'direct']) {
        if (r.proxy[k]) r.proxy[k] = abs(r.proxy[k]);
      }
    }
    if (r.stream?.playlist_proxy) r.stream.playlist_proxy = abs(r.stream.playlist_proxy);
    if (r.proxy?.resolve?.includes('url=')) r.query_canonical = decodeURIComponent(r.proxy.resolve.split('url=')[1]);
    if (r.success && r.surl) {
      try {
        historyStore().record({
          ...r,
          query: {
            surl: r.surl,
            canonical_url: r.query_canonical || r.proxy?.resolve || null,
            input: r.input,
          },
        }, { input: r.input });
      } catch { /* best-effort */ }
    }
  }
  return json(200, {
    status: 200,
    success: true,
    count: results.length,
    ok: results.filter((r) => r.success).length,
    failed: results.filter((r) => !r.success).length,
    results,
  }, {}, ctx);
}

async function libraryRequest(ctx, path) {
  const h = historyStore();
  const parts = path.split('/').filter(Boolean); // api, library, [surl]
  const surl = parts[2] ? decodeURIComponent(parts[2]) : null;

  if (!surl) {
    if (ctx.method === 'DELETE') {
      h.clear();
      return json(200, { status: 200, success: true, cleared: true }, {}, ctx);
    }
    const page = h.list({
      q: ctx.query?.q || '',
      limit: Number(ctx.query?.limit || 30),
      page: Number(ctx.query?.page || 1),
    });
    return json(200, { status: 200, success: true, ...page }, {}, ctx);
  }

  if (ctx.method === 'DELETE') {
    const removed = h.remove(surl);
    return json(removed ? 200 : 404, { status: removed ? 200 : 404, success: removed, removed }, {}, ctx);
  }
  const rec = h.get(surl);
  if (!rec) return json(404, { status: 404, success: false, error: { message: 'not in history' } }, {}, ctx);
  return json(200, { status: 200, success: true, item: rec }, {}, ctx);
}

/** The host-held TeraBox session: connect once, every later share URL plays
 *  the full video. The cookie travels only in the POST body and is stored
 *  sealed; no response ever echoes it. */
async function sessionRequest(ctx) {
  const method = ctx.method;
  if (method === 'GET') {
    return json(200, { status: 200, success: true, session: sessionInfo() }, {}, ctx);
  }
  // Writes are same-origin JSON posts: a cross-site form/fetch cannot send
  // `application/json` without a CORS preflight (denied by default), and an
  // optional ADMIN_TOKEN locks them to the owner when the host is public.
  const adminToken = process.env.ADMIN_TOKEN || '';
  if (adminToken) {
    const given = ctx.headers?.['x-admin-token'] || ctx.headers?.['authorization']?.replace(/^Bearer\s+/i, '');
    if (String(given || '') !== adminToken) {
      return json(401, { status: 401, success: false, error: { message: 'missing or wrong x-admin-token' } }, {}, ctx);
    }
  }
  if (method === 'POST') {
    const ctype = String(ctx.headers?.['content-type'] || '').toLowerCase();
    if (!ctype.includes('application/json')) {
      return json(415, { status: 415, success: false, error: { message: 'send application/json' } }, {}, ctx);
    }
  }
  if (method === 'DELETE') {
    sessionStore().clear();
    resetSessionVerdict();
    return json(200, { status: 200, success: true, cleared: true, session: sessionInfo() }, {}, ctx);
  }
  if (method !== 'POST') {
    return json(405, { status: 405, success: false, error: { message: 'use GET, POST or DELETE' } }, {}, ctx);
  }
  let payload = {};
  const raw = typeof ctx.body === 'string' ? ctx.body : ctx.body ? String(ctx.body) : '';
  if (raw.trim()) {
    try { payload = JSON.parse(raw); } catch {
      return json(400, { status: 400, success: false, error: { message: 'body must be JSON: {"cookie": "ndus=..."}' } }, {}, ctx);
    }
  }
  // Cookie only ever via POST body — never a query param.
  const value = String(payload.cookie || payload.ndus || '').trim();
  if (!value) {
    return json(400, { status: 400, success: false, error: { message: 'missing cookie: send {"cookie": "ndus=..."} in the POST body' } }, {}, ctx);
  }
  if (!normalizeNdus(value)) {
    return json(400, { status: 400, success: false, error: { message: 'that does not look like a TeraBox session cookie (no ndus value found)' } }, {}, ctx);
  }
  const ndus = normalizeNdus(value);
  // A real ndus is a long token; reject garbage so a typo isn't stored as a
  // "session" that silently keeps serving the 30 s preview.
  if (ndus.length < 16 || /[\s\u0000-\u001f]/.test(value)) {
    return json(400, { status: 400, success: false, error: { message: 'that does not look like a TeraBox ndus token (too short or contains spaces)' } }, {}, ctx);
  }
  // Store the normalized bare value. Storing the raw input once led to a
  // double-prefixed "ndus=ndus=…" record that served anonymous requests for
  // a whole day before anyone noticed.
  sessionStore().set(ndus);
  resetSessionVerdict();
  const check = payload.verify === false ? null : await checkStoredSession();
  return json(200, {
    status: 200,
    success: true,
    stored: true,
    logged_in: check?.logged_in ?? null,
    session: sessionInfo(),
  }, {}, ctx);
}

/** One directory of a share, listed on demand. Folder shares are not walked
 *  whole: this lists exactly the directory asked for, so a deep or huge folder
 *  opens fast and every item gets its own play/download links. */
async function folderRequest(ctx) {
  if (ctx.method !== 'GET') {
    return json(405, { status: 405, success: false, error: { message: 'use GET' } }, {}, ctx);
  }
  const retryAfter = rateLimited(ctx);
  if (retryAfter) {
    return json(429, { status: 429, success: false, error: { errno: -1, message: 'too many requests, slow down' } },
      { 'retry-after': String(retryAfter) }, ctx);
  }
  const link = ctx.query?.url || ctx.query?.link || '';
  if (!link) {
    return json(400, { status: 400, success: false, error: { errno: -1, message: 'missing url: pass ?url=<share link>' } }, {}, ctx);
  }
  let surl;
  try { surl = parseLink(link); } catch (e) {
    return json(400, { status: 400, success: false, error: { errno: -1, message: e.message } }, {}, ctx);
  }
  // Only absolute share paths: no traversal out of the share.
  const dir = String(ctx.query?.dir || '/').trim() || '/';
  if (!dir.startsWith('/') || dir.includes('\0') || dir.split('/').includes('..')) {
    return json(400, { status: 400, success: false, error: { errno: -1, message: 'dir must be an absolute path inside the share' } }, {}, ctx);
  }
  const cookie = serverCookie();

  let raw;
  let shareSurl = surl;
  try {
    raw = await withClient(surl, (client) => {
      // The client normalises the 1-prefixed link token to the real surl;
      // tokens and canonical URLs must use that, as /api/resolve does.
      if (client.surl) shareSurl = client.surl;
      return client.listDir(dir);
    }, cookie);
  } catch (err) {
    const e = err instanceof TeraboxError ? err : new TeraboxError(-1, err.message, 502);
    return json(e.status, {
      status: e.status, success: false,
      error: { errno: e.errno, message: e.detail || e.message, reason: e.reason },
    }, {}, ctx);
  }

  const quality = Number(ctx.query?.quality) || 480;
  if (!QUALITY_TYPES[quality]) {
    return json(400, { status: 400, success: false, error: { errno: -1, message: `quality must be one of ${Object.keys(QUALITY_TYPES).join(', ')}` } }, {}, ctx);
  }
  const files = [];
  const folders = [];
  for (const item of raw || []) {
    if (String(item.isdir) === '1') {
      const p = String(item.path || '').replace(/\/+$/, '');
      if (p) folders.push({ name: item.server_filename || p.split('/').pop() || p, path: p });
    } else {
      files.push(TeraboxClient.fileObj(item));
    }
  }
  const origin = ctx.origin;
  for (const f of files) {
    if (!f.fs_id) continue;
    const t = encodeToken({
      s: shareSurl, f: f.fs_id, q: quality, n: f.name, r: canonicalShareUrl(shareSurl), d: null, c: encryptCookie(cookie),
    });
    f.proxy = {
      playlist: `${origin}/api/playlist.m3u8?t=${t}`,
      download: `${origin}/api/download?t=${t}`,
    };
  }
  folders.sort((a, b) => a.name.localeCompare(b.name));
  files.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));

  return json(200, {
    status: 200,
    success: true,
    query: { input: link, surl: shareSurl, canonical_url: canonicalShareUrl(shareSurl) },
    dir,
    folders,
    files,
    total: files.length + folders.length,
  }, {}, ctx);
}

function downloadJobPath(path) {
  const parts = path.split('/').filter(Boolean); // api, downloads, id, action?
  return { id: parts[2] || null, action: parts[3] || null };
}

async function downloadsRequest(ctx, path) {
  if (!downloadsAvailable()) {
    return json(501, {
      status: 501, success: false,
      error: { message: 'background downloads need a long-lived server; serverless functions stop after the response' },
    }, {}, ctx);
  }
  const q = downloadQueue();
  const { id, action } = downloadJobPath(path);

  if (!id) {
    if (ctx.method === 'GET') {
      return json(200, { status: 200, success: true, concurrency: Number(process.env.DOWNLOAD_CONCURRENCY || 2), active: q.activeCount(), jobs: q.snapshot() }, {}, ctx);
    }
    if (ctx.method === 'POST') {
      const { payload, error } = parseJsonBody(ctx);
      if (error) return json(400, { status: 400, success: false, error: { message: error } }, {}, ctx);
      const link = payload.url || payload.link || payload.share_url;
      if (!link) return json(400, { status: 400, success: false, error: { message: 'missing url' } }, {}, ctx);
      let surl;
      try { surl = parseLink(link); } catch (e) { return json(400, { status: 400, success: false, error: { message: e.message } }, {}, ctx); }
      // Accept the raw or 1-prefixed form; the queue's client normalises on load.
      let fsId = payload.fs_id ? String(payload.fs_id) : '';
      let name = payload.name || null;
      let size = Number(payload.size) || 0;
      if (!fsId || !name) {
        // Resolve once to learn the primary file when the caller only sent a link.
        const client = new TeraboxClient({ delay: 0.25 });
        const cookie = payload.cookie ? String(payload.cookie) : serverCookie();
        if (cookie) client.setSession(cookie);
        const res = await client.fetchAll(link, { quality: Number(payload.quality) || 480, wantDlink: false });
        if (!res.success || !res.file) {
          return json(res.status || 400, { status: res.status || 400, success: false, error: res.error || { message: 'could not resolve link' } }, {}, ctx);
        }
        fsId = String(res.file.fs_id);
        name = name || res.file.name;
        size = size || Number(res.file.size) || 0;
      }
      const job = q.enqueue({
        input: link, surl, fs_id: fsId, name, size,
        quality: Number(payload.quality) || 480,
        cookie: payload.cookie ? String(payload.cookie) : serverCookie(),
      });
      return json(201, { status: 201, success: true, job }, {}, ctx);
    }
    return json(405, { status: 405, success: false, error: { message: 'use GET or POST' } }, {}, ctx);
  }

  if (action === 'cancel') {
    const job = q.cancel(id);
    return job ? json(200, { status: 200, success: true, job }, {}, ctx)
      : json(404, { status: 404, success: false, error: { message: 'no such job' } }, {}, ctx);
  }
  if (action === 'resume') {
    const job = q.resume(id);
    return job ? json(202, { status: 202, success: true, job }, {}, ctx)
      : json(404, { status: 404, success: false, error: { message: 'no such job' } }, {}, ctx);
  }
  if (action === 'file') {
    const file = q.fileOf(id);
    if (!file) {
      const job = q.jobs.get(id);
      if (!job) return json(404, { status: 404, success: false, error: { message: 'no such job' } }, {}, ctx);
      return json(409, { status: 409, success: false, error: { message: `not ready (${job.status})` } }, {}, ctx);
    }
    const ascii = file.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\r\n]/g, '_');
    const headers = {
      'content-type': 'application/octet-stream',
      'content-disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      'content-length': String(file.size),
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
      ...corsHeaders(ctx),
    };
    return { status: 200, headers, body: createReadStream(file.path) };
  }

  if (ctx.method === 'DELETE') {
    const okDel = q.remove(id);
    return json(okDel ? 200 : 404, { status: okDel ? 200 : 404, success: okDel }, {}, ctx);
  }
  const job = q.jobs.get(id);
  if (!job) return json(404, { status: 404, success: false, error: { message: 'no such job' } }, {}, ctx);
  return json(200, { status: 200, success: true, job: q.publicJob(job) }, {}, ctx);
}

export async function route(ctx) {
  const method = String(ctx.method || 'GET').toUpperCase();
  const path = String(ctx.path || '/').replace(/\/+$/, '') || '/';

  if (method === 'OPTIONS') {
    return {
      status: 204,
      headers: {
        ...corsHeaders(ctx),
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'content-type',
        'access-control-max-age': '86400',
      },
      body: '',
    };
  }

  try {
    if (path === '/api' || path === '/api/index') {
      return json(200, {
        name: 'rev9Box API',
        version: API_VERSION,
        status: 200,
        docs: `${ctx.origin}/#api`,
        endpoints: ENDPOINTS,
        quality: Object.keys(QUALITY_TYPES).map(Number),
        session: sessionInfo(),
        notes: [
          'Anonymous sessions receive 480p/360p streams and one ~30 s playlist window.',
          'A direct dlink needs a signed-in session (ndus cookie); /share/download is captcha-gated otherwise.',
          'Connect a session once with POST /api/session {"cookie":"ndus=..."} — it is stored sealed and every later URL plays in full.',
          'NDUS in the environment or a per-request cookie still overrides the stored session.',
          'All /share/streaming links are session-bound; use the /api/playlist.m3u8 proxy, not the raw URL.',
        ],
      });
    }

    if (path === '/api/health') {
      return json(200, {
        status: 200,
        ok: true,
        uptime_s: Math.round(process.uptime?.() ?? 0),
        cached_shares: shareCache.size,
        session: sessionInfo(),
        time: new Date().toISOString(),
      });
    }

    if (path === '/api/session') {
      return await sessionRequest(ctx);
    }

    if (path === '/api/folder') {
      return await folderRequest(ctx);
    }

    if (path === '/api/resolve') {
      if (!['GET', 'POST'].includes(method)) {
        return json(405, { status: 405, success: false, error: { message: 'use GET or POST' } });
      }
      return await resolveRequest(ctx);
    }

    if (path === '/api/playlist.m3u8' || path === '/api/playlist') {
      return await playlistRequest(ctx);
    }

    if (path === '/api/segment') {
      return await segmentRequest(ctx);
    }

    if (path === '/api/thumbnail') {
      return await thumbnailRequest(ctx);
    }

    if (path === '/api/download') {
      return await downloadRequest(ctx);
    }

    if (path === '/api/fetch') {
      return await fetchRequest(ctx);
    }

    if (path === '/api/formats') {
      return json(200, {
        status: 200,
        quality: Object.fromEntries(
          Object.entries(QUALITY_TYPES).map(([k, v]) => [k, { type: v, anonymous: Number(k) <= 480 }]),
        ),
        size: { note: 'bytes + human readable, base 1024' },
      });
    }

    if (path === '/api/openapi.json') {
      return json(200, openapiDocument({ origin: ctx.origin, version: API_VERSION }), {}, ctx);
    }

    if (path === '/api/batch') {
      return await batchRequest(ctx);
    }

    if (path === '/api/library' || path.startsWith('/api/library/')) {
      return await libraryRequest(ctx, path);
    }

    if (path === '/api/downloads' || path.startsWith('/api/downloads/')) {
      return await downloadsRequest(ctx, path);
    }

    return json(404, {
      status: 404,
      success: false,
      error: { message: `no such endpoint: ${path}`, see: `${ctx.origin}/api` },
    });
  } catch (err) {
    const e = err instanceof TeraboxError ? err : new TeraboxError(-1, err.message, 502);
    return json(e.status, {
      status: e.status,
      success: false,
      error: { errno: e.errno, message: e.detail || e.message, reason: e.reason },
    });
  }
}

export { humanSize };
