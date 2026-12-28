/**
 * rev9Box server session — one TeraBox sign-in held by this host.
 *
 * Anonymous TeraBox playback is capped at a ~30 s window, and the full
 * playlist/dlink requires a signed-in session (the `ndus` cookie). Pasting
 * that cookie on every URL is tedious, so the host keeps it once:
 * `POST /api/session` seals it with AES-256-GCM and writes it to
 * `<DATA_DIR>/session.json` (0600). Every later resolve/playlist/download
 * falls back to this stored session, so a bare share URL plays in full.
 *
 * The key comes from TOKEN_SECRET when set (stable across instances), else
 * from a random key file next to the store so a restart can still open it.
 * The cookie never leaves the server and is never returned by any endpoint.
 */

import crypto from 'node:crypto';
import {
  chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

const CIPHER = 'aes-256-gcm';

function readKeyFile(file) {
  try {
    const raw = readFileSync(file, 'utf8').trim();
    if (raw.length >= 32) return Buffer.from(raw, 'base64');
  } catch { /* missing or unreadable: create below */ }
  return null;
}

function loadOrCreateKey(file) {
  const existing = readKeyFile(file);
  if (existing) return existing;
  const key = crypto.randomBytes(32);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, key.toString('base64'), { mode: 0o600 });
  try { chmodSync(file, 0o600); } catch { /* best effort */ }
  return key;
}

/** session store bound to one data directory. */
export function createSessionStore({ dir, tokenSecret = process.env.TOKEN_SECRET || '' } = {}) {
  if (!dir) throw new Error('createSessionStore needs a dir');
  const file = join(dir, 'session.json');
  const keyFile = join(dir, '.session.key');
  let key = tokenSecret
    ? crypto.createHash('sha256').update(`session:${tokenSecret}`).digest()
    : null; // derived lazily from the key file so read paths never write

  function getKey() {
    if (!key) key = loadOrCreateKey(keyFile);
    return key;
  }

  let cache; // undefined = not loaded yet, null = nothing stored

  function seal(text) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv(CIPHER, getKey(), iv);
    const enc = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), enc]).toString('base64url');
  }

  function unseal(blob) {
    try {
      const buf = Buffer.from(String(blob), 'base64url');
      const decipher = crypto.createDecipheriv(CIPHER, getKey(), buf.subarray(0, 12));
      decipher.setAuthTag(buf.subarray(12, 28));
      return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
    } catch { return null; }
  }

  function readRecord() {
    try {
      if (!existsSync(file)) return null;
      const parsed = JSON.parse(readFileSync(file, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || !parsed.sealed) return null;
      return parsed;
    } catch { return null; }
  }

  function writeRecord(record) {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(record, null, 2), { mode: 0o600 });
    try { chmodSync(tmp, 0o600); } catch { /* best effort */ }
    renameSync(tmp, file);
  }

  return {
    /** The stored cookie string, or null. */
    get() {
      if (cache !== undefined) return cache;
      const rec = readRecord();
      cache = rec ? unseal(rec.sealed) : null;
      return cache;
    },
    /** Metadata only — never the cookie. */
    meta() {
      const rec = readRecord();
      if (!rec) return null;
      return {
        saved_at: rec.saved_at || null,
        has_cookie: Boolean(this.get()),
        // A sealed record that will not open means the key changed (lost key
        // file, new TOKEN_SECRET). Say so instead of silently going anonymous.
        unreadable: !rec.cleared_at && !this.get(),
      };
    },
    /** Persist a cookie (whole Cookie header or bare ndus value). Returns meta.
     *  Headers stay headers; single tokens are stored bare. Any "ndus=ndus=…"
     *  doubling collapses, so get() can never return a double-prefixed record
     *  that silently serves anonymous requests (bug seen live). */
    set(cookie) {
      let value = String(cookie || '').trim().replace(/^cookie:\s*/i, '');
      if (!value) throw new Error('empty cookie');
      if (value.includes(';')) {
        // Full Cookie header: fix doubled ndus=ndus= inside, keep the rest.
        value = value.split(';').map((part) => {
          const t = part.trim().replace(/^(?:ndus=)+/i, 'ndus=');
          return t;
        }).join('; ');
      } else {
        while (/^ndus=/i.test(value)) value = value.slice(5).trim();
      }
      if (!value) throw new Error('empty cookie');
      const record = { v: 1, sealed: seal(value), saved_at: new Date().toISOString() };
      writeRecord(record);
      cache = value;
      return { saved_at: record.saved_at, has_cookie: true };
    },
    /** Forget the stored cookie. */
    clear() {
      cache = null;
      try {
        if (existsSync(file)) writeRecord({ v: 1, cleared_at: new Date().toISOString() });
      } catch { /* best effort */ }
      return true;
    },
  };
}
