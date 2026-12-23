'use strict';

/**
 * 通用 OpenAI-Compatible 直连 API Harness 驱动（零外部依赖，Node 18+ 内置 fetch）
 *
 * 支持两种 OpenAI 协议：
 * 1) `chat`（默认）：`POST /v1/chat/completions` — DeepSeek / OpenRouter / LiteLLM / DashScope / Moonshot / Groq / Ollama / vLLM / LM Studio。
 * 2) `responses`（`protocol: "responses"` 或独立 Harness `openai-responses`）：`POST /v1/responses` — OpenAI 新一代主力协议（GPT-5 / o3 / o4-mini / Codex API），支持 `instructions`、`reasoning.effort` 与 `response.output_text.delta` 流式事件。
 *
 * 安全约束：任何 apiKey 仅在出站请求头中使用，经 redactSecrets 脱敏，严禁写入日志或返回给前端接口。
 */

const { EventEmitter } = require('events');

const DEFAULT_MAX_HISTORY_TURNS = 24;
const DEFAULT_MODELS_CACHE_TTL_MS = 60000;

function normalizeBaseUrl(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) return '';
  return s;
}

function normalizeProtocol(raw) {
  const s = String(raw || 'chat').trim().toLowerCase();
  if (s === 'responses' || s === 'openai-responses' || s === 'response') return 'responses';
  return 'chat';
}

function safeHostOf(urlStr) {
  try {
    return new URL(urlStr).host;
  } catch (e) {
    return '';
  }
}

function redactSecrets(text, secrets) {
  let out = String(text || '');
  if (!out) return '';
  const list = Array.isArray(secrets) ? secrets : (secrets ? [secrets] : []);
  for (const s of list) {
    const val = String(s || '').trim();
    if (val.length >= 6) {
      out = out.split(val).join('***');
    }
  }
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._-]{8,}/gi, '$1***');
  out = out.replace(/(sk-[A-Za-z0-9_-]{8,})/g, 'sk-***');
  return out;
}

function resolveProviderApiKey(entry, env) {
  const e = env || process.env;
  if (!entry || typeof entry !== 'object') return '';
  const direct = String(entry.api_key || entry.apiKey || '').trim();
  if (direct) return direct;
  const envName = String(entry.api_key_env || entry.apiKeyEnv || '').trim();
  if (envName && e[envName]) return String(e[envName]).trim();
  return '';
}

function normalizeProviderEntry(raw, idx, e, defaultProto) {
  if (!raw || typeof raw !== 'object') return null;
  const baseUrl = normalizeBaseUrl(raw.base_url || raw.baseUrl);
  if (!baseUrl) return null;
  const id = String(raw.id || safeHostOf(baseUrl) || ('provider_' + (idx + 1)))
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!id) return null;
  const models = Array.isArray(raw.models)
    ? raw.models.map((m) => (typeof m === 'string' ? m.trim() : String((m && m.id) || '').trim())).filter(Boolean)
    : [];
  const defaultModel = String(raw.default_model || raw.defaultModel || models[0] || '').trim();
  if (defaultModel && !models.includes(defaultModel)) models.unshift(defaultModel);
  return {
    id,
    name: String(raw.name || id).trim(),
    baseUrl,
    baseHost: safeHostOf(baseUrl),
    apiKey: resolveProviderApiKey(raw, e),
    defaultModel,
    models,
    protocol: normalizeProtocol(raw.protocol || raw.api_protocol || defaultProto || 'chat'),
    systemPrompt: String(raw.system_prompt || raw.systemPrompt || '').trim(),
    discoverModels: raw.discover_models !== false && raw.discoverModels !== false,
  };
}

function resolveOpenAiCompatProviders(cfg, env) {
  const e = env || process.env;
  const list = [];
  const seen = new Set();
  const rawProviders = Array.isArray(cfg && cfg.openai_providers)
    ? cfg.openai_providers
    : (Array.isArray(cfg && cfg.openaiProviders) ? cfg.openaiProviders : []);

  for (let i = 0; i < rawProviders.length; i++) {
    const p = normalizeProviderEntry(rawProviders[i], i, e, 'chat');
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    list.push(p);
  }

  const envBase = normalizeBaseUrl(e.OPENAI_COMPAT_BASE_URL || e.OPENAI_BASE_URL || '');
  const envKey = String(e.OPENAI_COMPAT_API_KEY || e.OPENAI_API_KEY || '').trim();
  const envModel = String(e.OPENAI_COMPAT_MODEL || '').trim();
  if ((envBase || envKey) && !seen.has('env')) {
    const baseUrl = envBase || 'https://api.openai.com/v1';
    const envModels = String(e.OPENAI_COMPAT_MODELS || '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    const defaultModel = envModel || envModels[0] || 'gpt-4o-mini';
    if (defaultModel && !envModels.includes(defaultModel)) envModels.unshift(defaultModel);
    list.push({
      id: 'env',
      name: String(e.OPENAI_COMPAT_NAME || safeHostOf(baseUrl) || 'OpenAI API').trim(),
      baseUrl,
      baseHost: safeHostOf(baseUrl),
      apiKey: envKey,
      defaultModel,
      models: envModels,
      protocol: normalizeProtocol(e.OPENAI_COMPAT_PROTOCOL || 'chat'),
      systemPrompt: '',
      discoverModels: true,
    });
  }

  return list;
}

function resolveOpenAiResponsesProviders(cfg, env) {
  const e = env || process.env;
  const list = [];
  const seen = new Set();
  const rawProviders = Array.isArray(cfg && cfg.openai_responses_providers)
    ? cfg.openai_responses_providers
    : (Array.isArray(cfg && cfg.openaiResponsesProviders) ? cfg.openaiResponsesProviders : []);

  for (let i = 0; i < rawProviders.length; i++) {
    const p = normalizeProviderEntry(rawProviders[i], i, e, 'responses');
    if (!p || seen.has(p.id)) continue;
    p.protocol = 'responses';
    seen.add(p.id);
    list.push(p);
  }

  // 也复用 openai_providers 中显式声明 protocol: "responses" 的条目
  const compatRaw = Array.isArray(cfg && cfg.openai_providers)
    ? cfg.openai_providers
    : (Array.isArray(cfg && cfg.openaiProviders) ? cfg.openaiProviders : []);
  for (let i = 0; i < compatRaw.length; i++) {
    const r = compatRaw[i];
    if (!r || normalizeProtocol(r.protocol || r.api_protocol || 'chat') !== 'responses') continue;
    const p = normalizeProviderEntry(r, i, e, 'responses');
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    list.push(p);
  }

  const envBase = normalizeBaseUrl(e.OPENAI_RESPONSES_BASE_URL || '');
  const envKey = String(e.OPENAI_RESPONSES_API_KEY || (envBase ? e.OPENAI_API_KEY : '') || '').trim();
  const envModel = String(e.OPENAI_RESPONSES_MODEL || '').trim();
  if ((envBase || envKey || envModel) && !seen.has('env')) {
    const baseUrl = envBase || normalizeBaseUrl(e.OPENAI_BASE_URL || '') || 'https://api.openai.com/v1';
    const finalKey = envKey || String(e.OPENAI_API_KEY || '').trim();
    const envModels = String(e.OPENAI_RESPONSES_MODELS || '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    const presets = ['gpt-5.4', 'gpt-5.3-codex', 'o3', 'o4-mini'];
    const mergedModels = [];
    const mSeen = new Set();
    for (const m of (envModel ? [envModel] : []).concat(envModels, presets)) {
      if (m && !mSeen.has(m)) {
        mSeen.add(m);
        mergedModels.push(m);
      }
    }
    list.push({
      id: 'env',
      name: String(e.OPENAI_RESPONSES_NAME || safeHostOf(baseUrl) || 'OpenAI Responses').trim(),
      baseUrl,
      baseHost: safeHostOf(baseUrl),
      apiKey: finalKey,
      defaultModel: mergedModels[0] || 'gpt-5.4',
      models: mergedModels,
      protocol: 'responses',
      systemPrompt: '',
      discoverModels: true,
    });
  }

  return list;
}

function parseModelTarget(rawModel, providers) {
  const list = Array.isArray(providers) ? providers : [];
  if (!list.length) return null;
  const s = String(rawModel || '').trim();
  if (!s) {
    const first = list[0];
    return { provider: first, model: first.defaultModel || first.models[0] || '' };
  }
  const sep = s.indexOf('::');
  if (sep > 0) {
    const pid = s.slice(0, sep).trim();
    const mid = s.slice(sep + 2).trim();
    const hit = list.find((p) => p.id === pid);
    if (hit) return { provider: hit, model: mid || hit.defaultModel || hit.models[0] || '' };
  }
  for (const p of list) {
    if (p.models.includes(s) || p.defaultModel === s) {
      return { provider: p, model: s };
    }
  }
  return { provider: list[0], model: s };
}

function buildOpenAiMessagesFromSession(session, currentPrompt, provider, maxTurns) {
  const limit = Math.max(2, Math.min(60, Number(maxTurns) || DEFAULT_MAX_HISTORY_TURNS));
  const messages = [];
  const sysParts = [];
  if (provider && provider.systemPrompt) sysParts.push(provider.systemPrompt);
  if (session && session.cwd) sysParts.push('当前工作目录参考：' + session.cwd);
  if (sysParts.length) {
    messages.push({ role: 'system', content: sysParts.join('\n') });
  }

  const hist = Array.isArray(session && session.messages) ? session.messages : [];
  const recent = [];
  for (let i = hist.length - 1; i >= 0 && recent.length < limit; i--) {
    const m = hist[i];
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
    const text = String(m.text || '').trim();
    if (!text) continue;
    recent.unshift({ role: m.role, content: text });
  }
  if (recent.length > 0 && recent[recent.length - 1].role === 'user' && recent[recent.length - 1].content === String(currentPrompt || '').trim()) {
    recent.pop();
  }
  for (const item of recent) messages.push(item);
  messages.push({ role: 'user', content: String(currentPrompt || '') });
  return messages;
}

function buildOpenAiResponsesPayload(session, currentPrompt, provider, modelId, effort, maxTurns) {
  const msgs = buildOpenAiMessagesFromSession(session, currentPrompt, provider, maxTurns);
  let instructions = '';
  const input = [];
  for (const m of msgs) {
    if (m.role === 'system') {
      instructions = instructions ? (instructions + '\n' + m.content) : m.content;
    } else {
      input.push({ role: m.role, content: m.content });
    }
  }
  const reqBody = {
    model: modelId,
    input,
    stream: true,
  };
  if (instructions) reqBody.instructions = instructions;
  const eff = String(effort || '').trim().toLowerCase();
  if (eff && /^(low|medium|high|xhigh|max)$/.test(eff)) {
    reqBody.reasoning = { effort: (eff === 'xhigh' || eff === 'max') ? 'high' : eff };
  }
  return reqBody;
}

function extractResponsesUsage(rawUsage) {
  if (!rawUsage || typeof rawUsage !== 'object') return null;
  const inp = Number(rawUsage.input_tokens != null ? rawUsage.input_tokens : rawUsage.prompt_tokens) || 0;
  const out = Number(rawUsage.output_tokens != null ? rawUsage.output_tokens : rawUsage.completion_tokens) || 0;
  const cached = Number(
    (rawUsage.input_tokens_details && rawUsage.input_tokens_details.cached_tokens) ||
    (rawUsage.prompt_tokens_details && rawUsage.prompt_tokens_details.cached_tokens) ||
    0
  ) || 0;
  const tot = Number(rawUsage.total_tokens) || (inp + out);
  return { input_tokens: inp, output_tokens: out, cache_read_tokens: cached, total_tokens: tot };
}

function extractResponsesFinalText(respObj) {
  if (!respObj || typeof respObj !== 'object') return '';
  if (typeof respObj.output_text === 'string' && respObj.output_text) return respObj.output_text;
  const output = Array.isArray(respObj.output) ? respObj.output : [];
  const parts = [];
  for (const item of output) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item.text === 'string' && item.text) parts.push(item.text);
    const content = Array.isArray(item.content) ? item.content : [];
    for (const c of content) {
      if (c && (c.type === 'output_text' || c.type === 'text') && typeof c.text === 'string') {
        parts.push(c.text);
      }
    }
  }
  return parts.join('');
}

function createOpenAiCompatClient(options) {
  const opts = options || {};
  const fetchFn = typeof opts.fetchFn === 'function' ? opts.fetchFn : globalThis.fetch;
  const getConfig = typeof opts.getConfig === 'function' ? opts.getConfig : () => ({});
  const env = opts.env || process.env;
  const engineId = String(opts.engineId || 'openai-compat');
  const defaultProtocol = normalizeProtocol(opts.defaultProtocol || 'chat');
  const resolveProvidersFn = typeof opts.resolveProviders === 'function'
    ? opts.resolveProviders
    : (defaultProtocol === 'responses' ? resolveOpenAiResponsesProviders : resolveOpenAiCompatProviders);
  const modelsCache = new Map();

  function getProviders() {
    return resolveProvidersFn(getConfig(), env);
  }

  function isAvailable() {
    return getProviders().length > 0;
  }

  async function fetchProviderModels(provider, force) {
    if (!provider || !provider.discoverModels || typeof fetchFn !== 'function') {
      return provider ? provider.models.slice() : [];
    }
    const now = Date.now();
    const cached = modelsCache.get(provider.id);
    if (!force && cached && (now - cached.at) < DEFAULT_MODELS_CACHE_TTL_MS) {
      return cached.ids.slice();
    }
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 3500);
    if (typeof timer.unref === 'function') timer.unref();
    try {
      const headers = {};
      if (provider.apiKey) headers.Authorization = 'Bearer ' + provider.apiKey;
      const res = await fetchFn(provider.baseUrl + '/models', { method: 'GET', headers, signal: ac.signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const json = await res.json();
      const discovered = Array.isArray(json && json.data)
        ? json.data.map((m) => String((m && m.id) || '').trim()).filter(Boolean)
        : [];
      const merged = [];
      const seen = new Set();
      for (const id of provider.models.concat(discovered)) {
        if (!id || seen.has(id)) continue;
        seen.add(id);
        merged.push(id);
      }
      modelsCache.set(provider.id, { at: now, ids: merged });
      return merged.slice();
    } catch (e) {
      return provider.models.slice();
    } finally {
      clearTimeout(timer);
    }
  }

  async function listModels(force) {
    const providers = getProviders();
    const out = [];
    for (const p of providers) {
      const ids = await fetchProviderModels(p, Boolean(force));
      for (const mid of ids) {
        out.push({
          id: p.id + '::' + mid,
          label: mid,
          group: p.name + (p.protocol === 'responses' ? ' (Responses)' : ''),
          provider: p.id,
          model: mid,
          protocol: p.protocol,
        });
      }
    }
    const def = providers.length && (providers[0].defaultModel || providers[0].models[0])
      ? (providers[0].id + '::' + (providers[0].defaultModel || providers[0].models[0]))
      : '';
    const isResp = defaultProtocol === 'responses';
    return {
      engine: engineId,
      models: out,
      defaultModel: def,
      note: providers.length
        ? ('已配置 ' + providers.length + ' 个 ' + (isResp ? 'OpenAI Responses (/v1/responses)' : 'OpenAI 兼容') + ' 端点（支持手动输入任意模型 ID）')
        : (isResp
          ? '在 config.json 配置 antigravity.openai_responses_providers 或设置 OPENAI_RESPONSES_API_KEY 后即可直连 /v1/responses'
          : '在 config.json 配置 antigravity.openai_providers 或环境变量 OPENAI_COMPAT_BASE_URL 后即可直连任意模型'),
    };
  }

  async function runChatCompletionsTurn(provider, modelId, convId, p, ac, onAgEvent) {
    const messages = buildOpenAiMessagesFromSession(p.session, p.prompt, provider, p.maxHistoryTurns);
    const reqBody = {
      model: modelId,
      messages,
      stream: true,
      stream_options: { include_usage: true },
    };
    if (p.effort && /^(low|medium|high)$/i.test(String(p.effort).trim())) {
      reqBody.reasoning_effort = String(p.effort).trim().toLowerCase();
    }
    const headers = { 'content-type': 'application/json' };
    if (provider.apiKey) headers.Authorization = 'Bearer ' + provider.apiKey;

    const res = await fetchFn(provider.baseUrl + '/chat/completions', {
      method: 'POST',
      headers,
      body: JSON.stringify(reqBody),
      signal: ac.signal,
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error('OpenAI-Compat API HTTP ' + res.status + ': ' + redactSecrets(errText.slice(0, 300), provider.apiKey));
    }

    let stepIdx = 1;
    let fullText = '';
    let usage = null;
    const ct = String((res.headers && res.headers.get && res.headers.get('content-type')) || '').toLowerCase();

    if (ct.includes('text/event-stream') && res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buf = '';
      let doneStream = false;
      while (!doneStream) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() || '';
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line || !line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (payload === '[DONE]') {
            doneStream = true;
            break;
          }
          let chunk = null;
          try {
            chunk = JSON.parse(payload);
          } catch (e) {
            continue;
          }
          if (chunk && chunk.usage) {
            usage = extractResponsesUsage(chunk.usage);
          }
          const choice = Array.isArray(chunk && chunk.choices) ? chunk.choices[0] : null;
          const delta = choice && choice.delta ? choice.delta : null;
          if (delta && typeof delta.content === 'string' && delta.content.length > 0) {
            fullText += delta.content;
            onAgEvent({
              event: 'step_update',
              step_update: {
                conversation_id: convId,
                step_index: stepIdx++,
                step_type: 'agent_response',
                state: 'ACTIVE',
                text_delta: delta.content,
              },
            });
          }
        }
      }
    } else {
      const json = await res.json();
      const choice = Array.isArray(json && json.choices) ? json.choices[0] : null;
      const text = String((choice && choice.message && choice.message.content) || '');
      if (json && json.usage) usage = extractResponsesUsage(json.usage);
      if (text) {
        fullText = text;
        onAgEvent({
          event: 'step_update',
          step_update: {
            conversation_id: convId,
            step_index: stepIdx++,
            step_type: 'agent_response',
            state: 'ACTIVE',
            text_delta: text,
          },
        });
      }
    }
    return { fullText, usage };
  }

  async function runResponsesApiTurn(provider, modelId, convId, p, ac, onAgEvent) {
    const reqBody = buildOpenAiResponsesPayload(p.session, p.prompt, provider, modelId, p.effort, p.maxHistoryTurns);
    const headers = { 'content-type': 'application/json' };
    if (provider.apiKey) headers.Authorization = 'Bearer ' + provider.apiKey;

    const res = await fetchFn(provider.baseUrl + '/responses', {
      method: 'POST',
      headers,
      body: JSON.stringify(reqBody),
      signal: ac.signal,
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error('OpenAI Responses API HTTP ' + res.status + ': ' + redactSecrets(errText.slice(0, 300), provider.apiKey));
    }

    let stepIdx = 1;
    let fullText = '';
    let usage = null;
    const ct = String((res.headers && res.headers.get && res.headers.get('content-type')) || '').toLowerCase();

    if (ct.includes('text/event-stream') && res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buf = '';
      let curEvent = '';
      let doneStream = false;
      while (!doneStream) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() || '';
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) {
            curEvent = '';
            continue;
          }
          if (line.startsWith('event:')) {
            curEvent = line.slice(6).trim();
            continue;
          }
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (payload === '[DONE]') {
            doneStream = true;
            break;
          }
          let ev = null;
          try {
            ev = JSON.parse(payload);
          } catch (e) {
            continue;
          }
          const evType = String((ev && ev.type) || curEvent || '');
          if (evType === 'response.output_text.delta' && typeof ev.delta === 'string' && ev.delta.length > 0) {
            fullText += ev.delta;
            onAgEvent({
              event: 'step_update',
              step_update: {
                conversation_id: convId,
                step_index: stepIdx++,
                step_type: 'agent_response',
                state: 'ACTIVE',
                text_delta: ev.delta,
              },
            });
          } else if (evType === 'response.completed') {
            const respObj = (ev && ev.response) || ev;
            if (respObj && respObj.usage) usage = extractResponsesUsage(respObj.usage);
            if (!fullText) {
              const fallbackText = extractResponsesFinalText(respObj);
              if (fallbackText) {
                fullText = fallbackText;
                onAgEvent({
                  event: 'step_update',
                  step_update: {
                    conversation_id: convId,
                    step_index: stepIdx++,
                    step_type: 'agent_response',
                    state: 'ACTIVE',
                    text_delta: fallbackText,
                  },
                });
              }
            }
          } else if (evType === 'response.failed' || evType === 'error') {
            const errObj = (ev && ev.error) || (ev && ev.response && ev.response.error) || {};
            const errMsg = errObj.message || (ev && ev.message) || 'OpenAI Responses 流式响应失败';
            throw new Error(redactSecrets(errMsg, provider.apiKey));
          }
        }
      }
    } else {
      const json = await res.json();
      if (json && json.error) {
        throw new Error(redactSecrets((json.error && json.error.message) || 'OpenAI Responses 请求失败', provider.apiKey));
      }
      if (json && json.usage) usage = extractResponsesUsage(json.usage);
      const text = extractResponsesFinalText(json);
      if (text) {
        fullText = text;
        onAgEvent({
          event: 'step_update',
          step_update: {
            conversation_id: convId,
            step_index: stepIdx++,
            step_type: 'agent_response',
            state: 'ACTIVE',
            text_delta: text,
          },
        });
      }
    }
    return { fullText, usage };
  }

  function startTurn(params) {
    const p = params || {};
    const onAgEvent = typeof p.onAgEvent === 'function' ? p.onAgEvent : () => {};
    const handle = new EventEmitter();
    const ac = new AbortController();
    let closed = false;
    let canceled = false;

    handle.killed = false;
    handle.stdin = null;
    handle.isOpenAiCompat = true;
    handle.kill = () => {
      if (handle.killed) return true;
      handle.killed = true;
      canceled = true;
      ac.abort(new Error('canceled'));
      return true;
    };

    const finishClose = (code) => {
      if (closed) return;
      closed = true;
      handle.emit('close', code, null);
    };

    (async () => {
      let providerKeyForRedact = '';
      try {
        const providers = getProviders();
        const target = parseModelTarget(p.model, providers);
        if (!target || !target.provider || !target.model) {
          throw new Error(
            defaultProtocol === 'responses'
              ? '未配置可用的 OpenAI Responses Provider 或模型（请配置 openai_responses_providers 或 OPENAI_RESPONSES_API_KEY）'
              : '未配置可用的 OpenAI-Compatible Provider 或模型（请在 config.json 配置 antigravity.openai_providers 或设置 OPENAI_COMPAT_BASE_URL）'
          );
        }
        const provider = target.provider;
        providerKeyForRedact = provider.apiKey || '';
        const modelId = target.model;
        const proto = normalizeProtocol(p.protocol || provider.protocol || defaultProtocol);
        const convId = String(p.conversationId || ((proto === 'responses' ? 'oair_' : 'oai_') + Date.now().toString(36)));

        onAgEvent({
          event: 'init',
          conversation_id: convId,
          init: {
            cwd: (p.session && p.session.cwd) || '',
            permission_mode: 'api',
            model: provider.id + '::' + modelId,
            tools: [],
          },
        });

        const out = proto === 'responses'
          ? await runResponsesApiTurn(provider, modelId, convId, p, ac, onAgEvent)
          : await runChatCompletionsTurn(provider, modelId, convId, p, ac, onAgEvent);

        if (canceled) {
          finishClose(1);
          return;
        }
        onAgEvent({
          event: 'result',
          result: {
            conversation_id: convId,
            status: 'SUCCESS',
            response: out.fullText,
            usage: out.usage || undefined,
          },
        });
        finishClose(0);
      } catch (err) {
        if (canceled) {
          finishClose(1);
          return;
        }
        const safeErr = redactSecrets((err && err.message) ? err.message : 'OpenAI API 请求失败', providerKeyForRedact);
        onAgEvent({
          event: 'result',
          result: {
            conversation_id: String(p.conversationId || ''),
            status: 'ERROR',
            response: '',
            error: safeErr,
          },
        });
        finishClose(1);
      }
    })();

    return handle;
  }

  return {
    getProviders,
    isAvailable,
    listModels,
    startTurn,
  };
}

function createOpenAiResponsesDriver(options) {
  const client = createOpenAiCompatClient(Object.assign({}, options || {}, {
    engineId: 'openai-responses',
    defaultProtocol: 'responses',
    resolveProviders: resolveOpenAiResponsesProviders,
  }));
  return {
    id: 'openai-responses',
    aliases: ['responses', 'openai-resp'],
    label: 'OpenAI Responses (/v1/responses)',
    shortLabel: 'Resp',
    icon: '🧩',
    description: 'OpenAI 新一代 Responses API（原生支持 GPT-5 / o3 / Codex API 与 reasoning.effort）',
    capabilities: {
      models: true,
      effort: true,
      customModel: true,
      accountQuota: false,
      resume: false,
      externalSync: false,
    },
    probe: async () => {
      const providers = client.getProviders();
      const first = providers[0] || null;
      return {
        available: providers.length > 0,
        mode: providers.length > 0 ? 'http-sse-responses' : 'unconfigured',
        detail: providers.length > 0
          ? ('已配 ' + providers.length + ' 个 /v1/responses 端点（' + providers.map((p) => p.name || p.id).slice(0, 3).join(' / ') + '）')
          : '未配置（可在 config.json 配 openai_responses_providers 或设 OPENAI_RESPONSES_API_KEY）',
        defaultModel: first && (first.defaultModel || first.models[0]) ? (first.id + '::' + (first.defaultModel || first.models[0])) : '',
      };
    },
    listModels: (force) => client.listModels(force),
    startTurn: (params) => client.startTurn(params),
    _client: client,
  };
}

module.exports = {
  normalizeBaseUrl,
  normalizeProtocol,
  redactSecrets,
  resolveOpenAiCompatProviders,
  resolveOpenAiResponsesProviders,
  parseModelTarget,
  buildOpenAiMessagesFromSession,
  buildOpenAiResponsesPayload,
  extractResponsesUsage,
  extractResponsesFinalText,
  createOpenAiCompatClient,
  createOpenAiResponsesDriver,
};
