'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bus = require('./bus');

const DEFAULT_POLL_MS = 12000;
const DEFAULT_MAX_RETRIES_PER_TICKET = 2;
const DEFAULT_MAX_TOTAL_DISPATCHES = 8;
const DEFAULT_MAX_CONCURRENCY = 1;
const DEFAULT_MAX_CONSECUTIVE_FAILURES = 2;

const ACTIVE_STATES = new Set(['RUNNING']);
const TERMINAL_STATES = new Set(['IDLE', 'GOAL_SATISFIED', 'PAUSED_WAITING_HUMAN', 'STOPPED_BY_HUMAN', 'FUSE_TRIPPED', 'REDLINE_STOP']);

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

function appendNightDecisionRecord(nightLogFile, record) {
  if (!nightLogFile) throw new Error('夜班日志路径为空');
  fs.mkdirSync(path.dirname(nightLogFile), { recursive: true });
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

  if (!fs.existsSync(nightLogFile)) {
    const header = '# 夜班自主决策记录（' + formatDateYmd(Date.now()) + '）\n\n> 依据 `Agent工作纪律.md` 第 5 条（22:00 - 10:00）与《有界自治驱动与夜班模式规范》自动归档，晨间随战报一并呈交人类复核。\n\n';
    fs.writeFileSync(nightLogFile, header + block, 'utf8');
  } else {
    const cur = fs.readFileSync(nightLogFile, 'utf8');
    const sep = cur.endsWith('\n\n') ? '' : (cur.endsWith('\n') ? '\n' : '\n\n');
    fs.appendFileSync(nightLogFile, sep + block, 'utf8');
  }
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

function createAutoDriver(deps) {
  const getInboxDir = deps.getInboxDir;
  const getProjects = deps.getProjects;
  const dispatchRolePrompt = deps.dispatchRolePrompt; // ({ roleId, prompt, ticketId }) => { sessionId, cwd, session }
  const getSessionById = deps.getSessionById;         // (sessionId) => session | null
  const cancelSession = deps.cancelSession;           // (sessionId) => void
  const nowFn = deps.nowFn || (() => Date.now());
  const log = deps.log || (() => {});
  const rootDir = deps.rootDir || path.resolve(__dirname, '..');
  const logFile = deps.logFile || path.join(rootDir, 'tmp', 'auto-driver-log.jsonl');

  let pollTimer = null;
  let ticking = false;
  let needsPmReview = false;
  let lastReviewHint = '';

  function getStateFile() {
    const inboxDir = getInboxDir();
    if (!inboxDir) return path.join(rootDir, 'tmp', 'auto-driver-state.json');
    return path.join(inboxDir, 'auto-driver-state.json');
  }

  function makeInitialState() {
    const now = nowFn();
    const inboxDir = getInboxDir();
    return {
      runId: '',
      status: 'IDLE',
      mission: '',
      mode: 'auto',
      effectiveMode: resolveEffectiveMode('auto', now),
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
      },
      activeDispatches: [], // [{ sessionId, roleId, ticketId, cwd, startedAt, kind }]
    };
  }

  let state = makeInitialState();

  function loadPersistedState() {
    const disk = readJsonFileSafe(getStateFile());
    if (!disk || typeof disk !== 'object') return;
    // 服务重启时，之前若处于 RUNNING 则自动落为 STOPPED_BY_HUMAN（需人类重新启动，避免重启误跑）
    const prevStatus = String(disk.status || 'IDLE');
    state = Object.assign(makeInitialState(), disk, {
      limits: Object.assign(makeInitialState().limits, disk.limits || {}),
      counters: Object.assign(makeInitialState().counters, disk.counters || {}),
      activeDispatches: [],
    });
    if (prevStatus === 'RUNNING') {
      state.status = 'STOPPED_BY_HUMAN';
      state.stopReason = '服务重启，已自动安全暂停，等待人类按需重新启动';
      state.stoppedAt = nowFn();
      persistState();
    }
  }

  function persistState() {
    const stateFile = getStateFile();
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      state.updatedAt = nowFn();
      fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8');
    } catch (e) {
      log('[auto-driver] persistState error: ' + e.message);
    }
  }

  function appendAudit(event, fields) {
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      const ts = nowFn();
      const entry = Object.assign({
        ts,
        time: formatDateTime(ts),
        runId: state.runId || '',
        event,
        round: state.counters.round || 0,
        mode: state.effectiveMode || resolveEffectiveMode(state.mode, ts),
      }, fields || {});
      fs.appendFileSync(logFile, JSON.stringify(entry) + '\n', 'utf8');
    } catch (e) {
      log('[auto-driver] appendAudit error: ' + e.message);
    }
  }

  function clearTimer() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function transitionStop(newStatus, reason, notice, pmSummary) {
    clearTimer();
    state.status = newStatus;
    state.stopReason = reason || '';
    state.stoppedAt = nowFn();
    state.activeDispatches = [];
    if (pmSummary) state.pmSummary = pmSummary;
    state.humanNotice = notice || reason || '';
    needsPmReview = false;
    persistState();
    appendAudit('STOP', { status: newStatus, reason: state.stopReason });
    log('[auto-driver] stopped -> ' + newStatus + ': ' + state.stopReason);
  }

  function buildNightPolicyBlock(effectiveMode, nightLogPath) {
    if (effectiveMode === 'night') {
      return [
        '【当前模式：🌙 夜班托管模式（22:00 - 10:00 / 手动夜班）】',
        '- 遇到非红线需求歧义或方案二选一时，由 PM 自主权衡拍板并直接置 `[DISPATCHED]` 继续推进。',
        '- 每次自主拍板必须追加写入 `' + nightLogPath + '`（严格三段格式：`问题描述` / `分析过程` / `决定`），供晨间人类复核。',
        '- 绝不可越过的红线（触发即在 `SimpleFileBrain/Agent_Inbox/auto-driver-state.json` 写入 `"status": "REDLINE_STOP"` 并说明原因）：1）`git push --force` 或改写公开仓库历史；2）物理硬删文件（仅可移入 `.trash/`）；3）引入未授权付费凭据、改动敏感 `.env` 或放行商业/GPL 合规违禁内容。',
      ].join('\n');
    }
    return [
      '【当前模式：☀️ 白班模式】',
      '- 遇到重大方向分歧或需人类拍板的事项，保持 `[PENDING]`，调度器会自动暂停并高亮通知人类。',
    ].join('\n');
  }

  function buildPmStopProtocolBlock() {
    return [
      '【有界自治停机协议】',
      '- 若你评估本轮目标已基本达标满意、全部验收闭环，请立即在 `SimpleFileBrain/Agent_Inbox/auto-driver-state.json` 中将 `"status"` 设为 `"GOAL_SATISFIED"` 并填写 `"pmSummary"` 一页纸总结（或在 `inbox-PM.md` 写明 `STOP: GOAL_SATISFIED`），调度器将立即优雅停机并通知人类查看，绝不空转。',
      '- Git 提交/推送仍由 PM 单口统一把关，执行角色只管开发与自测。',
    ].join('\n');
  }

  function buildMissionInitPrompt() {
    const eff = state.effectiveMode;
    const nightRel = 'SimpleFileBrain/ProjectManager/夜班-' + formatDateYmd(nowFn()) + '.md';
    return [
      '【有界自治驱动启动 — PM 首轮统筹】',
      '- **本轮驱动 ID**：`' + state.runId + '`',
      '- **人类目标（Mission）**：' + (state.mission || '巡检当前所有已派发工单并推进闭环验收'),
      '- **安全上限**：单单最多自动返工 `' + state.limits.maxRetriesPerTicket + '` 轮；整轮总唤醒上限 `' + state.limits.maxTotalDispatches + '` 次。',
      '',
      buildNightPolicyBlock(eff, nightRel),
      '',
      '请你作为 PM 立即评估该目标：',
      '1. 检查 `SimpleFileBrain/Agent_Inbox/` 现有工单与各角色同步档案；',
      '2. 若需执行角色开工/修复/测试，直接往对应 `inbox-<RoleId>.md` 写入或更新 `[DISPATCHED]` 工单，调度器将在下个轮询周期自动唤醒空闲角色执行；',
      '3. 若目标已经达成、无需继续派单，按下方停机协议标记 `GOAL_SATISFIED`。',
      '',
      buildPmStopProtocolBlock(),
    ].join('\n');
  }

  function buildPmReviewPrompt(pendingPmTickets, pendingOtherTickets, reasonHint) {
    const eff = state.effectiveMode;
    const nightRel = 'SimpleFileBrain/ProjectManager/夜班-' + formatDateYmd(nowFn()) + '.md';
    const pmLines = (pendingPmTickets || []).map((t) => '  - `' + t.id + '`（from ' + t.from + '）: ' + t.title).join('\n');
    const otherLines = (pendingOtherTickets || []).map((t) => '  - `' + t.id + '`（to ' + t.to + '）: ' + t.title).join('\n');
    return [
      '【有界自治驱动 — PM 阶段验收与下轮决策】',
      '- **本轮目标（Mission）**：' + (state.mission || '推进既有工单验收闭环'),
      '- **触发原因**：' + (reasonHint || '执行角色已回报完工或存在待裁决工单'),
      pmLines ? ('- **inbox-PM.md 待验收工单**：\n' + pmLines) : '',
      otherLines ? ('- **待拍板 [PENDING] 工单**：\n' + otherLines) : '',
      '',
      buildNightPolicyBlock(eff, nightRel),
      '',
      '请执行以下评估动作：',
      '1. 复核刚完工角色的输出、测试与同步档案（必要时派发 `QA` 做独立复测）；',
      '2. 若未达标或仍有下一环，直接更新对应收件箱为 `[DISPATCHED]` 进入下一轮；',
      '3. 统一把关需提交的仓库 Git commit/push；',
      '4. 若本轮目标已达标满意且队列清空，按下方停机协议标记 `GOAL_SATISFIED` 优雅停机并输出一页纸战报。',
      '',
      buildPmStopProtocolBlock(),
    ].filter(Boolean).join('\n');
  }

  function buildWorkerBoundedPrompt(ticket) {
    const inboxDisplay = 'SimpleFileBrain/Agent_Inbox/inbox-' + (ticket.to || ticket.inboxRole) + '.md';
    return [
      bus.buildDispatchPrompt(ticket, inboxDisplay),
      '',
      '【有界自治模式附加约束】',
      '- 本任务由「有界自治驱动器」自动唤醒（轮次 ID：`' + state.runId + '`）。',
      '- 专注完成本工单开发/测试与自检；**不要直接执行跨仓 git commit/push**（由 PM 单口统一提交把关，避免 `.git/index.lock` 竞争）。',
      '- 完工后请务必将本工单改为 `[DONE]` 并填好 `reply`，如有验收汇报请投递一条 `[PENDING]` 至 `SimpleFileBrain/Agent_Inbox/inbox-PM.md` 供 PM/QA 复核。',
    ].join('\n');
  }

  function checkExternalStopSignal(allTickets) {
    const disk = readJsonFileSafe(getStateFile());
    if (disk && typeof disk === 'object') {
      const diskStatus = String(disk.status || '').toUpperCase();
      const diskSignal = String(disk.signal || '').toUpperCase();
      const pmSummary = typeof disk.pmSummary === 'string' ? disk.pmSummary.trim() : '';
      if (diskStatus === 'GOAL_SATISFIED' || diskSignal === 'GOAL_SATISFIED') {
        transitionStop(
          'GOAL_SATISFIED',
          'PM 已标记 GOAL_SATISFIED（本轮目标达标满意）',
          '🎉 PM 判定本轮目标已达标满意并优雅停机，请查看战报并验收！',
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

    // 也兼容 PM 在 inbox-PM.md 中写入 STOP: GOAL_SATISFIED 标记
    const pmTickets = (allTickets || []).filter((t) => (t.to === 'PM' || t.inboxRole === 'PM'));
    for (const t of pmTickets) {
      const text = (t.reply || '') + '\n' + (t.detail || '');
      if (/\bSTOP\s*:\s*GOAL_SATISFIED\b/i.test(text) && t.status === 'DONE') {
        transitionStop(
          'GOAL_SATISFIED',
          'PM 在工单 ' + t.id + ' 中写入 STOP: GOAL_SATISFIED',
          '🎉 PM 判定目标已达标（' + t.id + '），自治驱动已温和停机，请人类验收！',
          t.reply || t.title
        );
        return true;
      }
    }
    return false;
  }

  function reconcileActiveDispatches(allTickets) {
    if (!state.activeDispatches.length) return;
    const byId = new Map();
    for (const t of allTickets) byId.set(t.id, t);

    const stillActive = [];
    for (const item of state.activeDispatches) {
      const sess = getSessionById(item.sessionId);
      const isRunning = Boolean(sess && sess.status === 'running');
      if (isRunning) {
        stillActive.push(item);
        continue;
      }
      const durationMs = Math.max(0, nowFn() - (item.startedAt || nowFn()));
      const sessError = Boolean(sess && sess.status === 'error');
      const ticket = item.ticketId ? byId.get(item.ticketId) : null;

      if (item.kind === 'worker') {
        const done = Boolean(ticket && ticket.status === 'DONE');
        if (done) {
          state.counters.consecutiveFailures = 0;
          needsPmReview = true;
          lastReviewHint = '角色 ' + item.roleId + ' 已完成工单 ' + item.ticketId + '（[DONE]），请验收评估';
          appendAudit('WORKER_DONE', {
            role: item.roleId,
            ticketId: item.ticketId,
            durationMs,
            status: 'DONE',
          });
        } else if (sessError || (ticket && ticket.status === 'DISPATCHED')) {
          state.counters.consecutiveFailures = (state.counters.consecutiveFailures || 0) + 1;
          appendAudit('WORKER_INCOMPLETE', {
            role: item.roleId,
            ticketId: item.ticketId,
            durationMs,
            status: sessError ? 'ERROR' : 'STILL_DISPATCHED',
            reason: sessError ? '会话执行报错' : '会话结束但工单仍为 DISPATCHED',
          });
        }
      } else {
        // PM 轮次结束
        if (sessError) {
          state.counters.consecutiveFailures = (state.counters.consecutiveFailures || 0) + 1;
          appendAudit('PM_ERROR', { role: 'PM', durationMs, status: 'ERROR' });
        } else {
          state.counters.consecutiveFailures = 0;
          appendAudit('PM_DONE', { role: 'PM', durationMs, status: 'IDLE' });
        }
      }
    }
    state.activeDispatches = stillActive;
  }

  function dispatchNow(roleId, prompt, kind, ticketId) {
    const res = dispatchRolePrompt({ roleId, prompt, ticketId: ticketId || '' });
    state.counters.totalDispatches = (state.counters.totalDispatches || 0) + 1;
    state.counters.round = (state.counters.round || 0) + 1;
    if (kind === 'worker' && ticketId) {
      state.counters.ticketAttempts[ticketId] = (state.counters.ticketAttempts[ticketId] || 0) + 1;
    } else if (kind === 'pm_review') {
      state.counters.pmReviewDispatches = (state.counters.pmReviewDispatches || 0) + 1;
    }
    state.activeDispatches.push({
      sessionId: res.sessionId,
      roleId,
      ticketId: ticketId || '',
      cwd: res.cwd || '',
      startedAt: nowFn(),
      kind,
    });
    appendAudit('DISPATCH', {
      role: roleId,
      ticketId: ticketId || '',
      kind,
      status: 'RUNNING',
    });
    persistState();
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

      // 1. 先检查 PM 外部停机信号（GOAL_SATISFIED / REDLINE_STOP）
      if (checkExternalStopSignal(allTickets)) {
        return state;
      }

      // 2. 结算已结束的运行中会话
      reconcileActiveDispatches(allTickets);

      // 结算后再复查一次停机信号（可能刚结束的正是 PM 写入了 GOAL_SATISFIED）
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
      const activeCwds = new Set(state.activeDispatches.map((d) => String(d.cwd || '').toLowerCase()).filter(Boolean));

      // 5. 若有明确 Mission 且首轮尚未唤醒 PM，先唤醒 PM 拆解/校准任务
      if (state.counters.totalDispatches === 0 && state.mission) {
        try {
          dispatchNow('PM', buildMissionInitPrompt(), 'pm_init', '');
        } catch (e) {
          state.counters.consecutiveFailures++;
          appendAudit('DISPATCH_ERROR', { role: 'PM', reason: e.message });
          persistState();
        }
        return state;
      }

      // 6. 优先派发执行角色（非 PM、非 DSH FeiTuCart）的 [DISPATCHED] 工单
      const workerTickets = allTickets.filter((t) => {
        if (t.status !== 'DISPATCHED') return false;
        const roleId = t.to || t.inboxRole;
        if (!roleId || roleId === 'PM' || roleId === 'FeiTuCart') return false;
        if (!projMap.has(roleId)) return false;
        if (activeRoles.has(roleId)) return false;
        const attempts = state.counters.ticketAttempts[t.id] || 0;
        if (attempts >= state.limits.maxRetriesPerTicket) return false;
        const cwdLow = String(projMap.get(roleId).cwd || '').toLowerCase();
        // 同一独立业务代码仓绝不并发双写（根目录中台角色已通过 activeRoles 互斥，且默认 maxConcurrency=1）
        if (cwdLow && activeCwds.has(cwdLow)) return false;
        return true;
      });

      // 按优先级 P0 > P1 > P2 > P3 排序
      const priRank = { P0: 0, P1: 1, P2: 2, P3: 3 };
      workerTickets.sort((a, b) => (priRank[a.priority] ?? 9) - (priRank[b.priority] ?? 9));

      if (workerTickets.length > 0 && state.counters.totalDispatches < state.limits.maxTotalDispatches) {
        const picked = workerTickets[0];
        const roleId = picked.to || picked.inboxRole;
        try {
          dispatchNow(roleId, buildWorkerBoundedPrompt(picked), 'worker', picked.id);
        } catch (e) {
          state.counters.consecutiveFailures++;
          appendAudit('DISPATCH_ERROR', { role: roleId, ticketId: picked.id, reason: e.message });
          persistState();
        }
        return state;
      }

      // 检查是否仍有超重试上限卡住的 [DISPATCHED] 工单
      const stuckWorkerTickets = allTickets.filter((t) => {
        if (t.status !== 'DISPATCHED') return false;
        const roleId = t.to || t.inboxRole;
        if (!roleId || roleId === 'PM' || roleId === 'FeiTuCart' || !projMap.has(roleId)) return false;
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

      // 7. 若当前仍有活跃子任务在跑，不抢跑 PM
      if (state.activeDispatches.length > 0) {
        persistState();
        return state;
      }

      // 8. 检查 inbox-PM.md 待验收工单 或 刚有角色完工
      const pendingPm = allTickets.filter((t) => (t.status === 'PENDING' || t.status === 'DISPATCHED') && (t.to === 'PM' || t.inboxRole === 'PM'));
      const pendingOther = allTickets.filter((t) => t.status === 'PENDING' && t.to !== 'PM' && t.inboxRole !== 'PM');

      if ((pendingPm.length > 0 || needsPmReview) && state.counters.totalDispatches < state.limits.maxTotalDispatches) {
        const hint = lastReviewHint || ('发现 ' + pendingPm.length + ' 条 PM 收件箱待处理工单');
        needsPmReview = false;
        lastReviewHint = '';
        try {
          dispatchNow('PM', buildPmReviewPrompt(pendingPm, state.effectiveMode === 'night' ? pendingOther : [], hint), 'pm_review', pendingPm[0] ? pendingPm[0].id : '');
        } catch (e) {
          state.counters.consecutiveFailures++;
          appendAudit('DISPATCH_ERROR', { role: 'PM', reason: e.message });
          persistState();
        }
        return state;
      }

      // 9. 处理其他角色的 [PENDING] 工单（白班暂停等人类；夜班交 PM 自主拍板并留痕）
      if (pendingOther.length > 0) {
        if (state.effectiveMode === 'night' && state.counters.totalDispatches < state.limits.maxTotalDispatches) {
          try {
            dispatchNow(
              'PM',
              buildPmReviewPrompt([], pendingOther, '夜班模式发现 ' + pendingOther.length + ' 条 [PENDING] 待拍板工单，请权衡后自主决策并写入夜班日志'),
              'pm_night_decide',
              pendingOther[0].id
            );
          } catch (e) {
            state.counters.consecutiveFailures++;
            appendAudit('DISPATCH_ERROR', { role: 'PM', reason: e.message });
            persistState();
          }
          return state;
        }
        const ids = pendingOther.map((t) => t.id + '(' + (t.to || t.inboxRole) + ')').join('、');
        transitionStop(
          'PAUSED_WAITING_HUMAN',
          '白班模式发现 ' + pendingOther.length + ' 条 [PENDING] 待人类拍板工单：' + ids,
          '🟡 等待人类拍板：发现待确认工单 ' + ids + '（也可在 /hub 切换夜班托管交由 PM 决策）。'
        );
        return state;
      }

      // 10. 队列彻底清空且无活跃任务 → 温和停机通知人类
      transitionStop(
        'GOAL_SATISFIED',
        '所有可执行 [DISPATCHED] 队列已清空且验收闭环，自动温和停机',
        '🎉 本轮有界自治队列已全部清空，请人类验收成果！'
      );
      return state;
    } finally {
      ticking = false;
    }
  }

  function start(params) {
    const p = params || {};
    if (ACTIVE_STATES.has(state.status)) {
      const err = new Error('有界自治驱动器已在运行中，请先停止后再启动新一轮');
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

    state = makeInitialState();
    state.runId = 'ad_' + crypto.randomBytes(4).toString('hex');
    state.status = 'RUNNING';
    state.mission = String(p.mission || '').trim().slice(0, 600);
    state.mode = mode;
    state.effectiveMode = resolveEffectiveMode(mode, now);
    state.startedAt = now;
    state.updatedAt = now;
    state.nightLogFile = resolveNightLogFile(inboxDir, now);
    state.limits = {
      maxRetriesPerTicket: clampInt(p.maxRetriesPerTicket, DEFAULT_MAX_RETRIES_PER_TICKET, 1, 5),
      maxTotalDispatches: clampInt(p.maxTotalDispatches, DEFAULT_MAX_TOTAL_DISPATCHES, 1, 20),
      maxConcurrency: clampInt(p.maxConcurrency, DEFAULT_MAX_CONCURRENCY, 1, 2),
      maxConsecutiveFailures: clampInt(p.maxConsecutiveFailures, DEFAULT_MAX_CONSECUTIVE_FAILURES, 1, 5),
      pollIntervalMs: clampInt(p.pollIntervalMs, DEFAULT_POLL_MS, 2000, 60000),
    };
    needsPmReview = false;
    lastReviewHint = '';

    persistState();
    appendAudit('START', {
      mission: state.mission,
      mode: state.mode,
      effectiveMode: state.effectiveMode,
      limits: state.limits,
    });

    clearTimer();
    if (!deps.disableTimer) {
      pollTimer = setInterval(() => {
        try { tick(); } catch (e) { log('[auto-driver] tick error: ' + e.message); }
      }, state.limits.pollIntervalMs);
      if (typeof pollTimer.unref === 'function') pollTimer.unref();
    }

    // 启动后立即执行首轮检查
    if (!deps.deferFirstTick) {
      tick();
    }
    return getStatus();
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
    const sig = String((params && (params.status || params.signal)) || '').toUpperCase().trim();
    const summary = String((params && (params.summary || params.pmSummary || params.reason)) || '').trim();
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

  function getStatus() {
    const now = nowFn();
    const inboxDir = getInboxDir();
    // 若非运行中，同步读一次磁盘上的 PM 摘要以免遗漏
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
      state: Object.assign({}, state, {
        effectiveMode: resolveEffectiveMode(state.mode, now),
        nightLogFile: nightFile,
      }),
      recentLogs: readRecentJsonl(logFile, 30).reverse(),
      nightLogExists,
      nightLogPreview,
      stateFile: getStateFile(),
      logFile,
    };
  }

  function shutdown() {
    clearTimer();
  }

  loadPersistedState();

  return {
    start,
    emergencyStop,
    applySignal,
    tick,
    getStatus,
    shutdown,
  };
}

module.exports = {
  createAutoDriver,
  resolveEffectiveMode,
  resolveNightLogFile,
  appendNightDecisionRecord,
  formatDateYmd,
  TERMINAL_STATES,
};
