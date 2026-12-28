/* rev9Box front end — plain DOM, no framework.
 *
 * Views: resolve (#resolve), batch (#batch), library (#library),
 *        downloads (#downloads), api (#api).
 * The player, explorer and quality logic from v1.13 are kept intact.
 */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const output = $('#output');
const toasts = $('#toasts');

let lastResult = null;
let currentQuality = null;
let currentPlaylist = null;
let stallTimer = null;
let stallRetries = 0;
let qualityMode = 'auto'; // 'auto' adapts up/down; manual pick overrides
let autoCooldownUntil = 0;
let stablePlayingSince = 0;

/* Folder browsing: a directory link lists every item in the folder as cards.
 * The directory itself is fetched on demand from /api/folder, so a deep or
 * huge folder opens fast instead of being walked whole. */
let playingFile = null;   // the folder item currently in the player
let folderListing = null; // last /api/folder payload
let folderRoot = '/';     // the share's own folder
let folderDir = '/';      // directory being shown
let folderUrl = '';       // share link the listing belongs to
let folderQuality = 480;

const QUALITY_RUNGS = [360, 480, 720, 1080, 2160];

function qualityOptions(res) {
  if (playingFile) {
    const pw = Number(playingFile.width) || 0; const ph = Number(playingFile.height) || 0;
    const pshort = pw && ph ? Math.min(pw, ph) : 0;
    if (!pshort) return [360, 480];
    const popts = QUALITY_RUNGS.filter((q) => q <= pshort);
    return popts.length ? popts : [360];
  }
  const fromApi = res?.stream?.quality_options;
  if (Array.isArray(fromApi) && fromApi.length) return fromApi.map(Number);
  const w = Number(res?.file?.width) || 0; const h = Number(res?.file?.height) || 0;
  const short = w && h ? Math.min(w, h) : 0;
  if (!short) return [360, 480];
  const opts = QUALITY_RUNGS.filter((q) => q <= short);
  return opts.length ? opts : [360];
}
function playableWindow(res = lastResult) {
  const v = $('#player');
  const dur = Number(v?.duration) || Number(playingFile?.duration) || Number(res?.file?.duration) || 0;
  const win = Number(res?.stream?.window_seconds) || 0;
  if (!playingFile && res?.stream?.anonymous_preview && win) return Math.min(dur || win, win);
  return dur;
}
function clampSeek(t, res = lastResult) {
  const max = playableWindow(res);
  const x = Math.max(0, Number(t) || 0);
  return max > 6 ? Math.min(x, max - 2) : x;
}

/* The TeraBox session lives on the server: connect once (POST /api/session),
 * then every URL plays the full video. The browser never stores the cookie —
 * this key only cleans up the old per-device value from earlier versions. */
const NDUS_KEY = 'rev9box-ndus';

function forgetLegacyCookie() {
  try { localStorage.removeItem(NDUS_KEY); } catch { /* nothing to clean */ }
}

const esc = (v) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function icons() {
  if (window.lucide) window.lucide.createIcons();
}

function toast(message, kind = 'info') {
  const el = document.createElement('div');
  const tones = {
    info: 'bg-neutral text-neutral-content',
    success: 'bg-success text-success-content',
    warning: 'bg-warning text-warning-content',
    error: 'bg-error text-error-content',
  };
  el.className = `rounded-box px-4 py-3 shadow-lg text-sm ${tones[kind] || tones.info}`;
  el.innerHTML = `<span>${esc(message)}</span>`;
  toasts.appendChild(el);
  setTimeout(() => el.remove(), 4500);
}

function fmtBytes(n) {
  if (n === null || n === undefined) return '—';
  const x = Number(n);
  if (!Number.isFinite(x)) return '—';
  if (x < 1024) return `${x} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = x;
  let i = -1;
  do { v /= 1024; i += 1; } while (v >= 1024 && i < units.length - 1);
  return `${v.toFixed(2)} ${units[i]}`;
}

async function copy(text, label = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
    toast(label, 'success');
  } catch {
    toast('Clipboard blocked by the browser', 'warning');
  }
}

function api(path, opts = {}) {
  const init = { ...opts, headers: { 'content-type': 'application/json', ...(opts.headers || {}) } };
  if (init.body && typeof init.body !== 'string') init.body = JSON.stringify(init.body);
  return fetch(path, init).then(async (r) => {
    let data = null;
    try { data = await r.json(); } catch { data = null; }
    return { status: r.status, ok: r.ok, data };
  });
}

/* ───────────────────────── view router ───────────────────────── */

const VIEWS = ['resolve', 'batch', 'library', 'downloads', 'api'];

function showView(name, { scroll = false } = {}) {
  const view = VIEWS.includes(name) ? name : 'resolve';
  $$('.view').forEach((el) => el.classList.toggle('active', el.id === `view-${view}`));
  $$('.nav-tab').forEach((el) => {
    if (el.dataset.view === view) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });
  if (scroll) window.scrollTo({ top: 0, behavior: 'smooth' });
  if (view === 'library') loadLibrary();
  if (view === 'downloads') loadDownloads();
}

function routeFromHash() {
  const hash = (location.hash || '#resolve').replace(/^#/, '');
  const name = hash.split('?')[0];
  showView(name);
}

/* ───────────────────────── theme + session UI ───────────────────────── */

/** True once the host holds a TeraBox session (stored or NDUS env). */
let sessionActive = false;
let sessionState = null;

function paintSessionUi(session) {
  sessionActive = Boolean(session?.configured);
  sessionState = session || null;
  const pill = $('#session-pill');
  const pillText = $('#session-pill-text');
  if (pill && pillText) {
    pill.classList.remove('hidden');
    if (!sessionActive) {
      pillText.textContent = 'anonymous';
      pill.className = 'badge badge-ghost badge-sm hidden items-center gap-1 sm:inline-flex';
    } else {
      pillText.textContent = session.verified === true ? 'full video ready'
        : session.verified === false ? 'session rejected' : 'session connected';
      pill.className = `badge badge-sm hidden items-center gap-1 sm:inline-flex ${session.verified === false ? 'badge-warning badge-soft' : 'badge-success badge-soft'}`;
    }
  }
  const note = $('#session-note');
  const text = $('#session-text');
  const badge = $('#session-badge');
  if (badge) badge.textContent = !sessionActive ? 'anonymous'
    : session.verified === true ? 'full video ready'
    : session.verified === false ? 'needs reconnect' : 'connected';
  if (note && text) {
    note.classList.remove('hidden');
    note.classList.add('flex');
    if (!sessionActive) {
      text.textContent = 'Anonymous — TeraBox serves only a ~30 s preview. Connect once below and every URL plays in full.';
    } else if (session.verified === true) {
      text.textContent = 'Connected — full video and full download work on every URL; nothing more to paste.';
    } else if (session.verified === false) {
      text.textContent = `Stored session was rejected (${session.detail || 'expired'}) — reconnect below.`;
    } else {
      text.textContent = 'Connected — enter any share URL to confirm the session plays the full video.';
    }
  }
  const forget = $('#ndus-forget');
  if (forget) forget.classList.toggle('hidden', !session?.stored);
  return session;
}

function refreshSession() {
  return api('/api/session')
    .then(({ data }) => paintSessionUi(data?.session || { configured: false }))
    .catch(() => paintSessionUi({ configured: false }));
}

/* Only needed when the host sets ADMIN_TOKEN: the connect writes then require
 * an x-admin-token header. Kept in this browser only, never in a URL. */
const ADMIN_KEY = 'rev9box-admin-token';
function adminHeaders() {
  let t = '';
  try { t = localStorage.getItem(ADMIN_KEY) || ''; } catch { /* ignore */ }
  return t ? { 'x-admin-token': t } : {};
}
function askAdminToken() {
  const t = window.prompt('This server is locked with ADMIN_TOKEN. Paste it:') || '';
  const value = t.trim();
  if (value) { try { localStorage.setItem(ADMIN_KEY, value); } catch { /* ignore */ } }
  return value;
}

async function connectSession() {
  const input = $('#ndus');
  const btn = $('#connect-btn');
  const value = String(input?.value || '').trim();
  if (!value) { toast('Paste your TeraBox ndus cookie first', 'warning'); return; }
  if (btn) { btn.classList.add('btn-disabled'); btn.innerHTML = '<span class="loading loading-spinner loading-xs"></span> Connecting'; }
  try {
    let r = await api('/api/session', { method: 'POST', body: { cookie: value }, headers: adminHeaders() });
    if (r.status === 401) {
      const token = askAdminToken();
      if (token) r = await api('/api/session', { method: 'POST', body: { cookie: value }, headers: adminHeaders() });
    }
    const { data } = r;
    if (!data?.success) {
      toast(data?.error?.message || 'could not store that cookie', 'error');
      return;
    }
    if (input) input.value = '';
    forgetLegacyCookie();
    paintSessionUi(data.session);
    if (data.logged_in === true) toast('Connected — full video is now on for every URL', 'success');
    else if (data.logged_in === false) toast('Cookie stored, but TeraBox says it is not signed in — copy a fresh ndus', 'warning');
    else toast('Connected — full video is now on for every URL', 'success');
    // Collapse the connect panel once it worked.
    const toggle = $('#connect-toggle');
    if (toggle && data.logged_in !== false) toggle.checked = false;
  } catch (err) {
    toast(`connect failed: ${err.message}`, 'error');
  } finally {
    if (btn) {
      btn.classList.remove('btn-disabled');
      btn.innerHTML = '<i data-lucide="plug" class="size-4"></i> Connect';
      icons();
    }
  }
}

/* ───────────────────────── resolve ───────────────────────── */

function errorHint(res) {
  const errno = Number(res.error?.errno);
  const reason = String(res.error?.reason || '');
  // A captcha-gated listing is not a dead share: say what it really is.
  if (/captcha|dragdrop/i.test(reason) || /dragdrop/i.test(String(res.error?.message || ''))) {
    return 'TeraBox is asking for a drag-and-drop captcha before it lists this folder for this server. '
      + 'The share is fine — open it in a browser to pass the check. Single-file links still work.';
  }
  if (errno === 460030) return 'This share looks deleted or expired (errno 460030). Check the link, or ask the sender for a fresh one.';
  if (errno === -1 || res.status === 502) return 'Network failure reaching TeraBox mirrors — the share may still exist. Wait a minute and try again.';
  if (errno === -2) return 'TeraBox throttled the request (no share data returned). Wait a minute and retry.';
  if (res.status === 429) return 'Too many requests — wait a minute and try again.';
  return 'Check the link, or confirm the share is still public.';
}

function renderError(res, link) {
  output.innerHTML = `
    <div class="card border border-error/40 bg-base-100 shadow-xl">
      <div class="card-body gap-3">
        <div class="flex items-center gap-3">
          <span class="grid size-10 place-items-center rounded-lg bg-error/15 text-error">
            <i data-lucide="circle-x" class="size-5"></i>
          </span>
          <div class="min-w-0">
            <h2 class="card-title text-base">Could not resolve that link</h2>
            <p class="text-sm text-base-content/60 font-mono break-all">${esc(link)}</p>
          </div>
          <span class="badge badge-error badge-outline ml-auto">${esc(res.status ?? '?')}</span>
        </div>
        <p class="rounded-box bg-error/10 px-4 py-3 text-sm text-error">
          ${esc(res.error?.message || res.error?.errmsg || 'unknown error')}
        </p>
        <p class="text-xs text-base-content/50">${errorHint(res)}</p>
      </div>
    </div>`;
  icons();
}

function stat(label, value) {
  return `<div class="stat px-4 py-3">
      <div class="stat-title text-[11px] uppercase tracking-wide">${esc(label)}</div>
      <div class="stat-value text-lg font-semibold leading-tight">${esc(value)}</div>
    </div>`;
}

/* ── file explorer helpers ── */
function fileIcon(x) {
  if (x.is_dir) return ['folder', 'text-warning'];
  const ext = String(x.name || '').split('.').pop().toLowerCase();
  const cat = x.category_name || '';
  if (cat === 'video' || ['mp4','mkv','webm','mov','avi','flv','wmv','m4v','3gp','ts'].includes(ext)) return ['file-video', 'text-primary'];
  if (cat === 'image' || ['jpg','jpeg','png','gif','webp','bmp','svg','heic'].includes(ext)) return ['file-image', 'text-success'];
  if (cat === 'audio' || ['mp3','wav','flac','aac','ogg','m4a'].includes(ext)) return ['file-audio', 'text-secondary'];
  if (ext === 'pdf') return ['file-text', 'text-error'];
  if (['zip','rar','7z','tar','gz','xz'].includes(ext)) return ['file-archive', 'text-warning'];
  if (['doc','docx','txt','md','rtf','odt'].includes(ext)) return ['file-text', 'text-info'];
  if (['xls','xlsx','csv'].includes(ext)) return ['file-spreadsheet', 'text-success'];
  if (['ppt','pptx'].includes(ext)) return ['file-presentation', 'text-error'];
  if (['js','ts','py','java','c','cpp','html','css','json','sh'].includes(ext)) return ['file-code', 'text-accent'];
  if (['apk','exe','msi','dmg'].includes(ext)) return ['package', 'text-secondary'];
  return ['file', 'text-base-content/50'];
}
function fileType(x) {
  if (x.is_dir) return 'Folder';
  const ext = String(x.name || '').split('.').pop();
  return ext && ext !== x.name ? ext.toUpperCase() + ' file' : (x.category_name || 'File');
}
function explorerEntries(files, dir) {
  const folders = new Map(); const here = [];
  const depth = dir ? dir.split('/').filter(Boolean).length : 0;
  for (const x of files) {
    const parts = String(x.path || x.name || '').split('/').filter(Boolean);
    if (!parts.length) continue;
    if (dir && parts.slice(0, depth).join('/') !== dir.replace(/^\/|\/$/g, '')) continue;
    const rel = parts.slice(depth);
    if (rel.length > 1) {
      const name = rel[0];
      if (!folders.has(name)) folders.set(name, { name, is_dir: true, path: (dir || '') + '/' + name, size: 0, count: 0 });
      const fo = folders.get(name); fo.size += x.size || 0; fo.count += 1;
    } else if (rel.length === 1) here.push(x);
  }
  return [...folders.values(), ...here];
}
function renderExplorer(res, dir = '') {
  const files = res.files || [];
  const entries = explorerEntries(files, dir);
  const crumbs = dir.split('/').filter(Boolean);
  const crumbHtml = [`<li><button data-dir="" class="gap-1"><i data-lucide="home" class="size-3.5"></i>Home</button></li>`]
    .concat(crumbs.map((c, i) => `<li><button data-dir="${esc('/' + crumbs.slice(0, i + 1).join('/'))}">${esc(c)}</button></li>`)).join('');
  const rows = entries.map((x) => {
    const [icon, tone] = fileIcon(x);
    const isPrimary = !x.is_dir && res.file && x.fs_id === res.file.fs_id;
    const dl = x.download_url || (isPrimary ? res.proxy?.download : '');
    return `<tr class="${x.is_dir ? 'cursor-pointer hover' : 'hover'}" ${x.is_dir ? `data-open-dir="${esc(x.path)}"` : ''}>
      <td class="min-w-0"><span class="flex min-w-0 items-center gap-2">
        <i data-lucide="${icon}" class="size-5 shrink-0 ${tone}"></i>
        <span class="truncate font-medium" title="${esc(x.name)}">${esc(x.name)}</span>
        ${x.is_dir ? `<span class="badge badge-ghost badge-xs shrink-0">${x.count} item${x.count === 1 ? '' : 's'}</span>` : ''}
      </span></td>
      <td class="whitespace-nowrap text-xs">${esc(x.size_human || fmtBytes(x.size))}</td>
      <td class="hidden whitespace-nowrap text-xs sm:table-cell">${esc((x.modified_at || x.created_at || '').slice(0, 10) || '—')}</td>
      <td class="hidden whitespace-nowrap text-xs md:table-cell">${esc(fileType(x))}</td>
      <td class="w-10 text-right">${dl ? `<a href="${esc(dl)}" class="btn btn-ghost btn-xs btn-square" title="Download" aria-label="Download ${esc(x.name)}"><i data-lucide="download" class="size-4"></i></a>` : ''}</td>
    </tr>`;
  }).join('');
  return `
    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-base-300 px-4 py-3">
      <h3 class="card-title text-base gap-2"><i data-lucide="folder-open" class="size-4 text-warning"></i> Files</h3>
      <div class="breadcrumbs max-w-full overflow-x-auto text-sm"><ul>${crumbHtml}</ul></div>
    </div>
    <div class="overflow-x-auto">
      <table class="table table-sm w-full">
        <thead><tr><th>Name</th><th>Size</th><th class="hidden sm:table-cell">Modified</th><th class="hidden md:table-cell">Type</th><th></th></tr></thead>
        <tbody>${rows || '<tr><td colspan="5" class="text-center text-sm text-base-content/50">This folder is empty</td></tr>'}</tbody>
      </table>
    </div>`;
}

/* ── folder browser: every item in a directory link, as cards ── */

/** Path segments of a share directory, relative to the share root. */
function dirSegments(dir) {
  const root = String(folderRoot || '/').replace(/\/+$/, '');
  const full = String(dir || '/').replace(/\/+$/, '');
  const rel = root && full.startsWith(root) ? full.slice(root.length) : full;
  return rel.split('/').filter(Boolean);
}

/** Fetch one directory of the share and paint it. */
async function loadFolder(dir) {
  const url = folderUrl;
  if (!url) return;
  const want = dir || '/';
  const box = $('#folder-grid');
  if (box) {
    box.innerHTML = `<div class="col-span-full flex items-center justify-center gap-2 p-10 text-sm text-base-content/60">
      <span class="loading loading-spinner loading-sm"></span> Listing folder…</div>`;
  }
  try {
    const r = await api(`/api/folder?url=${encodeURIComponent(url)}&dir=${encodeURIComponent(want)}&quality=${folderQuality}`);
    const data = r.data || {};
    if (!data.success) {
      if (box) {
        box.innerHTML = `<div class="col-span-full space-y-2 p-10 text-center">
          <p class="text-sm text-error">${esc(data.error?.message || 'could not list this folder')}</p>
          <p class="mx-auto max-w-xl text-xs text-base-content/60">${esc(errorHint(data))}</p>
        </div>`;
      }
      return;
    }
    folderListing = data;
    folderDir = data.dir || want;
    paintFolder();
  } catch (err) {
    if (box) box.innerHTML = `<div class="col-span-full p-10 text-center text-sm text-error">${esc(err.message)}</div>`;
  }
}

function paintFolder() {
  const data = folderListing;
  const box = $('#folder-grid');
  if (!data || !box) return;
  const segs = dirSegments(data.dir);
  const crumbs = [`<li><button data-folder-dir="${esc(folderRoot)}" class="gap-1"><i data-lucide="home" class="size-3.5"></i>Home</button></li>`]
    .concat(segs.map((s, i) => {
      const path = `${folderRoot.replace(/\/+$/, '')}/${segs.slice(0, i + 1).join('/')}`;
      return `<li><button data-folder-dir="${esc(path)}">${esc(s)}</button></li>`;
    })).join('');
  const total = (data.folders || []).length + (data.files || []).length;
  const head = $('#folder-crumbs');
  if (head) head.innerHTML = `<ul>${crumbs}</ul>`;
  const count = $('#folder-count');
  if (count) {
    count.textContent = `${total} item${total === 1 ? '' : 's'}`
      + ((data.folders || []).length ? ` · ${data.folders.length} folder${data.folders.length === 1 ? '' : 's'}` : '')
      + ((data.files || []).length ? ` · ${data.files.length} file${data.files.length === 1 ? '' : 's'}` : '');
  }

  const folderCards = (data.folders || []).map((d) => `
    <button type="button" data-folder-dir="${esc(d.path)}"
            class="card card-hover flex-row items-center gap-3 border border-base-300 bg-base-100 p-4 text-left">
      <i data-lucide="folder" class="size-8 shrink-0 text-warning"></i>
      <span class="min-w-0">
        <span class="block truncate text-sm font-semibold" title="${esc(d.name)}">${esc(d.name)}</span>
        <span class="block text-xs text-base-content/50">Folder</span>
      </span>
    </button>`).join('');

  const fileCards = (data.files || []).map((f, i) => {
    const [icon, tone] = fileIcon(f);
    const isVideo = f.category_name === 'video';
    const thumb = f.thumbnails?.url2 || f.thumbnails?.url1 || f.thumbnail || '';
    return `
    <div class="card card-hover overflow-hidden border border-base-300 bg-base-100">
      <figure class="relative aspect-video w-full bg-base-200">
        ${thumb
          ? `<img src="${esc(thumb)}" alt="" class="h-full w-full object-cover" loading="lazy" onerror="this.remove()" />`
          : `<span class="grid h-full w-full place-items-center"><i data-lucide="${icon}" class="size-10 ${tone}"></i></span>`}
        ${f.duration_hms ? `<span class="absolute bottom-2 right-2 badge badge-sm badge-neutral">${esc(f.duration_hms)}</span>` : ''}
        <span class="absolute left-2 top-2 badge badge-sm badge-neutral badge-soft">${esc(fileType(f))}</span>
      </figure>
      <div class="card-body gap-2 p-4">
        <p class="line-clamp-2 min-h-[2.5rem] text-sm font-semibold" title="${esc(f.name)}">${esc(f.name)}</p>
        <p class="truncate text-xs text-base-content/60">${esc(f.size_human || fmtBytes(f.size))}${f.modified_at ? ` · ${esc(String(f.modified_at).slice(0, 10))}` : ''}</p>
        <div class="card-actions mt-1 flex-wrap gap-1">
          ${isVideo ? `<button type="button" class="btn btn-primary btn-xs gap-1" data-play-file="${i}"><i data-lucide="play" class="size-3"></i> Play</button>` : ''}
          ${f.proxy?.download ? `<a href="${esc(f.proxy.download)}" class="btn btn-ghost btn-xs gap-1" title="Download ${esc(f.name)}"><i data-lucide="download" class="size-3"></i> Download</a>` : ''}
        </div>
      </div>
    </div>`;
  }).join('');

  box.innerHTML = folderCards + fileCards
    || `<div class="col-span-full rounded-box border border-dashed border-base-300 p-10 text-center text-sm text-base-content/50">This folder is empty</div>`;

  icons();
  box.querySelectorAll('[data-folder-dir]').forEach((el) => {
    el.addEventListener('click', () => loadFolder(el.dataset.folderDir));
  });
  box.querySelectorAll('[data-play-file]').forEach((el) => {
    el.addEventListener('click', () => playFolderFile(Number(el.dataset.playFile)));
  });
  if (head) {
    head.querySelectorAll('[data-folder-dir]').forEach((el) => {
      el.addEventListener('click', () => loadFolder(el.dataset.folderDir));
    });
  }
}

/** Put a folder item in the player and update the header to match it. */
function playFolderFile(index) {
  const f = (folderListing?.files || [])[index];
  if (!f || !f.proxy?.playlist) return;
  playingFile = f;
  const title = $('#result-title');
  if (title) title.textContent = f.name || '—';
  const dl = $('#result-download');
  if (dl && f.proxy.download) dl.href = f.proxy.download;
  const badges = $('#result-badges');
  if (badges) {
    badges.innerHTML = (f.category_name ? `<span class="badge badge-ghost badge-sm">${esc(f.category_name)}</span>` : '')
      + (f.duration_hms ? `<span class="badge badge-ghost badge-sm">${esc(f.duration_hms)}</span>` : '');
  }
  const save = $('#save-server');
  if (save) save.dataset.fsId = String(f.fs_id || '');
  currentPlaylist = f.proxy.playlist;
  currentQuality = folderQuality;
  const stage = $('#stage');
  stage?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  startInlinePlayback(f.proxy.playlist, f);
  toast(`Playing ${f.name || 'file'}`);
}

function startInlinePlayback(playlist, file = null) {
  $('#stage-thumb')?.classList.add('hidden');
  $('#stage-overlay')?.classList.add('hidden');
  $('#player-wrap')?.classList.remove('hidden');
  const key = `rev9box-pos:${file?.name || lastResult?.file?.name || lastResult?.query?.surl || 'video'}`;
  let saved = 0;
  try { saved = Number(localStorage.getItem(key) || 0); } catch { saved = 0; }
  const resumeAt = saved > 5 ? saved : 0;
  play(playlist, { seekTo: resumeAt, resumeToast: resumeAt > 0 });
}

/** TeraBox's verify_v2 gate belongs to the visitor's browser. We do not solve
 *  it; we explain it and proxy the link they get after passing it. */
function verifyPanel(res) {
  const share = res.query?.canonical_url || '';
  return `
    <div class="card card-border border-warning/40 bg-warning/5 shadow-sm">
      <div class="card-body gap-3">
        <h3 class="card-title text-base gap-2"><i data-lucide="shield-alert" class="size-4 text-warning"></i> TeraBox check: verify_v2</h3>
        <p class="text-sm text-base-content/70">TeraBox wants a browser check before it hands out this file's direct link. That check is theirs — no server-side solver here. Do it once in your browser, paste the link you get, and this server streams it (Range + resume).</p>
        <ol class="ml-5 list-decimal space-y-1 text-xs text-base-content/70">
          <li>Open the share page and let the browser finish the check.</li>
          <li>Start the download there, then right-click the file link → <b>Copy link address</b>.</li>
          <li>Paste it below.</li>
        </ol>
        <div class="flex flex-wrap items-center gap-2">
          ${share ? `<a href="${esc(share)}" target="_blank" rel="noopener" class="btn btn-outline btn-xs gap-1"><i data-lucide="external-link" class="size-3"></i> Open share page</a>` : ''}
          <span class="text-xs text-base-content/40">or connect your TeraBox account above and resolve again</span>
        </div>
        <label class="input input-sm w-full min-w-0">
          <i data-lucide="link" class="size-4 opacity-50"></i>
          <input id="dlink-input" type="url" spellcheck="false" class="min-w-0 grow" placeholder="https://d.terabox.com/file/…" />
        </label>
        <div class="flex flex-wrap items-center gap-2">
          <button id="dlink-btn" class="btn btn-primary btn-sm gap-2"><i data-lucide="shield-check" class="size-4"></i> Make proxied link</button>
          <a id="dlink-out" class="btn btn-success btn-sm gap-2 hidden"></a>
        </div>
        <p id="dlink-status" class="text-xs text-base-content/50"></p>
      </div>
    </div>`;
}

function wireDlinkPanel(res) {
  const input = $('#dlink-input');
  const btn = $('#dlink-btn');
  if (!input || !btn) return;
  const status = $('#dlink-status');
  btn.addEventListener('click', async () => {
    const url = input.value.trim();
    if (!url) { toast('Paste the download link first', 'warning'); return; }
    btn.classList.add('btn-disabled');
    if (status) status.textContent = 'Checking the link…';
    try {
      const r = await api('/api/fetch', {
        method: 'POST',
        body: { url, filename: res.file?.name },
      });
      const data = r.data || {};
      if (!data.success) {
        const msg = data.error?.message || 'link rejected';
        if (status) status.textContent = msg;
        toast(msg, 'error');
        return;
      }
      const out = $('#dlink-out');
      out.href = data.download;
      out.innerHTML = '<i data-lucide="download" class="size-4"></i> Download via proxy';
      out.classList.remove('hidden');
      icons();
      if (status) status.textContent = `Signed proxy link ready — valid ${Math.round((data.expires_in || 3600) / 60)} min, resumes with Range.`;
    } catch (err) {
      if (status) status.textContent = err.message;
      toast(`proxy link failed: ${err.message}`, 'error');
    } finally {
      btn.classList.remove('btn-disabled');
    }
  });
}

/** Queue a server-side download for the resolved file. */
function wireSaveToServer(res) {
  const btn = $('#save-server');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    // Queue whatever is showing: the folder item in the player, else the
    // resolved primary file.
    const f = playingFile || res.file || {};
    if (!f.fs_id || !res.query?.surl) return;
    btn.classList.add('btn-disabled');
    btn.innerHTML = '<span class="loading loading-spinner loading-xs"></span> Queuing…';
    try {
      const r = await api('/api/downloads', {
        method: 'POST',
        body: {
          url: res.query.canonical_url || res.query.input,
          fs_id: f.fs_id,
          name: f.name,
          size: f.size,
          quality: Number(playingFile ? folderQuality : res.stream?.quality_served) || 480,
        },
      });
      const data = r.data || {};
      if (!data.success) {
        toast(data.error?.message || 'could not queue download', 'error');
        return;
      }
      toast('Queued on the server — see the Downloads tab', 'success');
      refreshDownloadBadge();
    } catch (err) {
      toast(`queue failed: ${err.message}`, 'error');
    } finally {
      btn.classList.remove('btn-disabled');
      btn.innerHTML = '<i data-lucide="download-cloud" class="size-4"></i> Save to server';
      icons();
    }
  });
}

function renderResult(res) {
  lastResult = res;
  playingFile = null;
  currentQuality = Number(res.stream?.quality_served) || null;
  currentPlaylist = res.proxy?.playlist || null;
  const f = res.file || {};
  const s = res.share || {};
  const stream = res.stream || {};
  const proxy = res.proxy || {};
  const thumbUrl = proxy.thumbnail || f.thumbnail || '';
  const isFolder = Boolean(s.is_folder);

  const badges = [];
  if (res.status === 200) badges.push(`<span class="badge badge-success badge-sm gap-1"><i data-lucide="check" class="size-3"></i>200</span>`);
  if (f.category_name) badges.push(`<span class="badge badge-ghost badge-sm">${esc(f.category_name)}</span>`);
  if (stream.quality_served) badges.push(`<span id="quality-badge" class="badge badge-primary badge-sm">${esc(stream.quality_served)}p</span>`);
  const isPreview = Boolean(stream.anonymous_preview);
  if (isPreview) badges.push(`<span class="badge badge-warning badge-sm">Preview ${esc(Math.round(stream.window_seconds || 30))}s / ${esc(f.duration_hms || '')}</span>`);

  output.innerHTML = `
    <div class="min-w-0 space-y-6">
      <div class="card overflow-hidden border border-base-300 bg-base-100 shadow-2xl lg:card-side">
        <div class="w-full shrink-0 lg:w-[28rem]">
          <figure id="stage" class="relative aspect-video w-full overflow-hidden bg-black">
            ${thumbUrl ? `<img id="stage-thumb" src="${esc(thumbUrl)}" alt="" class="absolute inset-0 h-full w-full object-cover" onerror="this.remove()" />` : ''}
            <span id="stage-overlay" class="absolute inset-0 grid place-items-center bg-gradient-to-t from-black/50 via-transparent to-black/10">
              <button id="thumb-play" type="button" aria-label="Play video"
                      class="btn btn-primary btn-circle btn-lg shadow-2xl transition-transform hover:scale-110">
                <i data-lucide="play" class="size-7"></i>
              </button>
            </span>
            <div id="player-wrap" class="absolute inset-0 hidden">
              <video-player class="block h-full w-full">
                <video-neutral-skin style="display: block; width: 100%; aspect-ratio: 16 / 9; --media-controls-before-start: visible;">
                  <hlsjs-video id="player" playsinline poster="${esc(thumbUrl)}"><a href="https://videojs.org/help">Video player not working?</a></hlsjs-video>
                </video-neutral-skin>
              </video-player>
            </div>
          </figure>
          <div class="space-y-3 bg-base-200 p-3">
            <div class="grid grid-cols-4 gap-2">
              <button type="button" data-skip="-20" class="btn btn-outline h-11 min-h-11 gap-1 px-1 text-sm font-semibold" aria-label="Back 20 seconds"><i data-lucide="rotate-ccw" class="size-4"></i>20s</button>
              <button type="button" data-skip="-10" class="btn btn-outline h-11 min-h-11 gap-1 px-1 text-sm font-semibold" aria-label="Back 10 seconds"><i data-lucide="rotate-ccw" class="size-4"></i>10s</button>
              <button type="button" data-skip="10" class="btn btn-outline h-11 min-h-11 gap-1 px-1 text-sm font-semibold" aria-label="Forward 10 seconds">10s<i data-lucide="rotate-cw" class="size-4"></i></button>
              <button type="button" data-skip="20" class="btn btn-outline h-11 min-h-11 gap-1 px-1 text-sm font-semibold" aria-label="Forward 20 seconds">20s<i data-lucide="rotate-cw" class="size-4"></i></button>
            </div>
            <div class="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <label class="block">
                <span class="mb-1 block text-xs font-semibold text-base-content/70">Quality</span>
                <select id="player-quality" class="select h-11 min-h-11 w-full text-base">
                  <option value="auto" selected>Auto</option>
                  ${qualityOptions(res).map((q, i, arr) =>
                    `<option value="${q}">${q}p${i === arr.length - 1 ? ' (max)' : ''}</option>`).join('')}
                </select>
              </label>
              <label class="block">
                <span class="mb-1 block text-xs font-semibold text-base-content/70">Speed</span>
                <select id="player-speed" class="select h-11 min-h-11 w-full text-base">
                  ${[0.5, 0.75, 1, 1.25, 1.5, 2].map((v) =>
                    `<option value="${v}" ${v === 1 ? 'selected' : ''}>${v}×</option>`).join('')}
                </select>
              </label>
              <label class="col-span-2 block sm:col-span-1">
                <span class="mb-1 block text-xs font-semibold text-base-content/70">Enhance picture</span>
                <span class="flex h-11 min-h-11 cursor-pointer items-center justify-between rounded-lg border border-base-300 bg-base-100 px-3">
                  <span class="text-sm">Sharpen</span>
                  <input id="player-enhance" type="checkbox" class="toggle toggle-primary" />
                </span>
              </label>
            </div>
          </div>
        </div>
        <div class="card-body min-w-0 gap-4">
          <div class="flex flex-wrap items-start justify-between gap-3">
            <h2 id="result-title" class="card-title min-w-0 text-lg break-all sm:text-xl">${esc(f.name || '—')}</h2>
            <div id="result-badges" class="flex flex-wrap items-center gap-1">${badges.join('')}</div>
          </div>
          <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-base-content/60">
            <span class="inline-flex items-center gap-1"><i data-lucide="user-round" class="size-3.5"></i>${esc(s.author?.username || 'unknown')}</span>
            <span class="inline-flex items-center gap-1"><i data-lucide="globe" class="size-3.5"></i>${esc(s.country || '—')}</span>
            <span class="inline-flex items-center gap-1"><i data-lucide="calendar" class="size-3.5"></i>${esc((s.created_at || '').slice(0, 10) || '—')}</span>
            <span class="inline-flex items-center gap-1"><i data-lucide="timer" class="size-3.5"></i>${esc(res.elapsed_ms ?? '?')} ms</span>
          </div>
          <div class="stats stats-vertical w-full border border-base-300 bg-base-200 sm:stats-horizontal">
            ${stat('Size', f.size_human || fmtBytes(f.size))}
            ${stat('Duration', f.duration_hms || '—')}
            ${stat('Resolution', f.width && f.height ? `${f.width}×${f.height}` : '—')}
            ${stat('Files', String(s.files_total ?? (res.files || []).length))}
          </div>
          <div class="card-actions flex-wrap items-center gap-2">
            <button id="play-btn" class="btn btn-primary btn-sm gap-2">
              <i data-lucide="play" class="size-4"></i> Play stream
            </button>
            ${proxy.download ? `<a id="result-download" href="${esc(proxy.download)}" class="btn btn-secondary btn-sm gap-2"><i data-lucide="download" class="size-4"></i> ${isPreview ? 'Download preview' : 'Download'}</a>` : ''}
            ${res.download_url ? `<a href="${esc(res.download_url)}" class="btn btn-accent btn-sm gap-2"><i data-lucide="zap" class="size-4"></i> Direct file</a>` : ''}
            <button id="save-server" type="button" class="btn btn-outline btn-sm gap-2">
              <i data-lucide="download-cloud" class="size-4"></i> Save to server
            </button>
            <button id="copy-share" type="button" class="btn btn-ghost btn-sm btn-square" title="Copy share link" aria-label="Copy share link">
              <i data-lucide="copy" class="size-4"></i>
            </button>
          </div>
          <p id="quality-note" class="text-xs text-base-content/50">Stream quality served: ${esc(stream.quality_served ?? '—')}p${isPreview ? ` — anonymous TeraBox serves only a ~${esc(Math.round(stream.window_seconds || 30))}s preview. ${sessionActive ? 'Your stored session was not accepted — reconnect it above.' : 'Connect your TeraBox account once (panel above) and the full video plays.'}` : ''}</p>
        </div>
      </div>

      ${res.verify_required ? verifyPanel(res) : ''}

      ${isFolder ? `
      <div class="card card-border min-w-0 overflow-hidden bg-base-100 shadow-sm">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-base-300 px-4 py-3">
          <h3 class="card-title text-base gap-2"><i data-lucide="folder-open" class="size-4 text-warning"></i> Folder contents</h3>
          <span id="folder-count" class="text-xs text-base-content/60"></span>
        </div>
        <div id="folder-crumbs" class="breadcrumbs max-w-full overflow-x-auto px-4 pt-2 text-sm"></div>
        <div id="folder-grid" class="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2 lg:grid-cols-4"></div>
      </div>` : `
      <div class="card card-border min-w-0 overflow-hidden bg-base-100 shadow-sm">
        <div id="explorer">${renderExplorer(res)}</div>
      </div>`}
    </div>`;

  icons();
  wireDlinkPanel(res);
  wireSaveToServer(res);
  $('#copy-share')?.addEventListener('click', () => copy(res.query?.canonical_url || res.query?.input || '', 'Share link copied'));

  const startInline = () => {
    const key = `rev9box-pos:${res.file?.name || res.query?.surl || 'video'}`;
    let saved = 0;
    try { saved = Number(localStorage.getItem(key) || 0); } catch { saved = 0; }
    const win = playableWindow(res);
    const resumeAt = saved > 5 && (!win || saved < win - 5) ? saved : 0;
    currentQuality = Number(stream.quality_served) || null;
    currentPlaylist = proxy.playlist;
    // Play straight away, then resume if there is a saved position.
    play(proxy.playlist, { seekTo: resumeAt, resumeToast: resumeAt > 0 });
    $('#stage-thumb')?.classList.add('hidden');
    $('#stage-overlay')?.classList.add('hidden');
    $('#player-wrap')?.classList.remove('hidden');
  };
  $('#play-btn')?.addEventListener('click', startInline);
  $('#thumb-play')?.addEventListener('click', startInline);
  wirePlayerControls(res);
  if (isFolder) {
    folderUrl = res.query?.canonical_url || res.query?.input || '';
    folderRoot = s.root_dir || '/';
    folderDir = folderRoot;
    folderQuality = Number(stream.quality_served) || 480;
    loadFolder(folderRoot);
  } else {
    const wireExplorer = () => {
      output.querySelectorAll('[data-open-dir]').forEach((row) => {
        row.addEventListener('click', () => {
          $('#explorer').innerHTML = renderExplorer(res, row.dataset.openDir);
          icons(); wireExplorer();
        });
      });
      output.querySelectorAll('[data-dir]').forEach((btn) => {
        btn.addEventListener('click', () => {
          $('#explorer').innerHTML = renderExplorer(res, btn.dataset.dir);
          icons(); wireExplorer();
        });
      });
    };
    wireExplorer();
  }
  output.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function syncQualityUi(served) {
  const sel = $('#player-quality');
  if (sel && served && qualityMode !== 'auto') sel.value = String(served);
  const badge = $('#quality-badge');
  if (badge && served) badge.textContent = qualityMode === 'auto' ? `Auto • ${served}p` : `${served}p`;
  const note = $('#quality-note');
  if (note && served) note.textContent = `Stream quality served: ${served}p`;
  currentQuality = served || currentQuality;
}

function wirePlayerControls(res) {
  const video = $('#player');
  if (!video) return;
  document.querySelectorAll('[data-skip]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const delta = Number(btn.dataset.skip) || 0;
      video.currentTime = clampSeek(video.currentTime + delta, res);
    });
  });
  const key = `rev9box-pos:${res.file?.name || res.query?.surl || 'video'}`;

  $('#player-enhance')?.addEventListener('change', (e) => {
    video.style.filter = e.target.checked ? 'contrast(1.08) saturate(1.15) brightness(1.02)' : '';
    toast(e.target.checked ? 'Enhance on (sharpen filter)' : 'Enhance off');
  });
  $('#player-speed')?.addEventListener('change', (e) => {
    video.playbackRate = Number(e.target.value) || 1;
  });
  video.addEventListener('ratechange', () => {
    const sel = $('#player-speed');
    if (sel && Number(sel.value) !== video.playbackRate) sel.value = String(video.playbackRate);
  });

  async function switchQuality(want, { auto = false } = {}) {
    const link = (lastResult || res).query?.canonical_url;
    if (!link || !want || want === currentQuality) return false;
    const prevQuality = currentQuality;
    const prevPlaylist = currentPlaylist;
    const at = video.currentTime || 0;
    const wasPlaying = !video.paused;
    const sel = $('#player-quality');
    if (sel) sel.disabled = true;
    toast(auto ? `Auto quality: switching to ${want}p…` : `Switching to ${want}p…`);
    try {
      let playlist = null;
      let served = want;
      if (playingFile) {
        // A folder item: re-list its directory at the new quality rather than
        // re-resolving the share, which would load the primary file instead.
        const r = await api(`/api/folder?url=${encodeURIComponent(folderUrl)}&dir=${encodeURIComponent(folderDir)}&quality=${want}`);
        const data = r.data || {};
        const match = (data.files || []).find((x) => String(x.fs_id) === String(playingFile.fs_id));
        if (data.success && match?.proxy?.playlist) {
          playingFile = match;
          folderListing = data;
          playlist = match.proxy.playlist;
        } else {
          toast(data.error?.message || 'quality not available', 'warning');
        }
      } else {
        const r = await api('/api/resolve', {
          method: 'POST',
          body: { url: link, quality: want, dlink: false },
        });
        const data = r.data || {};
        if (data.success && data.proxy?.playlist) {
          lastResult = data;
          served = Number(data.stream?.quality_served) || want;
          playlist = data.proxy.playlist;
        } else {
          toast(data.error?.message || 'quality not available', 'warning');
        }
      }
      if (playlist) {
        currentPlaylist = playlist;
        syncQualityUi(served);
        if (served !== want) toast(`${want}p is not supported for this video — Auto playing ${served}p`, 'warning');
        play(playlist, {
          seekTo: at, autoplay: wasPlaying,
          onFail: () => {
            toast(`Could not load ${served}p — back to ${prevQuality}p`, 'warning');
            currentPlaylist = prevPlaylist;
            syncQualityUi(prevQuality);
            play(prevPlaylist, { seekTo: at, autoplay: wasPlaying });
          },
        });
        return true;
      }
      syncQualityUi(prevQuality);
      return false;
    } catch (err) {
      syncQualityUi(prevQuality);
      toast(`quality switch failed: ${err.message}`, 'error');
      return false;
    } finally {
      if (sel) sel.disabled = false;
      autoCooldownUntil = Date.now() + 30000;
      stablePlayingSince = 0;
    }
  }
  video._switchQuality = switchQuality;

  $('#player-quality')?.addEventListener('change', async (e) => {
    if (e.target.value === 'auto') {
      qualityMode = 'auto';
      syncQualityUi(currentQuality);
      toast('Auto quality on — it will go up or down with your connection');
      return;
    }
    qualityMode = 'manual';
    await switchQuality(Number(e.target.value));
    syncQualityUi(currentQuality);
  });

  // Auto adaptation: stall -> step down; 45s stable + healthy buffer -> step up.
  video.addEventListener('playing', () => { if (!stablePlayingSince) stablePlayingSince = Date.now(); });
  video.addEventListener('waiting', () => { stablePlayingSince = 0; });
  setInterval(async () => {
    if (qualityMode !== 'auto' || video.paused || video.ended) return;
    if (Date.now() < autoCooldownUntil || !stablePlayingSince) return;
    if (Date.now() - stablePlayingSince < 45000) return;
    const opts = qualityOptions(lastResult || res);
    const idx = opts.indexOf(currentQuality);
    const bufferedAhead = video.buffered.length
      ? video.buffered.end(video.buffered.length - 1) - video.currentTime : 0;
    if (idx >= 0 && idx < opts.length - 1 && bufferedAhead > 20) {
      await switchQuality(opts[idx + 1], { auto: true });
    }
  }, 10000);

  video.addEventListener('timeupdate', () => {
    if (video.currentTime > 5 && !video.ended) {
      try { localStorage.setItem(key, String(Math.floor(video.currentTime))); } catch { /* ignore */ }
    }
  });
  video.addEventListener('ended', () => {
    try { localStorage.removeItem(key); } catch { /* ignore */ }
  });

  // Stall watchdog: retry once, then hand back to the caller's fallback.
  const armStall = () => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      if (video.paused || video.ended || video.readyState >= 3) return;
      if (stallRetries < 1 && video.engine) {
        stallRetries += 1;
        toast('Buffering… retrying stream', 'warning');
        try { video.engine.startLoad(); } catch { /* ignore */ }
        armStall();
      } else if (video._onFail) {
        const fail = video._onFail; video._onFail = null; fail();
      } else if (qualityMode === 'auto' && video._switchQuality) {
        const opts = qualityOptions(lastResult);
        const idx = opts.indexOf(currentQuality);
        if (idx > 0) video._switchQuality(opts[idx - 1], { auto: true });
        else toast('Stream is buffering — check your connection', 'warning');
      } else {
        toast('Stream is buffering — check your connection or pick a lower quality', 'warning');
      }
    }, 8000);
  };
  video.addEventListener('waiting', armStall);
  video.addEventListener('stalled', armStall);
  video.addEventListener('playing', () => { clearTimeout(stallTimer); stallRetries = 0; });
}

function play(url, { seekTo = 0, autoplay = true, resumeToast = false, onFail = null } = {}) {
  const video = $('#player');
  if (!video || !url) return;
  video._onFail = onFail;

  const target = clampSeek(seekTo);
  let seeked = false;
  const applySeek = () => {
    if (seeked) return;
    seeked = true;
    const t = clampSeek(target);
    if (t > 1) {
      video.currentTime = t;
      if (resumeToast) {
        video.addEventListener('seeked', () => {
          if (Math.abs(video.currentTime - t) < 3) {
            toast(`Resumed at ${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`);
          }
        }, { once: true });
      }
    }
    if (autoplay) video.play().catch(() => {});
  };
  video.addEventListener('loadedmetadata', applySeek, { once: true });
  video.addEventListener('canplay', applySeek, { once: true });
  video.addEventListener('error', () => {
    if (video._onFail) { const f = video._onFail; video._onFail = null; f(); }
    else toast('Stream error — try again or pick a lower quality', 'error');
  }, { once: true });

  video.removeAttribute('src');
  video.source = { src: url, type: 'application/vnd.apple.mpegurl' };
  if (autoplay && !target) video.play().catch(() => {});
}

/* ───────────────────────── resolve action ───────────────────────── */

let busy = false;

async function resolve(link) {
  if (busy) return;
  if (!link) {
    toast('Paste a TeraBox share link first', 'warning');
    return;
  }
  busy = true;
  const btn = $('#resolve-btn');
  const label = $('#resolve-btn-label');
  btn.classList.add('btn-disabled');
  label.textContent = 'Resolving';

  try {
    const r = await api('/api/resolve', {
      method: 'POST',
      body: {
        url: link,
        quality: Number($('#quality').value),
        recursive: $('#recursive').checked,
        dlink: $('#want-dlink').checked,
      },
    });
    const data = r.data || {};
    if (!data.success) renderError(data, link);
    else {
      renderResult(data);
      if (data.verify_required) {
        toast('TeraBox asked for a browser check (verify_v2) — reconnect your TeraBox account below', 'warning');
      } else if (data.stream?.anonymous_preview) {
        toast('Preview only — connect your TeraBox account below for the full video', 'warning');
      } else if (sessionActive) {
        toast('Signed-in session accepted — full video unlocked');
      }
      // The verdict can flip after a resolve: keep the pill honest.
      refreshSession();
    }
  } catch (err) {
    toast(`request failed: ${err.message}`, 'error');
  } finally {
    busy = false;
    label.textContent = 'Resolve';
    btn.classList.remove('btn-disabled');
  }
}

/* ───────────────────────── batch view ───────────────────────── */

function batchCard(r) {
  const f = r.file || {};
  const s = r.share || {};
  const thumb = r.proxy?.thumbnail || '';
  if (!r.success) {
    return `<div class="card border border-error/40 bg-base-100">
      <div class="card-body flex-row items-start gap-3 p-4">
        <span class="grid size-9 shrink-0 place-items-center rounded-lg bg-error/15 text-error"><i data-lucide="circle-x" class="size-4"></i></span>
        <div class="min-w-0 flex-1">
          <p class="truncate font-mono text-xs text-base-content/60" title="${esc(r.input)}">${esc(r.input)}</p>
          <p class="mt-1 text-sm text-error">${esc(r.error?.message || 'resolve failed')}</p>
        </div>
        <span class="badge badge-error badge-outline badge-sm">${esc(r.status ?? '?')}</span>
      </div>
    </div>`;
  }
  const play = r.stream?.playlist_proxy || r.proxy?.playlist || '';
  return `<div class="card card-hover border border-base-300 bg-base-100">
    <div class="card-body flex-row items-start gap-3 p-4">
      <div class="size-16 shrink-0 overflow-hidden rounded-lg bg-base-300">
        ${thumb ? `<img src="${esc(thumb)}" alt="" class="h-full w-full object-cover" loading="lazy" onerror="this.remove()" />` : ''}
      </div>
      <div class="min-w-0 flex-1">
        <div class="flex items-start gap-2">
          <p class="min-w-0 flex-1 truncate font-semibold text-sm" title="${esc(f.name || r.input)}">${esc(f.name || r.input)}</p>
          <span class="badge badge-success badge-sm shrink-0">ok</span>
        </div>
        <p class="mt-1 truncate text-xs text-base-content/60">${esc(s.author?.username || 'unknown')} · ${esc(f.size_human || '—')}${f.duration_hms ? ` · ${esc(f.duration_hms)}` : ''} · ${esc(s.files_total ?? (r.files || []).length)} files</p>
        <div class="mt-2 flex flex-wrap gap-1.5">
          ${play ? `<button type="button" class="btn btn-primary btn-xs gap-1" data-batch-play="${esc(play)}" data-batch-name="${esc(f.name || '')}"><i data-lucide="play" class="size-3"></i> Play</button>` : ''}
          ${r.proxy?.download ? `<a href="${esc(r.proxy.download)}" class="btn btn-ghost btn-xs gap-1"><i data-lucide="download" class="size-3"></i> Download</a>` : ''}
        </div>
      </div>
    </div>
  </div>`;
}

function wireBatchPlay() {
  $$('[data-batch-play]').forEach((btn) => {
    btn.addEventListener('click', () => {
      // Open the resolve view at our persistent player (built below).
      openLitePlayer(btn.dataset.batchPlay, btn.dataset.batchName || 'video');
    });
  });
}

/** A minimal in-place player for batch results (the resolve view's player is
 *  bound to a result payload, so batch gets its own dialog). */
function openLitePlayer(url, name) {
  let dlg = $('#lite-player');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'lite-player';
    dlg.className = 'modal modal-bottom sm:modal-middle';
    dlg.innerHTML = `<div class="modal-box w-[calc(100vw-1rem)] max-w-3xl p-0">
        <div class="flex items-center justify-between gap-2 border-b border-base-300 px-4 py-2">
          <span id="lite-title" class="truncate text-sm font-semibold"></span>
          <form method="dialog"><button class="btn btn-ghost btn-sm btn-square" aria-label="Close"><i data-lucide="x" class="size-4"></i></button></form>
        </div>
        <video id="lite-video" class="aspect-video w-full bg-black" controls playsinline></video>
      </div>
      <form method="dialog" class="modal-backdrop"><button>close</button></form>`;
    document.body.appendChild(dlg);
    dlg.addEventListener('close', () => { const v = $('#lite-video'); v.pause(); v.removeAttribute('src'); v.load(); });
  }
  $('#lite-title').textContent = name || 'Batch stream';
  const v = $('#lite-video');
  v.src = url;
  v.play().catch(() => {});
  dlg.showModal();
  icons();
}

async function runBatch(event) {
  event.preventDefault();
  const urls = $('#batch-input').value.split(/\n+/).map((s) => s.trim()).filter(Boolean);
  if (!urls.length) { toast('Paste at least one share link', 'warning'); return; }
  if (urls.length > 50) { toast('Only the first 50 links will be resolved', 'warning'); }
  const btn = $('#batch-run');
  const label = $('#batch-run-label');
  const status = $('#batch-status');
  const results = $('#batch-results');
  btn.classList.add('btn-disabled');
  label.textContent = `Resolving ${Math.min(urls.length, 50)}…`;
  if (status) status.textContent = `Working through ${Math.min(urls.length, 50)} links…`;
  results.innerHTML = Array.from({ length: Math.min(urls.length, 50) }, (_, i) => `
    <div class="card border border-base-300 bg-base-100"><div class="card-body flex-row items-center gap-3 p-4">
      <span class="loading loading-spinner loading-sm text-primary"></span>
      <span class="truncate font-mono text-xs text-base-content/60">${esc(urls[i])}</span>
    </div></div>`).join('');
  try {
    const r = await api('/api/batch', {
      method: 'POST',
      body: {
        urls: urls.slice(0, 50),
        quality: Number($('#batch-quality').value),
        recursive: $('#batch-recursive').checked,
        dlink: $('#batch-dlink').checked,
      },
    });
    const data = r.data || {};
    if (!data.success) {
      if (status) status.textContent = data.error?.message || 'batch failed';
      toast(data.error?.message || 'batch failed', 'error');
      results.innerHTML = '';
      return;
    }
    if (status) status.textContent = `${data.ok ?? 0} resolved, ${data.failed ?? 0} failed — of ${data.count ?? 0}.`;
    results.innerHTML = (data.results || []).map(batchCard).join('');
    wireBatchPlay();
    icons();
    refreshLibraryBadge();
  } catch (err) {
    if (status) status.textContent = err.message;
    toast(`batch failed: ${err.message}`, 'error');
  } finally {
    btn.classList.remove('btn-disabled');
    label.textContent = 'Resolve all';
  }
}

/* ───────────────────────── library view ───────────────────────── */

let libraryPage = 1;
let libraryQuery = '';

async function loadLibrary() {
  const grid = $('#library-grid');
  if (!grid) return;
  grid.innerHTML = Array.from({ length: 3 }, () => `
    <div class="card border border-base-300 bg-base-100"><div class="card-body gap-3 p-4">
      <div class="thumb-skel aspect-video w-full rounded-box"></div>
      <div class="thumb-skel h-4 w-3/4 rounded"></div>
      <div class="thumb-skel h-3 w-1/2 rounded"></div>
    </div></div>`).join('');
  try {
    const r = await api(`/api/library?limit=24&page=${libraryPage}${libraryQuery ? `&q=${encodeURIComponent(libraryQuery)}` : ''}`);
    const data = r.data || {};
    const items = data.items || [];
    const count = $('#library-count');
    if (count) count.textContent = data.total ? `${data.total} record${data.total === 1 ? '' : 's'} · page ${data.page}/${data.pages}` : '';
    refreshLibraryBadge(data.total || 0);
    if (!items.length) {
      grid.innerHTML = `<div class="col-span-full rounded-box border border-dashed border-base-300 p-10 text-center text-sm text-base-content/50">
        ${libraryQuery ? 'No records match that search.' : 'Nothing here yet. Resolve a link and it shows up automatically.'}
      </div>`;
      return;
    }
    grid.innerHTML = items.map((it) => `
      <div class="card card-hover overflow-hidden border border-base-300 bg-base-100">
        <figure class="relative aspect-video w-full bg-base-300">
          ${it.thumbnail ? `<img src="${esc(it.thumbnail)}" alt="" class="h-full w-full object-cover" loading="lazy" onerror="this.remove()" />` : ''}
          <span class="absolute left-2 top-2 badge badge-sm badge-neutral badge-soft">${esc(it.category_name || 'file')}</span>
          ${it.duration_hms ? `<span class="absolute bottom-2 right-2 badge badge-sm badge-neutral">${esc(it.duration_hms)}</span>` : ''}
        </figure>
        <div class="card-body gap-2 p-4">
          <p class="line-clamp-2 min-h-[2.5rem] text-sm font-semibold" title="${esc(it.name || '')}">${esc(it.name || it.surl)}</p>
          <p class="truncate text-xs text-base-content/60">${esc(it.author || 'unknown')} · ${esc(it.total_size_human || '—')} · ${esc(it.files_total ?? 0)} files</p>
          <p class="text-[11px] text-base-content/40">${esc((it.resolved_at || '').replace('T', ' ').slice(0, 16))}</p>
          <div class="card-actions mt-1 flex-wrap gap-1">
            <button type="button" class="btn btn-primary btn-xs gap-1" data-lib-open="${esc(it.canonical_url || '')}"><i data-lucide="search" class="size-3"></i> Resolve again</button>
            <button type="button" class="btn btn-ghost btn-xs btn-square" title="Copy share link" data-lib-copy="${esc(it.canonical_url || '')}"><i data-lucide="copy" class="size-3"></i></button>
            <button type="button" class="btn btn-ghost btn-xs btn-square text-error" title="Forget" data-lib-del="${esc(it.surl)}"><i data-lucide="trash-2" class="size-3"></i></button>
          </div>
        </div>
      </div>`).join('');
    wireLibrary(items);
    icons();
  } catch (err) {
    grid.innerHTML = `<div class="col-span-full alert alert-error">${esc(err.message)}</div>`;
  }
}

function wireLibrary() {
  $$('[data-lib-open]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const url = btn.dataset.libOpen;
      if (!url) return;
      $('#link').value = url;
      showView('resolve', { scroll: true });
      resolve(url);
    });
  });
  $$('[data-lib-copy]').forEach((btn) => {
    btn.addEventListener('click', () => copy(btn.dataset.libCopy, 'Share link copied'));
  });
  $$('[data-lib-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/library/${encodeURIComponent(btn.dataset.libDel)}`, { method: 'DELETE' });
      loadLibrary();
    });
  });
}

async function refreshLibraryBadge(total = null) {
  const badge = $('#library-badge');
  if (!badge) return;
  let n = total;
  if (n === null) {
    try {
      const r = await api('/api/library?limit=1');
      n = r.data?.total || 0;
    } catch { return; }
  }
  if (n > 0) { badge.textContent = String(n > 99 ? '99+' : n); badge.classList.remove('hidden'); }
  else badge.classList.add('hidden');
}

/* ───────────────────────── downloads view ───────────────────────── */

const JOB_TONE = {
  queued: 'badge-ghost', resolving: 'badge-info', downloading: 'badge-primary',
  done: 'badge-success', error: 'badge-error', cancelled: 'badge-warning', paused: 'badge-warning',
};
const JOB_ICON = {
  queued: 'clock', resolving: 'search', downloading: 'download-cloud',
  done: 'check', error: 'circle-x', cancelled: 'ban', paused: 'pause',
};

function jobCard(j) {
  const p = j.progress || {};
  const pct = Number(p.pct) || (p.total ? Math.min(100, Math.round((p.bytes / p.total) * 1000) / 10) : 0);
  const active = ['queued', 'resolving', 'downloading'].includes(j.status);
  return `<div class="card border border-base-300 bg-base-100" data-job="${esc(j.id)}">
    <div class="card-body gap-3 p-4">
      <div class="flex flex-wrap items-start justify-between gap-2">
        <div class="min-w-0 flex-1">
          <p class="truncate text-sm font-semibold" title="${esc(j.name)}">${esc(j.name)}</p>
          <p class="mt-0.5 text-xs text-base-content/50">
            ${esc(fmtBytes(p.bytes || 0))}${p.total ? ` / ${esc(fmtBytes(p.total))}` : ''}
            ${p.segments_total ? ` · ${esc(p.segments)}/${esc(p.segments_total)} segments` : ''}
            ${j.container === 'mpegts' ? ' · MPEG-TS stream' : ''}
          </p>
        </div>
        <span class="badge badge-sm gap-1 ${JOB_TONE[j.status] || 'badge-ghost'}">
          <i data-lucide="${JOB_ICON[j.status] || 'circle'}" class="size-3"></i>${esc(j.status)}
        </span>
      </div>
      ${j.status === 'downloading' || j.status === 'resolving' || (j.status === 'queued') ? `
        <progress class="progress progress-primary w-full" value="${pct}" max="100"></progress>` : ''}
      ${j.error ? `<p class="rounded-box bg-error/10 px-3 py-2 text-xs text-error">${esc(j.error)}</p>` : ''}
      <div class="flex flex-wrap items-center gap-1.5">
        ${j.status === 'done' && j.file ? `<a href="${esc(j.file)}" class="btn btn-success btn-xs gap-1"><i data-lucide="download" class="size-3"></i> Download file</a>` : ''}
        ${active ? `<button type="button" class="btn btn-ghost btn-xs gap-1" data-job-cancel="${esc(j.id)}"><i data-lucide="ban" class="size-3"></i> Cancel</button>` : ''}
        ${['error', 'cancelled', 'paused'].includes(j.status) ? `<button type="button" class="btn btn-primary btn-xs gap-1" data-job-resume="${esc(j.id)}"><i data-lucide="rotate-cw" class="size-3"></i> Resume</button>` : ''}
        ${!active ? `<button type="button" class="btn btn-ghost btn-xs btn-square text-error" title="Remove" data-job-del="${esc(j.id)}"><i data-lucide="trash-2" class="size-3"></i></button>` : ''}
        <span class="ml-auto text-[11px] text-base-content/40">${esc((j.created_at || '').replace('T', ' ').slice(5, 16))}</span>
      </div>
    </div>
  </div>`;
}

async function loadDownloads() {
  const list = $('#downloads-list');
  if (!list) return;
  try {
    const r = await api('/api/downloads');
    const data = r.data || {};
    if (r.status === 501) {
      $('#downloads-note')?.classList.remove('hidden');
      list.innerHTML = '';
      return;
    }
    const jobs = data.jobs || [];
    const count = $('#downloads-count');
    if (count) count.textContent = `${jobs.length} job${jobs.length === 1 ? '' : 's'}${data.active ? ` · ${data.active} active` : ''}`;
    refreshDownloadBadge(jobs);
    list.innerHTML = jobs.length
      ? jobs.map(jobCard).join('')
      : `<div class="rounded-box border border-dashed border-base-300 p-10 text-center text-sm text-base-content/50">
           No download jobs yet. Resolve a link and press <b>Save to server</b>.
         </div>`;
    wireDownloads();
    icons();
  } catch (err) {
    list.innerHTML = `<div class="alert alert-error">${esc(err.message)}</div>`;
  }
}

function wireDownloads() {
  $$('[data-job-cancel]').forEach((b) => b.addEventListener('click', async () => {
    await api(`/api/downloads/${b.dataset.jobCancel}/cancel`, { method: 'POST', body: {} });
    loadDownloads();
  }));
  $$('[data-job-resume]').forEach((b) => b.addEventListener('click', async () => {
    await api(`/api/downloads/${b.dataset.jobResume}/resume`, { method: 'POST', body: {} });
    loadDownloads();
  }));
  $$('[data-job-del]').forEach((b) => b.addEventListener('click', async () => {
    await api(`/api/downloads/${b.dataset.jobDel}`, { method: 'DELETE' });
    loadDownloads();
  }));
}

function refreshDownloadBadge(jobs = null) {
  const badge = $('#downloads-badge');
  if (!badge) return;
  let active;
  if (jobs) active = jobs.filter((j) => ['queued', 'resolving', 'downloading'].includes(j.status)).length;
  else {
    api('/api/downloads').then((r) => {
      const list = (r.data?.jobs || []).filter((j) => ['queued', 'resolving', 'downloading'].includes(j.status));
      if (list.length) { badge.textContent = String(list.length); badge.classList.remove('hidden'); }
      else badge.classList.add('hidden');
    }).catch(() => {});
    return;
  }
  if (active > 0) { badge.textContent = String(active); badge.classList.remove('hidden'); }
  else badge.classList.add('hidden');
}

/* ───────────────────────── API view ───────────────────────── */

let apiEndpoints = [];

async function loadApiEndpoints() {
  const box = $('#api-endpoints');
  if (!box) return;
  try {
    const r = await api('/api');
    const endpoints = r.data?.endpoints || [];
    apiEndpoints = endpoints;
    box.innerHTML = endpoints.map((e) => `
      <button type="button" class="btn btn-ghost h-auto w-full justify-start gap-2 rounded-lg px-2 py-2 text-left font-normal"
              data-endpoint="${esc(e.path.split('?')[0])}" data-method="${esc(e.method)}">
        <span class="badge badge-xs ${e.method === 'POST' ? 'badge-info' : e.method === 'DELETE' ? 'badge-error' : 'badge-success'} shrink-0 font-mono">${esc(e.method)}</span>
        <span class="min-w-0 flex-1 truncate font-mono text-[11px]">${esc(e.path)}</span>
      </button>`).join('');
    $$('[data-endpoint]', box).forEach((b) => b.addEventListener('click', () => {
      const path = b.dataset.endpoint;
      $('#api-method').value = b.dataset.method;
      $('#api-path').value = path;
      if (path.startsWith('/api/batch')) {
        $('#api-body').value = '{"urls":["https://terabox.com/s/XXXXXXXXXXXXXX"],"quality":480}';
      } else if (path === '/api/resolve') {
        $('#api-body').value = '{"url":"https://terabox.com/s/XXXXXXXXXXXXXX","quality":480}';
      } else if (path === '/api/fetch') {
        $('#api-body').value = '{"url":"https://d.terabox.com/file/…","filename":"movie.mkv"}';
      } else if (path === '/api/session' && b.dataset.method === 'POST') {
        $('#api-body').value = '{"cookie":"ndus=…"}';
      } else if (path === '/api/downloads') {
        $('#api-body').value = '{"url":"https://terabox.com/s/XXXXXXXXXXXXXX"}';
      } else if (path === '/api/library' && b.dataset.method === 'DELETE') {
        $('#api-body').value = '';
      } else {
        $('#api-body').value = '';
      }
    }));
  } catch (err) {
    box.innerHTML = `<p class="text-error">${esc(err.message)}</p>`;
  }
}

async function sendApi() {
  const method = $('#api-method').value;
  let path = $('#api-path').value.trim() || '/api/health';
  if (!path.startsWith('/')) path = '/' + path;
  const body = $('#api-body').value.trim();
  const out = $('#api-response');
  const statusEl = $('#api-status');
  const timeEl = $('#api-time');
  out.textContent = 'Sending…';
  const started = performance.now();
  try {
    const init = { method, headers: {} };
    if (method === 'POST' || method === 'PATCH') {
      init.headers['content-type'] = 'application/json';
      init.body = body || '{}';
    }
    const r = await fetch(path, init);
    const ms = Math.round(performance.now() - started);
    const text = await r.text();
    statusEl.textContent = `${r.status} ${r.statusText || ''}`.trim();
    statusEl.className = `badge badge-sm ${r.ok ? 'badge-success' : 'badge-error'}`;
    if (timeEl) timeEl.textContent = `${ms} ms · ${(text.length / 1024).toFixed(1)} KB`;
    try {
      out.textContent = JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      out.textContent = text.slice(0, 200000);
    }
  } catch (err) {
    statusEl.textContent = 'failed';
    statusEl.className = 'badge badge-sm badge-error';
    out.textContent = String(err.message || err);
  }
}

/* ───────────────────────── init ───────────────────────── */

function showSessionState() {
  return refreshSession();
}

document.addEventListener('DOMContentLoaded', () => {
  icons();

  // resolve form
  $('#resolve-form').addEventListener('submit', (event) => {
    event.preventDefault();
    resolve($('#link').value.trim());
  });

  // batch form
  $('#batch-form')?.addEventListener('submit', runBatch);

  // library
  let searchTimer = null;
  $('#library-search')?.addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { libraryQuery = e.target.value.trim(); libraryPage = 1; loadLibrary(); }, 250);
  });
  $('#library-refresh')?.addEventListener('click', loadLibrary);
  $('#library-clear')?.addEventListener('click', async () => {
    await api('/api/library', { method: 'DELETE' });
    loadLibrary();
    toast('Library cleared');
  });

  // downloads
  $('#downloads-refresh')?.addEventListener('click', loadDownloads);

  // api console
  $('#api-send')?.addEventListener('click', sendApi);
  $('#api-path')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendApi(); });
  $('#api-copy')?.addEventListener('click', () => copy($('#api-response').textContent || '', 'Response copied'));
  loadApiEndpoints();

  // one-time TeraBox connect (stored on the server, not in this browser)
  forgetLegacyCookie();
  $('#connect-btn')?.addEventListener('click', connectSession);
  $('#ndus')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); connectSession(); }
  });
  $('#ndus-forget')?.addEventListener('click', async () => {
    let r = await api('/api/session', { method: 'DELETE', headers: adminHeaders() });
    if (r.status === 401) {
      const token = askAdminToken();
      if (token) r = await api('/api/session', { method: 'DELETE', headers: adminHeaders() });
    }
    const data = r.data;
    paintSessionUi(data?.session || { configured: false });
    const input = $('#ndus');
    if (input) input.value = '';
    toast('Disconnected — the stored TeraBox session was removed', 'success');
  });

  $('#theme-toggle')?.addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'light' ? 'night' : 'light';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem('rev9box-theme', next); } catch { /* ignore */ }
    toast(next === 'light' ? 'Light mode on' : 'Dark mode on');
  });

  window.addEventListener('hashchange', routeFromHash);
  routeFromHash();
  showSessionState();
  refreshLibraryBadge();
  refreshDownloadBadge();

  // Poll the downloads view while it is open and jobs are active.
  setInterval(() => {
    if ($('#view-downloads')?.classList.contains('active')) loadDownloads();
  }, 4000);
});
icons();
