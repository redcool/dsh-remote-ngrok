'use strict';

/**
 * DSH Web 原生 RPC 客户端（直连本机 dsh web 127.0.0.1:3080）
 *
 * 为什么优先走 dsh web 原生 RPC 而不是 dsh --profile headless：
 * 1. dsh web 创建的会话带 agentPreset: "standard"（例如用户手工配置好的 Dev_FeiTuCart），
 *    dsh --profile headless 的 assertAdoptable 会硬拒绝接管任何带 preset 的会话；
 *    走 dsh web 原生 RPC（session/prompt + session/wait + session/events）可直接驱动任意已有会话，
 *    并在 DSH Web (/) 与 Web AG (/ag) 两侧实时同步。
 * 2. headless 新建的会话不会写入 workspace.json，用户在 DSH Web 侧边栏完全看不到；
 *    走 workspace/create + session/create + session/rename 新建的会话会立即挂载到对应工作区，
 *    自动继承用户在 DSH Web 配置的默认模型与凭据，并在 DSH Web 侧边栏立即可见。
 *
 * 零外部依赖：仅使用 Node.js 内置 fetch / crypto / events / fs / path。
 */

const crypto = require('crypto');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');

const DEFAULT_DSH_TARGET = 'http://127.0.0.1:3080';
const DEFAULT_TOKEN_FILE = path.join(__dirname, 'dsh_token.txt');
const DEFAULT_WAIT_SLICE_MS = 2500;
const DEFAULT_AVAILABILITY_TTL_MS = 5000;

function extractDshMessageText(content) {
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

function extractToolCallsFromContent(content) {
  if (!Array.isArray(content)) return [];
  const calls = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'tool-call' || block.type === 'tool_use' || block.type === 'toolCall') {
      const callId = String(block.id || block.callId || block.toolCallId || '');
      const name = String(block.name || block.tool || block.toolName || 'tool');
      const input = block.arguments !== undefined ? block.arguments : (block.input !== undefined ? block.input : null);
      calls.push({ callId, name, input });
    }
  }
  return calls;
}

function extractToolResultText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text);
    }
  }
  return parts.join('\n');
}

function createDshWebMapperState(sessionId) {
  return {
    sessionId: String(sessionId || ''),
    nextStepIndex: 1,
    callIdToStep: new Map(),
    callIdToName: new Map(),
    callIdToInput: new Map(),
    emittedTextChunks: 0,
    lastAssistantText: '',
    sawTurnEnd: false,
    turnEndReason: null,
    usage: {
      input_tokens: 0,
      output_tokens: 0,
      cache_read_tokens: 0,
      total_tokens: 0,
    },
    hasUsage: false,
  };
}

function mapDshSessionEventToAgEvents(wireEvent, state) {
  if (!wireEvent || typeof wireEvent !== 'object') return [];
  const st = state || createDshWebMapperState('');
  const out = [];
  const type = String(wireEvent.type || '');
  const data = wireEvent.data && typeof wireEvent.data === 'object' ? wireEvent.data : {};

  if (type === 'assistant/message') {
    const msg = data.message && typeof data.message === 'object' ? data.message : data;
    const content = msg.content;
    const usage = data.usage && typeof data.usage === 'object' ? data.usage : null;
    if (usage) {
      const inT = Number(usage.inputTokens || usage.uncachedInputTokens || usage.input_tokens) || 0;
      const outT = Number(usage.outputTokens || usage.output_tokens) || 0;
      const cacheT = Number(usage.cacheReadTokens || usage.cache_read_tokens) || 0;
      const totT = Number(usage.totalTokens || usage.total_tokens) || (inT + outT);
      if (inT || outT || cacheT || totT) {
        st.usage.input_tokens += inT;
        st.usage.output_tokens += outT;
        st.usage.cache_read_tokens += cacheT;
        st.usage.total_tokens += (totT || (inT + outT));
        st.hasUsage = true;
      }
    }
    const calls = extractToolCallsFromContent(content);
    for (const tc of calls) {
      const callId = tc.callId || ('call_' + st.nextStepIndex);
      const stepIdx = st.nextStepIndex++;
      st.callIdToStep.set(callId, stepIdx);
      st.callIdToName.set(callId, tc.name);
      st.callIdToInput.set(callId, tc.input);
      out.push({
        event: 'step_update',
        step_update: {
          conversation_id: st.sessionId,
          step_index: stepIdx,
          step_type: 'tool',
          tool_name: tc.name,
          state: 'ACTIVE',
          tool_info: {
            name: tc.name,
            parameters: tc.input,
            output: '',
            error: null,
          },
        },
      });
    }
    const text = extractDshMessageText(content);
    if (text) {
      const prefix = st.emittedTextChunks > 0 ? '\n\n' : '';
      st.emittedTextChunks++;
      st.lastAssistantText = text;
      out.push({
        event: 'step_update',
        step_update: {
          conversation_id: st.sessionId,
          step_index: st.nextStepIndex++,
          step_type: 'agent_response',
          state: 'ACTIVE',
          text_delta: prefix + text,
        },
      });
    }
    return out;
  }

  if (type === 'tool/result') {
    const msg = data.message && typeof data.message === 'object' ? data.message : data;
    const callId = String(msg.toolCallId || (msg.source && msg.source.callId) || data.callId || '');
    const stepIdx = st.callIdToStep.has(callId) ? st.callIdToStep.get(callId) : st.nextStepIndex++;
    const toolName = st.callIdToName.get(callId) || String(msg.toolName || data.tool || 'tool');
    const params = st.callIdToInput.has(callId) ? st.callIdToInput.get(callId) : null;
    const output = extractToolResultText(msg.content);
    const isErr = Boolean(msg.isError || data.isError || data.status === 'error');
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
          output: output.slice(0, 4000),
          error: isErr ? (output.slice(0, 800) || 'tool error') : null,
        },
      },
    });
    return out;
  }

  if (type === 'turn/end') {
    st.sawTurnEnd = true;
    st.turnEndReason = data.reason || null;
    return out;
  }

  return out;
}

function convertDshEventsToAgMessages(records, options) {
  const opts = options || {};
  const list = Array.isArray(records) ? records : [];
  const running = Boolean(opts.running);
  const pendingInput = Array.isArray(opts.pendingInput) ? opts.pendingInput : [];
  const maxMessages = Math.max(10, Math.min(200, Number(opts.maxMessages) || 80));

  const messages = [];
  let curAssistant = null;
  let curTurn = null;
  const toolByCallId = new Map();

  const flushAssistant = (finalStatus) => {
    if (!curAssistant) return;
    if (finalStatus && curAssistant.status === 'RUNNING') {
      curAssistant.status = finalStatus;
    } else if (!curAssistant.status || curAssistant.status === 'RUNNING') {
      curAssistant.status = 'DONE';
    }
    curAssistant = null;
    curTurn = null;
  };

  for (let i = 0; i < list.length; i++) {
    const rec = list[i];
    const ev = (rec && rec.event && typeof rec.event === 'object') ? rec.event : rec;
    if (!ev || typeof ev !== 'object') continue;
    const type = String(ev.type || '');
    const data = ev.data && typeof ev.data === 'object' ? ev.data : {};
    const seq = typeof ev.seq === 'number' ? ev.seq : i;
    const ts = Number(ev.time) || Date.now();

    if (type === 'user/message') {
      // 过滤 DSH 内部注入的 time-context / runtime-context / skill-catalog / user-approval 等非人类消息，
      // 且不在中途打断正在合并的同一轮 assistant 回复
      const srcKind = data.source && typeof data.source === 'object' ? String(data.source.kind || '') : '';
      if (srcKind && srcKind !== 'user' && srcKind !== 'retry') {
        continue;
      }
      flushAssistant('DONE');
      const content = data.content !== undefined ? data.content : (data.message && data.message.content);
      const text = extractDshMessageText(content);
      if (text) {
        messages.push({
          id: 'dsh_u_' + seq,
          role: 'user',
          text,
          ts,
          originSource: 'dsh',
        });
      }
      continue;
    }

    if (type === 'assistant/message') {
      const turnId = data.turn !== undefined ? data.turn : null;
      if (curAssistant && curTurn !== null && turnId !== null && curTurn !== turnId) {
        flushAssistant('DONE');
      }
      if (!curAssistant) {
        curAssistant = {
          id: 'dsh_a_' + seq,
          role: 'assistant',
          text: '',
          tools: [],
          subagents: [],
          status: 'DONE',
          error: '',
          durationSeconds: 0,
          usage: null,
          ts,
          originSource: 'dsh',
        };
        curTurn = turnId;
        messages.push(curAssistant);
      }
      const msg = data.message && typeof data.message === 'object' ? data.message : data;
      const content = msg.content;
      const calls = extractToolCallsFromContent(content);
      for (const tc of calls) {
        const cid = tc.callId || ('call_' + seq + '_' + curAssistant.tools.length);
        const toolObj = {
          stepIndex: curAssistant.tools.length + 1,
          name: tc.name,
          state: 'ACTIVE',
          parameters: tc.input,
          output: '',
          error: null,
        };
        curAssistant.tools.push(toolObj);
        toolByCallId.set(cid, toolObj);
      }
      const text = extractDshMessageText(content);
      if (text) {
        curAssistant.text = curAssistant.text ? (curAssistant.text + '\n\n' + text) : text;
      }
      const usage = data.usage && typeof data.usage === 'object' ? data.usage : null;
      if (usage) {
        const inT = Number(usage.inputTokens || usage.uncachedInputTokens || usage.input_tokens) || 0;
        const outT = Number(usage.outputTokens || usage.output_tokens) || 0;
        const cacheT = Number(usage.cacheReadTokens || usage.cache_read_tokens) || 0;
        const totT = Number(usage.totalTokens || usage.total_tokens) || (inT + outT);
        if (inT || outT || cacheT || totT) {
          if (!curAssistant.usage) {
            curAssistant.usage = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, total_tokens: 0 };
          }
          curAssistant.usage.input_tokens += inT;
          curAssistant.usage.output_tokens += outT;
          curAssistant.usage.cache_read_tokens += cacheT;
          curAssistant.usage.total_tokens += (totT || (inT + outT));
        }
      }
      continue;
    }

    if (type === 'tool/result') {
      const msg = data.message && typeof data.message === 'object' ? data.message : data;
      const callId = String(msg.toolCallId || (msg.source && msg.source.callId) || data.callId || '');
      const output = extractToolResultText(msg.content).slice(0, 4000);
      const isErr = Boolean(msg.isError || data.isError || data.status === 'error');
      const hit = callId ? toolByCallId.get(callId) : null;
      if (hit) {
        hit.state = isErr ? 'ERROR' : 'DONE';
        hit.output = output;
        hit.error = isErr ? (output.slice(0, 800) || 'tool error') : null;
      }
      continue;
    }

    if (type === 'turn/end') {
      const reasonKind = data.reason && typeof data.reason === 'object'
        ? String(data.reason.kind || '')
        : '';
      const reasonErr = data.reason && typeof data.reason === 'object' && data.reason.error
        ? String(data.reason.error.message || data.reason.error.code || '')
        : '';
      if (curAssistant) {
        if (/^(?:error|failed)$/i.test(reasonKind)) {
          curAssistant.status = 'ERROR';
          if (reasonErr && !curAssistant.error) curAssistant.error = reasonErr;
        } else if (/^aborted|canceled$/i.test(reasonKind)) {
          curAssistant.status = 'CANCELED';
        } else {
          curAssistant.status = 'DONE';
        }
        // 收口遗留未完成的工具态
        for (const t of curAssistant.tools) {
          if (t && t.state === 'ACTIVE') t.state = curAssistant.status === 'ERROR' ? 'ERROR' : 'DONE';
        }
      }
      flushAssistant();
    }
  }

  if (running) {
    if (curAssistant) {
      curAssistant.status = 'RUNNING';
      if (pendingInput.length && !curAssistant.text.includes('等待人工确认')) {
        const notice = '⏳ DSH 正在等待人工确认（' + pendingInput.join('/') + '），请在 DSH 界面处理。';
        curAssistant.text = curAssistant.text ? (curAssistant.text + '\n\n' + notice) : notice;
      }
    } else {
      const notice = pendingInput.length
        ? ('⏳ DSH 正在等待人工确认（' + pendingInput.join('/') + '），请在 DSH 界面处理。')
        : '';
      messages.push({
        id: 'dsh_live_running',
        role: 'assistant',
        text: notice,
        tools: [],
        subagents: [],
        status: 'RUNNING',
        error: '',
        durationSeconds: 0,
        usage: null,
        ts: Date.now(),
        originSource: 'dsh',
      });
    }
  } else {
    flushAssistant('DONE');
  }

  return messages.length > maxMessages ? messages.slice(-maxMessages) : messages;
}

function createDshWebClient(options) {
  const opts = options || {};
  const target = String(opts.dshTarget || process.env.DSH_PROXY_TARGET || DEFAULT_DSH_TARGET).replace(/\/+$/, '');
  const tokenFile = String(opts.dshTokenFile || DEFAULT_TOKEN_FILE);
  const fetchFn = typeof opts.fetchFn === 'function' ? opts.fetchFn : globalThis.fetch;
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const waitSliceMs = Math.max(200, Number(opts.waitSliceMs) || DEFAULT_WAIT_SLICE_MS);
  const availabilityTtlMs = Math.max(500, Number(opts.availabilityTtlMs) || DEFAULT_AVAILABILITY_TTL_MS);

  let cachedCookie = '';
  let lastAvailCheckMs = 0;
  let lastAvailResult = false;

  function readToken() {
    if (typeof opts.dshTokenProvider === 'function') {
      try {
        const t = String(opts.dshTokenProvider() || '').trim();
        if (t) return t;
      } catch (e) {}
    }
    if (typeof opts.dshToken === 'string' && opts.dshToken.trim()) {
      return opts.dshToken.trim();
    }
    const envTok = String(process.env.DSH_PROXY_DSH_TOKEN || '').trim();
    if (envTok) return envTok;
    try {
      if (fs.existsSync(tokenFile)) {
        return fs.readFileSync(tokenFile, 'utf8').trim();
      }
    } catch (e) {}
    return '';
  }

  async function ensureCookie(forceRefresh, signal) {
    if (cachedCookie && !forceRefresh) return cachedCookie;
    const token = readToken();
    if (!token) {
      throw new Error('缺少 dsh web 启动令牌（dsh_token.txt 或 DSH_PROXY_DSH_TOKEN）');
    }
    const authUrl = target + '/?token=' + encodeURIComponent(token);
    const res = await fetchFn(authUrl, {
      method: 'GET',
      redirect: 'manual',
      signal,
    });
    const setCookie = res.headers && typeof res.headers.get === 'function'
      ? (res.headers.get('set-cookie') || '')
      : '';
    const pair = setCookie.split(';')[0].trim();
    if ((res.status === 303 || res.status === 302 || res.status === 200) && pair) {
      cachedCookie = pair;
      return cachedCookie;
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error('dsh web 认证失败（HTTP ' + res.status + '），请确认 dsh_token.txt 为当前运行实例的令牌');
    }
    throw new Error('dsh web 换票未返回有效会话 Cookie（HTTP ' + res.status + '）');
  }

  async function callRpc(method, args, signal, retried) {
    const cookie = await ensureCookie(Boolean(retried), signal);
    const rpcId = 'ag_' + Date.now().toString(36) + '_' + crypto.randomBytes(4).toString('hex');
    const res = await fetchFn(target + '/api/' + method, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie,
      },
      body: JSON.stringify({
        type: 'client-request',
        rpcId,
        method,
        payload: { args: args || {} },
      }),
      signal,
    });
    if (res.status === 401 && !retried) {
      cachedCookie = '';
      return callRpc(method, args, signal, true);
    }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) {}
    if (!res.ok) {
      const err = new Error('DSH Web RPC ' + method + ' HTTP ' + res.status + ': ' + text.slice(0, 200));
      err.statusCode = res.status;
      throw err;
    }
    if (!json || !json.result) {
      throw new Error('DSH Web RPC ' + method + ' 返回无效响应');
    }
    if (!json.result.ok) {
      const rerr = json.result.error || {};
      const err = new Error(String(rerr.message || rerr.code || ('DSH Web RPC ' + method + ' 失败')));
      err.code = rerr.code || 'dsh/rpc-error';
      err.details = rerr.details || {};
      throw err;
    }
    return json.result.value;
  }

  async function isAvailable(forceCheck) {
    const now = Date.now();
    if (!forceCheck && lastAvailCheckMs && (now - lastAvailCheckMs) < availabilityTtlMs) {
      return lastAvailResult;
    }
    if (!readToken()) {
      lastAvailCheckMs = now;
      lastAvailResult = false;
      return false;
    }
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 2500);
    if (typeof timer.unref === 'function') timer.unref();
    try {
      await ensureCookie(false, ac.signal);
      lastAvailCheckMs = Date.now();
      lastAvailResult = true;
      return true;
    } catch (e) {
      lastAvailCheckMs = Date.now();
      lastAvailResult = false;
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async function listSessions(signal) {
    const val = await callRpc('session/list', { _request: {} }, signal);
    return Array.isArray(val && val.items) ? val.items : [];
  }

  async function ensureWorkspace(cwd, signal) {
    const resolved = path.resolve(String(cwd || process.cwd()));
    const val = await callRpc('workspace/create', { request: { path: resolved } }, signal);
    return val && val.workspace ? val.workspace : null;
  }

  async function createVisibleSession(params, signal) {
    const p = params || {};
    let workspaceId = String(p.workspaceId || '').trim();
    let workspacePath = p.cwd ? path.resolve(String(p.cwd)) : '';
    if (!workspaceId) {
      const ws = await ensureWorkspace(workspacePath || process.cwd(), signal);
      if (!ws || !ws.workspaceId) {
        throw new Error('无法在 DSH Web 注册工作区：' + workspacePath);
      }
      workspaceId = ws.workspaceId;
      workspacePath = ws.path || workspacePath;
    }
    const created = await callRpc('session/create', { request: { workspaceId } }, signal);
    const sessionId = created && created.sessionId ? String(created.sessionId) : '';
    if (!sessionId) {
      throw new Error('DSH Web session/create 未返回 sessionId');
    }
    let finalTitle = String(p.title || '').trim();
    if (finalTitle) {
      try {
        const renamed = await callRpc('session/rename', { request: { sessionId, title: finalTitle } }, signal);
        if (renamed && renamed.title) finalTitle = renamed.title;
      } catch (e) {
        log('[dsh-web] session/rename failed for ' + sessionId + ': ' + e.message);
      }
    }
    return {
      sessionId,
      workspaceId,
      cwd: workspacePath,
      title: finalTitle || sessionId,
      agentPreset: (created && created.agentPreset) || 'standard',
    };
  }

  async function getSessionState(sessionId, signal) {
    return callRpc('session/state', { request: { sessionId } }, signal);
  }

  async function getSessionEvents(sessionId, maxMessages, signal) {
    return callRpc('session/events', {
      request: {
        address: { kind: 'session', sessionId },
        maxMessages: Math.max(5, Math.min(120, Number(maxMessages) || 40)),
      },
    }, signal);
  }

  async function cancelSession(sessionId) {
    if (!sessionId) return { accepted: false };
    try {
      return await callRpc('session/cancel', { request: { sessionId } });
    } catch (e) {
      return { accepted: false, error: e.message };
    }
  }

  async function getModelCatalog(signal) {
    const val = await callRpc('session/modelCatalog', {}, signal);
    return val && typeof val === 'object' ? val : { default: null, groups: [] };
  }

  function parseDshModelRef(raw) {
    const s = String(raw || '').trim();
    if (!s || s === 'dsh-default' || s === 'dsh-web') return null;
    const idx = s.indexOf('::');
    if (idx > 0) {
      return { provider: s.slice(0, idx).trim(), model: s.slice(idx + 2).trim() };
    }
    return { provider: '', model: s };
  }

  async function resolveDshModelSelection(raw, signal) {
    const parsed = parseDshModelRef(raw);
    if (!parsed || !parsed.model) return null;
    if (parsed.provider) return parsed;
    const cat = await getModelCatalog(signal);
    const groups = Array.isArray(cat && cat.groups) ? cat.groups : [];
    for (const g of groups) {
      if (!g || !g.id || !Array.isArray(g.models)) continue;
      for (const m of g.models) {
        if (m && (m.id === parsed.model || m.name === parsed.model)) {
          return { provider: String(g.id), model: String(m.id) };
        }
      }
    }
    if (cat && cat.default && cat.default.provider) {
      return { provider: String(cat.default.provider), model: parsed.model };
    }
    return null;
  }

  async function selectModel(sessionId, modelRef, reasoningEffort, signal) {
    if (!sessionId) return null;
    const sel = (typeof modelRef === 'object' && modelRef && modelRef.provider && modelRef.model)
      ? modelRef
      : await resolveDshModelSelection(modelRef, signal);
    if (!sel || !sel.provider || !sel.model) return null;
    const reqObj = {
      sessionId: String(sessionId),
      provider: String(sel.provider),
      model: String(sel.model),
    };
    const eff = String(reasoningEffort || '').trim();
    if (eff) reqObj.reasoningEffort = eff;
    return callRpc('session/selectModel', { request: reqObj }, signal);
  }

  function mapAgModeToDshPermissionPreset(mode) {
    const m = String(mode || '').trim().toLowerCase();
    if (!m) return '';
    if (m === 'bypass' || m === 'danger-full-access' || m === 'full-access') return 'danger-full-access';
    if (m === 'plan' || m === 'read-only' || m === 'readonly') return 'read-only';
    if (m === 'auto' || m === 'accept-edits' || m === 'workspace-write') return 'workspace-write';
    return '';
  }

  async function setPermissionPreset(sessionId, modeOrPreset, signal) {
    if (!sessionId) return null;
    const preset = mapAgModeToDshPermissionPreset(modeOrPreset);
    if (!preset) return null;
    return callRpc('commands/execute', {
      agentId: String(sessionId),
      line: '/permission ' + preset,
      submittedAttachments: [],
    }, signal);
  }

  function startDshWebTurn(params) {
    const p = params || {};
    const onAgEvent = typeof p.onAgEvent === 'function' ? p.onAgEvent : () => {};
    const onInputRequired = typeof p.onInputRequired === 'function' ? p.onInputRequired : () => {};
    const handle = new EventEmitter();
    const ac = new AbortController();
    let activeSessionId = String(p.sessionId || '').trim();
    let closed = false;
    let canceled = false;

    handle.killed = false;
    handle.stdin = null;
    handle.isDshWebRpc = true;
    handle.kill = () => {
      if (handle.killed) return true;
      handle.killed = true;
      canceled = true;
      ac.abort(new Error('canceled'));
      if (activeSessionId) {
        cancelSession(activeSessionId).catch(() => {});
      }
      return true;
    };

    const finishClose = (code, signalName) => {
      if (closed) return;
      closed = true;
      handle.emit('close', code, signalName || null);
    };

    (async () => {
      try {
        // 1. 缺会话时在 DSH Web 对应工作区下正式创建，确保用户在 DSH Web 侧边栏立即可见
        let sessionCwd = p.cwd || process.cwd();
        if (!activeSessionId) {
          const created = await createVisibleSession({
            cwd: sessionCwd,
            title: p.title || '',
            workspaceId: p.workspaceId || '',
          }, ac.signal);
          activeSessionId = created.sessionId;
          sessionCwd = created.cwd || sessionCwd;
          log('[dsh-web] created visible DSH session ' + activeSessionId + ' title=' + created.title + ' ws=' + created.workspaceId);
        }

        // 2. 读取发送前游标，确保仅流式消费本次 turn 新增事件
        let startCursor = -1;
        try {
          const stBefore = await getSessionState(activeSessionId, ac.signal);
          if (stBefore && typeof stBefore.cursor === 'number') {
            startCursor = stBefore.cursor;
          }
        } catch (stateErr) {
          if (stateErr && stateErr.code === 'session/not-found') {
            // 若旧 sessionId 已失效，回退新建一个可见 DSH 会话
            const created = await createVisibleSession({
              cwd: sessionCwd,
              title: p.title || '',
              workspaceId: p.workspaceId || '',
            }, ac.signal);
            activeSessionId = created.sessionId;
            sessionCwd = created.cwd || sessionCwd;
            startCursor = -1;
            log('[dsh-web] replaced missing DSH session with visible ' + activeSessionId);
          } else {
            throw stateErr;
          }
        }

        // 2.4 同步 Web AG 权限模式到 DSH 会话（例如 bypass -> /permission danger-full-access，免阻塞审批弹窗）
        const desiredPreset = mapAgModeToDshPermissionPreset(p.permissionMode);
        if (desiredPreset) {
          try {
            await setPermissionPreset(activeSessionId, desiredPreset, ac.signal);
            log('[dsh-web] applied permission preset ' + desiredPreset + ' for session ' + activeSessionId);
          } catch (permErr) {
            log('[dsh-web] setPermissionPreset non-fatal error [' + activeSessionId + ']: ' + (permErr && permErr.message));
          }
        }

        // 2.5 若指定了目标模型，在发送 prompt 前经 session/selectModel 生效
        let appliedModelLabel = 'dsh-web';
        if (p.model && String(p.model).trim()) {
          const sel = await resolveDshModelSelection(p.model, ac.signal);
          if (sel) {
            await selectModel(activeSessionId, sel, p.reasoningEffort || '', ac.signal);
            appliedModelLabel = sel.provider + '::' + sel.model;
            log('[dsh-web] selected model ' + appliedModelLabel + ' for session ' + activeSessionId);
          }
        }

        const mapperState = createDshWebMapperState(activeSessionId);
        onAgEvent({
          event: 'init',
          conversation_id: activeSessionId,
          init: {
            cwd: sessionCwd,
            permission_mode: 'dsh-web',
            model: appliedModelLabel,
            tools: [],
          },
        });

        // 3. 经官方 session/prompt 投递消息到目标会话（完全兼容 standard preset）
        const requestId = 'ag_req_' + crypto.randomUUID();
        await callRpc('session/prompt', {
          request: {
            requestId,
            sessionId: activeSessionId,
            mode: p.mode === 'steer' ? 'steer' : 'queue',
            content: [{ type: 'text', text: String(p.prompt || '') }],
          },
        }, ac.signal);
        log('[dsh-web] prompt accepted session=' + activeSessionId + ' startCursor=' + startCursor);

        // 4. 轮询 session/wait + session/events，近实时推送中间工具与文本并感知完成
        let lastSeq = startCursor;
        const promptSentAt = Date.now();
        let waitingInputNotified = false;
        const inputWaitPollMs = Math.min(1200, Math.max(120, Math.floor(waitSliceMs / 2)));

        const sleepAbortable = (ms) => new Promise((resolve) => {
          if (ac.signal.aborted) return resolve();
          const t = setTimeout(() => {
            ac.signal.removeEventListener('abort', onAbort);
            resolve();
          }, ms);
          const onAbort = () => {
            clearTimeout(t);
            resolve();
          };
          ac.signal.addEventListener('abort', onAbort, { once: true });
        });

        const drainNewEvents = async () => {
          const page = await getSessionEvents(activeSessionId, 40, ac.signal);
          const records = Array.isArray(page && page.records) ? page.records : [];
          for (const rec of records) {
            const ev = rec && rec.event;
            if (!ev || typeof ev.seq !== 'number') continue;
            if (ev.seq <= lastSeq) continue;
            lastSeq = ev.seq;
            const mapped = mapDshSessionEventToAgEvents(ev, mapperState);
            for (const agEv of mapped) {
              onAgEvent(agEv);
            }
          }
          if (page && typeof page.cursor === 'number' && page.cursor > lastSeq) {
            lastSeq = page.cursor;
          }
        };

        for (;;) {
          if (ac.signal.aborted) break;
          let waitRes;
          try {
            waitRes = await callRpc('session/wait', {
              request: {
                sessionId: activeSessionId,
                timeoutMs: waitSliceMs,
                afterSeq: lastSeq,
                maxMessages: 20,
              },
            }, ac.signal);
          } catch (wErr) {
            if (ac.signal.aborted) break;
            if (wErr && wErr.code === 'session/wait-timeout') {
              await drainNewEvents();
              continue;
            }
            throw wErr;
          }

          await drainNewEvents();

          const reason = waitRes && waitRes.reason ? String(waitRes.reason) : 'timeout';
          const stNow = waitRes && waitRes.state ? waitRes.state : null;
          if (reason === 'input-required') {
            const pendingKinds = (stNow && Array.isArray(stNow.pendingInput) && stNow.pendingInput.length)
              ? stNow.pendingInput.map(String)
              : ['approval'];
            if (!waitingInputNotified) {
              waitingInputNotified = true;
              log('[dsh-web] session ' + activeSessionId + ' waiting input-required (' + pendingKinds.join('/') + '), keeping stream alive');
              try {
                onInputRequired({ active: true, sessionId: activeSessionId, pendingKinds });
              } catch (e) {}
            }
            // 不再提前 break 断流！继续轮询等待用户在 DSH 确认或切为全放行后自动接续输出
            await sleepAbortable(inputWaitPollMs);
            continue;
          }
          if (waitingInputNotified) {
            waitingInputNotified = false;
            try {
              onInputRequired({ active: false, sessionId: activeSessionId, pendingKinds: [] });
            } catch (e) {}
          }
          if (reason === 'idle') {
            const cursorAdvanced = stNow && typeof stNow.cursor === 'number' && stNow.cursor > startCursor;
            const hasQueue = stNow && Array.isArray(stNow.queue) && stNow.queue.length > 0;
            if (hasQueue || (stNow && stNow.running)) {
              continue;
            }
            if (!mapperState.sawTurnEnd && !cursorAdvanced && (Date.now() - promptSentAt) < 1500) {
              await sleepAbortable(150);
              continue;
            }
            break;
          }
        }

        if (waitingInputNotified) {
          waitingInputNotified = false;
          try {
            onInputRequired({ active: false, sessionId: activeSessionId, pendingKinds: [] });
          } catch (e) {}
        }

        if (canceled || ac.signal.aborted) {
          finishClose(null, 'SIGTERM');
          return;
        }

        const reasonKind = mapperState.turnEndReason && typeof mapperState.turnEndReason === 'object'
          ? String(mapperState.turnEndReason.kind || '')
          : '';
        const reasonErr = mapperState.turnEndReason && typeof mapperState.turnEndReason === 'object' && mapperState.turnEndReason.error
          ? String(mapperState.turnEndReason.error.message || mapperState.turnEndReason.error.code || '')
          : '';
        const isErr = /^(?:error|failed|aborted)$/i.test(reasonKind);
        const finalText = mapperState.lastAssistantText;

        onAgEvent({
          event: 'result',
          result: {
            conversation_id: activeSessionId,
            status: isErr ? 'ERROR' : 'SUCCESS',
            response: finalText || '',
            error: isErr ? (reasonErr || reasonKind || 'DSH Web 会话执行失败') : '',
            usage: mapperState.hasUsage ? Object.assign({}, mapperState.usage) : null,
          },
        });
        finishClose(isErr ? 1 : 0, null);
      } catch (err) {
        if (canceled || ac.signal.aborted) {
          finishClose(null, 'SIGTERM');
          return;
        }
        log('[dsh-web] turn error session=' + activeSessionId + ': ' + (err && err.message ? err.message : String(err)));
        onAgEvent({
          event: 'result',
          result: {
            conversation_id: activeSessionId,
            status: 'ERROR',
            response: '',
            error: 'DSH Web 驱动失败：' + (err && err.message ? err.message : String(err)),
          },
        });
        finishClose(1, null);
      }
    })();

    return handle;
  }

  return {
    target,
    readToken,
    ensureCookie,
    callRpc,
    isAvailable,
    listSessions,
    ensureWorkspace,
    createVisibleSession,
    getSessionState,
    getSessionEvents,
    cancelSession,
    getModelCatalog,
    parseDshModelRef,
    resolveDshModelSelection,
    selectModel,
    mapAgModeToDshPermissionPreset,
    setPermissionPreset,
    startDshWebTurn,
  };
}

module.exports = {
  DEFAULT_DSH_TARGET,
  createDshWebClient,
  createDshWebMapperState,
  mapDshSessionEventToAgEvents,
  convertDshEventsToAgMessages,
  extractDshMessageText,
  extractToolCallsFromContent,
};
