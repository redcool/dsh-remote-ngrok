'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const zlib = require('zlib');
const { spawn, execFile, execFileSync } = require('child_process');
const { URL } = require('url');
const bus = require('./bus');
const fsExplorer = require('./fs-explorer');
const autoDriverMod = require('./auto-driver');
const memoryArchiveMod = require('./memory-archive');
const htmlTemplates = require('./templates/html-templates');
const retryPolicy = require('./retry-policy');
const atomicStore = require('./atomic-file-store');
const dshHeadless = require('./dsh-headless');
const dshWebClientMod = require('./dsh-web-client');
const codexHeadless = require('./codex-headless');
const idleWatcherMod = require('./idle-inbox-watcher');
const flowLoggerMod = require('./flow-logger');
const agyAccountMod = require('./agy-account');
const harnessesMod = require('./harnesses');
const harnessDiscoveryMod = require('./harnesses/discovery');
const openAiCompatMod = require('./harnesses/openai-compat');
const winHiddenSpawn = require('./win-hidden-spawn');
const ttsMod = require('./tts');

const ROOT_DIR = path.resolve(__dirname, '..');
const CONFIG_FILE = path.join(ROOT_DIR, 'config.json');
const SESSIONS_FILE = path.join(__dirname, 'ag_sessions.json');
const READ_STATE_FILE = path.join(__dirname, 'ag_read_state.json');
const SESSION_PROFILES_DIR = path.join(__dirname, 'session-profiles');
const UI_FILE = path.join(__dirname, 'antigravity.html');
const WEB_ASSETS_DIR = path.join(__dirname, 'web');
const AG_WEB_ASSETS = Object.freeze({
  '/ag/assets/antigravity.css': { file: 'antigravity.css', contentType: 'text/css; charset=utf-8' },
  '/ag/assets/antigravity-client.js': { file: 'antigravity-client.js', contentType: 'application/javascript; charset=utf-8' },
  '/ag/assets/hub-client.js': { file: 'hub-client.js', contentType: 'application/javascript; charset=utf-8' },
});

const MAX_TOOL_OUTPUT_CHARS = 8000;
const MAX_MESSAGES_PER_SESSION = 600;
const MAX_PERSISTED_MESSAGES = 200;
const DEFAULT_HISTORY_LIMIT = 400;
const DEFAULT_WINDOW_LIMIT = 30;
const MAX_SESSIONS = 40;
const IDLE_CLOSE_NO_CLIENT_MS = 15 * 60 * 1000;
const IDLE_CLOSE_WITH_CLIENT_MS = 45 * 60 * 1000;
const MODEL_CACHE_TTL_MS = 5 * 60 * 1000;
const SSE_HEARTBEAT_MS = 15 * 1000;

const ALLOWED_MODES = new Set(['auto', 'accept-edits', 'plan', 'bypass']);
const ALLOWED_EFFORTS = new Set(['', 'low', 'medium', 'high', 'xhigh', 'max']);
const DESKTOP_ONLY_UI_TOOLS = new Set(['update_focus', 'update_steps']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

function parseModelsOutput(stdout) {
  const models = [];
  const lines = String(stdout || '').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || /^(available|fetching)/i.test(line) || /^slug\s+/i.test(line) || /^-+$/.test(line)) continue;
    const m = /^([a-zA-Z0-9][a-zA-Z0-9._:/-]{1,80})(?:\t+|\s{2,})(.+)$/.exec(line);
    if (m) {
      models.push({ id: m[1].trim(), label: m[2].trim() });
    }
  }
  return models;
}

function parseConversationsOutput(stdout) {
  const items = [];
  const lines = String(stdout || '').split(/\r?\n/);
  const rowRe = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s+([0-9.]+\s*[KMGT]?i?B)\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})\s+(active|idle)\s*(.*)$/i;
  for (const raw of lines) {
    const line = raw.trim();
    const m = rowRe.exec(line);
    if (m) {
      items.push({
        id: m[1],
        size: m[2].trim(),
        modified: m[3].trim(),
        status: m[4].toLowerCase(),
        title: (m[5] || '').trim() || '(未命名)',
      });
    }
  }
  return items;
}

// 解析 protobuf 文本格式（annotations/<id>.pbtxt）里的 title 字段，支持原始 UTF-8 和八进制转义
function parsePbtxtTitle(raw) {
  const m = /(?:^|\s)title\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(String(raw || ''));
  if (!m) return '';
  const body = m[1];
  const bytes = [];
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '\\' && i + 1 < body.length) {
      const next = body[i + 1];
      if (/[0-7]/.test(next)) {
        const oct = body.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)[0];
        bytes.push(parseInt(oct, 8) & 0xff);
        i += oct.length;
        continue;
      }
      if (next === 'n') { bytes.push(10); i++; continue; }
      if (next === 'r') { bytes.push(13); i++; continue; }
      if (next === 't') { bytes.push(9); i++; continue; }
      const ch = Buffer.from(next, 'utf8');
      for (const b of ch) bytes.push(b);
      i++;
      continue;
    }
    const ch = Buffer.from(body[i], 'utf8');
    for (const b of ch) bytes.push(b);
  }
  return Buffer.from(bytes).toString('utf8').trim();
}

function extractUserPromptText(raw) {
  const s = String(raw || '');
  const m = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(s);
  const body = m
    ? m[1].trim()
    : s
        .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
        .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '')
        .trim();
  // 剥离远程 CLI 自动注入的环境说明前缀，保持历史消息整洁
  return body
    .replace(/^\[环境说明：当前运行在 agy CLI 远程环境[^\]]*\]\s*/g, '')
    .trim();
}

const TRUNCATED_PLACEHOLDER_RE = /<truncated\s+\d+\s+bytes>/i;

/**
 * 流式按行号精确抽取超大 JSONL 文件（如 40MB+ 的 transcript_full.jsonl）中的指定行。
 * 固定使用 1MB 缓冲区逐块扫描 0x0A 换行符，峰值内存 O(1MB + 命中行总长)，
 * 绝不整文件 readFileSync 导致内存飙升，也不设 16MB 硬截断上限。
 */
function extractLinesByIndexFromFile(filePath, neededIndices) {
  const result = new Map();
  if (!filePath || !neededIndices || neededIndices.size === 0) return result;
  let maxNeeded = -1;
  for (const idx of neededIndices) {
    if (idx > maxNeeded) maxNeeded = idx;
  }
  if (maxNeeded < 0) return result;

  let fd = -1;
  try {
    fd = fs.openSync(filePath, 'r');
    const CHUNK_SIZE = 1024 * 1024;
    const buf = Buffer.allocUnsafe(CHUNK_SIZE);
    let lineIdx = 0;
    let collecting = neededIndices.has(0);
    let curChunks = collecting ? [] : null;
    let curLen = 0;
    const MAX_SINGLE_LINE_BYTES = 8 * 1024 * 1024;

    while (lineIdx <= maxNeeded) {
      const bytesRead = fs.readSync(fd, buf, 0, CHUNK_SIZE, null);
      if (bytesRead <= 0) break;
      let start = 0;
      while (start < bytesRead && lineIdx <= maxNeeded) {
        const nlPos = buf.indexOf(10, start);
        if (nlPos === -1 || nlPos >= bytesRead) {
          if (collecting && curChunks && curLen < MAX_SINGLE_LINE_BYTES) {
            const slice = Buffer.from(buf.subarray(start, bytesRead));
            curChunks.push(slice);
            curLen += slice.length;
          }
          break;
        }
        if (collecting && curChunks) {
          if (nlPos > start && curLen < MAX_SINGLE_LINE_BYTES) {
            const slice = Buffer.from(buf.subarray(start, nlPos));
            curChunks.push(slice);
            curLen += slice.length;
          }
          let lineStr = curChunks.length === 1
            ? curChunks[0].toString('utf8')
            : Buffer.concat(curChunks, curLen).toString('utf8');
          if (lineStr.endsWith('\r')) lineStr = lineStr.slice(0, -1);
          result.set(lineIdx, lineStr);
        }
        lineIdx++;
        collecting = lineIdx <= maxNeeded && neededIndices.has(lineIdx);
        curChunks = collecting ? [] : null;
        curLen = 0;
        start = nlPos + 1;
      }
    }
    if (collecting && curChunks && curChunks.length > 0 && lineIdx <= maxNeeded) {
      let lineStr = curChunks.length === 1
        ? curChunks[0].toString('utf8')
        : Buffer.concat(curChunks, curLen).toString('utf8');
      if (lineStr.endsWith('\r')) lineStr = lineStr.slice(0, -1);
      result.set(lineIdx, lineStr);
    }
  } catch (e) {
  } finally {
    if (fd >= 0) {
      try { fs.closeSync(fd); } catch (e) {}
    }
  }
  return result;
}

function lookupFullTranscriptLine(fullLinesOrMap, idx) {
  if (!fullLinesOrMap) return '';
  if (typeof fullLinesOrMap.get === 'function') return fullLinesOrMap.get(idx) || '';
  return fullLinesOrMap[idx] || '';
}

function collectTruncatedContentLineIndices(compactText) {
  const needed = new Set();
  const lines = String(compactText || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw || (!raw.includes('"truncated_fields"') && !raw.includes('<truncated '))) continue;
    let obj;
    try { obj = JSON.parse(raw); } catch (e) { continue; }
    if (!obj || typeof obj !== 'object') continue;
    const isMsg = (obj.type === 'USER_INPUT' && obj.source === 'USER_EXPLICIT') || obj.type === 'PLANNER_RESPONSE';
    if (!isMsg) continue;
    const hasField = Array.isArray(obj.truncated_fields) && obj.truncated_fields.includes('content');
    const hasTag = typeof obj.content === 'string' && TRUNCATED_PLACEHOLDER_RE.test(obj.content);
    if (hasField || hasTag) needed.add(i);
  }
  return needed;
}

function parseTranscriptJsonl(jsonlText, fullJsonlLines, limit) {
  const maxMsgs = limit || DEFAULT_HISTORY_LIMIT;
  const lines = String(jsonlText || '').split(/\r?\n/);
  const messages = [];
  let currentAssistant = null;

  function flushAssistant() {
    if (!currentAssistant) return;
    if (currentAssistant.text || currentAssistant.tools.length > 0) {
      // 若该回合仅有工具调用而未生成任何最终正文（常见于进程重启或半回合被杀），避免误标为 SUCCESS 导致前端留白
      if (!String(currentAssistant.text || '').trim() && currentAssistant.tools.length > 0 && currentAssistant.status === 'SUCCESS') {
        currentAssistant.status = 'INTERRUPTED';
      }
      messages.push(currentAssistant);
    }
    currentAssistant = null;
  }

  for (let idx = 0; idx < lines.length; idx++) {
    const raw = lines[idx].trim();
    if (!raw) continue;
    let obj;
    try {
      obj = JSON.parse(raw);
    } catch (e) {
      continue;
    }
    const ts = obj.created_at ? Date.parse(obj.created_at) || Date.now() : Date.now();

    if (obj.type === 'USER_INPUT' && obj.source === 'USER_EXPLICIT') {
      flushAssistant();
      let content = obj.content || '';
      const needsFull = (Array.isArray(obj.truncated_fields) && obj.truncated_fields.includes('content'))
        || (typeof content === 'string' && TRUNCATED_PLACEHOLDER_RE.test(content));
      const fullRaw = needsFull ? lookupFullTranscriptLine(fullJsonlLines, idx) : '';
      if (fullRaw) {
        try {
          const fullObj = JSON.parse(fullRaw);
          if (fullObj && typeof fullObj.content === 'string' && fullObj.content) content = fullObj.content;
        } catch (e) {}
      }
      const text = extractUserPromptText(content);
      if (text) {
        messages.push({
          id: 'hist_u_' + obj.step_index,
          role: 'user',
          text,
          ts,
          stepIndex: Number(obj.step_index) || 0,
          fromHistory: true,
        });
      }
      continue;
    }

    if (obj.type === 'PLANNER_RESPONSE') {
      if (!currentAssistant) {
        currentAssistant = {
          id: 'hist_a_' + obj.step_index,
          role: 'assistant',
          text: '',
          tools: [],
          subagents: [],
          status: obj.status || 'DONE',
          error: '',
          durationSeconds: 0,
          usage: null,
          model: obj.model || '',
          ts,
          stepIndex: Number(obj.step_index) || 0,
          fromHistory: true,
        };
      }
      let content = typeof obj.content === 'string' ? obj.content : '';
      const needsFull = (Array.isArray(obj.truncated_fields) && obj.truncated_fields.includes('content'))
        || (typeof content === 'string' && TRUNCATED_PLACEHOLDER_RE.test(content));
      const fullRaw = needsFull ? lookupFullTranscriptLine(fullJsonlLines, idx) : '';
      if (fullRaw) {
        try {
          const fullObj = JSON.parse(fullRaw);
          if (fullObj && typeof fullObj.content === 'string') content = fullObj.content;
        } catch (e) {}
      }
      if (Array.isArray(obj.tool_calls)) {
        for (let ti = 0; ti < obj.tool_calls.length; ti++) {
          const tc = obj.tool_calls[ti];
          if (!tc || !tc.name) continue;
          if (tc.name === 'update_focus' || tc.name === 'update_steps') continue;
          currentAssistant.tools.push({
            stepIndex: Number(obj.step_index) * 100 + ti,
            name: String(tc.name),
            state: 'DONE',
            parameters: tc.args ? safeJsonClone(tc.args, 1200) : null,
            output: '',
            error: null,
            durationSeconds: null,
          });
        }
      }
      if (content.trim()) {
        currentAssistant.text = currentAssistant.text
          ? currentAssistant.text + '\n\n' + content.trim()
          : content.trim();
      }
      if (obj.input_tokens || obj.output_tokens) {
        currentAssistant.usage = {
          input_tokens: Number(obj.input_tokens) || 0,
          output_tokens: Number(obj.output_tokens) || 0,
          cache_read_tokens: Number(obj.cache_read_tokens) || 0,
          total_tokens: (Number(obj.input_tokens) || 0) + (Number(obj.output_tokens) || 0),
        };
      }
      currentAssistant.ts = ts;
      if (obj.status) currentAssistant.status = obj.status === 'DONE' ? 'SUCCESS' : obj.status;
      continue;
    }

    if (obj.type === 'CHECKPOINT') {
      flushAssistant();
      const prevMsg = messages.length ? messages[messages.length - 1] : null;
      if (prevMsg && prevMsg.role === 'user' && /^\/compact(?:\s|$)/i.test(String(prevMsg.text || '').trim())) {
        const cpIn = Number(obj.input_tokens) || 0;
        const cpOut = Number(obj.output_tokens) || 0;
        const cpCache = Number(obj.cache_read_tokens) || 0;
        const cpUsage = (cpIn || cpOut || cpCache)
          ? {
              input_tokens: cpIn,
              output_tokens: cpOut,
              cache_read_tokens: cpCache,
              total_tokens: cpIn + cpOut,
            }
          : null;
        const cpDur = (prevMsg.ts && ts >= prevMsg.ts)
          ? Number(Math.max(0, (ts - prevMsg.ts) / 1000).toFixed(1))
          : 0;
        messages.push({
          id: 'hist_cp_' + obj.step_index,
          role: 'assistant',
          text: buildSlashCommandReply(prevMsg.text, cpDur, cpUsage, 'SUCCESS'),
          tools: [],
          subagents: [],
          status: 'SUCCESS',
          error: '',
          durationSeconds: cpDur,
          usage: cpUsage,
          model: obj.model || '',
          ts,
          stepIndex: Number(obj.step_index) || 0,
          fromHistory: true,
        });
      }
    }
  }
  flushAssistant();

  const totalMessages = messages.length;
  const sliced = totalMessages > maxMsgs ? messages.slice(totalMessages - maxMsgs) : messages;
  return {
    messages: sliced,
    totalMessages,
    truncatedCount: Math.max(0, totalMessages - sliced.length),
  };
}

function parsePbtxtTags(raw) {
  const tags = [];
  const str = String(raw || '');
  const re = /(?:^|\s)tags\s*:\s*"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = re.exec(str)) !== null) {
    const val = String(m[1] || '').trim();
    if (val) tags.push(val);
  }
  return tags;
}

function textMatchesKey(haystack, key) {
  if (!haystack || !key) return false;
  // 短纯英文 ID（如 PM / QA）要求非字母数字边界，防止误命中 npm / equal / squad
  if (key.length <= 3 && /^[a-z0-9]+$/.test(key)) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('(?:^|[^a-z0-9])' + escaped + '(?:$|[^a-z0-9])', 'i').test(haystack);
  }
  return haystack.includes(key);
}

function matchProjectForText(title, preview, projects, tags) {
  if (!Array.isArray(projects) || projects.length === 0) return null;
  const hayTitle = String(title || '').toLowerCase();
  const hayPreview = String(preview || '').toLowerCase();
  const tagList = Array.isArray(tags) ? tags.map((t) => String(t || '').trim()) : [];

  // 0. 最高优先级：显式标签 ft-role:<RoleId>（来自 spawn-studio-sessions.mjs / ConversationService）
  const combinedForTag = tagList.join(' ') + ' ' + String(title || '') + ' ' + String(preview || '');
  const roleTagRe = /ft-role:([A-Za-z0-9_-]+)/gi;
  let tm;
  while ((tm = roleTagRe.exec(combinedForTag)) !== null) {
    const roleIdLow = tm[1].toLowerCase();
    const hit = projects.find((p) => p && p.id && p.id.toLowerCase() === roleIdLow);
    if (hit) return hit;
  }

  // 按关键词长度降序匹配，避免短名抢先命中长名；支持 aliases（如 _项目经理_ / _QA_ / _AssetsDev_）
  const candidates = [];
  for (const p of projects) {
    if (!p || !p.id || p.id.toLowerCase() === 'opengameprj') continue;
    const keys = [p.id];
    if (p.name) keys.push(p.name);
    if (Array.isArray(p.aliases)) {
      for (const a of p.aliases) if (a) keys.push(String(a));
    }
    for (const k of keys) {
      const norm = String(k).trim().toLowerCase();
      if (norm) candidates.push({ proj: p, key: norm });
    }
  }
  candidates.sort((a, b) => b.key.length - a.key.length);

  for (const c of candidates) {
    if (textMatchesKey(hayTitle, c.key)) return c.proj;
  }
  for (const c of candidates) {
    if (textMatchesKey(hayPreview, c.key)) return c.proj;
  }
  return projects.find((p) => p.id.toLowerCase() === 'opengameprj') || projects[0];
}

function sliceSessionMessages(messages, opts) {
  const list = Array.isArray(messages) ? messages : [];
  const totalMessages = list.length;
  const o = opts || {};
  const limit = Math.min(100, Math.max(1, parseInt(o.limit, 10) || DEFAULT_WINDOW_LIMIT));
  let start = 0;
  let end = totalMessages;

  if (o.around !== undefined && o.around !== null && o.around !== '') {
    const target = Math.max(0, Math.min(Math.max(0, totalMessages - 1), parseInt(o.around, 10) || 0));
    const half = Math.floor(limit / 2);
    start = Math.max(0, target - half);
    end = Math.min(totalMessages, start + limit);
    if (end - start < limit && start > 0) {
      start = Math.max(0, end - limit);
    }
  } else if (o.before !== undefined && o.before !== null && o.before !== '') {
    const beforeIdx = Math.max(0, Math.min(totalMessages, parseInt(o.before, 10) || 0));
    end = beforeIdx;
    start = Math.max(0, end - limit);
  } else if (o.after !== undefined && o.after !== null && o.after !== '') {
    const afterIdx = Math.max(0, Math.min(totalMessages, parseInt(o.after, 10) || 0));
    start = afterIdx;
    end = Math.min(totalMessages, start + limit);
  } else {
    start = Math.max(0, totalMessages - limit);
    end = totalMessages;
  }

  return {
    messages: list.slice(start, end),
    totalMessages,
    windowStart: start,
    windowEnd: end,
    hasMoreBefore: start > 0,
    hasMoreAfter: end < totalMessages,
  };
}

function buildSearchSnippet(sourceText, queryLower, radius) {
  const clean = String(sourceText || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const idx = clean.toLowerCase().indexOf(queryLower);
  const pad = radius || 38;
  if (idx < 0) return clean.slice(0, pad * 2);
  const start = Math.max(0, idx - pad);
  const end = Math.min(clean.length, idx + queryLower.length + pad);
  return (start > 0 ? '...' : '') + clean.slice(start, end) + (end < clean.length ? '...' : '');
}

function countOccurrences(hayLower, needleLower) {
  if (!hayLower || !needleLower) return 0;
  let count = 0;
  let pos = 0;
  while (true) {
    const hit = hayLower.indexOf(needleLower, pos);
    if (hit < 0) break;
    count++;
    pos = hit + needleLower.length;
  }
  return count;
}

function searchSessionMessages(messages, query, opts) {
  const list = Array.isArray(messages) ? messages : [];
  const q = String(query || '').trim();
  const o = opts || {};
  const includeTools = Boolean(o.includeTools);
  const maxResults = Math.min(300, Math.max(1, parseInt(o.limit, 10) || 150));

  if (!q) {
    return {
      query: '',
      includeTools,
      totalMessages: list.length,
      totalMatches: 0,
      matches: [],
    };
  }

  const qLow = q.toLowerCase();
  const matches = [];

  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (!m) continue;
    // 跳过内部历史分割/折叠系统提示条，只检索真实对话内容
    if (m.role === 'system' && /^(hist_div_|hist_trunc_)/.test(String(m.id || ''))) continue;

    const mainText = String(m.text || '') + (m.error ? ('\n' + String(m.error)) : '');
    const mainLower = mainText.toLowerCase();
    const mainHits = countOccurrences(mainLower, qLow);
    let toolHits = 0;
    let firstToolHitText = '';

    if (includeTools && Array.isArray(m.tools) && m.tools.length) {
      for (const t of m.tools) {
        if (!t) continue;
        const parts = [];
        if (t.name) parts.push(String(t.name));
        if (t.parameters !== undefined && t.parameters !== null) {
          parts.push(typeof t.parameters === 'string' ? t.parameters : JSON.stringify(t.parameters));
        }
        if (t.input !== undefined && t.input !== null) {
          parts.push(typeof t.input === 'string' ? t.input : JSON.stringify(t.input));
        }
        if (t.output !== undefined && t.output !== null && t.output !== '') {
          parts.push(typeof t.output === 'string' ? t.output : JSON.stringify(t.output));
        }
        if (t.error !== undefined && t.error !== null && t.error !== '') {
          parts.push(typeof t.error === 'string' ? t.error : JSON.stringify(t.error));
        }
        const joined = parts.join(' ');
        const hits = countOccurrences(joined.toLowerCase(), qLow);
        if (hits > 0) {
          toolHits += hits;
          if (!firstToolHitText) firstToolHitText = joined;
        }
      }
    }

    const totalHits = mainHits + toolHits;
    if (totalHits > 0) {
      const matchedInTool = mainHits === 0 && toolHits > 0;
      const snippetSource = matchedInTool ? firstToolHitText : mainText;
      matches.push({
        index: i,
        id: m.id || ('idx_' + i),
        role: m.role || 'assistant',
        ts: Number(m.ts) || 0,
        origin: m.origin || '',
        matchCount: totalHits,
        matchedInTool,
        snippet: buildSearchSnippet(snippetSource, qLow, 40),
      });
    }
  }

  return {
    query: q,
    includeTools,
    totalMessages: list.length,
    totalMatches: matches.length,
    matches: matches.slice(0, maxResults),
  };
}

function cleanOutlineSnippet(raw, maxLen) {
  let s = String(raw || '');
  // 去掉附图自动附加路径与常见 Markdown 符号，提取可读摘要
  s = s.replace(/\[附图路径：[^\]]*\]/g, '[图片] ');
  s = s.replace(/```[\s\S]*?```/g, ' [代码] ');
  s = s.replace(/`([^`]*)`/g, '$1');
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '[$1]');
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  s = s.replace(/^#{1,6}\s+/gm, '');
  s = s.replace(/[*_~>]+/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  const limit = maxLen || 80;
  if (s.length > limit) return s.slice(0, limit - 1) + '…';
  return s;
}

function computeSessionContextStats(messages) {
  const list = Array.isArray(messages) ? messages : [];
  let turnCount = 0;
  let totalChars = 0;
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (!m) continue;
    if (m.role === 'user') turnCount += 1;
    if (m.text) totalChars += String(m.text).length;
    if (m.error) totalChars += String(m.error).length;
    if (Array.isArray(m.tools)) {
      for (let j = 0; j < m.tools.length; j++) {
        const t = m.tools[j];
        if (!t) continue;
        const pVal = t.parameters !== undefined ? t.parameters : t.args;
        if (pVal) totalChars += Math.min(2000, typeof pVal === 'string' ? pVal.length : JSON.stringify(pVal).length);
        const oVal = t.output !== undefined ? t.output : t.result;
        if (oVal) totalChars += Math.min(2000, typeof oVal === 'string' ? oVal.length : JSON.stringify(oVal).length);
      }
    }
  }
  return {
    messageCount: list.length,
    turnCount,
    totalChars,
    approxTokens: Math.round(totalChars / 2.6),
  };
}

function buildSessionOutline(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const turns = [];
  let curTurn = null;

  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (!m) continue;
    if (m.role === 'system') continue;
    if (m.role === 'user') {
      curTurn = {
        turn: turns.length + 1,
        msgIndex: i,
        msgId: m.id || ('idx_' + i),
        ts: Number(m.ts) || 0,
        q: cleanOutlineSnippet(m.text, 76) || '（空白提问）',
        a: '',
        answerMsgId: '',
        answerMsgIndex: -1,
      };
      turns.push(curTurn);
    } else if (m.role === 'assistant') {
      if (!curTurn) {
        curTurn = {
          turn: turns.length + 1,
          msgIndex: i,
          msgId: m.id || ('idx_' + i),
          ts: Number(m.ts) || 0,
          q: '（助手回复）',
          a: '',
          answerMsgId: '',
          answerMsgIndex: -1,
        };
        turns.push(curTurn);
      }
      const txt = cleanOutlineSnippet(m.text, 160);
      let fallback = '';
      if (!txt) {
        if (m.error) fallback = '错误：' + cleanOutlineSnippet(m.error, 120);
        else if (m.status === 'RUNNING') fallback = '正在思考与调用工具...';
        else if (m.status === 'INTERRUPTED' || m.status === 'CANCELED') fallback = '（该回合已中断）';
        else if (Array.isArray(m.tools) && m.tools.length) fallback = '（已调用 ' + m.tools.length + ' 项工具）';
      }
      const piece = txt || fallback;
      if (piece) {
        curTurn.a = curTurn.a ? cleanOutlineSnippet(curTurn.a + ' ' + piece, 160) : piece;
      }
      if (!curTurn.answerMsgId) {
        curTurn.answerMsgId = m.id || ('idx_' + i);
        curTurn.answerMsgIndex = i;
      }
    }
  }

  return {
    totalTurns: turns.length,
    totalMessages: list.length,
    contextStats: computeSessionContextStats(list),
    turns,
  };
}

function formatDurationLabel(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 60) return n.toFixed(1) + 's';
  const totalSec = Math.round(n);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const remSec = totalSec % 60;
  if (hrs > 0) return hrs + 'h ' + String(mins).padStart(2, '0') + 'm';
  return mins + 'm ' + String(remSec).padStart(2, '0') + 's';
}

function formatTokenLabel(n) {
  const v = Number(n) || 0;
  if (v >= 1000000) return (v / 1000000).toFixed(1) + 'M';
  if (v >= 1000) return (v / 1000).toFixed(1) + 'k';
  return String(Math.round(v));
}

function resolveTurnDurationSeconds(reportedSec, startTs, endTs) {
  const hasWall = Number(startTs) > 0 && Number(endTs) >= Number(startTs);
  const wallSec = hasWall ? Math.max(0.1, Number(((Number(endTs) - Number(startTs)) / 1000).toFixed(1))) : 0;
  const rep = typeof reportedSec === 'number' && Number.isFinite(reportedSec) && reportedSec > 0 ? reportedSec : 0;
  if (hasWall) {
    // agy CLI 的 result.duration_seconds 常为整个会话从创建至今的总跨度（可达数天/几十万秒），
    // 仅当其与本轮真实墙钟耗时吻合（<= wallSec + 2s）时采用，否则一律使用本轮真实墙钟耗时。
    if (rep > 0 && rep <= wallSec + 2) return Number(rep.toFixed(1));
    return wallSec;
  }
  return rep > 0 ? Number(rep.toFixed(1)) : 0;
}

function computeTurnUsage(resultUsage, prevSessionUsage, stepUsage, transcriptTurnUsage) {
  if (transcriptTurnUsage && (Number(transcriptTurnUsage.total_tokens) > 0 || Number(transcriptTurnUsage.cache_read_tokens) > 0)) {
    return {
      input_tokens: Number(transcriptTurnUsage.input_tokens) || 0,
      output_tokens: Number(transcriptTurnUsage.output_tokens) || 0,
      cache_read_tokens: Number(transcriptTurnUsage.cache_read_tokens) || 0,
      total_tokens: Number(transcriptTurnUsage.total_tokens) || ((Number(transcriptTurnUsage.input_tokens) || 0) + (Number(transcriptTurnUsage.output_tokens) || 0)),
    };
  }
  if (resultUsage && typeof resultUsage === 'object') {
    const rIn = Number(resultUsage.input_tokens) || 0;
    const rOut = Number(resultUsage.output_tokens) || 0;
    const rCache = Number(resultUsage.cache_read_tokens) || 0;
    const rTot = Number(resultUsage.total_tokens) || (rIn + rOut);
    if (prevSessionUsage && typeof prevSessionUsage === 'object') {
      const pIn = Number(prevSessionUsage.input_tokens) || 0;
      const pOut = Number(prevSessionUsage.output_tokens) || 0;
      const pCache = Number(prevSessionUsage.cache_read_tokens) || 0;
      const pTot = Number(prevSessionUsage.total_tokens) || (pIn + pOut);
      if (rTot >= pTot && rCache >= pCache) {
        const dIn = Math.max(0, rIn - pIn);
        const dOut = Math.max(0, rOut - pOut);
        const dCache = Math.max(0, rCache - pCache);
        const dTot = Math.max(dIn + dOut, rTot - pTot);
        if (dTot > 0 || dCache > 0) {
          return {
            input_tokens: dIn,
            output_tokens: dOut,
            cache_read_tokens: dCache,
            total_tokens: dTot,
          };
        }
      }
    }
    if (stepUsage && typeof stepUsage === 'object') {
      const sIn = Number(stepUsage.input_tokens) || 0;
      const sOut = Number(stepUsage.output_tokens) || 0;
      const sCache = Number(stepUsage.cache_read_tokens) || 0;
      const sTot = Number(stepUsage.total_tokens) || (sIn + sOut);
      if (sTot > 0 && sTot < rTot) {
        return {
          input_tokens: sIn,
          output_tokens: sOut,
          cache_read_tokens: sCache,
          total_tokens: sTot,
        };
      }
    }
    const likelyCumulative = !prevSessionUsage && (rTot >= 300000 || rCache >= 1000000);
    const out = {
      input_tokens: rIn,
      output_tokens: rOut,
      cache_read_tokens: rCache,
      total_tokens: rTot,
    };
    if (likelyCumulative) out.cumulative = true;
    return out;
  }
  return stepUsage || null;
}

function buildSlashCommandReply(userText, durationSec, usage, status) {
  if (String(status || '').toUpperCase() === 'ERROR') return '';
  const trimmed = String(userText || '').trim();
  if (!trimmed.startsWith('/')) return '';
  const durLabel = formatDurationLabel(durationSec);
  const tokPart = (usage && !usage.cumulative && Number(usage.total_tokens) > 0)
    ? (' · 消耗 ' + formatTokenLabel(usage.total_tokens) + ' tokens')
    : '';
  if (/^\/compact(?:\s|$)/i.test(trimmed)) {
    const metaPart = durLabel ? ('（耗时 ' + durLabel + tokPart + '）') : (tokPart ? ('（' + tokPart.slice(3) + '）') : '');
    return '✅ 上下文压缩已完成' + metaPart + '。\n\n已生成新的上下文摘要检查点，后续对话将基于压缩后的精简记忆继续。';
  }
  const m = /^\/([a-z][a-z0-9_-]*)(?:\s|$)/i.exec(trimmed);
  if (m) {
    const metaPart = durLabel ? ('（耗时 ' + durLabel + '）') : '';
    return '✅ 命令 `/' + m[1] + '` 已执行完成' + metaPart + '。';
  }
  return '';
}

function sanitizePersistedMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages.map((m, idx) => {
    if (!m || typeof m !== 'object') return m;
    let changed = false;
    let nextStatus = m.status;
    if (String(m.status || '').toUpperCase() === 'RUNNING') {
      nextStatus = 'INTERRUPTED';
      changed = true;
    }
    let nextDuration = m.durationSeconds;
    if (m.role === 'assistant' && m.ts && m.completedTs && m.completedTs >= m.ts && typeof m.durationSeconds === 'number') {
      const fixedDur = resolveTurnDurationSeconds(m.durationSeconds, m.ts, m.completedTs);
      if (Math.abs(fixedDur - m.durationSeconds) > 2) {
        nextDuration = fixedDur;
        changed = true;
      }
    }
    let nextUsage = m.usage;
    if (m.role === 'assistant' && !m.fromHistory && m.usage && typeof m.usage === 'object' && !m.usage.cumulative) {
      const uTot = Number(m.usage.total_tokens) || 0;
      const uCache = Number(m.usage.cache_read_tokens) || 0;
      if (uTot >= 300000 || uCache >= 1000000) {
        nextUsage = Object.assign({}, m.usage, { cumulative: true });
        changed = true;
      }
    }
    let nextText = m.text;
    if (
      m.role === 'assistant' &&
      !String(m.text || '').trim() &&
      String(nextStatus || '').toUpperCase() === 'SUCCESS' &&
      (!Array.isArray(m.tools) || m.tools.length === 0) &&
      idx > 0 &&
      messages[idx - 1] &&
      messages[idx - 1].role === 'user'
    ) {
      const synth = buildSlashCommandReply(messages[idx - 1].text, nextDuration, nextUsage, nextStatus);
      if (synth) {
        nextText = synth;
        changed = true;
      }
    }
    let nextTools = m.tools;
    if (Array.isArray(m.tools) && m.tools.length) {
      let toolsChanged = false;
      const mappedTools = m.tools.map((t) => {
        if (!t || typeof t !== 'object') return t;
        const st = String(t.state || '').toUpperCase();
        if (!t.error && st && st !== 'DONE' && st !== 'INTERRUPTED' && st !== 'CANCELED') {
          toolsChanged = true;
          return Object.assign({}, t, { state: 'INTERRUPTED' });
        }
        return t;
      });
      if (toolsChanged) {
        nextTools = mappedTools;
        changed = true;
      }
    }
    if (!changed) return m;
    return Object.assign({}, m, {
      status: nextStatus,
      durationSeconds: nextDuration,
      usage: nextUsage,
      text: nextText,
      tools: nextTools,
    });
  });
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

function createAntigravityAdapter(options) {
  const opts = options || {};
  const configFile = opts.configFile || opts.configPath || CONFIG_FILE;
  const sessionsFile = opts.sessionsFile || SESSIONS_FILE;
  const readStateFile = opts.readStateFile || (opts.sessionsFile ? path.join(path.dirname(opts.sessionsFile), 'ag_read_state.json') : READ_STATE_FILE);
  const sessionProfilesDir = opts.sessionProfilesDir || (opts.sessionsFile ? path.join(path.dirname(opts.sessionsFile), 'session-profiles') : SESSION_PROFILES_DIR);
  const sessionProfileCache = new Map();

  function getSessionProfileKey(s) {
    if (!s || typeof s !== 'object') return '';
    return sanitizeSessionProfileKey(s.conversationId) || sanitizeSessionProfileKey(s.id);
  }

  function getSessionProfileFilePath(safeKey) {
    const k = sanitizeSessionProfileKey(safeKey);
    if (!k) return '';
    return path.join(sessionProfilesDir, k + '.json');
  }

  function readSessionProfileFromDisk(safeKey) {
    const fp = getSessionProfileFilePath(safeKey);
    if (!fp) return null;
    try {
      if (!fs.existsSync(fp)) return null;
      const raw = fs.readFileSync(fp, 'utf8');
      const parsed = JSON.parse(raw);
      return normalizeSessionProfile(parsed, safeKey);
    } catch (e) {
      return null;
    }
  }

  function readSessionProfile(s) {
    const primaryKey = getSessionProfileKey(s);
    if (!primaryKey) return normalizeSessionProfile(null, '');
    if (sessionProfileCache.has(primaryKey)) {
      return sessionProfileCache.get(primaryKey);
    }
    let loaded = opts.disablePersistence ? null : readSessionProfileFromDisk(primaryKey);
    // 若会话刚绑定 conversationId，尝试兼容读取旧 sessionId 下的配置
    if (!loaded && !opts.disablePersistence && s && s.id) {
      const fallbackKey = sanitizeSessionProfileKey(s.id);
      if (fallbackKey && fallbackKey !== primaryKey) {
        const oldProf = readSessionProfileFromDisk(fallbackKey);
        if (oldProf) {
          loaded = normalizeSessionProfile(oldProf, primaryKey);
        }
      }
    }
    const prof = loaded || normalizeSessionProfile(null, primaryKey);
    sessionProfileCache.set(primaryKey, prof);
    return prof;
  }

  function writeSessionProfile(s, patch) {
    const primaryKey = getSessionProfileKey(s);
    if (!primaryKey) return normalizeSessionProfile(null, '');
    const existing = readSessionProfile(s);
    const next = mergeSessionProfilePatch(existing, patch, primaryKey);
    sessionProfileCache.set(primaryKey, next);
    if (!opts.disablePersistence) {
      const fp = getSessionProfileFilePath(primaryKey);
      if (fp) {
        try {
          if (!fs.existsSync(sessionProfilesDir)) fs.mkdirSync(sessionProfilesDir, { recursive: true });
          atomicStore.atomicWriteFile(fp, JSON.stringify(next, null, 2), { encoding: 'utf8' }).catch((err) => {
            log('[ag] writeSessionProfile error (' + primaryKey + '): ' + (err && err.message ? err.message : String(err)));
          });
        } catch (e) {
          log('[ag] writeSessionProfile mkdir/write error: ' + e.message);
        }
      }
    }
    return next;
  }
  const uiFile = opts.uiFile || UI_FILE;
  const desktopDataDir = opts.desktopDataDir || path.join(os.homedir(), '.gemini', 'antigravity');
  const cliDataDir = opts.cliDataDir || path.join(os.homedir(), '.gemini', 'antigravity-cli');
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const spawnFn = opts.spawnFn || spawn;
  const dshSpawnFn = opts.dshSpawnFn || spawnFn;
  const dshWebClient = opts.dshWebClient || dshWebClientMod.createDshWebClient({
    dshTarget: opts.dshTarget,
    dshToken: opts.dshToken,
    dshTokenFile: opts.dshTokenFile,
    dshTokenProvider: opts.dshTokenProvider,
    fetchFn: opts.dshFetchFn,
    waitSliceMs: opts.dshWaitSliceMs,
    log,
  });
  const dshLiveStatusMap = new Map(); // dshSessionId -> { running, updatedAt, cursor, title, blank }
  const dshSsePollers = new Map(); // adapterSessionId -> intervalHandle
  let dshLiveStatusFetchedAt = 0;
  let dshLiveStatusInFlight = null;
  const dshLiveStatusTtlMs = Math.max(300, Number(opts.dshLiveStatusTtlMs) || 1500);
  const dshSsePollIntervalMs = Math.max(400, Number(opts.dshSsePollIntervalMs) || 2000);
  const codexSpawnFn = opts.codexSpawnFn || spawnFn;
  const execFileFn = opts.execFileFn || execFile;

  function isCodexRole(roleId, projObj) {
    if (projObj && (projObj.engine === 'agy' || projObj.engine === 'dsh')) return false;
    if (projObj && (projObj.engine === 'codex' || String(projObj.platform || '').trim().toLowerCase() === 'codex')) return true;
    return false;
  }

  function isDshRole(roleId, projObj) {
    if (projObj && (projObj.engine === 'agy' || projObj.engine === 'codex')) return false;
    if (projObj && (projObj.engine === 'dsh' || String(projObj.platform || '').trim().toLowerCase() === 'dsh')) return true;
    const rid = String(roleId || '').trim();
    if (!rid) return false;
    return /^(?:FeiTuCart|(?:PM_Ops|Dev|Designer|Art|QA)_FeiTuCart)$/i.test(rid);
  }

  function canLaunchCodex() {
    return Boolean(opts.codexSpawnFn || codexHeadless.resolveCodexLaunchSpec(opts));
  }

  function resolveVirtualDshRoleProject(roleId) {
    const rid = String(roleId || '').trim();
    if (!/^FeiTuCart$/i.test(rid)) return null;
    const candidates = [];
    const cfg = loadConfig();
    if (Array.isArray(cfg.workspaces)) {
      for (const w of cfg.workspaces) {
        if (w && w.cwd) candidates.push(w.cwd);
      }
    }
    if (cfg && cfg.default_cwd) candidates.push(cfg.default_cwd);
    const inboxDir = getInboxDir();
    if (inboxDir) {
      candidates.push(path.dirname(path.dirname(inboxDir)));
    }
    for (const root of candidates) {
      if (!root) continue;
      const cartDir = path.join(root, 'FeiTuCart');
      try {
        if (fs.existsSync(cartDir) && fs.statSync(cartDir).isDirectory()) {
          return {
            id: 'FeiTuCart',
            name: '废土狂飙 (DSH)',
            cwd: cartDir,
            engine: 'dsh',
            platform: 'dsh',
          };
        }
      } catch (e) {}
    }
    return null;
  }

  function shouldUseDshWebRpc() {
    if (opts.disableDshWebRpc) return false;
    if (opts.dshWebClient) return true;
    if (opts.dshSpawnFn) return false;
    return Boolean(dshWebClient && dshWebClient.readToken());
  }

  function canLaunchDsh() {
    return Boolean(shouldUseDshWebRpc() || opts.dshSpawnFn || dshHeadless.resolveDshLaunchSpec(opts));
  }

  const experimentMode = Boolean(opts.experimentMode);
  const experimentLabel = String(opts.experimentLabel || (experimentMode ? 'Multi-Harness 实验服' : '')).trim();
  const harnessPrefsFile = opts.harnessPrefsFile || (opts.sessionsFile ? path.join(path.dirname(opts.sessionsFile), 'harness_prefs.json') : '');
  let cachedDefaultHarness = '';

  function getDefaultHarness() {
    if (cachedDefaultHarness) return cachedDefaultHarness;
    if (opts.defaultHarness) {
      return harnessesMod.normalizeHarnessId(opts.defaultHarness, 'agy');
    }
    if (harnessPrefsFile && !opts.disablePersistence) {
      try {
        if (fs.existsSync(harnessPrefsFile)) {
          const parsed = JSON.parse(fs.readFileSync(harnessPrefsFile, 'utf8'));
          if (parsed && parsed.defaultHarness) {
            return harnessesMod.normalizeHarnessId(parsed.defaultHarness, 'agy');
          }
        }
      } catch (e) {}
    }
    const cfg = loadConfig();
    if (cfg && cfg.default_harness) {
      return harnessesMod.normalizeHarnessId(cfg.default_harness, 'agy');
    }
    return 'agy';
  }

  function setDefaultHarness(engineRaw) {
    const next = harnessRegistry ? harnessRegistry.normalizeHarnessId(engineRaw, '') : harnessesMod.normalizeHarnessId(engineRaw, '');
    if (!next) {
      const err = new Error('不支持的 Harness 引擎：' + String(engineRaw || '(空)'));
      err.statusCode = 400;
      throw err;
    }
    cachedDefaultHarness = next;
    if (!opts.disablePersistence) {
      if (harnessPrefsFile) {
        try {
          const dir = path.dirname(harnessPrefsFile);
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          atomicStore.atomicWriteFileSync(harnessPrefsFile, JSON.stringify({ defaultHarness: next, updatedAt: Date.now() }, null, 2), { encoding: 'utf8' });
        } catch (e) {
          log('[ag] write harnessPrefsFile error: ' + e.message);
        }
      } else {
        try {
          mutateAntigravityConfig((agCfg) => {
            agCfg.default_harness = next;
          });
        } catch (e) {
          log('[ag] persist default_harness to config error: ' + e.message);
        }
      }
    }
    return next;
  }

  let cachedDshModelCatalog = null;
  let cachedDshModelCatalogAt = 0;
  async function getDshModelCatalog(force) {
    if (!shouldUseDshWebRpc() || !dshWebClient || typeof dshWebClient.getModelCatalog !== 'function') {
      return null;
    }
    const now = Date.now();
    if (!force && cachedDshModelCatalog && (now - cachedDshModelCatalogAt) < 60000) {
      return cachedDshModelCatalog;
    }
    try {
      const cat = await dshWebClient.getModelCatalog();
      cachedDshModelCatalog = cat;
      cachedDshModelCatalogAt = now;
      return cat;
    } catch (e) {
      return cachedDshModelCatalog;
    }
  }

  const openAiCompatClient = opts.openAiCompatClient || openAiCompatMod.createOpenAiCompatClient({
    getConfig: () => loadConfig(),
    fetchFn: opts.openAiFetchFn,
    env: opts.openAiEnv,
  });

  const harnessRegistry = harnessesMod.createHarnessRegistry({
    getAgyVersion: () => getAgyVersion(),
    resolveAgyBin: () => resolveAgyBin(),
    hasCustomAgySpawn: Boolean(opts.spawnFn),
    getDefaultAgyModel: () => String((loadConfig().default_model) || ''),
    listAgyModels: (force) => listModels(force),
    shouldUseDshWebRpc,
    canLaunchDsh,
    getDshModelCatalog,
    dshTarget: opts.dshTarget || 'http://127.0.0.1:3080',
    canLaunchCodex,
    resolveCodexHome: () => codexHeadless.resolveCodexHome(opts),
    resolveCodexSpec: () => codexHeadless.resolveCodexLaunchSpec(opts),
    getOpenAiCompatProviders: () => openAiCompatClient.getProviders(),
    listOpenAiCompatModels: (force) => openAiCompatClient.listModels(force),
    customDrivers: opts.customHarnessDrivers,
  });

  let cachedHarnessGroups = null;
  let cachedHarnessGroupsAt = 0;
  function getExternalHarnessGroups(force) {
    if (opts.disableExternalHarnessDiscovery) return [];
    const now = Date.now();
    if (!force && cachedHarnessGroups && (now - cachedHarnessGroupsAt) < 5000) {
      return cachedHarnessGroups;
    }
    try {
      cachedHarnessGroups = harnessDiscoveryMod.discoverExternalHarnessGroups(opts, dshLiveStatusMap);
      cachedHarnessGroupsAt = now;
    } catch (e) {
      log('[ag] discoverExternalHarnessGroups error: ' + (e && e.message));
      if (!cachedHarnessGroups) cachedHarnessGroups = [];
    }
    return cachedHarnessGroups;
  }

  function syncSessionHarnessThread(s) {
    if (!s || typeof s !== 'object') return;
    if (!s.harnessThreads || typeof s.harnessThreads !== 'object') s.harnessThreads = {};
    if (s.engine && s.engine !== 'agy') {
      const eng = harnessRegistry.normalizeHarnessId(s.engine, 'agy');
      if (s.conversationId) s.harnessThreads[eng] = String(s.conversationId);
      return;
    }
    const eng = harnessRegistry.normalizeHarnessId(s.engine, 'agy');
    if (s.conversationId) {
      s.harnessThreads[eng] = String(s.conversationId);
    }
  }
  let cachedHostDesktopName = null;
  function detectWindowsDesktopName() {
    if (process.platform !== 'win32') return 'Default';
    if (cachedHostDesktopName !== null) return cachedHostDesktopName;
    try {
      const psCmd = "Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;using System.Text;public class DskChk{[DllImport(\"user32.dll\")]public static extern IntPtr GetThreadDesktop(uint t);[DllImport(\"kernel32.dll\")]public static extern uint GetCurrentThreadId();[DllImport(\"user32.dll\",CharSet=CharSet.Unicode)]public static extern bool GetUserObjectInformation(IntPtr h,int i,StringBuilder b,int l,out int n);}';$b=New-Object System.Text.StringBuilder 128;$n=0;[void][DskChk]::GetUserObjectInformation([DskChk]::GetThreadDesktop([DskChk]::GetCurrentThreadId()),2,$b,128,[ref]$n);$b.ToString()";
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], {
        encoding: 'utf8',
        timeout: 2500,
        windowsHide: true,
      }).trim();
      cachedHostDesktopName = out || 'Default';
    } catch (e) {
      cachedHostDesktopName = 'Default';
    }
    return cachedHostDesktopName;
  }

  const openDirFn = typeof opts.openDirFn === 'function' ? opts.openDirFn : (dirPath) => {
    const resolved = path.resolve(String(dirPath));
    if (process.platform === 'win32') {
      const desktopName = detectWindowsDesktopName();
      if (desktopName && desktopName.toLowerCase() !== 'default') {
        const startBat = path.join(ROOT_DIR, 'start_remote_all.bat');
        const err = new Error('当前 3200 服务运行在隔离桌面（' + desktopName + '），Windows 无法向主桌面弹窗。请在电脑桌面双击 ' + startBat + ' 重启一次即可恢复！');
        err.statusCode = 409;
        throw err;
      }
      const child = spawnFn('explorer.exe', [resolved], { detached: true, stdio: 'ignore', windowsHide: false });
      if (child && typeof child.unref === 'function') child.unref();
      return true;
    }
    const bin = process.platform === 'darwin' ? 'open' : 'xdg-open';
    const child = spawnFn(bin, [resolved], { detached: true, stdio: 'ignore', windowsHide: false });
    if (child && typeof child.unref === 'function') child.unref();
    return true;
  };

  const sessions = new Map();
  let cachedConfig = null;
  let cachedConfigMtime = -1;
  let cachedModels = null;
  let cachedModelsAt = 0;
  let cachedVersion = null;
  let cachedUiHtml = null;
  let cachedUiMtime = -1;
  let cachedUiBundle = null;
  let cachedCliConvList = null;
  let cachedCliConvListAt = 0;
  let cachedCliConvListInflight = null;
  const CLI_LIST_CACHE_TTL_MS = opts.cliListCacheTtlMs != null ? Number(opts.cliListCacheTtlMs) : 20000;
  let persistTimer = null;
  let persistInFlight = false;
  let persistDirty = false;
  const disableAutoRetry = Boolean(opts.disableAutoRetry);
  const autoRetryMaxRetries = opts.autoRetryMaxRetries != null ? Number(opts.autoRetryMaxRetries) : retryPolicy.DEFAULT_MAX_RETRIES;
  const autoRetryDelaysMs = Array.isArray(opts.autoRetryDelaysMs) && opts.autoRetryDelaysMs.length
    ? opts.autoRetryDelaysMs
    : retryPolicy.DEFAULT_RETRY_DELAYS_MS;

  function isSessionManagedByAutoDriver(sid) {
    if (!sid) return false;
    try {
      const checkSlot = (drv) => {
        if (!drv || typeof drv.getStatus !== 'function') return false;
        const st = drv.getStatus().state;
        if (!st || st.status !== 'RUNNING' || !Array.isArray(st.activeDispatches)) return false;
        return st.activeDispatches.some((d) => d && d.sessionId === sid);
      };
      if (typeof autoDriver !== 'undefined' && checkSlot(autoDriver)) return true;
      if (typeof projectDriverSlots !== 'undefined') {
        for (const drv of projectDriverSlots.values()) {
          if (checkSlot(drv)) return true;
        }
      }
    } catch (e) {}
    return false;
  }

  function ensureRetryState(s) {
    if (!s._retryState) {
      s._retryState = { failures: [], timer: null, nextRetryAt: 0, pendingAttempt: 0 };
    }
    return s._retryState;
  }

  function cancelPendingAutoRetry(s, resetFailures) {
    if (!s || !s._retryState) return false;
    const hadTimer = Boolean(s._retryState.timer);
    if (s._retryState.timer) {
      clearTimeout(s._retryState.timer);
      s._retryState.timer = null;
    }
    s._retryState.nextRetryAt = 0;
    s._retryState.pendingAttempt = 0;
    if (resetFailures) {
      s._retryState.failures = [];
    }
    return hadTimer;
  }

  function maybeScheduleDirectAutoRetry(s, rawErrorText, ctx) {
    if (!s || disableAutoRetry || autoRetryMaxRetries <= 0) return null;
    if (!s._hasUserTurn || s._userCanceled) return null;
    if (isSessionManagedByAutoDriver(s.id)) return null;
    const rs = ensureRetryState(s);
    if (rs.timer) return null;
    const cls = retryPolicy.classifyFailureReason(rawErrorText || s._lastStderr || '', ctx || {});
    const decision = retryPolicy.evaluateRetryDecision(rs.failures, cls, {
      maxRetries: autoRetryMaxRetries,
      delaysMs: autoRetryDelaysMs,
    });
    rs.failures = decision.history;

    if (!decision.shouldRetry) {
      if (decision.giveUpKind === 'SAME_REASON_EXHAUSTED' || decision.giveUpKind === 'MAX_RETRIES_EXHAUSTED' || decision.giveUpKind === 'NON_RETRYABLE') {
        if (decision.giveUpKind !== 'NON_RETRYABLE' || rs.failures.length > 1) {
          const stopMsg = {
            id: 'm_' + crypto.randomBytes(6).toString('hex'),
            role: 'system',
            text: '🛑 ' + decision.summary,
            ts: Date.now(),
          };
          appendMessage(s, stopMsg);
          broadcast(s, 'status', {
            status: s.status,
            processActive: false,
            autoRetry: { pending: false, exhausted: true, giveUpKind: decision.giveUpKind, reasonCode: cls.code },
            message: stopMsg,
            session: serializeSessionSummary(s),
          });
          persistSessions();
        }
      }
      cancelPendingAutoRetry(s, true);
      return decision;
    }

    rs.pendingAttempt = decision.retryAttempt;
    rs.nextRetryAt = Date.now() + decision.delayMs;
    const delaySec = Math.max(1, Math.round(decision.delayMs / 1000));
    const noticeMsg = {
      id: 'm_' + crypto.randomBytes(6).toString('hex'),
      role: 'system',
      text: '⏳ ' + decision.summary + '（等待 ' + delaySec + 's · 点击「停止」或发新消息可取消）',
      ts: Date.now(),
    };
    appendMessage(s, noticeMsg);
    broadcast(s, 'status', {
      status: s.status,
      processActive: false,
      autoRetry: {
        pending: true,
        attempt: decision.retryAttempt,
        maxRetries: decision.maxRetries,
        delayMs: decision.delayMs,
        nextRetryAt: rs.nextRetryAt,
        reasonCode: cls.code,
        reasonLabel: cls.label,
      },
      message: noticeMsg,
      session: serializeSessionSummary(s),
    });
    persistSessions();

    rs.timer = setTimeout(() => {
      rs.timer = null;
      rs.nextRetryAt = 0;
      if (!sessions.has(s.id) || s.status === 'running' || s._userCanceled || isSessionManagedByAutoDriver(s.id)) {
        return;
      }
      const resumePrompt = retryPolicy.buildRetryResumePrompt({
        retryAttempt: decision.retryAttempt,
        maxRetries: decision.maxRetries,
        classification: decision.classification,
        sameReasonCount: decision.sameReasonCount,
      });
      try {
        log('[ag] auto-retry #' + decision.retryAttempt + '/' + decision.maxRetries + ' [' + s.id + '] reason=' + cls.code);
        sendUserMessage(s, resumePrompt, { isAutoRetry: true });
      } catch (retryErr) {
        log('[ag] auto-retry dispatch error [' + s.id + ']: ' + (retryErr && retryErr.message));
      }
    }, decision.delayMs);
    if (rs.timer && typeof rs.timer.unref === 'function') rs.timer.unref();
    return decision;
  }

  function loadConfig() {
    try {
      const st = fs.statSync(configFile);
      if (cachedConfig && st.mtimeMs === cachedConfigMtime) return cachedConfig;
      const raw = fs.readFileSync(configFile, 'utf8');
      const parsed = JSON.parse(raw);
      cachedConfig = (parsed && parsed.antigravity) || {};
      cachedConfigMtime = st.mtimeMs;
      return cachedConfig;
    } catch (e) {
      return cachedConfig || {};
    }
  }

  function mutateAntigravityConfig(mutator) {
    let full = {};
    try {
      if (fs.existsSync(configFile)) {
        full = JSON.parse(fs.readFileSync(configFile, 'utf8')) || {};
      }
    } catch (e) {
      throw new Error('读取 config.json 失败：' + e.message);
    }
    if (!full.antigravity || typeof full.antigravity !== 'object') full.antigravity = {};
    if (!Array.isArray(full.antigravity.projects)) full.antigravity.projects = [];
    const result = mutator(full.antigravity);
    atomicStore.atomicWriteFileSync(configFile, JSON.stringify(full, null, 4), { encoding: 'utf8' });
    cachedConfig = full.antigravity;
    cachedConfigMtime = -1;
    return result;
  }

  function addWorkspaceProject(params) {
    const rawCwd = String((params && params.cwd) || '').trim();
    if (!rawCwd) throw new Error('工作区目录路径不能为空');
    const resolvedCwd = path.resolve(rawCwd);
    const createIfMissing = Boolean(params && params.createIfMissing);
    if (!fs.existsSync(resolvedCwd)) {
      if (createIfMissing) {
        fs.mkdirSync(resolvedCwd, { recursive: true });
      } else {
        throw new Error('目录不存在（可勾选“不存在时自动创建”）：' + resolvedCwd);
      }
    } else if (!fs.statSync(resolvedCwd).isDirectory()) {
      throw new Error('指定路径不是目录：' + resolvedCwd);
    }

    const baseName = path.basename(resolvedCwd) || 'workspace';
    const rawId = String((params && params.id) || '').trim() || baseName;
    const id = rawId.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || ('ws_' + crypto.randomBytes(3).toString('hex'));
    const name = String((params && params.name) || '').trim() || baseName;
    const syncFile = String((params && params.syncFile) || '').trim();
    const aliases = Array.isArray(params && params.aliases)
      ? params.aliases.map((x) => String(x || '').trim()).filter(Boolean)
      : [];

    const entry = { id, name, cwd: resolvedCwd };
    if (aliases.length) entry.aliases = aliases;
    if (syncFile) entry.sync_file = path.resolve(syncFile);

    mutateAntigravityConfig((ag) => {
      if (ag.projects.some((p) => p && String(p.id).toLowerCase() === id.toLowerCase())) {
        const err = new Error('工作区 ID 已存在：' + id);
        err.statusCode = 409;
        throw err;
      }
      // 插入到 openGamePrj 根目录之前，便于快速访问
      const rootIdx = ag.projects.findIndex((p) => p && String(p.id).toLowerCase() === 'opengameprj');
      if (rootIdx >= 0) ag.projects.splice(rootIdx, 0, entry);
      else ag.projects.push(entry);
      if (Array.isArray(ag.workspaces) && ag.workspaces.length > 0) {
        const cwdKey = normalizeCwdKey(resolvedCwd);
        const dupWs = ag.workspaces.some((w) => w && (String(w.id).toLowerCase() === id.toLowerCase() || normalizeCwdKey(w.cwd) === cwdKey));
        if (!dupWs) {
          ag.workspaces.push({ id, name, cwd: resolvedCwd });
        }
      }
    });
    log('[ag] added workspace project: ' + id + ' -> ' + resolvedCwd);
    return getProjects().find((p) => p.id === id) || entry;
  }

  function removeWorkspaceProject(id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw new Error('工作区 ID 不能为空');
    let removed = false;
    mutateAntigravityConfig((ag) => {
      const before = ag.projects.length;
      ag.projects = ag.projects.filter((p) => !p || p.id !== cleanId);
      removed = ag.projects.length < before;
    });
    if (!removed) {
      const err = new Error('未找到工作区：' + cleanId);
      err.statusCode = 404;
      throw err;
    }
    log('[ag] removed workspace project: ' + cleanId);
    return true;
  }

  function normalizeCwdKey(dirPath) {
    if (!dirPath) return '';
    const resolved = path.resolve(String(dirPath)).replace(/[\\/]+$/, '');
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }

  function extractWorkspaceCwdFromUris(uris) {
    if (!Array.isArray(uris) || !uris.length) return '';
    for (const raw of uris) {
      let s = String(raw || '').trim();
      if (!s) continue;
      if (/^file:\/\//i.test(s)) {
        try { s = decodeURIComponent(s); } catch (e) {}
        s = s.replace(/^file:\/\/\//i, '').replace(/^file:\/\//i, '');
        if (/^\/[A-Za-z]:/.test(s)) s = s.slice(1);
      }
      if (s) {
        try { return path.resolve(s); } catch (e) { return s; }
      }
    }
    return '';
  }

  function isGhostOrUntitledTitle(rawTitle) {
    const t = String(rawTitle || '').trim();
    if (!t) return true;
    if (t === '(未命名)' || t === '(untitled)' || t.toLowerCase() === 'untitled') return true;
    if (/^Run\s+(powershell|bash|shell|cmd)?\s*command\s*:/i.test(t)) return true;
    return false;
  }

  function isOrphanConversationWithoutDb(convId) {
    const cid = String(convId || '').trim();
    if (!cid || !UUID_RE.test(cid)) return false;
    return !getDbMtimeMs(cliDataDir, cid) && !getDbMtimeMs(desktopDataDir, cid);
  }

  function isSessionInternalGhost(s, metaMap) {
    if (!s) return true;
    if (s.engine && s.engine !== 'agy') return false;
    if (s.status === 'running') return false;
    const cid = String(s.conversationId || '');
    if (cid && metaMap && metaMap[cid]) {
      const me = metaMap[cid];
      if (me.is_internal === true || (me.summary && me.summary.Internal === true)) return true;
    }
    if (cid && isOrphanConversationWithoutDb(cid)) return true;
    if (isGhostOrUntitledTitle(s.title)) return true;
    return false;
  }

  function buildWorkspacesList() {
    const cfg = loadConfig();
    const projects = getProjects();
    const workspaces = [];

    if (Array.isArray(cfg.workspaces) && cfg.workspaces.length > 0) {
      const seenWs = new Set();
      for (const raw of cfg.workspaces) {
        if (!raw || !raw.cwd) continue;
        const resolved = path.resolve(String(raw.cwd));
        const key = normalizeCwdKey(resolved);
        if (!key || seenWs.has(key)) continue;
        seenWs.add(key);
        let exists = false;
        try { exists = fs.existsSync(resolved) && fs.statSync(resolved).isDirectory(); } catch (e) {}
        const dirName = path.basename(resolved) || resolved;
        const wsId = String(raw.id || dirName).trim();
        const wsName = String(raw.name || dirName).trim();
        const exactProj = projects.find((p) => p && normalizeCwdKey(p.cwd) === key && p.id.toLowerCase() === wsId.toLowerCase())
          || projects.find((p) => p && normalizeCwdKey(p.cwd) === key);
        workspaces.push({
          id: wsId,
          name: wsName,
          cwd: resolved,
          cwdKey: key,
          exists,
          defaultProjectId: exactProj ? exactProj.id : wsId,
          roleIds: [],
          isStudioRoot: wsId.toLowerCase() === 'opengameprj',
          isDefault: false,
        });
      }
      // 将全部 projects 角色路由按最长目录前缀归口到最匹配的真实工作区
      for (const p of projects) {
        if (!p || !p.cwd) continue;
        const pKey = normalizeCwdKey(p.cwd);
        let best = null;
        let bestLen = -1;
        for (const ws of workspaces) {
          if (pKey === ws.cwdKey || pKey.startsWith(ws.cwdKey + path.sep)) {
            if (ws.cwdKey.length > bestLen) {
              best = ws;
              bestLen = ws.cwdKey.length;
            }
          }
        }
        if (best && !best.roleIds.includes(p.id)) {
          best.roleIds.push(p.id);
        }
      }
    } else {
      const byKey = new Map();
      const orderedKeys = [];
      for (const p of projects) {
        if (!p || !p.cwd) continue;
        const key = normalizeCwdKey(p.cwd);
        if (!key) continue;
        let grp = byKey.get(key);
        if (!grp) {
          grp = { key, cwd: path.resolve(p.cwd), exists: Boolean(p.exists), entries: [] };
          byKey.set(key, grp);
          orderedKeys.push(key);
        }
        if (p.exists) grp.exists = true;
        grp.entries.push(p);
      }
      for (const key of orderedKeys) {
        const grp = byKey.get(key);
        const rootEntry = grp.entries.find((e) => e.id.toLowerCase() === 'opengameprj');
        const dirName = path.basename(grp.cwd) || grp.cwd;
        let wsId = '';
        let wsName = '';
        let defaultProjectId = '';
        if (rootEntry) {
          wsId = rootEntry.id;
          wsName = dirName || rootEntry.name;
          defaultProjectId = rootEntry.id;
        } else if (grp.entries.length === 1) {
          const only = grp.entries[0];
          wsId = only.id;
          wsName = only.name && only.name !== only.id ? (only.id + ' · ' + only.name) : (only.name || dirName);
          defaultProjectId = only.id;
        } else {
          const primary = grp.entries.find((e) => e.id.toLowerCase() === dirName.toLowerCase()) || grp.entries[0];
          wsId = primary.id;
          wsName = dirName || primary.name;
          defaultProjectId = primary.id;
        }
        workspaces.push({
          id: wsId,
          name: wsName,
          cwd: grp.cwd,
          cwdKey: key,
          exists: grp.exists,
          defaultProjectId,
          roleIds: grp.entries.map((e) => e.id),
          isStudioRoot: Boolean(rootEntry),
          isDefault: false,
        });
      }
    }

    // openGamePrj（工作室根目录）始终优先排在首位，作为开箱即用的第 1 个默认工作区
    workspaces.sort((a, b) => {
      if (a.isStudioRoot && !b.isStudioRoot) return -1;
      if (!a.isStudioRoot && b.isStudioRoot) return 1;
      return 0;
    });

    const configuredDefault = String(cfg.default_workspace_id || '').trim();
    let defaultWorkspaceId = '';
    if (configuredDefault && workspaces.some((w) => w.id === configuredDefault)) {
      defaultWorkspaceId = configuredDefault;
    } else if (workspaces.length > 0) {
      defaultWorkspaceId = workspaces[0].id;
    }
    for (const w of workspaces) {
      w.isDefault = Boolean(defaultWorkspaceId && w.id === defaultWorkspaceId);
    }

    return { workspaces, defaultWorkspaceId };
  }

  function setDefaultWorkspace(wsId) {
    const cleanId = String(wsId || '').trim();
    const { workspaces } = buildWorkspacesList();
    const found = workspaces.find((w) => w.id === cleanId);
    if (!found) {
      const err = new Error('未找到目标工作区：' + cleanId);
      err.statusCode = 404;
      throw err;
    }
    mutateAntigravityConfig((ag) => {
      ag.default_workspace_id = found.id;
    });
    log('[ag] set default workspace: ' + found.id);
    return buildWorkspacesList();
  }

  function removeWorkspaceById(wsId) {
    const cleanId = String(wsId || '').trim();
    const { workspaces } = buildWorkspacesList();
    const found = workspaces.find((w) => w.id === cleanId);
    if (!found) {
      const err = new Error('未找到工作区：' + cleanId);
      err.statusCode = 404;
      throw err;
    }
    if (found.isStudioRoot) {
      const err = new Error('主工作区 ' + found.id + ' 受保护，不可移除');
      err.statusCode = 400;
      throw err;
    }
    mutateAntigravityConfig((ag) => {
      if (Array.isArray(ag.workspaces) && ag.workspaces.length > 0) {
        ag.workspaces = ag.workspaces.filter((w) => !w || (String(w.id) !== found.id && normalizeCwdKey(w.cwd) !== found.cwdKey));
        ag.projects = ag.projects.filter((p) => !p || String(p.id) !== found.id);
      } else {
        ag.projects = ag.projects.filter((p) => !p || normalizeCwdKey(p.cwd) !== found.cwdKey);
      }
      if (ag.default_workspace_id === found.id) {
        delete ag.default_workspace_id;
      }
    });
    log('[ag] removed workspace: ' + found.id + ' (' + found.cwd + ')');
    return buildWorkspacesList();
  }

  function getHiddenConversationSet() {
    const cfg = loadConfig();
    const list = Array.isArray(cfg.hidden_conversations) ? cfg.hidden_conversations : [];
    return new Set(list.map((x) => String(x || '').trim()).filter(Boolean));
  }

  function setConversationHidden(convId, hidden) {
    const cleanId = String(convId || '').trim();
    if (!cleanId) {
      const err = new Error('会话 ID 不能为空');
      err.statusCode = 400;
      throw err;
    }
    const hideFlag = hidden !== false;
    let nextList = [];
    mutateAntigravityConfig((ag) => {
      const cur = Array.isArray(ag.hidden_conversations) ? ag.hidden_conversations.map((x) => String(x || '').trim()).filter(Boolean) : [];
      const set = new Set(cur);
      if (hideFlag) set.add(cleanId);
      else set.delete(cleanId);
      nextList = Array.from(set);
      ag.hidden_conversations = nextList;
    });
    log('[ag] ' + (hideFlag ? 'hidden' : 'unhidden') + ' conversation: ' + cleanId);
    return { conversationId: cleanId, hidden: hideFlag, hiddenConversations: nextList };
  }

  function getSessionFileRoots(s) {
    const roots = [];
    const seen = new Set();
    const pushRoot = (label, dirPath) => {
      if (!dirPath) return;
      const resolved = path.resolve(dirPath);
      const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
      if (seen.has(key)) return;
      try {
        if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) return;
      } catch (e) {
        return;
      }
      seen.add(key);
      roots.push({ index: roots.length, label, path: resolved });
    };
    pushRoot((s.projectName || path.basename(s.cwd)) + '（当前工作区）', s.cwd);
    for (const d of getExtraDirs()) {
      pushRoot(path.basename(d) || d, d);
    }
    return roots;
  }

  function resolveSessionFileRoot(s, rootParam) {
    const roots = getSessionFileRoots(s);
    const idx = Number(rootParam) || 0;
    const picked = roots[idx] || roots[0];
    if (!picked) {
      const err = new Error('当前会话无可用工作区目录');
      err.statusCode = 404;
      throw err;
    }
    return picked;
  }

  function getExtraDirs() {
    const cfg = loadConfig();
    const dirs = Array.isArray(cfg.extra_dirs) ? cfg.extra_dirs : [];
    const out = [];
    for (const d of dirs) {
      if (!d) continue;
      try {
        if (fs.existsSync(d) && fs.statSync(d).isDirectory()) out.push(String(d));
      } catch (e) {}
    }
    return out;
  }

  function resolveAgyBin() {
    const cfg = loadConfig();
    const candidates = [];
    if (process.env.AGY_BIN) candidates.push(process.env.AGY_BIN.trim());
    if (cfg.agy_bin) candidates.push(String(cfg.agy_bin).trim());
    if (process.platform === 'win32') {
      const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
      candidates.push(path.join(localAppData, 'agy', 'bin', 'agy.exe'));
    } else {
      candidates.push(path.join(os.homedir(), '.local', 'bin', 'agy'));
    }
    for (const c of candidates) {
      if (!c) continue;
      try {
        if (fs.existsSync(c)) return c;
      } catch (e) {}
    }
    return process.platform === 'win32' ? 'agy.exe' : 'agy';
  }

  function getProjects() {
    const cfg = loadConfig();
    const list = Array.isArray(cfg.projects) ? cfg.projects : [];
    return list
      .filter((p) => p && p.id && p.cwd)
      .map((p) => {
        let exists = false;
        try {
          exists = fs.existsSync(p.cwd) && fs.statSync(p.cwd).isDirectory();
        } catch (e) {}
        return {
          id: String(p.id),
          name: String(p.name || p.id),
          aliases: Array.isArray(p.aliases) ? p.aliases.map(String) : [],
          cwd: String(p.cwd),
          syncFile: p.sync_file ? String(p.sync_file) : '',
          defaultConversationId: p.default_conversation_id ? String(p.default_conversation_id) : '',
          exists,
        };
      });
  }

  function wrapWorkerCommand(command, args) {
    return winHiddenSpawn.wrapHiddenDesktopCommand(command, args, opts, loadConfig());
  }

  function execAgy(args, timeoutMs) {
    const bin = resolveAgyBin();
    const wrapped = wrapWorkerCommand(bin, args);
    return new Promise((resolve, reject) => {
      execFileFn(
        wrapped.command,
        wrapped.args,
        {
          timeout: timeoutMs || 12000,
          windowsHide: true,
          env: buildCleanAgyEnv(process.env),
          maxBuffer: 2 * 1024 * 1024,
        },
        (err, stdout, stderr) => {
          if (err) {
            err.stdout = stdout;
            err.stderr = stderr;
            return reject(err);
          }
          resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
        }
      );
    });
  }

  async function getAgyVersion() {
    if (cachedVersion) return cachedVersion;
    try {
      const r = await execAgy(['--version'], 6000);
      cachedVersion = (r.stdout || r.stderr || '').trim().split(/\r?\n/)[0] || 'unknown';
      return cachedVersion;
    } catch (e) {
      return '';
    }
  }

  async function listModels(force) {
    if (!force && cachedModels && Date.now() - cachedModelsAt < MODEL_CACHE_TTL_MS) {
      return cachedModels;
    }
    try {
      const r = await execAgy(['models'], 10000);
      cachedModels = parseModelsOutput(r.stdout);
      cachedModelsAt = Date.now();
      return cachedModels;
    } catch (e) {
      log('[ag] agy models failed: ' + (e && e.message));
      return cachedModels || [];
    }
  }

  function getDbMtimeMs(baseDir, convId) {
    let latest = 0;
    for (const suffix of ['.db', '.db-wal']) {
      const p = path.join(baseDir, 'conversations', convId + suffix);
      try {
        const st = fs.statSync(p);
        if (st.mtimeMs > latest) latest = st.mtimeMs;
      } catch (e) {}
    }
    return latest;
  }

  function getTranscriptMtimeMs(baseDir, convId) {
    if (!convId || !UUID_RE.test(convId)) return 0;
    try {
      const tp = getTranscriptPaths(baseDir, convId);
      if (tp && tp.compact && fs.existsSync(tp.compact)) {
        return fs.statSync(tp.compact).mtimeMs || 0;
      }
    } catch (e) {}
    return 0;
  }

  function getDbTotalSize(baseDir, convId) {
    let total = 0;
    for (const suffix of ['.db', '.db-wal', '.db-shm']) {
      const p = path.join(baseDir, 'conversations', convId + suffix);
      try {
        total += fs.statSync(p).size;
      } catch (e) {}
    }
    return total;
  }

  function getTranscriptPaths(baseDir, convId) {
    const dir = path.join(baseDir, 'brain', convId, '.system_generated', 'logs');
    return {
      compact: path.join(dir, 'transcript.jsonl'),
      full: path.join(dir, 'transcript_full.jsonl'),
    };
  }

  function readFirstPromptPreview(baseDir, convId) {
    const tp = getTranscriptPaths(baseDir, convId);
    try {
      if (!fs.existsSync(tp.compact)) return '';
      const fd = fs.openSync(tp.compact, 'r');
      const buf = Buffer.alloc(16384);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      const chunk = buf.slice(0, n).toString('utf8');
      const lines = chunk.split(/\r?\n/);
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const obj = JSON.parse(line);
          if (obj.type === 'USER_INPUT' && obj.source === 'USER_EXPLICIT') {
            return extractUserPromptText(obj.content).replace(/\s+/g, ' ').slice(0, 140);
          }
        } catch (e) {}
      }
    } catch (e) {}
    return '';
  }

  const transcriptParseCache = new Map();
  const TRANSCRIPT_CACHE_MAX = 12;

  function readSingleTranscript(tp, limit) {
    try {
      const lim = limit || DEFAULT_HISTORY_LIMIT;
      const cSt = fs.statSync(tp.compact);
      let fKey = '0:0';
      const hasFull = fs.existsSync(tp.full);
      if (hasFull) {
        try {
          const fSt = fs.statSync(tp.full);
          fKey = Math.floor(fSt.mtimeMs) + ':' + fSt.size;
        } catch (e) {}
      }
      const cacheKey = tp.compact + '|' + Math.floor(cSt.mtimeMs) + ':' + cSt.size + '|' + fKey + '|' + lim;
      if (transcriptParseCache.has(cacheKey)) {
        const hit = transcriptParseCache.get(cacheKey);
        return {
          messages: hit.messages.map((m) => Object.assign({}, m)),
          totalMessages: hit.totalMessages,
          truncatedCount: hit.truncatedCount,
        };
      }
      const compactText = fs.readFileSync(tp.compact, 'utf8');
      let fullLinesMap = null;
      if (hasFull && (compactText.includes('"truncated_fields"') || compactText.includes('<truncated '))) {
        const neededIndices = collectTruncatedContentLineIndices(compactText);
        if (neededIndices.size > 0) {
          fullLinesMap = extractLinesByIndexFromFile(tp.full, neededIndices);
        }
      }
      const parsed = parseTranscriptJsonl(compactText, fullLinesMap, lim);
      if (transcriptParseCache.size >= TRANSCRIPT_CACHE_MAX) {
        transcriptParseCache.delete(transcriptParseCache.keys().next().value);
      }
      transcriptParseCache.set(cacheKey, parsed);
      return {
        messages: parsed.messages.map((m) => Object.assign({}, m)),
        totalMessages: parsed.totalMessages,
        truncatedCount: parsed.truncatedCount,
      };
    } catch (e) {
      return { messages: [], totalMessages: 0, truncatedCount: 0 };
    }
  }

  function loadTranscriptMessages(convId, preferredSource, limit) {
    if (!UUID_RE.test(convId)) return { messages: [], totalMessages: 0, truncatedCount: 0, source: '' };
    const maxMsgs = limit || DEFAULT_HISTORY_LIMIT;
    const cliTp = getTranscriptPaths(cliDataDir, convId);
    const appTp = getTranscriptPaths(desktopDataDir, convId);
    const cliExists = fs.existsSync(cliTp.compact);
    const appExists = fs.existsSync(appTp.compact);

    if (preferredSource === 'app-only') {
      if (!appExists) return { messages: [], totalMessages: 0, truncatedCount: 0, source: '' };
      const parsed = readSingleTranscript(appTp, maxMsgs);
      parsed.source = 'app';
      return parsed;
    }

    if (preferredSource === 'cli-only') {
      if (!cliExists) return { messages: [], totalMessages: 0, truncatedCount: 0, source: '' };
      const parsed = readSingleTranscript(cliTp, maxMsgs);
      parsed.source = 'cli';
      return parsed;
    }

    // 默认合并桌面端与 CLI/移动端两份 transcript，并严格按时间戳 ts 升序排列（允许两端穿插对话）
    if (appExists && cliExists) {
      const appParsed = readSingleTranscript(appTp, 500);
      const cliParsed = readSingleTranscript(cliTp, 500);
      const seen = new Set();
      const merged = [];
      let seq = 0;
      const pushUnique = (list, originTag, originOrder) => {
        for (const m of list) {
          const sig = m.role + '|' + Math.floor((m.ts || 0) / 1000) + '|' + String(m.text || '').slice(0, 80);
          if (seen.has(sig)) continue;
          seen.add(sig);
          merged.push(Object.assign({}, m, {
            id: originTag + '_' + m.id,
            origin: originTag,
            _originOrder: originOrder,
            _seq: seq++,
          }));
        }
      };
      pushUnique(appParsed.messages, 'app', 0);
      pushUnique(cliParsed.messages, 'cli', 1);

      merged.sort((a, b) => {
        const ta = Number(a.ts) || 0;
        const tb = Number(b.ts) || 0;
        if (ta !== tb) return ta - tb;
        if (a._originOrder !== b._originOrder) return a._originOrder - b._originOrder;
        const sa = Number(a.stepIndex) || 0;
        const sb = Number(b.stepIndex) || 0;
        if (sa !== sb) return sa - sb;
        return a._seq - b._seq;
      });

      const cleaned = merged.map((m) => {
        const copy = Object.assign({}, m);
        delete copy._originOrder;
        delete copy._seq;
        return copy;
      });

      const totalMessages = cleaned.length;
      const sliced = totalMessages > maxMsgs ? cleaned.slice(totalMessages - maxMsgs) : cleaned;
      return {
        messages: sliced,
        totalMessages,
        truncatedCount: Math.max(0, totalMessages - sliced.length),
        source: 'merged',
      };
    }

    if (cliExists) {
      const parsed = readSingleTranscript(cliTp, maxMsgs);
      parsed.messages = parsed.messages.map((m) => Object.assign({}, m, { origin: 'cli' }));
      parsed.source = 'cli';
      return parsed;
    }
    if (appExists) {
      const parsed = readSingleTranscript(appTp, maxMsgs);
      parsed.messages = parsed.messages.map((m) => Object.assign({}, m, { origin: 'app' }));
      parsed.source = 'app';
      return parsed;
    }
    return { messages: [], totalMessages: 0, truncatedCount: 0, source: '' };
  }

  function listDesktopConversations(listOpts) {
    const includeInternal = Boolean(listOpts && listOpts.includeInternal);
    const convDir = path.join(desktopDataDir, 'conversations');
    if (!fs.existsSync(convDir)) return [];
    const projects = getProjects();
    const metaMap = readCliMetadataCache();
    const out = [];
    let entries = [];
    try {
      entries = fs.readdirSync(convDir);
    } catch (e) {
      return [];
    }

    for (const name of entries) {
      if (!name.endsWith('.db')) continue;
      const convId = name.slice(0, -3);
      if (!UUID_RE.test(convId)) continue;
      const metaEntry = metaMap[convId] || null;
      const metaSummary = (metaEntry && metaEntry.summary) || {};
      const tp = getTranscriptPaths(desktopDataDir, convId);
      const hasTranscript = fs.existsSync(tp.compact);
      const annFile = path.join(desktopDataDir, 'annotations', convId + '.pbtxt');
      const hasAnnFile = fs.existsSync(annFile);
      let title = '';
      let tags = [];
      try {
        if (hasAnnFile) {
          const annRaw = fs.readFileSync(annFile, 'utf8');
          title = parsePbtxtTitle(annRaw);
          tags = parsePbtxtTags(annRaw);
        }
      } catch (e) {}
      const preview = hasTranscript ? readFirstPromptPreview(desktopDataDir, convId) : '';
      // 跳过无标题且无用户记录的内部/空会话
      if (!title && !preview) continue;
      const resolvedTitle = title || preview.slice(0, 48) || '(未命名)';
      const isInternal = Boolean(
        (metaEntry && metaEntry.is_internal === true) ||
        metaSummary.Internal === true ||
        (!hasAnnFile && isGhostOrUntitledTitle(resolvedTitle))
      );
      if (!includeInternal && isInternal) continue;
      title = resolvedTitle;

      const appMtimeMs = getDbMtimeMs(desktopDataDir, convId);
      const cliMtimeMs = getDbMtimeMs(cliDataDir, convId);
      const importedToCli = cliMtimeMs > 0;
      const desktopNewer = importedToCli && appMtimeMs > cliMtimeMs + 2000;
      const matchedProj = matchProjectForText(title, preview, projects, tags);
      const wsUriCwd = extractWorkspaceCwdFromUris(metaSummary.WorkspaceURIs);
      const totalSize = getDbTotalSize(desktopDataDir, convId);

      out.push({
        id: convId,
        source: 'app',
        title,
        preview,
        tags,
        projectId: matchedProj ? matchedProj.id : '',
        projectName: matchedProj ? matchedProj.name : '',
        cwd: wsUriCwd || (matchedProj ? matchedProj.cwd : ''),
        isInternal,
        size: formatBytes(totalSize),
        modified: formatLocalTime(appMtimeMs || Date.now()),
        modifiedMs: appMtimeMs,
        importedToCli,
        desktopNewer,
        hasTranscript,
      });
    }

    out.sort((a, b) => b.modifiedMs - a.modifiedMs);
    return out;
  }

  function readCliMetadataCache() {
    const cachePath = path.join(cliDataDir, 'cache', 'conversation_metadata.json');
    try {
      if (!fs.existsSync(cachePath)) return {};
      const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      return (parsed && parsed.conversations && typeof parsed.conversations === 'object')
        ? parsed.conversations
        : {};
    } catch (e) {
      return {};
    }
  }

  // 直接扫描 C:\Users\<user>\.gemini\antigravity-cli 下全部顶层会话（conversations + brain + annotations + metadata cache）
  // 零子进程开销，确保 ConversationService / spawn-studio-sessions.mjs 新建的 _QA_ 等会话立即可被 /hub 与 /ag 发现
  function listCliDiskConversations(listOpts) {
    const includeInternal = Boolean(listOpts && listOpts.includeInternal);
    const projects = getProjects();
    const metaMap = readCliMetadataCache();
    const idSet = new Set();

    const scanDir = (dirPath, suffix) => {
      try {
        if (!fs.existsSync(dirPath)) return;
        for (const name of fs.readdirSync(dirPath)) {
          const cid = suffix ? (name.endsWith(suffix) ? name.slice(0, -suffix.length) : '') : name;
          if (cid && UUID_RE.test(cid)) idSet.add(cid);
        }
      } catch (e) {}
    };
    scanDir(path.join(cliDataDir, 'conversations'), '.db');
    scanDir(path.join(cliDataDir, 'annotations'), '.pbtxt');
    scanDir(path.join(cliDataDir, 'brain'), '');
    for (const cid of Object.keys(metaMap)) {
      if (UUID_RE.test(cid)) idSet.add(cid);
    }

    const out = [];
    for (const convId of idSet) {
      const metaEntry = metaMap[convId] || null;
      const summary = (metaEntry && metaEntry.summary) || {};
      const flaggedInternal = Boolean((metaEntry && metaEntry.is_internal === true) || summary.Internal === true);
      if (!includeInternal && flaggedInternal) continue;

      const cliDbMt = getDbMtimeMs(cliDataDir, convId);
      const appDbMt = getDbMtimeMs(desktopDataDir, convId);
      const tp = getTranscriptPaths(cliDataDir, convId);
      const hasTranscript = fs.existsSync(tp.compact);

      // 如果既没有 CLI db 也没有 CLI transcript 且 cache 标记来源是 desktop app，则它属于纯桌面会话，避免在 CLI 列表重复
      if (!cliDbMt && !hasTranscript && summary.AppDataDir === 'antigravity') continue;

      let title = '';
      let hasExplicitTitle = false;
      let hasAnnFile = false;
      let tags = [];
      for (const base of [cliDataDir, desktopDataDir]) {
        const annFile = path.join(base, 'annotations', convId + '.pbtxt');
        try {
          if (fs.existsSync(annFile)) {
            hasAnnFile = true;
            const annRaw = fs.readFileSync(annFile, 'utf8');
            if (!title) {
              title = parsePbtxtTitle(annRaw);
              if (title) hasExplicitTitle = true;
            }
            const parsedTags = parsePbtxtTags(annRaw);
            for (const t of parsedTags) if (!tags.includes(t)) tags.push(t);
          }
        } catch (e) {}
      }
      // 无任何 .db 且无 .pbtxt 的孤儿 brain/ 日志目录（如早期已删测试会话残影），默认跳过
      if (!includeInternal && !cliDbMt && !appDbMt && !hasAnnFile) continue;
      if (!title && typeof summary.Title === 'string' && summary.Title.trim()) {
        title = summary.Title.trim();
        hasExplicitTitle = true;
      }
      if (Array.isArray(summary.Tags)) {
        for (const t of summary.Tags) if (t && !tags.includes(String(t))) tags.push(String(t));
      }

      let preview = '';
      if (typeof summary.Preview === 'string' && summary.Preview.trim()) {
        preview = summary.Preview.replace(/\s+/g, ' ').trim().slice(0, 140);
      } else if (hasTranscript) {
        preview = readFirstPromptPreview(cliDataDir, convId);
      }

      if (!title && !preview && !includeInternal) continue;
      if (!title) title = preview.slice(0, 48) || '(未命名)';
      const isInternal = flaggedInternal || (!hasExplicitTitle && isGhostOrUntitledTitle(title));
      if (!includeInternal && isInternal) continue;

      let modifiedMs = cliDbMt;
      if (!modifiedMs && hasTranscript) {
        try { modifiedMs = fs.statSync(tp.compact).mtimeMs; } catch (e) {}
      }
      if (!modifiedMs && metaEntry && metaEntry.last_modified_time) {
        modifiedMs = Date.parse(metaEntry.last_modified_time) || 0;
      }
      if (!modifiedMs && summary.UpdatedAt) {
        modifiedMs = Date.parse(summary.UpdatedAt) || 0;
      }

      const matchedProj = matchProjectForText(title, preview, projects, tags);
      const wsUriCwd = extractWorkspaceCwdFromUris(summary.WorkspaceURIs);
      const totalSize = getDbTotalSize(cliDataDir, convId);

      out.push({
        id: convId,
        source: 'cli',
        status: 'idle',
        title,
        preview,
        tags,
        projectId: matchedProj ? matchedProj.id : '',
        projectName: matchedProj ? matchedProj.name : '',
        cwd: wsUriCwd || (matchedProj ? matchedProj.cwd : ''),
        isInternal,
        size: formatBytes(totalSize),
        modified: formatLocalTime(modifiedMs || Date.now()),
        modifiedMs: modifiedMs || 0,
        hasTranscript,
        hasDesktopOrigin: appDbMt > 0,
        desktopNewer: appDbMt > 0 && appDbMt > cliDbMt + 2000,
      });
    }

    out.sort((a, b) => b.modifiedMs - a.modifiedMs);
    return out;
  }

  async function listCliConversations(listOpts) {
    const includeInternal = Boolean(listOpts && listOpts.includeInternal);
    const projects = getProjects();
    const metaMap = readCliMetadataCache();
    const diskList = listCliDiskConversations({ includeInternal });
    const byId = new Map();
    for (const item of diskList) byId.set(item.id, item);

    try {
      let cliRows = null;
      if (CLI_LIST_CACHE_TTL_MS > 0 && cachedCliConvList && Date.now() - cachedCliConvListAt < CLI_LIST_CACHE_TTL_MS) {
        cliRows = cachedCliConvList;
      } else {
        if (!cachedCliConvListInflight) {
          cachedCliConvListInflight = execAgy(['conversations', 'list', '--limit', '50'], 10000)
            .then((r) => {
              const parsed = parseConversationsOutput(r.stdout);
              cachedCliConvList = parsed;
              cachedCliConvListAt = Date.now();
              return parsed;
            })
            .finally(() => {
              cachedCliConvListInflight = null;
            });
        }
        cliRows = await cachedCliConvListInflight;
      }
      for (const c of cliRows) {
        const metaEntry = metaMap[c.id] || null;
        const metaSummary = (metaEntry && metaEntry.summary) || {};
        const flaggedInternal = Boolean((metaEntry && metaEntry.is_internal === true) || metaSummary.Internal === true);
        if (!includeInternal && flaggedInternal) continue;
        const existing = byId.get(c.id);
        if (existing) {
          if (c.status) existing.status = c.status;
          if ((!existing.title || existing.title === '(未命名)') && c.title && c.title !== '(untitled)' && c.title !== '(未命名)') {
            existing.title = c.title;
          }
          continue;
        }
        const tp = getTranscriptPaths(cliDataDir, c.id);
        const hasTranscript = fs.existsSync(tp.compact);
        const preview = hasTranscript ? readFirstPromptPreview(cliDataDir, c.id) : '';
        const cleanTitle = (c.title && c.title !== '(untitled)') ? c.title : (preview.slice(0, 48) || '(未命名)');
        const isInternal = flaggedInternal || isGhostOrUntitledTitle(cleanTitle);
        if (!includeInternal && isInternal) continue;
        const matchedProj = matchProjectForText(cleanTitle, preview, projects, []);
        const wsUriCwd = extractWorkspaceCwdFromUris(metaSummary.WorkspaceURIs);
        const appMtimeMs = getDbMtimeMs(desktopDataDir, c.id);
        const cliMtimeMs = getDbMtimeMs(cliDataDir, c.id);
        if (!includeInternal && !cliMtimeMs && !appMtimeMs) continue;
        byId.set(c.id, Object.assign({}, c, {
          source: 'cli',
          title: cleanTitle,
          preview,
          tags: [],
          projectId: matchedProj ? matchedProj.id : '',
          projectName: matchedProj ? matchedProj.name : '',
          cwd: wsUriCwd || (matchedProj ? matchedProj.cwd : ''),
          isInternal,
          modifiedMs: cliMtimeMs || Date.parse(c.modified) || 0,
          hasTranscript,
          hasDesktopOrigin: appMtimeMs > 0,
          desktopNewer: appMtimeMs > 0 && appMtimeMs > cliMtimeMs + 2000,
        }));
      }
    } catch (e) {
      log('[ag] agy conversations list fallback to disk scan: ' + (e && e.message));
    }

    return Array.from(byId.values()).sort((a, b) => (b.modifiedMs || 0) - (a.modifiedMs || 0));
  }

  function findBestConversationForProject(projectId, desktopConvs, cliConvs) {
    if (!projectId) return null;
    const candidates = [];
    for (const c of (desktopConvs || [])) {
      if (c && c.projectId === projectId) candidates.push(c);
    }
    for (const c of (cliConvs || [])) {
      if (c && c.projectId === projectId) {
        if (!candidates.some((x) => x.id === c.id)) candidates.push(c);
      }
    }
    if (!candidates.length) return null;
    // 优先带 ft-role 标签或显式命名，其次按修改时间最新
    candidates.sort((a, b) => {
      const aTagged = Array.isArray(a.tags) && a.tags.some((t) => String(t).toLowerCase() === ('ft-role:' + projectId.toLowerCase())) ? 1 : 0;
      const bTagged = Array.isArray(b.tags) && b.tags.some((t) => String(t).toLowerCase() === ('ft-role:' + projectId.toLowerCase())) ? 1 : 0;
      if (aTagged !== bTagged) return bTagged - aTagged;
      return (b.modifiedMs || 0) - (a.modifiedMs || 0);
    });
    return candidates[0];
  }

  // 只读复制桌面端会话 .db 到 CLI 数据目录（与官方 /resume Import 一致，绝不修改桌面端原文件）
  function importDesktopConversationToCli(convId, forceSync) {
    if (!UUID_RE.test(convId)) {
      throw new Error('无效的会话 ID');
    }
    const srcDb = path.join(desktopDataDir, 'conversations', convId + '.db');
    if (!fs.existsSync(srcDb)) {
      throw new Error('未在桌面端找到会话数据库：' + convId);
    }
    const cliConvDir = path.join(cliDataDir, 'conversations');
    fs.mkdirSync(cliConvDir, { recursive: true });
    const dstDb = path.join(cliConvDir, convId + '.db');
    if (fs.existsSync(dstDb) && !forceSync) {
      return { imported: false, alreadyExists: true };
    }
    // 清理目标旧 WAL/SHM，避免与新复制的 .db 帧不匹配
    for (const suffix of ['-wal', '-shm']) {
      try {
        if (fs.existsSync(dstDb + suffix)) fs.unlinkSync(dstDb + suffix);
      } catch (e) {}
    }
    fs.copyFileSync(srcDb, dstDb);
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(srcDb + suffix)) {
        fs.copyFileSync(srcDb + suffix, dstDb + suffix);
      }
    }
    log('[ag] imported desktop conversation ' + convId + ' to CLI store (forceSync=' + Boolean(forceSync) + ')');
    return { imported: true, alreadyExists: false };
  }

  function getTranscriptFingerprint(convId) {
    if (!convId || !UUID_RE.test(convId)) return '';
    const cliTp = getTranscriptPaths(cliDataDir, convId);
    const appTp = getTranscriptPaths(desktopDataDir, convId);
    const parts = [];
    for (const fp of [cliTp.compact, cliTp.full, appTp.compact, appTp.full]) {
      try {
        const st = fs.statSync(fp);
        parts.push(Math.floor(st.mtimeMs) + ':' + st.size);
      } catch (e) {
        parts.push('0:0');
      }
    }
    return parts.join('|');
  }

  function hydrateSessionFromTranscript(s, preferredSource, preloaded) {
    if (!s.conversationId || !UUID_RE.test(s.conversationId)) return false;
    const loaded = preloaded || loadTranscriptMessages(s.conversationId, preferredSource, DEFAULT_HISTORY_LIMIT);
    if (!loaded.messages.length) return false;
    const msgs = [];
    if (loaded.truncatedCount > 0) {
      msgs.push({
        id: 'hist_trunc_' + Date.now(),
        role: 'system',
        text: '已加载最近 ' + loaded.messages.length + ' 条历史消息（更早 ' + loaded.truncatedCount + ' 条已折叠，模型完整上下文不受影响）',
        ts: loaded.messages[0].ts || Date.now(),
        fromHistory: true,
      });
    }
    for (const m of loaded.messages) msgs.push(m);
    msgs.push({
      id: 'hist_div_' + Date.now(),
      role: 'system',
      text: (loaded.source === 'app'
        ? '以上为 Antigravity 桌面端历史记录'
        : loaded.source === 'merged'
          ? '以上为桌面端 + 远程/CLI 完整合并历史记录'
          : '以上为历史会话记录') + ' · 可直接在下方继续对话',
      ts: Date.now(),
      fromHistory: true,
    });
    s.messages = msgs.slice(-MAX_MESSAGES_PER_SESSION);
    s.historyLoaded = true;
    if (!preferredSource || preferredSource === 'merged') {
      s._transcriptFingerprint = getTranscriptFingerprint(s.conversationId);
    }
    return true;
  }

  function refreshDshLiveStatusMap(force) {
    if (opts.disableDshLiveSync || !shouldUseDshWebRpc()) return Promise.resolve(dshLiveStatusMap);
    const now = Date.now();
    if (!force && dshLiveStatusFetchedAt && (now - dshLiveStatusFetchedAt) < dshLiveStatusTtlMs) {
      return Promise.resolve(dshLiveStatusMap);
    }
    if (dshLiveStatusInFlight) return dshLiveStatusInFlight;
    dshLiveStatusInFlight = (async () => {
      try {
        const items = await dshWebClient.listSessions();
        const tsNow = Date.now();
        dshLiveStatusMap.clear();
        for (const item of items) {
          if (!item || !item.sessionId) continue;
          const vals = item.projections && item.projections.values ? item.projections.values : {};
          dshLiveStatusMap.set(item.sessionId, {
            running: Boolean(item.running),
            updatedAt: Number(item.updatedAt) || 0,
            cursor: (item.projections && typeof item.projections.asOfSeq === 'number') ? item.projections.asOfSeq : -1,
            title: typeof vals.title === 'string' ? vals.title : '',
            blank: Boolean(item.blank),
          });
        }
        // 将外部 DSH Web 的实时运行态同步到内存中无本地驱动句柄的 DSH 会话，确保左侧边栏与会话列表立即可见
        for (const s of sessions.values()) {
          if (!s || s.engine !== 'dsh' || s.proc || !s.conversationId) continue;
          const live = dshLiveStatusMap.get(s.conversationId);
          if (!live) continue;
          if (live.running && s.status !== 'running') {
            s.status = 'running';
          } else if (!live.running && s.status === 'running') {
            s.status = 'idle';
            s.currentAssistantMsg = null;
          }
          if (live.updatedAt && live.updatedAt > (s.lastActivityAt || 0)) {
            s.lastActivityAt = live.updatedAt;
          }
        }
        dshLiveStatusFetchedAt = tsNow;
      } catch (e) {
        // DSH Web 暂不可达时静默降级，不阻塞 /ag/api/conversations
      } finally {
        dshLiveStatusInFlight = null;
      }
      return dshLiveStatusMap;
    })();
    return dshLiveStatusInFlight;
  }

  function syncDshSessionFromWebRpc(s, syncOpts) {
    const so = syncOpts || {};
    if (opts.disableDshLiveSync || !shouldUseDshWebRpc()) return Promise.resolve(false);
    if (!s || s.engine !== 'dsh' || s.proc || !s.conversationId || !dshHeadless.DSH_SESSION_ID_RE.test(s.conversationId)) {
      return Promise.resolve(false);
    }
    if (s._dshSyncPromise) return s._dshSyncPromise;
    s._dshSyncPromise = (async () => {
      try {
        const st = await dshWebClient.getSessionState(s.conversationId);
        if (!st || typeof st !== 'object') return false;
        // 等待期间若 Web AG 自己启动了该会话驱动，让位给本端事件流避免覆盖
        if (s.proc) return false;
        const cursor = typeof st.cursor === 'number' ? st.cursor : -1;
        const running = Boolean(st.running);
        const pendingInput = Array.isArray(st.pendingInput) ? st.pendingInput : [];
        const pendingKey = pendingInput.join(',');
        const wasRunning = s.status === 'running';
        const convChanged = s._dshLoadedConvId !== s.conversationId;
        const cursorChanged = s._dshSyncedCursor !== cursor;
        const statusChanged = running !== wasRunning;
        const pendingChanged = (s._dshPendingKey || '') !== pendingKey;
        const needFetch = Boolean(so.force || convChanged || cursorChanged || statusChanged || pendingChanged || !Array.isArray(s.messages) || s.messages.length === 0);
        if (!needFetch) return false;

        const page = await dshWebClient.getSessionEvents(s.conversationId, DEFAULT_HISTORY_LIMIT);
        if (s.proc) return false;
        const records = Array.isArray(page && page.records) ? page.records : [];
        const syncedMsgs = dshWebClientMod.convertDshEventsToAgMessages(records, {
          running,
          pendingInput,
          maxMessages: DEFAULT_HISTORY_LIMIT,
        });
        const nextStatus = running ? 'running' : 'idle';
        const lastMsg = syncedMsgs.length ? syncedMsgs[syncedMsgs.length - 1] : null;
        s.messages = syncedMsgs;
        s.status = nextStatus;
        s.currentAssistantMsg = (running && lastMsg && lastMsg.role === 'assistant') ? lastMsg : null;
        s._dshSyncedCursor = cursor;
        s._dshLoadedConvId = s.conversationId;
        s._dshPendingKey = pendingKey;
        s._dshHistoryFingerprint = dshHeadless.getDshSessionFingerprint(opts, s.conversationId) || s._dshHistoryFingerprint || '';
        s.historyLoaded = true;
        const newestTs = lastMsg && Number(lastMsg.ts) ? Number(lastMsg.ts) : Date.now();
        s.lastActivityAt = Math.max(s.lastActivityAt || 0, newestTs, running ? Date.now() : 0);
        s.updatedAt = Math.max(s.updatedAt || 0, s.lastActivityAt);
        dshLiveStatusMap.set(s.conversationId, {
          running,
          updatedAt: s.lastActivityAt,
          cursor,
          title: s.title || '',
          blank: syncedMsgs.length === 0,
        });
        persistSessions();
        if (so.broadcast && s.sseClients && s.sseClients.size > 0) {
          const snap = serializeSessionWindow(s, DEFAULT_WINDOW_LIMIT, { compactTools: true });
          broadcast(s, 'snapshot', snap);
          broadcast(s, 'status', {
            status: s.status,
            processActive: false,
            assistantMessage: s.currentAssistantMsg,
            session: serializeSessionSummary(s),
          });
        }
        return true;
      } catch (e) {
        return false;
      } finally {
        s._dshSyncPromise = null;
      }
    })();
    return s._dshSyncPromise;
  }

  function stopDshSsePoller(sOrId) {
    const sid = typeof sOrId === 'string' ? sOrId : (sOrId && sOrId.id);
    if (!sid) return;
    const timer = dshSsePollers.get(sid);
    if (timer) {
      clearInterval(timer);
      dshSsePollers.delete(sid);
    }
  }

  function ensureDshSsePoller(s) {
    if (opts.disableDshLiveSync || !shouldUseDshWebRpc()) return;
    if (!s || s.engine !== 'dsh' || !s.id) return;
    if (dshSsePollers.has(s.id)) return;
    const timer = setInterval(() => {
      if (!sessions.has(s.id) || !s.sseClients || s.sseClients.size === 0) {
        stopDshSsePoller(s.id);
        return;
      }
      if (!s.proc) {
        syncDshSessionFromWebRpc(s, { broadcast: true }).catch(() => {});
      }
    }, dshSsePollIntervalMs);
    if (typeof timer.unref === 'function') timer.unref();
    dshSsePollers.set(s.id, timer);
  }

  function ensureLatestHistoryLoaded(s) {
    if (!s || !s.conversationId) return false;
    if (s.engine === 'dsh' && dshHeadless.DSH_SESSION_ID_RE.test(s.conversationId)) {
      if (s.proc) return false;
      const fp = dshHeadless.getDshSessionFingerprint(opts, s.conversationId);
      const convChanged = s._dshLoadedConvId && s._dshLoadedConvId !== s.conversationId;
      if (!convChanged && fp && s._dshHistoryFingerprint === fp && Array.isArray(s.messages) && s.messages.length > 0) {
        return false;
      }
      const rich = dshHeadless.loadDshSessionHistoryRich(opts, s.conversationId, DEFAULT_HISTORY_LIMIT);
      if (rich.messages.length > 0 || convChanged) {
        s.messages = rich.messages;
        s._dshHistoryFingerprint = rich.fingerprint || fp;
        s._dshLoadedConvId = s.conversationId;
        s.historyLoaded = true;
        if (rich.modifiedMs) {
          s.lastActivityAt = Math.max(s.lastActivityAt || 0, rich.modifiedMs);
          s.updatedAt = Math.max(s.updatedAt || 0, rich.modifiedMs);
        }
        persistSessions();
        return true;
      }
      return false;
    }
    if (!UUID_RE.test(s.conversationId) || s.status === 'running') return false;
    const memMsgsPre = (s.messages || []).filter((m) => m && m.role !== 'system');
    const memTruncCount = memMsgsPre.filter((m) => typeof m.text === 'string' && TRUNCATED_PLACEHOLDER_RE.test(m.text)).length;
    const fp = getTranscriptFingerprint(s.conversationId);
    if (fp && s._transcriptFingerprint === fp && Array.isArray(s.messages) && s.messages.length > 0 && (memTruncCount === 0 || s._truncHealCheckedFp === fp)) {
      return false;
    }
    const loaded = loadTranscriptMessages(s.conversationId, 'merged', DEFAULT_HISTORY_LIMIT);
    s._transcriptFingerprint = fp;
    s._truncHealCheckedFp = fp;
    const diskMsgs = loaded.messages.filter((m) => m.role !== 'system');
    const memMsgs = memMsgsPre;
    const diskTruncCount = diskMsgs.filter((m) => typeof m.text === 'string' && TRUNCATED_PLACEHOLDER_RE.test(m.text)).length;
    // 若磁盘消息更多，或内存消息尚未按时间有序排列（旧版拼接顺序），或存在旧版 16MB 截断残留可由 full 恢复，自动重新水合
    let outOfOrder = false;
    for (let i = 1; i < memMsgs.length; i++) {
      if ((Number(memMsgs[i].ts) || 0) + 1000 < (Number(memMsgs[i - 1].ts) || 0)) {
        outOfOrder = true;
        break;
      }
    }
    const canHealTruncated = memTruncCount > 0 && diskMsgs.length > 0 && diskTruncCount < memTruncCount;
    if (diskMsgs.length > memMsgs.length || (outOfOrder && diskMsgs.length >= memMsgs.length) || canHealTruncated) {
      hydrateSessionFromTranscript(s, 'merged', loaded);
      persistSessions();
      return true;
    }
    return false;
  }

  function buildPersistedSessionsJson() {
    const list = Array.from(sessions.values())
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_SESSIONS)
      .map((s) => {
        const obj = serializeSession(s);
        if (Array.isArray(obj.messages) && obj.messages.length > MAX_PERSISTED_MESSAGES) {
          obj.messages = obj.messages.slice(-MAX_PERSISTED_MESSAGES);
        }
        return obj;
      });
    return JSON.stringify(list);
  }

  function flushPersistAsync() {
    if (opts.disablePersistence || persistInFlight) return;
    persistInFlight = true;
    persistDirty = false;
    let payload = '';
    try {
      payload = buildPersistedSessionsJson();
    } catch (e) {
      persistInFlight = false;
      log('[ag] persistSessions serialize error: ' + e.message);
      return;
    }
    atomicStore.atomicWriteFile(sessionsFile, payload, { encoding: 'utf8' })
      .catch((e) => {
        log('[ag] persistSessions error: ' + (e && e.message));
      })
      .finally(() => {
        persistInFlight = false;
        if (persistDirty) {
          persistDirty = false;
          flushPersistAsync();
        }
      });
  }

  function persistSessions(immediate) {
    if (opts.disablePersistence) return;
    if (immediate) {
      if (persistTimer) {
        clearTimeout(persistTimer);
        persistTimer = null;
      }
      persistDirty = false;
      try {
        atomicStore.atomicWriteFileSync(sessionsFile, buildPersistedSessionsJson(), { encoding: 'utf8' });
      } catch (e) {
        log('[ag] persistSessions error: ' + e.message);
      }
      return;
    }
    persistDirty = true;
    if (persistTimer) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      flushPersistAsync();
    }, 250);
    if (persistTimer && typeof persistTimer.unref === 'function') persistTimer.unref();
  }

  const MAX_READ_STATE_KEYS = 500;
  let readState = {
    version: 1,
    baselineTs: Number(opts.initialReadBaselineTs) > 0 ? Number(opts.initialReadBaselineTs) : Date.now(),
    readAckTs: {},
    warnAckTs: {},
  };
  let readStateTimer = null;
  let readStateDirty = false;
  let readStateInFlight = false;

  function pruneAckMap(mapObj) {
    const entries = Object.entries(mapObj || {}).filter((e) => e[0] && Number(e[1]) > 0);
    if (entries.length <= MAX_READ_STATE_KEYS) return Object.fromEntries(entries.map((e) => [e[0], Number(e[1])]));
    entries.sort((a, b) => Number(b[1]) - Number(a[1]));
    return Object.fromEntries(entries.slice(0, MAX_READ_STATE_KEYS).map((e) => [e[0], Number(e[1])]));
  }

  function buildReadStateJson() {
    return JSON.stringify({
      version: 1,
      baselineTs: Number(readState.baselineTs) || Date.now(),
      readAckTs: pruneAckMap(readState.readAckTs),
      warnAckTs: pruneAckMap(readState.warnAckTs),
    });
  }

  function flushReadStateAsync() {
    if (opts.disablePersistence || readStateInFlight) return;
    readStateInFlight = true;
    readStateDirty = false;
    let payload = '';
    try {
      payload = buildReadStateJson();
    } catch (e) {
      readStateInFlight = false;
      return;
    }
    atomicStore.atomicWriteFile(readStateFile, payload, { encoding: 'utf8' })
      .catch((e) => {
        log('[ag] persistReadState error: ' + (e && e.message));
      })
      .finally(() => {
        readStateInFlight = false;
        if (readStateDirty) {
          readStateDirty = false;
          flushReadStateAsync();
        }
      });
  }

  function persistReadState(immediate) {
    if (opts.disablePersistence) return;
    if (immediate) {
      if (readStateTimer) {
        clearTimeout(readStateTimer);
        readStateTimer = null;
      }
      readStateDirty = false;
      try {
        atomicStore.atomicWriteFileSync(readStateFile, buildReadStateJson(), { encoding: 'utf8' });
      } catch (e) {
        log('[ag] persistReadState sync error: ' + e.message);
      }
      return;
    }
    readStateDirty = true;
    if (readStateTimer) return;
    readStateTimer = setTimeout(() => {
      readStateTimer = null;
      flushReadStateAsync();
    }, 250);
    if (readStateTimer && typeof readStateTimer.unref === 'function') readStateTimer.unref();
  }

  function loadReadState() {
    if (opts.disablePersistence) return;
    try {
      if (fs.existsSync(readStateFile)) {
        const parsed = JSON.parse(fs.readFileSync(readStateFile, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          readState = {
            version: 1,
            baselineTs: Number(parsed.baselineTs) > 0 ? Number(parsed.baselineTs) : Date.now(),
            readAckTs: parsed.readAckTs && typeof parsed.readAckTs === 'object' ? pruneAckMap(parsed.readAckTs) : {},
            warnAckTs: parsed.warnAckTs && typeof parsed.warnAckTs === 'object' ? pruneAckMap(parsed.warnAckTs) : {},
          };
          return;
        }
      }
      // 首次启用已读水位时将当前时刻固化为基线，避免把历史旧会话全部瞬间点亮成绿点
      readState.baselineTs = Number(opts.initialReadBaselineTs) > 0 ? Number(opts.initialReadBaselineTs) : Date.now();
      persistReadState(true);
    } catch (e) {
      log('[ag] loadReadState error: ' + e.message);
    }
  }

  function getReadStatePayload() {
    return {
      baselineTs: Number(readState.baselineTs) || 0,
      readAckTs: Object.assign({}, readState.readAckTs),
      warnAckTs: Object.assign({}, readState.warnAckTs),
    };
  }

  function acknowledgeConversationRead(keysInput, tsInput, ackWarn) {
    const rawKeys = Array.isArray(keysInput) ? keysInput : (keysInput ? [keysInput] : []);
    const cleanKeys = [];
    for (const rawKey of rawKeys) {
      const k = String(rawKey || '').trim();
      if (k && k.length <= 160 && !cleanKeys.includes(k)) cleanKeys.push(k);
    }
    if (cleanKeys.length === 0) return getReadStatePayload();
    const ackTs = Number(tsInput) > 0 ? Math.floor(Number(tsInput)) : Date.now();
    const shouldAckWarn = ackWarn !== false;
    let changed = false;
    for (const k of cleanKeys) {
      const prevRead = Number(readState.readAckTs[k]) || 0;
      if (ackTs > prevRead) {
        readState.readAckTs[k] = ackTs;
        changed = true;
      }
      if (shouldAckWarn) {
        const prevWarn = Number(readState.warnAckTs[k]) || 0;
        if (ackTs > prevWarn) {
          readState.warnAckTs[k] = ackTs;
          changed = true;
        }
      }
    }
    if (changed) {
      readState.readAckTs = pruneAckMap(readState.readAckTs);
      readState.warnAckTs = pruneAckMap(readState.warnAckTs);
      persistReadState(false);
    }
    return getReadStatePayload();
  }

  function loadPersistedSessions() {
    if (opts.disablePersistence) return;
    try {
      if (!fs.existsSync(sessionsFile)) return;
      const raw = fs.readFileSync(sessionsFile, 'utf8');
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return;
      const metaMap = readCliMetadataCache();
      let skippedInternal = 0;
      for (const item of arr) {
        if (!item || !item.id || !item.cwd) continue;
        if (isSessionInternalGhost(item, metaMap)) {
          skippedInternal++;
          continue;
        }
        const s = {
          id: String(item.id),
          projectId: String(item.projectId || ''),
          projectName: String(item.projectName || item.projectId || ''),
          cwd: String(item.cwd),
          conversationId: String(item.conversationId || ''),
          engine: harnessRegistry.normalizeHarnessId(item.engine, isDshRole(item.projectId, null) ? 'dsh' : 'agy'),
          harnessThreads: (item.harnessThreads && typeof item.harnessThreads === 'object') ? Object.assign({}, item.harnessThreads) : {},
          originSource: String(item.originSource || 'cli'),
          title: String(item.title || '新对话'),
          model: String(item.model || ''),
          effort: String(item.effort || ''),
          mode: ALLOWED_MODES.has(item.mode) ? item.mode : 'auto',
          status: 'idle',
          processActive: false,
          createdAt: Number(item.createdAt) || Date.now(),
          updatedAt: Number(item.updatedAt) || Date.now(),
          lastActivityAt: Number(item.updatedAt) || Date.now(),
          lastCompletedTurnTs: Number(item.lastCompletedTurnTs) || 0,
          usage: item.usage || null,
          numTurns: Number(item.numTurns) || 0,
          permissionMode: item.permissionMode || '',
          historyLoaded: Boolean(item.historyLoaded) || (Array.isArray(item.messages) && item.messages.some((m) => m && m.role !== 'system')),
          cliEnvHintSent: Boolean(item.cliEnvHintSent),
          messages: sanitizePersistedMessages(Array.isArray(item.messages) ? item.messages.slice(-MAX_MESSAGES_PER_SESSION) : []),
          pendingQueue: normalizePendingQueue(item.pendingQueue),
          _queuePaused: Array.isArray(item.pendingQueue) && item.pendingQueue.length > 0,
          _queueDrainPending: false,
          sseClients: new Set(),
          proc: null,
          stdoutBuf: '',
          currentAssistantMsg: null,
        };
        sessions.set(s.id, s);
      }
      if (skippedInternal > 0) {
        log('[ag] purged ' + skippedInternal + ' internal/orphan ghost sessions on startup');
        persistSessions(true);
      }
      log('[ag] restored ' + sessions.size + ' adapter sessions');
    } catch (e) {
      log('[ag] loadPersistedSessions error: ' + e.message);
    }
  }

  function getSyncFileForSession(s) {
    const projects = getProjects();
    const proj = projects.find((p) => p.id === s.projectId) || projects.find((p) => p.cwd === s.cwd);
    return proj && proj.syncFile ? proj.syncFile : '';
  }

  function formatSyncDocDisplayPath(syncFile) {
    if (!syncFile) return '';
    const norm = String(syncFile).replace(/\\/g, '/');
    const idx = norm.indexOf('SimpleFileBrain/');
    return idx >= 0 ? norm.slice(idx) : path.basename(syncFile);
  }

  function buildDesktopResumePrompt(syncFile) {
    const rel = formatSyncDocDisplayPath(syncFile);
    return '请先读取 `' + rel + '` 末尾最新的「移动端远程交接记录」，对齐手机端刚完成的进展、改动与结论后再继续工作。';
  }

  function buildHandoffMarkdown(s, note) {
    const nowStr = formatLocalTime(Date.now());
    const recentWeb = s.messages.filter((m) => !m.fromHistory && (m.role === 'user' || m.role === 'assistant'));
    const picks = (recentWeb.length > 0 ? recentWeb : s.messages.filter((m) => m.role === 'user' || m.role === 'assistant')).slice(-10);
    const lines = [
      '## 移动端远程交接记录（' + nowStr + '）',
      '',
      '- **来源会话**：' + (s.title || s.projectName) + (s.conversationId ? ('（`conversation_id`: `' + s.conversationId.slice(0, 8) + '`）') : ''),
    ];
    if (note && String(note).trim()) {
      lines.push('- **交接备注**：' + String(note).trim());
    }
    if (picks.length === 0) {
      lines.push('- **对话要点**：（当前会话暂无可摘录对话，仅记录交接标记）');
    } else {
      lines.push('- **近期对话摘录**：');
      for (const m of picks) {
        const who = m.role === 'user' ? '人类指令' : 'Agent 回复';
        const snippet = String(m.text || '').replace(/\r\n/g, '\n').trim();
        if (!snippet) continue;
        const compact = snippet.length > 800 ? (snippet.slice(0, 800) + '…') : snippet;
        const indented = compact.split('\n').map((l, i) => (i === 0 ? l : '    ' + l)).join('\n');
        lines.push('  - **' + who + '**：' + indented);
      }
    }
    return lines.join('\n') + '\n';
  }

  function serializeSessionSummary(s) {
    let hasDesktopOrigin = false;
    let desktopNewer = false;
    if (s.conversationId && UUID_RE.test(s.conversationId)) {
      const appMt = getDbMtimeMs(desktopDataDir, s.conversationId);
      const cliMt = getDbMtimeMs(cliDataDir, s.conversationId);
      hasDesktopOrigin = appMt > 0;
      desktopNewer = hasDesktopOrigin && appMt > cliMt + 2000;
    }
    const syncFile = getSyncFileForSession(s);
    let lastAssistant = null;
    if (Array.isArray(s.messages)) {
      for (let i = s.messages.length - 1; i >= 0; i--) {
        if (s.messages[i] && s.messages[i].role === 'assistant') {
          lastAssistant = s.messages[i];
          break;
        }
      }
    }
    const lastTurnStatus = lastAssistant ? String(lastAssistant.status || '') : '';
    const lastTurnError = (lastAssistant && lastAssistant.error) ? String(lastAssistant.error).slice(0, 140) : '';
    const lastTurnTs = lastAssistant
      ? Math.max(Number(lastAssistant.completedTs) || 0, Number(lastAssistant.ts) || 0)
      : 0;
    const cliTranscriptMt = (s.conversationId && UUID_RE.test(s.conversationId))
      ? getTranscriptMtimeMs(cliDataDir, s.conversationId)
      : 0;
    const lastActivityTs = Math.max(lastTurnTs, cliTranscriptMt, Number(s.lastCompletedTurnTs) || 0);
    const hasError = Boolean(
      s.status !== 'running' &&
      (s.status === 'error' ||
        Boolean(lastTurnError) ||
        lastTurnStatus === 'ERROR' ||
        lastTurnStatus === 'INTERRUPTED' ||
        lastTurnStatus === 'CANCELED')
    );
    return {
      id: s.id,
      projectId: s.projectId,
      projectName: s.projectName,
      cwd: s.cwd,
      syncFile,
      syncFileName: syncFile ? path.basename(syncFile) : '',
      conversationId: s.conversationId,
      engine: s.engine || 'agy',
      harnessThreads: (s.harnessThreads && typeof s.harnessThreads === 'object') ? Object.assign({}, s.harnessThreads) : {},
      originSource: s.originSource || 'cli',
      hasDesktopOrigin,
      desktopNewer,
      title: s.title,
      model: s.model,
      effort: s.effort,
      mode: s.mode,
      permissionMode: s.permissionMode,
      status: s.status,
      hasError,
      lastTurnStatus,
      lastTurnError,
      lastTurnTs,
      lastCompletedTurnTs: Number(s.lastCompletedTurnTs) || 0,
      lastActivityTs,
      processActive: s.processActive,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      usage: s.usage,
      numTurns: s.numTurns,
      messageCount: s.messages.length,
      pendingQueueCount: Array.isArray(s.pendingQueue) ? s.pendingQueue.length : 0,
      queuePaused: Boolean(s._queuePaused),
      dshWaitingApproval: s._dshWaitingApproval && s._dshWaitingApproval.active ? Object.assign({}, s._dshWaitingApproval) : null,
    };
  }

  function extractStepProgressFromTools(tools) {
    if (!Array.isArray(tools) || !tools.length) return null;
    for (let i = tools.length - 1; i >= 0; i--) {
      const t = tools[i];
      if (!t || typeof t !== 'object') continue;
      const name = String(t.name || '').toLowerCase();
      if (name !== 'update_steps' && !name.endsWith(':update_steps')) continue;
      let argsObj = t.parameters !== undefined && t.parameters !== null ? t.parameters : t.args;
      if (typeof argsObj === 'string') {
        try { argsObj = JSON.parse(argsObj); } catch (e) { argsObj = null; }
      }
      const stepsRaw = argsObj && Array.isArray(argsObj.steps) ? argsObj.steps : null;
      if (!stepsRaw || !stepsRaw.length) continue;
      const steps = [];
      let done = 0;
      let currentTitle = '';
      for (let k = 0; k < Math.min(12, stepsRaw.length); k++) {
        const st = stepsRaw[k];
        if (!st || typeof st !== 'object') continue;
        const status = String(st.status || 'pending');
        const title = String(st.title || '').trim().slice(0, 60);
        if (!title) continue;
        if (status === 'done' || status === 'skipped') done += 1;
        if (status === 'in_progress' && !currentTitle) currentTitle = title;
        steps.push({ title, status });
      }
      if (!steps.length) continue;
      return { done, total: steps.length, currentTitle, steps };
    }
    return null;
  }

  function summarizeToolsForWire(tools) {
    if (!Array.isArray(tools) || tools.length === 0) return null;
    let runningName = '';
    let permBlocked = false;
    for (let i = 0; i < tools.length; i++) {
      const t = tools[i];
      if (!t || typeof t !== 'object') continue;
      const st = String(t.state || '').toUpperCase();
      if (st && st !== 'DONE' && st !== 'INTERRUPTED' && st !== 'CANCELED' && !t.error) {
        runningName = String(t.name || '');
      }
      if (!permBlocked && t.error) {
        const errText = typeof t.error === 'string' ? t.error : JSON.stringify(t.error);
        if (errText && errText.indexOf('permission check failed') >= 0) permBlocked = true;
      }
    }
    const stepProgress = extractStepProgressFromTools(tools);
    const out = {
      count: tools.length,
      runningName,
      permBlocked,
    };
    if (stepProgress) out.stepProgress = stepProgress;
    return out;
  }

  function compactMessageForWire(m) {
    if (!m || typeof m !== 'object' || m.role !== 'assistant') return m;
    const summary = m.toolSummary || summarizeToolsForWire(m.tools);
    const out = Object.assign({}, m, { tools: [] });
    if (summary) out.toolSummary = summary;
    return out;
  }

  const MAX_PENDING_QUEUE = 20;

  function normalizePendingQueue(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    const now = Date.now();
    for (let i = 0; i < raw.length && out.length < MAX_PENDING_QUEUE; i++) {
      const it = raw[i];
      if (!it || typeof it !== 'object') continue;
      const content = String(it.content || '').trim();
      if (!content) continue;
      out.push({
        id: String(it.id || ('q_' + crypto.randomBytes(6).toString('hex'))),
        content,
        createdAt: Number(it.createdAt) || now,
        updatedAt: Number(it.updatedAt) || Number(it.createdAt) || now,
        editing: false,
      });
    }
    return out;
  }

  function serializePendingQueue(s) {
    if (!s || !Array.isArray(s.pendingQueue)) return [];
    return s.pendingQueue.map((it) => ({
      id: it.id,
      content: it.content,
      createdAt: it.createdAt,
      updatedAt: it.updatedAt,
      editing: Boolean(it.editing),
    }));
  }

  function broadcastQueue(s) {
    broadcast(s, 'queue', {
      pendingQueue: serializePendingQueue(s),
      queuePaused: Boolean(s._queuePaused),
      session: serializeSessionSummary(s),
    });
  }

  function maybeDrainPendingQueue(s) {
    if (!s || !sessions.has(s.id)) return false;
    if (s.status !== 'idle') return false;
    if (!Array.isArray(s.pendingQueue) || s.pendingQueue.length === 0) {
      s._queueDrainPending = false;
      return false;
    }
    if (s._queuePaused) return false;
    const head = s.pendingQueue[0];
    if (!head) return false;
    if (head.editing) {
      // 用户正在修改队首请求：挂起等待编辑解锁后再派发，防止抢跑
      s._queueDrainPending = true;
      broadcastQueue(s);
      return false;
    }
    s.pendingQueue.shift();
    s._queueDrainPending = false;
    s._queuePaused = false;
    broadcastQueue(s);
    try {
      sendUserMessage(s, head.content);
      return true;
    } catch (err) {
      log('[ag] drain pendingQueue failed [' + s.id + ']: ' + (err && err.message));
      s.pendingQueue.unshift(head);
      s._queuePaused = true;
      persistSessions();
      broadcastQueue(s);
      return false;
    }
  }

  function schedulePendingQueueDrain(s) {
    if (!s || s._queueDrainScheduled) return;
    s._queueDrainScheduled = true;
    const timer = setTimeout(() => {
      s._queueDrainScheduled = false;
      maybeDrainPendingQueue(s);
    }, 20);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  async function interruptAndSendContent(s, content) {
    const clean = String(content || '').trim();
    if (!clean) throw new Error('插话内容不能为空');
    s._userCanceled = true;
    s._queueDrainPending = false;
    s._queuePaused = false;
    cancelPendingAutoRetry(s, true);
    const wasRunning = s.status === 'running' || Boolean(s.proc);
    if (wasRunning) {
      await releaseProcess(s, true);
      s.status = 'idle';
      let canceledMsg = null;
      if (s.currentAssistantMsg) {
        canceledMsg = s.currentAssistantMsg;
        canceledMsg.status = 'CANCELED';
        if (Array.isArray(canceledMsg.tools) && canceledMsg.tools.length) {
          canceledMsg.tools = canceledMsg.tools.map((t) => {
            if (!t || typeof t !== 'object') return t;
            const st = String(t.state || '').toUpperCase();
            if (!t.error && st && st !== 'DONE' && st !== 'INTERRUPTED' && st !== 'CANCELED') {
              return Object.assign({}, t, { state: 'CANCELED' });
            }
            return t;
          });
        }
        s.currentAssistantMsg = null;
      }
      broadcast(s, 'status', { status: 'idle', processActive: false, canceled: true, interrupted: true, assistantMessage: canceledMsg, session: serializeSessionSummary(s) });
      // 留出短暂窗口让刚退出的 agy 子进程释放 SQLite 会话锁
      await new Promise((r) => setTimeout(r, opts.interruptSettleMs != null ? opts.interruptSettleMs : 150));
    }
    const msg = sendUserMessage(s, clean);
    return { interrupted: wasRunning, message: msg, assistantMessage: s.currentAssistantMsg };
  }

  function serializeSession(s, serOpts) {
    const compactTools = Boolean(serOpts && serOpts.compactTools);
    return Object.assign(serializeSessionSummary(s), {
      historyLoaded: Boolean(s.historyLoaded),
      cliEnvHintSent: Boolean(s.cliEnvHintSent),
      contextStats: computeSessionContextStats(s.messages),
      messages: compactTools ? s.messages.map(compactMessageForWire) : s.messages,
      pendingQueue: serializePendingQueue(s),
      totalMessages: s.messages.length,
      windowStart: 0,
      windowEnd: s.messages.length,
      hasMoreBefore: false,
      hasMoreAfter: false,
    });
  }

  function serializeSessionWindow(s, windowLimit, serOpts) {
    const compactTools = Boolean(serOpts && serOpts.compactTools);
    const sliced = sliceSessionMessages(s.messages, { limit: windowLimit || DEFAULT_WINDOW_LIMIT });
    return Object.assign(serializeSessionSummary(s), {
      historyLoaded: Boolean(s.historyLoaded),
      cliEnvHintSent: Boolean(s.cliEnvHintSent),
      contextStats: computeSessionContextStats(s.messages),
      messages: compactTools ? sliced.messages.map(compactMessageForWire) : sliced.messages,
      pendingQueue: serializePendingQueue(s),
      totalMessages: sliced.totalMessages,
      windowStart: sliced.windowStart,
      windowEnd: sliced.windowEnd,
      hasMoreBefore: sliced.hasMoreBefore,
      hasMoreAfter: sliced.hasMoreAfter,
    });
  }

  function broadcast(s, eventName, payload) {
    if (!s.sseClients.size) return;
    const frame = 'event: ' + eventName + '\ndata: ' + JSON.stringify(payload) + '\n\n';
    for (const client of s.sseClients) {
      try {
        client.write(frame);
      } catch (e) {
        s.sseClients.delete(client);
      }
    }
  }

  function appendMessage(s, msg) {
    s.messages.push(msg);
    if (msg && msg.role !== 'system') s.historyLoaded = true;
    if (s.messages.length > MAX_MESSAGES_PER_SESSION) {
      s.messages.splice(0, s.messages.length - MAX_MESSAGES_PER_SESSION);
    }
    s.updatedAt = Date.now();
    s.lastActivityAt = s.updatedAt;
  }

  function ensureAssistantMessage(s) {
    if (s.currentAssistantMsg) return s.currentAssistantMsg;
    const msg = {
      id: 'm_' + crypto.randomBytes(6).toString('hex'),
      role: 'assistant',
      text: '',
      tools: [],
      subagents: [],
      status: 'RUNNING',
      error: '',
      durationSeconds: 0,
      usage: null,
      ts: Date.now(),
    };
    appendMessage(s, msg);
    s.currentAssistantMsg = msg;
    return msg;
  }

  function readTranscriptTurnUsageSince(convId, sinceTs) {
    if (!convId || !UUID_RE.test(convId)) return null;
    const tp = getTranscriptPaths(cliDataDir, convId);
    try {
      if (!fs.existsSync(tp.compact)) return null;
      const st = fs.statSync(tp.compact);
      if (!st.size) return null;
      const chunkLen = Math.min(st.size, 65536);
      const startPos = Math.max(0, st.size - chunkLen);
      const fd = fs.openSync(tp.compact, 'r');
      const buf = Buffer.alloc(chunkLen);
      const n = fs.readSync(fd, buf, 0, chunkLen, startPos);
      fs.closeSync(fd);
      let text = buf.slice(0, n).toString('utf8');
      if (startPos > 0) {
        const nl = text.indexOf('\n');
        text = nl >= 0 ? text.slice(nl + 1) : '';
      }
      const lines = text.split(/\r?\n/);
      const parsed = [];
      for (let i = 0; i < lines.length; i++) {
        const raw = lines[i].trim();
        if (!raw) continue;
        try {
          parsed.push(JSON.parse(raw));
        } catch (e) {}
      }
      if (!parsed.length) return null;
      const threshold = Number(sinceTs) > 0 ? (Number(sinceTs) - 5000) : 0;
      let startIdx = -1;
      for (let i = parsed.length - 1; i >= 0; i--) {
        const obj = parsed[i];
        if (!obj || obj.type !== 'USER_INPUT') continue;
        const ts = obj.created_at ? Date.parse(obj.created_at) : 0;
        if (!threshold || (Number.isFinite(ts) && ts >= threshold)) {
          startIdx = i + 1;
          break;
        }
      }
      let sumIn = 0;
      let sumOut = 0;
      let sumCache = 0;
      let hit = false;
      for (let i = startIdx >= 0 ? startIdx : 0; i < parsed.length; i++) {
        const obj = parsed[i];
        if (!obj || (obj.type !== 'PLANNER_RESPONSE' && obj.type !== 'CHECKPOINT')) continue;
        if (startIdx < 0 && threshold) {
          const ts = obj.created_at ? Date.parse(obj.created_at) : 0;
          if (!Number.isFinite(ts) || ts < threshold) continue;
        }
        const inT = Number(obj.input_tokens) || 0;
        const outT = Number(obj.output_tokens) || 0;
        const cacheT = Number(obj.cache_read_tokens) || 0;
        if (inT || outT || cacheT) {
          sumIn += inT;
          sumOut += outT;
          sumCache += cacheT;
          hit = true;
        }
      }
      if (!hit) return null;
      return {
        input_tokens: sumIn,
        output_tokens: sumOut,
        cache_read_tokens: sumCache,
        total_tokens: sumIn + sumOut,
      };
    } catch (e) {
      return null;
    }
  }

  function handleStreamEvent(s, ev) {
    if (!ev || typeof ev !== 'object') return;
    s.lastActivityAt = Date.now();
    s.updatedAt = s.lastActivityAt;

    if (ev.event === 'init') {
      if (ev.conversation_id) {
        s.conversationId = String(ev.conversation_id);
        syncSessionHarnessThread(s);
      }
      const info = ev.init || {};
      if (info.permission_mode) s.permissionMode = String(info.permission_mode);
      if (info.model && !s.model && info.model !== 'codex-default' && info.model !== 'dsh-default' && info.model !== 'dsh-web') s.model = String(info.model);
      broadcast(s, 'init', {
        conversationId: s.conversationId,
        cwd: info.cwd || s.cwd,
        model: info.model || s.model,
        permissionMode: s.permissionMode,
        toolsCount: Array.isArray(info.tools) ? info.tools.length : 0,
      });
      persistSessions();
      return;
    }

    if (ev.event === 'step_update') {
      const su = ev.step_update || {};
      if (su.conversation_id && !s.conversationId) {
        s.conversationId = String(su.conversation_id);
        syncSessionHarnessThread(s);
      }
      if (su.step_type === 'user_input') {
        return;
      }
      const msg = ensureAssistantMessage(s);

      if (su.step_type === 'agent_response') {
        const delta = typeof su.text_delta === 'string' ? su.text_delta : '';
        if (delta) {
          msg.text += delta;
        }
        if (su.usage) {
          s._turnStepUsage = su.usage;
          msg.usage = computeTurnUsage(su.usage, s._turnBaseUsage, null, null);
        }
        if (typeof su.duration_seconds === 'number') {
          msg.durationSeconds = resolveTurnDurationSeconds(su.duration_seconds, s._turnStartTs || msg.ts, Date.now());
        }
        broadcast(s, 'delta', {
          messageId: msg.id,
          stepIndex: su.step_index,
          state: su.state || 'ACTIVE',
          textDelta: delta,
          durationSeconds: msg.durationSeconds,
          usage: msg.usage || null,
        });
        return;
      }

      if (su.step_type === 'tool') {
        const ti = su.tool_info || {};
        const toolName = su.tool_name || ti.name || 'tool';
        // 桌面 GUI 专属状态工具（如 update_focus / update_steps）在 agy CLI 中不存在；
        // 续接桌面历史会话时若模型偶发误调，静默忽略，避免在手机端显示干扰性报错卡片。
        if (DESKTOP_ONLY_UI_TOOLS.has(toolName)) {
          log('[ag] ignored desktop-only UI tool call [' + s.id + ']: ' + toolName);
          return;
        }
        const toolEntry = {
          stepIndex: su.step_index,
          name: toolName,
          state: su.state || 'ACTIVE',
          parameters: ti.parameters ? safeJsonClone(ti.parameters, 2000) : null,
          output: ti.output !== undefined ? truncateStr(String(ti.output), MAX_TOOL_OUTPUT_CHARS) : '',
          error: ti.error ? safeJsonClone(ti.error, 1000) : null,
          durationSeconds: typeof su.duration_seconds === 'number' ? su.duration_seconds : null,
        };
        const idx = msg.tools.findIndex((t) => t.stepIndex === toolEntry.stepIndex);
        if (idx >= 0) msg.tools[idx] = toolEntry;
        else msg.tools.push(toolEntry);
        broadcast(s, 'tool', { messageId: msg.id, tool: toolEntry });
        return;
      }

      if (su.subagent_info) {
        const sub = {
          stepIndex: su.step_index,
          state: su.state || 'ACTIVE',
          subagents: Array.isArray(su.subagent_info.subagents) ? su.subagent_info.subagents : [],
        };
        const idx = msg.subagents.findIndex((x) => x.stepIndex === sub.stepIndex);
        if (idx >= 0) msg.subagents[idx] = sub;
        else msg.subagents.push(sub);
        broadcast(s, 'subagent', { messageId: msg.id, subagent: sub });
        return;
      }

      broadcast(s, 'step', {
        messageId: msg.id,
        stepIndex: su.step_index,
        stepType: su.step_type || '',
        state: su.state || '',
      });
      return;
    }

    if (ev.event === 'result') {
      const r = ev.result || {};
      if (r.conversation_id) {
        s.conversationId = String(r.conversation_id);
        syncSessionHarnessThread(s);
      }
      const msg = ensureAssistantMessage(s);
      if (!msg.text && typeof r.response === 'string' && r.response) {
        msg.text = r.response;
      }
      msg.status = r.status || 'SUCCESS';
      msg.error = r.error ? String(r.error) : '';
      const completedNow = Date.now();
      msg.completedTs = completedNow;
      s.lastCompletedTurnTs = completedNow;
      const turnStartTs = s._turnStartTs || msg.ts || completedNow;
      msg.durationSeconds = resolveTurnDurationSeconds(r.duration_seconds, turnStartTs, completedNow);
      const transcriptTurnUsage = s.conversationId ? readTranscriptTurnUsageSince(s.conversationId, turnStartTs) : null;
      const resolvedUsage = computeTurnUsage(r.usage, s._turnBaseUsage, s._turnStepUsage, transcriptTurnUsage);
      if (resolvedUsage) {
        msg.usage = resolvedUsage;
      }
      if (r.usage) {
        s.usage = r.usage;
      }
      if (!String(msg.text || '').trim() && msg.status !== 'ERROR' && (!Array.isArray(msg.tools) || msg.tools.length === 0)) {
        let lastUserText = s._turnLastUserText || '';
        if (!lastUserText && Array.isArray(s.messages)) {
          for (let i = s.messages.length - 1; i >= 0; i--) {
            if (s.messages[i] && s.messages[i].role === 'user') {
              lastUserText = s.messages[i].text || '';
              break;
            }
          }
        }
        const synthReply = buildSlashCommandReply(lastUserText, msg.durationSeconds, msg.usage, msg.status);
        if (synthReply) msg.text = synthReply;
      }
      if (msg.status !== 'ERROR' && String(msg.text || '').trim() && s.mode === 'plan') {
        msg.planMode = true;
      }
      s._turnStartTs = 0;
      s._turnBaseUsage = null;
      s._turnLastUserText = '';
      s._turnStepUsage = null;
      if (typeof r.num_turns === 'number') s.numTurns = r.num_turns;
      s.currentAssistantMsg = null;
      s.status = msg.status === 'ERROR' ? 'error' : 'idle';
      broadcast(s, 'result', {
        message: msg,
        session: serializeSessionSummary(s),
      });
      persistSessions();
      if (msg.status === 'ERROR') {
        s._queueDrainPending = false;
        if (Array.isArray(s.pendingQueue) && s.pendingQueue.length > 0) {
          s._queuePaused = true;
          broadcastQueue(s);
        }
        maybeScheduleDirectAutoRetry(s, msg.error || s._lastStderr, { exitCode: null });
      } else {
        cancelPendingAutoRetry(s, true);
        s._queuePaused = false;
        if (Array.isArray(s.pendingQueue) && s.pendingQueue.length > 0) {
          schedulePendingQueueDrain(s);
        }
      }
    }
  }

  function ensureProcess(s) {
    if (s.proc && !s.proc.killed && s.processActive) return s.proc;
    // 如果会话来自桌面端且 CLI 目录尚无副本，启动前自动只读导入
    if (s.conversationId && UUID_RE.test(s.conversationId)) {
      const cliDb = path.join(cliDataDir, 'conversations', s.conversationId + '.db');
      const appDb = path.join(desktopDataDir, 'conversations', s.conversationId + '.db');
      if (!fs.existsSync(cliDb) && fs.existsSync(appDb)) {
        importDesktopConversationToCli(s.conversationId, false);
      }
    }
    const bin = resolveAgyBin();
    const args = buildAgyArgs({
      conversationId: s.conversationId,
      model: s.model,
      effort: s.effort,
      mode: s.mode,
      cwd: s.cwd,
      extraDirs: getExtraDirs(),
    });
    const wrapped = wrapWorkerCommand(bin, args);
    log('[ag] spawn ' + bin + ' ' + args.join(' ') + ' cwd=' + s.cwd + (wrapped.wrapped ? (' [hidden-desktop=' + wrapped.desktopName + ']') : ''));
    const proc = spawnFn(wrapped.command, wrapped.args, {
      cwd: s.cwd,
      env: buildCleanAgyEnv(process.env),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    s.proc = proc;
    s.processActive = true;
    s.stdoutBuf = '';

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      s.stdoutBuf += chunk;
      let nl;
      while ((nl = s.stdoutBuf.indexOf('\n')) >= 0) {
        const line = s.stdoutBuf.slice(0, nl).trim();
        s.stdoutBuf = s.stdoutBuf.slice(nl + 1);
        if (!line) continue;
        try {
          const parsed = JSON.parse(line);
          handleStreamEvent(s, parsed);
        } catch (e) {
          log('[ag] non-json stdout [' + s.id + ']: ' + line.slice(0, 200));
        }
      }
    });

    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => {
      const text = String(chunk || '').trim();
      if (!text) return;
      s._lastStderr = truncateStr((s._lastStderr ? (s._lastStderr + '\n') : '') + text, 1000);
      log('[ag] stderr [' + s.id + ']: ' + text.slice(0, 300));
      broadcast(s, 'stderr', { text: truncateStr(text, 1500), ts: Date.now() });
    });

    proc.on('error', (err) => {
      log('[ag] spawn error [' + s.id + ']: ' + err.message);
      s.processActive = false;
      s.proc = null;
      s.status = 'error';
      const sysMsg = {
        id: 'm_' + crypto.randomBytes(6).toString('hex'),
        role: 'system',
        text: '启动 agy 失败：' + err.message,
        ts: Date.now(),
      };
      appendMessage(s, sysMsg);
      s.currentAssistantMsg = null;
      broadcast(s, 'status', { status: s.status, processActive: false, error: err.message, message: sysMsg });
      persistSessions();
      maybeScheduleDirectAutoRetry(s, err && err.message, { exitCode: -1 });
    });

    proc.on('close', (code, signal) => {
      log('[ag] proc closed [' + s.id + '] code=' + code + ' signal=' + signal);
      if (s.stdoutBuf.trim()) {
        try {
          handleStreamEvent(s, JSON.parse(s.stdoutBuf.trim()));
        } catch (e) {}
        s.stdoutBuf = '';
      }
      s.processActive = false;
      if (s.proc === proc) s.proc = null;
      const wasRunning = s.status === 'running';
      let closedAssistantMsg = null;
      if (wasRunning) {
        if (s.currentAssistantMsg) {
          closedAssistantMsg = s.currentAssistantMsg;
          closedAssistantMsg.status = code === 0 ? 'DONE' : 'INTERRUPTED';
          if (Array.isArray(closedAssistantMsg.tools) && closedAssistantMsg.tools.length) {
            closedAssistantMsg.tools = closedAssistantMsg.tools.map((t) => {
              if (!t || typeof t !== 'object') return t;
              const st = String(t.state || '').toUpperCase();
              if (!t.error && st && st !== 'DONE' && st !== 'INTERRUPTED' && st !== 'CANCELED') {
                return Object.assign({}, t, { state: code === 0 ? 'DONE' : 'INTERRUPTED' });
              }
              return t;
            });
          }
          if (code && code !== 0 && !closedAssistantMsg.error) {
            closedAssistantMsg.error = s._lastStderr
              ? ('进程退出（code=' + code + '）：' + truncateStr(s._lastStderr, 240))
              : ('进程退出（code=' + code + (signal ? ', signal=' + signal : '') + '）');
          }
          s.currentAssistantMsg = null;
        }
        s.status = code === 0 ? 'idle' : 'error';
      }
      broadcast(s, 'status', {
        status: s.status,
        processActive: false,
        exitCode: code,
        signal: signal || null,
        assistantMessage: closedAssistantMsg,
        session: serializeSessionSummary(s),
      });
      persistSessions();
      if (wasRunning && code && code !== 0 && !s._userCanceled) {
        maybeScheduleDirectAutoRetry(s, (closedAssistantMsg && closedAssistantMsg.error) || s._lastStderr || ('进程退出 code=' + code), { exitCode: code });
      }
    });

    broadcast(s, 'status', {
      status: s.status,
      processActive: true,
      session: serializeSessionSummary(s),
    });
    return proc;
  }

  function releaseProcess(s, forceKill) {
    if (!s.proc) {
      s.processActive = false;
      return Promise.resolve();
    }
    const p = s.proc;
    return new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      p.once('close', finish);
      try {
        if (forceKill) {
          p.kill();
          setTimeout(finish, 2500).unref();
        } else {
          if (p.stdin && !p.stdin.destroyed) p.stdin.end();
          setTimeout(() => {
            try {
              if (s.proc === p && !p.killed) p.kill();
            } catch (e) {}
            finish();
          }, 4000).unref();
        }
      } catch (e) {
        finish();
      }
    });
  }

  function parseBrainRolesMarkdown(readmePath) {
    if (!readmePath || !fs.existsSync(readmePath)) return [];
    try {
      const md = fs.readFileSync(readmePath, 'utf8');
      const roles = [];
      for (const line of md.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('|')) continue;
        const cells = trimmed.split('|').slice(1, -1).map((c) => c.trim());
        if (cells.length < 4) continue;
        if (cells[0].startsWith('---') || /Role ID|角色 ID/i.test(cells[0])) continue;
        const roleId = cells[0].replace(/`/g, '').trim();
        if (!roleId || !/^[A-Za-z0-9_-]{1,64}$/.test(roleId)) continue;
        const label = cells[1].trim() || roleId;
        const platform = cells.length >= 5 ? cells[2].trim() : 'Antigravity';
        const inboxFile = (cells.length >= 5 ? cells[3] : cells[2]).replace(/`/g, '').trim();
        const syncFile = (cells.length >= 5 ? cells[4] : cells[3]).replace(/`/g, '').trim();
        const shortPart = label.includes('·') ? label.split('·').slice(-1)[0].trim() : label;
        roles.push({ id: roleId, label, shortLabel: shortPart || label, platform, inboxFile, syncFile });
      }
      return roles;
    } catch (e) {
      return [];
    }
  }

  function parseBrainLabel(brainDir, fallbackName) {
    for (const rel of [path.join('Agent_Inbox', 'README.md'), 'Readme.md']) {
      const fp = path.join(brainDir, rel);
      try {
        if (!fs.existsSync(fp)) continue;
        const head = fs.readFileSync(fp, 'utf8').slice(0, 600);
        const m = /「([^」\r\n]{1,40})」/.exec(head);
        if (m && m[1].trim()) return m[1].trim();
      } catch (e) {}
    }
    return fallbackName;
  }

  function getPrimaryStudioRoot() {
    const fromInbox = memoryArchiveMod.resolveStudioDirFromInbox(getInboxDir());
    if (fromInbox && fs.existsSync(fromInbox)) return fromInbox;
    const wsList = buildWorkspacesList().workspaces;
    if (wsList.length && wsList[0].cwd) return wsList[0].cwd;
    return ROOT_DIR;
  }

  function resolveSkillScript(studioDir, scriptName) {
    const candidates = [];
    if (studioDir) candidates.push(path.join(studioDir, 'FTAgentSkills', 'ft-multi-agent-game-studio', 'scripts', scriptName));
    const primaryRoot = getPrimaryStudioRoot();
    if (primaryRoot && primaryRoot !== studioDir) {
      candidates.push(path.join(primaryRoot, 'FTAgentSkills', 'ft-multi-agent-game-studio', 'scripts', scriptName));
    }
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return candidates[0] || '';
  }

  function execNodeScript(scriptPath, args, cwd, timeoutMs) {
    return new Promise((resolve, reject) => {
      if (!scriptPath || !fs.existsSync(scriptPath)) {
        reject(new Error('未找到脚本文件：' + (scriptPath || '(空)')));
        return;
      }
      const launch = wrapWorkerCommand(process.execPath, [scriptPath].concat(args || []));
      execFileFn(
        launch.command,
        launch.args,
        { cwd: cwd || path.dirname(scriptPath), timeout: timeoutMs || 60000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
        (err, stdout, stderr) => {
          const out = String(stdout || '').trim();
          const errText = String(stderr || '').trim();
          if (err) {
            reject(new Error(errText || err.message || '脚本执行失败'));
            return;
          }
          let json = null;
          try { json = out ? JSON.parse(out) : null; } catch (e) {}
          resolve({ stdout: out, stderr: errText, json });
        }
      );
    });
  }

  function getFederatedRolesForStudioDir(studioDir) {
    if (!studioDir || !fs.existsSync(studioDir)) return [];
    const brains = memoryArchiveMod.discoverStudioBrains(studioDir).filter((b) => !b.isCore);
    const out = [];
    for (const b of brains) {
      const roles = parseBrainRolesMarkdown(path.join(b.dir, 'Agent_Inbox', 'README.md'));
      const projDir = path.join(studioDir, b.project);
      const roleCwd = fs.existsSync(projDir) && fs.statSync(projDir).isDirectory() ? projDir : studioDir;
      for (const r of roles) {
        out.push({
          id: r.id,
          name: r.label,
          shortLabel: r.shortLabel,
          project: b.project,
          brainName: b.name,
          platform: r.platform,
          aliases: ['_' + r.id + '_', '_' + r.label + '_', 'ft-role:' + r.id],
          cwd: roleCwd,
          exists: fs.existsSync(roleCwd),
          syncFile: r.syncFile ? path.join(b.dir, 'Human_AI_Sync_Info', r.syncFile) : '',
          inboxFile: r.inboxFile ? path.join(b.dir, 'Agent_Inbox', r.inboxFile) : '',
        });
      }
    }
    return out;
  }

  function resolveFederatedRoleEntry(roleId) {
    const clean = String(roleId || '').trim();
    if (!clean) return null;
    const wsList = buildWorkspacesList().workspaces;
    for (const ws of wsList) {
      const list = getFederatedRolesForStudioDir(ws.cwd);
      const hit = list.find((r) => r.id === clean);
      if (hit) return hit;
    }
    return null;
  }

  function matchConversationForRoleId(roleId, roleLabel, desktopConvs, cliConvs, legacyProjectId) {
    const roleTag = 'ft-role:' + String(roleId || '').toLowerCase();
    const idToken = '_' + String(roleId || '').toLowerCase() + '_';
    const labelToken = roleLabel ? ('_' + String(roleLabel).toLowerCase() + '_') : '';
    const checkList = (list) => {
      for (const c of (list || [])) {
        if (!c) continue;
        const tags = Array.isArray(c.tags) ? c.tags.map((t) => String(t).toLowerCase()) : [];
        if (tags.includes(roleTag)) return c;
        const titleLow = String(c.title || '').toLowerCase();
        if (titleLow.includes(idToken) || (labelToken && titleLow.includes(labelToken))) return c;
      }
      return null;
    };
    const direct = checkList(cliConvs) || checkList(desktopConvs);
    if (direct) return direct;
    if (legacyProjectId) {
      return findBestConversationForProject(legacyProjectId, desktopConvs, cliConvs);
    }
    return null;
  }

  function buildMemoryRecoveryPrompt(role, brainName, projectName, projectLabel) {
    const rid = String((role && role.id) || '').trim();
    const label = String((role && role.label) || rid).trim();
    const brain = String(brainName || 'SimpleFileBrain').trim() || 'SimpleFileBrain';
    const syncRel = brain + '/Human_AI_Sync_Info/' + ((role && role.syncFile) || ('Agent同步状态-' + label + '.md'));
    const inboxRel = brain + '/Agent_Inbox/' + ((role && role.inboxFile) || ('inbox-' + rid + '.md'));
    const agentsRel = brain + '/Human_AI_Sync_Info/agents/' + rid + '/';
    const activeViewRel = brain + '/MemoryArchive/_ACTIVE_MEMORY_VIEW.md';
    if (projectName) {
      return '【按身份找回记忆】你好！你是子项目「' + (projectLabel || projectName) + '（' + projectName + '）」专职「' + label + '」（角色 ID：' + rid + '）。' +
        '请立即按顺序重读：1) 中台 SimpleFileBrain/docsRules/（Agent工作纪律.md 含中台PM单口网关纪律）；' +
        '2) 本项目大脑 ' + brain + '/Readme.md、' + brain + '/Agent_Inbox/README.md 与 ' + brain + '/Agent_Inbox/board.md；' +
        '3) 你的同步档案 ' + syncRel + '、收件箱 ' + inboxRel + ' 及工单目录 ' + agentsRel + '；' +
        '4) 优先阅读只读滑动记忆视图 ' + activeViewRel + '（含 [PINNED] 永不遗忘项、近 2 日详版与周/月摘要索引，按需下钻冷库）。' +
        '读完后请简述你当前状态与待办事项，无缝接续工作！';
    }
    return '【按身份找回记忆】你好！你是本工作室专职「' + label + '」（角色 ID：' + rid + '）。' +
      '请立即按顺序重读：1) SimpleFileBrain/Readme.txt 与 SimpleFileBrain/docsRules/（Agent工作纪律.md、Agent代码工程纪律.md）；' +
      '2) 全局路由 SimpleFileBrain/Agent_Inbox/README.md、看板 SimpleFileBrain/Agent_Inbox/board.md 与你的同步档案 ' + syncRel + '；' +
      '3) 你的收件箱 ' + inboxRel + ' 及工单目录 ' + agentsRel + '；' +
      '4) 优先阅读只读滑动记忆视图 SimpleFileBrain/MemoryArchive/_ACTIVE_MEMORY_VIEW.md（含 [PINNED] 永不遗忘项、近 2 日详版与周/月摘要索引，按需下钻冷库）。' +
      '读完后请简述你当前状态与待办事项，无缝接续工作！';
  }

  function discoverFederatedStudios(preloadedDesktopConvs, preloadedCliConvs) {
    const wsBundle = buildWorkspacesList();
    const desktopConvs = preloadedDesktopConvs || listDesktopConversations();
    const cliConvs = preloadedCliConvs || listCliDiskConversations();
    const dshDiskSessions = (!opts.disableDshDiskScan && (opts.dshHome || !opts.disablePersistence))
      ? dshHeadless.listDshDiskSessions(opts)
      : [];
    const studios = [];

    for (const ws of wsBundle.workspaces) {
      const brains = memoryArchiveMod.discoverStudioBrains(ws.cwd);
      const coreBrain = brains.find((b) => b.isCore) || null;
      const coreRolesRaw = coreBrain ? parseBrainRolesMarkdown(path.join(coreBrain.dir, 'Agent_Inbox', 'README.md')) : [];
      const coreRoles = coreRolesRaw.map((r) => {
        let activeSess = null;
        for (const s of sessions.values()) {
          if (s.projectId === r.id) {
            if (!activeSess || s.updatedAt > activeSess.updatedAt) activeSess = s;
          }
        }
        const coreIsCodex = Boolean((activeSess && activeSess.engine === 'codex') || isCodexRole(r.id, r));
        const coreIsDsh = !coreIsCodex && Boolean((activeSess && activeSess.engine === 'dsh') || isDshRole(r.id, r));
        const matchedDsh = coreIsDsh ? dshHeadless.matchDshSessionForRole(r.id, r.label, dshDiskSessions, '') : null;
        const matchedConv = coreIsDsh ? null : matchConversationForRoleId(r.id, r.label, desktopConvs, cliConvs, r.id);
        if (activeSess && matchedDsh && matchedDsh.exactRoleMatch && !activeSess.proc && activeSess.conversationId !== matchedDsh.id) {
          activeSess.conversationId = matchedDsh.id;
          if (matchedDsh.cwd && fs.existsSync(matchedDsh.cwd)) activeSess.cwd = matchedDsh.cwd;
          activeSess.title = matchedDsh.title || activeSess.title;
          activeSess._dshHistoryFingerprint = '';
          activeSess._dshSyncedCursor = -1;
          activeSess._dshLoadedConvId = '';
          ensureLatestHistoryLoaded(activeSess);
        }
        const coreSummary = activeSess ? serializeSessionSummary(activeSess) : null;
        const coreConvId = (activeSess && activeSess.conversationId) || (matchedDsh && matchedDsh.id) || (matchedConv && matchedConv.id) || '';
        const coreLiveDsh = coreIsDsh && coreConvId ? dshLiveStatusMap.get(coreConvId) : null;
        const coreRunning = Boolean((activeSess && activeSess.status === 'running') || (coreLiveDsh && coreLiveDsh.running));
        return {
          id: r.id,
          label: r.label,
          shortLabel: r.shortLabel,
          platform: coreIsCodex ? 'Codex' : (coreIsDsh ? 'DSH' : r.platform),
          engine: coreIsCodex ? 'codex' : (coreIsDsh ? 'dsh' : 'agy'),
          inboxFile: r.inboxFile,
          syncFile: r.syncFile,
          brainName: 'SimpleFileBrain',
          cwd: (activeSess && activeSess.cwd) || (matchedDsh && matchedDsh.cwd) || ws.cwd,
          sessionId: activeSess ? activeSess.id : '',
          conversationId: coreConvId,
          source: (activeSess && activeSess.originSource) || (matchedDsh ? 'dsh' : ((matchedConv && matchedConv.source) || 'cli')),
          title: (activeSess && activeSess.title) || (matchedDsh && matchedDsh.title) || (matchedConv && matchedConv.title) || ('_' + r.id + '_ ' + r.label),
          isRunning: coreRunning,
          hasSession: Boolean(activeSess || (matchedDsh && matchedDsh.id) || (matchedConv && matchedConv.id)),
          hasError: Boolean(coreSummary && !coreRunning && coreSummary.hasError),
          lastTurnStatus: coreSummary ? (coreSummary.lastTurnStatus || '') : '',
          lastTurnError: coreSummary ? (coreSummary.lastTurnError || '') : '',
          lastTurnTs: coreSummary ? (coreSummary.lastTurnTs || 0) : 0,
          lastActivityTs: Math.max(
            coreSummary ? (coreSummary.lastActivityTs || 0) : 0,
            (coreLiveDsh && Number(coreLiveDsh.updatedAt)) || 0,
            (matchedDsh && Number(matchedDsh.modifiedMs)) || 0,
            (matchedConv && Number(matchedConv.modifiedMs)) || 0
          ),
          updatedAt: activeSess ? (activeSess.updatedAt || 0) : Math.max((matchedDsh && Number(matchedDsh.modifiedMs)) || 0, (matchedConv && Number(matchedConv.modifiedMs)) || 0),
          messageCount: activeSess && Array.isArray(activeSess.messages) ? activeSess.messages.length : 0,
          recoveryPrompt: buildMemoryRecoveryPrompt(r, 'SimpleFileBrain', '', ''),
        };
      });
      const subBrains = brains.filter((b) => !b.isCore);
      const subprojects = [];

      for (const sb of subBrains) {
        const relBrain = sb.relativeBrainPath || sb.name;
        const isEmbedded = Boolean(sb.isEmbedded);
        const label = parseBrainLabel(sb.dir, sb.project);
        const readmePath = path.join(sb.dir, 'Agent_Inbox', 'README.md');
        const roles = parseBrainRolesMarkdown(readmePath);
        const projDir = path.join(ws.cwd, sb.project);
        const projDirExists = fs.existsSync(projDir) && fs.statSync(projDir).isDirectory();
        const hasNestedGit = Boolean(isEmbedded && fs.existsSync(path.join(sb.dir, '.git')));
        const hasGit = isEmbedded
          ? Boolean(projDirExists && fs.existsSync(path.join(projDir, '.git')))
          : fs.existsSync(path.join(sb.dir, '.git'));
        const subInboxDir = path.join(sb.dir, 'Agent_Inbox');
        const busSummary = bus.listAllTickets(subInboxDir);

        let slotState = null;
        const liveSlot = projectDriverSlots.get(sb.project) || null;
        if (liveSlot) {
          slotState = liveSlot.getStatus().state;
        } else {
          try {
            const sf = path.join(subInboxDir, 'auto-driver-state.json');
            if (fs.existsSync(sf)) {
              const diskState = JSON.parse(fs.readFileSync(sf, 'utf8'));
              // 服务重启后内存无活跃槽位时，自动将磁盘残留的 RUNNING 修正为安全暂停，避免项目长期误报「工作中」
              if (diskState && diskState.status === 'RUNNING') {
                diskState.status = 'STOPPED_BY_HUMAN';
                diskState.stoppedAt = Date.now();
                diskState.updatedAt = diskState.stoppedAt;
                diskState.stopReason = '服务重启，已自动安全暂停，等待 PM 或人类按需重新启动';
                diskState.activeDispatches = [];
                try {
                  atomicStore.atomicWriteFileSync(sf, JSON.stringify(diskState, null, 2), { encoding: 'utf8' });
                } catch (e) {}
              }
              slotState = diskState;
            }
          } catch (e) {}
        }

        let runningCount = 0;
        let activeCount = 0;
        const roleNodes = roles.map((r) => {
          const isDevLegacy = r.id === ('Dev_' + sb.project);
          let activeSess = null;
          for (const s of sessions.values()) {
            if (s.projectId === r.id || (isDevLegacy && s.projectId === sb.project)) {
              if (!activeSess || s.updatedAt > activeSess.updatedAt) activeSess = s;
            }
          }
          const roleIsCodex = Boolean((activeSess && activeSess.engine === 'codex') || isCodexRole(r.id, r));
          const roleIsDsh = !roleIsCodex && Boolean((activeSess && activeSess.engine === 'dsh') || isDshRole(r.id, r));
          const matchedDsh = roleIsDsh ? dshHeadless.matchDshSessionForRole(r.id, r.label, dshDiskSessions, isDevLegacy ? sb.project : '') : null;
          const matchedConv = roleIsDsh ? null : matchConversationForRoleId(r.id, r.label, desktopConvs, cliConvs, isDevLegacy ? sb.project : '');
          if (activeSess && matchedDsh && matchedDsh.exactRoleMatch && !activeSess.proc && activeSess.conversationId !== matchedDsh.id) {
            activeSess.conversationId = matchedDsh.id;
            if (matchedDsh.cwd && fs.existsSync(matchedDsh.cwd)) activeSess.cwd = matchedDsh.cwd;
            activeSess.title = matchedDsh.title || activeSess.title;
            activeSess._dshHistoryFingerprint = '';
            activeSess._dshSyncedCursor = -1;
            activeSess._dshLoadedConvId = '';
            ensureLatestHistoryLoaded(activeSess);
          }
          const sessSummary = activeSess ? serializeSessionSummary(activeSess) : null;
          const roleConvId = (activeSess && activeSess.conversationId) || (matchedDsh && matchedDsh.id) || (matchedConv && matchedConv.id) || '';
          const roleLiveDsh = roleIsDsh && roleConvId ? dshLiveStatusMap.get(roleConvId) : null;
          const isRunning = Boolean((activeSess && activeSess.status === 'running') || (roleLiveDsh && roleLiveDsh.running));
          const hasSession = Boolean(activeSess || (matchedDsh && matchedDsh.id) || (matchedConv && matchedConv.id));
          if (isRunning) runningCount++;
          if (activeSess) activeCount++;
          return {
            id: r.id,
            label: r.label,
            shortLabel: r.shortLabel,
            platform: roleIsCodex ? 'Codex' : (roleIsDsh ? 'DSH' : r.platform),
            engine: roleIsCodex ? 'codex' : (roleIsDsh ? 'dsh' : 'agy'),
            inboxFile: r.inboxFile,
            syncFile: r.syncFile,
            brainName: relBrain,
            relativeBrainPath: relBrain,
            isEmbedded,
            cwd: (activeSess && activeSess.cwd) || (matchedDsh && matchedDsh.cwd) || (projDirExists ? projDir : ws.cwd),
            sessionId: activeSess ? activeSess.id : '',
            conversationId: roleConvId,
            source: (activeSess && activeSess.originSource) || (matchedDsh ? 'dsh' : ((matchedConv && matchedConv.source) || 'cli')),
            title: (activeSess && activeSess.title) || (matchedDsh && matchedDsh.title) || (matchedConv && matchedConv.title) || ('_' + r.id + '_ ' + r.label),
            isRunning,
            hasSession,
            hasError: Boolean(sessSummary && !isRunning && sessSummary.hasError),
            lastTurnStatus: sessSummary ? (sessSummary.lastTurnStatus || '') : '',
            lastTurnError: sessSummary ? (sessSummary.lastTurnError || '') : '',
            lastTurnTs: sessSummary ? (sessSummary.lastTurnTs || 0) : 0,
            lastActivityTs: Math.max(
              sessSummary ? (sessSummary.lastActivityTs || 0) : 0,
              (roleLiveDsh && Number(roleLiveDsh.updatedAt)) || 0,
              (matchedDsh && Number(matchedDsh.modifiedMs)) || 0,
              (matchedConv && Number(matchedConv.modifiedMs)) || 0
            ),
            updatedAt: Math.max(
              activeSess ? (activeSess.updatedAt || 0) : 0,
              (roleLiveDsh && Number(roleLiveDsh.updatedAt)) || 0,
              (matchedDsh && Number(matchedDsh.modifiedMs)) || 0,
              (matchedConv && Number(matchedConv.modifiedMs)) || 0
            ),
            messageCount: activeSess && Array.isArray(activeSess.messages) ? activeSess.messages.length : 0,
            recoveryPrompt: buildMemoryRecoveryPrompt(r, relBrain, sb.project, label),
          };
        });

        const slotRunning = Boolean(liveSlot && slotState && slotState.status === 'RUNNING');
        const openTickets = ((busSummary.counts && busSummary.counts.PENDING) || 0) + ((busSummary.counts && busSummary.counts.DISPATCHED) || 0);
        const moState = runningCount > 0
          ? 'running'
          : ((activeCount > 0 || openTickets > 0 || slotRunning) ? 'active' : 'dormant');

        subprojects.push({
          id: sb.project,
          name: sb.project,
          label,
          studioId: ws.id,
          brainName: relBrain,
          relativeBrainPath: relBrain,
          brainDir: sb.dir,
          isEmbedded,
          projectDir: projDir,
          projectDirExists: projDirExists,
          hasGit,
          hasNestedGit,
          state: moState,
          runningCount,
          activeCount,
          openTickets,
          busCounts: busSummary.counts,
          slotStatus: slotState ? slotState.status : 'IDLE',
          slotRunId: slotState ? (slotState.runId || '') : '',
          roles: roleNodes,
        });
      }

      studios.push({
        id: ws.id,
        name: ws.name,
        cwd: ws.cwd,
        exists: ws.exists,
        isDefault: ws.isDefault,
        isStudioRoot: ws.isStudioRoot,
        hasCoreBrain: Boolean(coreBrain),
        coreBrainDir: coreBrain ? coreBrain.dir : '',
        coreRoleCount: coreRoles.length,
        coreRoles,
        subprojects,
      });
    }
    return studios;
  }

  function spawnDshTurn(s, prompt, placeholderMsg) {
    // 接管已有 DSH 会话时，确保启动 cwd 与该会话原记录的 cwd 一致
    let runCwd = s.cwd;
    const diskList = (!opts.disableDshDiskScan && (opts.dshHome || !opts.disablePersistence))
      ? dshHeadless.listDshDiskSessions(opts)
      : [];
    if (s.conversationId && dshHeadless.DSH_SESSION_ID_RE.test(s.conversationId)) {
      const hit = diskList.find((x) => x && x.id === s.conversationId);
      if (hit && hit.cwd && fs.existsSync(hit.cwd)) {
        runCwd = hit.cwd;
        s.cwd = hit.cwd;
      }
    }

    // 优先走本机 dsh web (127.0.0.1:3080) 原生 RPC：
    // 1) 直接支持 standard preset 会话（如用户在 DSH 中建好的 Dev_FeiTuCart），绕开 headless assertAdoptable 拒绝；
    // 2) 缺失席位经 workspace/create + session/create + session/rename 创建，用户在 DSH Web 侧边栏立即可见全部会话。
    if (shouldUseDshWebRpc()) {
      let targetSid = (s.conversationId && dshHeadless.DSH_SESSION_ID_RE.test(s.conversationId))
        ? s.conversationId
        : '';
      if (targetSid) {
        const wsSet = (!opts.disableDshDiskScan && (opts.dshHome || !opts.disablePersistence))
          ? dshHeadless.loadDshWorkspaceSessionIdSet(opts)
          : null;
        if (wsSet && wsSet.size > 0 && !wsSet.has(targetSid)) {
          log('[dsh-web] session ' + targetSid + ' is not attached to any DSH workspace (headless orphan); creating visible DSH Web session');
          targetSid = '';
        }
      }
      const desiredTitle = (s.projectId && /^[A-Za-z0-9_-]{2,64}$/.test(s.projectId))
        ? s.projectId
        : (s.title || '');
      let rpcFinished = false;
      const handle = dshWebClient.startDshWebTurn({
        sessionId: targetSid,
        cwd: runCwd,
        title: desiredTitle,
        prompt,
        permissionMode: s.mode || 'bypass',
        model: (s.model && s.model !== 'dsh-default' && s.model !== 'dsh-web') ? s.model : '',
        reasoningEffort: s.effort || '',
        mode: 'queue',
        onInputRequired: (info) => {
          const isWait = Boolean(info && info.active);
          s._dshWaitingApproval = isWait
            ? {
                active: true,
                sessionId: (info && info.sessionId) || s.conversationId || '',
                pendingKinds: Array.isArray(info && info.pendingKinds) ? info.pendingKinds : ['approval'],
                ts: Date.now(),
              }
            : null;
          broadcast(s, 'input_required', {
            active: isWait,
            dshWaitingApproval: s._dshWaitingApproval,
            session: serializeSessionSummary(s),
          });
          broadcast(s, 'status', {
            status: s.status,
            processActive: s.processActive,
            session: serializeSessionSummary(s),
          });
        },
        onAgEvent: (agEv) => {
          if (agEv && agEv.event === 'result') {
            rpcFinished = true;
            s._dshWaitingApproval = null;
          }
          handleStreamEvent(s, agEv);
        },
        log,
      });
      s.proc = handle;
      s.processActive = true;
      handle.on('close', (code, signal) => {
        log('[dsh-web] turn close [' + s.id + '] code=' + code + ' signal=' + signal);
        if (s.proc === handle) {
          s.proc = null;
          s.processActive = false;
        }
        if (!rpcFinished) {
          rpcFinished = true;
          if (s._userCanceled) {
            placeholderMsg.status = 'CANCELED';
            s.currentAssistantMsg = null;
            s.status = 'idle';
            broadcast(s, 'status', { status: 'idle', processActive: false, canceled: true, assistantMessage: placeholderMsg, session: serializeSessionSummary(s) });
            persistSessions();
          } else {
            handleStreamEvent(s, {
              event: 'result',
              result: {
                conversation_id: s.conversationId || targetSid || '',
                status: code === 0 ? 'SUCCESS' : 'ERROR',
                response: placeholderMsg.text || '',
                error: code === 0 ? '' : 'DSH Web 会话驱动异常中断',
              },
            });
          }
        }
      });
      return handle;
    }

    const launch = opts.dshSpawnFn
      ? { command: opts.dshBin || 'dsh', prefixArgs: [], resolvedPath: opts.dshBin || 'dsh' }
      : dshHeadless.resolveDshLaunchSpec(opts);
    if (!launch) {
      throw new Error('本机未找到 dsh 可执行文件，无法唤醒 DSH 会话');
    }
    const webPatchFile = dshHeadless.resolveDshHeadlessPatchFile(opts);
    const extraDirs = getExtraDirs().slice();
    if (s.cwd && extraDirs.indexOf(s.cwd) < 0) extraDirs.push(s.cwd);
    const headlessArgs = dshHeadless.buildDshHeadlessArgs({
      sessionId: s.conversationId || '',
      permissionMode: s.mode === 'plan' ? 'read-only' : 'workspace-write',
      approvalPolicy: 'never',
      addDirs: extraDirs,
      cwd: runCwd,
      webPatchFile,
    });
    const fullArgs = launch.prefixArgs.concat(headlessArgs);
    const wrappedDsh = wrapWorkerCommand(launch.command, fullArgs);
    log('[dsh-turn] spawn ' + launch.command + ' ' + fullArgs.join(' ') + ' cwd=' + runCwd + (wrappedDsh.wrapped ? (' [hidden-desktop=' + wrappedDsh.desktopName + ']') : ''));
    const proc = dshSpawnFn(wrappedDsh.command, wrappedDsh.args, {
      cwd: runCwd,
      env: buildCleanAgyEnv(process.env),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const mapperState = dshHeadless.createDshTurnMapperState();
    s.proc = proc;
    s.processActive = true;
    s.stdoutBuf = '';

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      s.stdoutBuf += chunk;
      let nl;
      while ((nl = s.stdoutBuf.indexOf('\n')) >= 0) {
        const line = s.stdoutBuf.slice(0, nl).trim();
        s.stdoutBuf = s.stdoutBuf.slice(nl + 1);
        if (!line) continue;
        let ev;
        try {
          ev = JSON.parse(line);
        } catch (e) {
          log('[dsh-turn] non-json stdout [' + s.id + ']: ' + line.slice(0, 160));
          continue;
        }
        const mapped = dshHeadless.mapDshEventToAgEvents(ev, mapperState);
        for (const agEv of mapped) {
          handleStreamEvent(s, agEv);
        }
      }
    });

    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => {
      const txt = String(chunk || '').trim();
      if (!txt) return;
      // 过滤 dsh headless 正常输出到 stderr 的 reasoning 头部，仅在异常诊断中保留真实错误尾段
      if (!/^dsh:\s*reasoning:/i.test(txt)) {
        s._lastStderr = ((s._lastStderr || '') + '\n' + txt).trim().slice(-1200);
      }
    });

    proc.on('error', (err) => {
      log('[dsh-turn] spawn error [' + s.id + ']: ' + err.message);
      if (s.proc === proc) {
        s.proc = null;
        s.processActive = false;
      }
      if (!mapperState.finished) {
        mapperState.finished = true;
        handleStreamEvent(s, {
          event: 'result',
          result: {
            conversation_id: mapperState.sessionId || s.conversationId || '',
            status: 'ERROR',
            response: '',
            error: '启动 dsh headless 失败：' + err.message,
          },
        });
      }
    });

    proc.on('close', (code, signal) => {
      log('[dsh-turn] exit [' + s.id + '] code=' + code + ' signal=' + signal);
      if (s.stdoutBuf && s.stdoutBuf.trim()) {
        const tail = s.stdoutBuf.trim();
        s.stdoutBuf = '';
        try {
          const ev = JSON.parse(tail);
          const mapped = dshHeadless.mapDshEventToAgEvents(ev, mapperState);
          for (const agEv of mapped) handleStreamEvent(s, agEv);
        } catch (e) {}
      }
      if (s.proc === proc) {
        s.proc = null;
        s.processActive = false;
      }
      if (!mapperState.finished) {
        mapperState.finished = true;
        if (s._userCanceled) {
          placeholderMsg.status = 'CANCELED';
          s.currentAssistantMsg = null;
          s.status = 'idle';
          broadcast(s, 'status', { status: 'idle', processActive: false, canceled: true, assistantMessage: placeholderMsg, session: serializeSessionSummary(s) });
          persistSessions();
        } else if (code === 0) {
          handleStreamEvent(s, {
            event: 'result',
            result: {
              conversation_id: mapperState.sessionId || s.conversationId || '',
              status: 'SUCCESS',
              response: placeholderMsg.text || '',
              error: '',
              usage: mapperState.hasUsage ? Object.assign({}, mapperState.usage) : null,
            },
          });
        } else {
          handleStreamEvent(s, {
            event: 'result',
            result: {
              conversation_id: mapperState.sessionId || s.conversationId || '',
              status: 'ERROR',
              response: '',
              error: s._lastStderr || ('dsh headless 异常退出（code=' + code + ', signal=' + signal + '）'),
            },
          });
        }
      }
    });

    try {
      proc.stdin.end(prompt);
    } catch (writeErr) {
      placeholderMsg.status = 'ERROR';
      placeholderMsg.error = '写入 dsh 标准输入失败：' + (writeErr && writeErr.message ? writeErr.message : String(writeErr));
      s.currentAssistantMsg = null;
      s.status = 'error';
      s.proc = null;
      s.processActive = false;
      broadcast(s, 'status', {
        status: s.status,
        processActive: false,
        assistantMessage: placeholderMsg,
        session: serializeSessionSummary(s),
      });
      persistSessions();
      throw writeErr;
    }
    return proc;
  }

  function spawnCodexTurn(s, prompt, placeholderMsg) {
    const launch = opts.codexSpawnFn
      ? { command: opts.codexBin || 'codex', prefixArgs: [], resolvedPath: opts.codexBin || 'codex' }
      : codexHeadless.resolveCodexLaunchSpec(opts);
    if (!launch) {
      throw new Error('本机未找到 codex 可执行文件，无法唤醒 Codex 会话（请安装 Codex CLI/桌面版或设置 CODEX_BIN）');
    }
    const execArgs = codexHeadless.buildCodexExecArgs({
      sessionId: s.conversationId || '',
      mode: s.mode || 'auto',
      permissionMode: s.permissionMode || (s.mode === 'bypass' ? 'bypass' : 'workspace-write'),
      model: (s.model && s.model !== 'codex-default') ? s.model : '',
      effort: s.effort || '',
      addDirs: getExtraDirs(),
      cwd: s.cwd,
    });
    const fullArgs = launch.prefixArgs.concat(execArgs);
    const wrappedCodex = wrapWorkerCommand(launch.command, fullArgs);
    log('[codex-turn] spawn ' + launch.command + ' ' + fullArgs.join(' ') + ' cwd=' + s.cwd + (wrappedCodex.wrapped ? (' [hidden-desktop=' + wrappedCodex.desktopName + ']') : ''));
    const proc = codexSpawnFn(wrappedCodex.command, wrappedCodex.args, {
      cwd: s.cwd,
      env: buildCleanAgyEnv(process.env),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const mapperState = codexHeadless.createCodexTurnMapperState();
    s.proc = proc;
    s.processActive = true;
    s.stdoutBuf = '';

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      s.stdoutBuf += chunk;
      let nl;
      while ((nl = s.stdoutBuf.indexOf('\n')) >= 0) {
        const line = s.stdoutBuf.slice(0, nl).trim();
        s.stdoutBuf = s.stdoutBuf.slice(nl + 1);
        if (!line) continue;
        let ev;
        try {
          ev = JSON.parse(line);
        } catch (e) {
          log('[codex-turn] non-json stdout [' + s.id + ']: ' + line.slice(0, 160));
          continue;
        }
        const mapped = codexHeadless.mapCodexEventToAgEvents(ev, mapperState);
        for (const agEv of mapped) {
          handleStreamEvent(s, agEv);
        }
      }
    });

    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => {
      const txt = String(chunk || '').trim();
      if (!txt) return;
      s._lastStderr = ((s._lastStderr || '') + '\n' + txt).trim().slice(-1200);
    });

    proc.on('error', (err) => {
      log('[codex-turn] spawn error [' + s.id + ']: ' + err.message);
      if (s.proc === proc) {
        s.proc = null;
        s.processActive = false;
      }
      if (!mapperState.finished) {
        mapperState.finished = true;
        handleStreamEvent(s, {
          event: 'result',
          result: {
            conversation_id: mapperState.sessionId || s.conversationId || '',
            status: 'ERROR',
            response: '',
            error: '启动 codex headless 失败：' + err.message,
          },
        });
      }
    });

    proc.on('close', (code, signal) => {
      log('[codex-turn] exit [' + s.id + '] code=' + code + ' signal=' + signal);
      if (s.stdoutBuf && s.stdoutBuf.trim()) {
        const tail = s.stdoutBuf.trim();
        s.stdoutBuf = '';
        try {
          const ev = JSON.parse(tail);
          const mapped = codexHeadless.mapCodexEventToAgEvents(ev, mapperState);
          for (const agEv of mapped) handleStreamEvent(s, agEv);
        } catch (e) {}
      }
      if (s.proc === proc) {
        s.proc = null;
        s.processActive = false;
      }
      if (!mapperState.finished) {
        mapperState.finished = true;
        if (s._userCanceled) {
          placeholderMsg.status = 'CANCELED';
          s.currentAssistantMsg = null;
          s.status = 'idle';
          broadcast(s, 'status', { status: 'idle', processActive: false, canceled: true, assistantMessage: placeholderMsg, session: serializeSessionSummary(s) });
          persistSessions();
        } else if (code === 0) {
          handleStreamEvent(s, {
            event: 'result',
            result: {
              conversation_id: mapperState.sessionId || s.conversationId || '',
              status: 'SUCCESS',
              response: placeholderMsg.text || mapperState.lastEmittedText || '',
              error: '',
              usage: mapperState.hasUsage ? Object.assign({}, mapperState.usage) : null,
            },
          });
        } else {
          handleStreamEvent(s, {
            event: 'result',
            result: {
              conversation_id: mapperState.sessionId || s.conversationId || '',
              status: 'ERROR',
              response: '',
              error: s._lastStderr || ('codex headless 异常退出（code=' + code + ', signal=' + signal + '）'),
            },
          });
        }
      }
    });

    try {
      proc.stdin.end(prompt);
    } catch (writeErr) {
      placeholderMsg.status = 'ERROR';
      placeholderMsg.error = '写入 codex 标准输入失败：' + (writeErr && writeErr.message ? writeErr.message : String(writeErr));
      s.currentAssistantMsg = null;
      s.status = 'error';
      s.proc = null;
      s.processActive = false;
      broadcast(s, 'status', {
        status: s.status,
        processActive: false,
        assistantMessage: placeholderMsg,
        session: serializeSessionSummary(s),
      });
      persistSessions();
      throw writeErr;
    }
    return proc;
  }

  function createSession(params) {
    const cfg = loadConfig();
    const projects = getProjects();
    let proj = null;
    if (params.projectId) {
      proj = projects.find((p) => p.id === params.projectId) || resolveFederatedRoleEntry(params.projectId) || resolveVirtualDshRoleProject(params.projectId) || null;
    }

    const conversationId = typeof params.conversationId === 'string' ? params.conversationId.trim() : '';
    const source = params.source === 'app' || params.source === 'cli' ? params.source : '';
    const syncFromDesktop = Boolean(params.syncFromDesktop);

    let title = typeof params.title === 'string' ? params.title.trim() : '';
    let convTags = [];
    if (conversationId && UUID_RE.test(conversationId)) {
      for (const base of [cliDataDir, desktopDataDir]) {
        const annFile = path.join(base, 'annotations', conversationId + '.pbtxt');
        try {
          if (fs.existsSync(annFile)) {
            const rawAnn = fs.readFileSync(annFile, 'utf8');
            if (!title) title = parsePbtxtTitle(rawAnn);
            convTags = convTags.concat(parsePbtxtTags(rawAnn));
          }
        } catch (e) {}
      }
      if (!title) {
        const metaEntry = readCliMetadataCache()[conversationId];
        if (metaEntry && metaEntry.summary && metaEntry.summary.Title) {
          title = String(metaEntry.summary.Title).trim();
        }
      }
    }

    if (!proj && conversationId && UUID_RE.test(conversationId)) {
      const preview = readFirstPromptPreview(source === 'cli' ? cliDataDir : desktopDataDir, conversationId)
        || readFirstPromptPreview(cliDataDir, conversationId);
      proj = matchProjectForText(title, preview, projects, convTags);
    }
    if (!proj && projects.length > 0 && !params.cwd) {
      proj = projects[0];
    }

    const cwd = proj ? proj.cwd : String(params.cwd || '').trim();
    if (!cwd || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
      throw new Error('项目目录不存在：' + (cwd || '(空)'));
    }

    const mode = ALLOWED_MODES.has(params.mode) ? params.mode : (ALLOWED_MODES.has(cfg.default_mode) ? cfg.default_mode : 'auto');
    const model = typeof params.model === 'string' ? params.model.trim() : String(cfg.default_model || '').trim();
    const effort = typeof params.effort === 'string' && ALLOWED_EFFORTS.has(params.effort.trim()) ? params.effort.trim() : '';

    // 如果是桌面端历史会话，确保已只读导入到 CLI store（首次自动导入；若指定 syncFromDesktop 则强制同步最新）
    const hasDesktopDb = conversationId && UUID_RE.test(conversationId) &&
      fs.existsSync(path.join(desktopDataDir, 'conversations', conversationId + '.db'));
    const hasCliDb = conversationId && UUID_RE.test(conversationId) &&
      fs.existsSync(path.join(cliDataDir, 'conversations', conversationId + '.db'));

    if (conversationId && hasDesktopDb && (!hasCliDb || syncFromDesktop)) {
      importDesktopConversationToCli(conversationId, syncFromDesktop);
    }

    // 复用同一 conversationId 的已有远程会话
    if (conversationId) {
      for (const existing of sessions.values()) {
        if (existing.conversationId === conversationId) {
          if (model) existing.model = model;
          if (mode) existing.mode = mode;
          if (effort) existing.effort = effort;
          if (title && (!existing.title || existing.title === existing.projectName)) existing.title = title;
          if (syncFromDesktop) {
            hydrateSessionFromTranscript(existing, 'app-only');
          } else {
            // 绝不用旧的桌面端快照覆盖已有的远程/CLI 对话；仅当磁盘合并记录更完整时自动补全
            ensureLatestHistoryLoaded(existing);
          }
          existing.updatedAt = Date.now();
          persistSessions();
          return existing;
        }
      }
    }

    const resolvedTitle = title || (proj ? proj.name : path.basename(cwd));
    const roleHint = params.projectId || (proj && proj.id);
    const explicitEngine = harnessRegistry.normalizeHarnessId(params.engine, '');
    const resolvedEngine = explicitEngine
      || (isCodexRole(roleHint, proj)
        ? 'codex'
        : (isDshRole(roleHint, proj) ? 'dsh' : getDefaultHarness()));
    const initThreads = {};
    if (conversationId) initThreads[resolvedEngine] = conversationId;
    const s = {
      id: 'ag_' + crypto.randomBytes(6).toString('hex'),
      projectId: proj ? proj.id : '',
      projectName: proj ? proj.name : path.basename(cwd),
      cwd,
      conversationId,
      engine: resolvedEngine,
      harnessThreads: initThreads,
      _pendingHandoff: null,
      originSource: resolvedEngine !== 'agy' ? resolvedEngine : (source || (hasDesktopDb ? 'app' : 'cli')),
      title: resolvedTitle,
      model,
      effort,
      mode,
      permissionMode: '',
      status: 'idle',
      processActive: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      lastActivityAt: Date.now(),
      usage: null,
      numTurns: 0,
      historyLoaded: false,
      cliEnvHintSent: false,
      messages: [],
      pendingQueue: [],
      _queuePaused: false,
      _queueDrainPending: false,
      sseClients: new Set(),
      proc: null,
      stdoutBuf: '',
      currentAssistantMsg: null,
    };

    if (conversationId) {
      if (resolvedEngine === 'dsh' && dshHeadless.DSH_SESSION_ID_RE.test(conversationId)) {
        const dshList = (!opts.disableDshDiskScan && (opts.dshHome || !opts.disablePersistence))
          ? dshHeadless.listDshDiskSessions(opts)
          : [];
        const dshHit = dshList.find((x) => x && x.id === conversationId);
        if (dshHit && dshHit.cwd && fs.existsSync(dshHit.cwd)) {
          s.cwd = dshHit.cwd;
        }
        const dshMsgs = dshHeadless.loadDshSessionHistory(opts, conversationId, 60);
        if (dshMsgs.length) {
          s.messages = dshMsgs;
          s.historyLoaded = true;
        } else {
          appendMessage(s, {
            id: 'm_' + crypto.randomBytes(6).toString('hex'),
            role: 'system',
            text: '已挂载 DSH 会话 ' + conversationId.slice(0, 16) + '…（发送消息将直接续接该 DSH 会话）',
            ts: Date.now(),
          });
        }
      } else if (resolvedEngine === 'codex' && codexHeadless.CODEX_SESSION_ID_RE.test(conversationId)) {
        const codexMsgs = harnessDiscoveryMod.loadCodexSessionHistory(opts, conversationId, 60);
        if (codexMsgs.length) {
          s.messages = codexMsgs;
          s.historyLoaded = true;
        } else {
          appendMessage(s, {
            id: 'm_' + crypto.randomBytes(6).toString('hex'),
            role: 'system',
            text: '已挂载 Codex 会话 ' + conversationId.slice(0, 12) + '…（发送消息将直接续接该 Codex 线程）',
            ts: Date.now(),
          });
        }
      } else {
        const hydrated = hydrateSessionFromTranscript(s, syncFromDesktop ? 'app-only' : 'merged');
        if (!hydrated) {
          appendMessage(s, {
            id: 'm_' + crypto.randomBytes(6).toString('hex'),
            role: 'system',
            text: '已挂载历史会话 ' + conversationId.slice(0, 8) + '…（发送消息将续接原上下文）',
            ts: Date.now(),
          });
        }
      }
    }

    sessions.set(s.id, s);
    persistSessions();
    return s;
  }

  function spawnOpenAiCompatTurn(s, prompt, placeholderMsg) {
    const handle = openAiCompatClient.startTurn({
      session: s,
      conversationId: s.conversationId || ('oai_' + s.id),
      prompt,
      model: s.model || '',
      effort: s.effort || '',
      onAgEvent: (agEv) => handleStreamEvent(s, agEv),
    });
    s.proc = handle;
    s.processActive = true;
    handle.on('close', () => {
      if (s.proc === handle) {
        s.proc = null;
        s.processActive = false;
      }
      if (s.status === 'running') {
        s.status = s._userCanceled ? 'idle' : 'error';
        if (placeholderMsg && placeholderMsg.status === 'RUNNING') {
          placeholderMsg.status = s._userCanceled ? 'CANCELED' : 'ERROR';
          if (!s._userCanceled && !placeholderMsg.error) {
            placeholderMsg.error = 'OpenAI-Compatible 请求异常中断';
          }
        }
        s.currentAssistantMsg = null;
        broadcast(s, 'status', {
          status: s.status,
          processActive: false,
          assistantMessage: placeholderMsg,
          session: serializeSessionSummary(s),
        });
        persistSessions();
        schedulePendingQueueDrain(s);
      }
    });
    return handle;
  }

  function spawnPluginHarnessTurn(driver, s, prompt, placeholderMsg) {
    if (!driver || typeof driver.startTurn !== 'function') {
      throw new Error('插件 Harness 驱动缺少 startTurn 实现：' + (driver && driver.id));
    }
    const handle = driver.startTurn({
      session: s,
      conversationId: s.conversationId || (driver.id + '_' + s.id),
      prompt,
      model: s.model || '',
      effort: s.effort || '',
      mode: s.mode || 'bypass',
      cwd: s.cwd,
      onAgEvent: (agEv) => handleStreamEvent(s, agEv),
    });
    s.proc = handle || null;
    s.processActive = Boolean(handle);
    if (handle && typeof handle.on === 'function') {
      handle.on('close', () => {
        if (s.proc === handle) {
          s.proc = null;
          s.processActive = false;
        }
        if (s.status === 'running') {
          s.status = s._userCanceled ? 'idle' : 'error';
          if (placeholderMsg && placeholderMsg.status === 'RUNNING') {
            placeholderMsg.status = s._userCanceled ? 'CANCELED' : 'ERROR';
          }
          s.currentAssistantMsg = null;
          broadcast(s, 'status', {
            status: s.status,
            processActive: false,
            assistantMessage: placeholderMsg,
            session: serializeSessionSummary(s),
          });
          persistSessions();
          schedulePendingQueueDrain(s);
        }
      });
    }
    return handle;
  }

  function switchSessionHarness(s, targetEngineRaw) {
    const nextEngine = harnessRegistry.normalizeHarnessId(targetEngineRaw, '');
    if (!nextEngine) {
      const err = new Error('不支持的 Harness 引擎：' + String(targetEngineRaw || '(空)'));
      err.statusCode = 400;
      throw err;
    }
    if (s.status === 'running') {
      const err = new Error('当前回合执行中，请等待完成或先点击停止后再切换后端引擎');
      err.statusCode = 409;
      throw err;
    }
    const prevEngine = harnessRegistry.normalizeHarnessId(s.engine, 'agy');
    if (nextEngine === prevEngine) {
      return { changed: false, message: null, session: serializeSessionSummary(s) };
    }
    if (!s.harnessThreads || typeof s.harnessThreads !== 'object') s.harnessThreads = {};
    if (s.conversationId) {
      s.harnessThreads[prevEngine] = String(s.conversationId);
    }
    releaseProcess(s, false);
    if (prevEngine === 'dsh') {
      stopDshSsePoller(s.id);
    }
    s.engine = nextEngine;
    s.conversationId = String(s.harnessThreads[nextEngine] || '');
    s.model = '';
    s.effort = '';
    s.permissionMode = '';
    s.updatedAt = Date.now();
    s.lastActivityAt = s.updatedAt;

    const hasHistory = Array.isArray(s.messages) && s.messages.some((m) => m && (m.role === 'user' || m.role === 'assistant'));
    const syncFile = getSyncFileForSession(s);
    const handoffSummary = hasHistory
      ? harnessRegistry.buildHandoffSummary(s, prevEngine, nextEngine, { syncFile })
      : '';
    s._pendingHandoff = handoffSummary
      ? { fromEngine: prevEngine, toEngine: nextEngine, summary: handoffSummary }
      : null;

    const prevDef = harnessRegistry.getHarnessDef(prevEngine);
    const nextDef = harnessRegistry.getHarnessDef(nextEngine);
    const resumedThread = Boolean(s.conversationId);
    const noticeMsg = {
      id: 'm_' + crypto.randomBytes(6).toString('hex'),
      role: 'system',
      text: '🔄 已切换后端 Harness：' + prevDef.icon + ' ' + prevDef.shortLabel + ' → ' + nextDef.icon + ' ' + nextDef.shortLabel
        + (resumedThread
          ? '（已恢复该引擎原线程 ' + s.conversationId.slice(0, 8) + '…' + (handoffSummary ? '，下轮将附带跨引擎变更摘要' : '') + '）'
          : (handoffSummary ? '（下轮对话将自动携带近期上下文交接摘要，时间线保持连续）' : '（新引擎线程就绪）')),
      ts: Date.now(),
    };
    appendMessage(s, noticeMsg);
    if (nextEngine === 'dsh' && s.sseClients && s.sseClients.size > 0) {
      ensureDshSsePoller(s);
    }
    persistSessions();
    broadcast(s, 'status', {
      status: s.status,
      processActive: s.processActive,
      message: noticeMsg,
      session: serializeSessionSummary(s),
    });
    return { changed: true, message: noticeMsg, session: serializeSessionSummary(s) };
  }

  function sendUserMessage(s, text, sendOpts) {
    const prompt = String(text || '').trim();
    if (!prompt) throw new Error('消息不能为空');
    if (s.status === 'running') {
      throw new Error('当前回合仍在执行中，请等待完成或先点击停止');
    }
    const isAutoRetry = Boolean(sendOpts && sendOpts.isAutoRetry);
    if (!isAutoRetry) {
      cancelPendingAutoRetry(s, true);
    }
    s._userCanceled = false;
    s._lastStderr = '';
    s._hasUserTurn = true;
    const isDsh = s.engine === 'dsh';
    const isCodex = s.engine === 'codex';
    const isOpenAiCompat = s.engine === 'openai-compat';
    const pluginDriver = (!isDsh && !isCodex && !isOpenAiCompat) ? harnessRegistry.getDriver(s.engine) : null;
    const proc = (isDsh || isCodex || isOpenAiCompat || pluginDriver) ? null : ensureProcess(s);
    const userMsg = {
      id: 'm_' + crypto.randomBytes(6).toString('hex'),
      role: 'user',
      text: prompt,
      ts: Date.now(),
    };
    if (s.messages.filter((m) => m.role === 'user').length === 0 && (!s.title || s.title === s.projectName)) {
      s.title = prompt.replace(/\s+/g, ' ').slice(0, 36);
    }
    appendMessage(s, userMsg);
    s.status = 'running';
    s.currentAssistantMsg = null;
    // 立即预创建 RUNNING 助手占位气泡，消除冷启动期间无状态空白等待
    const placeholderMsg = ensureAssistantMessage(s);
    s._turnStartTs = placeholderMsg.ts;
    s._turnBaseUsage = s.usage ? Object.assign({}, s.usage) : null;
    s._turnLastUserText = prompt;
    s._turnStepUsage = null;

    broadcast(s, 'user', {
      message: userMsg,
      assistantMessage: placeholderMsg,
      session: serializeSessionSummary(s),
    });
    let wirePrompt = prompt;
    if (s._pendingHandoff && s._pendingHandoff.summary) {
      wirePrompt = s._pendingHandoff.summary + '\n\n' + wirePrompt;
      s._pendingHandoff = null;
    }
    if (isDsh) {
      spawnDshTurn(s, wirePrompt, placeholderMsg);
      persistSessions();
      return userMsg;
    }
    if (isCodex) {
      spawnCodexTurn(s, wirePrompt, placeholderMsg);
      persistSessions();
      return userMsg;
    }
    if (isOpenAiCompat) {
      spawnOpenAiCompatTurn(s, wirePrompt, placeholderMsg);
      persistSessions();
      return userMsg;
    }
    if (pluginDriver) {
      spawnPluginHarnessTurn(pluginDriver, s, wirePrompt, placeholderMsg);
      persistSessions();
      return userMsg;
    }
    // 首次在 agy CLI 中续接桌面端导入会话时，附加一行无感环境提示，避免模型惯性调用桌面专属工具 update_focus / update_steps
    if (s.originSource === 'app' && !s.cliEnvHintSent) {
      s.cliEnvHintSent = true;
      wirePrompt = '[环境说明：当前运行在 agy CLI 远程环境，不含桌面端 UI 工具 update_focus / update_steps，请勿调用这两个工具，直接使用现有工具作答。]\n\n' + wirePrompt;
    }
    const payload = JSON.stringify({ event: 'user', message: { content: wirePrompt } }) + '\n';
    try {
      proc.stdin.write(payload);
    } catch (writeErr) {
      placeholderMsg.status = 'ERROR';
      placeholderMsg.error = '写入 agy 标准输入失败：' + (writeErr && writeErr.message ? writeErr.message : String(writeErr));
      s.currentAssistantMsg = null;
      s.status = 'error';
      broadcast(s, 'status', {
        status: s.status,
        processActive: false,
        assistantMessage: placeholderMsg,
        session: serializeSessionSummary(s),
      });
      persistSessions();
      throw writeErr;
    }
    persistSessions();
    return userMsg;
  }

  const webAssetCache = new Map();

  function getWebAssetVersionStamp() {
    let stamp = 0;
    for (const k of Object.keys(AG_WEB_ASSETS)) {
      try {
        const st = fs.statSync(path.join(WEB_ASSETS_DIR, AG_WEB_ASSETS[k].file));
        stamp = Math.max(stamp, Math.floor(st.mtimeMs));
      } catch (e) {}
    }
    return stamp > 0 ? stamp.toString(36) : '0';
  }

  function readWebAssetBundle(assetPath) {
    const spec = AG_WEB_ASSETS[assetPath];
    if (!spec) return null;
    const fullPath = path.join(WEB_ASSETS_DIR, spec.file);
    try {
      const st = fs.statSync(fullPath);
      const cached = webAssetCache.get(fullPath);
      if (cached && cached.mtimeMs === st.mtimeMs) return cached;
      const rawBuf = fs.readFileSync(fullPath);
      const etag = 'W/"' + Math.floor(st.mtimeMs).toString(36) + '-' + rawBuf.length.toString(36) + '"';
      const brBuf = typeof zlib.brotliCompressSync === 'function'
        ? zlib.brotliCompressSync(rawBuf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 } })
        : null;
      const gzipBuf = typeof zlib.gzipSync === 'function'
        ? zlib.gzipSync(rawBuf, { level: 6 })
        : null;
      const bundle = { mtimeMs: st.mtimeMs, contentType: spec.contentType, rawBuf, brBuf, gzipBuf, etag };
      webAssetCache.set(fullPath, bundle);
      return bundle;
    } catch (e) {
      return null;
    }
  }

  function readUiBundle() {
    try {
      const st = fs.statSync(uiFile);
      const assetVer = getWebAssetVersionStamp();
      const cacheKey = Math.floor(st.mtimeMs) + ':' + assetVer;
      if (cachedUiBundle && cacheKey === cachedUiMtime) return cachedUiBundle;
      const rawHtml = fs.readFileSync(uiFile, 'utf8');
      const html = rawHtml.replace(/__AG_ASSET_VER__/g, assetVer);
      const rawBuf = Buffer.from(html, 'utf8');
      const etag = 'W/"' + Math.floor(st.mtimeMs).toString(36) + '-' + assetVer + '-' + rawBuf.length.toString(36) + '"';
      const brBuf = typeof zlib.brotliCompressSync === 'function'
        ? zlib.brotliCompressSync(rawBuf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 } })
        : null;
      const gzipBuf = typeof zlib.gzipSync === 'function'
        ? zlib.gzipSync(rawBuf, { level: 6 })
        : null;
      cachedUiHtml = html;
      cachedUiMtime = cacheKey;
      cachedUiBundle = { html, rawBuf, brBuf, gzipBuf, etag };
      return cachedUiBundle;
    } catch (e) {
      const fallback = htmlTemplates.renderMissingUiFallback();
      return { html: fallback, rawBuf: Buffer.from(fallback, 'utf8'), brBuf: null, gzipBuf: null, etag: '' };
    }
  }

  function readUiHtml() {
    return readUiBundle().html;
  }

  function getInboxDir() {
    const cfg = loadConfig();
    if (opts.inboxDir) return opts.inboxDir;
    return cfg && cfg.inbox_dir ? String(cfg.inbox_dir).trim() : '';
  }

  function getBusRoleMeta() {
    const projects = getProjects();
    const list = projects
      .filter((p) => p.id.toLowerCase() !== 'opengameprj')
      .map((p) => ({ id: p.id, name: p.name, platform: 'antigravity' }));
    if (!list.some((r) => r.id === 'FeiTuCart')) {
      list.push({ id: 'FeiTuCart', name: '废土狂飙 (DSH)', platform: 'dsh' });
    }
    return list;
  }

  function resolveOrCreateRoleSession(roleId) {
    const projects = getProjects();
    let targetProj = projects.find((x) => x.id === roleId) || resolveFederatedRoleEntry(roleId) || resolveVirtualDshRoleProject(roleId);
    if (!targetProj) {
      throw new Error('目标角色未在 config.json 或联邦大脑中配置：' + roleId);
    }
    const useCodex = isCodexRole(roleId, targetProj);
    const useDsh = !useCodex && isDshRole(roleId, targetProj);
    let targetSession = null;
    for (const s of sessions.values()) {
      if (s.projectId === roleId) {
        if (!targetSession || s.updatedAt > targetSession.updatedAt) targetSession = s;
      }
    }
    const matchedDsh = useDsh
      ? dshHeadless.matchDshSessionForRole(
          roleId,
          targetProj.name,
          (!opts.disableDshDiskScan && (opts.dshHome || !opts.disablePersistence)) ? dshHeadless.listDshDiskSessions(opts) : [],
          /^Dev_(.+)$/i.test(roleId) ? roleId.slice(4) : ''
        )
      : null;
    if (targetSession && useCodex && targetSession.engine !== 'codex') {
      targetSession.engine = 'codex';
    } else if (targetSession && useDsh) {
      if (targetSession.engine !== 'dsh') targetSession.engine = 'dsh';
      if (matchedDsh && matchedDsh.exactRoleMatch && !targetSession.proc && targetSession.conversationId !== matchedDsh.id) {
        targetSession.conversationId = matchedDsh.id;
        if (matchedDsh.cwd && fs.existsSync(matchedDsh.cwd)) targetSession.cwd = matchedDsh.cwd;
        targetSession.title = matchedDsh.title || targetSession.title;
        targetSession._dshHistoryFingerprint = '';
        targetSession._dshSyncedCursor = -1;
        targetSession._dshLoadedConvId = '';
        ensureLatestHistoryLoaded(targetSession);
        persistSessions();
      }
    }
    if (!targetSession) {
      if (useCodex) {
        targetSession = createSession({
          projectId: roleId,
          cwd: targetProj.cwd,
          conversationId: targetProj.defaultConversationId || '',
          engine: 'codex',
          source: 'codex',
          title: '_' + roleId + '_ ' + targetProj.name,
        });
      } else if (useDsh) {
        targetSession = createSession({
          projectId: roleId,
          cwd: (matchedDsh && matchedDsh.cwd && fs.existsSync(matchedDsh.cwd)) ? matchedDsh.cwd : targetProj.cwd,
          conversationId: (matchedDsh && matchedDsh.id) || targetProj.defaultConversationId || '',
          engine: 'dsh',
          source: 'dsh',
          title: (matchedDsh && matchedDsh.title) || ('_' + roleId + '_ ' + targetProj.name),
        });
      } else {
        const desktopConvs = listDesktopConversations();
        const cliConvs = listCliDiskConversations();
        const matchedConv = findBestConversationForProject(roleId, desktopConvs, cliConvs)
          || matchConversationForRoleId(roleId, targetProj.name, desktopConvs, cliConvs, '');
        targetSession = createSession({
          projectId: roleId,
          cwd: targetProj.cwd,
          conversationId: matchedConv ? matchedConv.id : (targetProj.defaultConversationId || ''),
          source: matchedConv ? matchedConv.source : 'cli',
          title: matchedConv ? matchedConv.title : ('_' + roleId + '_ ' + targetProj.name),
        });
      }
    }
    return { targetProj, targetSession };
  }

  function hasMappedRoleSession(roleId) {
    const projects = getProjects();
    const proj = projects.find((x) => x.id === roleId) || resolveFederatedRoleEntry(roleId);
    if (!proj) return false;
    for (const s of sessions.values()) {
      if (s.projectId === roleId) return true;
    }
    if (proj.defaultConversationId) return true;
    const desktopConvs = listDesktopConversations();
    const cliConvs = listCliDiskConversations();
    const matched = findBestConversationForProject(roleId, desktopConvs, cliConvs)
      || matchConversationForRoleId(roleId, proj.name, desktopConvs, cliConvs, '');
    if (matched && matched.id) return true;
    if (isCodexRole(roleId, proj)) return canLaunchCodex();
    // 联邦子项目 5 席支持按需懒激活（即使尚未预建历史会话也可由槽位直接唤醒）
    return Boolean(proj.brainName);
  }

  function matchLiveDshSessionForRole(liveItems, roleId, roleLabel, roleCwd) {
    if (!Array.isArray(liveItems) || !liveItems.length) return null;
    const idLow = String(roleId || '').toLowerCase();
    const labelLow = String(roleLabel || '').toLowerCase();
    const taggedId = '_' + idLow + '_';
    const taggedLabel = '_' + labelLow + '_';
    const escapedId = idLow.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const boundaryRe = new RegExp('(^|[^a-z0-9])' + escapedId + '([^a-z0-9]|$)', 'i');
    const normPath = (p) => {
      if (!p) return '';
      const r = path.resolve(String(p)).replace(/[\\/]+$/, '');
      return process.platform === 'win32' ? r.toLowerCase() : r;
    };
    const targetCwdKey = normPath(roleCwd);
    for (const item of liveItems) {
      if (!item || item.archived) continue;
      const sid = String(item.sessionId || item.id || '').trim();
      if (!sid) continue;
      const projVals = (item.projections && item.projections.values) || {};
      const title = String(item.title || projVals.title || '').trim();
      const titleLow = title.toLowerCase();
      const itemCwd = item.workspacePath || item.cwd || projVals.workingDirectory || (item.workspace && item.workspace.path) || '';
      const sameWs = !targetCwdKey || !itemCwd || normPath(itemCwd) === targetCwdKey;
      if (titleLow && (titleLow.includes(taggedId) || boundaryRe.test(title))) {
        return { sessionId: sid, title, workspaceId: item.workspaceId || '', cwd: itemCwd || roleCwd };
      }
      if (sameWs && titleLow && (titleLow === labelLow || titleLow.includes(taggedLabel))) {
        return { sessionId: sid, title, workspaceId: item.workspaceId || '', cwd: itemCwd || roleCwd };
      }
    }
    return null;
  }

  async function spawnMissingRoleSessions(params) {
    const p = params || {};
    const projectFilter = String(p.project || '').trim();
    const platformFilter = String(p.platform || 'all').trim().toLowerCase();
    const dryRun = Boolean(p.dryRun);
    const studios = discoverFederatedStudios();

    const candidates = [];
    const seenRoleIds = new Set();
    for (const st of studios) {
      if (!projectFilter || projectFilter === 'core') {
        for (const r of (st.coreRoles || [])) {
          if (!r || !r.id || seenRoleIds.has(r.id)) continue;
          seenRoleIds.add(r.id);
          candidates.push({
            scope: 'core',
            project: 'core',
            id: r.id,
            label: r.label || r.id,
            engine: r.engine || 'agy',
            platform: r.platform || 'Antigravity',
            cwd: r.cwd || st.cwd,
            hasSession: Boolean(r.hasSession),
            sessionId: r.sessionId || '',
            conversationId: r.conversationId || '',
            title: r.title || ('_' + r.id + '_ ' + (r.label || r.id)),
          });
        }
      }
      for (const sp of (st.subprojects || [])) {
        if (projectFilter && projectFilter !== 'all' && projectFilter !== sp.project) continue;
        for (const r of (sp.roles || [])) {
          if (!r || !r.id || seenRoleIds.has(r.id)) continue;
          seenRoleIds.add(r.id);
          candidates.push({
            scope: 'subproject',
            project: sp.project,
            id: r.id,
            label: r.label || r.id,
            engine: r.engine || 'agy',
            platform: r.platform || 'Antigravity',
            cwd: r.cwd || sp.cwd || st.cwd,
            hasSession: Boolean(r.hasSession),
            sessionId: r.sessionId || '',
            conversationId: r.conversationId || '',
            title: r.title || ('_' + r.id + '_ ' + (r.label || r.id)),
          });
        }
      }
    }

    const filtered = candidates.filter((c) => {
      if (platformFilter === 'dsh') return c.engine === 'dsh' || /dsh/i.test(c.platform);
      if (platformFilter === 'agy' || platformFilter === 'antigravity') return c.engine === 'agy';
      if (platformFilter === 'codex') return c.engine === 'codex';
      return true;
    });

    let dshWebAvailable = false;
    let liveDshSessions = [];
    const hasDshTarget = filtered.some((c) => c.engine === 'dsh' || /dsh/i.test(c.platform));
    if (hasDshTarget && shouldUseDshWebRpc() && dshWebClient) {
      try {
        dshWebAvailable = await dshWebClient.isAvailable(true);
        if (dshWebAvailable && typeof dshWebClient.listSessions === 'function') {
          liveDshSessions = await dshWebClient.listSessions();
        }
      } catch (dshErr) {
        log('[roles/spawn-missing] dsh web probe failed: ' + (dshErr && dshErr.message));
        dshWebAvailable = false;
      }
    }

    const items = [];
    let existingCount = 0;
    let missingCount = 0;
    let createdCount = 0;
    let failedCount = 0;

    for (const c of filtered) {
      const isDsh = c.engine === 'dsh' || /dsh/i.test(c.platform);
      const liveDsh = isDsh ? matchLiveDshSessionForRole(liveDshSessions, c.id, c.label, c.cwd) : null;
      const alreadyExists = Boolean(c.hasSession || (liveDsh && liveDsh.sessionId));
      if (alreadyExists) {
        existingCount++;
        items.push({
          roleId: c.id,
          label: c.label,
          project: c.project,
          engine: c.engine,
          platform: c.platform,
          status: 'already-exists',
          sessionId: c.sessionId || '',
          conversationId: c.conversationId || (liveDsh ? liveDsh.sessionId : ''),
          title: (liveDsh && liveDsh.title) || c.title,
        });
        continue;
      }

      missingCount++;
      const desiredTitle = '_' + c.id + '_ ' + c.label;
      if (dryRun) {
        items.push({
          roleId: c.id,
          label: c.label,
          project: c.project,
          engine: c.engine,
          platform: c.platform,
          status: isDsh && !dshWebAvailable ? 'planned-dsh-offline' : 'planned-create-idle',
          title: desiredTitle,
          cwd: c.cwd,
        });
        continue;
      }

      if (isDsh) {
        if (!dshWebAvailable || !dshWebClient) {
          failedCount++;
          items.push({
            roleId: c.id,
            label: c.label,
            project: c.project,
            engine: 'dsh',
            platform: c.platform,
            status: 'dsh-offline',
            error: '本机 dsh web (3080) 未就绪或缺少令牌，请先启动 dsh web 或改用 spawn-dsh-sessions.mjs',
          });
          continue;
        }
        try {
          const created = await dshWebClient.createVisibleSession({ cwd: c.cwd, title: desiredTitle });
          const sess = createSession({
            projectId: c.id,
            cwd: created.cwd || c.cwd,
            conversationId: created.sessionId,
            engine: 'dsh',
            source: 'dsh',
            title: created.title || desiredTitle,
          });
          liveDshSessions.push({ sessionId: created.sessionId, title: created.title || desiredTitle, workspacePath: created.cwd || c.cwd });
          createdCount++;
          items.push({
            roleId: c.id,
            label: c.label,
            project: c.project,
            engine: 'dsh',
            platform: c.platform,
            status: 'created-idle',
            sessionId: sess.id,
            conversationId: created.sessionId,
            title: created.title || desiredTitle,
          });
        } catch (err) {
          failedCount++;
          items.push({
            roleId: c.id,
            label: c.label,
            project: c.project,
            engine: 'dsh',
            platform: c.platform,
            status: 'error',
            error: err && err.message ? err.message : 'DSH 建壳失败',
          });
        }
        continue;
      }

      try {
        const { targetSession } = resolveOrCreateRoleSession(c.id);
        createdCount++;
        items.push({
          roleId: c.id,
          label: c.label,
          project: c.project,
          engine: targetSession.engine || c.engine,
          platform: c.platform,
          status: 'created-idle',
          sessionId: targetSession.id,
          conversationId: targetSession.conversationId || '',
          title: targetSession.title || desiredTitle,
        });
      } catch (err) {
        failedCount++;
        items.push({
          roleId: c.id,
          label: c.label,
          project: c.project,
          engine: c.engine,
          platform: c.platform,
          status: 'error',
          error: err && err.message ? err.message : 'AG 建壳失败',
        });
      }
    }

    return {
      ok: true,
      dryRun,
      project: projectFilter || 'all',
      platform: platformFilter,
      dshWebAvailable,
      totalScanned: filtered.length,
      existingCount,
      missingCount,
      createdCount,
      failedCount,
      items,
    };
  }

  const flowLogger = flowLoggerMod.createFlowLogger({
    getStudioDir: () => opts.flowLogStudioDir || getPrimaryStudioRoot(),
    nowFn: opts.nowFn,
    disableFlowLog: opts.disableFlowLog != null
      ? Boolean(opts.disableFlowLog)
      : Boolean(opts.disablePersistence && !opts.flowLogStudioDir),
    log,
  });

  const ttsService = opts.ttsService || ttsMod.createTtsService({
    pythonBin: opts.ttsPythonBin,
    spawnFn: opts.ttsSpawnFn,
    execFileSyncFn: opts.ttsExecFileSyncFn,
    wrapCommandFn: (cmd, args) => wrapWorkerCommand(cmd, args),
    log,
  });

  const agyAccount = agyAccountMod.createAgyAccountService({
    agyBin: resolveAgyBin(),
    execFileFn: opts.accountExecFileFn || opts.execFileFn || ((cmd, args, options, cb) => {
      const w = wrapWorkerCommand(cmd, args);
      return execFile(w.command, w.args, options, cb);
    }),
    spawnFn: opts.accountSpawnFn || opts.spawnFn || ((cmd, args, options) => {
      const w = wrapWorkerCommand(cmd, args);
      return spawn(w.command, w.args, options);
    }),
    buildEnvFn: buildCleanAgyEnv,
    nowFn: opts.nowFn,
    cacheTtlMs: opts.accountCacheTtlMs,
    cmdTimeoutMs: opts.accountCmdTimeoutMs,
    loginUrlWaitMs: opts.accountLoginUrlWaitMs,
    loginCodeWaitMs: opts.accountLoginCodeWaitMs,
    loginTimeoutMs: opts.accountLoginTimeoutMs,
    log,
  });

  const memoryArchiver = memoryArchiveMod.createMemoryArchiver({
    getInboxDir,
    studioDir: opts.memoryStudioDir,
    archiveScriptPath: opts.memoryArchiveScriptPath,
    summarizeScriptPath: opts.memorySummarizeScriptPath,
    stateFile: opts.memoryArchiveStateFile,
    execFileFn: opts.memoryArchiveExecFileFn,
    wrapCommandFn: opts.memoryArchiveExecFileFn ? null : ((cmd, args) => wrapWorkerCommand(cmd, args)),
    nowFn: opts.nowFn,
    log,
    flowLogger,
    rootDir: opts.rootDir || ROOT_DIR,
    disablePersistence: Boolean(opts.disablePersistence),
    disableTimer: Boolean(opts.disableMemoryArchiveTimer || opts.disableAutoDriverTimer),
    disableStartupCheck: Boolean(opts.disableMemoryArchiveStartupCheck || opts.disableAutoDriverTimer),
  });

  const projectDriverSlots = new Map();
  const upwardWakeTimers = new Set();
  const UPWARD_CALLBACK_STATUSES = new Set(['GOAL_SATISFIED', 'REDLINE_STOP', 'LIMIT_REACHED', 'FUSE_TRIPPED']);
  const disableUpwardWake = Boolean(opts.disableUpwardWake);
  const disableCoreStopWake = Boolean(opts.disableCoreStopWake);
  const upwardWakeDelayMs = opts.upwardWakeDelayMs != null ? Math.max(0, Number(opts.upwardWakeDelayMs)) : 300;

  function buildUpwardWakePrompt(prj, receiptId, info) {
    const status = String((info && info.status) || 'GOAL_SATISFIED');
    const isAlert = status !== 'GOAL_SATISFIED';
    return [
      '【子项目自治槽位停机向上回传 · ' + prj + '（' + status + '）】',
      '- **回执编号**：`' + receiptId + '`（已原子写入 `SimpleFileBrain/Agent_Inbox/inbox-PM_Ops.md`）',
      '- **来源项目**：`' + prj + '` · **runId**：`' + ((info && info.runId) || '') + '` · **停机原因**：' + ((info && info.reason) || status),
      (info && info.pmSummary) ? ('- **项目执行 PM 总结**：' + String(info.pmSummary).replace(/\r?\n/g, ' ').slice(0, 360)) : '',
      '',
      '请你作为中台 `PM_Ops` 执行以下结项同步动作（' + (isAlert ? '异常停机请优先排查告警' : '正常结项闭环') + '）：',
      '1. 查阅 `SimpleFileBrain/Agent_Inbox/inbox-PM_Ops.md` 中刚收到的 `' + receiptId + '` 结项回执及 `' + prj + '/SimpleFileBrain/Agent_Inbox/board.md`；',
      '2. 将 `' + prj + '` 最新版本号、commit 与里程碑状态同步更新至全局 `SimpleFileBrain/Agent_Inbox/board.md`；',
      '3. 检查子项目是否有待转中台的需求缺口需要统筹分单或上呈顶层 `PM`/人类；',
      '4. 完成后将 `' + receiptId + '` 标为 `[DONE]` 并在 `SimpleFileBrain/Agent_Inbox/inbox-PM.md` 留一句轻量摘要（绝不直接强行唤醒顶层 `PM` 打扰人类对话）。',
    ].filter(Boolean).join('\n');
  }

  function handleSubprojectDriverStop(prj, info) {
    // 严防自递归：中台主槽 (prj === '') 绝对禁止触发向上回调
    if (!prj || !info) return { written: false, woken: false, skipped: 'core-or-empty' };
    const st = String(info.status || '').toUpperCase();
    if (!UPWARD_CALLBACK_STATUSES.has(st)) {
      return { written: false, woken: false, skipped: 'non-callback-status:' + st };
    }
    const coreInbox = getInboxDir();
    if (!coreInbox) return { written: false, woken: false, skipped: 'no-core-inbox' };

    const runId = String(info.runId || 'unknown').trim() || 'unknown';
    const receiptId = 'R-UP-' + prj + '-' + runId;
    const priority = st === 'GOAL_SATISFIED' ? 'P1' : 'P0';
    const fromRole = String(info.reviewRoleId || ('PM_Ops_' + prj)).trim();
    const counters = info.counters || {};
    const round = Number(counters.round) || 0;
    const totalDispatches = Number(counters.totalDispatches) || 0;
    const nowStr = formatLocalTime(info.stoppedAt || Date.now()).slice(0, 16);
    const titleTag = st === 'GOAL_SATISFIED' ? '子项目结项回执' : ('子项目异常停机告警 · ' + st);
    const title = '[' + titleTag + '] ' + prj + ' 槽位停机（' + runId + '）';
    const refText = '`' + prj + '/SimpleFileBrain/Agent_Inbox/board.md`, `' + prj + '/SimpleFileBrain/Agent_Inbox/auto-driver-state.json`';
    const detailParts = [
      '子项目 `' + prj + '` 自治槽位（`runId=' + runId + '`）已停机，状态=`' + st + '`',
      '原因：' + String(info.reason || st).replace(/[\r\n]+/g, ' '),
      '轮次/派单：' + round + '/' + totalDispatches,
    ];
    if (info.mission) detailParts.push('目标：' + String(info.mission).replace(/[\r\n]+/g, ' ').slice(0, 200));
    if (info.pmSummary) detailParts.push('项目 PM 总结：' + String(info.pmSummary).replace(/[\r\n]+/g, ' ').slice(0, 320));
    const block = [
      '### [PENDING] ' + receiptId + ' | ' + title,
      '- **from**: ' + fromRole,
      '- **to**: PM_Ops',
      '- **priority**: ' + priority,
      '- **created**: ' + nowStr,
      '- **ref**: ' + refText,
      '- **detail**: ' + detailParts.join('；'),
      '- **reply**: （待中台 PM_Ops 同步全局 board.md、排查待转中台需求后标为 [DONE]）',
    ].join('\n') + '\n';

    const pmOpsInboxFile = path.join(coreInbox, 'inbox-PM_Ops.md');
    let written = false;
    let alreadyExists = false;
    try {
      const updRes = atomicStore.atomicUpdateFileSync(pmOpsInboxFile, (existing, exists) => {
        const cur = exists && existing ? existing : '# 收件箱 — PM_Ops\n\n> 协议说明：见 `./README.md`\n';
        const dupRe = new RegExp('^###\\s+\\[(?:PENDING|DISPATCHED|DONE|REJECTED)\\]\\s+' + receiptId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\|', 'm');
        if (dupRe.test(cur)) {
          alreadyExists = true;
          return undefined;
        }
        const eol = cur.includes('\r\n') ? '\r\n' : '\n';
        const normalizedBlock = eol === '\r\n' ? block.replace(/\n/g, '\r\n') : block;
        const prefix = cur.length === 0 ? '' : (cur.endsWith(eol + eol) ? '' : (cur.endsWith(eol) ? eol : (eol + eol)));
        return cur + prefix + normalizedBlock;
      });
      written = Boolean(updRes && updRes.written);
      log('[ag] subproject upward receipt ' + (alreadyExists ? 'already exists (skipped)' : 'persisted') + ': ' + receiptId + ' -> ' + pmOpsInboxFile);
      if (written) {
        flowLogger.appendEvent({
          scope: prj,
          action: '回传',
          project: prj,
          summary: '子项目停机(' + st + ')回传中台 PM_Ops：' + receiptId + '（' + round + '/' + totalDispatches + '）',
        }).catch(() => {});
      }
    } catch (e) {
      log('[ag] subproject upward receipt write failed [' + prj + ']: ' + (e && e.message));
      return { written: false, woken: false, error: e && e.message };
    }

    if (disableUpwardWake || alreadyExists) {
      return { written, alreadyExists, woken: false, receiptId };
    }

    if (!hasMappedRoleSession('PM_Ops')) {
      log('[ag] upward wake skipped: core PM_Ops role not mapped (receipt ' + receiptId + ' persisted)');
      return { written, alreadyExists, woken: false, receiptId, wakeSkipped: 'unmapped' };
    }

    const timer = setTimeout(() => {
      upwardWakeTimers.delete(timer);
      try {
        if (!hasMappedRoleSession('PM_Ops')) {
          log('[ag] upward wake skipped on fire: core PM_Ops role not mapped');
          return;
        }
        const { targetSession } = resolveOrCreateRoleSession('PM_Ops');
        if (!targetSession) return;
        if (targetSession.status === 'running') {
          log('[ag] upward wake skipped: core PM_Ops is busy (receipt ' + receiptId + ' safely persisted in inbox-PM_Ops.md)');
          return;
        }
        const wakePrompt = buildUpwardWakePrompt(prj, receiptId, info);
        sendUserMessage(targetSession, wakePrompt);
        flowLogger.appendEvent({
          scope: prj,
          action: '回传',
          project: prj,
          summary: '已异步唤醒空闲中台 PM_Ops 受理子项目结项回执 ' + receiptId,
        }).catch(() => {});
        log('[ag] upward wake dispatched to idle core PM_Ops for ' + receiptId);
      } catch (wakeErr) {
        log('[ag] upward wake non-fatal error [' + receiptId + ']: ' + (wakeErr && wakeErr.message));
      }
    }, upwardWakeDelayMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
    upwardWakeTimers.add(timer);
    return { written, alreadyExists, woken: true, receiptId };
  }

  function buildCoreStopWakePrompt(receiptId, info) {
    const status = String((info && info.status) || 'GOAL_SATISFIED').toUpperCase();
    const isAlert = status !== 'GOAL_SATISFIED';
    const counters = (info && info.counters) || {};
    const round = Number(counters.round) || 0;
    const totalDispatches = Number(counters.totalDispatches) || 0;
    return [
      '【中台里程碑收官请示 · 自动上报】中台主槽自治驱动已' + (isAlert ? ('异常停机（' + status + '）') : '达成目标顺利收官（GOAL_SATISFIED）') + '：',
      '- **请示编号**：`' + receiptId + '`（已原子写入 `SimpleFileBrain/Agent_Inbox/inbox-PM.md`）',
      '- **runId**：`' + ((info && info.runId) || '') + '` · **轮次/派单**：`' + round + '/' + totalDispatches + '` · **停机原因**：' + String((info && info.reason) || status).replace(/[\r\n]+/g, ' '),
      (info && info.mission) ? ('- **本轮目标**：' + String(info.mission).replace(/[\r\n]+/g, ' ').slice(0, 200)) : '',
      (info && info.pmSummary) ? ('- **执行 PM 总结**：' + String(info.pmSummary).replace(/[\r\n]+/g, ' ').slice(0, 360)) : '',
      '',
      '请你作为顶层 `PM` 审阅 `SimpleFileBrain/Agent_Inbox/inbox-PM.md` 中的 `' + receiptId + '` 及 `SimpleFileBrain/Agent_Inbox/board.md`：',
      isAlert
        ? '1. 本轮为异常停机告警，请优先核查停机原因并决定排查/止损或汇报人类拍板；'
        : '1. 核对本轮中台里程碑成果、推送状态与待人类确认事项，并向人类汇总或批示下一阶段任务；',
      '2. 处理完毕后请将 `' + receiptId + '` 标为 `[DONE]`（本自动上报遵循单 ID 幂等防刷屏，仅唤醒 1 次）。',
    ].filter(Boolean).join('\n');
  }

  // 决策 #47（dsh-remote v0.0.6.2）：中台主槽里程碑停机自动落盘 P-UP-CORE-<runId> 并复走空闲哨兵温和唤醒顶层 PM（零打扰/严格幂等）
  function handleCoreDriverStop(info) {
    if (!info) return { written: false, woken: false, skipped: 'empty' };
    const st = String(info.status || '').toUpperCase();
    if (!UPWARD_CALLBACK_STATUSES.has(st)) {
      return { written: false, woken: false, skipped: 'non-callback-status:' + st };
    }
    const initiator = String(info.initiator || '').trim().toUpperCase();
    if (initiator !== 'PM') {
      return { written: false, woken: false, skipped: 'non-pm-initiator:' + (initiator || 'empty') };
    }
    const coreInbox = getInboxDir();
    if (!coreInbox) return { written: false, woken: false, skipped: 'no-core-inbox' };

    const runId = String(info.runId || 'unknown').trim() || 'unknown';
    const receiptId = 'P-UP-CORE-' + runId;
    const priority = st === 'GOAL_SATISFIED' ? 'P1' : 'P0';
    const fromRole = String(info.reviewRoleId || 'PM_Ops').trim() || 'PM_Ops';
    const counters = info.counters || {};
    const round = Number(counters.round) || 0;
    const totalDispatches = Number(counters.totalDispatches) || 0;
    const stopTs = info.stoppedAt != null
      ? info.stoppedAt
      : (typeof opts.nowFn === 'function' ? opts.nowFn() : Date.now());
    const nowStr = formatLocalTime(stopTs).slice(0, 16);
    const titleTag = st === 'GOAL_SATISFIED' ? '中台里程碑收官请示' : ('中台主槽异常停机告警 · ' + st);
    const title = '[' + titleTag + '] 中台主槽停机（' + runId + '）';
    const refText = '`SimpleFileBrain/Agent_Inbox/board.md`, `SimpleFileBrain/Agent_Inbox/auto-driver-state.json`';
    const detailParts = [
      '中台主槽自治驱动（`runId=' + runId + '`）已停机，状态=`' + st + '`',
      '原因：' + String(info.reason || st).replace(/[\r\n]+/g, ' '),
      '轮次/派单：' + round + '/' + totalDispatches,
    ];
    if (info.mission) detailParts.push('目标：' + String(info.mission).replace(/[\r\n]+/g, ' ').slice(0, 200));
    if (info.pmSummary) detailParts.push('执行 PM 总结：' + String(info.pmSummary).replace(/[\r\n]+/g, ' ').slice(0, 320));
    const block = [
      '### [PENDING] ' + receiptId + ' | ' + title,
      '- **from**: ' + fromRole,
      '- **to**: PM',
      '- **priority**: ' + priority,
      '- **created**: ' + nowStr,
      '- **ref**: ' + refText,
      '- **detail**: ' + detailParts.join('；'),
      '- **reply**: （待顶层 PM 审阅本轮中台里程碑并批示下一阶段后标为 [DONE]）',
    ].join('\n') + '\n';

    const pmInboxFile = path.join(coreInbox, 'inbox-PM.md');
    let written = false;
    let alreadyExists = false;
    try {
      const updRes = atomicStore.atomicUpdateFileSync(pmInboxFile, (existing, exists) => {
        const cur = exists && existing ? existing : '# 收件箱 — PM\n\n> 协议说明：见 `./README.md`\n';
        const dupRe = new RegExp('^###\\s+\\[(?:PENDING|DISPATCHED|DONE|REJECTED)\\]\\s+' + receiptId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\|', 'm');
        if (dupRe.test(cur)) {
          alreadyExists = true;
          return undefined;
        }
        const eol = cur.includes('\r\n') ? '\r\n' : '\n';
        const normalizedBlock = eol === '\r\n' ? block.replace(/\n/g, '\r\n') : block;
        const prefix = cur.length === 0 ? '' : (cur.endsWith(eol + eol) ? '' : (cur.endsWith(eol) ? eol : (eol + eol)));
        return cur + prefix + normalizedBlock;
      });
      written = Boolean(updRes && updRes.written);
      log('[ag] core stop report ' + (alreadyExists ? 'already exists (skipped)' : 'persisted') + ': ' + receiptId + ' -> ' + pmInboxFile);
      if (written) {
        flowLogger.appendEvent({
          ts: stopTs,
          scope: '中台',
          action: '上报',
          project: '',
          summary: '中台主槽停机(' + st + ')上报顶层 PM：' + receiptId + '（' + round + '/' + totalDispatches + '）',
        }).catch(() => {});
      }
    } catch (e) {
      log('[ag] core stop report write failed: ' + (e && e.message));
      return { written: false, woken: false, error: e && e.message };
    }

    if (disableCoreStopWake || alreadyExists) {
      return { written, alreadyExists, woken: false, receiptId };
    }

    if (!hasMappedRoleSession('PM')) {
      log('[ag] core stop wake skipped: top-level PM role not mapped (report ' + receiptId + ' persisted)');
      return { written, alreadyExists, woken: false, receiptId, wakeSkipped: 'unmapped' };
    }

    const timer = setTimeout(() => {
      upwardWakeTimers.delete(timer);
      try {
        if (!idleInboxWatcher || typeof idleInboxWatcher.wakeRole !== 'function') return;
        const wakeRes = idleInboxWatcher.wakeRole({
          roleId: 'PM',
          project: '',
          ticketId: receiptId,
          priority,
          status: 'PENDING',
          from: fromRole,
          title,
          inboxDisplayPath: 'SimpleFileBrain/Agent_Inbox/inbox-PM.md',
          prompt: buildCoreStopWakePrompt(receiptId, info),
          source: 'core-stop',
          flowScope: '中台',
          flowAction: '唤醒',
          flowSummary: '已异步温和唤醒空闲顶层 PM 批示中台结项请示 ' + receiptId,
        });
        log('[ag] core stop wake result [' + receiptId + ']: ' + ((wakeRes && wakeRes.status) || 'unknown'));
      } catch (wakeErr) {
        log('[ag] core stop wake non-fatal error [' + receiptId + ']: ' + (wakeErr && wakeErr.message));
      }
    }, upwardWakeDelayMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
    upwardWakeTimers.add(timer);
    return { written, alreadyExists, woken: true, receiptId };
  }

  function getProjectsForSlot(projectName) {
    const base = getProjects().slice();
    if (!projectName) {
      if (!base.some((p) => p.id === 'FeiTuCart')) {
        const cartProj = resolveVirtualDshRoleProject('FeiTuCart');
        if (cartProj && canLaunchDsh()) base.push(cartProj);
      }
      return base;
    }
    const studioRoot = getPrimaryStudioRoot();
    const fedRoles = getFederatedRolesForStudioDir(studioRoot).filter((r) => r.project === projectName);
    const seen = new Set(fedRoles.map((r) => r.id));
    return fedRoles.concat(base.filter((p) => !seen.has(p.id)));
  }

  function createSlotDriverInstance(projectName) {
    const prj = String(projectName || '').trim();
    return autoDriverMod.createAutoDriver({
      projectName: prj,
      defaultReviewRoleId: prj ? ('PM_Ops_' + prj) : 'PM_Ops',
      getInboxDir: () => bus.resolveInboxDirForProject(getInboxDir(), prj),
      getProjects: () => getProjectsForSlot(prj),
      hasRoleSession: hasMappedRoleSession,
      flowLogger,
      onStop: (info) => {
        memoryArchiver.onAutoDriverStop(info);
        if (prj) {
          try {
            handleSubprojectDriverStop(prj, info);
          } catch (e) {
            log('[ag] handleSubprojectDriverStop error [' + prj + ']: ' + (e && e.message));
          }
        } else {
          try {
            handleCoreDriverStop(info);
          } catch (e) {
            log('[ag] handleCoreDriverStop error [core]: ' + (e && e.message));
          }
        }
      },
      dispatchRolePrompt: ({ roleId, prompt, model, effort }) => {
        const { targetProj, targetSession } = resolveOrCreateRoleSession(roleId);
        if (targetSession.status === 'running') {
          const err = new Error('目标角色 ' + targetProj.name + ' 正在执行中');
          err.statusCode = 409;
          throw err;
        }
        const reqModel = String(model || '').trim();
        const reqEffort = String(effort || '').trim();
        let settingsChanged = false;
        if (reqModel && reqModel !== targetSession.model) {
          targetSession.model = reqModel;
          settingsChanged = true;
        }
        if (reqEffort && ALLOWED_EFFORTS.has(reqEffort) && reqEffort !== targetSession.effort) {
          targetSession.effort = reqEffort;
          settingsChanged = true;
        }
        if (settingsChanged) {
          if (targetSession.processActive && (targetSession.engine || 'agy') === 'agy') {
            releaseProcess(targetSession, false);
          }
          writeSessionProfile(targetSession, { ui: { model: targetSession.model, effort: targetSession.effort, mode: targetSession.mode } });
          broadcast(targetSession, 'status', { status: targetSession.status, processActive: targetSession.processActive, session: serializeSessionSummary(targetSession) });
          persistSessions();
        }
        sendUserMessage(targetSession, prompt);
        return { sessionId: targetSession.id, cwd: targetSession.cwd, session: targetSession, model: targetSession.model || '' };
      },
      getSessionById: (sid) => sessions.get(sid) || null,
      cancelSession: (sid) => {
        const s = sessions.get(sid);
        if (!s) return;
        releaseProcess(s, true);
        s.status = 'idle';
        if (s.currentAssistantMsg) {
          s.currentAssistantMsg.status = 'CANCELED';
          s.currentAssistantMsg = null;
        }
        broadcast(s, 'status', { status: 'idle', processActive: false, canceled: true, session: serializeSessionSummary(s) });
        persistSessions();
      },
      nowFn: opts.nowFn,
      log,
      rootDir: opts.rootDir || ROOT_DIR,
      logFile: prj ? undefined : opts.autoDriverLogFile,
      disableTimer: Boolean(opts.disableAutoDriverTimer),
      disableCommandWatcher: Boolean(opts.disableAutoDriverCmdWatcher),
      cmdPollMs: opts.autoDriverCmdPollMs,
      deferFirstTick: Boolean(opts.deferAutoDriverFirstTick),
    });
  }

  const autoDriver = createSlotDriverInstance('');

  function getDriverSlot(projectName) {
    const prj = String(projectName || '').trim();
    if (!prj || prj.toLowerCase() === 'core') return autoDriver;
    if (!bus.SAFE_PROJECT_RE.test(prj)) {
      const err = new Error('非法子项目槽位名：' + prj);
      err.statusCode = 400;
      throw err;
    }
    if (!projectDriverSlots.has(prj)) {
      const subInbox = bus.resolveInboxDirForProject(getInboxDir(), prj);
      if (!subInbox || !fs.existsSync(subInbox)) {
        const err = new Error('子项目大脑收件箱不存在：' + prj + '/SimpleFileBrain/Agent_Inbox（及兼容路径 SimpleFileBrain_' + prj + '/Agent_Inbox）');
        err.statusCode = 404;
        throw err;
      }
      projectDriverSlots.set(prj, createSlotDriverInstance(prj));
    }
    return projectDriverSlots.get(prj);
  }

  function pollSubprojectCommandFiles() {
    const coreInbox = getInboxDir();
    const studioRoot = memoryArchiveMod.resolveStudioDirFromInbox(coreInbox);
    if (!studioRoot || !fs.existsSync(studioRoot)) return;
    const subBrains = memoryArchiveMod.discoverStudioBrains(studioRoot).filter((b) => !b.isCore);
    for (const sb of subBrains) {
      const cmdFile = path.join(sb.dir, 'Agent_Inbox', 'auto-driver-command.json');
      if (!fs.existsSync(cmdFile)) continue;
      try {
        const cmd = JSON.parse(fs.readFileSync(cmdFile, 'utf8'));
        if (cmd && cmd.cmdId && !cmd.consumedAt) {
          const slot = getDriverSlot(sb.project);
          slot.processCommandFile();
        }
      } catch (e) {}
    }
  }

  const subprojectCmdTimer = (!opts.disableAutoDriverCmdWatcher)
    ? setInterval(() => {
        try { pollSubprojectCommandFiles(); } catch (e) {}
      }, opts.autoDriverCmdPollMs != null ? Number(opts.autoDriverCmdPollMs) : 2500)
    : null;
  if (subprojectCmdTimer && typeof subprojectCmdTimer.unref === 'function') subprojectCmdTimer.unref();

  function listAllDriverSlots() {
    const out = [Object.assign({ slotId: 'core', project: '', label: '🏛️ 中台' }, autoDriver.getStatus())];
    const studioRoot = getPrimaryStudioRoot();
    const subBrains = memoryArchiveMod.discoverStudioBrains(studioRoot).filter((b) => !b.isCore);
    for (const sb of subBrains) {
      const label = parseBrainLabel(sb.dir, sb.project);
      if (projectDriverSlots.has(sb.project)) {
        out.push(Object.assign({ slotId: sb.project, project: sb.project, label }, projectDriverSlots.get(sb.project).getStatus()));
      } else {
        const subInbox = path.join(sb.dir, 'Agent_Inbox');
        let diskState = null;
        try {
          const sf = path.join(subInbox, 'auto-driver-state.json');
          if (fs.existsSync(sf)) diskState = JSON.parse(fs.readFileSync(sf, 'utf8'));
        } catch (e) {}
        out.push({
          slotId: sb.project,
          project: sb.project,
          label,
          state: Object.assign({
            slotId: sb.project,
            projectName: sb.project,
            status: 'IDLE',
            reviewRoleId: 'PM_Ops_' + sb.project,
            activeDispatches: [],
          }, diskState || {}),
          stateFile: path.join(subInbox, 'auto-driver-state.json'),
          commandFile: path.join(subInbox, 'auto-driver-command.json'),
        });
      }
    }
    return out;
  }

  function renderHubHtml() {
    const projects = getProjects();
    const desktopConvs = listDesktopConversations();
    const cliConvs = listCliDiskConversations();
    const busState = bus.listAllTickets(getInboxDir());
    const pendingCount = (busState.counts && busState.counts.PENDING) || 0;
    const dispatchedCount = (busState.counts && busState.counts.DISPATCHED) || 0;
    const roleMeta = getBusRoleMeta();
    const busCard = getInboxDir()
      ? htmlTemplates.renderHubBusCard({ roleCount: roleMeta.length, pendingCount, dispatchedCount })
      : '';
    const cards = projects
      .map((project) => htmlTemplates.renderHubProjectCard({
        project,
        matched: findBestConversationForProject(project.id, desktopConvs, cliConvs),
      }))
      .join('');
    return htmlTemplates.renderTemplate('hub.html', {
      ROLE_COUNT: String(roleMeta.length),
      BUS_CARD: busCard,
      PROJECT_CARDS: cards,
      ASSET_VER: getWebAssetVersionStamp(),
    });
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const heartbeatTimer = setInterval(() => {
    const now = Date.now();
    for (const s of sessions.values()) {
      for (const client of s.sseClients) {
        try {
          client.write(': ping\n\n');
        } catch (e) {
          s.sseClients.delete(client);
        }
      }
      if (s.processActive && s.status !== 'running') {
        const idleMs = now - s.lastActivityAt;
        const limit = s.sseClients.size > 0 ? IDLE_CLOSE_WITH_CLIENT_MS : IDLE_CLOSE_NO_CLIENT_MS;
        if (idleMs > limit) {
          log('[ag] auto-releasing idle process [' + s.id + '] after ' + Math.round(idleMs / 1000) + 's');
          releaseProcess(s, false);
        }
      }
    }
  }, SSE_HEARTBEAT_MS);
  if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();

  loadPersistedSessions();
  loadReadState();

  function isRoleSessionBusy(roleId) {
    const cleanRole = String(roleId || '').trim().toLowerCase();
    if (!cleanRole) return false;
    for (const s of sessions.values()) {
      if (!s || s.status !== 'running') continue;
      if (String(s.projectId || '').trim().toLowerCase() === cleanRole) return true;
    }
    return false;
  }

  function listSubprojectInboxesForWatcher() {
    const studioRoot = getPrimaryStudioRoot();
    if (!studioRoot) return [];
    const brains = memoryArchiveMod.discoverStudioBrains(studioRoot) || [];
    const out = [];
    for (const b of brains) {
      if (!b || b.isCore || !b.project || !b.dir) continue;
      const roleId = 'PM_Ops_' + b.project;
      const relBrain = b.relativeBrainPath || b.name || (b.project + '/SimpleFileBrain');
      out.push({
        project: b.project,
        roleId,
        inboxDir: path.join(b.dir, 'Agent_Inbox'),
        displayPath: relBrain + '/Agent_Inbox/inbox-' + roleId + '.md',
      });
    }
    return out;
  }

  function getDriverSlotStateForWatcher(projectName) {
    const prj = String(projectName || '').trim();
    const slot = prj ? projectDriverSlots.get(prj) : autoDriver;
    if (!slot) return { running: false, reviewRoleId: '' };
    const st = slot.getStatus && slot.getStatus().state;
    return {
      running: Boolean(st && st.status === 'RUNNING'),
      reviewRoleId: (st && st.reviewRoleId) || (prj ? ('PM_Ops_' + prj) : 'PM_Ops'),
    };
  }

  const idleWatcherDisableTimer = opts.disableIdleInboxWatcher != null
    ? Boolean(opts.disableIdleInboxWatcher)
    : Boolean(opts.disableAutoDriverTimer && !opts.idleWatcherIntervalMs);
  const idleWatcherStateFile = opts.idleWatcherStateFile || (
    opts.sessionsFile
      ? path.join(path.dirname(opts.sessionsFile), 'idle-inbox-watcher-state.json')
      : path.join(ROOT_DIR, 'tmp', 'idle-inbox-watcher-state.json')
  );
  const idleInboxWatcher = idleWatcherMod.createIdleInboxWatcher({
    stateFile: idleWatcherStateFile,
    disablePersistence: Boolean(opts.disablePersistence) && !opts.idleWatcherStateFile,
    disableTimer: idleWatcherDisableTimer,
    intervalMs: opts.idleWatcherIntervalMs,
    wakeExistingProposalsOnColdStart: opts.wakeExistingProposalsOnColdStart,
    nowFn: opts.nowFn,
    log,
    flowLogger,
    getCoreInboxDir: getInboxDir,
    listSubprojectInboxes: listSubprojectInboxesForWatcher,
    getDriverSlotState: getDriverSlotStateForWatcher,
    hasRoleSession: hasMappedRoleSession,
    isRoleBusy: isRoleSessionBusy,
    dispatchWake: ({ roleId, prompt }) => {
      try {
        if (isRoleSessionBusy(roleId)) {
          return { ok: false, status: 'skipped-busy', reason: '目标角色会话正在执行中' };
        }
        const { targetSession } = resolveOrCreateRoleSession(roleId);
        if (!targetSession) return { ok: false, status: 'unmapped', reason: '未找到目标角色会话' };
        if (targetSession.status === 'running') {
          return { ok: false, status: 'skipped-busy', reason: '目标角色会话正在执行中' };
        }
        sendUserMessage(targetSession, prompt);
        return { ok: true, status: 'woken', sessionId: targetSession.id };
      } catch (e) {
        return { ok: false, status: 'dispatch-failed', reason: (e && e.message) || String(e) };
      }
    },
  });
  idleInboxWatcher.start();

  // 优雅空闲重载：监听 tmp/reload-proxy.flag，等待全部活跃会话与全部 auto-driver 槽位自然闲置后再落盘退出，由 watchdog 拉起新进程
  // 若有任意 Agent 或 auto-driver 在忙，默认每 60 秒（1 分钟）复查一次，绝不超时强杀（仅当显式写入 force: true 时才强制重载）
  const adapterStartedAt = Date.now();
  const reloadFlagFile = opts.reloadFlagFile || path.join(ROOT_DIR, 'tmp', 'reload-proxy.flag');
  const reloadWatcherEnabled = !opts.disableReloadWatcher && (!opts.disablePersistence || Boolean(opts.reloadFlagFile));
  const reloadPollMs = opts.reloadPollMs != null ? Number(opts.reloadPollMs) : 1500;
  const reloadBusyRetryMs = opts.reloadBusyRetryMs != null
    ? Number(opts.reloadBusyRetryMs)
    : (opts.reloadPollMs != null ? Number(opts.reloadPollMs) : 60000);
  const reloadSettleMs = opts.reloadSettleMs != null ? Number(opts.reloadSettleMs) : 1200;
  const reloadExitFn = typeof opts.exitFn === 'function' ? opts.exitFn : (code) => process.exit(code);
  let reloadFirstSeenAt = 0;
  let reloadNextCheckAt = 0;
  let reloadRetryCount = 0;
  let reloadTriggered = false;
  let reloadSettleTimer = null;
  let pendingReloadState = { pending: false };

  function getReloadBusyInfo() {
    const runningSessionIds = [];
    for (const s of sessions.values()) {
      if (s && s.status === 'running') {
        runningSessionIds.push(s.id);
      }
    }
    const activeDriverSlots = [];
    try {
      const coreSt = autoDriver && typeof autoDriver.getStatus === 'function' ? autoDriver.getStatus() : null;
      if (coreSt && coreSt.state && coreSt.state.status === 'RUNNING') {
        activeDriverSlots.push('core');
      }
      for (const [prjKey, drv] of projectDriverSlots.entries()) {
        const st = drv && typeof drv.getStatus === 'function' ? drv.getStatus() : null;
        if (st && st.state && st.state.status === 'RUNNING') {
          activeDriverSlots.push(prjKey);
        }
      }
    } catch (e) {}
    return {
      busy: runningSessionIds.length > 0 || activeDriverSlots.length > 0,
      busyCount: runningSessionIds.length,
      runningSessionIds,
      activeDriverSlots,
    };
  }

  function getPendingReloadState() {
    return Object.assign({}, pendingReloadState);
  }

  function checkGracefulReloadFlag() {
    if (!reloadWatcherEnabled || reloadTriggered) return;
    try {
      if (!fs.existsSync(reloadFlagFile)) {
        reloadFirstSeenAt = 0;
        reloadNextCheckAt = 0;
        reloadRetryCount = 0;
        pendingReloadState = { pending: false };
        return;
      }
      const raw = fs.readFileSync(reloadFlagFile, 'utf8').trim();
      let parsed = null;
      let reqAt = 0;
      if (raw) {
        try {
          const obj = JSON.parse(raw);
          if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
            parsed = obj;
          }
        } catch (e) {
          // 兼容纯文本 reload-proxy.flag，回退取文件 mtimeMs 防漏重载
          parsed = null;
        }
      }
      if (parsed) {
        if (parsed.consumedAt) {
          pendingReloadState = { pending: false };
          return;
        }
        reqAt = Number(parsed.requestedAt) || 0;
        if (!reqAt) {
          reqAt = Number(fs.statSync(reloadFlagFile).mtimeMs) || 0;
          parsed = Object.assign({}, parsed, { requestedAt: reqAt });
        }
      } else {
        // 纯文本或空文件：以文件最后修改时间 mtimeMs 作为请求时间，消费后会规范回写为带 consumedAt 的 JSON 避免死循环
        reqAt = Number(fs.statSync(reloadFlagFile).mtimeMs) || 0;
        parsed = { requestedAt: reqAt, reason: raw || 'plain-text/empty reload flag' };
      }
      if (reqAt < adapterStartedAt - 5000) return;

      const now = Date.now();
      const forceNow = Boolean(parsed && parsed.force === true);
      if (!reloadFirstSeenAt) {
        reloadFirstSeenAt = now;
        reloadNextCheckAt = 0;
        reloadRetryCount = 0;
      }
      if (!forceNow && reloadNextCheckAt > now) {
        return;
      }

      const busyInfo = getReloadBusyInfo();
      if (busyInfo.busy && !forceNow) {
        reloadRetryCount += 1;
        reloadNextCheckAt = now + reloadBusyRetryMs;
        pendingReloadState = {
          pending: true,
          reason: String((parsed && parsed.reason) || ''),
          requestedAt: reqAt,
          firstSeenAt: reloadFirstSeenAt,
          retryCount: reloadRetryCount,
          retryIntervalMs: reloadBusyRetryMs,
          nextCheckAt: reloadNextCheckAt,
          busyCount: busyInfo.busyCount,
          activeDriverSlots: busyInfo.activeDriverSlots.slice(),
        };
        log(
          '[ag] reload deferred (check #' + reloadRetryCount + '): ' +
          'busySessions=' + busyInfo.busyCount +
          ', activeDrivers=[' + busyInfo.activeDriverSlots.join(',') + ']' +
          '; next check in ' + Math.round(reloadBusyRetryMs / 1000) + 's'
        );
        return;
      }

      reloadTriggered = true;
      pendingReloadState = { pending: false };
      const finalizeReload = () => {
        if (!forceNow) {
          const recheck = getReloadBusyInfo();
          if (recheck.busy) {
            reloadTriggered = false;
            reloadRetryCount += 1;
            reloadNextCheckAt = Date.now() + reloadBusyRetryMs;
            pendingReloadState = {
              pending: true,
              reason: String((parsed && parsed.reason) || ''),
              requestedAt: reqAt,
              firstSeenAt: reloadFirstSeenAt,
              retryCount: reloadRetryCount,
              retryIntervalMs: reloadBusyRetryMs,
              nextCheckAt: reloadNextCheckAt,
              busyCount: recheck.busyCount,
              activeDriverSlots: recheck.activeDriverSlots.slice(),
            };
            log('[ag] reload aborted during settle window: agent became busy again, next check in ' + Math.round(reloadBusyRetryMs / 1000) + 's');
            return;
          }
        }
        try {
          const consumedPayload = Object.assign({}, parsed, {
            consumedAt: Date.now(),
            forcedByTimeout: false,
            forcedByFlag: Boolean(forceNow && busyInfo.busy),
            deferredChecks: reloadRetryCount,
          });
          atomicStore.atomicWriteFileSync(reloadFlagFile, JSON.stringify(consumedPayload, null, 2), { encoding: 'utf8' });
        } catch (e) {}
        persistSessions(true);
        persistReadState(true);
        flowLogger.appendEventSync({
          scope: '系统',
          action: '重载',
          summary: '消费 reload-proxy.flag，执行优雅空闲重载（deferredChecks=' + reloadRetryCount + '，forced=' + Boolean(forceNow && busyInfo.busy) + '，reason=' + String((parsed && parsed.reason) || '-') + '）',
        });
        log('[ag] graceful idle-exit reload executing (deferredChecks=' + reloadRetryCount + ', forced=' + Boolean(forceNow && busyInfo.busy) + ')');
        reloadExitFn(0);
      };
      if (reloadSettleMs > 0) {
        reloadSettleTimer = setTimeout(finalizeReload, reloadSettleMs);
        if (typeof reloadSettleTimer.unref === 'function') reloadSettleTimer.unref();
      } else {
        finalizeReload();
      }
    } catch (e) {}
  }

  const reloadTimer = reloadWatcherEnabled ? setInterval(checkGracefulReloadFlag, reloadPollMs) : null;
  if (reloadTimer && typeof reloadTimer.unref === 'function') reloadTimer.unref();

  async function handleRequest(req, res) {
    if (res && typeof res === 'object') res.__req = req;
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;

    if (p === '/hub' || p === '/hub/') {
      res.__tag = 'ag-hub';
      sendCompressed(req, res, 200, 'text/html; charset=utf-8', renderHubHtml(), {
        'Cache-Control': 'no-store',
      });
      return true;
    }

    if (p !== '/ag' && !p.startsWith('/ag/')) return false;

    try {
      if ((p === '/ag' || p === '/ag/') && req.method === 'GET') {
        res.__tag = 'ag-ui';
        const bundle = readUiBundle();
        const inm = req && req.headers && req.headers['if-none-match'] ? String(req.headers['if-none-match']).trim() : '';
        if (bundle.etag && inm && inm === bundle.etag) {
          res.writeHead(304, {
            'ETag': bundle.etag,
            'Cache-Control': 'no-cache',
            'Vary': 'Accept-Encoding',
          });
          res.end();
          return true;
        }
        const enc = negotiateEncoding(req);
        const baseHeaders = {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
          'Vary': 'Accept-Encoding',
        };
        if (bundle.etag) baseHeaders['ETag'] = bundle.etag;
        if (enc === 'br' && bundle.brBuf) {
          baseHeaders['Content-Encoding'] = 'br';
          baseHeaders['Content-Length'] = String(bundle.brBuf.length);
          res.writeHead(200, baseHeaders);
          res.end(bundle.brBuf);
          return true;
        }
        if (enc === 'gzip' && bundle.gzipBuf) {
          baseHeaders['Content-Encoding'] = 'gzip';
          baseHeaders['Content-Length'] = String(bundle.gzipBuf.length);
          res.writeHead(200, baseHeaders);
          res.end(bundle.gzipBuf);
          return true;
        }
        res.writeHead(200, baseHeaders);
        res.end(bundle.html);
        return true;
      }

      if (AG_WEB_ASSETS[p] && req.method === 'GET') {
        res.__tag = 'ag-asset';
        const assetBundle = readWebAssetBundle(p);
        if (!assetBundle) {
          sendJson(res, 404, { error: '静态资源缺失：' + p });
          return true;
        }
        const inm = req && req.headers && req.headers['if-none-match'] ? String(req.headers['if-none-match']).trim() : '';
        if (assetBundle.etag && inm && inm === assetBundle.etag) {
          res.writeHead(304, {
            'ETag': assetBundle.etag,
            'Cache-Control': 'no-cache',
            'Vary': 'Accept-Encoding',
          });
          res.end();
          return true;
        }
        const enc = negotiateEncoding(req);
        const headers = {
          'Content-Type': assetBundle.contentType,
          'Cache-Control': 'no-cache',
          'Vary': 'Accept-Encoding',
        };
        if (assetBundle.etag) headers['ETag'] = assetBundle.etag;
        if (enc === 'br' && assetBundle.brBuf) {
          headers['Content-Encoding'] = 'br';
          headers['Content-Length'] = String(assetBundle.brBuf.length);
          res.writeHead(200, headers);
          res.end(assetBundle.brBuf);
          return true;
        }
        if (enc === 'gzip' && assetBundle.gzipBuf) {
          headers['Content-Encoding'] = 'gzip';
          headers['Content-Length'] = String(assetBundle.gzipBuf.length);
          res.writeHead(200, headers);
          res.end(assetBundle.gzipBuf);
          return true;
        }
        headers['Content-Length'] = String(assetBundle.rawBuf.length);
        res.writeHead(200, headers);
        res.end(assetBundle.rawBuf);
        return true;
      }

      if (p === '/ag/manifest.webmanifest' && req.method === 'GET') {
        res.__tag = 'ag-pwa';
        res.writeHead(200, {
          'Content-Type': 'application/manifest+json; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
        });
        res.end(JSON.stringify({
          name: 'Antigravity 远程工作台',
          short_name: 'AG 工作台',
          start_url: '/ag',
          scope: '/',
          display: 'standalone',
          background_color: '#0f1219',
          theme_color: '#151a26',
          icons: [
            { src: '/ag/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' },
          ],
        }));
        return true;
      }

      if (p === '/ag/icon.svg' && req.method === 'GET') {
        res.__tag = 'ag-pwa';
        res.writeHead(200, {
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Cache-Control': 'public, max-age=86400',
        });
        res.end(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">' +
          '<rect width="128" height="128" rx="28" fill="#151a26"/>' +
          '<rect x="8" y="8" width="112" height="112" rx="22" fill="none" stroke="#3563eb" stroke-width="4"/>' +
          '<path d="M64 26 L98 98 H82 L75 82 H53 L46 98 H30 Z M64 52 L57 69 H71 Z" fill="#7aa2ff"/>' +
          '</svg>'
        );
        return true;
      }

      if (p === '/ag/api/status' && req.method === 'GET') {
        res.__tag = 'ag-api';
        const includeDesktop = u.searchParams.get('includeDesktop') !== '0' && u.searchParams.get('includeDesktop') !== 'false';
        const bin = resolveAgyBin();
        const version = await getAgyVersion();
        const harnesses = await harnessRegistry.probeAll(false);
        const cfg = loadConfig();
        const busSummary = bus.listAllTickets(getInboxDir());
        const wsBundle = buildWorkspacesList();
        const anyHarnessAvailable = Boolean(version) || harnesses.some((h) => h && h.available);
        sendJson(res, 200, {
          ok: anyHarnessAvailable,
          agyBin: bin,
          agyVersion: version || null,
          defaultHarness: getDefaultHarness(),
          harnesses,
          experimentMode,
          experimentLabel,
          hiddenWorkerDesktop: winHiddenSpawn.getHiddenDesktopStatus(opts, cfg),
          defaultModel: cfg.default_model || '',
          defaultMode: cfg.default_mode || 'bypass',
          inboxDir: getInboxDir(),
          busCounts: busSummary.counts,
          autoDriver: autoDriver.getStatus().state,
          pendingReload: getPendingReloadState(),
          extraDirs: getExtraDirs(),
          projects: getProjects(),
          workspaces: wsBundle.workspaces,
          defaultWorkspaceId: wsBundle.defaultWorkspaceId,
          studios: includeDesktop ? discoverFederatedStudios() : discoverFederatedStudios([]),
          readState: getReadStatePayload(),
          activeProcesses: Array.from(sessions.values()).filter((s) => s.processActive).length,
          sessionCount: sessions.size,
        });
        return true;
      }

      if (p === '/ag/api/harnesses' && req.method === 'GET') {
        res.__tag = 'ag-api';
        const force = u.searchParams.get('refresh') === '1';
        const harnesses = await harnessRegistry.probeAll(force);
        sendJson(res, 200, {
          ok: true,
          defaultHarness: getDefaultHarness(),
          harnesses,
          experimentMode,
          experimentLabel,
        });
        return true;
      }

      if (p === '/ag/api/harnesses/default' && req.method === 'POST') {
        res.__tag = 'ag-api';
        const body = await readJsonBody(req);
        const nextDefault = setDefaultHarness(body && body.engine);
        const harnesses = await harnessRegistry.probeAll(false);
        sendJson(res, 200, {
          ok: true,
          defaultHarness: nextDefault,
          harnesses,
          experimentMode,
          experimentLabel,
        });
        return true;
      }

      if (p === '/ag/api/harnesses/projects' && req.method === 'GET') {
        res.__tag = 'ag-api';
        const force = u.searchParams.get('refresh') === '1';
        await refreshDshLiveStatusMap(force);
        const groups = getExternalHarnessGroups(force);
        sendJson(res, 200, { ok: true, harnessGroups: groups });
        return true;
      }

      // 有界自治驱动器 & 夜班托管 API（支持中台 core + ?project=<Prj> / body.project 独立并行槽位）
      if (p === '/ag/api/auto-driver/slots' && req.method === 'GET') {
        res.__tag = 'ag-api';
        sendJson(res, 200, { ok: true, slots: listAllDriverSlots() });
        return true;
      }
      if (p === '/ag/api/auto-driver/status' && req.method === 'GET') {
        res.__tag = 'ag-api';
        const prj = u.searchParams.get('project') || '';
        sendJson(res, 200, getDriverSlot(prj).getStatus());
        return true;
      }
      if (p === '/ag/api/auto-driver/start' && req.method === 'POST') {
        res.__tag = 'ag-api';
        const body = await readJsonBody(req);
        const prj = (body && body.project) || u.searchParams.get('project') || '';
        sendJson(res, 200, getDriverSlot(prj).start(body || {}));
        return true;
      }
      if (p === '/ag/api/auto-driver/stop' && req.method === 'POST') {
        res.__tag = 'ag-api';
        const body = await readJsonBody(req);
        const prj = (body && body.project) || u.searchParams.get('project') || '';
        sendJson(res, 200, getDriverSlot(prj).emergencyStop(body && body.reason));
        return true;
      }
      if (p === '/ag/api/auto-driver/signal' && req.method === 'POST') {
        res.__tag = 'ag-api';
        const body = await readJsonBody(req);
        const prj = (body && body.project) || u.searchParams.get('project') || '';
        sendJson(res, 200, getDriverSlot(prj).applySignal(body || {}));
        return true;
      }
      if (p === '/ag/api/auto-driver/add-tickets' && req.method === 'POST') {
        res.__tag = 'ag-api';
        const body = await readJsonBody(req);
        const prj = (body && body.project) || u.searchParams.get('project') || '';
        sendJson(res, 200, getDriverSlot(prj).addTicketsToScope(body || {}));
        return true;
      }
      if (p === '/ag/api/auto-driver/tick' && req.method === 'POST') {
        res.__tag = 'ag-api';
        const body = await readJsonBody(req);
        const prj = (body && body.project) || u.searchParams.get('project') || '';
        const slot = getDriverSlot(prj);
        slot.tick();
        sendJson(res, 200, slot.getStatus());
        return true;
      }
      if (p === '/ag/api/auto-driver/night-log' && req.method === 'POST') {
        res.__tag = 'ag-api';
        const body = await readJsonBody(req);
        const prj = (body && body.project) || u.searchParams.get('project') || '';
        const nightFile = autoDriverMod.resolveNightLogFile(bus.resolveInboxDirForProject(getInboxDir(), prj));
        const written = autoDriverMod.appendNightDecisionRecord(nightFile, body || {});
        sendJson(res, 200, { ok: true, project: prj, nightLogFile: written });
        return true;
      }

      // 零 Token 日级长期记忆自动归档 & 周摘要提醒 API（T-20261205-027）
      if (p === '/ag/api/memory/status' && req.method === 'GET') {
        res.__tag = 'ag-api';
        sendJson(res, 200, memoryArchiver.getStatus());
        return true;
      }
      if (p === '/ag/api/memory/archive' && req.method === 'POST') {
        res.__tag = 'ag-api';
        const body = await readJsonBody(req);
        const result = await memoryArchiver.runArchive({
          mode: (body && body.mode) || 'today',
          date: body && body.date,
          dryRun: Boolean(body && body.dryRun),
          full: Boolean(body && body.full),
          noCompact: Boolean(body && (body.noCompact || body.disableCompaction)),
          reason: 'hub-manual',
        });
        sendJson(res, 200, result);
        return true;
      }
      if (p === '/ag/api/memory/refresh-view' && req.method === 'POST') {
        res.__tag = 'ag-api';
        const body = (await readJsonBody(req)) || {};
        const scope = body.scope ? String(body.scope).trim().toLowerCase() : 'all';
        const date = body.date ? String(body.date).trim() : '';
        const week = body.week ? String(body.week).trim() : '';
        const month = body.month ? String(body.month).trim() : '';
        const project = body.project ? String(body.project).trim() : 'all';
        if (!/^(daily|weekly|monthly|view|all)$/.test(scope)) {
          sendJson(res, 400, { ok: false, error: 'INVALID_SCOPE', message: 'scope 必须为 daily|weekly|monthly|view|all' });
          return true;
        }
        if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          sendJson(res, 400, { ok: false, error: 'INVALID_DATE', message: 'date 格式必须为 YYYY-MM-DD' });
          return true;
        }
        if (week && !/^\d{4}-\d{2}_W[1-5]$/.test(week)) {
          sendJson(res, 400, { ok: false, error: 'INVALID_WEEK', message: 'week 格式必须为 YYYY-MM_Wx' });
          return true;
        }
        if (month && !/^\d{4}-\d{2}$/.test(month)) {
          sendJson(res, 400, { ok: false, error: 'INVALID_MONTH', message: 'month 格式必须为 YYYY-MM' });
          return true;
        }
        if (project && !/^[A-Za-z0-9_-]+$/.test(project)) {
          sendJson(res, 400, { ok: false, error: 'INVALID_PROJECT', message: 'project 参数包含非法字符' });
          return true;
        }
        try {
          const result = await memoryArchiver.refreshMemoryView({
            scope,
            date: date || undefined,
            week: week || undefined,
            month: month || undefined,
            project,
            dryRun: Boolean(body.dryRun),
            reason: 'api-refresh-view',
          });
          sendJson(res, 200, result);
        } catch (err) {
          sendJson(res, 500, { ok: false, error: 'REFRESH_VIEW_FAILED', message: (err && err.message) || '刷新失败' });
        }
        return true;
      }
      if (p === '/ag/api/memory/remind-weekly' && req.method === 'POST') {
        res.__tag = 'ag-api';
        const body = await readJsonBody(req);
        const targetRole = (body && body.roleId) || 'PM';
        const st = memoryArchiver.getStatus();
        const weekKey = st.weekly.weekKey;
        const prompt = memoryArchiveMod.buildWeeklySummaryPrompt(weekKey, st.studioDir);
        let deliveredVia = 'inbox-ticket';
        let sessionId = '';
        let ticketId = '';
        try {
          const { targetSession } = resolveOrCreateRoleSession(targetRole);
          if (targetSession && targetSession.status !== 'running') {
            sendUserMessage(targetSession, prompt);
            deliveredVia = 'session';
            sessionId = targetSession.id;
          }
        } catch (e) {}
        if (deliveredVia !== 'session') {
          const inboxDir = getInboxDir();
          if (inboxDir && fs.existsSync(inboxDir)) {
            const tk = bus.createTicket(inboxDir, {
              from: 'Hub',
              to: targetRole,
              priority: 'P2',
              title: '[周摘要提醒] 请生成本周（' + weekKey + '）逐角色长期记忆摘要',
              ref: 'SimpleFileBrain/MemoryArchive/',
              detail: prompt,
              acceptance: '写入 weekly_summary/_StudioSummary_' + weekKey + '.md 并回执。',
            });
            ticketId = tk && tk.id ? tk.id : '';
          }
        }
        const nextState = memoryArchiver.markWeeklyReminded(weekKey);
        sendJson(res, 200, {
          ok: true,
          weekKey,
          targetRole,
          deliveredVia,
          sessionId,
          ticketId,
          state: nextState,
        });
        return true;
      }

      // 全员角色 -> 会话映射表 & 波浪式唤醒接口（供 notify-role.mjs / 上游 Agent 写完 .md 后调用）
      if (p === '/ag/api/roles/map' && req.method === 'GET') {
        res.__tag = 'ag-api';
        const desktopConvs = listDesktopConversations();
        const cliConvs = listCliDiskConversations();
        const projects = getProjects().filter((x) => x.id.toLowerCase() !== 'opengameprj');
        const map = projects.map((proj) => {
          let activeSess = null;
          for (const s of sessions.values()) {
            if (s.projectId === proj.id && (!activeSess || s.updatedAt > activeSess.updatedAt)) activeSess = s;
          }
          const matched = findBestConversationForProject(proj.id, desktopConvs, cliConvs);
          return {
            roleId: proj.id,
            name: proj.name,
            platform: 'antigravity',
            cwd: proj.cwd,
            syncFile: proj.syncFile || '',
            inboxFile: getInboxDir() ? path.join(getInboxDir(), 'inbox-' + proj.id + '.md') : '',
            conversationId: (activeSess && activeSess.conversationId) || (matched && matched.id) || proj.defaultConversationId || '',
            source: (matched && matched.source) || (activeSess && activeSess.originSource) || 'cli',
            sessionId: activeSess ? activeSess.id : '',
            busy: Boolean(activeSess && activeSess.status === 'running'),
          };
        });
        if (!map.some((r) => r.roleId === 'FeiTuCart')) {
          map.push({
            roleId: 'FeiTuCart',
            name: '废土狂飙 (DSH)',
            platform: 'dsh',
            cwd: '',
            syncFile: '',
            inboxFile: getInboxDir() ? path.join(getInboxDir(), 'inbox-FeiTuCart.md') : '',
            conversationId: '',
            source: 'dsh',
            sessionId: '',
            busy: false,
          });
        }
        sendJson(res, 200, { roles: map, total: map.length });
        return true;
      }

      if (p === '/ag/api/roles/wake' && req.method === 'POST') {
        res.__tag = 'ag-api';
        const body = await readJsonBody(req);
        const result = idleInboxWatcher.wakeRole(body || {});
        sendJson(res, result.ok === false && result.status === 'invalid-role' ? 400 : 200, result);
        return true;
      }

      if (p === '/ag/api/idle-watcher/status' && req.method === 'GET') {
        res.__tag = 'ag-api';
        sendJson(res, 200, { ok: true, watcher: idleInboxWatcher.getStatus() });
        return true;
      }

      if (p === '/ag/api/flow-log/today' && req.method === 'GET') {
        res.__tag = 'ag-api';
        const reqDate = u.searchParams.get('date') || '';
        const reqProject = u.searchParams.get('project') || '';
        const logData = flowLogger.readFlowLog({ date: reqDate, project: reqProject });
        sendJson(res, logData.ok ? 200 : (logData.statusCode || 400), logData);
        return true;
      }

      if (p === '/ag/api/account/status' && req.method === 'GET') {
        res.__tag = 'ag-api';
        const forceRefresh = u.searchParams.get('refresh') === '1' || u.searchParams.get('refresh') === 'true';
        const accStatus = await agyAccount.getStatus({ refresh: forceRefresh });
        sendJson(res, 200, accStatus);
        return true;
      }

      if (p === '/ag/api/account/login/start' && req.method === 'POST') {
        res.__tag = 'ag-api';
        const startRes = await agyAccount.startLogin();
        sendJson(res, startRes.ok ? 200 : (startRes.statusCode || 500), startRes);
        return true;
      }

      if (p === '/ag/api/account/login/code' && req.method === 'POST') {
        res.__tag = 'ag-api';
        const body = await readJsonBody(req);
        const codeRes = await agyAccount.submitLoginCode(body || {});
        sendJson(res, codeRes.ok ? 200 : (codeRes.statusCode || 400), codeRes);
        return true;
      }

      if (p === '/ag/api/account/login/cancel' && req.method === 'POST') {
        res.__tag = 'ag-api';
        const cancelRes = agyAccount.cancelLogin();
        sendJson(res, 200, cancelRes);
        return true;
      }

      if (p === '/ag/api/account/logout' && req.method === 'POST') {
        res.__tag = 'ag-api';
        const logoutRes = await agyAccount.logout();
        sendJson(res, logoutRes.ok ? 200 : (logoutRes.statusCode || 500), logoutRes);
        return true;
      }

      if (p === '/ag/api/roles/spawn-missing' && (req.method === 'GET' || req.method === 'POST')) {
        res.__tag = 'ag-api';
        const body = req.method === 'POST' ? (await readJsonBody(req)) : {};
        const projectParam = req.method === 'GET'
          ? (u.searchParams.get('project') || '')
          : String((body && body.project) || '');
        const platformParam = req.method === 'GET'
          ? (u.searchParams.get('platform') || 'all')
          : String((body && body.platform) || 'all');
        const dryRun = req.method === 'GET'
          ? true
          : Boolean(body && body.dryRun);
        const result = await spawnMissingRoleSessions({
          project: projectParam,
          platform: platformParam,
          dryRun,
        });
        sendJson(res, 200, result);
        return true;
      }

      const roleNotifyMatch = /^\/ag\/api\/roles\/([A-Za-z0-9_-]+)\/notify$/.exec(p);
      if (roleNotifyMatch && req.method === 'POST') {
        res.__tag = 'ag-api';
        const roleId = roleNotifyMatch[1];
        const body = await readJsonBody(req);
        const targetMd = String((body && body.targetMd) || ('SimpleFileBrain/Agent_Inbox/inbox-' + roleId + '.md')).trim();
        const ticketHint = body && body.ticketId ? ('（重点工单：' + String(body.ticketId).trim() + '）') : '';
        const wakePrompt = String((body && body.prompt) || '').trim() ||
          ('【波浪协作唤醒】请你立刻阅读 `' + targetMd + '`' + ticketHint + '，按其中最新 [DISPATCHED] 工单优先级顺序开工；完成后更新你的 Human_AI_Sync_Info 同步档案、回写收件箱为 [DONE] 并通知 inbox-PM.md。');

        if (roleId === 'FeiTuCart') {
          const cartProj = getProjects().find((x) => x.id === 'FeiTuCart') || resolveFederatedRoleEntry('FeiTuCart') || resolveVirtualDshRoleProject('FeiTuCart');
          if (!cartProj || !canLaunchDsh()) {
            sendJson(res, 200, {
              ok: true,
              status: 'dsh-manual-required',
              platform: 'dsh',
              roleId,
              targetMd,
              wakePrompt,
            });
            return true;
          }
        }

        const { targetProj, targetSession } = resolveOrCreateRoleSession(roleId);
        const targetPlatform = targetSession.engine === 'codex' ? 'codex' : (targetSession.engine === 'dsh' ? 'dsh' : 'antigravity');
        if (targetSession.status === 'running') {
          sendJson(res, 200, {
            ok: true,
            status: 'skipped-busy',
            platform: targetPlatform,
            engine: targetSession.engine || 'agy',
            roleId,
            name: targetProj.name,
            sessionId: targetSession.id,
            conversationId: targetSession.conversationId || '',
            reason: '目标角色正在执行中，已跳过重复唤醒以防并发冲突',
          });
          return true;
        }

        sendUserMessage(targetSession, wakePrompt);
        sendJson(res, 200, {
          ok: true,
          status: 'notified',
          platform: targetPlatform,
          engine: targetSession.engine || 'agy',
          roleId,
          name: targetProj.name,
          sessionId: targetSession.id,
          conversationId: targetSession.conversationId || '',
          targetMd,
        });
        return true;
      }

      // 跨 Agent 文件消息总线 API（支持 ?project=<Prj> / body.project 读写子项目独立总线）
      if (p === '/ag/api/bus/tickets' && req.method === 'GET') {
        res.__tag = 'ag-api';
        const prj = u.searchParams.get('project') || '';
        const inboxDir = bus.resolveInboxDirForProject(getInboxDir(), prj);
        const data = bus.listAllTickets(inboxDir);
        sendJson(res, 200, {
          project: prj,
          inboxDir,
          tickets: data.tickets,
          counts: data.counts,
          roles: data.roles,
          roleMeta: prj ? getProjectsForSlot(prj).filter((x) => x.project === prj).map((x) => ({ id: x.id, name: x.name, platform: x.platform || 'antigravity' })) : getBusRoleMeta(),
        });
        return true;
      }

      if (p === '/ag/api/bus/tickets' && req.method === 'POST') {
        res.__tag = 'ag-api';
        const body = await readJsonBody(req);
        const prj = (body && body.project) || u.searchParams.get('project') || '';
        const ticket = bus.createTicket(bus.resolveInboxDirForProject(getInboxDir(), prj), body || {});
        sendJson(res, 201, { ok: true, project: prj, ticket });
        return true;
      }

      const busMatch = /^\/ag\/api\/bus\/tickets\/([A-Za-z0-9_-]+)\/(dispatch|status)$/.exec(p);
      if (busMatch && req.method === 'POST') {
        res.__tag = 'ag-api';
        const ticketId = busMatch[1];
        const busAction = busMatch[2];
        const body = await readJsonBody(req);
        const prj = (body && body.project) || u.searchParams.get('project') || '';
        const inboxDir = bus.resolveInboxDirForProject(getInboxDir(), prj);

        if (busAction === 'status') {
          const updated = bus.updateTicketStatus(inboxDir, ticketId, {
            status: body && body.status,
            reply: body && body.reply,
          });
          sendJson(res, 200, { ok: true, ticket: updated });
          return true;
        }

        // dispatch：批准并派发给目标角色执行
        const all = bus.listAllTickets(inboxDir).tickets;
        const ticket = all.find((t) => t.id === ticketId);
        if (!ticket) {
          sendJson(res, 404, { error: '未找到工单：' + ticketId });
          return true;
        }
        const targetRole = ticket.to || ticket.inboxRole;
        const inboxDisplay = formatSyncDocDisplayPath(ticket.file);
        const dispatchPrompt = bus.buildDispatchPrompt(ticket, inboxDisplay);

        if (targetRole === 'FeiTuCart') {
          const cartProj = getProjects().find((x) => x.id === 'FeiTuCart') || resolveFederatedRoleEntry('FeiTuCart') || resolveVirtualDshRoleProject('FeiTuCart');
          if (!cartProj || !canLaunchDsh()) {
            const updated = bus.updateTicketStatus(inboxDir, ticketId, {
              status: 'DISPATCHED',
              reply: '已批准派发（DSH 项目，请在 / 页面发送指令执行）',
            });
            sendJson(res, 200, {
              ok: true,
              platform: 'dsh',
              ticket: updated,
              dispatchPrompt,
            });
            return true;
          }
        }

        let targetProj, targetSession;
        try {
          const resolved = resolveOrCreateRoleSession(targetRole);
          targetProj = resolved.targetProj;
          targetSession = resolved.targetSession;
        } catch (e) {
          sendJson(res, 400, { error: e.message });
          return true;
        }
        if (targetSession.status === 'running') {
          sendJson(res, 409, { error: '目标角色 ' + targetProj.name + ' 当前正在执行任务，请等待完成后再派发' });
          return true;
        }

        const updated = bus.updateTicketStatus(inboxDir, ticketId, {
          status: 'DISPATCHED',
          reply: '已通过远程总线派发给 ' + targetProj.name + ' 执行',
        });
        sendUserMessage(targetSession, dispatchPrompt);
        sendJson(res, 200, {
          ok: true,
          platform: targetSession.engine === 'codex' ? 'codex' : (targetSession.engine === 'dsh' ? 'dsh' : 'antigravity'),
          engine: targetSession.engine || 'agy',
          ticket: updated,
          targetSessionId: targetSession.id,
          targetSession: serializeSessionSummary(targetSession),
        });
        return true;
      }

      if (p === '/ag/api/projects' && req.method === 'GET') {
        res.__tag = 'ag-api';
        const wsBundle = buildWorkspacesList();
        sendJson(res, 200, { projects: getProjects(), workspaces: wsBundle.workspaces, defaultWorkspaceId: wsBundle.defaultWorkspaceId });
        return true;
      }

      if (p === '/ag/api/projects' && req.method === 'POST') {
        res.__tag = 'ag-api';
        const body = await readJsonBody(req);
        const project = addWorkspaceProject(body || {});
        const wsBundle = buildWorkspacesList();
        sendJson(res, 201, { ok: true, project, projects: getProjects(), workspaces: wsBundle.workspaces, defaultWorkspaceId: wsBundle.defaultWorkspaceId });
        return true;
      }

      const projDelMatch = /^\/ag\/api\/projects\/([A-Za-z0-9_-]+)$/.exec(p);
      if (projDelMatch && req.method === 'DELETE') {
        res.__tag = 'ag-api';
        removeWorkspaceProject(projDelMatch[1]);
        const wsBundle = buildWorkspacesList();
        sendJson(res, 200, { ok: true, projects: getProjects(), workspaces: wsBundle.workspaces, defaultWorkspaceId: wsBundle.defaultWorkspaceId });
        return true;
      }

      // FT 联邦工作室与项目发现/刷新/创建 API（决策 #22/#23/#25/#27 项目内嵌大脑升级）
      if ((p === '/ag/api/studios' && req.method === 'GET') || (p === '/ag/api/studios/refresh' && (req.method === 'POST' || req.method === 'GET'))) {
        res.__tag = 'ag-api';
        const wsBundle = buildWorkspacesList();
        sendJson(res, 200, {
          ok: true,
          studios: discoverFederatedStudios(),
          workspaces: wsBundle.workspaces,
          defaultWorkspaceId: wsBundle.defaultWorkspaceId,
        });
        return true;
      }

      // 极简导入已有工作室目录（决策 #23 KISS 定案：脚本先造好工作室，Web 版 AG 只做极简导入与按目录树展示）
      if (p === '/ag/api/studios/import' && req.method === 'POST') {
        res.__tag = 'ag-api';
        const body = await readJsonBody(req);
        const rawCwd = String((body && (body.cwd || body.path || body.dir)) || '').trim();
        if (!rawCwd) {
          sendJson(res, 400, { error: '请输入已有工作室根目录路径' });
          return true;
        }
        const resolvedCwd = path.resolve(rawCwd);
        if (!fs.existsSync(resolvedCwd) || !fs.statSync(resolvedCwd).isDirectory()) {
          sendJson(res, 400, { error: '工作室目录不存在：' + resolvedCwd });
          return true;
        }
        const coreBrainDir = path.join(resolvedCwd, 'SimpleFileBrain');
        if (!fs.existsSync(coreBrainDir) || !fs.statSync(coreBrainDir).isDirectory()) {
          sendJson(res, 400, { error: '该目录下未找到中台大脑 SimpleFileBrain/，请先通过脚本初始化后再导入：' + resolvedCwd });
          return true;
        }
        const cwdKey = normalizeCwdKey(resolvedCwd);
        const existingWs = buildWorkspacesList().workspaces.find((w) => normalizeCwdKey(w.cwd) === cwdKey);
        let alreadyImported = Boolean(existingWs);
        let studioId = existingWs ? existingWs.id : '';
        if (!existingWs) {
          const baseName = path.basename(resolvedCwd) || 'Studio';
          const customName = String((body && body.name) || baseName).trim() || baseName;
          const rawId = String((body && body.id) || baseName).trim() || baseName;
          const cleanId = rawId.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || ('studio_' + crypto.randomBytes(3).toString('hex'));
          mutateAntigravityConfig((ag) => {
            if (!Array.isArray(ag.workspaces)) ag.workspaces = [];
            const existsInCfg = ag.workspaces.some((w) => w && normalizeCwdKey(w.cwd) === cwdKey);
            if (!existsInCfg) {
              let finalId = cleanId;
              if (ag.workspaces.some((w) => w && String(w.id).toLowerCase() === finalId.toLowerCase())) {
                finalId = cleanId + '_' + crypto.randomBytes(2).toString('hex');
              }
              ag.workspaces.push({ id: finalId, name: customName, cwd: resolvedCwd });
              studioId = finalId;
            }
            if (!ag.projects.some((pr) => pr && String(pr.id).toLowerCase() === (studioId || cleanId).toLowerCase())) {
              ag.projects.push({ id: studioId || cleanId, name: customName, cwd: resolvedCwd });
            }
          });
          log('[ag] imported existing studio: ' + (studioId || cleanId) + ' -> ' + resolvedCwd);
        }
        const wsBundle = buildWorkspacesList();
        const studios = discoverFederatedStudios();
        const importedStudio = studios.find((st) => normalizeCwdKey(st.cwd) === cwdKey) || null;
        sendJson(res, alreadyImported ? 200 : 201, {
          ok: true,
          alreadyImported,
          studio: importedStudio,
          projects: getProjects(),
          workspaces: wsBundle.workspaces,
          defaultWorkspaceId: wsBundle.defaultWorkspaceId,
          studios,
        });
        return true;
      }

      if (p === '/ag/api/studios' && req.method === 'POST') {
        res.__tag = 'ag-api';
        const body = await readJsonBody(req);
        const rawCwd = String((body && body.cwd) || '').trim();
        if (!rawCwd) {
          sendJson(res, 400, { error: '工作室目录路径不能为空' });
          return true;
        }
        const resolvedCwd = path.resolve(rawCwd);
        const studioName = String((body && body.name) || path.basename(resolvedCwd) || 'NewStudio').trim();
        const project = addWorkspaceProject({
          cwd: resolvedCwd,
          name: studioName,
          id: body && body.id,
          syncFile: body && body.syncFile,
          createIfMissing: body && body.createIfMissing !== false,
        });
        let bootstrapResult = null;
        if (body && body.initBrain) {
          const scriptPath = resolveSkillScript(resolvedCwd, 'bootstrap-studio.mjs');
          const bArgs = ['--target', resolvedCwd, '--studio', studioName, '--skip-clone'];
          if (Array.isArray(body.games) && body.games.length) {
            const safeGames = body.games.map((g) => String(g || '').trim()).filter((g) => bus.SAFE_PROJECT_RE.test(g));
            if (safeGames.length) bArgs.push('--games', safeGames.join(','));
          }
          bootstrapResult = await execNodeScript(scriptPath, bArgs, resolvedCwd, 90000);
        }
        const wsBundle = buildWorkspacesList();
        sendJson(res, 201, {
          ok: true,
          studio: project,
          projects: getProjects(),
          workspaces: wsBundle.workspaces,
          defaultWorkspaceId: wsBundle.defaultWorkspaceId,
          studios: discoverFederatedStudios(),
          bootstrapResult,
        });
        return true;
      }

      const subprojCreateMatch = /^\/ag\/api\/studios\/([A-Za-z0-9_-]+)\/subprojects$/.exec(p);
      if (subprojCreateMatch && req.method === 'POST') {
        res.__tag = 'ag-api';
        const studioId = subprojCreateMatch[1];
        const wsObj = buildWorkspacesList().workspaces.find((w) => w.id === studioId);
        if (!wsObj || !wsObj.cwd) {
          sendJson(res, 404, { error: '未找到目标工作室：' + studioId });
          return true;
        }
        const body = await readJsonBody(req);
        const projectName = String((body && (body.project || body.name || body.id)) || '').trim();
        if (!projectName || !/^[A-Za-z0-9_-]+$/.test(projectName)) {
          sendJson(res, 400, { error: '子项目名仅允许字母/数字/下划线/短横线（/^[A-Za-z0-9_-]+$/）：' + projectName });
          return true;
        }
        const label = String((body && body.label) || projectName).trim();
        const port = String((body && body.port) || '').trim();
        const spawnSessions = Boolean(body && body.spawnSessions);

        // 决策 #25：项目内嵌大脑 <studioRoot>/<Project>/SimpleFileBrain/，严禁传 --init-git 嵌套子仓库
        const createScript = resolveSkillScript(wsObj.cwd, 'create-project-brain.mjs');
        const cArgs = ['--target', wsObj.cwd, '--project', projectName, '--label', label];
        if (port && /^\d{2,5}$/.test(port)) cArgs.push('--port', port);
        const brainResult = await execNodeScript(createScript, cArgs, wsObj.cwd, 60000);

        let spawnResult = null;
        if (spawnSessions) {
          const spawnScript = resolveSkillScript(wsObj.cwd, 'spawn-studio-sessions.mjs');
          spawnResult = await execNodeScript(spawnScript, ['--target', wsObj.cwd, '--project', projectName], wsObj.cwd, 60000);
        }

        const relativeBrainPath = projectName + '/SimpleFileBrain';
        const brainDir = path.join(wsObj.cwd, projectName, 'SimpleFileBrain');
        sendJson(res, 201, {
          ok: true,
          studioId: wsObj.id,
          project: projectName,
          label,
          brainName: relativeBrainPath,
          relativeBrainPath,
          brainDir,
          isEmbedded: true,
          brainResult: brainResult.json || brainResult.stdout,
          spawnResult: spawnResult ? (spawnResult.json || spawnResult.stdout) : null,
          studios: discoverFederatedStudios(),
        });
        return true;
      }

      if (p === '/ag/api/workspaces' && req.method === 'GET') {
        res.__tag = 'ag-api';
        sendJson(res, 200, Object.assign({ ok: true }, buildWorkspacesList()));
        return true;
      }

      if (p === '/ag/api/workspaces/default' && req.method === 'POST') {
        res.__tag = 'ag-api';
        const body = await readJsonBody(req);
        const wsBundle = setDefaultWorkspace(body && body.workspaceId);
        sendJson(res, 200, Object.assign({ ok: true }, wsBundle));
        return true;
      }

      const wsOpenDirMatch = /^\/ag\/api\/workspaces\/([A-Za-z0-9_-]+)\/open-dir$/.exec(p);
      if (wsOpenDirMatch && req.method === 'POST') {
        res.__tag = 'ag-api';
        const wsObj = buildWorkspacesList().workspaces.find((w) => w.id === wsOpenDirMatch[1]);
        if (!wsObj || !wsObj.cwd) {
          sendJson(res, 404, { error: '未找到工作区：' + wsOpenDirMatch[1] });
          return true;
        }
        if (!fs.existsSync(wsObj.cwd) || !fs.statSync(wsObj.cwd).isDirectory()) {
          sendJson(res, 404, { error: '工作区目录不存在：' + wsObj.cwd });
          return true;
        }
        openDirFn(wsObj.cwd);
        log('[ag] opened workspace folder in host OS file manager: ' + wsObj.cwd);
        sendJson(res, 200, { ok: true, id: wsObj.id, name: wsObj.name, cwd: wsObj.cwd });
        return true;
      }

      const wsDelMatch = /^\/ag\/api\/workspaces\/([A-Za-z0-9_-]+)$/.exec(p);
      if (wsDelMatch && req.method === 'DELETE') {
        res.__tag = 'ag-api';
        const wsBundle = removeWorkspaceById(wsDelMatch[1]);
        sendJson(res, 200, Object.assign({ ok: true, projects: getProjects() }, wsBundle));
        return true;
      }

      if (p === '/ag/api/fs/browse' && req.method === 'GET') {
        res.__tag = 'ag-api';
        const dirPath = u.searchParams.get('path') || '';
        sendJson(res, 200, fsExplorer.browseHostDirectories(dirPath));
        return true;
      }

      if (p === '/ag/api/models' && req.method === 'GET') {
        res.__tag = 'ag-api';
        const force = u.searchParams.get('refresh') === '1';
        const eng = harnessRegistry.normalizeHarnessId(u.searchParams.get('engine'), 'agy');
        const bundle = await harnessRegistry.listModelsForHarness(eng, force);
        sendJson(res, 200, bundle);
        return true;
      }

      if (p === '/ag/api/tts/voices' && req.method === 'GET') {
        res.__tag = 'ag-api';
        sendJson(res, 200, ttsService.getStatus());
        return true;
      }

      if (p === '/ag/api/tts/speak' && req.method === 'POST') {
        res.__tag = 'ag-tts';
        const body = await readJsonBody(req, 128 * 1024);
        const result = await ttsService.synthesize({
          text: body && body.text,
          voice: body && body.voice,
          rate: body && body.rate,
          cleanMarkdown: body ? body.cleanMarkdown !== false : true,
        });
        res.writeHead(200, {
          'Content-Type': result.contentType || 'audio/mpeg',
          'Content-Length': String(result.audio.length),
          'Cache-Control': 'private, max-age=300',
          'X-TTS-Cached': result.cached ? '1' : '0',
          'X-TTS-Voice': result.voice || '',
        });
        res.end(result.audio);
        return true;
      }

      if (p === '/ag/api/conversations/hide' && req.method === 'POST') {
        res.__tag = 'ag-api';
        const body = await readJsonBody(req);
        const result = setConversationHidden(body && body.conversationId, body && body.hidden);
        sendJson(res, 200, Object.assign({ ok: true }, result));
        return true;
      }

      if (p === '/ag/api/conversations/ack' && req.method === 'POST') {
        res.__tag = 'ag-api';
        const body = await readJsonBody(req);
        const keys = (body && Array.isArray(body.keys)) ? body.keys : (body && body.key ? [body.key] : []);
        const nextReadState = acknowledgeConversationRead(keys, body && body.ts, body && body.ackWarn);
        sendJson(res, 200, { ok: true, readState: nextReadState });
        return true;
      }

      // 按需列出桌面 AG 历史会话（供 Web AG 手动导入按钮使用，平时默认不自动混入列表）
      if (p === '/ag/api/desktop-conversations' && req.method === 'GET') {
        res.__tag = 'ag-api';
        const includeInternal = u.searchParams.get('includeInternal') === '1' || u.searchParams.get('includeInternal') === 'true';
        const desktopConversations = listDesktopConversations({ includeInternal });
        const importedIds = new Set();
        for (const s of sessions.values()) {
          if (s && s.conversationId) importedIds.add(s.conversationId);
        }
        try {
          const cliList = await listCliConversations({ includeInternal: true });
          for (const cc of cliList) {
            if (cc && cc.id) importedIds.add(cc.id);
          }
        } catch (e) {}
        sendJson(res, 200, {
          ok: true,
          desktopConversations: desktopConversations.map((dc) => Object.assign({}, dc, {
            alreadyImported: importedIds.has(dc.id),
          })),
        });
        return true;
      }

      if (p === '/ag/api/conversations' && req.method === 'GET') {
        res.__tag = 'ag-api';
        await refreshDshLiveStatusMap(false);
        const includeInternal = u.searchParams.get('includeInternal') === '1' || u.searchParams.get('includeInternal') === 'true';
        const includeDesktop = u.searchParams.get('includeDesktop') !== '0' && u.searchParams.get('includeDesktop') !== 'false';
        const metaMap = readCliMetadataCache();
        const hiddenSet = getHiddenConversationSet();
        const markOrFilter = (list, getCid) => {
          const out = [];
          for (const item of list) {
            const cid = getCid(item);
            const isHidden = Boolean(cid && hiddenSet.has(cid));
            if (!includeInternal && isHidden) continue;
            out.push(isHidden ? Object.assign({}, item, { isHidden: true }) : item);
          }
          return out;
        };
        const cliConversations = markOrFilter(await listCliConversations({ includeInternal }), (c) => c.id);
        const desktopConversations = includeDesktop
          ? markOrFilter(listDesktopConversations({ includeInternal }), (c) => c.id)
          : [];
        const adapterSessions = markOrFilter(
          Array.from(sessions.values())
            .filter((s) => includeInternal || !isSessionInternalGhost(s, metaMap))
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .map(serializeSessionSummary),
          (s) => s.conversationId || s.id
        );
        const wsBundle = buildWorkspacesList();
        const studios = discoverFederatedStudios(desktopConversations, cliConversations);
        const harnessGroups = getExternalHarnessGroups(false);
        sendJson(res, 200, {
          sessions: adapterSessions,
          desktopConversations,
          cliConversations,
          workspaces: wsBundle.workspaces,
          defaultWorkspaceId: wsBundle.defaultWorkspaceId,
          studios,
          harnessGroups,
          readState: getReadStatePayload(),
          pendingReload: getPendingReloadState(),
          includeInternal,
          includeDesktop,
          hiddenCount: hiddenSet.size,
          // 兼容旧字段名
          savedConversations: cliConversations,
        });
        return true;
      }

      // 只读预览任意历史会话内容：GET /ag/api/conversations/:convId/history
      const histMatch = /^\/ag\/api\/conversations\/([0-9a-f-]{36})\/history$/i.exec(p);
      if (histMatch && req.method === 'GET') {
        res.__tag = 'ag-api';
        const convId = histMatch[1];
        const source = u.searchParams.get('source') || undefined;
        const limit = Math.min(200, Math.max(10, Number(u.searchParams.get('limit')) || DEFAULT_HISTORY_LIMIT));
        const data = loadTranscriptMessages(convId, source, limit);
        sendJson(res, 200, data);
        return true;
      }

      if (p === '/ag/api/sessions' && req.method === 'GET') {
        res.__tag = 'ag-api';
        const list = Array.from(sessions.values())
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .map(serializeSessionSummary);
        sendJson(res, 200, { sessions: list });
        return true;
      }

      if (p === '/ag/api/sessions' && req.method === 'POST') {
        res.__tag = 'ag-api';
        const body = await readJsonBody(req);
        const s = createSession(body || {});
        if (body && typeof body.initialPrompt === 'string' && body.initialPrompt.trim()) {
          sendUserMessage(s, body.initialPrompt);
        }
        const compactTools = Boolean(body && body.compactTools);
        const winLim = body && body.windowLimit ? Number(body.windowLimit) : 0;
        const payload = {
          session: winLim > 0
            ? serializeSessionWindow(s, winLim, { compactTools })
            : serializeSession(s, { compactTools }),
        };
        if (body && body.withOutline) {
          payload.outline = buildSessionOutline(s.messages);
        }
        sendJson(res, 201, payload);
        return true;
      }

      // 会话/工作区文件树与读写接口：/ag/api/(sessions|workspaces)/:id/files/(roots|tree|search|content|raw|create|rename|trash|git-status|git-diff)
      const filesMatch = /^\/ag\/api\/(sessions|workspaces)\/([a-zA-Z0-9_-]+)\/files\/(roots|tree|search|content|raw|create|rename|trash|git-status|git-diff)$/.exec(p);
      if (filesMatch) {
        const scopeKind = filesMatch[1];
        const targetId = filesMatch[2];
        const fAction = filesMatch[3];
        let fsTarget = null;
        if (scopeKind === 'sessions') {
          fsTarget = sessions.get(targetId);
          if (!fsTarget) {
            sendJson(res, 404, { error: '会话不存在或已删除' });
            return true;
          }
        } else {
          const wsObj = buildWorkspacesList().workspaces.find((w) => w.id === targetId);
          if (!wsObj) {
            sendJson(res, 404, { error: '工作区不存在或已移除' });
            return true;
          }
          fsTarget = { cwd: wsObj.cwd, projectName: wsObj.name };
        }
        const s = fsTarget;
        const rawBase = '/ag/api/' + scopeKind + '/' + encodeURIComponent(targetId) + '/files/raw';

        if (fAction === 'roots' && req.method === 'GET') {
          res.__tag = 'ag-fs';
          sendJson(res, 200, { roots: getSessionFileRoots(s) });
          return true;
        }

        if (fAction === 'tree' && req.method === 'GET') {
          res.__tag = 'ag-fs';
          const rootObj = resolveSessionFileRoot(s, u.searchParams.get('root'));
          const relPath = u.searchParams.get('path') || '';
          const showHidden = u.searchParams.get('showHidden') === '1';
          const tree = fsExplorer.listTree(rootObj.path, relPath, { showHidden });
          sendJson(res, 200, Object.assign({ rootIndex: rootObj.index, rootLabel: rootObj.label }, tree));
          return true;
        }

        if (fAction === 'content' && req.method === 'GET') {
          res.__tag = 'ag-fs';
          const rootObj = resolveSessionFileRoot(s, u.searchParams.get('root'));
          const relPath = u.searchParams.get('path') || '';
          const fileInfo = fsExplorer.readWorkspaceFile(rootObj.path, relPath);
          fileInfo.rawUrl = rawBase + '?root=' + rootObj.index + '&path=' + encodeURIComponent(fileInfo.relPath) + '&t=' + Math.floor(fileInfo.mtimeMs);
          sendJson(res, 200, Object.assign({ rootIndex: rootObj.index }, fileInfo));
          return true;
        }

        if (fAction === 'raw' && (req.method === 'GET' || req.method === 'HEAD')) {
          res.__tag = 'ag-fs';
          const rootObj = resolveSessionFileRoot(s, u.searchParams.get('root'));
          const relPath = u.searchParams.get('path') || '';
          const target = fsExplorer.resolveSafePath(rootObj.path, relPath);
          if (!fs.existsSync(target.full)) {
            sendJson(res, 404, { error: '文件不存在' });
            return true;
          }
          const st = fs.statSync(target.full);
          if (st.isDirectory()) {
            sendJson(res, 404, { error: '文件不存在' });
            return true;
          }
          const ext = path.extname(target.full).toLowerCase();
          const mime = fsExplorer.getPreviewMimeByExt(ext);
          const totalSize = st.size;
          const isDownload = u.searchParams.get('download') === '1';
          const baseHeaders = {
            'Content-Type': mime,
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'no-store',
          };
          if (isDownload) {
            const fname = path.basename(target.full);
            baseHeaders['Content-Disposition'] = 'attachment; filename="' + fname.replace(/["\\\r\n]/g, '_') + '"; filename*=UTF-8\'\'' + encodeURIComponent(fname);
          }

          const sendRangeStreamOrBuf = (startPos, endPos) => {
            if (typeof res.on === 'function' && typeof res.write === 'function') {
              const stream = startPos !== null
                ? fs.createReadStream(target.full, { start: startPos, end: endPos })
                : fs.createReadStream(target.full);
              stream.on('error', () => { try { res.end(); } catch (e) {} });
              stream.pipe(res);
              return;
            }
            const fullBuf = fs.readFileSync(target.full);
            res.end(startPos !== null ? fullBuf.subarray(startPos, endPos + 1) : fullBuf);
          };

          const rangeHdr = String((req.headers && req.headers.range) || '').trim();
          if (rangeHdr && totalSize > 0) {
            const rm = /^bytes=(\d*)-(\d*)$/i.exec(rangeHdr);
            if (!rm || (!rm[1] && !rm[2])) {
              res.writeHead(416, Object.assign({}, baseHeaders, { 'Content-Range': 'bytes */' + totalSize }));
              res.end();
              return true;
            }
            let start = rm[1] ? parseInt(rm[1], 10) : Math.max(0, totalSize - parseInt(rm[2], 10));
            let end = rm[2] ? (rm[1] ? parseInt(rm[2], 10) : totalSize - 1) : (totalSize - 1);
            if (isNaN(start) || isNaN(end) || start < 0 || start >= totalSize || end < start) {
              res.writeHead(416, Object.assign({}, baseHeaders, { 'Content-Range': 'bytes */' + totalSize }));
              res.end();
              return true;
            }
            if (end >= totalSize) end = totalSize - 1;
            const chunkLen = end - start + 1;
            res.writeHead(206, Object.assign({}, baseHeaders, {
              'Content-Range': 'bytes ' + start + '-' + end + '/' + totalSize,
              'Content-Length': String(chunkLen),
            }));
            if (req.method === 'HEAD') {
              res.end();
              return true;
            }
            sendRangeStreamOrBuf(start, end);
            return true;
          }

          res.writeHead(200, Object.assign({}, baseHeaders, {
            'Content-Length': String(totalSize),
          }));
          if (req.method === 'HEAD' || totalSize === 0) {
            res.end();
            return true;
          }
          sendRangeStreamOrBuf(null, null);
          return true;
        }

        if (fAction === 'content' && (req.method === 'PUT' || req.method === 'POST')) {
          res.__tag = 'ag-fs';
          const body = await readJsonBody(req, 3 * 1024 * 1024);
          const rootObj = resolveSessionFileRoot(s, body && body.root);
          const out = fsExplorer.writeWorkspaceFile(
            rootObj.path,
            body && body.path,
            body && body.content,
            body && body.expectedMtimeMs,
            Boolean(body && body.force)
          );
          sendJson(res, 200, out);
          return true;
        }

        if (fAction === 'create' && req.method === 'POST') {
          res.__tag = 'ag-fs';
          const body = await readJsonBody(req);
          const rootObj = resolveSessionFileRoot(s, body && body.root);
          const out = fsExplorer.createWorkspaceEntry(rootObj.path, body && body.path, body && body.type);
          sendJson(res, 201, out);
          return true;
        }

        if (fAction === 'rename' && req.method === 'POST') {
          res.__tag = 'ag-fs';
          const body = await readJsonBody(req);
          const rootObj = resolveSessionFileRoot(s, body && body.root);
          const out = fsExplorer.renameWorkspaceEntry(rootObj.path, body && body.path, body && body.newName);
          sendJson(res, 200, out);
          return true;
        }

        if (fAction === 'trash' && req.method === 'POST') {
          res.__tag = 'ag-fs';
          const body = await readJsonBody(req);
          const rootObj = resolveSessionFileRoot(s, body && body.root);
          const out = fsExplorer.trashWorkspaceEntry(rootObj.path, body && body.path);
          sendJson(res, 200, out);
          return true;
        }

        if (fAction === 'git-status' && req.method === 'GET') {
          res.__tag = 'ag-fs';
          const rootObj = resolveSessionFileRoot(s, u.searchParams.get('root'));
          const forceRefresh = u.searchParams.get('refresh') === '1';
          const out = await fsExplorer.getWorkspaceGitChangesAsync(rootObj.path, forceRefresh);
          sendJson(res, 200, out);
          return true;
        }

        if (fAction === 'git-diff' && req.method === 'GET') {
          res.__tag = 'ag-fs';
          const rootObj = resolveSessionFileRoot(s, u.searchParams.get('root'));
          const relPath = u.searchParams.get('path') || '';
          const repoRel = u.searchParams.get('repo') || '';
          const out = await fsExplorer.getWorkspaceGitFileDiffAsync(rootObj.path, relPath, repoRel);
          sendJson(res, 200, out);
          return true;
        }

        if (fAction === 'search' && req.method === 'GET') {
          res.__tag = 'ag-fs';
          const rootObj = resolveSessionFileRoot(s, u.searchParams.get('root'));
          const q = u.searchParams.get('q') || '';
          const limit = u.searchParams.get('limit') || 20;
          const out = fsExplorer.searchWorkspaceFiles(rootObj.path, q, { limit });
          sendJson(res, 200, out);
          return true;
        }

        sendJson(res, 405, { error: '不支持的请求方法' });
        return true;
      }

      const m = /^\/ag\/api\/sessions\/([a-zA-Z0-9_-]+)(?:\/(events|message|messages|queue|search|outline|profile|cancel|interrupt-send|upload-image|release|settings|harness|dsh-permission|sync-desktop|sync-doc|handoff)(?:\/([a-zA-Z0-9_-]+)(?:\/(interrupt|send))?)?)?$/.exec(p);
      if (m) {
        const sid = m[1];
        const action = m[2] || '';
        const subId = m[3] || '';
        const subAction = m[4] || '';
        const s = sessions.get(sid);
        if (!s) {
          sendJson(res, 404, { error: '会话不存在或已删除' });
          return true;
        }

        if (!action && req.method === 'GET') {
          res.__tag = 'ag-api';
          ensureLatestHistoryLoaded(s);
          if (s.engine === 'dsh' && !s.proc) {
            await syncDshSessionFromWebRpc(s, { broadcast: false });
          }
          const rawLimit = u.searchParams.get('limit');
          const compactTools = u.searchParams.get('compactTools') === '1' || u.searchParams.get('compactTools') === 'true';
          const withOutline = u.searchParams.get('withOutline') === '1' || u.searchParams.get('withOutline') === 'true';
          const sessionObj = rawLimit
            ? serializeSessionWindow(s, rawLimit, { compactTools })
            : serializeSession(s, { compactTools });
          const payload = { session: sessionObj, profile: readSessionProfile(s) };
          if (withOutline) payload.outline = buildSessionOutline(s.messages);
          sendJson(res, 200, payload);
          return true;
        }

        if (action === 'profile' && req.method === 'GET') {
          res.__tag = 'ag-api';
          sendJson(res, 200, { ok: true, sessionId: s.id, profile: readSessionProfile(s) });
          return true;
        }

        if (action === 'profile' && (req.method === 'PATCH' || req.method === 'PUT' || req.method === 'POST')) {
          res.__tag = 'ag-api';
          const body = await readJsonBody(req);
          const profile = writeSessionProfile(s, body && typeof body === 'object' ? body : {});
          sendJson(res, 200, { ok: true, sessionId: s.id, profile });
          return true;
        }

        if (action === 'messages' && req.method === 'GET') {
          res.__tag = 'ag-api';
          ensureLatestHistoryLoaded(s);
          const compactTools = u.searchParams.get('compactTools') === '1' || u.searchParams.get('compactTools') === 'true';
          const sliced = sliceSessionMessages(s.messages, {
            before: u.searchParams.get('before'),
            after: u.searchParams.get('after'),
            around: u.searchParams.get('around'),
            limit: u.searchParams.get('limit') || DEFAULT_WINDOW_LIMIT,
          });
          if (compactTools) sliced.messages = sliced.messages.map(compactMessageForWire);
          sendJson(res, 200, Object.assign({ ok: true, sessionId: s.id }, sliced));
          return true;
        }

        if (action === 'search' && req.method === 'GET') {
          res.__tag = 'ag-api';
          ensureLatestHistoryLoaded(s);
          const q = u.searchParams.get('q') || '';
          const includeTools = u.searchParams.get('includeTools') === '1' || u.searchParams.get('includeTools') === 'true';
          const limit = u.searchParams.get('limit') || 150;
          const result = searchSessionMessages(s.messages, q, { includeTools, limit });
          sendJson(res, 200, Object.assign({ ok: true, sessionId: s.id }, result));
          return true;
        }

        if (action === 'outline' && req.method === 'GET') {
          res.__tag = 'ag-api';
          ensureLatestHistoryLoaded(s);
          const outline = buildSessionOutline(s.messages);
          sendJson(res, 200, Object.assign({ ok: true, sessionId: s.id }, outline));
          return true;
        }

        if (!action && req.method === 'DELETE') {
          res.__tag = 'ag-api';
          const shouldHide = u.searchParams.get('hide') === '1' || u.searchParams.get('hide') === 'true';
          const convIdToHide = shouldHide && s.conversationId ? s.conversationId : '';
          s._userCanceled = true;
          stopDshSsePoller(s.id);
          cancelPendingAutoRetry(s, true);
          releaseProcess(s, false);
          for (const client of s.sseClients) {
            try { client.end(); } catch (e) {}
          }
          s.sseClients.clear();
          sessions.delete(sid);
          if (convIdToHide) {
            setConversationHidden(convIdToHide, true);
          }
          persistSessions();
          sendJson(res, 200, { ok: true, hidden: Boolean(convIdToHide) });
          return true;
        }

        if (action === 'events' && req.method === 'GET') {
          res.__tag = 'ag-sse';
          if (req.socket && typeof req.socket.setTimeout === 'function') req.socket.setTimeout(0);
          if (typeof res.setTimeout === 'function') res.setTimeout(0);
          const skipSnapshot = u.searchParams.get('skipSnapshot') === '1' || u.searchParams.get('skipSnapshot') === 'true';
          const compactTools = u.searchParams.get('compactTools') === '1' || u.searchParams.get('compactTools') === 'true';
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            'Connection': 'keep-alive',
            'X-Accel-Buffering': 'no',
          });
          res.write('retry: 3000\n\n');
          if (!skipSnapshot) {
            ensureLatestHistoryLoaded(s);
            if (s.engine === 'dsh' && !s.proc) {
              await syncDshSessionFromWebRpc(s, { broadcast: false });
            }
            const rawLimit = u.searchParams.get('limit');
            const snapPayload = u.searchParams.get('full') === '1'
              ? serializeSession(s, { compactTools })
              : serializeSessionWindow(s, rawLimit || DEFAULT_WINDOW_LIMIT, { compactTools });
            res.write('event: snapshot\ndata: ' + JSON.stringify(snapPayload) + '\n\n');
          }
          s.sseClients.add(res);
          if (s.engine === 'dsh') {
            ensureDshSsePoller(s);
            if (skipSnapshot && !s.proc) {
              syncDshSessionFromWebRpc(s, { broadcast: true }).catch(() => {});
            }
          }
          req.on('close', () => {
            s.sseClients.delete(res);
            if (s.sseClients.size === 0) stopDshSsePoller(s.id);
          });
          return true;
        }

        if (action === 'message' && req.method === 'POST') {
          res.__tag = 'ag-api';
          const body = await readJsonBody(req);
          const msg = sendUserMessage(s, body && body.content);
          sendJson(res, 200, { ok: true, message: msg, assistantMessage: s.currentAssistantMsg, session: serializeSessionSummary(s) });
          return true;
        }

        if (action === 'queue') {
          res.__tag = 'ag-api';
          if (!Array.isArray(s.pendingQueue)) s.pendingQueue = [];
          if (!subId && req.method === 'GET') {
            sendJson(res, 200, { ok: true, pendingQueue: serializePendingQueue(s), queuePaused: Boolean(s._queuePaused), session: serializeSessionSummary(s) });
            return true;
          }
          if (!subId && req.method === 'POST') {
            const body = await readJsonBody(req);
            const content = String((body && body.content) || '').trim();
            if (!content) {
              sendJson(res, 400, { error: '消息不能为空' });
              return true;
            }
            if (body && body.sendIfIdle && s.status !== 'running' && s.pendingQueue.length === 0) {
              const msg = sendUserMessage(s, content);
              sendJson(res, 200, { ok: true, queued: false, message: msg, assistantMessage: s.currentAssistantMsg, pendingQueue: serializePendingQueue(s), queuePaused: false, session: serializeSessionSummary(s) });
              return true;
            }
            if (s.pendingQueue.length >= MAX_PENDING_QUEUE) {
              sendJson(res, 400, { error: '待接收队列已满（最多 ' + MAX_PENDING_QUEUE + ' 条）' });
              return true;
            }
            const now = Date.now();
            const item = {
              id: 'q_' + crypto.randomBytes(6).toString('hex'),
              content,
              createdAt: now,
              updatedAt: now,
              editing: false,
            };
            s.pendingQueue.push(item);
            if (s.status === 'running') s._queuePaused = false;
            persistSessions();
            broadcastQueue(s);
            sendJson(res, 200, { ok: true, queued: true, item, pendingQueue: serializePendingQueue(s), queuePaused: Boolean(s._queuePaused), session: serializeSessionSummary(s) });
            return true;
          }
          if (subId && !subAction && (req.method === 'PATCH' || req.method === 'PUT')) {
            const body = await readJsonBody(req);
            const item = s.pendingQueue.find((it) => it && it.id === subId);
            if (!item) {
              sendJson(res, 409, { error: '该待发请求已被 Agent 读取执行或已删除', consumed: true, pendingQueue: serializePendingQueue(s) });
              return true;
            }
            if (body && body.content !== undefined) {
              const nextContent = String(body.content || '').trim();
              if (!nextContent) {
                sendJson(res, 400, { error: '修改内容不能为空' });
                return true;
              }
              item.content = nextContent;
              item.updatedAt = Date.now();
            }
            if (body && typeof body.editing === 'boolean') {
              item.editing = body.editing;
            }
            persistSessions();
            broadcastQueue(s);
            if (body && body.editing === false && s._queueDrainPending && s.status === 'idle' && !s._queuePaused) {
              schedulePendingQueueDrain(s);
            }
            sendJson(res, 200, { ok: true, item: Object.assign({}, item), pendingQueue: serializePendingQueue(s), queuePaused: Boolean(s._queuePaused), session: serializeSessionSummary(s) });
            return true;
          }
          if (subId && !subAction && req.method === 'DELETE') {
            const idx = s.pendingQueue.findIndex((it) => it && it.id === subId);
            if (idx < 0) {
              sendJson(res, 409, { error: '该待发请求已被 Agent 读取执行或已删除', consumed: true, pendingQueue: serializePendingQueue(s) });
              return true;
            }
            s.pendingQueue.splice(idx, 1);
            if (s.pendingQueue.length === 0) {
              s._queuePaused = false;
              s._queueDrainPending = false;
            }
            persistSessions();
            broadcastQueue(s);
            if (s._queueDrainPending && s.status === 'idle' && !s._queuePaused && s.pendingQueue.length > 0) {
              schedulePendingQueueDrain(s);
            }
            sendJson(res, 200, { ok: true, deletedId: subId, pendingQueue: serializePendingQueue(s), queuePaused: Boolean(s._queuePaused), session: serializeSessionSummary(s) });
            return true;
          }
          if (subId && (subAction === 'interrupt' || subAction === 'send') && req.method === 'POST') {
            const idx = s.pendingQueue.findIndex((it) => it && it.id === subId);
            if (idx < 0) {
              sendJson(res, 409, { error: '该待发请求已被 Agent 读取执行或已删除', consumed: true, pendingQueue: serializePendingQueue(s) });
              return true;
            }
            const [item] = s.pendingQueue.splice(idx, 1);
            s._queuePaused = false;
            s._queueDrainPending = false;
            persistSessions();
            broadcastQueue(s);
            const result = await interruptAndSendContent(s, item.content);
            sendJson(res, 200, { ok: true, interrupted: result.interrupted, itemId: subId, message: result.message, assistantMessage: result.assistantMessage, pendingQueue: serializePendingQueue(s), queuePaused: false, session: serializeSessionSummary(s) });
            return true;
          }
          sendJson(res, 405, { error: '不支持的请求方法' });
          return true;
        }

        if (action === 'cancel' && req.method === 'POST') {
          res.__tag = 'ag-api';
          s._userCanceled = true;
          s._queueDrainPending = false;
          if (Array.isArray(s.pendingQueue) && s.pendingQueue.length > 0) {
            s._queuePaused = true;
          }
          const canceledRetry = cancelPendingAutoRetry(s, true);
          releaseProcess(s, true);
          if (s.engine === 'dsh' && !s.proc && s.conversationId && shouldUseDshWebRpc()) {
            dshWebClient.cancelSession(s.conversationId).catch(() => {});
          }
          s.status = 'idle';
          let canceledMsg = null;
          if (s.currentAssistantMsg) {
            canceledMsg = s.currentAssistantMsg;
            canceledMsg.status = 'CANCELED';
            if (Array.isArray(canceledMsg.tools) && canceledMsg.tools.length) {
              canceledMsg.tools = canceledMsg.tools.map((t) => {
                if (!t || typeof t !== 'object') return t;
                const st = String(t.state || '').toUpperCase();
                if (!t.error && st && st !== 'DONE' && st !== 'INTERRUPTED' && st !== 'CANCELED') {
                  return Object.assign({}, t, { state: 'CANCELED' });
                }
                return t;
              });
            }
            s.currentAssistantMsg = null;
          }
          let retryCancelNotice = null;
          if (canceledRetry) {
            retryCancelNotice = {
              id: 'm_' + crypto.randomBytes(6).toString('hex'),
              role: 'system',
              text: '⏹ 已手动取消待执行的自动重试。',
              ts: Date.now(),
            };
            appendMessage(s, retryCancelNotice);
          }
          broadcast(s, 'status', { status: 'idle', processActive: false, canceled: true, assistantMessage: canceledMsg, message: retryCancelNotice, session: serializeSessionSummary(s) });
          if (Array.isArray(s.pendingQueue) && s.pendingQueue.length > 0) {
            broadcastQueue(s);
          }
          persistSessions();
          sendJson(res, 200, { ok: true, canceledRetry, assistantMessage: canceledMsg, session: serializeSessionSummary(s) });
          return true;
        }

        if (action === 'interrupt-send' && req.method === 'POST') {
          res.__tag = 'ag-api';
          const body = await readJsonBody(req);
          const content = String((body && body.content) || '').trim();
          if (!content) {
            sendJson(res, 400, { error: '插话内容不能为空' });
            return true;
          }
          const result = await interruptAndSendContent(s, content);
          sendJson(res, 200, { ok: true, interrupted: result.interrupted, message: result.message, assistantMessage: result.assistantMessage, session: serializeSessionSummary(s) });
          return true;
        }

        if (action === 'upload-image' && req.method === 'POST') {
          res.__tag = 'ag-api';
          const body = await readJsonBody(req, 15 * 1024 * 1024);
          let rawB64 = String((body && (body.dataBase64 || body.dataUrl)) || '').trim();
          let mimeType = String((body && body.mimeType) || '').trim().toLowerCase();
          const dataUrlMatch = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(rawB64);
          if (dataUrlMatch) {
            mimeType = mimeType || dataUrlMatch[1].toLowerCase();
            rawB64 = dataUrlMatch[2];
          }
          const ext = UPLOAD_IMAGE_EXT_BY_MIME[mimeType];
          if (!ext) {
            sendJson(res, 400, { error: '仅支持 PNG / JPG / WebP / GIF 图片格式' });
            return true;
          }
          const buf = Buffer.from(rawB64, 'base64');
          if (!buf.length || buf.length > MAX_UPLOAD_IMAGE_BYTES) {
            sendJson(res, 400, { error: '图片为空或超过 10MB 限制' });
            return true;
          }
          const baseRoot = s.cwd && fs.existsSync(s.cwd) ? s.cwd : ROOT_DIR;
          const uploadDir = path.join(baseRoot, 'tmp', 'web-uploads');
          fs.mkdirSync(uploadDir, { recursive: true });
          const now = new Date();
          const pad = (n) => (n < 10 ? '0' + n : String(n));
          const stamp = '' + now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) + '_' + pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds());
          const fileName = 'img_' + stamp + '_' + crypto.randomBytes(3).toString('hex') + ext;
          const absPath = path.join(uploadDir, fileName);
          fs.writeFileSync(absPath, buf);
          const relPath = 'tmp/web-uploads/' + fileName;
          const rawUrl = '/ag/api/sessions/' + encodeURIComponent(s.id) + '/files/raw?root=0&path=' + encodeURIComponent(relPath);
          sendJson(res, 200, {
            ok: true,
            name: String((body && body.name) || fileName).slice(0, 80),
            fileName,
            absPath,
            relPath,
            rawUrl,
            size: buf.length,
          });
          return true;
        }

        if (action === 'release' && req.method === 'POST') {
          res.__tag = 'ag-api';
          await releaseProcess(s, false);
          broadcast(s, 'status', { status: s.status, processActive: false, released: true, session: serializeSessionSummary(s) });
          sendJson(res, 200, { ok: true, session: serializeSessionSummary(s) });
          return true;
        }

        if (action === 'sync-desktop' && req.method === 'POST') {
          res.__tag = 'ag-api';
          if (s.status === 'running') {
            sendJson(res, 409, { error: '当前回合执行中，完成后再同步桌面端进度' });
            return true;
          }
          if (!s.conversationId || !UUID_RE.test(s.conversationId)) {
            sendJson(res, 400, { error: '当前会话尚未关联桌面端会话 ID' });
            return true;
          }
          await releaseProcess(s, false);
          importDesktopConversationToCli(s.conversationId, true);
          hydrateSessionFromTranscript(s, 'app-only');
          s.updatedAt = Date.now();
          persistSessions();
          broadcast(s, 'snapshot', serializeSessionWindow(s, DEFAULT_WINDOW_LIMIT));
          sendJson(res, 200, { ok: true, session: serializeSessionWindow(s, DEFAULT_WINDOW_LIMIT) });
          return true;
        }

        if (action === 'sync-doc' && req.method === 'GET') {
          res.__tag = 'ag-api';
          const syncFile = getSyncFileForSession(s);
          if (!syncFile) {
            sendJson(res, 200, { exists: false, path: '', name: '', content: '', desktopPrompt: '' });
            return true;
          }
          let exists = false;
          let content = '';
          let updatedAt = '';
          try {
            if (fs.existsSync(syncFile)) {
              exists = true;
              const st = fs.statSync(syncFile);
              updatedAt = formatLocalTime(st.mtimeMs);
              content = fs.readFileSync(syncFile, 'utf8');
            }
          } catch (e) {
            throw new Error('读取同步文档失败：' + e.message);
          }
          sendJson(res, 200, {
            exists,
            path: syncFile,
            name: path.basename(syncFile),
            displayPath: formatSyncDocDisplayPath(syncFile),
            updatedAt,
            content,
            desktopPrompt: buildDesktopResumePrompt(syncFile),
          });
          return true;
        }

        if (action === 'handoff' && req.method === 'POST') {
          res.__tag = 'ag-api';
          const body = await readJsonBody(req);
          const syncFile = getSyncFileForSession(s);
          if (!syncFile) {
            sendJson(res, 400, { error: '当前项目未在 config.json 配置 sync_file（记忆同步文档）' });
            return true;
          }
          const hMode = body && body.mode === 'agent' ? 'agent' : 'quick';
          const note = body && typeof body.note === 'string' ? body.note.trim() : '';
          const desktopPrompt = buildDesktopResumePrompt(syncFile);

          if (hMode === 'quick') {
            const block = buildHandoffMarkdown(s, note);
            atomicStore.atomicUpdateFileSync(syncFile, (existing) => {
              let prefix = '';
              if (existing && existing.length > 0) {
                prefix = existing.endsWith('\n\n') ? '' : (existing.endsWith('\n') ? '\n' : '\n\n');
              }
              return (existing || '') + prefix + block;
            });
            const sysMsg = {
              id: 'm_' + crypto.randomBytes(6).toString('hex'),
              role: 'system',
              text: '已将近期对话交接摘要直写到文件记忆：' + path.basename(syncFile),
              ts: Date.now(),
            };
            appendMessage(s, sysMsg);
            broadcast(s, 'status', { status: s.status, processActive: s.processActive, message: sysMsg, session: serializeSessionSummary(s) });
            persistSessions();
            sendJson(res, 200, {
              ok: true,
              mode: 'quick',
              syncFile,
              name: path.basename(syncFile),
              appendedChars: block.length,
              desktopPrompt,
            });
            return true;
          }

          // agent 模式：让当前 Agent 按文档原格式整理并写回记忆同步文件
          const agentPrompt = [
            '请执行「文件记忆交接」任务，把本会话中最新完成的进展、结论、文件改动、git 提交与下一步建议整理后，更新写入项目同步状态文档：',
            '`' + syncFile + '`',
            '',
            '要求：',
            '1. 先读取该文档现有内容，严格保留原有历史章节与排版风格，在合适位置补充/更新最新进度（不要覆盖或删除旧里程碑）。',
            note ? ('2. 人类补充备注：' + note) : '2. 重点提炼本轮远程对话中新增的事实、决策与待办。',
            '3. 写完后简短回复更新了哪些要点，便于桌面端 Antigravity 接手。',
          ].join('\n');
          const msg = sendUserMessage(s, agentPrompt);
          sendJson(res, 200, {
            ok: true,
            mode: 'agent',
            syncFile,
            name: path.basename(syncFile),
            message: msg,
            desktopPrompt,
            session: serializeSessionSummary(s),
          });
          return true;
        }

        if (action === 'dsh-permission' && req.method === 'POST') {
          res.__tag = 'ag-api';
          const body = await readJsonBody(req);
          if (s.engine !== 'dsh') {
            sendJson(res, 400, { error: '当前会话不是 DSH 引擎会话' });
            return true;
          }
          const reqMode = String((body && (body.mode || body.preset)) || 'bypass').trim();
          const preset = dshWebClient.mapAgModeToDshPermissionPreset(reqMode);
          if (!preset) {
            sendJson(res, 400, { error: '不支持的权限档位：' + reqMode });
            return true;
          }
          const agMode = preset === 'danger-full-access' ? 'bypass' : (preset === 'read-only' ? 'plan' : 'auto');
          s.mode = agMode;
          let applied = false;
          if (s.conversationId && shouldUseDshWebRpc() && typeof dshWebClient.setPermissionPreset === 'function') {
            await dshWebClient.setPermissionPreset(s.conversationId, preset);
            applied = true;
          }
          writeSessionProfile(s, { ui: { model: s.model, effort: s.effort, mode: s.mode } });
          persistSessions();
          broadcast(s, 'status', { status: s.status, processActive: s.processActive, session: serializeSessionSummary(s) });
          sendJson(res, 200, { ok: true, applied, preset, mode: s.mode, session: serializeSessionSummary(s) });
          return true;
        }

        if (action === 'harness' && req.method === 'POST') {
          res.__tag = 'ag-api';
          const body = await readJsonBody(req);
          const switched = switchSessionHarness(s, body && body.engine);
          sendJson(res, 200, Object.assign({ ok: true }, switched));
          return true;
        }

        if (action === 'settings' && req.method === 'POST') {
          res.__tag = 'ag-api';
          const body = await readJsonBody(req);
          if (s.status === 'running') {
            sendJson(res, 409, { error: '当前回合执行中，完成后再切换模型或模式' });
            return true;
          }
          let harnessSwitched = null;
          if (typeof body.engine === 'string' && body.engine.trim()) {
            const normEng = harnessRegistry.normalizeHarnessId(body.engine, '');
            if (normEng && normEng !== (s.engine || 'agy')) {
              harnessSwitched = switchSessionHarness(s, normEng);
            }
          }
          let needRestart = false;
          if (typeof body.model === 'string' && body.model.trim() !== s.model) {
            s.model = body.model.trim();
            needRestart = true;
          }
          if (typeof body.mode === 'string' && ALLOWED_MODES.has(body.mode) && body.mode !== s.mode) {
            s.mode = body.mode;
            needRestart = true;
          }
          if (typeof body.effort === 'string' && ALLOWED_EFFORTS.has(body.effort.trim()) && body.effort.trim() !== s.effort) {
            s.effort = body.effort.trim();
            needRestart = true;
          }
          if (typeof body.title === 'string' && body.title.trim()) {
            s.title = body.title.trim().slice(0, 60);
          }
          if (needRestart && s.processActive) {
            releaseProcess(s, false);
          }
          if (s.engine === 'dsh' && s.conversationId && shouldUseDshWebRpc()) {
            if (s.model && typeof dshWebClient.selectModel === 'function') {
              dshWebClient.selectModel(s.conversationId, s.model, s.effort || '').catch((err) => {
                log('[dsh-web] settings selectModel non-fatal error [' + s.id + ']: ' + (err && err.message));
              });
            }
            if (typeof body.mode === 'string' && ALLOWED_MODES.has(body.mode) && typeof dshWebClient.setPermissionPreset === 'function') {
              dshWebClient.setPermissionPreset(s.conversationId, s.mode).catch((err) => {
                log('[dsh-web] settings setPermissionPreset non-fatal error [' + s.id + ']: ' + (err && err.message));
              });
            }
          }
          writeSessionProfile(s, { ui: { model: s.model, effort: s.effort, mode: s.mode } });
          persistSessions();
          broadcast(s, 'status', { status: s.status, processActive: s.processActive, session: serializeSessionSummary(s) });
          sendJson(res, 200, {
            ok: true,
            switchedHarness: Boolean(harnessSwitched && harnessSwitched.changed),
            message: harnessSwitched ? harnessSwitched.message : null,
            session: serializeSessionSummary(s),
          });
          return true;
        }
      }

      sendJson(res, 404, { error: '未知接口：' + p });
      return true;
    } catch (err) {
      log('[ag] request error ' + p + ': ' + (err && err.message));
      const code = (err && Number(err.statusCode)) || 400;
      const payload = { error: (err && err.message) || '请求失败' };
      if (err && err.code) payload.code = err.code;
      if (err && err.currentMtimeMs) payload.currentMtimeMs = err.currentMtimeMs;
      sendJson(res, code, payload);
      return true;
    }
  }

  function shutdown() {
    agyAccount.shutdown();
    idleInboxWatcher.shutdown();
    autoDriver.shutdown();
    for (const t of upwardWakeTimers) {
      clearTimeout(t);
    }
    upwardWakeTimers.clear();
    for (const slot of projectDriverSlots.values()) {
      try { slot.shutdown(); } catch (e) {}
    }
    projectDriverSlots.clear();
    if (subprojectCmdTimer) clearInterval(subprojectCmdTimer);
    memoryArchiver.shutdown();
    clearInterval(heartbeatTimer);
    if (reloadTimer) clearInterval(reloadTimer);
    if (reloadSettleTimer) clearTimeout(reloadSettleTimer);
    for (const timer of dshSsePollers.values()) {
      clearInterval(timer);
    }
    dshSsePollers.clear();
    for (const s of sessions.values()) {
      cancelPendingAutoRetry(s, true);
      releaseProcess(s, false);
    }
    persistSessions(true);
    persistReadState(true);
  }

  return {
    handleRequest,
    shutdown,
    _internal: {
      sessions,
      autoDriver,
      getDriverSlot,
      listAllDriverSlots,
      discoverFederatedStudios,
      idleInboxWatcher,
      flowLogger,
      agyAccount,
      handleCoreDriverStop,
      handleSubprojectDriverStop,
      readSessionProfile,
      writeSessionProfile,
      getSessionProfileKey,
      sessionProfilesDir,
      getReadStatePayload,
      getPendingReloadState,
      getReloadBusyInfo,
      checkGracefulReloadFlag,
      acknowledgeConversationRead,
      memoryArchiver,
      cliDataDir,
      desktopDataDir,
      getExtraDirs,
      handleStreamEvent,
      createSession,
      sendUserMessage,
      listDesktopConversations,
      listCliDiskConversations,
      findBestConversationForProject,
      importDesktopConversationToCli,
      loadTranscriptMessages,
      buildAgyArgs,
      buildHandoffMarkdown,
      buildDesktopResumePrompt,
      parseModelsOutput,
      parseConversationsOutput,
      harnessRegistry,
      openAiCompatClient,
    },
  };
}

module.exports = {
  createAntigravityAdapter,
  parseModelsOutput,
  parseConversationsOutput,
  parsePbtxtTitle,
  parsePbtxtTags,
  extractUserPromptText,
  parseTranscriptJsonl,
  extractLinesByIndexFromFile,
  collectTruncatedContentLineIndices,
  matchProjectForText,
  sliceSessionMessages,
  searchSessionMessages,
  buildSessionOutline,
  sanitizePersistedMessages,
  formatDurationLabel,
  formatTokenLabel,
  resolveTurnDurationSeconds,
  computeTurnUsage,
  buildSlashCommandReply,
  sanitizeSessionProfileKey,
  normalizeSessionScrollAnchor,
  normalizeSessionProfile,
  mergeSessionProfilePatch,
  buildAgyArgs,
  buildCleanAgyEnv,
};
