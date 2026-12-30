'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bus = require('./bus');
const retryPolicy = require('./retry-policy');
const atomicStore = require('./atomic-file-store');
const flowLoggerMod = require('./flow-logger');

const DEFAULT_POLL_MS = 12000;
const DEFAULT_MAX_BUSY_WAIT_MS = 15 * 60 * 1000;
const BUSY_AUDIT_THROTTLE_MS = 60 * 1000;

function isRoleBusyDispatchError(err) {
  const msg = String((err && err.message) || err || '');
  return /(?:正在执行中|仍在执行中|当前回合仍在执行中|\bbusy\b)/i.test(msg);
}
const DEFAULT_CMD_POLL_MS = 2500;
const DEFAULT_MAX_RETRIES_PER_TICKET = 4; // 首轮 + 最多 3 次渐进退避断点续跑
const DEFAULT_MAX_TOTAL_DISPATCHES = 10;
const DEFAULT_MAX_CONCURRENCY = 2;
const DEFAULT_MAX_CONSECUTIVE_FAILURES = 4;
const DEFAULT_MAX_SAME_PENDING_RECEIPT_REVIEWS = 2;
const DEFAULT_RESTART_RESUME_DELAY_MS = 15000;
const DEFAULT_MAX_RESTART_AUTO_RESUMES = 2;
const DEFAULT_WORKER_STALL_WARN_MS = 15 * 60 * 1000;
const MAX_PENDING_RUNS = 10;
const DEFAULT_QUEUE_DRAIN_DELAY_MS = 50;

const ACTIVE_STATES = new Set(['RUNNING']);
const TERMINAL_STATES = new Set(['IDLE', 'GOAL_SATISFIED', 'PAUSED_WAITING_HUMAN', 'PAUSED_BY_RESTART', 'STOPPED_BY_HUMAN', 'FUSE_TRIPPED', 'REDLINE_STOP', 'LIMIT_REACHED']);
const VALID_PRIORITY_FILTERS = new Set(['ALL', 'P0_ONLY', 'P0_P1']);
const DEFAULT_PREFERRED_REVIEW_ROLE = 'PM_Ops';
const FALLBACK_REVIEW_ROLE = 'PM';
const ACCEPTANCE_MARKER_RE = /(?:验收|提请验收|复测|汇总汇报|阶段汇报|acceptance|review)/i;

function escapeRegExp(s) {
  return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isAckedOrDoneReceipt(t) {
  if (!t) return true;
  if (t.status !== 'PENDING') return true;
  const pmSt = String(t.pm_status || '').trim().replace(/^[`'"\s]+/, '');
  if (pmSt && /^\[?\s*(?:DONE|ACKED|CLOSED|APPROVED|REJECTED)\b/i.test(pmSt)) return true;
  return false;
}

function receiptMatchesScopedId(receipt, scopedId) {
  const sid = String(scopedId || '').trim();
  if (!sid || !receipt) return false;
  if (receipt.id === sid) return true;
  const hay = [receipt.id, receipt.title, receipt.detail, receipt.ref, receipt.reply].join(' ');
  if (hay.includes(sid)) return true;
  const stem = sid.replace(/^T-/i, '');
  if (stem && stem !== sid) {
    const stemRe = new RegExp('(?:^|[^A-Za-z0-9])R-' + escapeRegExp(stem) + '(?:$|[^A-Za-z0-9])', 'i');
    if (stemRe.test(String(receipt.id || ''))) return true;
  }
  return false;
}

function buildPendingReceiptSignature(tickets) {
  return (tickets || [])
    .map((t) => String((t && t.id) || '').trim())
    .filter(Boolean)
    .sort()
    .join(',');
}

function formatDateYmd(ms) {
  const d = new Date(ms || Date.now());
  const pad = (x) => (x < 10 ? '0' + x : '' + x);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

function formatDateTime(ms) {
  const d = new Date(ms || Date.now());
  const pad = (x) => (x < 10 ? '0' + x : '' + x);
  return (
    formatDateYmd(ms) + ' ' +
    pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds())
  );
}

// 对齐 Agent工作纪律.md 第 5 条：夜班时段 22:00 - 10:00
function resolveEffectiveMode(mode, nowMs) {
  const m = String(mode || 'auto').toLowerCase();
  if (m === 'night') return 'night';
  if (m === 'day') return 'day';
  const hour = new Date(nowMs || Date.now()).getHours();
  return (hour >= 22 || hour < 10) ? 'night' : 'day';
}

function resolveNightLogFile(inboxDir, nowMs) {
  if (!inboxDir) return '';
  const pmDir = path.join(path.dirname(inboxDir), 'ProjectManager');
  return path.join(pmDir, '夜班-' + formatDateYmd(nowMs || Date.now()) + '.md');
}

function normalizeDomainPath(p) {
  const s = String(p || '').trim();
  if (!s) return 'default';
  const resolved = path.resolve(s);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function sanitizeExplicitWriteDomain(rawValue) {
  const cleaned = String(rawValue || '')
    .trim()
    .replace(/^[`'"\s]+|[`'"\s]+$/g, '')
    .toLowerCase();
  if (!cleaned) return '';
  return /^[a-z0-9][a-z0-9:_-]{1,79}$/.test(cleaned) ? cleaned : '';
}

function normalizeWriteDomain(domain) {
  return String(domain || '').trim().toLowerCase().replace(/:+$/, '');
}

/**
 * 决策 #156：细粒度层级写域冲突判定。
 * - 任一写域为空 -> false（不冲突）；
 * - 同名写域（如 code:ftengine:editor vs code:ftengine:editor）-> true（严格互斥）；
 * - 祖先/子域前缀关系（如根域 code:ftengine 与任意子域 code:ftengine:render/systems/editor/core，或更深层嵌套）-> true（严格互斥）；
 * - 同级兄弟子域（如 code:ftengine:render vs code:ftengine:systems vs code:ftengine:editor vs code:ftengine:core vs code:tools）-> false（允许真并行）。
 */
function writeDomainsConflict(a, b) {
  const na = normalizeWriteDomain(a);
  const nb = normalizeWriteDomain(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.startsWith(nb + ':') || nb.startsWith(na + ':')) return true;
  return false;
}

function hasConflictingWriteDomain(activeDomains, candidateDomain) {
  const cand = normalizeWriteDomain(candidateDomain);
  if (!cand || !activeDomains) return false;
  for (const existing of activeDomains) {
    if (writeDomainsConflict(existing, cand)) return true;
  }
  return false;
}

/**
 * 决策 #31 + 决策 #49 + 决策 #150 + 决策 #156：正交角色写域与中台分仓/细粒度子目录真并发写域解析。
 * - 若工单元数据显式标注 `write_domain:`（如 `code:ftengine:render` / `code:ftengine:editor` / `code:ftengine`），经安全清洗后最高优先采信；
 * - 中台共享专家按真实仓库/子域职责区分默认写域，消除根 cwd = openGamePrj 上的伪碰撞：
 *     FTEngineMaster / FTEngineQA -> code:ftengine
 *     FTEngineSystems             -> code:ftengine:systems
 *     TechArt                     -> design:ux（工单显式标 write_domain: code:ftengine:* 时按层级写域判定互斥/并行）
 *     ToolsDev                    -> code:tools
 *     AssetDev                    -> assets:sharedassets
 *     WorldWriter                 -> lore:worldlore
 *     PM / PM_Ops                 -> pm:<brain>
 * - 子项目与游戏仓仍按同仓 `code:<projectCwd>` 严格互斥，绝不放松单仓防冲突红线！
 */
function resolveRoleWriteDomain(roleId, cwd, brainDir, studioRoot, ticket) {
  let effectiveBrainDir = brainDir;
  let effectiveTicket = ticket;
  if (brainDir && typeof brainDir === 'object') {
    effectiveTicket = brainDir;
    effectiveBrainDir = '';
  } else if (studioRoot && typeof studioRoot === 'object') {
    effectiveTicket = studioRoot;
  }

  const explicitDomain = sanitizeExplicitWriteDomain(
    effectiveTicket && (effectiveTicket.write_domain || effectiveTicket.writeDomain)
  );
  if (explicitDomain) return explicitDomain;

  const rid = String(roleId || '').trim();
  const cwdKey = normalizeDomainPath(cwd);
  const brainKey = normalizeDomainPath(effectiveBrainDir || cwd);

  if (/^(?:PM|PM_Ops(?:_|$))/i.test(rid)) return 'pm:' + brainKey;
  if (/^(?:Designer(?:_|$)|GameDesigner$|GD(?:_|$))/i.test(rid)) return 'design:' + brainKey;
  if (/^TechArt$/i.test(rid)) return 'design:ux';
  if (/^(?:Art(?:_|$)|ArtDirector$)/i.test(rid)) return 'art:' + brainKey;
  if (/^QA(?:_|$)/i.test(rid)) return 'qa:' + brainKey;
  if (/^WorldWriter$/i.test(rid)) return 'lore:worldlore';
  if (/^AssetDev$/i.test(rid)) return 'assets:sharedassets';
  if (/^FTEngineSystems$/i.test(rid)) return 'code:ftengine:systems';
  if (/^FTEngine(?:Master|QA)$/i.test(rid)) return 'code:ftengine';
  if (/^ToolsDev$/i.test(rid)) return 'code:tools';
  if (/^(?:Dev(?:_|$)|FeiTuGame|FeiTuTeam|FeiTuFortress|FeiTuCart)/i.test(rid)) {
    return 'code:' + cwdKey;
  }
  // 未知角色采取保守策略，归入 code:<cwd> 域防止同仓双写
  return 'code:' + cwdKey;
}

function appendNightDecisionRecord(nightLogFile, record) {
  if (!nightLogFile) throw new Error('夜班日志路径为空');
  const nowStr = formatDateTime(Date.now()).slice(0, 16);
  const ticketRef = record && record.ticketId ? ('\n- **关联工单**：`' + String(record.ticketId).trim() + '`') : '';
  const problem = String((record && record.problem) || '（待补充）').trim();
  const analysis = String((record && record.analysis) || '（待补充）').trim();
  const decision = String((record && record.decision) || '（待补充）').trim();
  const block = [
    '## 夜班决策记录（' + nowStr + '）' + ticketRef,
    '',
    '- **问题描述**：' + problem,
    '- **分析过程**：' + analysis,
    '- **决定**：' + decision,
    '',
  ].join('\n');

  atomicStore.atomicUpdateFileSync(nightLogFile, (cur, exists) => {
    if (!exists || !cur) {
      const header = '# 夜班自主决策记录（' + formatDateYmd(Date.now()) + '）\n\n> 依据 `Agent工作纪律.md` 第 5 条（22:00 - 10:00）与《有界自治驱动与夜班模式规范》自动归档，晨间随战报一并呈交人类复核。\n\n';
      return header + block;
    }
    const sep = cur.endsWith('\n\n') ? '' : (cur.endsWith('\n') ? '\n' : '\n\n');
    return cur + sep + block;
  });
  return nightLogFile;
}

function readJsonFileSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (e) {
    return null;
  }
}

function readRecentJsonl(filePath, limit) {
  const max = Math.max(1, Math.min(200, Number(limit) || 30));
  try {
    if (!filePath || !fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    if (!raw) return [];
    const lines = raw.split(/\r?\n/).slice(-max);
    const out = [];
    for (const line of lines) {
      try { out.push(JSON.parse(line)); } catch (e) {}
    }
    return out;
  } catch (e) {
    return [];
  }
}

function clampInt(val, defVal, minVal, maxVal) {
  const n = parseInt(val, 10);
  if (!Number.isFinite(n)) return defVal;
  return Math.max(minVal, Math.min(maxVal, n));
}

function normalizeStringList(input) {
  if (!input) return [];
  const rawList = Array.isArray(input) ? input : String(input).split(/[,\s]+/);
  const out = [];
  const seen = new Set();
  for (const item of rawList) {
    const clean = String(item || '').trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function normalizePriorityFilter(val) {
  const up = String(val || 'ALL').trim().toUpperCase();
  return VALID_PRIORITY_FILTERS.has(up) ? up : 'ALL';
}

function ticketMatchesScope(ticket, scope) {
  const sc = scope || {};
  const ticketIds = Array.isArray(sc.ticketIds) ? sc.ticketIds : [];
  const roles = Array.isArray(sc.roles) ? sc.roles : [];
  const priFilter = normalizePriorityFilter(sc.priorityFilter);

  if (ticketIds.length > 0) {
    return ticketIds.includes(ticket.id);
  }
  const roleId = ticket.to || ticket.inboxRole;
  if (roles.length > 0 && !roles.includes(roleId)) {
    return false;
  }
  if (priFilter === 'P0_ONLY' && ticket.priority !== 'P0') {
    return false;
  }
  if (priFilter === 'P0_P1' && ticket.priority !== 'P0' && ticket.priority !== 'P1') {
    return false;
  }
  return true;
}

function createAutoDriver(deps) {
  const projectName = String(deps.projectName || '').trim();
  const slotId = projectName || 'core';
  const getInboxDir = deps.getInboxDir;
  const resolveSlotBrainFolder = () => {
    if (!projectName) return 'SimpleFileBrain';
    if (deps.brainRelPath) return String(deps.brainRelPath).trim() || (projectName + '/SimpleFileBrain');
    try {
      const ib = typeof getInboxDir === 'function' ? String(getInboxDir() || '') : '';
      if (ib) {
        const parentName = path.basename(path.dirname(path.resolve(ib)));
        if (parentName.toLowerCase() === ('simplefilebrain_' + projectName).toLowerCase()) {
          return parentName;
        }
      }
    } catch (e) {}
    return projectName + '/SimpleFileBrain';
  };
  const brainFolder = resolveSlotBrainFolder();
  const cliProjectFlag = projectName ? (' --project ' + projectName) : '';
  const preferredReviewRole = String(
    deps.defaultReviewRoleId || (projectName ? ('PM_Ops_' + projectName) : DEFAULT_PREFERRED_REVIEW_ROLE)
  ).trim();
  const getProjects = deps.getProjects;
  const hasRoleSession = typeof deps.hasRoleSession === 'function' ? deps.hasRoleSession : null;
  const dispatchRolePrompt = deps.dispatchRolePrompt; // ({ roleId, prompt, ticketId }) => { sessionId, cwd, session }
  const getSessionById = deps.getSessionById;         // (sessionId) => session | null
  const cancelSession = deps.cancelSession;           // (sessionId) => void
  const nowFn = deps.nowFn || (() => Date.now());
  const log = deps.log || (() => {});
  const rootDir = deps.rootDir || path.resolve(__dirname, '..');
  const defaultLogName = projectName ? ('auto-driver-log-' + projectName + '.jsonl') : 'auto-driver-log.jsonl';
  const logFile = deps.logFile || path.join(rootDir, 'tmp', defaultLogName);
  const queueDrainDelayMs = deps.queueDrainDelayMs != null
    ? Math.max(0, Number(deps.queueDrainDelayMs) || 0)
    : DEFAULT_QUEUE_DRAIN_DELAY_MS;
  const restartResumeDelayMs = deps.restartResumeDelayMs != null
    ? Math.max(0, Number(deps.restartResumeDelayMs) || 0)
    : DEFAULT_RESTART_RESUME_DELAY_MS;
  const maxRestartAutoResumes = clampInt(
    deps.maxRestartAutoResumes,
    DEFAULT_MAX_RESTART_AUTO_RESUMES,
    0,
    10
  );
  const autoResumeOnRestart = deps.autoResumeOnRestart !== false;
  const workerStallWarnMs = deps.workerStallWarnMs != null && Number.isFinite(Number(deps.workerStallWarnMs))
    ? Math.max(0, Number(deps.workerStallWarnMs))
    : DEFAULT_WORKER_STALL_WARN_MS;
  let drainTimer = null;
  let restartResumeTimer = null;
  let pendingRestartResumedBanner = false;
  let stallAlertedKeys = new Set();
  let shuttingDown = false;
  const cmdPollMs = clampInt(deps.cmdPollMs, DEFAULT_CMD_POLL_MS, 500, 15000);
  let restartRecovery = {
    triggeredOnStartup: false,
    action: 'none',
    slotId,
    projectName,
    runId: '',
    previousStatus: '',
    currentStatus: 'IDLE',
    autoResumeCount: 0,
    maxAutoResumes: maxRestartAutoResumes,
    pausedAt: 0,
    scheduledResumeAt: 0,
    resumedAt: 0,
    pmNoticeId: '',
    reason: '',
  };

  let pollTimer = null;
  let cmdTimer = null;
  let ticking = false;
  let processingCmd = false;
  let needsPmReview = false;
  let lastReviewHint = '';
  let lastDispatchKind = '';
  let dispatchedWorkerRoles = new Set();
  const maxSamePendingReceiptReviews = clampInt(
    deps.maxSamePendingReceiptReviews,
    DEFAULT_MAX_SAME_PENDING_RECEIPT_REVIEWS,
    1,
    5
  );
  let pendingReceiptReviewCounts = new Map();
  let deferredWorkerTickets = new Map();
  let deferredWorkerRoles = new Set();
  let deferredDoneReviewed = false;
  const retryDelaysMs = Array.isArray(deps.retryDelaysMs) && deps.retryDelaysMs.length
    ? deps.retryDelaysMs
    : retryPolicy.DEFAULT_RETRY_DELAYS_MS;
  let pendingFatalStop = null;

  function isReviewRoleAvailable(roleId) {
    if (!roleId) return false;
    const projects = (typeof getProjects === 'function' ? getProjects() : []) || [];
    const found = projects.some((p) => p && p.id === roleId);
    if (!found) return false;
    if (hasRoleSession) {
      try {
        return Boolean(hasRoleSession(roleId));
      } catch (e) {
        return false;
      }
    }
    return true;
  }

  // 默认优先路由至槽位专属执行 PM（中台 PM_Ops / 子项目 PM_Ops_<Prj>），若未配置则平滑回退至 PM
  function resolveEffectiveReviewRoleId(requestedRoleId) {
    const raw = String(requestedRoleId || '').trim();
    const low = raw.toLowerCase();
    if (projectName) {
      if (raw && low !== 'auto') {
        if (isReviewRoleAvailable(raw)) return raw;
        if (raw === preferredReviewRole) return preferredReviewRole;
      }
      if (isReviewRoleAvailable(preferredReviewRole)) return preferredReviewRole;
      return preferredReviewRole;
    }
    if (low === 'pm') return FALLBACK_REVIEW_ROLE;
    if (!raw || low === 'auto' || low === 'pm_ops') {
      return isReviewRoleAvailable(preferredReviewRole)
        ? preferredReviewRole
        : FALLBACK_REVIEW_ROLE;
    }
    if (isReviewRoleAvailable(raw)) return raw;
    return isReviewRoleAvailable(preferredReviewRole)
      ? preferredReviewRole
      : FALLBACK_REVIEW_ROLE;
  }

  function getActiveReviewRoleId() {
    return state.reviewRoleId || resolveEffectiveReviewRoleId('');
  }

  function isPmFamilyRole(roleId) {
    return roleId === FALLBACK_REVIEW_ROLE || roleId === DEFAULT_PREFERRED_REVIEW_ROLE || roleId === preferredReviewRole || roleId === getActiveReviewRoleId();
  }

  const maxBusyWaitMs = Math.max(1000, Number(deps.maxBusyWaitMs) || DEFAULT_MAX_BUSY_WAIT_MS);
  const busyAuditThrottleMs = Number(deps.busyAuditThrottleMs) >= 0 ? Number(deps.busyAuditThrottleMs) : BUSY_AUDIT_THROTTLE_MS;
  const busyWaitMeta = {};

  function getStateFile() {
    const inboxDir = getInboxDir();
    if (!inboxDir) return path.join(rootDir, 'tmp', 'auto-driver-state.json');
    return path.join(inboxDir, 'auto-driver-state.json');
  }

  function getCommandFile() {
    const inboxDir = getInboxDir();
    if (!inboxDir) return path.join(rootDir, 'tmp', 'auto-driver-command.json');
    return path.join(inboxDir, 'auto-driver-command.json');
  }

  function normalizeRoleModels(raw) {
    const out = {};
    if (!raw) return out;
    if (typeof raw === 'string') {
      for (const part of raw.split(/[,;]+/)) {
        const idx = part.indexOf('=');
        if (idx <= 0) continue;
        const k = part.slice(0, idx).trim();
        const v = part.slice(idx + 1).trim();
        if (k && v) out[k] = v;
      }
      return out;
    }
    if (typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [k, v] of Object.entries(raw)) {
        const kk = String(k || '').trim();
        const vv = String(v || '').trim();
        if (kk && vv) out[kk] = vv;
      }
    }
    return out;
  }

  function resolveTargetModelForRole(roleId) {
    const rm = state.roleModels && typeof state.roleModels === 'object' ? state.roleModels : {};
    const rid = String(roleId || '').trim();
    if (rid) {
      if (rm[rid]) return String(rm[rid]).trim();
      const low = rid.toLowerCase();
      for (const [k, v] of Object.entries(rm)) {
        if (String(k).toLowerCase() === low && v) return String(v).trim();
      }
    }
    return String(state.targetModel || '').trim();
  }

  function makeInitialState() {
    const now = nowFn();
    const inboxDir = getInboxDir();
    return {
      runId: '',
      slotId,
      projectName,
      status: 'IDLE',
      initiator: 'HUMAN',
      reviewRoleId: resolveEffectiveReviewRoleId(''),
      mission: '',
      targetModel: '',
      targetEffort: '',
      roleModels: {},
      mode: 'auto',
      effectiveMode: resolveEffectiveMode('auto', now),
      scope: {
        priorityFilter: 'ALL',
        ticketIds: [],
        roles: [],
      },
      startedAt: 0,
      updatedAt: now,
      stoppedAt: 0,
      stopReason: '',
      signal: '',
      pmSummary: '',
      humanNotice: '',
      nightLogFile: resolveNightLogFile(inboxDir, now),
      limits: {
        maxRetriesPerTicket: DEFAULT_MAX_RETRIES_PER_TICKET,
        maxTotalDispatches: DEFAULT_MAX_TOTAL_DISPATCHES,
        maxConcurrency: DEFAULT_MAX_CONCURRENCY,
        maxConsecutiveFailures: DEFAULT_MAX_CONSECUTIVE_FAILURES,
        pollIntervalMs: DEFAULT_POLL_MS,
      },
      counters: {
        round: 0,
        totalDispatches: 0,
        consecutiveFailures: 0,
        pmReviewDispatches: 0,
        ticketAttempts: {},
        ticketRetryMeta: {},
      },
      activeDispatches: [], // [{ sessionId, roleId, ticketId, cwd, startedAt, kind, attempt }]
      stallAlerts: [],      // 当前活跃 Worker 静默卡死告警摘要（完工自动清理）
      pendingRuns: [],      // 槽位级下一波任务排队列表（FIFO，上限 MAX_PENDING_RUNS）
      queuePaused: false,
      queuePauseReason: '',
      restartAutoResumeCount: 0,
      lastRestartPausedAt: 0,
      lastRestartResumedAt: 0,
      restartRecoveryPending: false,
    };
  }

  let state = makeInitialState();

  function clearRestartResumeTimer() {
    if (restartResumeTimer) {
      clearTimeout(restartResumeTimer);
      restartResumeTimer = null;
    }
  }

  function writeStandaloneRestartPausedPmNotice(noticeId, reasonText) {
    const inboxDir = getInboxDir();
    if (!inboxDir) return { written: false, alreadyExists: false, file: '' };
    const pmInboxFile = path.join(inboxDir, 'inbox-PM.md');
    const nowStr = formatDateTime(nowFn()).slice(0, 16);
    const block = [
      '### [PENDING] ' + noticeId + ' | [重启自愈暂停告警] 槽位 ' + slotId + '（' + (state.runId || 'unknown') + '）因服务重启暂停待 PM 接管',
      '- **from**: AutoDriver',
      '- **to**: PM',
      '- **priority**: P1',
      '- **created**: ' + nowStr,
      '- **ref**: `' + brainFolder + '/Agent_Inbox/auto-driver-state.json`',
      '- **detail**: 槽位 `' + slotId + '`（`runId=' + (state.runId || '') + '`）重启前处于 `RUNNING`，重启后已标为 `PAUSED_BY_RESTART`。原因：' + String(reasonText || '').replace(/[\r\n]+/g, ' ') + (state.mission ? ('；原目标：' + String(state.mission).replace(/[\r\n]+/g, ' ').slice(0, 180)) : ''),
      '- **reply**: （请 PM 核查未完工单与收件箱回执后决定续跑或收官，处理完毕改为 [DONE]）',
    ].join('\n') + '\n';
    let alreadyExists = false;
    try {
      const updRes = atomicStore.atomicUpdateFileSync(pmInboxFile, (existing, exists) => {
        const cur = exists && existing ? existing : '# 收件箱 — PM\n\n> 协议说明：见 `./README.md`\n';
        const dupRe = new RegExp('^###\\s+\\[(?:PENDING|DISPATCHED|DONE|REJECTED)\\]\\s+' + escapeRegExp(noticeId) + '\\s*\\|', 'm');
        if (dupRe.test(cur)) {
          alreadyExists = true;
          return undefined;
        }
        const eol = cur.includes('\r\n') ? '\r\n' : '\n';
        const normBlock = eol === '\r\n' ? block.replace(/\n/g, '\r\n') : block;
        const prefix = cur.length === 0 ? '' : (cur.endsWith(eol + eol) ? '' : (cur.endsWith(eol) ? eol : (eol + eol)));
        return cur + prefix + normBlock;
      });
      return { written: Boolean(updRes && updRes.written), alreadyExists, file: pmInboxFile };
    } catch (err) {
      log('[auto-driver] writeStandaloneRestartPausedPmNotice error: ' + (err && err.message));
      return { written: false, alreadyExists: false, file: pmInboxFile, error: err && err.message };
    }
  }

  function writeStandaloneWorkerStallPmNotice(alert) {
    const inboxDir = getInboxDir();
    if (!inboxDir || !alert) return { written: false, alreadyExists: false, file: '' };
    const pmInboxFile = path.join(inboxDir, 'inbox-PM.md');
    const nowStr = formatDateTime(alert.alertedAt || nowFn()).slice(0, 16);
    const elapsedTxt = flowLoggerMod.formatDurationHuman(alert.elapsedMs);
    const silentTxt = flowLoggerMod.formatDurationHuman(alert.silentMs);
    const block = [
      '### [PENDING] ' + alert.noticeId + ' | [Worker 静默卡死告警] ' + alert.roleId + ' 执行 ' + alert.ticketId + ' 已静默 ' + silentTxt,
      '- **from**: AutoDriver',
      '- **to**: PM',
      '- **priority**: P1',
      '- **created**: ' + nowStr,
      '- **ref**: `' + brainFolder + '/Agent_Inbox/auto-driver-state.json`',
      '- **detail**: 槽位 `' + alert.slotId + '`（`runId=' + alert.runId + '`）中角色 `' + alert.roleId + '` 执行工单 `' + alert.ticketId + '`（第 ' + alert.attempt + ' 次尝试，会话 `' + alert.sessionId + '`）已累计运行 ' + elapsedTxt + '，且已连续静默 ' + silentTxt + '（阈值 ' + flowLoggerMod.formatDurationHuman(workerStallWarnMs) + '）。哨兵遵循克制底线未强杀进程，请顶层 PM 第一时间排查是否子进程死锁/阻塞并决定介入方式。',
      '- **reply**: （请顶层 PM 排查该 Worker 会话状态后决定继续等待、人工疏通或取消重派，处理完毕标为 [DONE]）',
    ].join('\n') + '\n';
    let alreadyExists = false;
    try {
      const updRes = atomicStore.atomicUpdateFileSync(pmInboxFile, (existing, exists) => {
        const cur = exists && existing ? existing : '# 收件箱 — PM\n\n> 协议说明：见 `./README.md`\n';
        const dupRe = new RegExp('^###\\s+\\[(?:PENDING|DISPATCHED|DONE|REJECTED)\\]\\s+' + escapeRegExp(alert.noticeId) + '\\s*\\|', 'm');
        if (dupRe.test(cur)) {
          alreadyExists = true;
          return undefined;
        }
        const eol = cur.includes('\r\n') ? '\r\n' : '\n';
        const normBlock = eol === '\r\n' ? block.replace(/\n/g, '\r\n') : block;
        const prefix = cur.length === 0 ? '' : (cur.endsWith(eol + eol) ? '' : (cur.endsWith(eol) ? eol : (eol + eol)));
        return cur + prefix + normBlock;
      });
      return { written: Boolean(updRes && updRes.written), alreadyExists, file: pmInboxFile };
    } catch (err) {
      log('[auto-driver] writeStandaloneWorkerStallPmNotice error: ' + (err && err.message));
      return { written: false, alreadyExists: false, file: pmInboxFile, error: err && err.message };
    }
  }

  function performRestartRecovery() {
    clearRestartResumeTimer();
    if (shuttingDown || state.status !== 'PAUSED_BY_RESTART') {
      return Object.assign({}, restartRecovery);
    }
    const now = nowFn();
    state.restartRecoveryPending = false;
    const prevCount = Math.max(0, Number(state.restartAutoResumeCount) || 0);
    const effectiveMode = resolveEffectiveMode(state.mode, now);
    state.effectiveMode = effectiveMode;
    const eligiblePolicy = autoResumeOnRestart || effectiveMode === 'night';
    const allowAuto = autoResumeOnRestart && eligiblePolicy && prevCount < maxRestartAutoResumes;

    if (allowAuto) {
      state.restartAutoResumeCount = prevCount + 1;
      state.status = 'RUNNING';
      state.stopReason = '';
      state.stoppedAt = 0;
      state.lastRestartResumedAt = now;
      state.queuePaused = false;
      state.queuePauseReason = '';
      state.humanNotice = '🔄 服务重启稳态后已自动自愈续跑（第 ' + state.restartAutoResumeCount + '/' + maxRestartAutoResumes + ' 次）';
      pendingRestartResumedBanner = true;
      restartRecovery = Object.assign({}, restartRecovery, {
        action: 'auto_resumed',
        currentStatus: 'RUNNING',
        autoResumeCount: state.restartAutoResumeCount,
        maxAutoResumes: maxRestartAutoResumes,
        resumedAt: now,
        reason: state.humanNotice,
      });
      persistState();
      appendAudit('RESTART_AUTO_RESUMED', {
        slotId,
        runId: state.runId,
        restartAutoResumeCount: state.restartAutoResumeCount,
        maxRestartAutoResumes,
      });
      log('[auto-driver] auto-resumed PAUSED_BY_RESTART slot=' + slotId + ' runId=' + state.runId + ' (' + state.restartAutoResumeCount + '/' + maxRestartAutoResumes + ')');

      clearTimer();
      if (!deps.disableTimer) {
        pollTimer = setInterval(() => {
          try { tick(); } catch (e) { log('[auto-driver] tick error: ' + e.message); }
        }, state.limits.pollIntervalMs || DEFAULT_POLL_MS);
        if (typeof pollTimer.unref === 'function') pollTimer.unref();
      }
      tick();
      return Object.assign({}, restartRecovery);
    }

    const pauseReason = !autoResumeOnRestart
      ? ('已禁用重启自动续跑（autoResumeOnRestart=false），槽位 ' + slotId + ' 保持 PAUSED_BY_RESTART 并已通知 PM 接管')
      : ('服务重启自动续跑已达熔断上限（' + prevCount + '/' + maxRestartAutoResumes + '），为防死循环已保持 PAUSED_BY_RESTART 并通知 PM 介入');
    const noticeId = 'P-RESTART-PAUSED-' + slotId + '-' + (state.runId || 'unknown');
    state.stopReason = pauseReason;
    state.humanNotice = '⚠️ ' + pauseReason;
    if (state.pendingRuns.length > 0) {
      state.queuePaused = true;
      state.queuePauseReason = pauseReason;
    }
    restartRecovery = Object.assign({}, restartRecovery, {
      action: 'paused_notify_pm',
      currentStatus: 'PAUSED_BY_RESTART',
      autoResumeCount: prevCount,
      maxAutoResumes: maxRestartAutoResumes,
      pmNoticeId: noticeId,
      reason: pauseReason,
    });
    persistState();
    appendAudit('RESTART_RECOVERY_PAUSED', {
      slotId,
      runId: state.runId,
      noticeId,
      reason: pauseReason,
      restartAutoResumeCount: prevCount,
      maxRestartAutoResumes,
    });
    log('[auto-driver] restart recovery kept PAUSED_BY_RESTART (' + pauseReason + '), notifying PM via ' + noticeId);

    const notifyPayload = {
      slotId,
      projectName,
      runId: state.runId || '',
      noticeId,
      reason: pauseReason,
      mission: state.mission || '',
      reviewRoleId: getActiveReviewRoleId(),
      restartAutoResumeCount: prevCount,
      maxRestartAutoResumes,
      pausedAt: state.lastRestartPausedAt || now,
    };
    if (typeof deps.onRestartRecoveryPaused === 'function') {
      try {
        deps.onRestartRecoveryPaused(notifyPayload);
      } catch (err) {
        log('[auto-driver] onRestartRecoveryPaused hook error: ' + (err && err.message));
      }
    } else {
      writeStandaloneRestartPausedPmNotice(noticeId, pauseReason);
    }
    return Object.assign({}, restartRecovery);
  }

  function loadPersistedState() {
    const disk = readJsonFileSafe(getStateFile());
    if (!disk || typeof disk !== 'object') return;
    const prevStatus = String(disk.status || 'IDLE');
    const base = makeInitialState();
    const persistedQueue = Array.isArray(disk.pendingRuns)
      ? disk.pendingRuns.filter((x) => x && typeof x === 'object' && x.queueId).slice(0, MAX_PENDING_RUNS)
      : [];
    state = Object.assign(base, disk, {
      scope: Object.assign(base.scope, disk.scope || {}),
      limits: Object.assign(base.limits, disk.limits || {}),
      counters: Object.assign(base.counters, disk.counters || {}),
      activeDispatches: [],
      stallAlerts: [],
      pendingRuns: persistedQueue,
      queuePaused: Boolean(disk.queuePaused),
      queuePauseReason: String(disk.queuePauseReason || ''),
      restartAutoResumeCount: Math.max(0, Number(disk.restartAutoResumeCount) || 0),
      lastRestartPausedAt: Number(disk.lastRestartPausedAt) || 0,
      lastRestartResumedAt: Number(disk.lastRestartResumedAt) || 0,
      restartRecoveryPending: Boolean(disk.restartRecoveryPending),
    });
    const needsRecovery = prevStatus === 'RUNNING' || (prevStatus === 'PAUSED_BY_RESTART' && state.restartRecoveryPending);
    if (needsRecovery) {
      const now = nowFn();
      state.status = 'PAUSED_BY_RESTART';
      state.stopReason = '服务重启中断运行中槽位，已标为 PAUSED_BY_RESTART 等待稳态自愈续跑或 PM 接管';
      state.stoppedAt = now;
      state.lastRestartPausedAt = now;
      state.restartRecoveryPending = true;
      if (state.pendingRuns.length > 0) {
        state.queuePaused = true;
        state.queuePauseReason = state.stopReason;
      }
      restartRecovery = {
        triggeredOnStartup: true,
        action: 'scheduled',
        slotId,
        projectName,
        runId: state.runId || '',
        previousStatus: prevStatus,
        currentStatus: 'PAUSED_BY_RESTART',
        autoResumeCount: state.restartAutoResumeCount,
        maxAutoResumes: maxRestartAutoResumes,
        pausedAt: now,
        scheduledResumeAt: now + restartResumeDelayMs,
        resumedAt: 0,
        pmNoticeId: '',
        reason: state.stopReason,
      };
      persistState();
      appendAudit('PAUSED_BY_RESTART', {
        slotId,
        previousStatus: prevStatus,
        restartAutoResumeCount: state.restartAutoResumeCount,
        maxRestartAutoResumes,
        scheduledDelayMs: restartResumeDelayMs,
      });
      if (!deps.disableRestartAutoResumeTimer) {
        clearRestartResumeTimer();
        restartResumeTimer = setTimeout(() => {
          try {
            performRestartRecovery();
          } catch (err) {
            log('[auto-driver] performRestartRecovery error: ' + (err && err.message));
          }
        }, restartResumeDelayMs);
        if (typeof restartResumeTimer.unref === 'function') restartResumeTimer.unref();
      }
    }
  }

  function persistState() {
    const stateFile = getStateFile();
    try {
      state.updatedAt = nowFn();
      atomicStore.atomicWriteFileSync(stateFile, JSON.stringify(state, null, 2), { encoding: 'utf8' });
    } catch (e) {
      log('[auto-driver] persistState error: ' + e.message);
    }
  }

  function emitFlowLogForAudit(event, fields, ts) {
    const logger = deps && deps.flowLogger;
    const onFlowEvent = deps && typeof deps.onFlowEvent === 'function' ? deps.onFlowEvent : null;
    if (!logger && !onFlowEvent) return;
    const f = fields || {};
    const scope = projectName || '中台';
    let action = '';
    let summary = '';

    if (event === 'START') {
      action = '启动';
      summary = '驱动 ' + (state.runId || '') + ' 启动（模式=' + (state.effectiveMode || state.mode || 'day') +
        ' · 审校=' + (f.reviewRoleId || state.reviewRoleId || 'PM_Ops') +
        (f.mission ? (' · 目标=' + String(f.mission)) : '') + '）';
    } else if (event === 'DISPATCH') {
      const isPmKind = String(f.kind || '').startsWith('pm_');
      action = isPmKind ? '验收' : '派单';
      const domainTxt = f.writeDomain ? (' [' + f.writeDomain + ']') : '';
      const tidTxt = f.ticketId ? (' ' + f.ticketId) : '';
      summary = (isPmKind ? '交审 ' : '派发 ') + (f.role || '') + domainTxt + tidTxt;
    } else if (event === 'ADD_TICKETS') {
      action = '加单';
      const tList = Array.isArray(f.addedTickets) ? f.addedTickets.join(',') : '';
      const rList = Array.isArray(f.addedRoles) ? f.addedRoles.join(',') : '';
      summary = '追加续推工单 ' + (tList || '-') + (rList ? ('（角色=' + rList + '）') : '');
    } else if (event === 'WORKER_DONE') {
      action = '完工';
      summary = (f.role || '') + ' 完成 ' + (f.ticketId || '') + '（耗时 ' + flowLoggerMod.formatDurationHuman(f.durationMs) + '）';
    } else if (event === 'PM_DONE') {
      action = '验收';
      summary = (f.role || state.reviewRoleId || 'PM_Ops') + ' 完成本轮评审（耗时 ' + flowLoggerMod.formatDurationHuman(f.durationMs) + '）';
    } else if (event === 'WORKER_RETRY_SCHEDULED') {
      action = '重试';
      summary = (f.role || '') + ' ' + (f.ticketId || '') + ' 第 ' + (f.retryAttempt || 1) + '/' + (f.maxRetries || 3) +
        ' 次重试排队（原因=' + (f.reasonLabel || f.reasonCode || '异常') + '）';
    } else if (event === 'WORKER_RETRY_EXHAUSTED') {
      action = '熔断';
      summary = (f.role || '') + ' ' + (f.ticketId || '') + ' 重试耗尽放弃（' + (f.summary || f.giveUpKind || '同因熔断') + '）';
    } else if (event === 'STOP') {
      action = '停机';
      summary = '驱动 ' + (state.runId || '') + ' 结束 ' + (f.status || state.status || '') +
        (f.reason ? ('：' + String(f.reason)) : '');
    } else if (event === 'QUEUE_ENQUEUED') {
      action = '排队';
      summary = '下一波入队 ' + (f.queueId || '') + '（位次 #' + (f.position || 1) +
        (f.mission ? (' · ' + String(f.mission)) : '') + '）';
    } else if (event === 'QUEUE_DEQUEUED') {
      action = '接力';
      summary = '0ms 自动出队接力 ' + (f.queueId || '') + '（剩余 ' + (f.remainingCount || 0) + ' 条）';
    } else if (event === 'QUEUE_PAUSED') {
      action = '暂停';
      summary = '队列防雪崩暂停（上波=' + (f.stopStatus || '') + ' · 保留 ' + (f.pendingCount || 0) + ' 条）';
    } else if (event === 'QUEUE_CANCELLED' || event === 'QUEUE_CLEARED') {
      action = '撤单';
      summary = event === 'QUEUE_CLEARED'
        ? ('已清空槽位队列（移除 ' + (f.removedCount || 0) + ' 条）')
        : ('已取消排队项 ' + (f.queueId || '') + '（剩余 ' + (f.pendingCount || 0) + ' 条）');
    } else if (event === 'PENDING_RECEIPT_GATE_WAKE' || event === 'DEFERRED_WORKER_DONE_WAKE') {
      action = '验收';
      const ids = Array.isArray(f.receiptIds) ? f.receiptIds.join(',') : (Array.isArray(f.ticketIds) ? f.ticketIds.join(',') : '');
      summary = '待审回执门禁拦截假结项，唤醒 ' + (f.role || state.reviewRoleId || 'PM_Ops') + (ids ? (' 验收 ' + ids) : '');
    } else if (event === 'PENDING_RECEIPT_GUARD_STOP') {
      action = '暂停';
      const ids = Array.isArray(f.receiptIds) ? f.receiptIds.join(',') : '';
      summary = '同批待审回执复核达上限（' + (f.reviewCount || 0) + '/' + (f.maxReviews || DEFAULT_MAX_SAME_PENDING_RECEIPT_REVIEWS) + '）防死循环停机' + (ids ? ('：' + ids) : '');
    } else if (event === 'PAUSED_BY_RESTART') {
      action = '重启暂停';
      summary = '服务重启中断运行槽位 ' + (f.slotId || slotId) + '，已标 PAUSED_BY_RESTART 等待自愈续跑';
    } else if (event === 'RESTART_AUTO_RESUMED') {
      action = '自愈续跑';
      summary = '服务重启稳态后自动恢复续跑 ' + (f.slotId || slotId) + '（第 ' + (f.restartAutoResumeCount || 1) + '/' + (f.maxRestartAutoResumes || DEFAULT_MAX_RESTART_AUTO_RESUMES) + ' 次）';
    } else if (event === 'RESTART_RECOVERY_PAUSED') {
      action = '重启告警';
      summary = '重启自愈保持暂停并通知 PM（' + (f.noticeId || '') + '）：' + String(f.reason || '');
    } else if (event === 'WORKER_STALL_ALERT') {
      action = '卡死告警';
      summary = (f.roleId || f.role || '') + ' 执行 ' + (f.ticketId || '') + ' 静默 ' + flowLoggerMod.formatDurationHuman(f.silentMs) + '（已通知 PM：' + (f.noticeId || '') + '）';
    } else {
      return;
    }

    const payload = { ts, scope, action, summary, project: projectName || '' };
    try {
      if (onFlowEvent) onFlowEvent(payload);
      else if (logger && typeof logger.appendEvent === 'function') {
        logger.appendEvent(payload).catch(() => {});
      }
    } catch (e) {}
  }

  function appendAudit(event, fields) {
    try {
      const ts = nowFn();
      const entry = Object.assign({
        ts,
        time: formatDateTime(ts),
        runId: state.runId || '',
        event,
        round: state.counters.round || 0,
        mode: state.effectiveMode || resolveEffectiveMode(state.mode, ts),
      }, fields || {});
      atomicStore.atomicAppendFileSync(logFile, JSON.stringify(entry) + '\n', { encoding: 'utf8' });
      emitFlowLogForAudit(event, fields, ts);
    } catch (e) {
      log('[auto-driver] appendAudit error: ' + e.message);
    }
  }

  function clearDrainTimer() {
    if (drainTimer) {
      clearTimeout(drainTimer);
      drainTimer = null;
    }
  }

  function clearTimer() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function normalizeQueuedRun(params) {
    const p = params || {};
    const now = nowFn();
    const rawInit = String(p.initiator || (projectName ? preferredReviewRole : 'PM')).trim();
    const upInit = rawInit.toUpperCase();
    const initiator = upInit === 'PM_OPS'
      ? (projectName ? preferredReviewRole : 'PM_Ops')
      : (upInit === 'PM' ? 'PM' : (rawInit === preferredReviewRole ? preferredReviewRole : (upInit === 'HUMAN' ? 'HUMAN' : rawInit)));
    const mode = ['day', 'night', 'auto'].includes(String(p.mode || '').toLowerCase())
      ? String(p.mode).toLowerCase()
      : 'auto';
    return {
      queueId: 'q_' + now + '_' + crypto.randomBytes(3).toString('hex'),
      createdAt: now,
      project: projectName,
      initiator,
      reviewRoleId: String(p.reviewRoleId || p.reviewRole || '').trim(),
      mission: String(p.mission || '').trim().slice(0, 600),
      model: String(p.model || p.targetModel || '').trim(),
      effort: String(p.effort || p.targetEffort || '').trim(),
      roleModels: normalizeRoleModels(p.roleModels),
      mode,
      priorityFilter: normalizePriorityFilter(p.priorityFilter || p.priority),
      ticketIds: normalizeStringList(p.ticketIds || p.tickets),
      roles: normalizeStringList(p.roles),
      maxConcurrency: clampInt(p.maxConcurrency, DEFAULT_MAX_CONCURRENCY, 1, 4),
      maxTotalDispatches: clampInt(p.maxTotalDispatches, DEFAULT_MAX_TOTAL_DISPATCHES, 1, 20),
      maxRetriesPerTicket: clampInt(p.maxRetriesPerTicket, DEFAULT_MAX_RETRIES_PER_TICKET, 1, 6),
      maxConsecutiveFailures: clampInt(p.maxConsecutiveFailures, DEFAULT_MAX_CONSECUTIVE_FAILURES, 1, 6),
      pollIntervalMs: clampInt(p.pollIntervalMs, DEFAULT_POLL_MS, 2000, 60000),
    };
  }

  function maybeDrainPendingRuns(stopStatus) {
    clearDrainTimer();
    if (!Array.isArray(state.pendingRuns) || state.pendingRuns.length === 0) return;
    // 安全防雪崩护栏：仅 GOAL_SATISFIED 正常收口才允许自动接力；异常/熔断/红线/人工急停一律暂停队列
    if (stopStatus !== 'GOAL_SATISFIED') {
      state.queuePaused = true;
      state.queuePauseReason = '上波停机态为 ' + stopStatus + '，已暂停自动出队以防连锁误跑（剩余 ' + state.pendingRuns.length + ' 条）';
      persistState();
      appendAudit('QUEUE_PAUSED', {
        stopStatus,
        pendingCount: state.pendingRuns.length,
        reason: state.queuePauseReason,
      });
      log('[auto-driver] queue paused after ' + stopStatus + ' (pending=' + state.pendingRuns.length + ')');
      return;
    }
    if (shuttingDown) return;
    const executeDrain = () => {
      drainTimer = null;
      if (shuttingDown || ACTIVE_STATES.has(state.status) || state.queuePaused) return;
      if (!Array.isArray(state.pendingRuns) || state.pendingRuns.length === 0) return;
      const nextRun = state.pendingRuns.shift();
      persistState();
      appendAudit('QUEUE_DEQUEUED', {
        queueId: nextRun.queueId,
        remainingCount: state.pendingRuns.length,
        mission: nextRun.mission,
        ticketIds: nextRun.ticketIds,
      });
      try {
        start(nextRun);
      } catch (err) {
        log('[auto-driver] auto-drain start failed (' + nextRun.queueId + '): ' + err.message);
        state.pendingRuns.unshift(nextRun);
        state.queuePaused = true;
        state.queuePauseReason = '自动出队启动失败：' + err.message;
        persistState();
        appendAudit('QUEUE_PAUSED', {
          stopStatus: 'DRAIN_ERROR',
          pendingCount: state.pendingRuns.length,
          reason: state.queuePauseReason,
        });
      }
    };
    drainTimer = setTimeout(executeDrain, queueDrainDelayMs);
    if (typeof drainTimer.unref === 'function') drainTimer.unref();
  }

  function transitionStop(newStatus, reason, notice, pmSummary) {
    clearTimer();
    clearDrainTimer();
    clearRestartResumeTimer();
    state.status = newStatus;
    state.stopReason = reason || '';
    state.stoppedAt = nowFn();
    state.activeDispatches = [];
    state.stallAlerts = [];
    stallAlertedKeys = new Set();
    if (newStatus === 'GOAL_SATISFIED') {
      state.restartAutoResumeCount = 0;
      pendingRestartResumedBanner = false;
    }
    state.restartRecoveryPending = false;
    if (pmSummary) state.pmSummary = pmSummary;
    state.humanNotice = notice || reason || '';
    needsPmReview = false;
    lastReviewHint = '';
    pendingReceiptReviewCounts = new Map();
    deferredWorkerTickets = new Map();
    deferredWorkerRoles = new Set();
    deferredDoneReviewed = false;
    for (const k of Object.keys(busyWaitMeta)) delete busyWaitMeta[k];
    persistState();
    appendAudit('STOP', { status: newStatus, reason: state.stopReason });
    log('[auto-driver] stopped -> ' + newStatus + ': ' + state.stopReason);
    if (deps && typeof deps.onStop === 'function') {
      try {
        deps.onStop({
          status: newStatus,
          reason: state.stopReason,
          effectiveMode: state.effectiveMode,
          runId: state.runId,
          projectName,
          slotId,
          reviewRoleId: getActiveReviewRoleId(),
          initiator: state.initiator,
          mission: state.mission,
          pmSummary: state.pmSummary || '',
          humanNotice: state.humanNotice || '',
          stoppedAt: state.stoppedAt,
          counters: {
            round: (state.counters && state.counters.round) || 0,
            totalDispatches: (state.counters && state.counters.totalDispatches) || 0,
          },
        });
      } catch (e) {
        log('[auto-driver] onStop hook error: ' + e.message);
      }
    }
    maybeDrainPendingRuns(newStatus);
  }

  const cliScriptPath = path.join(__dirname, 'auto-driver-cli.mjs');

  function buildNightPolicyBlock(effectiveMode, nightLogPath) {
    const reviewer = getActiveReviewRoleId();
    if (effectiveMode === 'night') {
      return [
        '【当前模式：🌙 夜班托管模式（22:00 - 10:00 / 手动夜班）】',
        '- 遇到非红线需求歧义或方案二选一时，由 ' + reviewer + ' 自主权衡拍板并直接置 `[DISPATCHED]` 继续推进。',
        '- 每次自主拍板必须追加写入 `' + nightLogPath + '`（严格三段格式：`问题描述` / `分析过程` / `决定`），供晨间人类复核。',
        '- 绝不可越过的红线（触发即执行 `node "' + cliScriptPath + '" signal' + cliProjectFlag + ' --run ' + state.runId + ' --status REDLINE_STOP --summary "<原因>"`）：1）`git push --force` 或改写公开仓库历史；2）物理硬删文件（仅可移入 `.trash/`）；3）引入未授权付费凭据、改动敏感 `.env` 或放行商业/GPL 合规违禁内容。',
      ].join('\n');
    }
    return [
      '【当前模式：☀️ 白班模式】',
      '- 遇到重大方向分歧或需人类拍板的事项，保持 `[PENDING]`，调度器会自动暂停并高亮通知人类。',
    ].join('\n');
  }

  function buildPmStopProtocolBlock() {
    const reviewer = getActiveReviewRoleId();
    return [
      '【有界自治闭环与停机协议（强绑定本轮 runId：`' + state.runId + '` · 验收执行角色：`' + reviewer + '`）】',
      '- **追加下一波子单（如派 QA 复测或退修）**：先写好对应 `inbox-*.md` 为 `[DISPATCHED]`，再执行：',
      '  `node "' + cliScriptPath + '" add' + cliProjectFlag + ' --run ' + state.runId + ' --tickets <新工单ID>`',
      '- **满意收口停机**：若评估本轮目标已达标满意、全部验收闭环，请执行：',
      '  `node "' + cliScriptPath + '" signal' + cliProjectFlag + ' --run ' + state.runId + ' --status GOAL_SATISFIED --summary "<一页纸总结>"`',
      '  （或在对应工单 `reply` 中写入 `STOP[' + state.runId + ']: GOAL_SATISFIED`），调度器将立即优雅停机并通知人类查看。',
      '- Git 提交/推送仍由 ' + reviewer + ' 单口统一把关，执行角色只管开发与自测。',
      projectName
        ? ('- **子项目停机自动向上回传**：停机前请总结本轮版本/commit/QA 结果及待转中台需求清单，停机时调度器亦会自动向中台 `SimpleFileBrain/Agent_Inbox/inbox-PM_Ops.md` 写结项回执并唤醒中台 `PM_Ops`。')
        : '',
    ].filter(Boolean).join('\n');
  }

  function formatScopeSummary() {
    const sc = state.scope || {};
    const parts = [];
    if (sc.ticketIds && sc.ticketIds.length) parts.push('限定工单=[' + sc.ticketIds.join(', ') + ']');
    if (sc.roles && sc.roles.length) parts.push('限定角色=[' + sc.roles.join(', ') + ']');
    parts.push('优先级过滤=' + (sc.priorityFilter || 'ALL'));
    parts.push('验收角色=' + getActiveReviewRoleId());
    return parts.join(' · ');
  }

  function buildMissionInitPrompt() {
    const eff = state.effectiveMode;
    const reviewer = getActiveReviewRoleId();
    const nightRel = brainFolder + '/ProjectManager/夜班-' + formatDateYmd(nowFn()) + '.md';
    return [
      '【有界自治驱动启动 — ' + reviewer + ' 首轮统筹】',
      '- **本轮驱动 ID**：`' + state.runId + '`',
      '- **发起方**：' + state.initiator + ' · **作用域**：' + formatScopeSummary(),
      '- **目标（Mission）**：' + (state.mission || '巡检当前作用域内已派发工单并推进闭环验收'),
      '- **安全上限**：单单最多自动返工 `' + state.limits.maxRetriesPerTicket + '` 轮；整轮总唤醒上限 `' + state.limits.maxTotalDispatches + '` 次。',
      '',
      buildNightPolicyBlock(eff, nightRel),
      '',
      '请你作为 `' + reviewer + '` 立即评估该目标：',
      '1. 检查 `' + brainFolder + '/Agent_Inbox/` 现有工单与各角色同步档案；',
      '2. 若需执行角色开工/修复/测试，直接往对应 `inbox-<RoleId>.md` 写入 `[DISPATCHED]`（若作用域限定了 `ticketIds`，同时执行 `auto-driver-cli.mjs add' + cliProjectFlag + '` 纳入本轮作用域）；',
      '3. 若目标已经达成、无需继续派单，按下方停机协议发送 `GOAL_SATISFIED`。',
      '',
      buildPmStopProtocolBlock(),
    ].join('\n');
  }

  function buildPmReviewPrompt(pendingPmTickets, pendingOtherTickets, reasonHint) {
    const eff = state.effectiveMode;
    const reviewer = getActiveReviewRoleId();
    const nightRel = brainFolder + '/ProjectManager/夜班-' + formatDateYmd(nowFn()) + '.md';
    const pmLines = (pendingPmTickets || []).map((t) => '  - `' + t.id + '`（to ' + (t.to || t.inboxRole) + ' · from ' + t.from + '）: ' + t.title).join('\n');
    const otherLines = (pendingOtherTickets || []).map((t) => '  - `' + t.id + '`（to ' + t.to + '）: ' + t.title).join('\n');
    const inboxHint = reviewer === 'PM' ? 'inbox-PM.md' : ('inbox-' + reviewer + '.md' + (projectName ? '' : ' / inbox-PM.md'));
    return [
      '【有界自治驱动 — ' + reviewer + ' 阶段验收与下轮决策】',
      '- **本轮驱动 ID**：`' + state.runId + '` · **作用域**：' + formatScopeSummary(),
      '- **本轮目标（Mission）**：' + (state.mission || '推进作用域内工单验收闭环'),
      '- **触发原因**：' + (reasonHint || '执行角色已回报完工或存在待裁决工单'),
      pmLines ? ('- **' + inboxHint + ' 待验收工单**：\n' + pmLines) : '',
      otherLines ? ('- **作用域内待拍板 [PENDING] 工单**：\n' + otherLines) : '',
      '',
      buildNightPolicyBlock(eff, nightRel),
      '',
      '请执行以下评估动作：',
      '1. 复核刚完工角色的输出、测试与同步档案（必要时派发 `QA` 做独立复测，并用 `auto-driver-cli.mjs add' + cliProjectFlag + '` 将新工单加入本轮作用域），并按工单 v2 填写 `score (0-100)` 与 `review_swot`；',
      '2. 若未达标或仍有下一环，更新对应收件箱为 `[DISPATCHED]` 进入下一波；',
      '3. 统一把关需提交的仓库 Git commit/push；',
      '4. 若本轮目标已达标满意且队列清空，按下方协议发送 `GOAL_SATISFIED` 优雅停机并输出一页纸战报。',
      '',
      buildPmStopProtocolBlock(),
    ].filter(Boolean).join('\n');
  }

  function buildWorkerBoundedPrompt(ticket, retryMeta) {
    const reviewer = getActiveReviewRoleId();
    const inboxDisplay = brainFolder + '/Agent_Inbox/inbox-' + (ticket.to || ticket.inboxRole) + '.md';
    const reviewInboxDisplay = brainFolder + '/Agent_Inbox/inbox-' + reviewer + '.md';
    const restartBanner = pendingRestartResumedBanner
      ? ('【服务重启自动断点续接】服务重启中断了上一回合，请先核查工作区已有进度与已修改文件再继续收尾，严禁重复返工已完成的正确工作！\n\n')
      : '';
    const retryBanner = (retryMeta && retryMeta.lastDecision && retryMeta.lastDecision.retryAttempt > 0)
      ? (retryPolicy.buildRetryResumePrompt({
          retryAttempt: retryMeta.lastDecision.retryAttempt,
          maxRetries: retryMeta.lastDecision.maxRetries,
          classification: retryMeta.lastDecision.classification,
          sameReasonCount: retryMeta.lastDecision.sameReasonCount,
          ticketId: ticket.id,
        }) + '\n\n')
      : '';
    return [
      restartBanner + retryBanner + bus.buildDispatchPrompt(ticket, inboxDisplay, brainFolder),
      '',
      '【有界自治模式附加约束】',
      '- 本任务由「有界自治驱动器」自动唤醒（驱动 ID：`' + state.runId + '` · 槽位：`' + slotId + '` · 验收执行角色：`' + reviewer + '`）。',
      '- 专注完成本工单开发/测试与自检；**不要直接执行跨仓 git commit/push**（由 `' + reviewer + '` 单口统一提交把关，避免 `.git/index.lock` 竞争）。',
      '- 完工后请务必将本工单改为 `[DONE]`、补齐 `completed_at` 与 `reply`，并向 `' + reviewInboxDisplay + '` 投递一条 `[PENDING]` 验收汇报单，驱动器会立即优先回唤 `' + reviewer + '` 验收。',
    ].join('\n');
  }

  // 停机信号强绑定当前 state.runId，绝不扫描历史工单 detail 说明文本，彻底根除 2ms 历史文本误停 Bug
  function checkExternalStopSignal(allTickets) {
    if (!state.runId) return false;
    const reviewer = getActiveReviewRoleId();
    const disk = readJsonFileSafe(getStateFile());
    if (disk && typeof disk === 'object' && String(disk.runId || '') === state.runId) {
      const diskStatus = String(disk.status || '').toUpperCase();
      const diskSignal = String(disk.signal || '').toUpperCase();
      const pmSummary = typeof disk.pmSummary === 'string' ? disk.pmSummary.trim() : '';
      if (diskStatus === 'GOAL_SATISFIED' || diskSignal === 'GOAL_SATISFIED') {
        transitionStop(
          'GOAL_SATISFIED',
          reviewer + ' 已标记 GOAL_SATISFIED（runId=' + state.runId + '）',
          '🎉 ' + reviewer + ' 判定本轮目标已达标满意并优雅停机，请查看战报并验收！',
          pmSummary || state.pmSummary
        );
        return true;
      }
      if (diskStatus === 'REDLINE_STOP' || diskSignal === 'REDLINE_STOP') {
        transitionStop(
          'REDLINE_STOP',
          pmSummary || disk.stopReason || '触发合规/安全红线，自动强停等待人类处理',
          '🚨 触发红线强停：' + (pmSummary || disk.stopReason || '请立即人工介入'),
          pmSummary
        );
        return true;
      }
    }

    // 仅扫描验收角色收件箱（inbox-<reviewRoleId>.md 与 inbox-PM.md）工单的 reply 字段，且必须精确携带当前 runId：STOP[<runId>]: GOAL_SATISFIED|REDLINE_STOP
    const scopedStopRe = new RegExp('STOP\\[' + escapeRegExp(state.runId) + '\\]\\s*:\\s*(GOAL_SATISFIED|REDLINE_STOP)', 'i');
    const reviewInboxes = new Set([FALLBACK_REVIEW_ROLE, DEFAULT_PREFERRED_REVIEW_ROLE, reviewer]);
    const pmTickets = (allTickets || []).filter((t) => reviewInboxes.has(t.to) || reviewInboxes.has(t.inboxRole));
    for (const t of pmTickets) {
      const replyOnly = String(t.reply || '');
      const m = scopedStopRe.exec(replyOnly);
      if (m) {
        const sig = m[1].toUpperCase();
        if (sig === 'REDLINE_STOP') {
          transitionStop(
            'REDLINE_STOP',
            reviewer + ' 在工单 ' + t.id + ' 回执触发红线强停（' + state.runId + '）',
            '🚨 红线强停（' + t.id + '）：' + replyOnly,
            replyOnly
          );
          return true;
        }
        transitionStop(
          'GOAL_SATISFIED',
          reviewer + ' 在工单 ' + t.id + ' 回执写入 STOP[' + state.runId + ']: GOAL_SATISFIED',
          '🎉 ' + reviewer + ' 判定目标已达标（' + t.id + '），自治驱动已温和停机，请人类验收！',
          replyOnly
        );
        return true;
      }
    }
    return false;
  }

  function isMissionRelevantPmTicket(t) {
    if (!t || (t.status !== 'PENDING' && t.status !== 'DISPATCHED')) return false;
    if (t.status === 'PENDING' && isAckedOrDoneReceipt(t)) return false;
    const reviewer = getActiveReviewRoleId();
    const isReviewerInbox = (t.to === reviewer || t.inboxRole === reviewer);
    const isTopPmInbox = (t.to === FALLBACK_REVIEW_ROLE || t.inboxRole === FALLBACK_REVIEW_ROLE);
    if (!isReviewerInbox && !isTopPmInbox) return false;

    const sc = state.scope || {};
    const scopedIds = Array.isArray(sc.ticketIds) ? sc.ticketIds : [];
    const scopedRoles = Array.isArray(sc.roles) ? sc.roles : [];
    const priFilter = normalizePriorityFilter(sc.priorityFilter);

    // 当主验收角色为 PM_Ops 时，inbox-PM.md 中仅认领带验收标记或来自本轮已派工人的工单，避免打扰顶层规划草案
    if (!isReviewerInbox && isTopPmInbox) {
      const fromDispatched = Boolean(t.from && (dispatchedWorkerRoles.has(t.from) || deferredWorkerRoles.has(t.from)));
      const hasAcceptanceMarker = ACCEPTANCE_MARKER_RE.test((t.title || '') + ' ' + (t.detail || ''));
      const hitsScopedId = scopedIds.length > 0 && scopedIds.some((id) => receiptMatchesScopedId(t, id));
      if (!fromDispatched && !hasAcceptanceMarker && !hitsScopedId) return false;
    }

    // 只要是本轮我们派过活或礼让等待过的角色发来的验收单，一定相关
    if (t.from && (dispatchedWorkerRoles.has(t.from) || deferredWorkerRoles.has(t.from))) return true;

    if (scopedIds.length > 0) {
      if (scopedIds.some((id) => receiptMatchesScopedId(t, id))) return true;
      return false;
    }
    if (scopedRoles.length > 0 && t.from && !scopedRoles.includes(t.from)) {
      return false;
    }
    if (priFilter === 'P0_ONLY' && t.priority !== 'P0') return false;
    if (priFilter === 'P0_P1' && t.priority !== 'P0' && t.priority !== 'P1') return false;
    return true;
  }

  // 待审 [PENDING] 回执门禁扫描：自动收口 GOAL_SATISFIED 前必检 inbox-<reviewRoleId>.md（及 receipts/*.md），
  // 捕获与当前 scope 关联或任意未标记 DONE/ACKED 的待验收 R-* 回执，彻底杜绝 0/0 空派单假结项与误出队。
  function collectUnreviewedPendingReceipts(allTickets, reviewer) {
    const rev = String(reviewer || '').trim();
    if (!rev) return [];
    const sc = state.scope || {};
    const scopedIds = Array.isArray(sc.ticketIds) ? sc.ticketIds : [];
    const candidates = [];
    for (const t of (allTickets || [])) {
      if (!t || isAckedOrDoneReceipt(t)) continue;
      const inReviewerInbox = (t.to === rev || t.inboxRole === rev);
      if (!inReviewerInbox) continue;
      const isReceiptId = /^R-/i.test(String(t.id || '').trim());
      const matchesScoped = scopedIds.length > 0 && scopedIds.some((id) => receiptMatchesScopedId(t, id));
      const fromTrackedWorker = Boolean(
        t.from && (dispatchedWorkerRoles.has(t.from) || deferredWorkerRoles.has(t.from))
      );
      const hasAcceptMarker = ACCEPTANCE_MARKER_RE.test((t.title || '') + ' ' + (t.detail || ''));
      if (matchesScoped || isReceiptId || t.isReceiptFile || fromTrackedWorker || hasAcceptMarker) {
        candidates.push({ ticket: t, rank: matchesScoped ? 0 : (fromTrackedWorker ? 1 : 2) });
      }
    }
    candidates.sort((a, b) => a.rank - b.rank || String(a.ticket.id).localeCompare(String(b.ticket.id)));
    return candidates.map((c) => c.ticket);
  }

  function extractSessionFailureDetail(sess) {
    if (!sess) return '';
    if (sess._lastStderr && String(sess._lastStderr).trim()) return String(sess._lastStderr).trim();
    if (sess.lastTurnError && String(sess.lastTurnError).trim()) return String(sess.lastTurnError).trim();
    if (Array.isArray(sess.messages)) {
      for (let i = sess.messages.length - 1; i >= 0; i--) {
        const m = sess.messages[i];
        if (m && m.role === 'assistant' && m.error) return String(m.error);
      }
    }
    return '';
  }

  function reconcileActiveDispatches(allTickets) {
    if (!state.activeDispatches.length) return;
    const byId = new Map();
    for (const t of allTickets) byId.set(t.id, t);
    if (!state.counters.ticketRetryMeta || typeof state.counters.ticketRetryMeta !== 'object') {
      state.counters.ticketRetryMeta = {};
    }

    const stillActive = [];
    const now = nowFn();
    if (!Array.isArray(state.stallAlerts)) state.stallAlerts = [];
    let stallAlertsDirty = false;
    for (const item of state.activeDispatches) {
      const sess = getSessionById(item.sessionId);
      const isRunning = Boolean(sess && sess.status === 'running');
      if (isRunning) {
        stillActive.push(item);
        if (workerStallWarnMs > 0 && item.kind === 'worker') {
          const startedAt = Number(item.startedAt) || now;
          const elapsedMs = Math.max(0, now - startedAt);
          let extraLastAct = 0;
          if (typeof deps.getSessionLastActivityAt === 'function') {
            try {
              extraLastAct = Number(deps.getSessionLastActivityAt(item.sessionId)) || 0;
            } catch (actErr) {
              log('[auto-driver] getSessionLastActivityAt error: ' + (actErr && actErr.message));
            }
          }
          const sessLastAct = Math.max(
            Number(sess && sess.lastActivityAt) || 0,
            Number(sess && sess.updatedAt) || 0,
            extraLastAct
          );
          const effectiveLastAct = sessLastAct >= startedAt ? sessLastAct : startedAt;
          const silentMs = Math.max(0, now - effectiveLastAct);
          const cleanTid = String(item.ticketId || item.roleId || 'worker').trim();
          const attempt = Math.max(1, Number(item.attempt) || Number(state.counters.ticketAttempts[cleanTid]) || 1);
          const stallKey = (state.runId || 'run') + ':' + cleanTid + ':a' + attempt;
          if (silentMs >= workerStallWarnMs) {
            const noticeId = 'P-STALL-' + slotId + '-' + cleanTid + '-a' + attempt;
            if (!stallAlertedKeys.has(stallKey)) {
              stallAlertedKeys.add(stallKey);
              const alertEntry = {
                key: stallKey,
                noticeId,
                runId: state.runId || '',
                slotId,
                projectName,
                roleId: item.roleId,
                ticketId: cleanTid,
                sessionId: item.sessionId,
                attempt,
                startedAt,
                lastActivityAt: effectiveLastAct,
                elapsedMs,
                silentMs,
                alertedAt: now,
              };
              state.stallAlerts = state.stallAlerts.filter((a) => a && a.key !== stallKey);
              state.stallAlerts.push(alertEntry);
              stallAlertsDirty = true;
              appendAudit('WORKER_STALL_ALERT', {
                slotId,
                role: item.roleId,
                roleId: item.roleId,
                ticketId: cleanTid,
                sessionId: item.sessionId,
                elapsedMs,
                silentMs,
                attempt,
                noticeId,
              });
              log('[auto-driver] WORKER_STALL_ALERT [' + slotId + '] ' + item.roleId + ' ' + cleanTid + ' silentMs=' + silentMs + ' notice=' + noticeId);
              if (typeof deps.onWorkerStallAlert === 'function') {
                try {
                  deps.onWorkerStallAlert(alertEntry);
                } catch (hookErr) {
                  log('[auto-driver] onWorkerStallAlert hook error: ' + (hookErr && hookErr.message));
                }
              } else {
                writeStandaloneWorkerStallPmNotice(alertEntry);
              }
            } else {
              const existingAlert = state.stallAlerts.find((a) => a && a.key === stallKey);
              if (existingAlert) {
                existingAlert.elapsedMs = elapsedMs;
                existingAlert.silentMs = silentMs;
                existingAlert.lastActivityAt = effectiveLastAct;
              }
            }
          }
        }
        continue;
      }
      const durationMs = Math.max(0, now - (item.startedAt || now));
      const sessError = Boolean(sess && sess.status === 'error');
      const ticket = item.ticketId ? byId.get(item.ticketId) : null;

      if (item.kind === 'worker') {
        const done = Boolean(ticket && ticket.status === 'DONE');
        if (done) {
          state.counters.consecutiveFailures = 0;
          if (state.restartAutoResumeCount > 0) state.restartAutoResumeCount = 0;
          pendingRestartResumedBanner = false;
          if (item.ticketId) delete state.counters.ticketRetryMeta[item.ticketId];
          needsPmReview = true;
          lastReviewHint = '角色 ' + item.roleId + ' 已完成工单 ' + item.ticketId + '（[DONE]），请立刻验收并决定下一波动作';
          appendAudit('WORKER_DONE', {
            role: item.roleId,
            ticketId: item.ticketId,
            durationMs,
            status: 'DONE',
          });
        } else if (sessError || (ticket && ticket.status === 'DISPATCHED')) {
          state.counters.consecutiveFailures = (state.counters.consecutiveFailures || 0) + 1;
          const rawErr = extractSessionFailureDetail(sess);
          const cls = retryPolicy.classifyFailureReason(rawErr, { incomplete: !sessError });
          const prevMeta = (item.ticketId && state.counters.ticketRetryMeta[item.ticketId]) || { failures: [] };
          const maxRetriesAllowed = Math.max(0, (state.limits.maxRetriesPerTicket || DEFAULT_MAX_RETRIES_PER_TICKET) - 1);
          const decision = retryPolicy.evaluateRetryDecision(prevMeta.failures, cls, {
            maxRetries: maxRetriesAllowed,
            delaysMs: retryDelaysMs,
            now: nowFn(),
          });
          if (item.ticketId) {
            state.counters.ticketRetryMeta[item.ticketId] = {
              failures: decision.history,
              nextRetryAt: decision.shouldRetry ? (nowFn() + decision.delayMs) : 0,
              lastDecision: {
                shouldRetry: decision.shouldRetry,
                giveUpKind: decision.giveUpKind,
                retryAttempt: decision.retryAttempt,
                maxRetries: decision.maxRetries,
                delayMs: decision.delayMs,
                sameReasonCount: decision.sameReasonCount,
                classification: decision.classification,
                summary: decision.summary,
              },
            };
          }
          appendAudit('WORKER_INCOMPLETE', {
            role: item.roleId,
            ticketId: item.ticketId,
            durationMs,
            status: sessError ? 'ERROR' : 'STILL_DISPATCHED',
            reasonCode: cls.code,
            reasonLabel: cls.label,
            reason: cls.detail,
          });
          if (decision.shouldRetry) {
            appendAudit('WORKER_RETRY_SCHEDULED', {
              role: item.roleId,
              ticketId: item.ticketId,
              retryAttempt: decision.retryAttempt,
              maxRetries: decision.maxRetries,
              delayMs: decision.delayMs,
              reasonCode: cls.code,
              reasonLabel: cls.label,
              sameReasonCount: decision.sameReasonCount,
            });
          } else {
            appendAudit('WORKER_RETRY_EXHAUSTED', {
              role: item.roleId,
              ticketId: item.ticketId,
              giveUpKind: decision.giveUpKind,
              reasonCode: cls.code,
              reasonLabel: cls.label,
              sameReasonCount: decision.sameReasonCount,
              summary: decision.summary,
            });
            pendingFatalStop = {
              reason: '工单 ' + (item.ticketId || item.roleId) + ' ' + decision.summary,
              notice: '⚠️ 工单 ' + (item.ticketId || item.roleId) + '：' + decision.summary,
            };
            if (state.effectiveMode === 'night' && state.nightLogFile) {
              try {
                appendNightDecisionRecord(state.nightLogFile, {
                  ticketId: item.ticketId || '',
                  problem: '角色 ' + item.roleId + ' 执行异常（' + cls.code + '：' + cls.label + '）',
                  analysis: decision.summary,
                  decision: '触发有界自动重试熔断，放弃继续重试，留待晨间人工排查。',
                });
              } catch (e) {}
            }
          }
        }
      } else {
        const revRole = item.roleId || getActiveReviewRoleId();
        if (sessError) {
          state.counters.consecutiveFailures = (state.counters.consecutiveFailures || 0) + 1;
          const rawPmErr = extractSessionFailureDetail(sess);
          const pmCls = retryPolicy.classifyFailureReason(rawPmErr, { incomplete: false });
          appendAudit('PM_ERROR', { role: revRole, durationMs, status: 'ERROR', reasonCode: pmCls.code, reason: pmCls.detail });
          if (pmCls.code === 'QUOTA_EXHAUSTED' || pmCls.quotaExhausted) {
            const pmDecision = retryPolicy.evaluateRetryDecision([], pmCls, { maxRetries: 0, now: nowFn() });
            appendAudit('WORKER_RETRY_EXHAUSTED', {
              role: revRole,
              ticketId: item.ticketId || 'PM_REVIEW',
              giveUpKind: 'QUOTA_EXHAUSTED',
              reasonCode: pmCls.code,
              reasonLabel: pmCls.label,
              sameReasonCount: 1,
              summary: pmDecision.summary,
            });
            pendingFatalStop = {
              reason: '角色 ' + revRole + ' ' + pmDecision.summary,
              notice: '⚠️ 角色 ' + revRole + '：' + pmDecision.summary,
            };
          }
        } else {
          state.counters.consecutiveFailures = 0;
          if (state.restartAutoResumeCount > 0) state.restartAutoResumeCount = 0;
          pendingRestartResumedBanner = false;
          appendAudit('PM_DONE', { role: revRole, durationMs, status: 'IDLE' });
        }
      }
    }
    state.activeDispatches = stillActive;
    const activeSidSet = new Set(stillActive.map((a) => a.sessionId));
    const prevAlertLen = state.stallAlerts.length;
    state.stallAlerts = state.stallAlerts.filter((a) => a && activeSidSet.has(a.sessionId));
    if (stallAlertsDirty || state.stallAlerts.length !== prevAlertLen) {
      persistState();
    }
  }

  function getBrainDirForDomain() {
    const inboxDir = getInboxDir();
    return inboxDir ? path.dirname(path.resolve(inboxDir)) : rootDir;
  }

  function getStudioRootForDomain() {
    const inboxDir = getInboxDir();
    return inboxDir ? bus.resolveStudioRootFromCoreInbox(inboxDir) : rootDir;
  }

  function handleDispatchException(err, roleId, ticketId) {
    const nowTs = nowFn();
    const errMsg = (err && err.message) ? err.message : String(err || '派单失败');
    if (isRoleBusyDispatchError(err)) {
      const key = String(roleId || '_reviewer');
      if (!busyWaitMeta[key]) {
        busyWaitMeta[key] = { firstAt: nowTs, lastLogAt: 0 };
      }
      const meta = busyWaitMeta[key];
      const waitedMs = nowTs - meta.firstAt;
      if (waitedMs >= maxBusyWaitMs) {
        delete busyWaitMeta[key];
        state.counters.consecutiveFailures++;
        appendAudit('DISPATCH_ERROR', { role: roleId, ticketId: ticketId || '', reason: errMsg + '（等待超时 ' + Math.round(waitedMs / 1000) + 's）' });
        persistState();
        return { busy: false };
      }
      if (!meta.lastLogAt || (nowTs - meta.lastLogAt) >= busyAuditThrottleMs) {
        meta.lastLogAt = nowTs;
        appendAudit('DISPATCH_DEFERRED', { role: roleId, ticketId: ticketId || '', reason: errMsg, waitedMs });
      }
      persistState();
      return { busy: true };
    }
    if (roleId) delete busyWaitMeta[String(roleId)];
    state.counters.consecutiveFailures++;
    appendAudit('DISPATCH_ERROR', { role: roleId, ticketId: ticketId || '', reason: errMsg });
    persistState();
    return { busy: false };
  }

  function dispatchNow(roleId, prompt, kind, ticketId, ticketObj) {
    if (roleId) delete busyWaitMeta[String(roleId)];
    const targetModel = resolveTargetModelForRole(roleId);
    const targetEffort = String(state.targetEffort || '').trim();
    const res = dispatchRolePrompt({
      roleId,
      prompt,
      ticketId: ticketId || '',
      model: targetModel,
      effort: targetEffort,
    });
    state.counters.totalDispatches = (state.counters.totalDispatches || 0) + 1;
    state.counters.round = (state.counters.round || 0) + 1;
    lastDispatchKind = kind;
    if (kind === 'worker') {
      dispatchedWorkerRoles.add(roleId);
      if (ticketId) {
        state.counters.ticketAttempts[ticketId] = (state.counters.ticketAttempts[ticketId] || 0) + 1;
      }
    } else if (kind === 'pm_review' || kind === 'pm_final') {
      state.counters.pmReviewDispatches = (state.counters.pmReviewDispatches || 0) + 1;
    }
    const writeDomain = resolveRoleWriteDomain(roleId, res.cwd || '', getBrainDirForDomain(), getStudioRootForDomain(), ticketObj);
    const attempt = (kind === 'worker' && ticketId) ? Math.max(1, Number(state.counters.ticketAttempts[ticketId]) || 1) : 1;
    state.activeDispatches.push({
      sessionId: res.sessionId,
      roleId,
      ticketId: ticketId || '',
      cwd: res.cwd || '',
      writeDomain,
      model: targetModel || '',
      startedAt: nowFn(),
      kind,
      attempt,
    });
    appendAudit('DISPATCH', {
      role: roleId,
      ticketId: ticketId || '',
      kind,
      writeDomain,
      model: targetModel || '',
      status: 'RUNNING',
    });
    persistState();
  }

  function addTicketsToScope(params) {
    const p = params || {};
    if (!ACTIVE_STATES.has(state.status)) {
      const err = new Error('当前无运行中的自治驱动（状态=' + state.status + '），无法追加作用域工单');
      err.statusCode = 409;
      throw err;
    }
    if (p.runId && String(p.runId) !== state.runId) {
      const err = new Error('runId 不匹配（期望 ' + state.runId + '，收到 ' + p.runId + '）');
      err.statusCode = 409;
      throw err;
    }
    const newTickets = normalizeStringList(p.ticketIds || p.tickets);
    const newRoles = normalizeStringList(p.roles);
    if (!newTickets.length && !newRoles.length) {
      throw new Error('请提供至少一个 ticketIds 或 roles');
    }
    for (const tid of newTickets) {
      if (!state.scope.ticketIds.includes(tid)) state.scope.ticketIds.push(tid);
    }
    for (const r of newRoles) {
      if (!state.scope.roles.includes(r)) state.scope.roles.push(r);
    }
    if (p.priorityFilter) {
      state.scope.priorityFilter = normalizePriorityFilter(p.priorityFilter);
    }
    appendAudit('ADD_TICKETS', {
      addedTickets: newTickets,
      addedRoles: newRoles,
      scope: state.scope,
    });
    persistState();
    return getStatus();
  }

  function tick() {
    if (ticking || !ACTIVE_STATES.has(state.status)) return state;
    ticking = true;
    try {
      const now = nowFn();
      const inboxDir = getInboxDir();
      state.effectiveMode = resolveEffectiveMode(state.mode, now);
      state.nightLogFile = resolveNightLogFile(inboxDir, now);

      const listed = bus.listAllTickets(inboxDir);
      const allTickets = listed.tickets || [];

      // 1. 检查强绑定 runId 的外部停机信号（GOAL_SATISFIED / REDLINE_STOP）
      if (checkExternalStopSignal(allTickets)) {
        return state;
      }

      // 2. 结算已结束的运行中会话
      reconcileActiveDispatches(allTickets);

      if (pendingFatalStop) {
        const fatal = pendingFatalStop;
        pendingFatalStop = null;
        transitionStop('FUSE_TRIPPED', fatal.reason, fatal.notice);
        return state;
      }

      // 结算后再复查一次停机信号
      if (checkExternalStopSignal(allTickets)) {
        return state;
      }

      // 3. 安全阀检查：连续失败熔断 / 总唤醒上限熔断
      if (state.counters.consecutiveFailures >= state.limits.maxConsecutiveFailures) {
        transitionStop(
          'FUSE_TRIPPED',
          '连续失败达到熔断阈值（' + state.counters.consecutiveFailures + '/' + state.limits.maxConsecutiveFailures + '）',
          '⚠️ 有界自治已熔断停机：连续执行异常达到上限，请人工排查日志后重启。'
        );
        return state;
      }
      if (state.counters.totalDispatches >= state.limits.maxTotalDispatches && state.activeDispatches.length === 0) {
        transitionStop(
          'FUSE_TRIPPED',
          '达到本轮总唤醒上限（' + state.counters.totalDispatches + '/' + state.limits.maxTotalDispatches + '）',
          '⚠️ 已达到本轮总唤醒上限（' + state.limits.maxTotalDispatches + ' 次），自动安全停机，请审阅当前进展后决定是否开启下一轮。'
        );
        return state;
      }

      // 4. 并发闸门控制
      if (state.activeDispatches.length >= state.limits.maxConcurrency) {
        persistState();
        return state;
      }

      const projects = getProjects();
      const projMap = new Map();
      for (const p of projects) projMap.set(p.id, p);

      const activeRoles = new Set(state.activeDispatches.map((d) => d.roleId));
      const curBrainDir = getBrainDirForDomain();
      const curStudioRoot = getStudioRootForDomain();
      const activeWriteDomains = new Set(
        state.activeDispatches
          .map((d) => d.writeDomain || resolveRoleWriteDomain(d.roleId, d.cwd || '', curBrainDir, curStudioRoot))
          .filter(Boolean)
      );

      const reviewer = getActiveReviewRoleId();

      // 5. 若由人类发起且有明确 Mission 且首轮尚未唤醒验收角色，先唤醒 reviewRoleId 拆解任务；
      //    若由 PM / PM_Ops 自己发起，跳过首轮自我回唤，第 1 轮直接唤醒目标工人开工！
      const isPmInitiated = state.initiator === 'PM' || state.initiator === 'PM_Ops' || state.initiator === preferredReviewRole;
      if (state.counters.totalDispatches === 0 && state.mission && !isPmInitiated) {
        try {
          dispatchNow(reviewer, buildMissionInitPrompt(), 'pm_init', '');
        } catch (e) {
          handleDispatchException(e, reviewer, '');
        }
        return state;
      }

      const pendingPm = allTickets.filter(isMissionRelevantPmTicket);
      const pendingOther = allTickets.filter((t) => {
        if (t.status !== 'PENDING') return false;
        const r = t.to || t.inboxRole;
        if (!r || isPmFamilyRole(r)) return false;
        return ticketMatchesScope(t, state.scope);
      });

      // 6. 【反转高优闭环】只要有工人刚完工（needsPmReview）或验收收件箱存在尚未复核的新待验收单，
      //    在无活跃子任务时立刻优先回唤 reviewRoleId（默认 PM_Ops）验收，不打扰顶层 PM！
      //    若同一批 pendingPm 已复核过 >=1 轮且无新完工信号，则先让位给步骤 7 派发新增工人单，收口阶段再由步骤 11A 护栏兜底。
      const pendingPmSig = buildPendingReceiptSignature(pendingPm);
      const pendingPmReviewedCount = pendingPmSig ? (pendingReceiptReviewCounts.get(pendingPmSig) || 0) : 0;
      const shouldPreemptForPm = needsPmReview || (pendingPm.length > 0 && pendingPmReviewedCount === 0);
      if (
        state.activeDispatches.length === 0 &&
        shouldPreemptForPm &&
        state.counters.totalDispatches < state.limits.maxTotalDispatches
      ) {
        const hint = lastReviewHint || ('发现 ' + pendingPm.length + ' 条与本轮目标相关的 ' + reviewer + ' 待验收工单');
        try {
          dispatchNow(
            reviewer,
            buildPmReviewPrompt(pendingPm, state.effectiveMode === 'night' ? pendingOther : [], hint),
            'pm_review',
            pendingPm[0] ? pendingPm[0].id : ''
          );
          if (pendingPmSig) {
            pendingReceiptReviewCounts.set(pendingPmSig, pendingPmReviewedCount + 1);
          }
          deferredDoneReviewed = true;
          needsPmReview = false;
          lastReviewHint = '';
        } catch (e) {
          const res = handleDispatchException(e, reviewer, pendingPm[0] ? pendingPm[0].id : '');
          if (!res.busy) {
            needsPmReview = false;
            lastReviewHint = '';
          }
        }
        return state;
      }

      // 7. 派发作用域内的 [DISPATCHED] 执行角色工单（正交角色写域并发：同项目 Dev/Designer/Art/QA 可并发，同 cwd code 域严格互斥）
      const retryMetaMap = (state.counters && state.counters.ticketRetryMeta) || {};
      const waitingBackoffTickets = [];
      const workerTickets = allTickets.filter((t) => {
        if (t.status !== 'DISPATCHED') return false;
        const roleId = t.to || t.inboxRole;
        if (!roleId || isPmFamilyRole(roleId)) return false;
        if (!projMap.has(roleId)) return false;
        if (!ticketMatchesScope(t, state.scope)) return false;
        if (activeRoles.has(roleId)) return false;
        const attempts = state.counters.ticketAttempts[t.id] || 0;
        if (attempts >= state.limits.maxRetriesPerTicket) return false;
        const rMeta = retryMetaMap[t.id];
        if (rMeta && rMeta.nextRetryAt && now < rMeta.nextRetryAt) {
          waitingBackoffTickets.push(t);
          return false;
        }
        const roleCwd = projMap.get(roleId).cwd || '';
        const domain = resolveRoleWriteDomain(roleId, roleCwd, curBrainDir, curStudioRoot, t);
        if (domain && hasConflictingWriteDomain(activeWriteDomains, domain)) return false;
        return true;
      });

      const priRank = { P0: 0, P1: 1, P2: 2, P3: 3 };
      workerTickets.sort((a, b) => (priRank[a.priority] ?? 9) - (priRank[b.priority] ?? 9));

      let dispatchedThisTick = 0;
      let deferredBusyWorkers = 0;
      for (const picked of workerTickets) {
        if (state.activeDispatches.length >= state.limits.maxConcurrency) break;
        if (state.counters.totalDispatches >= state.limits.maxTotalDispatches) break;
        const roleId = picked.to || picked.inboxRole;
        if (activeRoles.has(roleId)) continue;
        const roleCwd = projMap.get(roleId).cwd || '';
        const domain = resolveRoleWriteDomain(roleId, roleCwd, curBrainDir, curStudioRoot, picked);
        if (domain && hasConflictingWriteDomain(activeWriteDomains, domain)) continue;
        const rMeta = retryMetaMap[picked.id] || null;
        try {
          dispatchNow(roleId, buildWorkerBoundedPrompt(picked, rMeta), 'worker', picked.id, picked);
          activeRoles.add(roleId);
          if (domain) activeWriteDomains.add(domain);
          dispatchedThisTick++;
        } catch (e) {
          const res = handleDispatchException(e, roleId, picked.id);
          if (res.busy) {
            deferredBusyWorkers++;
            if (picked && picked.id && !deferredWorkerTickets.has(picked.id)) {
              deferredWorkerTickets.set(picked.id, { roleId, ticketId: picked.id, firstDeferredAt: now });
            }
            if (roleId) deferredWorkerRoles.add(roleId);
            continue;
          }
          if (state.counters.consecutiveFailures >= state.limits.maxConsecutiveFailures) {
            transitionStop(
              'FUSE_TRIPPED',
              '连续失败次数达到熔断上限（' + state.counters.consecutiveFailures + '/' + state.limits.maxConsecutiveFailures + '）',
              '⚠️ 连续派发异常达到熔断上限，已安全停机待人工排查。'
            );
          }
          return state;
        }
      }
      if (dispatchedThisTick > 0 || deferredBusyWorkers > 0) {
        return state;
      }

      // 8. 检查作用域内是否有超重试上限卡住的 [DISPATCHED] 工单
      const stuckWorkerTickets = allTickets.filter((t) => {
        if (t.status !== 'DISPATCHED') return false;
        const roleId = t.to || t.inboxRole;
        if (!roleId || isPmFamilyRole(roleId) || !projMap.has(roleId)) return false;
        if (!ticketMatchesScope(t, state.scope)) return false;
        return (state.counters.ticketAttempts[t.id] || 0) >= state.limits.maxRetriesPerTicket;
      });
      if (stuckWorkerTickets.length > 0 && state.activeDispatches.length === 0) {
        const ids = stuckWorkerTickets.map((t) => t.id).join(', ');
        transitionStop(
          'FUSE_TRIPPED',
          '工单 ' + ids + ' 达到单单最大重试上限（' + state.limits.maxRetriesPerTicket + ' 轮）仍未完工',
          '⚠️ 工单 ' + ids + ' 超过单单重试上限，已熔断停机待人类查看。'
        );
        return state;
      }

      // 9. 若仍有活跃子任务在跑，或有工单处于重试递增退避冷却期，等待下一拍
      if (state.activeDispatches.length > 0 || waitingBackoffTickets.length > 0) {
        persistState();
        return state;
      }

      // 10. 处理作用域内其他角色的 [PENDING] 工单（白班暂停等人类；夜班交 reviewRoleId 自主拍板并留痕）
      if (pendingOther.length > 0) {
        if (state.effectiveMode === 'night' && state.counters.totalDispatches < state.limits.maxTotalDispatches) {
          try {
            dispatchNow(
              reviewer,
              buildPmReviewPrompt([], pendingOther, '夜班模式发现作用域内 ' + pendingOther.length + ' 条 [PENDING] 待拍板工单，请权衡后自主决策并写入夜班日志'),
              'pm_night_decide',
              pendingOther[0].id
            );
          } catch (e) {
            handleDispatchException(e, reviewer, pendingOther[0].id);
          }
          return state;
        }
        const ids = pendingOther.map((t) => t.id + '(' + (t.to || t.inboxRole) + ')').join('、');
        transitionStop(
          'PAUSED_WAITING_HUMAN',
          '白班模式发现 ' + pendingOther.length + ' 条 [PENDING] 待人类拍板工单：' + ids,
          '🟡 等待人类拍板：发现待确认工单 ' + ids + '（也可在 /hub 切换夜班托管交由 ' + reviewer + ' 决策）。'
        );
        return state;
      }

      // 11A. 【待审 [PENDING] 回执门禁】准备自动收口 GOAL_SATISFIED 前，必须扫描 inbox-<reviewRoleId>.md：
      //      若存在未标记 DONE/ACKED 的待审 [PENDING] 回执，严禁 0/0 假结项与误出队 pendingRuns，立即唤醒 reviewRoleId 验收；
      //      同时强制执行同批回执 ID 集合复核上限防死循环护栏。
      const unreviewedReceipts = collectUnreviewedPendingReceipts(allTickets, reviewer);
      if (unreviewedReceipts.length > 0) {
        const sig = buildPendingReceiptSignature(unreviewedReceipts);
        const priorCount = pendingReceiptReviewCounts.get(sig) || 0;
        if (priorCount >= maxSamePendingReceiptReviews) {
          appendAudit('PENDING_RECEIPT_GUARD_STOP', {
            role: reviewer,
            receiptIds: unreviewedReceipts.map((t) => t.id),
            reviewCount: priorCount,
            maxReviews: maxSamePendingReceiptReviews,
          });
          transitionStop(
            'PAUSED_WAITING_HUMAN',
            '验收角色 ' + reviewer + ' 已连续 ' + priorCount + ' 轮复核同一批待审 [PENDING] 回执（' + sig + '）仍未清空或发出 STOP[' + state.runId + '] 信号，触发防死循环护栏安全停机',
            '🟡 防死循环护栏触发：' + reviewer + ' 收件箱仍有未清空待审回执 ' + sig + '（已唤醒 ' + priorCount + ' 次），已安全停机并暂停队列待人工核查。'
          );
          return state;
        }
        if (state.counters.totalDispatches < state.limits.maxTotalDispatches) {
          const idsText = unreviewedReceipts.map((t) => t.id).join(', ');
          const isRepeat = priorCount > 0;
          const hint = isRepeat
            ? ('检测到 ' + reviewer + ' 收件箱仍存在未清空待审 [PENDING] 回执（' + idsText + '，第 ' + (priorCount + 1) + '/' + maxSamePendingReceiptReviews + ' 次复核）；请务必验收并将回执置为 [DONE]/[ACKED]，再通过 STOP[' + state.runId + '] 或 add 决定续跑或收官')
            : ('作用域内已无待派 [DISPATCHED] 工单，但检测到 ' + reviewer + ' 收件箱存在前序会话遗留/已完工待审 [PENDING] 回执（' + idsText + '），严禁跳过验收或误出队下一波；请立即验收并通过 STOP[' + state.runId + '] 或 add 决定续跑或收官');
          try {
            dispatchNow(
              reviewer,
              buildPmReviewPrompt(unreviewedReceipts, [], hint),
              'pm_review',
              unreviewedReceipts[0].id
            );
            pendingReceiptReviewCounts.set(sig, priorCount + 1);
            deferredDoneReviewed = true;
            appendAudit('PENDING_RECEIPT_GATE_WAKE', {
              role: reviewer,
              receiptIds: unreviewedReceipts.map((t) => t.id),
              reviewCount: priorCount + 1,
              maxReviews: maxSamePendingReceiptReviews,
            });
          } catch (e) {
            handleDispatchException(e, reviewer, unreviewedReceipts[0].id);
          }
          return state;
        }
      }

      // 11B. 【前序忙碌工人完工交接门禁】若本轮此前因目标角色忙碌礼让过作用域工单（DISPATCH_DEFERRED），
      //      且该工单现已由前序会话转为 [DONE]（即便回执正处于秒级写盘窗口尚未落盘），同样严禁 0/0 直接假结项！
      const doneDeferredTickets = [];
      if (deferredWorkerTickets.size > 0 && !deferredDoneReviewed) {
        const byId = new Map();
        for (const t of allTickets) byId.set(t.id, t);
        for (const [tid, meta] of deferredWorkerTickets.entries()) {
          const cur = byId.get(tid);
          if (cur && cur.status === 'DONE') {
            doneDeferredTickets.push({ ticket: cur, roleId: meta.roleId });
          }
        }
      }
      if (
        doneDeferredTickets.length > 0 &&
        lastDispatchKind !== 'pm_review' &&
        lastDispatchKind !== 'pm_final' &&
        lastDispatchKind !== 'pm_init' &&
        state.counters.totalDispatches < state.limits.maxTotalDispatches
      ) {
        const idsText = doneDeferredTickets.map((x) => x.ticket.id + '(' + x.roleId + ')').join(', ');
        const hint = '前序忙碌会话执行的作用域工单 ' + idsText + ' 已转为 [DONE]（本轮此前因角色忙碌礼让，totalDispatches=' + state.counters.totalDispatches + '），严禁 0/0 直接结项；请立即核查产出与收件箱待审回执，并通过 STOP[' + state.runId + '] 或 add 决定续跑或收官';
        try {
          dispatchNow(
            reviewer,
            buildPmReviewPrompt([], [], hint),
            'pm_review',
            doneDeferredTickets[0].ticket.id
          );
          deferredDoneReviewed = true;
          appendAudit('DEFERRED_WORKER_DONE_WAKE', {
            role: reviewer,
            ticketIds: doneDeferredTickets.map((x) => x.ticket.id),
          });
        } catch (e) {
          handleDispatchException(e, reviewer, doneDeferredTickets[0].ticket.id);
        }
        return state;
      }

      // 11C. 作用域内已无可执行工单且无待审回执：若已做过末轮验收且未追加新工单，或本来为空队列，优雅停机
      if (
        state.counters.totalDispatches > 0 &&
        lastDispatchKind !== 'pm_review' &&
        lastDispatchKind !== 'pm_final' &&
        lastDispatchKind !== 'pm_init' &&
        state.counters.totalDispatches < state.limits.maxTotalDispatches
      ) {
        try {
          dispatchNow(
            reviewer,
            buildPmReviewPrompt([], [], '作用域内所有可执行工单已处理完毕，请决定是否追加下一波子单或发送 GOAL_SATISFIED 停机'),
            'pm_final',
            ''
          );
        } catch (e) {
          handleDispatchException(e, reviewer, '');
        }
        return state;
      }

      transitionStop(
        'GOAL_SATISFIED',
        '作用域内所有可执行 [DISPATCHED] 队列已清空且完成末轮 ' + reviewer + ' 复核，自动温和停机',
        '🎉 本轮有界自治目标队列已全部收口，请人类验收成果！'
      );
      return state;
    } finally {
      ticking = false;
    }
  }

  function start(params) {
    const p = params || {};
    if (ACTIVE_STATES.has(state.status)) {
      const err = new Error('有界自治驱动器已在运行中（runId=' + state.runId + '），请先停止后再启动新一轮');
      err.statusCode = 409;
      throw err;
    }
    const now = nowFn();
    const inboxDir = getInboxDir();
    if (!inboxDir) {
      throw new Error('未配置 inbox_dir，无法启动有界自治驱动');
    }
    const mode = ['day', 'night', 'auto'].includes(String(p.mode || '').toLowerCase())
      ? String(p.mode).toLowerCase()
      : 'auto';
    const rawInit = String(p.initiator || 'HUMAN').trim();
    const upInit = rawInit.toUpperCase();
    const initiator = upInit === 'PM_OPS'
      ? (projectName ? preferredReviewRole : 'PM_Ops')
      : (upInit === 'PM' ? 'PM' : (rawInit === preferredReviewRole ? preferredReviewRole : 'HUMAN'));
    const reviewRoleId = resolveEffectiveReviewRoleId(p.reviewRoleId || p.reviewRole);
    clearDrainTimer();
    clearRestartResumeTimer();
    pendingRestartResumedBanner = false;
    stallAlertedKeys = new Set();
    const preservedPendingRuns = Array.isArray(state.pendingRuns) ? state.pendingRuns.slice() : [];

    state = makeInitialState();
    state.pendingRuns = preservedPendingRuns;
    state.queuePaused = false;
    state.queuePauseReason = '';
    state.runId = 'ad_' + crypto.randomBytes(4).toString('hex');
    state.status = 'RUNNING';
    state.initiator = initiator;
    state.reviewRoleId = reviewRoleId;
    state.mission = String(p.mission || '').trim().slice(0, 600);
    state.targetModel = String(p.model || p.targetModel || '').trim();
    state.targetEffort = String(p.effort || p.targetEffort || '').trim();
    state.roleModels = normalizeRoleModels(p.roleModels);
    state.mode = mode;
    state.effectiveMode = resolveEffectiveMode(mode, now);
    state.scope = {
      priorityFilter: normalizePriorityFilter(p.priorityFilter || p.priority),
      ticketIds: normalizeStringList(p.ticketIds || p.tickets),
      roles: normalizeStringList(p.roles),
    };
    state.startedAt = now;
    state.updatedAt = now;
    state.nightLogFile = resolveNightLogFile(inboxDir, now);
    state.limits = {
      maxRetriesPerTicket: clampInt(p.maxRetriesPerTicket, DEFAULT_MAX_RETRIES_PER_TICKET, 1, 6),
      maxTotalDispatches: clampInt(p.maxTotalDispatches, DEFAULT_MAX_TOTAL_DISPATCHES, 1, 20),
      maxConcurrency: clampInt(p.maxConcurrency, DEFAULT_MAX_CONCURRENCY, 1, 4),
      maxConsecutiveFailures: clampInt(p.maxConsecutiveFailures, DEFAULT_MAX_CONSECUTIVE_FAILURES, 1, 6),
      pollIntervalMs: clampInt(p.pollIntervalMs, DEFAULT_POLL_MS, 2000, 60000),
    };
    needsPmReview = false;
    lastReviewHint = '';
    pendingReceiptReviewCounts = new Map();
    deferredWorkerTickets = new Map();
    deferredWorkerRoles = new Set();
    deferredDoneReviewed = false;
    for (const k of Object.keys(busyWaitMeta)) delete busyWaitMeta[k];
    lastDispatchKind = '';
    pendingFatalStop = null;
    dispatchedWorkerRoles = new Set();

    persistState();
    appendAudit('START', {
      initiator: state.initiator,
      reviewRoleId: state.reviewRoleId,
      mission: state.mission,
      targetModel: state.targetModel,
      targetEffort: state.targetEffort,
      roleModels: state.roleModels,
      mode: state.mode,
      effectiveMode: state.effectiveMode,
      scope: state.scope,
      limits: state.limits,
    });

    clearTimer();
    if (!deps.disableTimer) {
      pollTimer = setInterval(() => {
        try { tick(); } catch (e) { log('[auto-driver] tick error: ' + e.message); }
      }, state.limits.pollIntervalMs);
      if (typeof pollTimer.unref === 'function') pollTimer.unref();
    }

    if (!deps.deferFirstTick) {
      tick();
    }
    return getStatus();
  }

  function enqueueOrStart(params) {
    const p = params || {};
    if (!ACTIVE_STATES.has(state.status)) {
      const st = start(p);
      return {
        ok: true,
        queued: false,
        runId: st.state.runId,
        status: st.state.status,
        reviewRoleId: st.state.reviewRoleId,
        scope: st.state.scope,
        pendingCount: Array.isArray(st.state.pendingRuns) ? st.state.pendingRuns.length : 0,
      };
    }
    if (!Array.isArray(state.pendingRuns)) state.pendingRuns = [];
    if (state.pendingRuns.length >= MAX_PENDING_RUNS) {
      const err = new Error('槽位 ' + slotId + ' 排队已达上限（MAX_PENDING_RUNS=' + MAX_PENDING_RUNS + '），请先清理或等待当前波次完成');
      err.statusCode = 429;
      throw err;
    }
    const entry = normalizeQueuedRun(p);
    state.pendingRuns.push(entry);
    persistState();
    appendAudit('QUEUE_ENQUEUED', {
      queueId: entry.queueId,
      position: state.pendingRuns.length,
      pendingCount: state.pendingRuns.length,
      mission: entry.mission,
      ticketIds: entry.ticketIds,
    });
    log('[auto-driver] enqueued next run ' + entry.queueId + ' (pos=' + state.pendingRuns.length + ')');
    return {
      ok: true,
      queued: true,
      queueId: entry.queueId,
      position: state.pendingRuns.length,
      pendingCount: state.pendingRuns.length,
      item: entry,
    };
  }

  function cancelQueued(queueId) {
    const qid = String(queueId || '').trim();
    if (!qid) {
      throw new Error('CANCEL_QUEUED 必须提供 queueId（或 "*" 清空该槽队列）');
    }
    if (!Array.isArray(state.pendingRuns)) state.pendingRuns = [];
    if (qid === '*') {
      const removedCount = state.pendingRuns.length;
      state.pendingRuns = [];
      state.queuePaused = false;
      state.queuePauseReason = '';
      persistState();
      appendAudit('QUEUE_CLEARED', { removedCount });
      return { ok: true, clearedAll: true, removedCount, pendingCount: 0, pendingRuns: [] };
    }
    const idx = state.pendingRuns.findIndex((item) => item && item.queueId === qid);
    if (idx < 0) {
      const err = new Error('未找到排队项：' + qid);
      err.statusCode = 404;
      throw err;
    }
    const removed = state.pendingRuns.splice(idx, 1)[0];
    if (state.pendingRuns.length === 0) {
      state.queuePaused = false;
      state.queuePauseReason = '';
    }
    persistState();
    appendAudit('QUEUE_CANCELLED', { queueId: qid, pendingCount: state.pendingRuns.length });
    return {
      ok: true,
      queueId: qid,
      removed,
      pendingCount: state.pendingRuns.length,
      pendingRuns: state.pendingRuns.slice(),
    };
  }

  function listQueue() {
    const list = Array.isArray(state.pendingRuns) ? state.pendingRuns.slice() : [];
    return {
      ok: true,
      slotId,
      status: state.status,
      queuePaused: Boolean(state.queuePaused),
      queuePauseReason: state.queuePauseReason || '',
      pendingCount: list.length,
      maxPendingRuns: MAX_PENDING_RUNS,
      pendingRuns: list,
    };
  }

  function emergencyStop(reason) {
    const activeCopy = state.activeDispatches.slice();
    clearTimer();
    for (const item of activeCopy) {
      try {
        if (cancelSession && item.sessionId) cancelSession(item.sessionId);
      } catch (e) {}
    }
    const stopMsg = String(reason || '人类触发一键急停').trim();
    transitionStop('STOPPED_BY_HUMAN', stopMsg, '🛑 ' + stopMsg);
    return getStatus();
  }

  function applySignal(params) {
    const p = params || {};
    const sig = String(p.status || p.signal || '').toUpperCase().trim();
    const summary = String(p.summary || p.pmSummary || p.reason || '').trim();
    if (p.runId && state.runId && String(p.runId) !== state.runId) {
      const err = new Error('停机信号 runId 不匹配（当前 ' + state.runId + '，收到 ' + p.runId + '）');
      err.statusCode = 409;
      throw err;
    }
    if (sig === 'GOAL_SATISFIED') {
      transitionStop(
        'GOAL_SATISFIED',
        summary || 'PM 主动发送 GOAL_SATISFIED 停机信号',
        '🎉 PM 判定目标已达标满意并优雅停机，请查看战报并验收！',
        summary
      );
      return getStatus();
    }
    if (sig === 'REDLINE_STOP') {
      transitionStop(
        'REDLINE_STOP',
        summary || '触发合规/安全红线停机信号',
        '🚨 红线强停：' + (summary || '请人类立即核查'),
        summary
      );
      return getStatus();
    }
    throw new Error('不支持的停机信号：' + sig);
  }

  // 文件指令总线消费器：每 2~3 秒轮询 SimpleFileBrain/Agent_Inbox/auto-driver-command.json
  function processCommandFile() {
    if (processingCmd) return null;
    const cmdFile = getCommandFile();
    if (!cmdFile || !fs.existsSync(cmdFile)) return null;
    const cmd = readJsonFileSafe(cmdFile);
    if (!cmd || typeof cmd !== 'object' || !cmd.cmdId || cmd.consumedAt) return null;

    processingCmd = true;
    try {
      const action = String(cmd.action || cmd.type || '').trim().toUpperCase();
      let resultPayload = {};
      try {
        if (action === 'START') {
          if (cmd.enqueueIfBusy === true) {
            const res = enqueueOrStart(cmd);
            resultPayload = Object.assign({ action }, res);
          } else {
            const st = start(cmd);
            resultPayload = {
              ok: true,
              action,
              queued: false,
              runId: st.state.runId,
              status: st.state.status,
              reviewRoleId: st.state.reviewRoleId,
              scope: st.state.scope,
            };
          }
        } else if (action === 'ENQUEUE_START') {
          const res = enqueueOrStart(cmd);
          resultPayload = Object.assign({ action }, res);
        } else if (action === 'CANCEL_QUEUED') {
          const res = cancelQueued(cmd.queueId);
          resultPayload = Object.assign({ action }, res);
        } else if (action === 'LIST_QUEUE') {
          const res = listQueue();
          resultPayload = Object.assign({ action }, res);
        } else if (action === 'ADD_TICKETS') {
          const st = addTicketsToScope(cmd);
          resultPayload = { ok: true, action, runId: st.state.runId, status: st.state.status, scope: st.state.scope };
        } else if (action === 'SIGNAL') {
          if (!cmd.runId) throw new Error('SIGNAL 指令必须提供匹配的 runId');
          const st = applySignal(cmd);
          resultPayload = { ok: true, action, runId: st.state.runId, status: st.state.status };
        } else if (action === 'STOP') {
          const st = emergencyStop(cmd.reason || '指令总线触发急停');
          resultPayload = { ok: true, action, runId: st.state.runId, status: st.state.status };
        } else {
          throw new Error('未知指令类型：' + action);
        }
      } catch (err) {
        resultPayload = { ok: false, action, error: err.message };
        appendAudit('CMD_ERROR', { cmdId: cmd.cmdId, action, reason: err.message });
      }

      const updatedCmd = Object.assign({}, cmd, {
        consumedAt: nowFn(),
        result: resultPayload,
      });
      try {
        atomicStore.atomicWriteFileSync(cmdFile, JSON.stringify(updatedCmd, null, 2), { encoding: 'utf8' });
      } catch (e) {
        log('[auto-driver] write consumed command failed: ' + e.message);
      }
      return updatedCmd;
    } finally {
      processingCmd = false;
    }
  }

  function startCommandWatcher() {
    if (deps.disableCommandWatcher || cmdTimer) return;
    cmdTimer = setInterval(() => {
      try { processCommandFile(); } catch (e) { log('[auto-driver] cmd watcher error: ' + e.message); }
    }, cmdPollMs);
    if (typeof cmdTimer.unref === 'function') cmdTimer.unref();
  }

  function getStatus() {
    const now = nowFn();
    const inboxDir = getInboxDir();
    if (ACTIVE_STATES.has(state.status)) {
      state.effectiveMode = resolveEffectiveMode(state.mode, now);
    }
    const nightFile = state.nightLogFile || resolveNightLogFile(inboxDir, now);
    let nightLogExists = false;
    let nightLogPreview = '';
    try {
      if (nightFile && fs.existsSync(nightFile)) {
        nightLogExists = true;
        const fullText = fs.readFileSync(nightFile, 'utf8');
        nightLogPreview = fullText.length > 2400 ? fullText.slice(-2400) : fullText;
      }
    } catch (e) {}

    return {
      slotId,
      projectName,
      state: Object.assign({}, state, {
        slotId,
        projectName,
        effectiveMode: resolveEffectiveMode(state.mode, now),
        nightLogFile: nightFile,
      }),
      restartRecovery: Object.assign({}, restartRecovery, {
        currentStatus: state.status,
        autoResumeCount: Math.max(0, Number(state.restartAutoResumeCount) || 0),
        maxAutoResumes: maxRestartAutoResumes,
      }),
      stallWatchdog: {
        warnMs: workerStallWarnMs,
        activeAlerts: Array.isArray(state.stallAlerts) ? state.stallAlerts.map((a) => Object.assign({}, a)) : [],
      },
      recentLogs: readRecentJsonl(logFile, 30).reverse(),
      nightLogExists,
      nightLogPreview,
      stateFile: getStateFile(),
      commandFile: getCommandFile(),
      logFile,
    };
  }

  function shutdown() {
    shuttingDown = true;
    clearTimer();
    clearDrainTimer();
    clearRestartResumeTimer();
    if (cmdTimer) {
      clearInterval(cmdTimer);
      cmdTimer = null;
    }
  }

  loadPersistedState();
  startCommandWatcher();

  return {
    start,
    enqueueOrStart,
    cancelQueued,
    listQueue,
    addTicketsToScope,
    emergencyStop,
    applySignal,
    processCommandFile,
    performRestartRecovery,
    tick,
    getStatus,
    shutdown,
  };
}

module.exports = {
  createAutoDriver,
  resolveEffectiveMode,
  resolveNightLogFile,
  resolveRoleWriteDomain,
  writeDomainsConflict,
  appendNightDecisionRecord,
  ticketMatchesScope,
  formatDateYmd,
  TERMINAL_STATES,
  MAX_PENDING_RUNS,
  DEFAULT_MAX_SAME_PENDING_RECEIPT_REVIEWS,
  DEFAULT_RESTART_RESUME_DELAY_MS,
  DEFAULT_MAX_RESTART_AUTO_RESUMES,
  DEFAULT_WORKER_STALL_WARN_MS,
  isAckedOrDoneReceipt,
  receiptMatchesScopedId,
  buildPendingReceiptSignature,
};
