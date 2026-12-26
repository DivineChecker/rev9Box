/**
 * TeraVortex resolve history — the "library".
 *
 * Successful resolves are kept as compact records (no cookie, no raw stream
 * tokens) keyed by surl+fs_id, so the UI can show recent links and re-open
 * them without re-pasting. A record is a tiny summary, not the full payload:
 * the payload is re-resolved on demand (links expire, metadata changes).
 */

import { JsonStore } from './store.js';

const COOKIE_SAFE_FIELDS = [
  'surl', 'canonical_url', 'share_id', 'author', 'country', 'created_at',
];

export function summarize(result, { input = null } = {}) {
  if (!result?.success || !result.query?.surl) return null;
  const f = result.file || {};
  const s = result.share || {};
  return {
    surl: result.query.surl,
    canonical_url: result.query.canonical_url,
    input: input || result.query.input || result.query.canonical_url,
    share_id: result.query.share_id || s.share_id || null,
    author: s.author?.username || null,
    country: s.country || null,
    share_created_at: s.created_at || null,
    files_total: s.files_total ?? (result.files || []).length,
    total_size: s.total_size ?? f.size ?? null,
    total_size_human: s.total_size_human || f.size_human || null,
    name: f.name || null,
    fs_id: f.fs_id || null,
    is_dir: Boolean(f.is_dir),
    category_name: f.category_name || null,
    duration: f.duration || null,
    duration_hms: f.duration_hms || null,
    width: f.width || null,
    height: f.height || null,
    thumbnail: result.proxy?.thumbnail || f.thumbnail || null,
    files: (result.files || []).slice(0, 12).map((x) => ({
      name: x.name, fs_id: x.fs_id, size: x.size, size_human: x.size_human,
      is_dir: x.is_dir, category_name: x.category_name,
    })),
    meta: { ...Object.fromEntries(COOKIE_SAFE_FIELDS.filter((k) => result.query?.[k] !== undefined).map((k) => [k, result.query[k]])) },
    resolved_at: new Date().toISOString(),
    _at: Date.now(),
  };
}

export function createHistory(file) {
  const store = new JsonStore(file, { max: 500, debounceMs: 200 });

  function record(result, opts = {}) {
    const s = summarize(result, opts);
    if (!s) return null;
    // Merge: keep the first resolve time, refresh on re-resolve.
    const prev = store.get(s.surl);
    s.first_seen_at = prev?.first_seen_at || s.resolved_at;
    if (prev) s._at = Date.now();
    store.set(s.surl, s);
    return s;
  }

  function list({ limit = 30, q = '', page = 1 } = {}) {
    const needle = String(q || '').trim().toLowerCase();
    let all = store.values().filter((x) => !needle
      || String(x.name || '').toLowerCase().includes(needle)
      || String(x.author || '').toLowerCase().includes(needle)
      || String(x.surl || '').toLowerCase().includes(needle)
      || String(x.share_id || '').includes(needle));
    all = all.sort((a, b) => (b.resolved_at || '').localeCompare(a.resolved_at || ''));
    const per = Math.max(1, Math.min(100, Number(limit) || 30));
    const p = Math.max(1, Number(page) || 1);
    const total = all.length;
    return { items: all.slice((p - 1) * per, p * per), total, page: p, pages: Math.ceil(total / per) || 1 };
  }

  function get(surl) { return store.get(surl); }
  function remove(surl) { return store.delete(surl); }
  function clear() { for (const s of store.values()) store.delete(s.surl); return true; }
  function count() { return store.size(); }

  return { record, list, get, remove, clear, count, flush: store.flush };
}
