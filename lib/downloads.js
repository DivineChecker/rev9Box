/**
 * TeraVortex download manager.
 *
 * A disk-backed queue for local/server deployments. Two paths, in order:
 *   1. signed-in `dlink` -> resumable Range stream, byte-for-byte original
 *   2. HLS segment assembly -> writes each segment to a `.part` file
 *
 * Jobs survive a restart: the `.part` file plus `state.json` record which
 * segments are done, so a paused or crashed download resumes instead of
 * starting over. Cookies are sealed (AES-256-GCM) before they touch disk.
 */

import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { TeraboxClient } from './terabox.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function safeName(name, fallback = 'terabox_file') {
  // Drop traversal segments first, then make what remains filesystem-safe.
  const parts = String(name || '')
    .replace(/\\/g, '/')
    .split('/')
    .map((p) => p.trim())
    .filter((p) => p && p !== '.' && p !== '..');
  let out = parts.pop() || '';
  out = out.replace(/[\u0000-\u001f<>:"|?*]/g, '_').replace(/^\.+/, '').trim().slice(0, 180);
  return out || fallback;
}

export function createDownloadQueue({
  dir,
  concurrency = 2,
  onUpdate = () => {},
  seal = (v) => v,
  unseal = (v) => v,
} = {}) {
  const ROOT = resolve(dir || process.env.DOWNLOAD_DIR || './downloads');
  try { mkdirSync(ROOT, { recursive: true }); } catch { /* read-only fs: jobs fail per-item, server stays up */ }

  /** id -> job */
  const jobs = new Map();
  const queue = [];
  let running = 0;
  let seq = 0;

  function publicJob(job) {
    return {
      id: job.id, name: job.name, input: job.input, surl: job.surl, fs_id: job.fs_id,
      size: job.size, duration: job.duration, quality: job.quality,
      status: job.status, progress: job.progress, error: job.error,
      created_at: job.created_at, started_at: job.started_at, ended_at: job.ended_at,
      file: job.status === 'done' ? `/api/downloads/${job.id}/file` : null,
      container: job.container || (job.status === 'done' ? 'original' : null),
    };
  }

  function persist(job) {
    try {
      mkdirSync(job.dir, { recursive: true });
      // `cookie` is already sealed here (AES-256-GCM via encryptCookie); the
      // plaintext ndus never reaches disk. publicJob() stays cookie-free.
      const state = publicJob(job);
      if (job.cookie) { state.cookie = job.cookie; state.sealed = Boolean(job.sealed); }
      writeFileSync(join(job.dir, 'state.json'), JSON.stringify(state, null, 2), 'utf8');
    } catch { /* read-only dir: keep memory state */ }
  }

  function emit(job, force = false) {
    if (!force && job.status === 'downloading' && Date.now() - (job._emitAt || 0) < 250) return;
    job._emitAt = Date.now();
    persist(job);
    onUpdate(publicJob(job));
  }

  function boot() {
    let entries = [];
    try { entries = readdirSync(ROOT); } catch { return; }
    for (const name of entries) {
      const stateFile = join(ROOT, name, 'state.json');
      if (!existsSync(stateFile)) continue;
      try {
        const st = JSON.parse(readFileSync(stateFile, 'utf8'));
        if (!st?.id) continue;
        if (st.status === 'downloading' || st.status === 'resolving') st.status = 'paused';
        jobs.set(st.id, { ...st, dir: join(ROOT, name), _emitAt: 0, _cancelled: false });
      } catch { /* skip unreadable job */ }
    }
  }
  boot();

  function snapshot() {
    return [...jobs.values()]
      .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''))
      .map(publicJob);
  }

  function enqueue(desc) {
    seq += 1;
    const id = `dl_${Date.now().toString(36)}${seq.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const job = {
      id,
      name: safeName(desc.name || `terabox_${desc.fs_id || 'file'}`),
      input: desc.input || null,
      surl: desc.surl,
      fs_id: String(desc.fs_id ?? ''),
      size: Number(desc.size) || 0,
      duration: Number(desc.duration) || 0,
      quality: Number(desc.quality) || 480,
      cookie: desc.cookie ? seal(String(desc.cookie)) : null,
      sealed: Boolean(desc.cookie),
      dir: join(ROOT, id),
      status: 'queued',
      progress: { bytes: 0, total: Number(desc.size) || 0, segments: 0, segments_total: 0 },
      error: null,
      created_at: new Date().toISOString(),
      started_at: null,
      ended_at: null,
      _emitAt: 0,
      _cancelled: false,
    };
    jobs.set(id, job);
    persist(job);
    queue.push(id);
    pump();
    return publicJob(job);
  }

  function pump() {
    while (running < concurrency && queue.length) {
      const id = queue.shift();
      const job = jobs.get(id);
      if (!job || job.status !== 'queued') continue;
      running += 1;
      run(job).catch(() => {}).finally(() => {
        running -= 1;
        pump();
      });
    }
  }

  async function run(job) {
    mkdirSync(job.dir, { recursive: true });
    job.status = 'resolving';
    job.started_at = job.started_at || new Date().toISOString();
    job.error = null;
    emit(job, true);

    try {
      const plan = await planJob(job);
      if (job._cancelled) return;
      if (!plan) throw new Error('no downloadable stream for this file');
      await transfer(job, plan);
      if (job._cancelled) return;
      job.status = 'done';
      job.progress.pct = 100;
      job.ended_at = new Date().toISOString();
      emit(job, true);
    } catch (err) {
      if (job._cancelled) return;
      job.status = 'error';
      job.error = String(err?.detail || err?.message || err);
      job.ended_at = new Date().toISOString();
      emit(job, true);
    }
  }

  async function planJob(job) {
    const client = new TeraboxClient({ delay: 0.2 });
    const cookie = job.sealed ? unseal(job.cookie) : job.cookie;
    if (cookie) client.setSession(cookie);
    await client.loadShare(job.surl);

    if (cookie) {
      const dl = await client.dlink([{ fs_id: job.fs_id }]);
      if (dl.url) return { kind: 'dlink', client, url: dl.url };
    }
    const st = await client.resolveStream({ fs_id: job.fs_id }, job.quality);
    if (!st.url || !st.segments.length) return null;
    return {
      kind: 'segments',
      client,
      segments: st.segments,
      segmentCount: st.segments.length,
      totalBytes: st.segments.reduce((acc, u) => {
        try { return acc + (Number(new URL(u).searchParams.get('len')) || 0); } catch { return acc; }
      }, 0),
      windowSeconds: st.window_seconds,
      ended: st.ended,
    };
  }

  const statePath = (job) => join(job.dir, 'state.json');
  const partPath = (job) => join(job.dir, `${job.name}.part`);
  const finalPath = (job) => join(job.dir, job.name);

  function savedProgress(job) {
    try {
      const st = JSON.parse(readFileSync(statePath(job), 'utf8'));
      return {
        bytes: Number(st?.progress?.bytes) || 0,
        segments: Number(st?.progress?.segments) || 0,
      };
    } catch { return { bytes: 0, segments: 0 }; }
  }

  async function transfer(job, plan) {
    job.status = 'downloading';
    const saved = savedProgress(job);
    const part = partPath(job);
    let controller = null;

    if (plan.kind === 'dlink') {
      job.progress.segments_total = 0;
      job.progress.total = Math.max(job.size, 0);
      let existing = 0;
      try { existing = existsSync(part) ? statSync(part).size : 0; } catch { existing = 0; }

      const attempt = async (offset) => {
        controller = new AbortController();
        job._abort = () => controller.abort();
        const res = await plan.client.request('GET', plan.url, {
          headers: {
            Referer: plan.client.referer,
            ...(offset > 0 ? { Range: `bytes=${offset}-` } : {}),
          },
          timeout: 60,
          retries: 2,
        });
        return res;
      };

      let res = await attempt(existing);
      if (!(res.ok || res.status === 206)) throw new Error(`dlink answered ${res.status}`);
      const resumed = res.status === 206 && existing > 0;
      if (!resumed) existing = 0;
      const len = Number(res.headers.get('content-length')) || 0;
      job.progress.total = resumed ? Math.max(job.progress.total, existing + len) : len || job.progress.total;
      job.progress.bytes = existing;

      const out = createWriteStream(part, { flags: resumed ? 'a' : 'w' });
      let written = existing;
      try {
        for await (const chunk of res.body) {
          if (job._cancelled) break;
          out.write(Buffer.from(chunk));
          written += chunk.length;
          job.progress.bytes = written;
          if (job.progress.total) {
            job.progress.pct = Math.min(99.9, Math.round((written / job.progress.total) * 1000) / 10);
          }
          emit(job);
        }
      } finally {
        out.end();
        await new Promise((r) => out.once('finish', r));
      }
      if (job._cancelled) return;
      if (!resumed && written === 0) throw new Error('empty download');
      renameSync(part, finalPath(job));
      job.progress.bytes = written;
      job.container = 'original';
      return;
    }

    // segment assembly
    job.progress.segments_total = plan.segmentCount;
    job.progress.total = plan.totalBytes || job.progress.total;
    job.progress.bytes = job.progress.bytes || 0;
    if (saved.segments === 0) {
      // fresh run: nothing on disk yet
      try { rmSync(part, { force: true }); } catch { /* ignore */ }
      job.progress.bytes = 0;
    }
    let out = null;
    const openOut = (append) => {
      out = createWriteStream(part, { flags: append ? 'a' : 'w' });
    };
    openOut(saved.segments > 0);

    line: for (let i = saved.segments; i < plan.segments.length; i += 1) {
      let res = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (job._cancelled) break line;
        controller = new AbortController();
        job._abort = () => controller.abort();
        res = await plan.client.request('GET', plan.segments[i], {
          headers: { Referer: plan.client.referer },
          timeout: 30,
          retries: 1,
        }).catch(() => null);
        if (res && res.ok) break;
        res = null;
        await sleep(500 * (attempt + 1));
      }
      if (!res) throw new Error(`segment ${i + 1} failed after retries`);
      try {
        for await (const chunk of res.body) {
          if (job._cancelled) break;
          out.write(Buffer.from(chunk));
          job.progress.bytes += chunk.length;
        }
      } finally {
        await new Promise((r) => out.write('', r));
      }
      if (job._cancelled) break;
      job.progress.segments = i + 1;
      if (job.progress.total) {
        job.progress.pct = Math.min(99.9, Math.round((job.progress.bytes / job.progress.total) * 1000) / 10);
      }
      emit(job);
    }
    await new Promise((r) => out.end(r));
    if (job._cancelled) return;
    // The HLS segments are raw MPEG-TS, not the source container: a file
    // named `.mp4` holding TS bytes lies to every player. Name it `.ts`
    // and report what it really is.
    job.container = 'mpegts';
    job.name = safeName(job.name.replace(/\.[A-Za-z0-9]{2,5}$/, '') + '.ts', job.name);
    try { rmSync(finalPath(job), { force: true }); } catch { /* ignore */ }
    renameSync(part, finalPath(job));
    job.progress.segments = plan.segmentCount;
    job.progress.pct = 100;
  }

  function cancel(id) {
    const job = jobs.get(id);
    if (!job) return null;
    if (job.status === 'done') return publicJob(job);
    job._cancelled = true;
    if (job._abort) { try { job._abort(); } catch { /* ignore */ } }
    // Checkpoint what is actually on disk so resume continues from there.
    try {
      const p = partPath(job);
      if (existsSync(p)) job.progress.bytes = statSync(p).size;
    } catch { /* ignore */ }
    job.status = 'cancelled';
    job.ended_at = new Date().toISOString();
    const idx = queue.indexOf(id);
    if (idx >= 0) queue.splice(idx, 1);
    emit(job, true);
    return publicJob(job);
  }

  function resume(id) {
    const job = jobs.get(id);
    if (!job) return null;
    if (['queued', 'downloading', 'resolving', 'done'].includes(job.status)) return publicJob(job);
    job._cancelled = false;
    job.status = 'queued';
    job.error = null;
    queue.push(id);
    emit(job, true);
    pump();
    return publicJob(job);
  }

  function remove(id) {
    const job = jobs.get(id);
    if (!job) return false;
    if (job.status === 'downloading' || job.status === 'resolving') cancel(id);
    jobs.delete(id);
    try { rmSync(job.dir, { recursive: true, force: true }); } catch { /* ignore */ }
    return true;
  }

  function fileOf(id) {
    const job = jobs.get(id);
    if (!job || job.status !== 'done') return null;
    const p = finalPath(job);
    if (!existsSync(p)) return null;
    return { path: p, name: job.name, size: statSync(p).size, job: publicJob(job) };
  }

  function activeCount() {
    return [...jobs.values()].filter((j) => ['queued', 'downloading', 'resolving'].includes(j.status)).length;
  }

  return { root: ROOT, enqueue, cancel, resume, remove, snapshot, publicJob, fileOf, activeCount, jobs };
}
