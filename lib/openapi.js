/**
 * rev9Box OpenAPI 3.1 document.
 *
 * Served at GET /api/openapi.json and rendered by the docs tab. Kept as data
 * so it can be diffed in tests; every listed path is handled by `route()`.
 */

export function openapiDocument({ origin = 'http://localhost:3000', version = '1.15.0' } = {}) {
  const ok = (desc, schema) => ({
    description: desc,
    content: { 'application/json': { schema: schema || { type: 'object' } } },
  });
  const err = {
    description: 'Error envelope',
    content: {
      'application/json': {
        schema: {
          type: 'object',
          properties: {
            status: { type: 'integer' },
            success: { type: 'boolean', const: false },
            error: {
              type: 'object',
              properties: {
                errno: { type: 'integer' },
                message: { type: 'string' },
                reason: { type: 'string' },
              },
            },
          },
        },
      },
    },
  };
  const ref = (name) => ({ $ref: `#/components/schemas/${name}` });

  return {
    openapi: '3.1.0',
    info: {
      title: 'rev9Box API',
      version,
      description:
        'Resolve TeraBox share links (any mirror domain), get a re-signed HLS stream, '
        + 'proxy downloads with Range, run batch resolves, and manage a persistent library. '
        + 'Anonymous sessions get 480p/360p and a ~30s preview window; a signed-in '
        + 'ndus cookie unlocks the full playlist, 720p+ and a direct dlink.',
      license: { name: 'MIT' },
    },
    servers: [{ url: origin, description: 'This deployment' }],
    tags: [
      { name: 'resolve', description: 'Turn a share link into metadata + stream' },
      { name: 'stream', description: 'HLS playlist and segment proxy' },
      { name: 'download', description: 'File downloads' },
      { name: 'library', description: 'Resolve history' },
      { name: 'system', description: 'Health, index, docs' },
    ],
    paths: {
      '/api': {
        get: { tags: ['system'], summary: 'Endpoint index', responses: { 200: ok('Index') } },
      },
      '/api/health': {
        get: { tags: ['system'], summary: 'Liveness + session state', responses: { 200: ok('Health') } },
      },
      '/api/session': {
        get: { tags: ['system'], summary: 'Host-held TeraBox session state (never the cookie)', responses: { 200: ok('Session info') } },
        post: {
          tags: ['system'],
          summary: 'Connect a TeraBox session once — stored sealed, then every URL plays in full',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['cookie'],
                  properties: {
                    cookie: { type: 'string', description: 'ndus value, ndus=… or a full Cookie header' },
                    verify: { type: 'boolean', description: 'Ask TeraBox whether the session is signed in (default true)' },
                  },
                },
              },
            },
          },
          responses: { 200: ok('Stored + login check'), 400: err },
        },
        delete: { tags: ['system'], summary: 'Forget the stored session', responses: { 200: ok('Cleared') } },
      },
      '/api/openapi.json': {
        get: { tags: ['system'], summary: 'This OpenAPI document', responses: { 200: ok('OpenAPI 3.1') } },
      },
      '/api/formats': {
        get: { tags: ['system'], summary: 'Quality map and anonymous limits', responses: { 200: ok('Formats') } },
      },
      '/api/resolve': {
        get: {
          tags: ['resolve'],
          summary: 'Resolve a share link (query string)',
          parameters: [
            { name: 'url', in: 'query', required: true, schema: { type: 'string' } },
            { name: 'quality', in: 'query', schema: { type: 'integer', enum: [360, 480, 720, 1080, 2160] } },
            { name: 'recursive', in: 'query', schema: { type: 'boolean' } },
            { name: 'dlink', in: 'query', schema: { type: 'boolean' } },
          ],
          responses: { 200: ok('Resolution', ref('ResolveResult')), 400: err, 403: err, 404: err, 429: err, 502: err },
        },
        post: {
          tags: ['resolve'],
          summary: 'Resolve a share link (JSON body, accepts a cookie)',
          requestBody: {
            required: true,
            content: { 'application/json': { schema: ref('ResolveRequest') } },
          },
          responses: { 200: ok('Resolution', ref('ResolveResult')), 400: err, 403: err, 404: err, 429: err, 502: err },
        },
      },
      '/api/folder': {
        get: {
          tags: ['resolve'],
          summary: 'List one directory of a share, with per-file play and download links',
          parameters: [
            { name: 'url', in: 'query', required: true, schema: { type: 'string' }, description: 'Share link' },
            { name: 'dir', in: 'query', schema: { type: 'string', default: '/' }, description: 'Absolute path inside the share' },
          ],
          responses: { 200: ok('Directory listing'), 400: err, 429: err, 502: err },
        },
      },
      '/api/batch': {
        post: {
          tags: ['resolve'],
          summary: 'Resolve up to 50 links in one request',
          requestBody: {
            required: true,
            content: { 'application/json': { schema: ref('BatchRequest') } },
          },
          responses: { 200: ok('Per-link results in input order', ref('BatchResult')), 400: err, 429: err },
        },
      },
      '/api/playlist.m3u8': {
        get: {
          tags: ['stream'], summary: 'Signed HLS playlist (segments rewritten)',
          parameters: [{ name: 't', in: 'query', required: true, schema: { type: 'string' } }],
          responses: { 200: { description: 'application/vnd.apple.mpegurl' }, 400: err, 403: err },
        },
      },
      '/api/segment': {
        get: {
          tags: ['stream'], summary: 'Byte proxy for one media segment',
          parameters: [
            { name: 'u', in: 'query', required: true, schema: { type: 'string' }, description: 'base64url target' },
            { name: 'r', in: 'query', schema: { type: 'string' }, description: 'base64url referer' },
          ],
          responses: { 200: { description: 'Segment bytes' }, 206: { description: 'Partial bytes' }, 403: err, 502: err },
        },
      },
      '/api/thumbnail': {
        get: {
          tags: ['stream'], summary: 'Thumbnail image proxy (allowlisted hosts only)',
          parameters: [{ name: 'u', in: 'query', required: true, schema: { type: 'string' } }],
          responses: { 200: { description: 'image/*' }, 403: err, 502: err },
        },
      },
      '/api/download': {
        get: {
          tags: ['download'], summary: 'Stream the media as an attachment (Range supported)',
          parameters: [{ name: 't', in: 'query', required: true, schema: { type: 'string' } }],
          responses: { 200: { description: 'File stream' }, 206: { description: 'Partial content' }, 400: err, 403: err },
        },
      },
      '/api/downloads': {
        get: { tags: ['download'], summary: 'List server-side download jobs', responses: { 200: ok('Jobs') } },
        post: {
          tags: ['download'], summary: 'Queue a background download (local/server only)',
          requestBody: {
            required: true,
            content: { 'application/json': { schema: ref('DownloadRequest') } },
          },
          responses: { 201: ok('Queued job', ref('DownloadJob')), 400: err, 501: err },
        },
      },
      '/api/downloads/{id}': {
        get: {
          tags: ['download'], summary: 'One download job',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { 200: ok('Job', ref('DownloadJob')), 404: err },
        },
        delete: {
          tags: ['download'], summary: 'Remove a job and its files',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { 200: ok('Removed'), 404: err },
        },
      },
      '/api/downloads/{id}/cancel': {
        post: {
          tags: ['download'], summary: 'Cancel a queued/running job',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { 200: ok('Cancelled', ref('DownloadJob')) },
        },
      },
      '/api/downloads/{id}/resume': {
        post: {
          tags: ['download'], summary: 'Resume a paused/cancelled/failed job',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { 202: ok('Queued', ref('DownloadJob')) },
        },
      },
      '/api/downloads/{id}/file': {
        get: {
          tags: ['download'], summary: 'Serve a finished download as an attachment',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { 200: { description: 'File stream' }, 404: err, 409: err },
        },
      },
      '/api/fetch': {
        post: {
          tags: ['download'], summary: 'Wrap a TeraBox file URL you obtained into a signed proxy',
          requestBody: { required: true, content: { 'application/json': { schema: ref('FetchRequest') } } },
          responses: { 200: ok('Signed proxy URL'), 400: err },
        },
      },
      '/api/library': {
        get: {
          tags: ['library'], summary: 'List resolved links (history)',
          parameters: [
            { name: 'q', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 30 } },
            { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          ],
          responses: { 200: ok('Library page', ref('LibraryPage')) },
        },
        delete: { tags: ['library'], summary: 'Clear all history', responses: { 200: ok('Cleared') } },
      },
      '/api/library/{surl}': {
        get: {
          tags: ['library'], summary: 'One history record',
          parameters: [{ name: 'surl', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { 200: ok('Record', ref('LibraryItem')), 404: err },
        },
        delete: {
          tags: ['library'], summary: 'Forget one record',
          parameters: [{ name: 'surl', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { 200: ok('Removed'), 404: err },
        },
      },
    },
    components: {
      schemas: {
        ResolveRequest: {
          type: 'object',
          required: ['url'],
          properties: {
            url: { type: 'string', description: 'Any TeraBox mirror share link, or a bare token' },
            quality: { type: 'integer', enum: [360, 480, 720, 1080, 2160], default: 480 },
            recursive: { type: 'boolean', default: false, description: 'Walk subfolders' },
            dlink: { type: 'boolean', default: true, description: 'Ask /share/download for a direct URL' },
            cookie: { type: 'string', description: 'ndus value, ndus=..., or a full Cookie header (POST only)' },
          },
        },
        BatchRequest: {
          type: 'object',
          required: ['urls'],
          properties: {
            urls: { type: 'array', items: { type: 'string' }, maxItems: 50 },
            quality: { type: 'integer', default: 480 },
            recursive: { type: 'boolean', default: false },
            dlink: { type: 'boolean', default: true },
            cookie: { type: 'string' },
          },
        },
        BatchResult: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            count: { type: 'integer' },
            results: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  index: { type: 'integer' },
                  input: { type: 'string' },
                  success: { type: 'boolean' },
                  keeps: { type: 'string' },
                  share: { type: 'object' },
                  file: { type: 'object' },
                  files: { type: 'array', items: { type: 'object' } },
                  proxy: { type: 'object' },
                  status: { type: 'integer' },
                  error: { type: 'object' },
                },
              },
            },
          },
        },
        ResolveResult: {
          type: 'object',
          properties: {
            status: { type: 'integer' },
            success: { type: 'boolean' },
            query: { type: 'object' },
            share: { type: 'object' },
            file: { type: 'object' },
            files: { type: 'array', items: { type: 'object' } },
            stream: { type: 'object' },
            proxy: { type: 'object' },
            download_url: { type: ['string', 'null'] },
            verify_required: { type: 'boolean' },
            elapsed_ms: { type: 'integer' },
          },
        },
        DownloadRequest: {
          type: 'object',
          required: ['url'],
          properties: {
            url: { type: 'string' },
            fs_id: { type: 'string' },
            name: { type: 'string' },
            quality: { type: 'integer', default: 480 },
            cookie: { type: 'string' },
          },
        },
        DownloadJob: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            status: { type: 'string', enum: ['queued', 'resolving', 'downloading', 'paused', 'done', 'error', 'cancelled'] },
            progress: {
              type: 'object',
              properties: {
                bytes: { type: 'integer' },
                total: { type: 'integer' },
                pct: { type: 'number' },
                segments: { type: 'integer' },
                segments_total: { type: 'integer' },
              },
            },
            error: { type: ['string', 'null'] },
            file: { type: ['string', 'null'] },
          },
        },
        FetchRequest: {
          type: 'object',
          required: ['url'],
          properties: {
            url: { type: 'string' },
            filename: { type: 'string' },
            cookie: { type: 'string' },
          },
        },
        LibraryItem: {
          type: 'object',
          properties: {
            surl: { type: 'string' },
            canonical_url: { type: 'string' },
            name: { type: 'string' },
            size_human: { type: 'string' },
            thumbnail: { type: 'string' },
            resolved_at: { type: 'string', format: 'date-time' },
          },
        },
        LibraryPage: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            total: { type: 'integer' },
            page: { type: 'integer' },
            pages: { type: 'integer' },
            items: { type: 'array', items: ref('LibraryItem') },
          },
        },
      },
    },
  };
}
