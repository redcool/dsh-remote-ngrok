'use strict';

/**
 * DSH Headless 引擎适配器（供 Web AG / 工单总线 / auto-driver 统一驱动 DSH 会话开工）
 *
 * 原则：
 * - 不在 Web AG 里覆写 DSH 模型；自动从 <DSH_HOME>/profiles/web/cordis.patch.yml 提取纯模型、
 *   默认模型（如 litellm-funplus / dashscope/deepseek-v4.1-flash-1214）与有效 MCP 配置，
 *   剔除依赖 webServer 的前端插件并重新启用 DSH 原生 credentials 服务，生成无冲突的 headless patch。
 * - 自动扫描 <DSH_HOME>/sessions 下的真实 DSH 会话（解压多帧 session.v4.jsonl.zstd，取最新标题与原始 cwd），
 *   按角色名（如 Dev_FeiTuCart）优先绑定并接管用户在 DSH 中已配置好的会话；缺失席位按需自动新建。
 * - 使用官方 `dsh --profile headless --json` 协议，经 stdin (`-`) 传入任意长度工单指令，
 *   并将 NDJSON 输出实时映射为 antigravity.js 标准的 init / step_update / result 事件。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const dshWebClientMod = require('./dsh-web-client');

const DSH_SESSION_ID_RE = /^session-[a-zA-Z0-9_-]{6,80}$/;
const ZSTD_MAGIC = Buffer.from([0x28, 0xB5, 0x2F, 0xFD]);
const DEFAULT_HEADLESS_PATCH_OUT = path.resolve(__dirname, '..', 'tmp', 'dsh-headless.patch.yml');

const dshFileMetaCache = new Map(); // filePath -> { mtimeMs, size, meta }

function resolveDshHome(opts) {
  const o = opts || {};
  const explicit = String(o.dshHome || process.env.DSH_HOME || '').trim();
  if (explicit) return path.resolve(explicit);
  return path.join(os.homedir(), '.dsh');
}

function resolveDshWebPatchFile(opts) {
  const o = opts || {};
  if (o.webPatchFile) {
    const p = path.resolve(String(o.webPatchFile));
    return fs.existsSync(p) ? p : '';
  }
  const dshHome = resolveDshHome(o);
  const candidate = path.join(dshHome, 'profiles', 'web', 'cordis.patch.yml');
  return fs.existsSync(candidate) ? candidate : '';
}

function splitTopLevelYamlArrayBlocks(yamlText) {
  const lines = String(yamlText || '').split(/\r?\n/);
  const blocks = [];
  let cur = [];
  for (const ln of lines) {
    if (/^- /.test(ln)) {
      if (cur.length) blocks.push(cur.join('\n'));
      cur = [ln];
    } else if (cur.length) {
      cur.push(ln);
    }
  }
  if (cur.length) blocks.push(cur.join('\n'));
  return blocks;
}

function extractLocalScriptArgFromBlock(block) {
  const m = /(?:args:\s*\[[^\]]*['"]([^'"]+\.(?:mjs|cjs|js|py))['"]|^\s*-\s*['"]?([^\r\n'"]+\.(?:mjs|cjs|js|py))['"]?\s*$)/im.exec(block);
  if (!m) return '';
  return String(m[1] || m[2] || '').trim();
}

function buildSanitizedHeadlessPatchYaml(webPatchText, globalPatchText, existsFn) {
  const exists = typeof existsFn === 'function' ? existsFn : fs.existsSync;
  const webBlocks = splitTopLevelYamlArrayBlocks(webPatchText);
  if (!webBlocks.length) return '';

  const kept = [
    '# Auto-generated headless-safe DSH patch (model/provider/MCP inherited from web profile; credentials enabled)',
    '- id: credentials\n  disabled: false',
  ];

  if (globalPatchText) {
    const gBlocks = splitTopLevelYamlArrayBlocks(globalPatchText);
    for (const gb of gBlocks) {
      // headless profile 不含 @deepseek-ai/dsh-hooks-claude-code，禁用避免启动告警
      if (/\bid:\s*hooks-claude-code\b/.test(gb)) {
        kept.push('- id: hooks-claude-code\n  disabled: true');
        continue;
      }
      // 禁用全局 patch 中本地脚本已缺失的 MCP 插件（如缺失的 rea-mcp），防止 headless 直接退出
      if (/@deepseek-ai\/dsh-mcp-client/.test(gb)) {
        const idMatch = /\bid:\s*([A-Za-z0-9_-]+)/.exec(gb);
        const scriptArg = extractLocalScriptArgFromBlock(gb);
        if (idMatch && scriptArg && /^[A-Za-z]:[\\/]|\//.test(scriptArg)) {
          try {
            if (!exists(scriptArg)) {
              kept.push('- id: ' + idMatch[1] + '\n  disabled: true');
            }
          } catch (e) {}
        }
      }
    }
  }

  for (const b of webBlocks) {
    if (/^- id:\s*(?:llm-pi-ai|agent-default-model|llm-deepseek)\b/m.test(b)) {
      kept.push(b);
      continue;
    }
    if (/^- insert:/m.test(b) && /@deepseek-ai\/dsh-mcp-client/.test(b)) {
      const scriptArg = extractLocalScriptArgFromBlock(b);
      if (scriptArg && /^[A-Za-z]:[\\/]|\//.test(scriptArg)) {
        try {
          if (!exists(scriptArg)) continue;
        } catch (e) {}
      }
      kept.push(b);
    }
  }

  return kept.join('\n\n') + '\n';
}

function resolveDshHeadlessPatchFile(opts) {
  const o = opts || {};
  const webPatch = resolveDshWebPatchFile(o);
  if (!webPatch) return '';
  let webText = '';
  try { webText = fs.readFileSync(webPatch, 'utf8'); } catch (e) { return webPatch; }
  // 极简测试桩文件（无 YAML 列表项）直接原样透传
  if (!/^- /m.test(webText)) return webPatch;

  let globalText = '';
  try {
    const globalPath = path.join(resolveDshHome(o), 'cordis.patch.yml');
    if (fs.existsSync(globalPath)) globalText = fs.readFileSync(globalPath, 'utf8');
  } catch (e) {}

  const sanitized = buildSanitizedHeadlessPatchYaml(webText, globalText);
  if (!sanitized) return webPatch;

  const outFile = o.headlessPatchOutputFile
    ? path.resolve(String(o.headlessPatchOutputFile))
    : DEFAULT_HEADLESS_PATCH_OUT;
  try {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    let prev = '';
    try { if (fs.existsSync(outFile)) prev = fs.readFileSync(outFile, 'utf8'); } catch (e) {}
    if (prev !== sanitized) {
      const tmp = outFile + '.tmp.' + process.pid;
      fs.writeFileSync(tmp, sanitized, 'utf8');
      fs.renameSync(tmp, outFile);
    }
    return outFile;
  } catch (e) {
    return webPatch;
  }
}

function decompressMultiFrameZstd(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4 || typeof zlib.zstdDecompressSync !== 'function') {
    return '';
  }
  const chunks = [];
  let pos = 0;
  while (pos < buf.length) {
    if (pos + 4 > buf.length) break;
    const isMagic = buf[pos] === 0x28 && buf[pos + 1] === 0xB5 && buf[pos + 2] === 0x2F && buf[pos + 3] === 0xFD;
    if (!isMagic) break;
    const next = buf.indexOf(ZSTD_MAGIC, pos + 4);
    const slice = next >= 0 ? buf.subarray(pos, next) : buf.subarray(pos);
    try {
      chunks.push(zlib.zstdDecompressSync(slice).toString('utf8'));
    } catch (e) {
      break;
    }
    if (next < 0) break;
    pos = next;
  }
  return chunks.join('');
}

function readDshSessionFileText(filePath) {
  try {
    const raw = fs.readFileSync(filePath);
    if (filePath.endsWith('.zstd')) {
      return decompressMultiFrameZstd(raw);
    }
    return raw.toString('utf8');
  } catch (e) {
    return '';
  }
}

function parseDshSessionMeta(filePath, st) {
  const txt = readDshSessionFileText(filePath);
  if (!txt) return null;
  const lines = txt.split(/\r?\n/);
  let id = '';
  let cwd = '';
  let createdAt = 0;
  let agentPreset = '';
  let delegationDepth = 0;
  let title = '';
  let titleSource = '';
  let messageCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i].trim();
    if (!ln) continue;
    let o;
    try { o = JSON.parse(ln); } catch (e) { continue; }
    if (!o || typeof o !== 'object') continue;
    if (o.type === 'session') {
      if (!id && typeof o.id === 'string') id = o.id.trim();
      if (!cwd && typeof o.cwd === 'string') cwd = o.cwd.trim();
      if (!createdAt && Number(o.createdAt)) createdAt = Number(o.createdAt);
      if (typeof o.agentPreset === 'string') agentPreset = o.agentPreset.trim();
      if (typeof o.delegationDepth === 'number') delegationDepth = o.delegationDepth;
    } else if (o.type === 'agent-preset/selected' && o.data && typeof o.data.preset === 'string') {
      agentPreset = o.data.preset.trim();
    } else if (o.type === 'session/title') {
      const t = (o.data && typeof o.data.title === 'string') ? o.data.title.trim() : (typeof o.title === 'string' ? o.title.trim() : '');
      if (t) {
        title = t;
        titleSource = (o.data && o.data.source && o.data.source.kind) ? String(o.data.source.kind) : '';
      }
    } else if (o.type === 'user/message' || o.type === 'assistant/message') {
      messageCount++;
    }
  }

  if (!id || !DSH_SESSION_ID_RE.test(id)) return null;
  const adoptable = Boolean(cwd && delegationDepth === 0 && (!agentPreset || agentPreset === 'standard'));
  return {
    id,
    cwd,
    title: title || id,
    titleSource,
    createdAt: createdAt || Math.floor((st && st.birthtimeMs) || 0),
    modifiedMs: Math.floor((st && st.mtimeMs) || 0),
    agentPreset: agentPreset || 'standard',
    adoptable,
    messageCount,
    filePath,
  };
}

function loadDshWorkspaceSessionIdSet(opts) {
  const dshHome = resolveDshHome(opts);
  const wsFile = path.join(dshHome, 'storages', 'workspace.json');
  try {
    if (!fs.existsSync(wsFile)) return null;
    const raw = JSON.parse(fs.readFileSync(wsFile, 'utf8'));
    const workspaces = raw && raw.tables && raw.tables.workspaces;
    if (!workspaces || typeof workspaces !== 'object') return null;
    const archivedSet = new Set();
    if (raw.global && Array.isArray(raw.global.archivedSessionIds)) {
      for (const aid of raw.global.archivedSessionIds) {
        if (typeof aid === 'string' && aid.trim()) archivedSet.add(aid.trim());
      }
    }
    const set = new Set();
    for (const k of Object.keys(workspaces)) {
      const ws = workspaces[k];
      if (!ws || !Array.isArray(ws.sessionIds)) continue;
      for (const sid of ws.sessionIds) {
        const clean = typeof sid === 'string' ? sid.trim() : '';
        if (clean && !archivedSet.has(clean)) set.add(clean);
      }
    }
    return set;
  } catch (e) {
    return null;
  }
}

function listDshDiskSessions(opts) {
  const o = opts || {};
  const dshHome = resolveDshHome(o);
  const sessionsRoot = path.join(dshHome, 'sessions');
  const results = [];
  if (!fs.existsSync(sessionsRoot)) return results;
  const wsSessionSet = loadDshWorkspaceSessionIdSet(o);

  let wsDirs = [];
  try { wsDirs = fs.readdirSync(sessionsRoot); } catch (e) { return results; }

  for (const wsName of wsDirs) {
    const wsPath = path.join(sessionsRoot, wsName);
    let sessDirs = [];
    try {
      if (!fs.statSync(wsPath).isDirectory()) continue;
      sessDirs = fs.readdirSync(wsPath);
    } catch (e) { continue; }

    for (const sName of sessDirs) {
      if (!DSH_SESSION_ID_RE.test(sName)) continue;
      const sDir = path.join(wsPath, sName);
      let filePath = path.join(sDir, 'session.v4.jsonl.zstd');
      if (!fs.existsSync(filePath)) {
        filePath = path.join(sDir, 'session.v4.jsonl');
        if (!fs.existsSync(filePath)) continue;
      }
      let st;
      try { st = fs.statSync(filePath); } catch (e) { continue; }
      const cached = dshFileMetaCache.get(filePath);
      if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
        if (cached.meta) {
          results.push(Object.assign({}, cached.meta, { inWorkspace: wsSessionSet ? wsSessionSet.has(cached.meta.id) : true }));
        }
        continue;
      }
      const meta = parseDshSessionMeta(filePath, st);
      dshFileMetaCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, meta });
      if (meta) {
        results.push(Object.assign({}, meta, { inWorkspace: wsSessionSet ? wsSessionSet.has(meta.id) : true }));
      }
    }
  }

  results.sort((a, b) => (b.modifiedMs || 0) - (a.modifiedMs || 0));
  return results;
}

function matchDshSessionForRole(roleId, roleLabel, dshSessions, legacyProjectId) {
  const rid = String(roleId || '').trim().toLowerCase();
  if (!rid || !Array.isArray(dshSessions) || !dshSessions.length) return null;
  const labelLow = String(roleLabel || '').trim().toLowerCase();
  const legacyLow = String(legacyProjectId || '').trim().toLowerCase();
  const idToken = '_' + rid + '_';
  const roleTag = 'ft-role:' + rid;
  // 优先匹配已挂载到 DSH Web 工作区的可见会话，避免被不可见的旧 headless 孤儿会话抢占
  const adoptableList = dshSessions
    .filter((x) => x && x.adoptable)
    .slice()
    .sort((a, b) => (b.inWorkspace === false ? 0 : 1) - (a.inWorkspace === false ? 0 : 1));

  // 优先级 1：标题精确等于 roleId（如用户手动重命名为 Dev_FeiTuCart）或 _roleId_
  for (const s of adoptableList) {
    const tLow = String(s.title || '').trim().toLowerCase();
    if (tLow === rid || tLow === idToken) {
      return Object.assign({}, s, { exactRoleMatch: true });
    }
  }
  // 优先级 2：标题包含 _roleId_ / ft-role:roleId / 精确匹配角色中文标签
  for (const s of adoptableList) {
    const tLow = String(s.title || '').trim().toLowerCase();
    if (tLow.indexOf(idToken) >= 0 || tLow.indexOf(roleTag) >= 0 || (labelLow && tLow === labelLow)) {
      return Object.assign({}, s, { exactRoleMatch: true });
    }
  }
  // 优先级 3：旧项目名精确匹配（如 Dev_FeiTuCart 兼容标题仅写 FeiTuCart 的旧会话）
  if (legacyLow) {
    for (const s of adoptableList) {
      const tLow = String(s.title || '').trim().toLowerCase();
      if (tLow === legacyLow) {
        return Object.assign({}, s, { exactRoleMatch: false });
      }
    }
  }
  return null;
}

function extractDshContentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') {
      const trimmed = block.text.trim();
      if (!trimmed || trimmed.startsWith('<system-reminder>')) continue;
      parts.push(block.text);
    }
  }
  return parts.join('\n').trim();
}

function getDshSessionFingerprint(opts, sessionId) {
  const sid = String(sessionId || '').trim();
  if (!sid || !DSH_SESSION_ID_RE.test(sid)) return '';
  const list = listDshDiskSessions(opts);
  const found = list.find((x) => x && x.id === sid);
  if (!found || !found.filePath) return '';
  try {
    const st = fs.statSync(found.filePath);
    return sid + ':' + Math.floor(st.mtimeMs) + ':' + st.size;
  } catch (e) {
    return sid + ':' + (found.modifiedMs || 0);
  }
}

function loadDshSessionHistoryRich(opts, sessionId, maxMessages) {
  const sid = String(sessionId || '').trim();
  if (!sid || !DSH_SESSION_ID_RE.test(sid)) return { messages: [], fingerprint: '', modifiedMs: 0 };
  const list = listDshDiskSessions(opts);
  const found = list.find((x) => x && x.id === sid);
  if (!found || !found.filePath) return { messages: [], fingerprint: '', modifiedMs: 0 };
  let fp = sid + ':' + (found.modifiedMs || 0);
  let modMs = found.modifiedMs || 0;
  try {
    const st = fs.statSync(found.filePath);
    modMs = Math.floor(st.mtimeMs);
    fp = sid + ':' + modMs + ':' + st.size;
  } catch (e) {}
  const txt = readDshSessionFileText(found.filePath);
  if (!txt) return { messages: [], fingerprint: fp, modifiedMs: modMs };
  const events = [];
  const lines = txt.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i].trim();
    if (!ln) continue;
    try {
      const o = JSON.parse(ln);
      if (o && typeof o === 'object') events.push(o);
    } catch (e) {}
  }
  const messages = dshWebClientMod.convertDshEventsToAgMessages(events, {
    running: false,
    maxMessages: Math.max(10, Math.min(200, Number(maxMessages) || 80)),
  });
  return { messages, fingerprint: fp, modifiedMs: modMs };
}

function loadDshSessionHistory(opts, sessionId, maxMessages) {
  return loadDshSessionHistoryRich(opts, sessionId, maxMessages).messages;
}

function resolveNodeBinJsFromWrapper(wrapperPath) {
  if (!wrapperPath) return '';
  try {
    const dir = path.dirname(path.resolve(wrapperPath));
    const direct = path.resolve(dir, '..', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
    if (fs.existsSync(direct)) return direct;
  } catch (e) {}
  return '';
}

function findDshInPath(envPath) {
  const rawPath = String(envPath || process.env.PATH || process.env.Path || '');
  const dirs = rawPath.split(path.delimiter).map((s) => s.trim()).filter(Boolean);
  const names = process.platform === 'win32'
    ? ['dsh.cmd', 'dsh.ps1', 'dsh.exe', 'dsh']
    : ['dsh'];
  for (const dir of dirs) {
    for (const nm of names) {
      const full = path.join(dir, nm);
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
      } catch (e) {}
    }
  }
  return '';
}

function resolveDshLaunchSpec(opts) {
  const o = opts || {};
  const explicit = String(o.dshBin || process.env.DSH_BIN || '').trim();
  if (explicit) {
    if (explicit.toLowerCase().endsWith('.js')) {
      return { command: process.execPath, prefixArgs: [explicit], resolvedPath: explicit };
    }
    const binJs = resolveNodeBinJsFromWrapper(explicit);
    if (binJs) {
      return { command: process.execPath, prefixArgs: [binJs], resolvedPath: binJs };
    }
    return { command: explicit, prefixArgs: [], resolvedPath: explicit };
  }
  const found = findDshInPath(o.envPath);
  if (!found) return null;
  const binJs = resolveNodeBinJsFromWrapper(found);
  if (binJs) {
    return { command: process.execPath, prefixArgs: [binJs], resolvedPath: binJs };
  }
  return { command: found, prefixArgs: [], resolvedPath: found };
}

function buildDshHeadlessArgs(opts) {
  const o = opts || {};
  const args = ['--profile', 'headless'];
  if (o.webPatchFile) {
    args.push('--patch', String(o.webPatchFile));
  }
  args.push('--json');
  const approval = o.approvalPolicy === 'ask' ? 'ask' : 'never';
  args.push('--approval-policy', approval);
  const perm = String(o.permissionMode || 'workspace-write').trim();
  if (perm) {
    args.push('--permission-mode', perm);
  }
  if (Array.isArray(o.addDirs)) {
    const cwdNorm = o.cwd ? path.resolve(String(o.cwd)).toLowerCase() : '';
    const seen = new Set();
    for (const d of o.addDirs) {
      if (!d) continue;
      const resolved = path.resolve(String(d));
      const low = resolved.toLowerCase();
      if (low === cwdNorm || seen.has(low)) continue;
      seen.add(low);
      args.push('--add-dir', resolved);
    }
  }
  const sid = String(o.sessionId || '').trim();
  if (sid && DSH_SESSION_ID_RE.test(sid)) {
    args.push('--session-id', sid);
  }
  // 使用 `-` 从 stdin 读入任务文本，规避 Windows 命令行长度与引号转义问题
  args.push('-');
  return args;
}

function createDshTurnMapperState() {
  return {
    sessionId: '',
    nextStepIndex: 1,
    callIdToStep: new Map(),
    callIdToName: new Map(),
    callIdToInput: new Map(),
    emittedTextChunks: 0,
    lastEmittedText: '',
    usage: {
      input_tokens: 0,
      output_tokens: 0,
      cache_read_tokens: 0,
      total_tokens: 0,
    },
    hasUsage: false,
    finished: false,
  };
}

function mapDshEventToAgEvents(ev, state) {
  if (!ev || typeof ev !== 'object') return [];
  const st = state || createDshTurnMapperState();
  const out = [];
  const t = String(ev.type || '');

  if (t === 'session') {
    if (typeof ev.sessionId === 'string' && ev.sessionId.trim()) {
      st.sessionId = ev.sessionId.trim();
    }
    out.push({
      event: 'init',
      conversation_id: st.sessionId,
      init: {
        cwd: ev.cwd || '',
        permission_mode: 'workspace-write',
        model: 'dsh-default',
        tools: [],
      },
    });
    return out;
  }

  if (t === 'text') {
    const txt = typeof ev.text === 'string' ? ev.text : '';
    if (txt) {
      const prefix = st.emittedTextChunks > 0 ? '\n\n' : '';
      st.emittedTextChunks++;
      st.lastEmittedText = txt;
      out.push({
        event: 'step_update',
        step_update: {
          conversation_id: st.sessionId,
          step_index: st.nextStepIndex++,
          step_type: 'agent_response',
          state: 'ACTIVE',
          text_delta: prefix + txt,
        },
      });
    }
    return out;
  }

  if (t === 'tool_call') {
    const callId = String(ev.callId || ('call_' + st.nextStepIndex));
    const stepIdx = st.nextStepIndex++;
    const toolName = String(ev.tool || 'tool');
    st.callIdToStep.set(callId, stepIdx);
    st.callIdToName.set(callId, toolName);
    st.callIdToInput.set(callId, ev.input !== undefined ? ev.input : null);
    out.push({
      event: 'step_update',
      step_update: {
        conversation_id: st.sessionId,
        step_index: stepIdx,
        step_type: 'tool',
        tool_name: toolName,
        state: 'ACTIVE',
        tool_info: {
          name: toolName,
          parameters: ev.input !== undefined ? ev.input : null,
          output: '',
          error: null,
        },
      },
    });
    return out;
  }

  if (t === 'tool_result') {
    const callId = String(ev.callId || '');
    const stepIdx = st.callIdToStep.has(callId) ? st.callIdToStep.get(callId) : st.nextStepIndex++;
    const toolName = st.callIdToName.get(callId) || 'tool';
    const params = st.callIdToInput.has(callId) ? st.callIdToInput.get(callId) : null;
    const isErr = ev.status === 'error' || Boolean(ev.error);
    out.push({
      event: 'step_update',
      step_update: {
        conversation_id: st.sessionId,
        step_index: stepIdx,
        step_type: 'tool',
        tool_name: toolName,
        state: isErr ? 'ERROR' : 'DONE',
        tool_info: {
          name: toolName,
          parameters: params,
          output: typeof ev.result === 'string' ? ev.result : '',
          error: isErr ? (ev.error || ev.result || 'tool error') : null,
        },
      },
    });
    return out;
  }

  if (t === 'status' && ev.phase === 'step_end' && ev.usage && typeof ev.usage === 'object') {
    const inT = Number(ev.usage.inputTokens) || 0;
    const outT = Number(ev.usage.outputTokens) || 0;
    const cacheT = Number(ev.usage.cacheReadTokens) || 0;
    const totT = Number(ev.usage.totalTokens) || (inT + outT);
    if (inT || outT || cacheT || totT) {
      st.usage.input_tokens += inT;
      st.usage.output_tokens += outT;
      st.usage.cache_read_tokens += cacheT;
      st.usage.total_tokens += (totT || (inT + outT));
      st.hasUsage = true;
    }
    return out;
  }

  if (t === 'final') {
    st.finished = true;
    if (typeof ev.sessionId === 'string' && ev.sessionId.trim()) {
      st.sessionId = ev.sessionId.trim();
    }
    const reasonKind = (ev.reason && typeof ev.reason === 'object')
      ? String(ev.reason.kind || '')
      : (ev.reason ? String(ev.reason) : '');
    const reasonErrMsg = (ev.reason && typeof ev.reason === 'object' && ev.reason.error)
      ? String(ev.reason.error.message || ev.reason.error.code || '')
      : '';
    const isError = /^(?:error|failed|aborted)$/i.test(reasonKind);
    const finalText = typeof ev.text === 'string' ? ev.text : '';
    out.push({
      event: 'result',
      result: {
        conversation_id: st.sessionId,
        status: isError ? 'ERROR' : 'SUCCESS',
        response: finalText,
        error: isError ? (reasonErrMsg || reasonKind || 'DSH 执行失败') : '',
        usage: st.hasUsage ? Object.assign({}, st.usage) : null,
      },
    });
    return out;
  }

  return out;
}

module.exports = {
  DSH_SESSION_ID_RE,
  resolveDshHome,
  resolveDshWebPatchFile,
  buildSanitizedHeadlessPatchYaml,
  resolveDshHeadlessPatchFile,
  loadDshWorkspaceSessionIdSet,
  listDshDiskSessions,
  matchDshSessionForRole,
  getDshSessionFingerprint,
  loadDshSessionHistoryRich,
  loadDshSessionHistory,
  resolveDshLaunchSpec,
  buildDshHeadlessArgs,
  createDshTurnMapperState,
  mapDshEventToAgEvents,
};
