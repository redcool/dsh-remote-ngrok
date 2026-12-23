'use strict';

/**
 * 原生 Anthropic Messages API (`/v1/messages`) 直连 Harness 驱动（零外部依赖，Node 18+ 内置 fetch）
 *
 * 特性：
 * - 完整遵循 Anthropic Messages 协议：`x-api-key` + `anthropic-version: 2023-06-01`、顶层 `system`、严格交替 `messages[]`；
 * - 支持 Prompt Caching（`cache_control: { type: "ephemeral" }`）与 Extended Thinking（按 `effort` 自动映射 `thinking.budget_tokens`）；
 * - 完整解析 Anthropic SSE 事件流（`message_start` / `content_block_delta` 含 `text_delta` & `thinking_delta` / `message_delta` / `message_stop` / `error`），同时兼容非流式 JSON；
 * - 支持 `/v1/models` 实时发现 + 内置 Claude 预设 + 自定义模型 ID；
 * - 严守安全红线：所有错误与日志均经 `redactSecrets()` 脱敏，严禁泄漏 API Key。
 *
 * 配置方式：
 * 1) `config.json -> antigravity.anthropic_providers`:
 *    [{ "id": "claude", "name": "Anthropic", "base_url": "https://api.anthropic.com/v1", "api_key_env": "ANTHROPIC_API_KEY", "default_model": "claude-sonnet-4-5" }]
 * 2) 环境变量：`ANTHROPIC_API_KEY`（可选 `ANTHROPIC_BASE_URL`、`ANTHROPIC_MODEL`、`ANTHROPIC_VERSION`）
 */

const { EventEmitter } = require('events');
const { normalizeBaseUrl, redactSecrets } = require('./openai-compat');

const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com/v1';
const DEFAULT_ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MAX_TOKENS = 8192;
const DEFAULT_MAX_HISTORY_TURNS = 24;
const DEFAULT_MODELS_CACHE_TTL_MS = 60000;

const ANTHROPIC_PRESET_MODELS = Object.freeze([
  'claude-sonnet-4-5',
  'claude-opus-4-5',
  'claude-3-7-sonnet-latest',
  'claude-3-5-haiku-latest',
]);

const EFFORT_TO_THINKING_BUDGET = Object.freeze({
  low: 2048,
  medium: 6144,
  high: 12288,
  xhigh: 24576,
  max: 24576,
});

function safeHostOf(urlStr) {
  try {
    return new URL(urlStr).host;
  } catch (e) {
    return '';
  }
}

function resolveProviderKey(raw, env) {
  const e = env || process.env;
  if (!raw || typeof raw !== 'object') return '';
  const direct = String(raw.api_key || raw.apiKey || '').trim();
  if (direct) return direct;
  const envName = String(raw.api_key_env || raw.apiKeyEnv || '').trim();
  if (envName && e[envName]) return String(e[envName]).trim();
  return '';
}

function resolveAnthropicProviders(cfg, env) {
  const e = env || process.env;
  const list = [];
  const seen = new Set();
  const rawProviders = Array.isArray(cfg && cfg.anthropic_providers)
    ? cfg.anthropic_providers
    : (Array.isArray(cfg && cfg.anthropicProviders) ? cfg.anthropicProviders : []);

  for (let i = 0; i < rawProviders.length; i++) {
    const raw = rawProviders[i];
    if (!raw || typeof raw !== 'object') continue;
    const baseUrl = normalizeBaseUrl(raw.base_url || raw.baseUrl || DEFAULT_ANTHROPIC_BASE_URL);
    if (!baseUrl) continue;
    const id = String(raw.id || safeHostOf(baseUrl) || ('anthropic_' + (i + 1)))
      .trim()
      .replace(/[^a-zA-Z0-9._-]/g, '_');
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const models = Array.isArray(raw.models)
      ? raw.models.map((m) => (typeof m === 'string' ? m.trim() : String((m && m.id) || '').trim())).filter(Boolean)
      : ANTHROPIC_PRESET_MODELS.slice();
    const defaultModel = String(raw.default_model || raw.defaultModel || models[0] || ANTHROPIC_PRESET_MODELS[0]).trim();
    if (defaultModel && !models.includes(defaultModel)) models.unshift(defaultModel);
    list.push({
      id,
      name: String(raw.name || id).trim(),
      baseUrl,
      baseHost: safeHostOf(baseUrl),
      apiKey: resolveProviderKey(raw, e),
      authMode: String(raw.auth_mode || raw.authMode || 'x-api-key').trim().toLowerCase(),
      anthropicVersion: String(raw.anthropic_version || raw.anthropicVersion || DEFAULT_ANTHROPIC_VERSION).trim(),
      defaultModel,
      models,
      maxTokens: Math.max(256, Math.min(64000, Number(raw.max_tokens || raw.maxTokens) || DEFAULT_MAX_TOKENS)),
      promptCaching: raw.prompt_caching !== false && raw.promptCaching !== false,
      systemPrompt: String(raw.system_prompt || raw.systemPrompt || '').trim(),
      discoverModels: raw.discover_models !== false && raw.discoverModels !== false,
    });
  }

  const envBase = normalizeBaseUrl(e.ANTHROPIC_BASE_URL || '');
  const envKey = String(e.ANTHROPIC_API_KEY || '').trim();
  const envModel = String(e.ANTHROPIC_MODEL || '').trim();
  if ((envBase || envKey) && !seen.has('env')) {
    const baseUrl = envBase || DEFAULT_ANTHROPIC_BASE_URL;
    const envModels = String(e.ANTHROPIC_MODELS || '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    const merged = [];
    const mSeen = new Set();
    for (const m of (envModel ? [envModel] : []).concat(envModels, ANTHROPIC_PRESET_MODELS)) {
      if (m && !mSeen.has(m)) {
        mSeen.add(m);
        merged.push(m);
      }
    }
    list.push({
      id: 'env',
      name: String(e.ANTHROPIC_NAME || safeHostOf(baseUrl) || 'Anthropic').trim(),
      baseUrl,
      baseHost: safeHostOf(baseUrl),
      apiKey: envKey,
      authMode: String(e.ANTHROPIC_AUTH_MODE || 'x-api-key').trim().toLowerCase(),
      anthropicVersion: String(e.ANTHROPIC_VERSION || DEFAULT_ANTHROPIC_VERSION).trim(),
      defaultModel: merged[0] || ANTHROPIC_PRESET_MODELS[0],
      models: merged,
      maxTokens: DEFAULT_MAX_TOKENS,
      promptCaching: true,
      systemPrompt: '',
      discoverModels: true,
    });
  }

  return list;
}

function parseAnthropicTarget(rawModel, providers) {
  const list = Array.isArray(providers) ? providers : [];
  if (!list.length) return null;
  const s = String(rawModel || '').trim();
  if (!s) {
    const first = list[0];
    return { provider: first, model: first.defaultModel || first.models[0] || ANTHROPIC_PRESET_MODELS[0] };
  }
  const sep = s.indexOf('::');
  if (sep > 0) {
    const pid = s.slice(0, sep).trim();
    const mid = s.slice(sep + 2).trim();
    const hit = list.find((p) => p.id === pid);
    if (hit) return { provider: hit, model: mid || hit.defaultModel || hit.models[0] || ANTHROPIC_PRESET_MODELS[0] };
  }
  for (const p of list) {
    if (p.models.includes(s) || p.defaultModel === s) {
      return { provider: p, model: s };
    }
  }
  return { provider: list[0], model: s };
}

/**
 * 将会话历史规范化为 Anthropic Messages API 严格要求的交替 user/assistant 序列：
 * - system 抽离至顶层（支持 cache_control ephemeral 缓存）；
 * - 连续同角色消息自动合并，首条必须为 user。
 */
function buildAnthropicPayload(session, currentPrompt, provider, modelId, effort, maxTurns) {
  const limit = Math.max(2, Math.min(60, Number(maxTurns) || DEFAULT_MAX_HISTORY_TURNS));
  const sysParts = [];
  if (provider && provider.systemPrompt) sysParts.push(provider.systemPrompt);
  if (session && session.cwd) sysParts.push('当前工作目录参考：' + session.cwd);
  const sysText = sysParts.join('\n').trim();

  const hist = Array.isArray(session && session.messages) ? session.messages : [];
  const rawTurns = [];
  for (let i = hist.length - 1; i >= 0 && rawTurns.length < limit; i--) {
    const m = hist[i];
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
    const text = String(m.text || '').trim();
    if (!text) continue;
    rawTurns.unshift({ role: m.role, content: text });
  }
  const promptText = String(currentPrompt || '');
  if (rawTurns.length > 0 && rawTurns[rawTurns.length - 1].role === 'user' && rawTurns[rawTurns.length - 1].content === promptText.trim()) {
    rawTurns.pop();
  }
  rawTurns.push({ role: 'user', content: promptText });

  // 合并相邻同角色消息，并确保首条为 user
  const messages = [];
  for (const item of rawTurns) {
    if (messages.length === 0 && item.role !== 'user') continue;
    const last = messages[messages.length - 1];
    if (last && last.role === item.role) {
      last.content += '\n\n' + item.content;
    } else {
      messages.push({ role: item.role, content: item.content });
    }
  }
  if (!messages.length) {
    messages.push({ role: 'user', content: promptText || 'hello' });
  }

  let maxTokens = (provider && provider.maxTokens) || DEFAULT_MAX_TOKENS;
  const effKey = String(effort || '').trim().toLowerCase();
  const thinkingBudget = EFFORT_TO_THINKING_BUDGET[effKey] || 0;
  if (thinkingBudget > 0 && maxTokens <= thinkingBudget) {
    maxTokens = thinkingBudget + 4096;
  }

  const reqBody = {
    model: modelId,
    max_tokens: maxTokens,
    messages,
    stream: true,
  };
  if (sysText) {
    if (provider && provider.promptCaching !== false) {
      reqBody.system = [{ type: 'text', text: sysText, cache_control: { type: 'ephemeral' } }];
    } else {
      reqBody.system = sysText;
    }
  }
  if (thinkingBudget > 0) {
    reqBody.thinking = { type: 'enabled', budget_tokens: thinkingBudget };
  }
  return reqBody;
}

function buildAnthropicHeaders(provider) {
  const headers = {
    'content-type': 'application/json',
    'anthropic-version': (provider && provider.anthropicVersion) || DEFAULT_ANTHROPIC_VERSION,
  };
  if (provider && provider.apiKey) {
    if (provider.authMode === 'bearer') {
      headers.Authorization = 'Bearer ' + provider.apiKey;
    } else {
      headers['x-api-key'] = provider.apiKey;
    }
  }
  return headers;
}

function createAnthropicApiClient(options) {
  const opts = options || {};
  const fetchFn = typeof opts.fetchFn === 'function' ? opts.fetchFn : globalThis.fetch;
  const getConfig = typeof opts.getConfig === 'function' ? opts.getConfig : () => ({});
  const env = opts.env || process.env;
  const modelsCache = new Map();

  function getProviders() {
    return resolveAnthropicProviders(getConfig(), env);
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
      const res = await fetchFn(provider.baseUrl + '/models', {
        method: 'GET',
        headers: buildAnthropicHeaders(provider),
        signal: ac.signal,
      });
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
          group: p.name,
          provider: p.id,
          model: mid,
        });
      }
    }
    const def = providers.length && (providers[0].defaultModel || providers[0].models[0])
      ? (providers[0].id + '::' + (providers[0].defaultModel || providers[0].models[0]))
      : '';
    return {
      engine: 'anthropic',
      models: out,
      defaultModel: def,
      note: providers.length
        ? ('已配置 ' + providers.length + ' 个 Anthropic Messages 端点（支持 Prompt Cache、Extended Thinking 与自定义模型 ID）')
        : '在 config.json 配置 antigravity.anthropic_providers 或环境变量 ANTHROPIC_API_KEY 后即可直连 Claude Messages API',
    };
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
    handle.isAnthropicApi = true;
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
      let secretKey = '';
      try {
        const providers = getProviders();
        const target = parseAnthropicTarget(p.model, providers);
        if (!target || !target.provider || !target.model) {
          throw new Error('未配置可用的 Anthropic Provider 或模型（请配置 anthropic_providers 或 ANTHROPIC_API_KEY）');
        }
        const provider = target.provider;
        secretKey = provider.apiKey || '';
        const modelId = target.model;
        const convId = String(p.conversationId || ('anth_' + Date.now().toString(36)));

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

        const reqBody = buildAnthropicPayload(p.session, p.prompt, provider, modelId, p.effort, p.maxHistoryTurns);
        const res = await fetchFn(provider.baseUrl + '/messages', {
          method: 'POST',
          headers: buildAnthropicHeaders(provider),
          body: JSON.stringify(reqBody),
          signal: ac.signal,
        });
        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          throw new Error('Anthropic API HTTP ' + res.status + ': ' + redactSecrets(errText.slice(0, 300), secretKey));
        }

        let stepIdx = 1;
        let fullText = '';
        let thinkingText = '';
        const usage = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, total_tokens: 0 };
        let hasUsage = false;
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
              if (!payload || payload === '[DONE]') continue;
              let ev = null;
              try {
                ev = JSON.parse(payload);
              } catch (e) {
                continue;
              }
              const evType = String((ev && ev.type) || curEvent || '');
              if (evType === 'message_start') {
                const u = ev && ev.message && ev.message.usage;
                if (u) {
                  hasUsage = true;
                  usage.input_tokens = Number(u.input_tokens) || 0;
                  usage.cache_read_tokens = Number(u.cache_read_input_tokens) || 0;
                  usage.output_tokens = Number(u.output_tokens) || usage.output_tokens;
                }
              } else if (evType === 'content_block_delta' && ev.delta) {
                if (ev.delta.type === 'text_delta' && typeof ev.delta.text === 'string' && ev.delta.text.length > 0) {
                  fullText += ev.delta.text;
                  onAgEvent({
                    event: 'step_update',
                    step_update: {
                      conversation_id: convId,
                      step_index: stepIdx++,
                      step_type: 'agent_response',
                      state: 'ACTIVE',
                      text_delta: ev.delta.text,
                    },
                  });
                } else if (ev.delta.type === 'thinking_delta' && typeof ev.delta.thinking === 'string') {
                  thinkingText += ev.delta.thinking;
                }
              } else if (evType === 'message_delta' && ev.usage) {
                hasUsage = true;
                if (ev.usage.output_tokens != null) usage.output_tokens = Number(ev.usage.output_tokens) || usage.output_tokens;
                if (ev.usage.input_tokens != null) usage.input_tokens = Number(ev.usage.input_tokens) || usage.input_tokens;
              } else if (evType === 'message_stop') {
                doneStream = true;
                break;
              } else if (evType === 'error') {
                const errMsg = (ev.error && ev.error.message) || ev.message || 'Anthropic 流式响应错误';
                throw new Error(redactSecrets(errMsg, secretKey));
              }
            }
          }
        } else {
          const json = await res.json();
          if (json && json.error) {
            throw new Error(redactSecrets((json.error && json.error.message) || 'Anthropic API 错误', secretKey));
          }
          if (json && json.usage) {
            hasUsage = true;
            usage.input_tokens = Number(json.usage.input_tokens) || 0;
            usage.output_tokens = Number(json.usage.output_tokens) || 0;
            usage.cache_read_tokens = Number(json.usage.cache_read_input_tokens) || 0;
          }
          const blocks = Array.isArray(json && json.content) ? json.content : [];
          for (const b of blocks) {
            if (!b) continue;
            if (b.type === 'text' && typeof b.text === 'string') fullText += b.text;
            else if (b.type === 'thinking' && typeof b.thinking === 'string') thinkingText += b.thinking;
          }
          if (fullText) {
            onAgEvent({
              event: 'step_update',
              step_update: {
                conversation_id: convId,
                step_index: stepIdx++,
                step_type: 'agent_response',
                state: 'ACTIVE',
                text_delta: fullText,
              },
            });
          }
        }

        if (canceled) {
          finishClose(1);
          return;
        }
        usage.total_tokens = usage.input_tokens + usage.output_tokens;
        onAgEvent({
          event: 'result',
          result: {
            conversation_id: convId,
            status: 'SUCCESS',
            response: fullText,
            thinking: thinkingText || undefined,
            usage: hasUsage ? usage : undefined,
          },
        });
        finishClose(0);
      } catch (err) {
        if (canceled) {
          finishClose(1);
          return;
        }
        onAgEvent({
          event: 'result',
          result: {
            conversation_id: String(p.conversationId || ''),
            status: 'ERROR',
            response: '',
            error: redactSecrets((err && err.message) ? err.message : 'Anthropic 请求失败', secretKey),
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

function createAnthropicHarnessDriver(options) {
  const client = createAnthropicApiClient(options);
  return {
    id: 'anthropic',
    aliases: ['claude', 'anthropic-messages', 'claude-api'],
    label: 'Anthropic Messages (/v1/messages)',
    shortLabel: 'Claude',
    icon: '🧠',
    description: '原生 Anthropic Messages API（支持 Claude Prompt Cache、Extended Thinking 与任意兼容中转站）',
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
        mode: providers.length > 0 ? 'http-sse-anthropic' : 'unconfigured',
        detail: providers.length > 0
          ? ('已配 ' + providers.length + ' 个 Anthropic 端点（' + providers.map((p) => p.name || p.id).slice(0, 3).join(' / ') + '）')
          : '未配置（可在 config.json 配 anthropic_providers 或设 ANTHROPIC_API_KEY）',
        defaultModel: first && (first.defaultModel || first.models[0]) ? (first.id + '::' + (first.defaultModel || first.models[0])) : '',
      };
    },
    listModels: (force) => client.listModels(force),
    startTurn: (params) => client.startTurn(params),
    _client: client,
  };
}

module.exports = {
  DEFAULT_ANTHROPIC_BASE_URL,
  DEFAULT_ANTHROPIC_VERSION,
  ANTHROPIC_PRESET_MODELS,
  EFFORT_TO_THINKING_BUDGET,
  resolveAnthropicProviders,
  parseAnthropicTarget,
  buildAnthropicPayload,
  buildAnthropicHeaders,
  createAnthropicApiClient,
  createAnthropicHarnessDriver,
};
