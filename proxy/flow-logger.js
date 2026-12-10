// flow-logger.js — 全工作室每日流程运行日志模块（决策 #45 · 零第三方依赖 · 零 Token）
// 特性：
//   1. 每日按 YYYY-MM-DD 自动切分文件（UTF-8 无 BOM）：
//      - 中台全局总流水账：<studioDir>/SimpleFileBrain/ProjectManager/FlowLogs/流程日志-YYYY-MM-DD.md
//      - 子项目独立流水账：<studioDir>/<projectName>/SimpleFileBrain/ProjectManager/FlowLogs/流程日志-YYYY-MM-DD.md（当事件归属子项目且目录存在时双写）
//   2. 严格 1 行 1 事件，自动压缩换行与超长摘要（<= 160 字符）；
//   3. 全部写入经由 atomic-file-store.js（按路径串行队列 + .tmp 原子替换 + Windows NTFS 重试），并发零撕裂；
//   4. 任何磁盘/权限异常静默降级不抛错，支持 DSH_NO_FLOW_LOG=1 与 disableFlowLog 隔离单测。
'use strict';

const fs = require('fs');
const path = require('path');
const atomicStore = require('./atomic-file-store');

const SAFE_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SAFE_PROJECT_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DEFAULT_MAX_SUMMARY_CHARS = 160;

function pad2(n) {
  return n < 10 ? '0' + n : '' + n;
}

function formatYmd(ms) {
  const d = new Date(ms != null ? ms : Date.now());
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function formatHms(ms) {
  const d = new Date(ms != null ? ms : Date.now());
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}

function isValidCalendarDate(dateStr) {
  if (!SAFE_DATE_RE.test(String(dateStr || ''))) return false;
  const parts = String(dateStr).split('-').map(Number);
  const year = parts[0];
  const month = parts[1];
  const day = parts[2];
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(year, month - 1, day);
  return dt.getFullYear() === year && (dt.getMonth() + 1) === month && dt.getDate() === day;
}

function formatDurationHuman(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return '0s';
  const totalSec = Math.round(n / 1000);
  if (totalSec < 60) return totalSec + 's';
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return mins + 'm' + pad2(secs) + 's';
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return hours + 'h' + pad2(remMins) + 'm';
}

function sanitizeSingleLineSummary(raw, maxLen) {
  const limit = Number(maxLen) > 20 ? Math.floor(Number(maxLen)) : DEFAULT_MAX_SUMMARY_CHARS;
  const collapsed = String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!collapsed) return '-';
  if (collapsed.length <= limit) return collapsed;
  return collapsed.slice(0, limit - 1) + '…';
}

function sanitizeTagToken(raw, fallback) {
  const clean = String(raw || '')
    .replace(/[\r\n\t[\]·]+/g, ' ')
    .replace(/\s+/g, '')
    .trim()
    .slice(0, 32);
  return clean || fallback;
}

function buildFlowLogHeader(dateStr, projectName) {
  const titlePrefix = projectName ? (projectName + ' 流程运行日志') : '工作室流程运行日志';
  return [
    '# ' + titlePrefix + ' — ' + dateStr,
    '',
    '> 由 `dsh-remote` 自动记录（零 Token · 每行 1 事件），反映全工作室调度、派单、验收、回调、哨兵唤醒与归档全过程。',
    '',
  ].join('\n');
}

function formatFlowEventLine({ ts, scope, action, summary }) {
  const timeStr = formatHms(ts);
  const safeScope = sanitizeTagToken(scope, '中台');
  const safeAction = sanitizeTagToken(action, '事件');
  const safeSummary = sanitizeSingleLineSummary(summary, DEFAULT_MAX_SUMMARY_CHARS);
  return '- `' + timeStr + '` [' + safeScope + '·' + safeAction + '] ' + safeSummary;
}

function resolveFlowLogTarget(studioDir, dateStr, projectName) {
  const root = String(studioDir || '').trim();
  if (!root) return null;
  if (!isValidCalendarDate(dateStr)) return null;
  const prj = String(projectName || '').trim();
  if (prj && !SAFE_PROJECT_RE.test(prj)) return null;

  const fileName = '流程日志-' + dateStr + '.md';
  if (!prj) {
    const rel = 'SimpleFileBrain/ProjectManager/FlowLogs/' + fileName;
    return {
      project: '',
      filePath: path.join(root, 'SimpleFileBrain', 'ProjectManager', 'FlowLogs', fileName),
      relativePath: rel,
    };
  }
  const subBrainDir = path.join(root, prj, 'SimpleFileBrain');
  const rel = prj + '/SimpleFileBrain/ProjectManager/FlowLogs/' + fileName;
  return {
    project: prj,
    subBrainDir,
    filePath: path.join(subBrainDir, 'ProjectManager', 'FlowLogs', fileName),
    relativePath: rel,
  };
}

/**
 * 从任意 Agent_Inbox 路径反推工作室根目录与项目名（兼容中台与内嵌 <Project>/SimpleFileBrain/Agent_Inbox）。
 */
function resolveStudioAndProjectFromInbox(inboxDir, explicitProject) {
  const prj = String(explicitProject || '').trim();
  if (!inboxDir) return { studioDir: '', project: prj };
  const resolved = path.resolve(inboxDir);
  const parent1 = path.dirname(resolved); // SimpleFileBrain
  const parent1Base = path.basename(parent1);
  if (parent1Base.toLowerCase() === 'simplefilebrain') {
    const container = path.dirname(parent1);
    const grandParent = path.dirname(container);
    // 若上上级存在中台 SimpleFileBrain，说明当前是 <studioDir>/<Project>/SimpleFileBrain/Agent_Inbox
    if (grandParent && grandParent !== container && fs.existsSync(path.join(grandParent, 'SimpleFileBrain'))) {
      return { studioDir: grandParent, project: prj || path.basename(container) };
    }
    return { studioDir: container, project: prj };
  }
  if (/^SimpleFileBrain_(.+)$/i.test(parent1Base)) {
    const m = /^SimpleFileBrain_(.+)$/i.exec(parent1Base);
    return { studioDir: path.dirname(parent1), project: prj || (m ? m[1] : '') };
  }
  return { studioDir: '', project: prj };
}

function createFlowLogger(options) {
  const opts = options || {};
  const getStudioDir = typeof opts.getStudioDir === 'function'
    ? opts.getStudioDir
    : () => String(opts.studioDir || '');
  const nowFn = typeof opts.nowFn === 'function' ? opts.nowFn : () => Date.now();
  const log = typeof opts.log === 'function'
    ? opts.log
    : (msg) => { try { console.warn(msg); } catch (e) {} };
  const disableFlowLog = Boolean(opts.disableFlowLog);

  function isDisabled() {
    return disableFlowLog || process.env.DSH_NO_FLOW_LOG === '1';
  }

  function buildWriteTargets(ts, projectName) {
    const studioDir = String(getStudioDir() || '').trim();
    if (!studioDir) return [];
    const dateStr = formatYmd(ts);
    const targets = [];

    const coreTarget = resolveFlowLogTarget(studioDir, dateStr, '');
    if (coreTarget) {
      targets.push({
        filePath: coreTarget.filePath,
        relativePath: coreTarget.relativePath,
        header: buildFlowLogHeader(dateStr, ''),
      });
    }

    const cleanPrj = String(projectName || '').trim();
    if (cleanPrj && SAFE_PROJECT_RE.test(cleanPrj)) {
      const subTarget = resolveFlowLogTarget(studioDir, dateStr, cleanPrj);
      if (subTarget && subTarget.subBrainDir && fs.existsSync(subTarget.subBrainDir)) {
        targets.push({
          filePath: subTarget.filePath,
          relativePath: subTarget.relativePath,
          header: buildFlowLogHeader(dateStr, cleanPrj),
        });
      }
    }
    return targets;
  }

  function buildUpdater(header, line) {
    return (existing, exists) => {
      if (!exists || !existing || !existing.trim()) {
        return header + '\n' + line + '\n';
      }
      const normalized = existing.replace(/\r\n/g, '\n');
      const sep = normalized.endsWith('\n') ? '' : '\n';
      return normalized + sep + line + '\n';
    };
  }

  async function appendEvent(params) {
    if (isDisabled()) {
      return { ok: true, skipped: 'disabled', writtenFiles: [], line: '' };
    }
    try {
      const p = params || {};
      const ts = p.ts != null ? Number(p.ts) : nowFn();
      const projectName = String(p.project || '').trim();
      const scope = p.scope || (projectName || '中台');
      const line = formatFlowEventLine({
        ts,
        scope,
        action: p.action || '事件',
        summary: p.summary || '',
      });
      const targets = buildWriteTargets(ts, projectName);
      if (targets.length === 0) {
        return { ok: true, skipped: 'no-studio-dir', writtenFiles: [], line };
      }

      const writtenFiles = [];
      for (const target of targets) {
        try {
          await atomicStore.atomicUpdateFile(target.filePath, buildUpdater(target.header, line), { encoding: 'utf8' });
          writtenFiles.push(target.filePath);
        } catch (writeErr) {
          log('[flow-logger] 写入失败（已静默降级）' + target.filePath + ': ' + (writeErr && writeErr.message));
        }
      }
      return { ok: writtenFiles.length > 0, writtenFiles, line };
    } catch (err) {
      log('[flow-logger] appendEvent 异常（已静默降级）: ' + (err && err.message));
      return { ok: false, writtenFiles: [], line: '', error: err && err.message };
    }
  }

  function appendEventSync(params) {
    if (isDisabled()) {
      return { ok: true, skipped: 'disabled', writtenFiles: [], line: '' };
    }
    try {
      const p = params || {};
      const ts = p.ts != null ? Number(p.ts) : nowFn();
      const projectName = String(p.project || '').trim();
      const scope = p.scope || (projectName || '中台');
      const line = formatFlowEventLine({
        ts,
        scope,
        action: p.action || '事件',
        summary: p.summary || '',
      });
      const targets = buildWriteTargets(ts, projectName);
      if (targets.length === 0) {
        return { ok: true, skipped: 'no-studio-dir', writtenFiles: [], line };
      }

      const writtenFiles = [];
      for (const target of targets) {
        try {
          atomicStore.atomicUpdateFileSync(target.filePath, buildUpdater(target.header, line), { encoding: 'utf8' });
          writtenFiles.push(target.filePath);
        } catch (writeErr) {
          log('[flow-logger] 同步写入失败（已静默降级）' + target.filePath + ': ' + (writeErr && writeErr.message));
        }
      }
      return { ok: writtenFiles.length > 0, writtenFiles, line };
    } catch (err) {
      log('[flow-logger] appendEventSync 异常（已静默降级）: ' + (err && err.message));
      return { ok: false, writtenFiles: [], line: '', error: err && err.message };
    }
  }

  function readFlowLog(params) {
    const p = params || {};
    const dateStr = p.date ? String(p.date).trim() : formatYmd(nowFn());
    if (!isValidCalendarDate(dateStr)) {
      return { ok: false, statusCode: 400, error: '无效日期格式，须为合法的 YYYY-MM-DD' };
    }
    const prj = String(p.project || '').trim();
    if (prj && !SAFE_PROJECT_RE.test(prj)) {
      return { ok: false, statusCode: 400, error: '无效项目名（仅允许字母、数字、下划线与连字符）' };
    }
    const studioDir = String(getStudioDir() || '').trim();
    if (!studioDir) {
      return { ok: false, statusCode: 404, error: '未配置工作室根目录' };
    }
    const target = resolveFlowLogTarget(studioDir, dateStr, prj);
    if (!target) {
      return { ok: false, statusCode: 400, error: '无法解析日志目标路径' };
    }
    const exists = fs.existsSync(target.filePath);
    let content = '';
    if (exists) {
      try {
        content = fs.readFileSync(target.filePath, 'utf8');
      } catch (e) {
        return { ok: false, statusCode: 500, error: '读取流程日志失败：' + e.message };
      }
    }
    const eventLines = content
      ? content.replace(/\r\n/g, '\n').split('\n').filter((ln) => ln.startsWith('- `'))
      : [];
    return {
      ok: true,
      date: dateStr,
      project: prj,
      exists,
      filePath: target.filePath,
      relativePath: target.relativePath,
      lineCount: eventLines.length,
      content,
    };
  }

  return {
    appendEvent,
    appendEventSync,
    readFlowLog,
  };
}

module.exports = {
  createFlowLogger,
  formatYmd,
  formatHms,
  formatDurationHuman,
  isValidCalendarDate,
  sanitizeSingleLineSummary,
  buildFlowLogHeader,
  formatFlowEventLine,
  resolveFlowLogTarget,
  resolveStudioAndProjectFromInbox,
  SAFE_DATE_RE,
  SAFE_PROJECT_RE,
};
