'use strict';

/**
 * 通用 OpenAI-Compatible 直连 API Harness 驱动（零外部依赖，Node 18+ 内置 fetch）
 *
 * 适用场景：
 * - 不依赖本机安装 agy / dsh / codex 等任何 CLI，直接对接任意支持 `/v1/chat/completions` 的模型服务：
 *   DeepSeek 官方 API / OpenRouter / LiteLLM / 阿里 DashScope / Moonshot / Groq / 本地 Ollama / vLLM / LM Studio。
 * - 配置方式（二选一或同时配置，优先 config.json -> antigravity.openai_providers，其次环境变量）：
 *   1) config.json:
 *      "antigravity": {
 *        "openai_providers": [
 *          { "id": "deepseek", "name": "DeepSeek", "base_url": "https://api.deepseek.com/v1", "api_key_env": "DEEPSEEK_API_KEY", "default_model": "deepseek-chat", "models": ["deepseek-chat", "deepseek-reasoner"] },
 *          { "id": "ollama", "name": "Local Ollama", "base_url": "http://127.0.0.1:11434/v1", "default_model": "qwen2.5:14b" }
 *        ]
 *      }
 *   2) 环境变量：OPENAI_COMPAT_BASE_URL（或默认 https://api.openai.com/v1）+ OPENAI_COMPAT_API_KEY（或 OPENAI_API_KEY）+ OPENAI_COMPAT_MODEL
 * - 安全约束：任何 apiKey 仅在出站请求头中使用，严禁写入日志或返回给前端接口。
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

function safeHostOf(urlStr) {
  try {
    return new URL(urlStr).host;
  } catch (e) {
    return '';
  }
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

function resolveOpenAiCompatProviders(cfg, env) {
  const e = env || process.env;
  const list = [];
  const seen = new Set();
  const rawProviders = Array.isArray(cfg && cfg.openai_providers)
    ? cfg.openai_providers
    : (Array.isArray(cfg && cfg.openaiProviders) ? cfg.openaiProviders : []);

  for (const raw of rawProviders) {
    if (!raw || typeof raw !== 'object') continue;
    const baseUrl = normalizeBaseUrl(raw.base_url || raw.baseUrl);
    if (!baseUrl) continue;
    const id = String(raw.id || safeHostOf(baseUrl) || ('provider_' + (list.length + 1)))
      .trim()
      .replace(/[^a-zA-Z0-9._-]/g, '_');
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const models = Array.isArray(raw.models)
      ? raw.models.map((m) => (typeof m === 'string' ? m.trim() : String((m && m.id) || '').trim())).filter(Boolean)
      : [];
    const defaultModel = String(raw.default_model || raw.defaultModel || models[0] || '').trim();
    if (defaultModel && !models.includes(defaultModel)) models.unshift(defaultModel);
    list.push({
      id,
      name: String(raw.name || id).trim(),
      baseUrl,
      baseHost: safeHostOf(baseUrl),
      apiKey: resolveProviderApiKey(raw, e),
      defaultModel,
      models,
      systemPrompt: String(raw.system_prompt || raw.systemPrompt || '').trim(),
      discoverModels: raw.discover_models !== false && raw.discoverModels !== false,
    });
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
  // 允许用户输入任意自定义模型名，默认投递给第一个已配置 Provider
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
  // 避免把当前刚刚写入 session.messages 的最新一条 user 重复拼接两次
  if (recent.length > 0 && recent[recent.length - 1].role === 'user' && recent[recent.length - 1].content === String(currentPrompt || '').trim()) {
    recent.pop();
  }
  for (const item of recent) messages.push(item);
  messages.push({ role: 'user', content: String(currentPrompt || '') });
  return messages;
}

function createOpenAiCompatClient(options) {
  const opts = options || {};
  const fetchFn = typeof opts.fetchFn === 'function' ? opts.fetchFn : globalThis.fetch;
  const getConfig = typeof opts.getConfig === 'function' ? opts.getConfig : () => ({});
  const env = opts.env || process.env;
  const modelsCache = new Map(); // providerId -> { at, ids }

  function getProviders() {
    return resolveOpenAiCompatProviders(getConfig(), env);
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
      engine: 'openai-compat',
      models: out,
      defaultModel: def,
      note: providers.length
        ? ('已配置 ' + providers.length + ' 个 OpenAI 兼容端点（支持手动输入任意模型 ID）')
        : '在 config.json 配置 antigravity.openai_providers 或环境变量 OPENAI_COMPAT_BASE_URL 后即可直连任意模型',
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
      try {
        const providers = getProviders();
        const target = parseModelTarget(p.model, providers);
        if (!target || !target.provider || !target.model) {
          throw new Error('未配置可用的 OpenAI-Compatible Provider 或模型（请在 config.json 配置 antigravity.openai_providers 或设置 OPENAI_COMPAT_BASE_URL）');
        }
        const provider = target.provider;
        const modelId = target.model;
        const convId = String(p.conversationId || ('oai_' + Date.now().toString(36)));
        const messages = buildOpenAiMessagesFromSession(p.session, p.prompt, provider, p.maxHistoryTurns);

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
          throw new Error('OpenAI-Compat API HTTP ' + res.status + ': ' + errText.slice(0, 300));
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
                usage = {
                  input_tokens: Number(chunk.usage.prompt_tokens) || 0,
                  output_tokens: Number(chunk.usage.completion_tokens) || 0,
                  cache_read_tokens: Number((chunk.usage.prompt_tokens_details && chunk.usage.prompt_tokens_details.cached_tokens) || 0) || 0,
                  total_tokens: Number(chunk.usage.total_tokens) || 0,
                };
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
          // 兼容非流式 JSON 响应的 OpenAI-Compatible 端点
          const json = await res.json();
          const choice = Array.isArray(json && json.choices) ? json.choices[0] : null;
          const text = String((choice && choice.message && choice.message.content) || '');
          if (json && json.usage) {
            usage = {
              input_tokens: Number(json.usage.prompt_tokens) || 0,
              output_tokens: Number(json.usage.completion_tokens) || 0,
              cache_read_tokens: Number((json.usage.prompt_tokens_details && json.usage.prompt_tokens_details.cached_tokens) || 0) || 0,
              total_tokens: Number(json.usage.total_tokens) || 0,
            };
          }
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

        if (canceled) {
          finishClose(1);
          return;
        }
        onAgEvent({
          event: 'result',
          result: {
            conversation_id: convId,
            status: 'SUCCESS',
            response: fullText,
            usage: usage || undefined,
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
            error: (err && err.message) ? err.message : 'OpenAI-Compatible 请求失败',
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

module.exports = {
  normalizeBaseUrl,
  resolveOpenAiCompatProviders,
  parseModelTarget,
  buildOpenAiMessagesFromSession,
  createOpenAiCompatClient,
};
