'use strict';

const path = require('path');
const zlib = require('zlib');

const ALLOWED_EFFORTS = new Set(['', 'low', 'medium', 'high', 'xhigh', 'max']);

function truncateStr(s, maxLen) {
  if (typeof s !== 'string') return '';
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen) + '\n... [已截断，共 ' + s.length + ' 字符]';
}

function safeJsonClone(obj, maxChars) {
  try {
    const str = JSON.stringify(obj);
    if (!str) return null;
    if (str.length <= maxChars) return JSON.parse(str);
    return { _truncated: true, preview: str.slice(0, maxChars) + '...' };
  } catch (e) {
    return null;
  }
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
  return n + ' B';
}

function formatLocalTime(ms) {
  const d = new Date(ms);
  const pad = (x) => (x < 10 ? '0' + x : '' + x);
  return (
    d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
    ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
  );
}

function readJsonBody(req, maxBytes) {
  const limit = maxBytes || 256 * 1024;
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      const buf = Buffer.isBuffer(c) ? c : Buffer.from(String(c), 'utf8');
      size += buf.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error('JSON 格式错误'));
      }
    });
    req.on('error', reject);
  });
}

const UPLOAD_IMAGE_EXT_BY_MIME = Object.freeze({
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
});
const MAX_UPLOAD_IMAGE_BYTES = 10 * 1024 * 1024;
const COMPRESS_MIN_BYTES = 1024;

function negotiateEncoding(req) {
  const ae = req && req.headers && req.headers['accept-encoding'] ? String(req.headers['accept-encoding']).toLowerCase() : '';
  if (!ae) return '';
  if (ae.includes('br') && typeof zlib.brotliCompressSync === 'function') return 'br';
  if (ae.includes('gzip') && typeof zlib.gzipSync === 'function') return 'gzip';
  return '';
}

function sendCompressed(req, res, statusCode, contentType, payload, extraHeaders) {
  const rawBuf = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload || ''), 'utf8');
  const headers = Object.assign({
    'Content-Type': contentType,
  }, extraHeaders || {});
  const enc = rawBuf.length >= COMPRESS_MIN_BYTES ? negotiateEncoding(req) : '';
  if (enc === 'br') {
    const out = zlib.brotliCompressSync(rawBuf, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
    });
    headers['Content-Encoding'] = 'br';
    headers['Vary'] = 'Accept-Encoding';
    headers['Content-Length'] = String(out.length);
    res.writeHead(statusCode, headers);
    res.end(out);
    return;
  }
  if (enc === 'gzip') {
    const out = zlib.gzipSync(rawBuf, { level: 6 });
    headers['Content-Encoding'] = 'gzip';
    headers['Vary'] = 'Accept-Encoding';
    headers['Content-Length'] = String(out.length);
    res.writeHead(statusCode, headers);
    res.end(out);
    return;
  }
  if (typeof payload === 'string') {
    res.writeHead(statusCode, headers);
    res.end(payload);
    return;
  }
  headers['Content-Length'] = String(rawBuf.length);
  res.writeHead(statusCode, headers);
  res.end(rawBuf);
}

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  sendCompressed(
    res && res.__req,
    res,
    statusCode,
    'application/json; charset=utf-8',
    body,
    { 'Cache-Control': 'no-store' }
  );
}


function sanitizeSessionProfileKey(rawKey) {
  const s = String(rawKey || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
  if (!s) return '';
  return s.slice(0, 96);
}

function normalizeSessionScrollAnchor(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const mid = typeof raw.mid === 'string' ? raw.mid.slice(0, 128) : '';
  const idx = typeof raw.idx === 'number' && Number.isFinite(raw.idx) ? Math.floor(raw.idx) : -1;
  const relTop = typeof raw.relTop === 'number' && Number.isFinite(raw.relTop) ? (Math.round(raw.relTop * 10) / 10) : 0;
  const atBottom = Boolean(raw.atBottom);
  const savedAt = Number(raw.savedAt) > 0 ? Number(raw.savedAt) : Date.now();
  if (!atBottom && !mid && idx < 0) return null;
  return { mid, idx, relTop, atBottom, savedAt };
}

function normalizeSessionProfile(raw, sessionKey) {
  const src = (raw && typeof raw === 'object') ? raw : {};
  const ui = (src.ui && typeof src.ui === 'object' && !Array.isArray(src.ui)) ? Object.assign({}, src.ui) : {};
  return {
    version: 1,
    sessionKey: String(sessionKey || src.sessionKey || ''),
    updatedAt: Number(src.updatedAt) || 0,
    scroll: normalizeSessionScrollAnchor(src.scroll),
    draft: typeof src.draft === 'string' ? src.draft.slice(0, 32768) : '',
    ui,
  };
}

function mergeSessionProfilePatch(existing, patch, sessionKey) {
  const base = normalizeSessionProfile(existing, sessionKey);
  const p = (patch && typeof patch === 'object') ? patch : {};
  const next = {
    version: 1,
    sessionKey: base.sessionKey || String(sessionKey || ''),
    updatedAt: Date.now(),
    scroll: base.scroll,
    draft: base.draft,
    ui: Object.assign({}, base.ui),
  };
  if (Object.prototype.hasOwnProperty.call(p, 'scroll')) {
    if (p.scroll === null) {
      next.scroll = null;
    } else {
      const cand = normalizeSessionScrollAnchor(p.scroll);
      if (cand) {
        const prevTs = (base.scroll && Number(base.scroll.savedAt)) || 0;
        if (!prevTs || cand.savedAt >= prevTs) {
          next.scroll = cand;
        }
      }
    }
  }
  if (typeof p.draft === 'string') {
    next.draft = p.draft.slice(0, 32768);
  }
  if (p.ui && typeof p.ui === 'object' && !Array.isArray(p.ui)) {
    const mergedUi = Object.assign({}, next.ui, p.ui);
    try {
      if (Buffer.byteLength(JSON.stringify(mergedUi), 'utf8') <= 32768) {
        next.ui = mergedUi;
      }
    } catch (e) {}
  }
  return next;
}

function buildCleanAgyEnv(baseEnv) {
  const env = Object.assign({}, baseEnv || process.env);
  for (const k of Object.keys(env)) {
    if (
      k === 'ANTIGRAVITY_AGENT' ||
      k === 'ANTIGRAVITY_CONVERSATION_ID' ||
      k === 'ANTIGRAVITY_TRAJECTORY_ID' ||
      k === 'ANTIGRAVITY_SOURCE_METADATA' ||
      k === 'ANTIGRAVITY_PROJECT_ID'
    ) {
      delete env[k];
    }
  }
  return env;
}

function buildAgyArgs(opts) {
  const args = ['--input-format', 'stream-json', '--output-format', 'stream-json'];
  if (opts.conversationId) {
    args.push('--conversation', opts.conversationId);
  }
  if (opts.model) {
    args.push('--model', opts.model);
  }
  if (opts.effort && ALLOWED_EFFORTS.has(opts.effort)) {
    args.push('--effort', opts.effort);
  }
  const mode = opts.mode || 'auto';
  if (mode === 'bypass') {
    args.push('--dangerously-skip-permissions');
  } else if (mode === 'auto' || mode === 'accept-edits' || mode === 'plan') {
    args.push('--mode', mode);
  }
  if (Array.isArray(opts.extraDirs)) {
    const cwdNorm = opts.cwd ? path.resolve(opts.cwd).toLowerCase() : '';
    for (const d of opts.extraDirs) {
      if (!d) continue;
      const resolved = path.resolve(String(d));
      if (resolved.toLowerCase() === cwdNorm) continue;
      args.push('--add-dir', resolved);
    }
  }
  return args;
}


module.exports = {
  ALLOWED_EFFORTS,
  UPLOAD_IMAGE_EXT_BY_MIME,
  MAX_UPLOAD_IMAGE_BYTES,
  COMPRESS_MIN_BYTES,
  truncateStr,
  safeJsonClone,
  formatBytes,
  formatLocalTime,
  readJsonBody,
  negotiateEncoding,
  sendCompressed,
  sendJson,
  sanitizeSessionProfileKey,
  normalizeSessionScrollAnchor,
  normalizeSessionProfile,
  mergeSessionProfilePatch,
  buildCleanAgyEnv,
  buildAgyArgs,
};
