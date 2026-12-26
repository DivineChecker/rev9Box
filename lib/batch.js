/**
 * TeraVortex batch resolve.
 *
 * POST /api/batch  { urls: [...], quality, recursive, dlink }
 * Resolves a list of share links with bounded concurrency and returns one
 * result per input in the same order. Errors are per-item, never fatal for
 * the batch: a dead link is `{ success:false }` in its slot.
 */

import { TeraboxError, QUALITY_TYPES } from './terabox.js';

export function parseBatchBody(raw) {
  let payload;
  try {
    payload = typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw || {});
  } catch {
    return { error: 'body must be JSON: {"urls": ["..."]}' };
  }
  if (!payload || typeof payload !== 'object') return { error: 'body must be a JSON object' };

  // Accept urls (array), links (array) or a single url. A newline-separated
  // string is split, so a paste of 20 links into one box works too.
  let urls = payload.urls ?? payload.links ?? payload.url ?? payload.link;
  if (typeof urls === 'string') urls = urls.split(/[\n,]+/);
  if (!Array.isArray(urls)) return { error: 'urls must be an array of share links' };
  urls = urls.map((u) => String(u || '').trim()).filter(Boolean);
  if (!urls.length) return { error: 'urls must contain at least one share link' };

  const quality = Number(payload.quality || 480);
  if (!QUALITY_TYPES[quality]) {
    return { error: `quality must be one of ${Object.keys(QUALITY_TYPES).join(', ')}` };
  }
  return {
    urls: urls.slice(0, 50),
    quality,
    recursive: Boolean(payload.recursive),
    dlink: payload.dlink === undefined ? true : Boolean(payload.dlink),
    cookie: payload.cookie ? String(payload.cookie) : null,
  };
}

/** Run `resolveOne(url, opts)` over `urls` with bounded concurrency. */
export async function resolveBatch(urls, opts = {}, { resolveOne, concurrency = 3, onItem = null } = {}) {
  const results = new Array(urls.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, urls.length) }, async () => {
    while (cursor < urls.length) {
      const i = cursor;
      cursor += 1;
      try {
        results[i] = await resolveOne(urls[i], opts);
      } catch (err) {
        const e = err instanceof TeraboxError ? err : new TeraboxError(-1, err.message, 502);
        results[i] = {
          status: e.status, success: false,
          error: { errno: e.errno, message: e.detail || e.message, reason: e.reason },
          query: { input: urls[i] },
        };
      }
      if (onItem) onItem(i, results[i]);
    }
  });
  await Promise.all(workers);
  return results.map((r, i) => ({
    index: i,
    input: urls[i],
    success: Boolean(r?.success),
    status: r?.status ?? null,
    surl: r?.query?.surl || null,
    share: r?.share || null,
    file: r?.file || null,
    files: r?.files || [],
    proxy: r?.proxy || null,
    stream: r?.stream ? {
      quality_served: r.stream.quality_served,
      window_seconds: r.stream.window_seconds,
      anonymous_preview: r.stream.anonymous_preview,
      playlist_proxy: r.stream.playlist_proxy,
    } : null,
    error: r?.success ? null : (r?.error || { message: 'resolve failed' }),
  }));
}
