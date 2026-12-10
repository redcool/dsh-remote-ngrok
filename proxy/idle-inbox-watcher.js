// idle-inbox-watcher.js — 空闲态收件箱哨兵（决策 #43 · 方案 A · 零第三方依赖）
// 职责：
//   1. 兜底扫描中台 inbox-PM.md、中台 inbox-PM_Ops.md 与各子项目 inbox-PM_Ops_<Prj>.md；
//   2. 严格遵循 5 条防刷屏与零打扰铁律：
//      - 首次启动水位基线（忽略历史老旧 R-* 与往日旧单，不轰炸历史收件箱）；
//      - 单 ID 严格幂等（通过 atomic-file-store.js 持久化 tmp/idle-inbox-watcher-state.json 的 wokenIds，每单最多自动唤醒 1 次）；
//      - 忙碌零打断（仅在目标角色 IDLE 时唤醒；BUSY 时跳过且不记入 wokenIds，待转空闲再温和补醒）；
//      - 单次限流（每轮巡检对同一角色最多合并生成 1 条简洁唤醒提示词）；
//      - auto-driver 运行态主动让位不抢单；
//   3. 与 POST /ag/api/roles/wake 共用同一套 IDLE 校验与 wokenIds 幂等状态，避免 post-receipt 与哨兵双醒。
'use strict';

const fs = require('fs');
const path = require('path');
const atomicStore = require('./atomic-file-store');
const bus = require('./bus');

const DEFAULT_INTERVAL_MS = 30000;
const MAX_WOKEN_IDS = 1000;
const MAX_RECENT_WAKES = 40;
const ELIGIBLE_PRIORITIES = new Set(['P0', 'P1']);

function formatLocalDatePrefix(ms) {
  const d = new Date(ms || Date.now());
  const pad = (n) => (n < 10 ? '0' + n : '' + n);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

function formatCompactDate(ms) {
  const d = new Date(ms || Date.now());
  const pad = (n) => (n < 10 ? '0' + n : '' + n);
  return '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate());
}

function makeWakeKey(projectName, roleId, ticketId) {
  const scope = String(projectName || '').trim().toLowerCase() || 'core';
  const role = String(roleId || '').trim().toLowerCase();
  const id = String(ticketId || '').trim();
  return scope + ':' + role + ':' + id;
}

/**
 * 方案 A 精筛规则：判定某条收件箱工单是否满足空闲哨兵自动唤醒资格。
 * - 必须是 status === 'PENDING' 且优先级为 P0 / P1；
 * - 严格忽略 N-* 纯知会单；
 * - 对顶层 PM（inbox-PM.md）仅允许提案/请求前缀 P-* / T-*，严格忽略 R-* 结项汇报单。
 */
function isTicketEligibleForIdleWake(ticket, scopeRole) {
  if (!ticket || !ticket.id) return { eligible: false, reason: 'missing-id' };
  const status = String(ticket.status || '').toUpperCase();
  if (status !== 'PENDING') return { eligible: false, reason: 'status:' + status };
  const priority = String(ticket.priority || '').toUpperCase();
  if (!ELIGIBLE_PRIORITIES.has(priority)) return { eligible: false, reason: 'priority:' + priority };
  const id = String(ticket.id).trim();
  if (/^N-/i.test(id)) return { eligible: false, reason: 'notice-prefix' };
  if (scopeRole === 'PM') {
    if (/^R-/i.test(id)) return { eligible: false, reason: 'pm-ignore-receipt' };
    if (!/^(?:P-|T-)/i.test(id)) return { eligible: false, reason: 'pm-prefix-not-proposal-or-ticket' };
  }
  return { eligible: true, reason: 'ok' };
}

/**
 * 判断工单是否属于「当天新建」的提案（用于首次冷启动水位：历史老旧单全部标为基线跳过，当天新提案 P-* 仍可按配置唤醒）。
 */
function isCreatedToday(ticket, nowMs) {
  if (!ticket) return false;
  const todayDash = formatLocalDatePrefix(nowMs);
  const todayCompact = formatCompactDate(nowMs);
  const created = String(ticket.created || '').trim();
  if (created) {
    return created.startsWith(todayDash);
  }
  const id = String(ticket.id || '').trim();
  return id.includes(todayCompact);
}

function buildMergedWakePrompt({ roleId, projectName, inboxDisplayPath, tickets, triggerSource }) {
  const list = Array.isArray(tickets) ? tickets : [];
  const summaryLines = list.map((t) => {
    const pri = t.priority ? ('[' + t.priority + '] ') : '';
    const title = String(t.title || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 120);
    const fromTxt = t.from ? ('（from: ' + t.from + '）') : '';
    return '- ' + pri + '`' + t.id + '` ' + title + fromTxt;
  });
  const scopeLabel = projectName ? ('项目 `' + projectName + '` ') : '中台 ';
  const roleHint = roleId === 'PM'
    ? '请查阅并评估是否拍板/转派，处理后及时更新对应条目状态避免重复滞留。'
    : '请按优先级查阅并按工单流程验收/分派处理，完成后回写收件箱状态。';
  return [
    '【空闲收件箱唤醒 · ' + (triggerSource === 'wake-api' ? '即时回执投递' : '哨兵巡检') + '】',
    scopeLabel + '收件箱 `' + inboxDisplayPath + '` 收到 ' + list.length + ' 条待处理高优单：',
    ...summaryLines,
    roleHint,
  ].join('\n');
}

function createIdleInboxWatcher(options) {
  const opts = options || {};
  const stateFile = opts.stateFile || '';
  const disablePersistence = Boolean(opts.disablePersistence) || !stateFile;
  const intervalMs = Math.max(50, Number(opts.intervalMs) || DEFAULT_INTERVAL_MS);
  const wakeExistingProposalsOnColdStart = opts.wakeExistingProposalsOnColdStart !== false;
  const nowFn = typeof opts.nowFn === 'function' ? opts.nowFn : () => Date.now();
  const log = typeof opts.log === 'function' ? opts.log : () => {};

  const getCoreInboxDir = typeof opts.getCoreInboxDir === 'function' ? opts.getCoreInboxDir : () => '';
  const listSubprojectInboxes = typeof opts.listSubprojectInboxes === 'function' ? opts.listSubprojectInboxes : () => [];
  const getDriverSlotState = typeof opts.getDriverSlotState === 'function' ? opts.getDriverSlotState : () => ({ running: false, reviewRoleId: '' });
  const hasRoleSession = typeof opts.hasRoleSession === 'function' ? opts.hasRoleSession : () => false;
  const isRoleBusy = typeof opts.isRoleBusy === 'function' ? opts.isRoleBusy : () => false;
  const dispatchWake = typeof opts.dispatchWake === 'function' ? opts.dispatchWake : () => ({ ok: false, reason: 'no-dispatcher' });
  const flowLogger = opts.flowLogger || null;
  const onFlowEvent = typeof opts.onFlowEvent === 'function' ? opts.onFlowEvent : null;

  function emitWatcherFlowEvent(payload) {
    try {
      if (onFlowEvent) onFlowEvent(payload);
      else if (flowLogger && typeof flowLogger.appendEvent === 'function') {
        flowLogger.appendEvent(payload).catch(() => {});
      }
    } catch (e) {}
  }

  let timer = null;
  let started = false;
  let coldStartDone = false;
  let lastScanAt = 0;
  let scanCount = 0;
  let lastScanSummary = { checkedTargets: 0, wokenCount: 0, skippedBusy: 0, skippedDriver: 0 };

  let state = {
    version: 1,
    initializedAt: nowFn(),
    wokenIds: {},
    recentWakes: [],
  };

  function pruneState() {
    const entries = Object.entries(state.wokenIds || {});
    if (entries.length > MAX_WOKEN_IDS) {
      entries.sort((a, b) => (Number(b[1] && b[1].at) || 0) - (Number(a[1] && a[1].at) || 0));
      state.wokenIds = Object.fromEntries(entries.slice(0, MAX_WOKEN_IDS));
    }
    if (Array.isArray(state.recentWakes) && state.recentWakes.length > MAX_RECENT_WAKES) {
      state.recentWakes = state.recentWakes.slice(-MAX_RECENT_WAKES);
    }
  }

  function persistStateSync() {
    if (disablePersistence) return;
    try {
      pruneState();
      atomicStore.atomicWriteFileSync(stateFile, JSON.stringify(state, null, 2) + '\n', { encoding: 'utf8' });
    } catch (e) {
      log('[idle-watcher] persistState error: ' + (e && e.message));
    }
  }

  function loadState() {
    if (disablePersistence) return false;
    try {
      if (fs.existsSync(stateFile)) {
        const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          state = {
            version: 1,
            initializedAt: Number(parsed.initializedAt) || nowFn(),
            wokenIds: parsed.wokenIds && typeof parsed.wokenIds === 'object' ? parsed.wokenIds : {},
            recentWakes: Array.isArray(parsed.recentWakes) ? parsed.recentWakes : [],
          };
          coldStartDone = true;
          return true;
        }
      }
    } catch (e) {
      log('[idle-watcher] loadState error: ' + (e && e.message));
    }
    return false;
  }

  function collectWatchTargets() {
    const targets = [];
    const coreInbox = getCoreInboxDir();
    if (coreInbox && fs.existsSync(coreInbox)) {
      targets.push({
        projectName: '',
        scopeRole: 'PM',
        roleId: 'PM',
        inboxDir: coreInbox,
        inboxFile: path.join(coreInbox, 'inbox-PM.md'),
        displayPath: 'SimpleFileBrain/Agent_Inbox/inbox-PM.md',
      });
      targets.push({
        projectName: '',
        scopeRole: 'PM_Ops',
        roleId: 'PM_Ops',
        inboxDir: coreInbox,
        inboxFile: path.join(coreInbox, 'inbox-PM_Ops.md'),
        displayPath: 'SimpleFileBrain/Agent_Inbox/inbox-PM_Ops.md',
      });
    }
    const subList = listSubprojectInboxes() || [];
    for (const sub of subList) {
      if (!sub || !sub.project || !sub.inboxDir) continue;
      const roleId = sub.roleId || ('PM_Ops_' + sub.project);
      targets.push({
        projectName: sub.project,
        scopeRole: 'PM_Ops_Sub',
        roleId,
        inboxDir: sub.inboxDir,
        inboxFile: path.join(sub.inboxDir, 'inbox-' + roleId + '.md'),
        displayPath: sub.displayPath || (sub.project + '/SimpleFileBrain/Agent_Inbox/inbox-' + roleId + '.md'),
      });
    }
    return targets;
  }

  function readTargetPendingTickets(target) {
    const out = [];
    const seenIds = new Set();
    if (target.inboxFile && fs.existsSync(target.inboxFile)) {
      try {
        const md = fs.readFileSync(target.inboxFile, 'utf8');
        const parsed = bus.parseInboxMarkdown(md, target.roleId) || [];
        for (const t of parsed) {
          if (t && t.id && !seenIds.has(t.id)) {
            seenIds.add(t.id);
            out.push(t);
          }
        }
      } catch (e) {}
    }
    // 兼容 receipts/*.md 独立原子回执（通过 bus.listAllTickets 筛选投向当前 target.roleId 的条目）
    const receiptsDir = target.inboxDir ? path.join(target.inboxDir, 'receipts') : '';
    if (receiptsDir && fs.existsSync(receiptsDir)) {
      try {
        const all = (bus.listAllTickets(target.inboxDir).tickets || []).filter((rt) => rt && rt.isReceiptFile);
        for (const rt of all) {
          if (!rt || !rt.id || seenIds.has(rt.id)) continue;
          if (String(rt.to || rt.inboxRole || '').toLowerCase() === target.roleId.toLowerCase()) {
            seenIds.add(rt.id);
            out.push(rt);
          }
        }
      } catch (e) {}
    }
    return out;
  }

  /**
   * 首次冷启动水位初始化：将历史遗留的旧单与 R-* 标记为 cold-start-baseline 避免上线瞬间误轰炸，
   * 当天新建的 P-* 提案在 wakeExistingProposalsOnColdStart=true 时保留给首轮唤醒。
   */
  function establishColdStartBaselineIfNeeded() {
    if (coldStartDone) return;
    const now = nowFn();
    const targets = collectWatchTargets();
    let marked = 0;
    for (const target of targets) {
      const tickets = readTargetPendingTickets(target);
      for (const t of tickets) {
        if (String(t.status || '').toUpperCase() !== 'PENDING') continue;
        const wk = makeWakeKey(target.projectName, target.roleId, t.id);
        if (state.wokenIds[wk]) continue;
        const isTodayProposal = Boolean(
          wakeExistingProposalsOnColdStart &&
          /^P-/i.test(String(t.id || '')) &&
          ELIGIBLE_PRIORITIES.has(String(t.priority || '').toUpperCase()) &&
          isCreatedToday(t, now)
        );
        if (isTodayProposal) continue;
        state.wokenIds[wk] = {
          roleId: target.roleId,
          project: target.projectName,
          id: t.id,
          at: now,
          source: 'cold-start-baseline',
          title: String(t.title || '').slice(0, 100),
        };
        marked++;
      }
    }
    state.initializedAt = now;
    coldStartDone = true;
    persistStateSync();
    if (marked > 0) {
      log('[idle-watcher] cold-start baseline marked ' + marked + ' historical pending item(s)');
    }
  }

  function shouldYieldToRunningDriver(projectName, roleId, scopeRole) {
    const slotInfo = getDriverSlotState(projectName || '') || {};
    if (!slotInfo.running) return false;
    if (scopeRole === 'PM') {
      // 中台 PM_Ops 跑自治驱动时，不阻断发给顶层 PM 的新提案；只有当驱动器显式把 PM 设为验收/驱动角色时才让位
      return String(slotInfo.reviewRoleId || '').toLowerCase() === 'pm';
    }
    return true;
  }

  function recordWokenItems(projectName, roleId, tickets, source, sessionId) {
    const now = nowFn();
    for (const t of tickets) {
      const wk = makeWakeKey(projectName, roleId, t.id);
      state.wokenIds[wk] = {
        roleId,
        project: projectName || '',
        id: t.id,
        at: now,
        source,
        sessionId: sessionId || '',
        title: String(t.title || '').slice(0, 100),
      };
    }
    state.recentWakes.push({
      at: now,
      roleId,
      project: projectName || '',
      source,
      ticketIds: tickets.map((x) => x.id),
      sessionId: sessionId || '',
    });
    persistStateSync();
  }

  /**
   * 单次即时唤醒入口（供 POST /ag/api/roles/wake 与 post-receipt.mjs 调用）。
   * 与周期哨兵共享同一套 IDLE 校验、auto-driver 让位规则和 wokenIds 幂等表。
   */
  function wakeRole(params) {
    const p = params || {};
    const roleId = String(p.roleId || p.to || '').trim();
    const ticketId = String(p.ticketId || p.id || '').trim();
    const projectName = String(p.project || '').trim();
    const force = Boolean(p.force);
    const allowWhileDriverRunning = Boolean(p.allowWhileDriverRunning);

    if (!roleId) {
      return { ok: false, status: 'invalid-role', reason: '缺少目标角色 roleId' };
    }

    const priority = String(p.priority || 'P1').toUpperCase();
    const ticketStatus = String(p.status || 'PENDING').toUpperCase();
    const scopeRole = roleId === 'PM' ? 'PM' : (projectName ? 'PM_Ops_Sub' : 'PM_Ops');

    // 过滤规则（除非显式 force）
    if (!force && ticketId) {
      if (ticketStatus !== 'PENDING' && ticketStatus !== 'DISPATCHED') {
        return { ok: true, status: 'skipped-filter', roleId, ticketId, reason: '状态非 PENDING/DISPATCHED: ' + ticketStatus };
      }
      if (!ELIGIBLE_PRIORITIES.has(priority)) {
        return { ok: true, status: 'skipped-filter', roleId, ticketId, reason: '低优先级跳过自动唤醒: ' + priority };
      }
      if (/^N-/i.test(ticketId)) {
        return { ok: true, status: 'skipped-filter', roleId, ticketId, reason: 'N-* 纯知会单不自动唤醒' };
      }
      if (scopeRole === 'PM' && /^R-/i.test(ticketId)) {
        return { ok: true, status: 'skipped-filter', roleId, ticketId, reason: 'inbox-PM.md R-* 结项单不自动唤醒顶层 PM' };
      }
    }

    // 幂等校验（同一 ID 最多自动唤醒 1 次）
    const wakeKey = ticketId ? makeWakeKey(projectName, roleId, ticketId) : '';
    if (!force && wakeKey && state.wokenIds[wakeKey]) {
      return {
        ok: true,
        status: 'already-woken',
        roleId,
        ticketId,
        reason: '该工单已自动唤醒过（幂等防刷屏）',
        previousWake: state.wokenIds[wakeKey],
      };
    }

    // auto-driver 运行态让位校验
    if (!allowWhileDriverRunning && shouldYieldToRunningDriver(projectName, roleId, scopeRole)) {
      return {
        ok: true,
        status: 'skipped-driver-running',
        roleId,
        ticketId,
        reason: '对应槽位 auto-driver 正在运行中，由驱动器统一调度',
      };
    }

    // 目标角色映射与忙碌态校验（BUSY 绝不打断，也不记入 wokenIds）
    if (!hasRoleSession(roleId)) {
      return {
        ok: true,
        status: 'unmapped',
        roleId,
        ticketId,
        reason: '未找到目标角色的会话映射，文件已安全落盘',
      };
    }
    if (isRoleBusy(roleId)) {
      return {
        ok: true,
        status: 'skipped-busy',
        roleId,
        ticketId,
        reason: '目标角色当前 BUSY，已跳过打断（待转 IDLE 后哨兵会自动补醒）',
      };
    }

    const inboxDisplayPath = String(p.inboxDisplayPath || p.inboxFile || '').trim() ||
      (projectName
        ? (projectName + '/SimpleFileBrain/Agent_Inbox/inbox-' + roleId + '.md')
        : ('SimpleFileBrain/Agent_Inbox/inbox-' + roleId + '.md'));
    const ticketEntry = {
      id: ticketId || ('WAKE-' + nowFn()),
      title: String(p.title || '新到达待处理请求').trim(),
      priority,
      from: String(p.from || '').trim(),
    };
    const prompt = String(p.prompt || '').trim() || buildMergedWakePrompt({
      roleId,
      projectName,
      inboxDisplayPath,
      tickets: [ticketEntry],
      triggerSource: 'wake-api',
    });

    const wakeSource = String(p.source || 'wake-api').trim() || 'wake-api';
    const dispatched = dispatchWake({ roleId, prompt, projectName, tickets: [ticketEntry], source: wakeSource });
    if (!dispatched || !dispatched.ok) {
      const failStatus = (dispatched && dispatched.status) || 'dispatch-failed';
      return {
        ok: failStatus === 'skipped-busy',
        status: failStatus,
        roleId,
        ticketId,
        reason: (dispatched && dispatched.reason) || '唤醒派发失败',
      };
    }

    if (ticketId) {
      recordWokenItems(projectName, roleId, [ticketEntry], wakeSource, dispatched.sessionId);
    }
    emitWatcherFlowEvent({
      ts: nowFn(),
      scope: String(p.flowScope || '回环').trim() || '回环',
      action: String(p.flowAction || '唤醒').trim() || '唤醒',
      project: projectName || '',
      summary: String(p.flowSummary || ('回环唤醒空闲 ' + roleId + (ticketId ? (' 处理 ' + ticketId) : '') + (ticketEntry.title ? (' · ' + ticketEntry.title) : ''))).trim(),
    });
    log('[idle-watcher] ' + wakeSource + ' dispatched to idle ' + roleId + (ticketId ? (' for ' + ticketId) : ''));
    return {
      ok: true,
      status: 'woken',
      roleId,
      ticketId,
      sessionId: dispatched.sessionId || '',
      reason: '已成功唤醒空闲角色 ' + roleId,
    };
  }

  /**
   * 单轮巡检（支持定时器周期触发与单测同步直调）。
   */
  function tick() {
    establishColdStartBaselineIfNeeded();
    const now = nowFn();
    lastScanAt = now;
    scanCount += 1;

    const targets = collectWatchTargets();
    const summary = {
      at: now,
      checkedTargets: targets.length,
      wokenCount: 0,
      skippedBusy: 0,
      skippedDriver: 0,
      skippedUnmapped: 0,
      actions: [],
    };

    for (const target of targets) {
      if (shouldYieldToRunningDriver(target.projectName, target.roleId, target.scopeRole)) {
        summary.skippedDriver += 1;
        summary.actions.push({ roleId: target.roleId, project: target.projectName, status: 'skipped-driver-running' });
        continue;
      }

      const allTickets = readTargetPendingTickets(target);
      const pendingNew = [];
      for (const t of allTickets) {
        const check = isTicketEligibleForIdleWake(t, target.scopeRole);
        if (!check.eligible) continue;
        const wk = makeWakeKey(target.projectName, target.roleId, t.id);
        if (state.wokenIds[wk]) continue;
        pendingNew.push(t);
      }

      if (pendingNew.length === 0) continue;

      if (!hasRoleSession(target.roleId)) {
        summary.skippedUnmapped += 1;
        summary.actions.push({
          roleId: target.roleId,
          project: target.projectName,
          status: 'unmapped',
          ticketIds: pendingNew.map((x) => x.id),
        });
        continue;
      }

      if (isRoleBusy(target.roleId)) {
        summary.skippedBusy += 1;
        summary.actions.push({
          roleId: target.roleId,
          project: target.projectName,
          status: 'skipped-busy',
          ticketIds: pendingNew.map((x) => x.id),
        });
        continue;
      }

      // 单次限流：对同一角色本轮所有新单合并为 1 条简洁唤醒提示词
      const prompt = buildMergedWakePrompt({
        roleId: target.roleId,
        projectName: target.projectName,
        inboxDisplayPath: target.displayPath,
        tickets: pendingNew,
        triggerSource: 'watcher',
      });
      const dispatched = dispatchWake({
        roleId: target.roleId,
        prompt,
        projectName: target.projectName,
        tickets: pendingNew,
        source: 'watcher',
      });

      if (dispatched && dispatched.ok) {
        recordWokenItems(target.projectName, target.roleId, pendingNew, 'watcher', dispatched.sessionId);
        emitWatcherFlowEvent({
          ts: nowFn(),
          scope: '哨兵',
          action: '唤醒',
          project: target.projectName || '',
          summary: '唤醒空闲 ' + target.roleId + ' 处理 ' + pendingNew.map((x) => x.id).join(', '),
        });
        summary.wokenCount += 1;
        summary.actions.push({
          roleId: target.roleId,
          project: target.projectName,
          status: 'woken',
          sessionId: dispatched.sessionId || '',
          ticketIds: pendingNew.map((x) => x.id),
        });
        log('[idle-watcher] woken idle ' + target.roleId + ' for [' + pendingNew.map((x) => x.id).join(', ') + ']');
      } else {
        const failStatus = (dispatched && dispatched.status) || 'dispatch-failed';
        if (failStatus === 'skipped-busy') summary.skippedBusy += 1;
        summary.actions.push({
          roleId: target.roleId,
          project: target.projectName,
          status: failStatus,
          reason: (dispatched && dispatched.reason) || '',
          ticketIds: pendingNew.map((x) => x.id),
        });
      }
    }

    lastScanSummary = summary;
    return summary;
  }

  function resetWokenId(keyOrId) {
    const clean = String(keyOrId || '').trim();
    if (!clean) return false;
    let removed = false;
    if (state.wokenIds[clean]) {
      delete state.wokenIds[clean];
      removed = true;
    } else {
      for (const k of Object.keys(state.wokenIds)) {
        if (k.endsWith(':' + clean)) {
          delete state.wokenIds[k];
          removed = true;
        }
      }
    }
    if (removed) persistStateSync();
    return removed;
  }

  function start() {
    if (started) return;
    started = true;
    loadState();
    establishColdStartBaselineIfNeeded();
    if (!opts.disableTimer) {
      timer = setInterval(() => {
        try {
          tick();
        } catch (e) {
          log('[idle-watcher] tick error: ' + (e && e.message));
        }
      }, intervalMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
    }
  }

  function shutdown() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    started = false;
    persistStateSync();
  }

  function getStatus() {
    return {
      enabled: !opts.disableTimer,
      running: Boolean(timer),
      started,
      intervalMs,
      stateFile: disablePersistence ? '' : stateFile,
      initializedAt: state.initializedAt,
      lastScanAt,
      scanCount,
      wokenCount: Object.keys(state.wokenIds || {}).length,
      wokenIds: Object.assign({}, state.wokenIds),
      recentWakes: (state.recentWakes || []).slice(-10),
      lastScanSummary,
    };
  }

  // 初始化时加载持久化状态（不立即启动定时器，由 start() 控制）
  loadState();

  return {
    start,
    tick,
    wakeRole,
    resetWokenId,
    shutdown,
    getStatus,
    _internal: {
      collectWatchTargets,
      establishColdStartBaselineIfNeeded,
      getState: () => state,
    },
  };
}

module.exports = {
  createIdleInboxWatcher,
  isTicketEligibleForIdleWake,
  makeWakeKey,
  buildMergedWakePrompt,
  DEFAULT_INTERVAL_MS,
};
