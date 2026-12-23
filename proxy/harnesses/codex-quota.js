'use strict';

/**
 * Codex CLI 订阅额度只读解析器（零外部依赖、零子进程、严禁读取或暴露任何 Token/API Key）
 *
 * 数据来源：
 * 1) ~/.codex/auth.json — 仅读取非敏感字段 `auth_mode`（如 `chatgpt`），绝不读取 `tokens` / `OPENAI_API_KEY`。
 * 2) ~/.codex/config.toml — 复用 harnesses.readCodexConfigSummary 提取非敏感 `model` / `provider`。
 * 3) ~/.codex/sessions/<YYYY>/<MM>/<DD>/rollout-*.jsonl — 倒序扫描最新会话尾段，提取最近一条含
 *    `rate_limits`（primary 5h 窗口 + secondary 7d 周窗口 + plan_type）的 `token_count` 事件。
 */

const fs = require('fs');
const path = require('path');
const harnessesMod = require('./index');

const MAX_SCAN_FILES = 8;
const TAIL_READ_BYTES = 192 * 1024;

function readNonSecretAuthMode(codexHome) {
  if (!codexHome) return '';
  const authPath = path.join(codexHome, 'auth.json');
  try {
    if (!fs.existsSync(authPath)) return '';
    const parsed = JSON.parse(fs.readFileSync(authPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && typeof parsed.auth_mode === 'string') {
      return parsed.auth_mode.trim().toLowerCase();
    }
  } catch (e) {}
  return '';
}

function listRecentRolloutFiles(codexHome, maxFiles) {
  const out = [];
  if (!codexHome) return out;
  const sessDir = path.join(codexHome, 'sessions');
  if (!fs.existsSync(sessDir)) return out;

  function walk(dir, depth) {
    if (depth > 4) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile() && /\.jsonl$/i.test(ent.name)) {
        try {
          const st = fs.statSync(full);
          out.push({ path: full, mtimeMs: st.mtimeMs || 0, size: st.size || 0 });
        } catch (e) {}
      }
    }
  }

  walk(sessDir, 0);
  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return out.slice(0, Math.max(1, maxFiles || MAX_SCAN_FILES));
}

function readTailText(filePath, maxBytes) {
  let fd = null;
  try {
    const st = fs.statSync(filePath);
    const size = st.size || 0;
    if (size <= 0) return '';
    const readLen = Math.min(size, maxBytes || TAIL_READ_BYTES);
    const offset = Math.max(0, size - readLen);
    const buf = Buffer.alloc(readLen);
    fd = fs.openSync(filePath, 'r');
    const bytesRead = fs.readSync(fd, buf, 0, readLen, offset);
    return buf.subarray(0, bytesRead).toString('utf8');
  } catch (e) {
    return '';
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (e) {}
    }
  }
}

function normalizeCodexWindow(rawWin, fallbackMinutes, nowMs) {
  if (!rawWin || typeof rawWin !== 'object') return null;
  const usedRaw = rawWin.used_percent != null ? Number(rawWin.used_percent) : NaN;
  if (!Number.isFinite(usedRaw)) return null;
  const usedClamped = Math.max(0, Math.min(100, usedRaw));
  const resetsAtSec = Number(rawWin.resets_at) || 0;
  const resetMs = resetsAtSec > 0 ? (resetsAtSec > 1e12 ? resetsAtSec : resetsAtSec * 1000) : 0;
  const resetExpired = Boolean(resetMs > 0 && resetMs <= nowMs);
  const remainingPercent = resetExpired ? 100 : Math.max(0, Math.min(100, Math.round(100 - usedClamped)));
  return {
    percent: remainingPercent,
    usedPercent: resetExpired ? 0 : Math.round(usedClamped * 10) / 10,
    windowMinutes: Number(rawWin.window_minutes) || fallbackMinutes,
    resetTime: resetMs > 0 ? new Date(resetMs).toISOString() : '',
    resetExpired,
  };
}

function extractLatestRateLimitsFromText(text) {
  const lines = String(text || '').split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line || line.indexOf('"rate_limits"') < 0) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch (e) {
      continue;
    }
    const rl = obj && obj.payload && obj.payload.rate_limits
      ? obj.payload.rate_limits
      : (obj && obj.rate_limits ? obj.rate_limits : null);
    if (rl && typeof rl === 'object' && (rl.primary || rl.secondary)) {
      return {
        rateLimits: rl,
        capturedAt: typeof obj.timestamp === 'string' ? obj.timestamp : '',
      };
    }
  }
  return null;
}

function readCodexQuotaStatus(codexHome, nowMs) {
  const now = Number(nowMs) > 0 ? Number(nowMs) : Date.now();
  const exists = Boolean(codexHome && fs.existsSync(codexHome));
  if (!exists) {
    return {
      available: false,
      signedIn: false,
      authMode: '',
      planType: '',
      model: '',
      provider: '',
      limitName: '',
      usageAvailable: false,
      fiveHour: null,
      weekly: null,
      capturedAt: '',
      note: '未检测到本地 ~/.codex 目录',
    };
  }

  const authMode = readNonSecretAuthMode(codexHome);
  const cfgSummary = harnessesMod.readCodexConfigSummary(codexHome);
  const files = listRecentRolloutFiles(codexHome, MAX_SCAN_FILES);

  let found = null;
  for (const f of files) {
    const tail = readTailText(f.path, TAIL_READ_BYTES);
    const hit = extractLatestRateLimitsFromText(tail);
    if (hit) {
      found = hit;
      break;
    }
  }

  const rl = found ? found.rateLimits : null;
  const fiveHour = rl ? normalizeCodexWindow(rl.primary, 300, now) : null;
  const weekly = rl ? normalizeCodexWindow(rl.secondary, 10080, now) : null;
  const planType = rl && rl.plan_type ? String(rl.plan_type).trim() : '';
  const limitName = rl && rl.limit_name ? String(rl.limit_name).trim() : '';
  const usageAvailable = Boolean(fiveHour || weekly);
  const signedIn = Boolean(authMode === 'chatgpt' || usageAvailable);

  return {
    available: true,
    signedIn,
    authMode: authMode || (usageAvailable ? 'chatgpt' : ''),
    planType,
    model: cfgSummary.model || '',
    provider: cfgSummary.provider || '',
    limitName,
    usageAvailable,
    fiveHour,
    weekly,
    capturedAt: found ? (found.capturedAt || '') : '',
    note: usageAvailable
      ? ('来自 Codex 最近一次回合快照' + (planType ? ('（' + planType + ' 订阅）') : ''))
      : (signedIn ? '已登录 Codex，尚无本地额度快照（发起一次 Codex 对话后自动刷新）' : '未登录 Codex ChatGPT 订阅'),
  };
}

module.exports = {
  readCodexQuotaStatus,
  extractLatestRateLimitsFromText,
  normalizeCodexWindow,
};
