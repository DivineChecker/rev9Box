/**
 * TeraVortex store — a tiny durable JSON collection.
 *
 * One file per store, an in-memory Map for reads, debounced writes. It is
 * atomic (write to `.tmp`, then rename) and safe for the single-process local
 * server. Serverless hosts get a temp-dir copy that lives for the instance.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export class JsonStore {
  constructor(file, { max = 5000, debounceMs = 250 } = {}) {
    this.file = file;
    this.max = max;
    this.debounceMs = debounceMs;
    this.map = new Map();
    this.timer = null;
    this.loaded = false;
  }

  load() {
    if (this.loaded) return this;
    this.loaded = true;
    try {
      if (existsSync(this.file)) {
        const parsed = JSON.parse(readFileSync(this.file, 'utf8'));
        for (const [k, v] of Object.entries(parsed || {})) this.map.set(k, v);
      }
    } catch {
      /* corrupt store: start clean rather than crash the server */
    }
    return this;
  }

  get(key) {
    this.load();
    return this.map.get(key) ?? null;
  }

  set(key, value) {
    this.load();
    this.map.set(key, value);
    if (this.map.size > this.max) {
      const oldest = [...this.map.entries()].sort((a, b) => (a[1]._at || 0) - (b[1]._at || 0))[0];
      if (oldest) this.map.delete(oldest[0]);
    }
    this.schedule();
    return value;
  }

  delete(key) {
    this.load();
    const had = this.map.delete(key);
    if (had) this.schedule();
    return had;
  }

  values() {
    this.load();
    return [...this.map.values()];
  }

  size() {
    this.load();
    return this.map.size;
  }

  flush() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.map)), 'utf8');
      renameSync(tmp, this.file);
    } catch {
      /* read-only filesystem: keep the in-memory copy */
    }
  }

  schedule() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, this.debounceMs);
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }
}
