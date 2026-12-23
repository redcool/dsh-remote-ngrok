'use strict';

const fs = require('fs');
const { safeJsonClone } = require('./http-utils');

const DEFAULT_HISTORY_LIMIT = 400;
const DEFAULT_WINDOW_LIMIT = 30;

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


module.exports = {
  DEFAULT_HISTORY_LIMIT,
  DEFAULT_WINDOW_LIMIT,
  TRUNCATED_PLACEHOLDER_RE,
  parseModelsOutput,
  parseConversationsOutput,
  parsePbtxtTitle,
  parsePbtxtTags,
  extractUserPromptText,
  extractLinesByIndexFromFile,
  lookupFullTranscriptLine,
  collectTruncatedContentLineIndices,
  parseTranscriptJsonl,
  textMatchesKey,
  matchProjectForText,
  sliceSessionMessages,
  buildSearchSnippet,
  countOccurrences,
  searchSessionMessages,
  cleanOutlineSnippet,
  computeSessionContextStats,
  buildSessionOutline,
  formatDurationLabel,
  formatTokenLabel,
  resolveTurnDurationSeconds,
  computeTurnUsage,
  buildSlashCommandReply,
  sanitizePersistedMessages,
};
