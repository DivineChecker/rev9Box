# rev9Box

<p align="center">
  <img src="public/favicon.svg" width="72" height="72" alt="rev9Box" />
</p>

<p align="center">
  Free <b>TeraBox link resolver, Video.js Neutral video player and fast downloader</b> — paste any share link
  to stream it, browse files and folders, and download fast. Works in India, every mirror domain.
</p>

<p align="center">
  <a href="https://github.com/DivineChecker/rev9Box/stargazers"><img alt="stars" src="https://img.shields.io/github/stars/DivineChecker/rev9Box?style=flat-square" /></a>
  <a href="https://github.com/DivineChecker/rev9Box/blob/main/LICENSE"><img alt="license" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" /></a>
  <img alt="node" src="https://img.shields.io/badge/node-%3E%3D18.17-339933?style=flat-square" />
  <img alt="deps" src="https://img.shields.io/badge/runtime%20deps-0-success?style=flat-square" />
  <img alt="ui" src="https://img.shields.io/badge/UI-DaisyUI%20%2B%20Lexend-6419e6?style=flat-square" />
</p>

<p align="center">
  <a href="#-quick-start">Quick start</a> ·
  <a href="#-api">API</a> ·
  <a href="#-how-it-works">How it works</a> ·
  <a href="#-deploy">Deploy</a> ·
  <a href="#-disclaimer">Disclaimer</a>
</p>

<p align="center">
  🌐 <b>Live:</b> <a href="http://185.249.196.31:3000">185.249.196.31:3000</a> ·
  ⭐ <a href="https://github.com/DivineChecker/rev9Box">Star on GitHub</a> ·
  ✈️ <a href="https://xkaiiddo.t.me">Telegram</a>
</p>

**Keywords:** terabox downloader, terabox link resolver, terabox video player, terabox direct download, terasharefile downloader, nephobox downloader, 1024tera downloader, terabox india, terabox stream online, hls proxy, m3u8 player, videojs player, file explorer, terabox api, free terabox downloader, daisyui, tailwindcss, lucide icons, vercel, open source

---

## ⚠️ Read this first — disclaimer

> **rev9Box is built for education, research and interoperability testing.**
>
> It exists to study how a public file-sharing front end signs and serves its own
> streams, and to demonstrate a clean API design around that surface. **Use it only
> on shares you own, or that were shared with you publicly on purpose.**
>
> Do **not** use this project to:
> - redistribute copyrighted material you do not own,
> - bypass paywalls, private shares, or access controls,
> - scrape or hammer a provider's infrastructure.
>
> There is **no warranty** of any kind. You are responsible for what you resolve,
> stream or download. rev9Box is **not affiliated with, endorsed by, or connected
> to** TeraBox, Flextech, or any mirror domain. All trademarks belong to their
> owners. If you are a rights holder and want a feature removed, open an issue.

---

## ✨ What you get

| | Feature |
|---|---|
| 🔗 | **Every known mirror** — `terabox.com`, `.app`, `.net`, `.fun`, `.space`, `1024tera.com`, `1024terabox.com`, `teraboxshare.com`, `teraboxurl.com`, `teraboxlink.com`, `terasharelink.com`, `dumbox.com`, `4funbox.com`, `mirrobox.com`, `freeterabox.com`, `terasharefile.com`, `terafileshare.com`, `nephobox.com`, `teraboxapp.com`, `momerybox.com`, `tibibox.com` + more |
| 🧾 | **Full metadata** — author, avatar, country, share age, name, MD5, size, duration, resolution, 4 thumbnails |
| 📁 | **Files *and* folders** — single files read from the page state; folder shares (including a folder that holds exactly one file) walk `/share/list`, optionally recursive |
| 🎬 | **Working HLS stream** — re-signed and rewritten server-side, so it never dies with `400141` |
| ⬇️ | **Download endpoint** — streams media to the browser with `Content-Disposition: attachment` |
| 📥 | **Server download queue** — resumable job queue that writes to disk and serves the file back |
| 🧺 | **Batch resolve** — up to 50 links in one request, per-link results, bounded concurrency |
| 📚 | **Library** — every resolve kept as a compact, searchable record |
| 🧾 | **OpenAPI 3.1** — `/api/openapi.json` plus a built-in API console |
| 🔑 | **Connect once, full video everywhere** — a server-held TeraBox session (sealed at rest) unlocks the full playlist, 720p/1080p/4K and the real `dlink` for every URL |
| 🧪 | **86 offline tests**, zero network |
| 📦 | **Zero runtime dependencies** — plain Node, `fetch` + `node:crypto` |
| 🎨 | **DaisyUI + Lexend + Lucide** landing page with live player and API docs |
| ☁️ | **Deploy anywhere** — local, Docker, Vercel, Netlify, Render, Fly, Railway |

---

## 🚀 Quick start

Requires **Node 18.17+** (Node 20/22/24 recommended). No `npm install` needed — the
app has no runtime dependencies.

```bash
git clone https://github.com/DivineChecker/rev9Box.git
cd rev9Box
npm start
```

You get:

```
  rev9Box is live
  local    -> http://localhost:3000
  api      -> http://localhost:3000/api
  docs     -> http://localhost:3000/#api
```

Open <http://localhost:3000>, paste a share link, hit **Resolve**.

Change the port:

```bash
PORT=8080 npm start
```

### Docker

```bash
docker build -t rev9box .
docker run -p 3000:3000 rev9box
```

### First API call

```bash
curl -s http://localhost:3000/api/resolve \
  --get --data-urlencode "url=https://terabox.com/s/XXXXXXXXXXXXXX" | jq
```

---

## 🔗 Supported links

Every shape below is accepted — swap `XXXXXXXXXXXXXX` for your own share token:

```text
https://terabox.com/s/XXXXXXXXXXXXXX
https://www.terabox.app/s/XXXXXXXXXXXXXX
https://teraboxshare.com/s/XXXXXXXXXXXXXX
https://teraboxurl.com/s/XXXXXXXXXXXXXX
https://teraboxlink.com/s/XXXXXXXXXXXXXX
https://1024terabox.com/s/XXXXXXXXXXXXXX
https://1024tera.com/s/XXXXXXXXXXXXXX
https://www.terabox.com/sharing/link?surl=XXXXXXXXXXXXXX
https://www.1024tera.com/wap/share/filelist?surl=XXXXXXXXXXXXXX
XXXXXXXXXXXXXX          # bare token, with or without the leading 1
```

| Input form | Parsed? |
|---|---|
| `/s/<token>` on any known domain | ✅ |
| `?surl=<token>` / `?shorturl=` / `?s=` | ✅ |
| `/sharing/link?surl=`, `/wap/share/filelist?surl=` | ✅ |
| bare token, with or without the leading `1` | ✅ |
| folder shares (multi-file) | ✅ lists the whole folder |
| deleted / expired share | `404` + `errno 460030` |

> The `/s/` token normally carries a leading `1`; rev9Box tries **both** forms and
> keeps whichever the backend accepts. That single check is what turns a
> `460030 "dragdrop"` into a working resolver.
>
> A share with **one entry** can still be a *folder* that holds that one file.
> v1.1 detects that and walks `/share/list` instead of reporting an empty result. Note
> that `/share/list` wants the **raw surl** (no leading `1`) — the prefixed form answers
> `errno 105` on many shares.
>
> **Captcha-gated listing:** some egress IPs get `errno 460030 "dragdrop"` from
> `/share/list` for every folder, signed in or not (reputation-based risk control).
> rev9Box then falls back to the mobile share page, whose server-rendered state
> (`window.__INITIAL_STATE__`, `wap/share/filelist?surl=<surl>&path=<dir>`) lists the
> whole directory inline — no captcha, no pagination. If even that fails, the API
> reports a captcha, never a deleted share.

---

## 🧠 How it works

No HTML scraping, no guessing. The flow is replayed from the live share bundle
(`fe-v5-web-share`) and verified against the API:

| Step | Call | Notes |
|---|---|---|
| metadata | SSR `window.__INITIAL_STATE__.pinia.share.shareInfo` | `/api/shorturlinfo` is **dead** — it answers `460030 "dragdrop"` |
| jsToken | `fn("<192 hex>")` in the page | needed by `/share/streaming` and `/share/mediameta` |
| folder list | `GET /share/list?shorturl=1<surl>&dir=/&root=1&page=1&num=100` | single-file shares skip it; when `/share/list` is captcha-gated (see below) the wap fallback takes over |
| video meta | `GET /share/mediameta?uk=&shareid=&fid=&timestamp=&jsToken=` | duration, width, height, real MD5 |
| stream | `GET /share/streaming?...&sign=<HMAC>` | `sign = HMAC-SHA1(key, "0"+"dubox"+browserid+timestamp)` |
| direct link | `GET /share/download?shareid=&sign=<ssr>&fid_list=[...]` | returns `dlink` (gated, see below) |

### Why the raw stream URL breaks (`400141 need verify`)

`/share/streaming` URLs are **bound to the session** that requested them: the
signature is `HMAC-SHA1(browserid + timestamp)`, and the backend expects the
matching `browserid` cookie plus a fresh timestamp. Copy that URL into another
browser, a different IP, or a later minute and the backend can answer:

```json
{ "errno": 400141, "errmsg": "need verify" }
```

rev9Box fixes this by **never handing out a raw streaming URL**. It mints its own
token and serves:

- `GET /api/playlist.m3u8?t=<token>` — resolves a fresh signed URL, fetches the
  playlist, and rewrites **every segment** to `/api/segment?u=…`
- `GET /api/segment?u=…` — streams the bytes with the correct `Referer`
- `GET /api/download?t=<token>` — pipes the media as an attachment

Same thing for 720p: if the requested quality answers `errno 130`, the resolver
falls back to 480p, then 360p, and reports `stream.quality_served`.

---

## 📡 API

Base URL: `http://localhost:3000` locally, or your deployment origin.

| Method | Endpoint | Returns |
|---|---|---|
| `GET` | `/api` | endpoint index, version, notes |
| `GET` | `/api/health` | liveness, uptime, cache size |
| `POST` | `/api/resolve` | full resolution JSON |
| `GET` | `/api/resolve?url=…&quality=480` | same, for curl |
| `GET` | `/api/playlist.m3u8?t=…` | HLS playlist, segments rewritten |
| `GET` | `/api/segment?u=…` | one media segment (bytes) |
| `GET` | `/api/thumbnail?u=…` | poster image proxy (allowlisted hosts) |
| `GET` | `/api/download?t=…` | attachment stream |
| `POST` | `/api/fetch` | wrap a link you copied into a signed proxy |
| `GET` | `/api/formats` | quality map + anonymous limits |
| `POST` | `/api/batch` | resolve up to 50 links in one request |
| `GET` | `/api/library` | resolved-link history (search, paginate) |
| `GET`/`POST` | `/api/downloads` | background download queue (local/server only) |
| `GET` | `/api/openapi.json` | OpenAPI 3.1 document |

CORS is same-origin by default (`CORS_ORIGIN` to allow others), and `OPTIONS` is answered.

### `POST /api/batch` — many links at once

```bash
curl -s http://localhost:3000/api/batch \
  -H 'content-type: application/json' \
  -d '{"urls":["https://terabox.com/s/XXXX","https://terasharefile.com/s/YYYY"],"quality":480}' | jq .ok
```

Returns `{ success, count, ok, failed, results: [...] }` — one entry per input, in order.
A dead link is `{ success:false, error }` in its own slot and never fails the batch.
Links are resolved 3 at a time (`BATCH_CONCURRENCY`).

### `GET /api/library` — history

Every successful resolve is recorded as a compact summary (no cookie, no stream
token) keyed by `surl`. `?q=` searches name/author/surl, `?limit=` (default 30) and
`?page=` paginate. `GET/DELETE /api/library/:surl` reads or forgets one record,
`DELETE /api/library` clears everything. Stored in `data/history.json` (or `DATA_DIR`).

### `/api/downloads` — server-side queue

A disk-backed, resumable download queue — only meaningful on a long-lived server
(not Vercel/Netlify, which answer `501` honestly).

| Call | Does |
|---|---|
| `POST /api/downloads` `{ url, fs_id?, name?, quality? }` | queue a download (`201`) |
| `GET /api/downloads` | list jobs + active count |
| `GET /api/downloads/:id` | one job |
| `POST /api/downloads/:id/cancel` | cancel |
| `POST /api/downloads/:id/resume` | resume from the `.part` file |
| `GET /api/downloads/:id/file` | serve the finished file |
| `DELETE /api/downloads/:id` | remove job + files |

With a signed-in cookie the queue streams the original `dlink` with `Range`;
without one it assembles HLS segments, skipping ones already on disk. Cookies are
sealed with AES-256-GCM before they touch `state.json`. Files live under
`data/downloads/<id>/` (`DOWNLOAD_DIR` to change), 2 at a time (`DOWNLOAD_CONCURRENCY`).

### `POST /api/resolve`

```json
{
  "url": "https://terabox.com/s/XXXXXXXXXXXXXX",
  "quality": 480,
  "recursive": false,
  "dlink": true,
  "cookie": "optional ndus value"
}
```

```bash
curl -s https://your-app.vercel.app/api/resolve \
  -H 'content-type: application/json' \
  -d '{"url":"https://terabox.com/s/XXXX…","quality":480}' | jq .file.name
```

### Response

```json
{
  "status": 200,
  "success": true,
  "query":  { "input": "...", "canonical_url": "...", "surl": "...", "share_id": "..." },
  "share":  {
    "share_id": "1000000001", "uk": "0000000000001",
    "author": { "username": "DE***O", "uk": "0000000000001", "avatar": "..." },
    "country": "IN", "region": "jp",
    "created_at": "2026-01-04T10:08:00Z", "expires_in_days": 0,
    "files_total": 1, "total_size": 732854110, "total_size_human": "698.9 MB"
  },
  "file": {
    "name": "demo-clip.mp4",
    "path": "/2026-01-04 18-08/demo-clip.mp4",
    "fs_id": "100000000000001", "is_dir": false,
    "size": 732854110, "size_human": "698.9 MB",
    "md5": "0123456789abcdef0123456789abcdef",
    "category": 1, "category_name": "video",
    "created_at": "...", "modified_at": "...",
    "duration": 3483, "duration_hms": "58:03",
    "width": 1280, "height": 720,
    "thumbnail": "https://data.terabox.com/thumbnail/...",
    "thumbnails": { "icon": "...", "url1": "...", "url2": "...", "url3": "..." },
    "stream_url": "https://www.terabox.com/share/streaming?...",
    "stream_quality": 480,
    "download_url": null
  },
  "files": [],
  "play_url": "https://www.terabox.com/share/streaming?...",
  "stream": {
    "quality_requested": 480,
    "quality_served": 480,
    "playlist_url": "https://www.terabox.com/share/streaming?...",
    "playlist_proxy": "https://your-app/api/playlist.m3u8?t=...",
    "download_proxy": "https://your-app/api/download?t=...",
    "window_seconds": 30,
    "segment_count": 3,
    "ended": true,
    "anonymous_preview": true
  },
  "proxy": {
    "playlist": "https://your-app/api/playlist.m3u8?t=...",
    "download": "https://your-app/api/download?t=...",
    "resolve": "https://your-app/api/resolve?url=..."
  },
  "download_url": null,
  "download_error": { "errno": 400310, "errmsg": "need verify_v2", "status": 403, "reason": "captcha verification required (verify_v2)" },
  "verify_required": true,
  "dlink_attempts": [ { "host": "https://www.terabox.com", "errno": 400310 } ],
  "captcha": { "image_url": "https://terabox.com/genimage?...", "vcode_str": "..." },
  "server_time": "...",
  "elapsed_ms": 4154
}
```

### Status codes

| `status` | Meaning | Typical `errno` |
|---|---|---|
| `200` | resolved | `0` |
| `400` | bad link / bad quality / bad token | — |
| `403` | gated (captcha, quality, permission) | `400310`, `400141`, `130`, `118` |
| `404` | share deleted, expired or unknown | `460030`, `105`, `140` |
| `502` | upstream/network failure | `-1` |

### `POST /api/fetch` — proxy a link you already have

TeraBox's `verify_v2` check belongs to a browser. This server will not solve it
for you, but once **you** pass it and copy the resulting file URL, this endpoint
wraps that URL in a signed token and streams it back with `Range` support:

```bash
curl -s http://localhost:3000/api/fetch \
  -H 'content-type: application/json' \
  -d '{"url":"https://d.terabox.com/file/…","filename":"movie.mkv"}'
# -> { "success": true, "download": "http://localhost:3000/api/download?t=…", "expires_in": 3600 }
```

Only `https` URLs on TeraBox/Dubox hosts are accepted (no other domains, no raw
IPs), the token expires with `TOKEN_TTL_S`, and the proxy forwards `Range` so a
multi-GB download resumes instead of restarting. The UI exposes the same flow as
a **verify_v2** panel whenever `/api/resolve` reports `verify_required: true`.

### Playing the stream

```html
<script src="https://cdn.jsdelivr.net/npm/hls.js@1"></script>
<video id="v" controls playsinline></video>
<script>
  const { proxy } = await fetch('/api/resolve', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: shareLink })
  }).then(r => r.json());

  const v = document.getElementById('v');
  if (Hls.isSupported()) {
    new Hls().loadSource(proxy.playlist);
    // attachMedia then play
  } else {
    v.src = proxy.playlist; // Safari plays HLS natively
  }
</script>
```

---

## 🚧 Limits you should know about

These are backend facts, not bugs. They are reported honestly in the JSON.

| Gate | What happens | Fix |
|---|---|---|
| **Direct `dlink`** | `/share/download` answers `errno 400310 "need verify_v2"` — a captcha gate owned by TeraBox | Pass a signed-in `ndus` cookie, or solve the check in your browser once and paste the link into `/api/fetch` (proxied, resumable) |
| **720p / 1080p / 4K** | `M3U8_AUTO_*` answers `errno 130` for anonymous sessions | Signed-in cookie |
| **Playlist window** | Anonymous sessions get **one ~30 s window** (`#EXT-X-ENDLIST` after 2–4 segments) | A signed-in session: **connect once** in the UI (`POST /api/session`, stored sealed on the host) or set `NDUS` — then every URL plays in full |
| **`/api/shorturlinfo`** | Dead endpoint, answers `460030 "dragdrop"` | Not used — SSR state is read instead |
| **Serverless `/api/download`** | Vercel/Netlify cap function runtime (10–60 s) | Self-host or Docker for full-length downloads |

### Unlocking the direct link

```bash
# local CLI (see the companion Python resolver) or:
curl -s http://localhost:3000/api/resolve \
  -H 'content-type: application/json' \
  -d '{"url":"https://terabox.com/s/…","cookie":"<ndus value>"}' | jq .download_url
```

With a valid `ndus`, `/share/download` returns a real `dlink`, `--download` fetches
the original file byte-for-byte, and 720p+ becomes available.

### 🔑 Connect once — a session held by the server

The UI has a **one-time connect** panel. Paste your TeraBox `ndus` cookie once;
the host seals it (AES-256-GCM) under `DATA_DIR/session.json` and uses it for
every later resolve, playlist and download. After that, entering a share URL
plays the full video — no cookie pasting per URL, and no per-device state.

```
POST /api/session   {"cookie": "ndus=…"}   # stores + checks sign-in
GET  /api/session                          # configured / verified / stored_at (never the cookie)
DELETE /api/session                        # forget it
```

The cookie is accepted only in the POST body; no response echoes it. `GET`
reports `source: "stored session"` and `stored: true`. `NDUS` in the environment
still wins over the stored session, and a per-request `cookie` still wins over
both. Without either, the anonymous ~30 s preview applies.

### 📁 Folder links — every item listed

A directory link lists **every item in the folder** as cards: each file with its
own play and download links, each subfolder clickable to walk into. The directory
is fetched on demand, so a deep or huge folder opens fast instead of being walked
whole.

```
GET /api/folder?url=<share link>&dir=/path      # one directory: files + subfolders
GET /api/folder?url=<share link>&dir=/path&quality=720
```

Every listed file carries `proxy.playlist` and `proxy.download`, so an item
plays or downloads without re-resolving the share. `dir` must be an absolute
path inside the share; traversal is refused. A single-file share still shows the
plain file table.

### 🔑 Or pin it with `NDUS` in the environment

Set a single environment variable on the host and every visitor gets full-length
playback, 720p+ and a real `dlink` — nobody has to paste anything:

```bash
# local
NDUS='<ndus value or whole Cookie header>' npm start

# Vercel
vercel env add NDUS production     # paste the value when prompted
vercel deploy --prod

# Netlify
netlify env:set NDUS '<value>'
netlify deploy --prod
```

Accepted forms — the value alone, `ndus=<value>`, or the whole `Cookie:` header
copied from devtools (`lang=en; ndus=…; csrfToken=…`). Companion cookies travel
with it, which some accounts need.

`GET /api/health` never echoes the cookie. It reports only:

```json
{ "session": { "configured": true, "verified": true,
               "detail": "direct dlink + full playlist", "source": "NDUS env" } }
```

`configured` means a session exists (stored or env); `verified` means a live
resolve or login check actually proved it (real `dlink` or a non-preview
playlist). Until then the UI says *connected, not checked yet*, and if the
cookie was rejected it says *needs reconnect* — no false advertising. With
neither a stored session nor `NDUS`, the UI shows the anonymous ~30 s preview
and the one-time connect panel.

---

## 🗂 Project structure

```text
rev9Box/
├── public/                    # DaisyUI + Lexend + Lucide app shell
│   ├── index.html             # five views: resolve, batch, library, downloads, api
│   ├── app.js                 # resolver UI, HLS player, views, toasts
│   └── favicon.svg
├── lib/
│   ├── terabox.js             # core resolver (link parsing, SSR, HMAC, streams)
│   ├── app.js                 # platform-neutral router + stream proxy
│   ├── adapters.js            # node / Vercel / Netlify translation layer
│   ├── batch.js               # /api/batch parsing + bounded-concurrency runner
│   ├── history.js             # resolve library (compact records, no cookies)
│   ├── downloads.js           # resumable download queue (disk-backed)
│   ├── store.js               # tiny atomic JSON store
│   └── openapi.js             # OpenAPI 3.1 document
├── api/
│   ├── index.js               # Vercel: /api
│   └── [...path].js           # Vercel: /api/*
├── netlify/functions/api.mjs  # Netlify Functions v2 handler
├── tests/                     # offline tests (node --test)
├── server.js                  # local zero-dependency server
├── vercel.json · netlify.toml · Dockerfile
└── README.md
```

---

## ☁️ Deploy

### Vercel

```bash
npm i -g vercel
vercel deploy --prod
```

`vercel.json` is committed: `outputDirectory: "public"`, function budget 60 s.
No build command, no framework preset.

Then add the session (one time, no code change):

```bash
vercel env add NDUS production
vercel deploy --prod
```

### Netlify

```bash
npm i -g netlify-cli
netlify deploy --prod
```

`netlify.toml` is committed: `publish = "public"`, `functions = "netlify/functions"`,
and `/api/*` is rewritten to the function.

### Render / Fly / Railway / VPS

Use the included `Dockerfile`:

```bash
docker build -t rev9box .
docker run -d -p 3000:3000 --name rev9box rev9box
```

The server reads `PORT` from the environment (Render, Railway and Fly inject it) and
binds `0.0.0.0`.

### Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `HOST` | `0.0.0.0` | bind address |
| `HTTPS_PROXY` / `HTTP_PROXY` | — | route upstream traffic through a proxy |
| `NDUS` | — | one signed-in TeraBox session for the whole host: full playlist, 720p+, real `dlink` (value, `ndus=…`, or a whole Cookie header) |
| `ADMIN_TOKEN` | — | optional: require `x-admin-token` on the session writes (`POST`/`DELETE /api/session`) when the host is public |
| `DATA_DIR` | `./data` | history + download queue storage (`/tmp/rev9box` on serverless) |
| `DOWNLOAD_DIR` | `$DATA_DIR/downloads` | where queued downloads are written |
| `DOWNLOAD_CONCURRENCY` | `2` | parallel jobs in the download queue |
| `BATCH_CONCURRENCY` | `3` | parallel resolves inside `/api/batch` |

---

## 🧪 Tests

```bash
npm test
```

```text
ℹ tests 86
ℹ pass 86
ℹ fail 0
```

Offline, no network. Covers link parsing for every domain and query form, size /
duration formatting, the HMAC-SHA1 sign vector taken from the live bundle, SSR state
and jsToken parsing, file normalisation, folder walking (non-recursive and recursive),
the `shorturl` raw/prefixed fallback, the whole JSON assembly with the network layer
stubbed, stream-token round-trips, the router (`/api`, `/api/health`, 404, CORS
preflight), plus the v1.14 platform layer: batch parsing and per-item failure
isolation, the library store and its API, the download queue's state machine
(cancel/resume/remove), `safeName` traversal stripping, the JSON store, and the
OpenAPI document.

---

## 🛠 Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `400141 need verify` | raw streaming URL reused outside its session | use `proxy.playlist`, never `stream_url` |
| `400310 need verify_v2` | `/share/download` captcha gate (TeraBox-owned; never solved server-side) | pass an `ndus` cookie, or paste the browser-obtained link into the verify panel / `POST /api/fetch` |
| `errno 130` on 720p | quality not available anonymously | falls back to 480p automatically |
| `460030` / `dragdrop` | share deleted, expired or never existed | confirm the link in a browser |
| `404 __INITIAL_STATE__ missing` on a link that plays in a browser | the mirror redirected to a throttled page, or the share root is a folder | v1.1 retries every page host and walks folders; if it persists, retry in a minute |
| only ~30 s of video | anonymous playlist window | expected; cookie unlocks the rest |
| page loads unstyled | CDN blocked on your network | DaisyUI/Tailwind/Lexend/hls are loaded from jsDelivr — allow it, or self-host |
| `EADDRINUSE` | port already taken | `PORT=8080 npm start` |

---

## 🤝 Contributing

1. Fork, branch, make the change.
2. `npm test` must stay green.
3. Keep the JSON contract stable — add fields, never silently rename them.
4. Never commit cookies, tokens or `data/jars/*`.

---

## 📄 License

[MIT](LICENSE) © [XKaiiddo](https://github.com/XKaiiddo) — rev9Box is a fork of
[TeraVortex](https://github.com/XKaiiddo/TeraVortex), rewritten and extended.

---

<p align="center">
  <sub>Built with Node, DaisyUI, Lexend and a healthy respect for other people's servers.</sub><br />
  <sub>⭐ Star the repo if it saved you an afternoon.</sub>
</p>


## 🛠️ Project Instructions

### UI & Styling
- Use Tailwind CSS and daisyUI components for UI elements.
- Query the `daisyui-blueprint` (or `daisyui-github`) MCP server before writing custom component markup to match current daisyUI classes and patterns.
- daisyUI skill: `npx skills add saadeghi/daisyui`

### Commands
- Install dependencies: `npm install`
- Run dev server: `npm run dev`
- Run tests: `npm test`

## 🔒 Security notes (v1.3.0)

- Stream tokens are HMAC-signed and expire (`TOKEN_TTL_S`, default 1 h). Set
  `TOKEN_SECRET` in production/serverless so tokens verify across instances.
- `/api/segment` and `/api/thumbnail` only proxy TeraBox mirror/CDN hosts (SSRF allowlist; thumbnails image-only, 5 MB cap),
  streams with a size cap (`MAX_SEGMENT_MB`), and forwards `Range` (206).
- The `ndus` cookie is accepted only in a POST body, never via `?cookie=`.
- A host `NDUS` is never echoed: `/api/health` exposes only `configured`/`verified`
  plus a short reason string, and the session cache is keyed by a hash of the
  cookie — never the cookie itself.
- `/api/resolve` is per-IP rate limited (`RATE_LIMIT_PER_MIN`, default 30,
  answers `429` + `Retry-After`) and results are cached briefly
  (`RESOLVE_CACHE_TTL_S`, default 300).
- Request bodies are capped (`MAX_BODY_KB`, default 64 → `413`).
- CORS is same-origin by default; set `CORS_ORIGIN` to allow other origins.
- Mirror handling: folder listing / mediameta / streaming follow the mirror
  host that answered the share page, with fallback across mirrors — a blocked
  `www.terabox.com` no longer breaks folder shares. Network failures report
  `502` / errno `-1`, distinct from deleted shares (`460030`).
