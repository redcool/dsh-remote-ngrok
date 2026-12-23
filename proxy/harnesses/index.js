'use strict';

/**
 * Multi-Harness 统一注册与适配层（AGY / DSH / Codex，插件式可扩展）
 *
 * 职责：
 * 1. 定义各后端 Harness 的元信息、能力矩阵与默认标识（agy / dsh / codex）。
 * 2. 提供可用性探测、按引擎拉取模型信息与 ~/.codex/config.toml 非敏感默认模型读取。
 * 3. 在同一 Web AG 会话内“接力切换”后端 Harness 时，生成紧凑的近期上下文交接摘要，
 *    让不同原生线程存储格式（AGY SQLite / DSH jsonl.zstd / Codex rollout JSONL）在一条连续时间线上平滑切换。
 *
 * 零外部依赖：仅使用 Node.js 内置 fs / path。
 */

const fs = require('fs');
const path = require('path');

const HARNESS_ORDER = Object.freeze(['agy', 'dsh', 'codex', 'openai-compat']);

const HARNESS_DEFS = Object.freeze({
  agy: Object.freeze({
    id: 'agy',
    label: 'Antigravity (AGY)',
    shortLabel: 'AGY',
    icon: '✦',
    description: 'Google Antigravity CLI（支持模型/思考深度切换与 Gemini 实时额度）',
    capabilities: Object.freeze({
      models: true,
      effort: true,
      customModel: false,
      accountQuota: true,
      resume: true,
      externalSync: false,
    }),
  }),
  dsh: Object.freeze({
    id: 'dsh',
    label: 'DeepSeek (DSH)',
    shortLabel: 'DSH',
    icon: '🌊',
    description: 'DSH Web 原生 RPC / Headless（与 / 界面双向同步，支持实时切换 DSH 模型）',
    capabilities: Object.freeze({
      models: true,
      effort: true,
      customModel: true,
      accountQuota: false,
      resume: true,
      externalSync: true,
    }),
  }),
  codex: Object.freeze({
    id: 'codex',
    label: 'OpenAI Codex',
    shortLabel: 'Codex',
    icon: '⚡',
    description: 'OpenAI Codex CLI（默认沿用 ~/.codex/config.toml，支持任意模型名与思考深度覆写）',
    capabilities: Object.freeze({
      models: true,
      effort: true,
      customModel: true,
      accountQuota: false,
      resume: true,
      externalSync: false,
    }),
  }),
  'openai-compat': Object.freeze({
    id: 'openai-compat',
    label: 'OpenAI API (直连)',
    shortLabel: 'API',
    icon: '🌐',
    description: '免 CLI 直连任意 OpenAI 兼容端点（DeepSeek / OpenRouter / Ollama / vLLM / LiteLLM）',
    capabilities: Object.freeze({
      models: true,
      effort: true,
      customModel: true,
      accountQuota: false,
      resume: false,
      externalSync: false,
    }),
  }),
});

const CODEX_PRESET_MODELS = Object.freeze([
  { id: 'gpt-5.4', label: 'GPT-5.4' },
  { id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex' },
  { id: 'gpt-5.2-codex', label: 'GPT-5.2 Codex' },
  { id: 'gpt-5.1-codex-mini', label: 'GPT-5.1 Codex Mini' },
  { id: 'o3', label: 'o3' },
]);

function normalizeHarnessId(raw, fallback, extraDrivers) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'agy' || s === 'ag' || s === 'antigravity') return 'agy';
  if (s === 'dsh' || s === 'deepseek') return 'dsh';
  if (s === 'codex' || s === 'openai-codex') return 'codex';
  if (s === 'openai-compat' || s === 'openai' || s === 'api' || s === 'direct-api' || s === 'litellm' || s === 'ollama') {
    return 'openai-compat';
  }
  if (extraDrivers && extraDrivers instanceof Map) {
    if (extraDrivers.has(s)) return s;
    const vals = Array.from(extraDrivers.values());
    for (let i = vals.length - 1; i >= 0; i--) {
      const drv = vals[i];
      if (drv && Array.isArray(drv.aliases) && drv.aliases.some((a) => String(a || '').toLowerCase() === s)) {
        return drv.id;
      }
    }
  }
  return fallback !== undefined ? fallback : 'agy';
}

function getHarnessDef(id, extraDrivers) {
  const norm = normalizeHarnessId(id, 'agy', extraDrivers);
  if (extraDrivers && extraDrivers instanceof Map && extraDrivers.has(norm)) {
    return extraDrivers.get(norm);
  }
  return HARNESS_DEFS[norm] || HARNESS_DEFS.agy;
}

/**
 * 只读解析 ~/.codex/config.toml 中的非敏感配置（仅提取 model / model_provider / model_reasoning_effort），
 * 严禁读取或透传任何 api_key / token / secret 字段。
 */
function readCodexConfigSummary(codexHome) {
  const out = { model: '', provider: '', reasoningEffort: '' };
  if (!codexHome) return out;
  const cfgPath = path.join(codexHome, 'config.toml');
  try {
    if (!fs.existsSync(cfgPath)) return out;
    const raw = fs.readFileSync(cfgPath, 'utf8');
    const lines = raw.split(/\r?\n/);
    let inSection = false;
    for (const rawLine of lines) {
      const line = rawLine.replace(/#.*$/, '').trim();
      if (!line) continue;
      if (/^\[.*\]$/.test(line)) {
        inSection = true;
        continue;
      }
      if (inSection) continue; // 仅取顶层默认配置
      const m = /^([a-zA-Z0-9_-]+)\s*=\s*"([^"\r\n]*)"/.exec(line);
      if (!m) continue;
      const k = m[1];
      const v = m[2].trim();
      if (k === 'model' && v) out.model = v;
      else if (k === 'model_provider' && v) out.provider = v;
      else if (k === 'model_reasoning_effort' && v) out.reasoningEffort = v;
    }
  } catch (e) {}
  return out;
}

function clipText(text, maxChars) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (s.length <= maxChars) return s;
  return s.slice(0, Math.max(0, maxChars - 1)) + '…';
}

/**
 * 为同一会话中途切换后端 Harness 生成精简交接摘要（<= 3200 字符）。
 * 仅截取近期有效问答，不泄露内部提示词或过长工具输出。
 */
function buildHarnessHandoffSummary(session, fromEngineId, toEngineId, opts) {
  const o = opts || {};
  const maxMsgs = Math.max(2, Math.min(12, Number(o.maxMessages) || 6));
  const maxTotalChars = Math.max(600, Math.min(4000, Number(o.maxTotalChars) || 3000));
  const fromDef = getHarnessDef(fromEngineId);
  const toDef = getHarnessDef(toEngineId);
  const msgs = Array.isArray(session && session.messages) ? session.messages : [];
  const relevant = [];
  for (let i = msgs.length - 1; i >= 0 && relevant.length < maxMsgs; i--) {
    const m = msgs[i];
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
    const text = String(m.text || '').trim();
    if (!text) continue;
    relevant.unshift({ role: m.role, text });
  }
  if (!relevant.length) return '';

  const lines = [
    '[跨引擎接力上下文：本会话刚刚从 ' + fromDef.label + ' 切换至 ' + toDef.label + '，请无缝承接下方近期对话进度继续处理用户的新请求，无需重复寒暄。]',
  ];
  if (session && session.cwd) {
    lines.push('工作目录：' + session.cwd);
  }
  if (o.syncFile) {
    lines.push('项目同步记忆文件：' + o.syncFile);
  }
  lines.push('--- 近期对话摘要 ---');
  let used = lines.join('\n').length;
  for (const item of relevant) {
    const prefix = item.role === 'user' ? '用户：' : '助手：';
    const budget = Math.min(420, Math.max(120, Math.floor((maxTotalChars - used) / Math.max(1, relevant.length))));
    const line = prefix + clipText(item.text, budget);
    if (used + line.length + 1 > maxTotalChars) break;
    lines.push(line);
    used += line.length + 1;
  }
  lines.push('--- 以上为接力上下文，以下为用户当前新指令 ---');
  return lines.join('\n');
}

function createHarnessRegistry(deps) {
  const d = deps || {};
  const cacheTtlMs = Math.max(1000, Number(d.cacheTtlMs) || 15000);
  const customDrivers = new Map(); // id -> driverSpec
  let cachedList = null;
  let cachedAt = 0;

  function registerHarness(spec) {
    if (!spec || typeof spec !== 'object') throw new Error('registerHarness 需要传入驱动对象');
    const id = String(spec.id || '').trim().toLowerCase();
    if (!id || !/^[a-z0-9][a-z0-9._-]{0,31}$/.test(id)) {
      throw new Error('非法 Harness ID：' + String(spec.id || ''));
    }
    const normalized = {
      id,
      aliases: Array.isArray(spec.aliases) ? spec.aliases.map((a) => String(a || '').trim().toLowerCase()).filter(Boolean) : [],
      label: String(spec.label || id),
      shortLabel: String(spec.shortLabel || spec.label || id),
      icon: String(spec.icon || '🔌'),
      description: String(spec.description || '自定义插件 Harness 驱动'),
      capabilities: Object.assign({
        models: true,
        effort: false,
        customModel: true,
        accountQuota: false,
        resume: false,
        externalSync: false,
      }, spec.capabilities || {}),
      probe: typeof spec.probe === 'function' ? spec.probe : async () => ({ available: true, mode: 'plugin', detail: '已注册插件驱动' }),
      listModels: typeof spec.listModels === 'function' ? spec.listModels : async () => ({ engine: id, models: [], defaultModel: '', note: '' }),
      startTurn: typeof spec.startTurn === 'function' ? spec.startTurn : null,
    };
    customDrivers.set(id, normalized);
    cachedList = null;
    cachedAt = 0;
    return normalized;
  }

  if (Array.isArray(d.customDrivers)) {
    for (const spec of d.customDrivers) {
      if (spec && spec.id) registerHarness(spec);
    }
  }

  function getDriver(engineId) {
    const norm = normalizeHarnessId(engineId, '', customDrivers);
    return norm ? (customDrivers.get(norm) || null) : null;
  }

  function normalizeId(raw, fallback) {
    return normalizeHarnessId(raw, fallback, customDrivers);
  }

  function getDef(engineId) {
    return getHarnessDef(engineId, customDrivers);
  }

  async function probeAll(force) {
    const now = Date.now();
    if (!force && cachedList && (now - cachedAt) < cacheTtlMs) {
      return cachedList.map((item) => Object.assign({}, item));
    }

    let agyVersion = null;
    try {
      agyVersion = typeof d.getAgyVersion === 'function' ? await d.getAgyVersion() : null;
    } catch (e) {}
    const agyBin = typeof d.resolveAgyBin === 'function' ? d.resolveAgyBin() : '';
    const agyAvailable = Boolean(agyVersion || d.hasCustomAgySpawn);

    const dshRpc = typeof d.shouldUseDshWebRpc === 'function' ? Boolean(d.shouldUseDshWebRpc()) : false;
    const dshAvailable = typeof d.canLaunchDsh === 'function' ? Boolean(dshRpc || d.canLaunchDsh()) : dshRpc;
    const dshMode = dshRpc ? 'web-rpc' : (dshAvailable ? 'headless' : 'unavailable');
    const dshDetail = dshRpc
      ? ('DSH Web 原生 RPC (' + (d.dshTarget || 'http://127.0.0.1:3080') + ')')
      : (dshAvailable ? 'DSH Headless CLI' : '未检测到 DSH Web Token 或 CLI');

    const codexAvailable = typeof d.canLaunchCodex === 'function' ? Boolean(d.canLaunchCodex()) : false;
    const codexHome = typeof d.resolveCodexHome === 'function' ? d.resolveCodexHome() : '';
    const codexCfg = readCodexConfigSummary(codexHome);
    const codexSpec = typeof d.resolveCodexSpec === 'function' ? d.resolveCodexSpec() : null;
    const codexDetail = codexAvailable
      ? (codexCfg.model
        ? ('默认模型 ' + codexCfg.model + (codexCfg.provider ? (' · ' + codexCfg.provider) : ''))
        : (codexSpec && codexSpec.resolvedPath ? path.basename(codexSpec.resolvedPath) : 'Codex CLI 就绪'))
      : '未检测到 codex 可执行文件';

    let dshDefaultModel = '';
    if (dshRpc && typeof d.getDshModelCatalog === 'function') {
      try {
        const cat = await d.getDshModelCatalog(false);
        if (cat && cat.default && cat.default.provider && cat.default.model) {
          dshDefaultModel = cat.default.provider + '::' + cat.default.model;
        }
      } catch (e) {}
    }

    const oaiProviders = typeof d.getOpenAiCompatProviders === 'function' ? d.getOpenAiCompatProviders() : [];
    const oaiAvailable = Array.isArray(oaiProviders) && oaiProviders.length > 0;
    const oaiFirst = oaiAvailable ? oaiProviders[0] : null;
    const oaiDefaultModel = oaiFirst && (oaiFirst.defaultModel || (oaiFirst.models && oaiFirst.models[0]))
      ? (oaiFirst.id + '::' + (oaiFirst.defaultModel || oaiFirst.models[0]))
      : '';
    const oaiDetail = oaiAvailable
      ? ('已配 ' + oaiProviders.length + ' 个端点（' + oaiProviders.map((p) => p.name || p.id).slice(0, 3).join(' / ') + '）')
      : '未配置（可在 config.json 配 openai_providers 或设 OPENAI_COMPAT_BASE_URL）';

    const list = [
      Object.assign({}, HARNESS_DEFS.agy, {
        available: agyAvailable,
        mode: agyAvailable ? 'stream-json' : 'unavailable',
        version: agyVersion || null,
        detail: agyAvailable ? ('agy ' + (agyVersion || 'ready') + (agyBin ? '' : '')) : '未检测到 agy CLI',
        defaultModel: typeof d.getDefaultAgyModel === 'function' ? String(d.getDefaultAgyModel() || '') : '',
      }),
      Object.assign({}, HARNESS_DEFS.dsh, {
        available: dshAvailable,
        mode: dshMode,
        version: null,
        detail: dshDefaultModel ? ('默认 ' + dshDefaultModel.split('::')[1] + ' · ' + dshDetail) : dshDetail,
        defaultModel: dshDefaultModel,
      }),
      Object.assign({}, HARNESS_DEFS.codex, {
        available: codexAvailable,
        mode: codexAvailable ? 'exec-json' : 'unavailable',
        version: null,
        detail: codexDetail,
        defaultModel: codexCfg.model || '',
        provider: codexCfg.provider || '',
      }),
      Object.assign({}, HARNESS_DEFS['openai-compat'], {
        available: oaiAvailable,
        mode: oaiAvailable ? 'http-sse' : 'unconfigured',
        version: null,
        detail: oaiDetail,
        defaultModel: oaiDefaultModel,
      }),
    ];
    for (const drv of customDrivers.values()) {
      let probed = { available: true, mode: 'plugin', detail: drv.description };
      try {
        const res = await drv.probe(Boolean(force));
        if (res && typeof res === 'object') probed = Object.assign(probed, res);
      } catch (e) {
        probed = { available: false, mode: 'error', detail: (e && e.message) || '探测失败' };
      }
      list.push({
        id: drv.id,
        label: drv.label,
        shortLabel: drv.shortLabel,
        icon: drv.icon,
        description: drv.description,
        capabilities: drv.capabilities,
        available: Boolean(probed.available),
        mode: probed.mode || 'plugin',
        version: probed.version || null,
        detail: probed.detail || drv.description,
        defaultModel: probed.defaultModel || '',
      });
    }
    cachedList = list;
    cachedAt = now;
    return list.map((item) => Object.assign({}, item));
  }

  async function listModelsForHarness(engineId, force) {
    const id = normalizeId(engineId, 'agy');
    const customDrv = customDrivers.get(id);
    if (customDrv) {
      const res = await customDrv.listModels(Boolean(force));
      return Object.assign({ engine: id, models: [], defaultModel: '', note: '' }, res || {});
    }
    if (id === 'openai-compat') {
      if (typeof d.listOpenAiCompatModels === 'function') {
        return d.listOpenAiCompatModels(Boolean(force));
      }
      return { engine: 'openai-compat', models: [], defaultModel: '', note: 'OpenAI-Compatible 驱动未挂载' };
    }
    if (id === 'agy') {
      const models = typeof d.listAgyModels === 'function' ? await d.listAgyModels(Boolean(force)) : [];
      return {
        engine: 'agy',
        models: Array.isArray(models) ? models : [],
        defaultModel: typeof d.getDefaultAgyModel === 'function' ? String(d.getDefaultAgyModel() || '') : '',
        note: 'Antigravity CLI 模型列表',
      };
    }
    if (id === 'codex') {
      const codexHome = typeof d.resolveCodexHome === 'function' ? d.resolveCodexHome() : '';
      const codexCfg = readCodexConfigSummary(codexHome);
      const models = [];
      const seen = new Set();
      if (codexCfg.model) {
        seen.add(codexCfg.model);
        models.push({ id: codexCfg.model, label: codexCfg.model + ' (config.toml 当前默认)' });
      }
      for (const preset of CODEX_PRESET_MODELS) {
        if (seen.has(preset.id)) continue;
        seen.add(preset.id);
        models.push({ id: preset.id, label: preset.label });
      }
      return {
        engine: 'codex',
        models,
        defaultModel: codexCfg.model || '',
        note: codexCfg.model
          ? ('默认沿用 ~/.codex/config.toml (' + codexCfg.model + ')，也可选其他模型临时覆写')
          : '默认沿用 ~/.codex/config.toml 配置，也可选其他模型临时覆写',
      };
    }
    let cat = null;
    if (typeof d.getDshModelCatalog === 'function') {
      try {
        cat = await d.getDshModelCatalog(Boolean(force));
      } catch (e) {}
    }
    const dshModels = [];
    const groups = Array.isArray(cat && cat.groups) ? cat.groups : [];
    for (const g of groups) {
      if (!g || !g.id || !Array.isArray(g.models)) continue;
      for (const m of g.models) {
        if (!m || !m.id) continue;
        const efforts = Array.isArray(m.reasoning && m.reasoning.efforts)
          ? m.reasoning.efforts.map((ef) => String(ef && ef.id || '')).filter(Boolean)
          : [];
        dshModels.push({
          id: String(g.id) + '::' + String(m.id),
          label: String(m.name || m.id),
          group: String(g.name || g.id),
          provider: String(g.id),
          model: String(m.id),
          efforts,
        });
      }
    }
    const defRef = (cat && cat.default && cat.default.provider && cat.default.model)
      ? (String(cat.default.provider) + '::' + String(cat.default.model))
      : '';
    return {
      engine: 'dsh',
      models: dshModels,
      defaultModel: defRef,
      note: defRef
        ? ('DSH Web 实时模型目录（当前默认：' + defRef.split('::')[1] + '）')
        : 'DSH Web 实时模型目录（未连接 DSH Web 时沿用默认模型）',
    };
  }

  function clearCache() {
    cachedList = null;
    cachedAt = 0;
  }

  return {
    order: HARNESS_ORDER,
    defs: HARNESS_DEFS,
    registerHarness,
    getDriver,
    normalizeHarnessId: normalizeId,
    getHarnessDef: getDef,
    probeAll,
    listModelsForHarness,
    buildHandoffSummary: buildHarnessHandoffSummary,
    clearCache,
  };
}

module.exports = {
  HARNESS_ORDER,
  HARNESS_DEFS,
  CODEX_PRESET_MODELS,
  normalizeHarnessId,
  getHarnessDef,
  readCodexConfigSummary,
  buildHarnessHandoffSummary,
  createHarnessRegistry,
};
