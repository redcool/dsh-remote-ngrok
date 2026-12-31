'use strict';

const fs = require('fs');
const path = require('path');
const bus = require('../bus');
const autoDriverMod = require('../auto-driver');
const memoryArchiveMod = require('../memory-archive');
const flowLoggerMod = require('../flow-logger');
const atomicStore = require('../atomic-file-store');
const { ALLOWED_EFFORTS, formatLocalTime } = require('./http-utils');

function createDriverSlotsManager(ctx) {
  const {
    opts,
    ROOT_DIR,
    sessions,
    log,
    flowLogger,
    memoryArchiver,
    getInboxDir,
    getProjects,
    getPrimaryStudioRoot,
    getFederatedRolesForStudioDir,
    parseBrainLabel,
    canLaunchDsh,
    resolveVirtualDshRoleProject,
    hasMappedRoleSession,
    resolveOrCreateRoleSession,
    resolveEffectiveSessionModel,
    sendUserMessage,
    releaseProcess,
    broadcast,
    serializeSessionSummary,
    persistSessions,
    writeSessionProfile,
    getIdleInboxWatcher,
  } = ctx;

  const projectDriverSlots = new Map();
  const upwardWakeTimers = new Set();
  const UPWARD_CALLBACK_STATUSES = new Set(['GOAL_SATISFIED', 'REDLINE_STOP', 'LIMIT_REACHED', 'FUSE_TRIPPED']);
  const disableUpwardWake = Boolean(opts.disableUpwardWake);
  const disableCoreStopWake = Boolean(opts.disableCoreStopWake);
  const upwardWakeDelayMs = opts.upwardWakeDelayMs != null ? Math.max(0, Number(opts.upwardWakeDelayMs)) : 300;

  function buildUpwardWakePrompt(prj, receiptId, info) {
    const status = String((info && info.status) || 'GOAL_SATISFIED');
    const isAlert = status !== 'GOAL_SATISFIED';
    const runId = String((info && info.runId) || 'unknown').trim() || 'unknown';
    const pmNoticeId = 'P-UP-' + prj + '-' + runId;
    return [
      '【子项目自治槽位停机向上回传 · ' + prj + '（' + status + '）】',
      '- **回执编号**：`' + receiptId + '`（已原子写入 `SimpleFileBrain/Agent_Inbox/inbox-PM_Ops.md`）',
      '- **来源项目**：`' + prj + '` · **runId**：`' + ((info && info.runId) || '') + '` · **停机原因**：' + ((info && info.reason) || status),
      (info && info.pmSummary) ? ('- **项目执行 PM 总结**：' + String(info.pmSummary).replace(/\r?\n/g, ' ').slice(0, 360)) : '',
      '',
      '请你作为中台 `PM_Ops` 执行以下结项同步动作（' + (isAlert ? '异常停机请优先排查告警' : '正常结项闭环') + '）：',
      '1. 查阅 `SimpleFileBrain/Agent_Inbox/inbox-PM_Ops.md` 中刚收到的 `' + receiptId + '` 结项回执及 `' + prj + '/SimpleFileBrain/Agent_Inbox/board.md`；',
      '2. 将 `' + prj + '` 最新版本号、commit 与里程碑状态同步更新至全局 `SimpleFileBrain/Agent_Inbox/board.md`；',
      '3. 检查子项目是否有待转中台的需求缺口需要统筹分单或上呈顶层 `PM`/人类；',
      '4. 完成后将 `' + receiptId + '` 标为 `[DONE]`；若发现待人类确认事项或跨项目阻断需求，应向 `SimpleFileBrain/Agent_Inbox/inbox-PM.md` 补写 `[PENDING] [P1]`；正常结项平台已自动落盘 `' + pmNoticeId + '` 通知顶层 `PM` 验收，避免重复刷屏。',
    ].filter(Boolean).join('\n');
  }

  function areAllStudioSlotsIdle(stoppedPrj) {
    try {
      const coreStatus = autoDriver && typeof autoDriver.getStatus === 'function' ? autoDriver.getStatus() : null;
      const coreSt = String((coreStatus && coreStatus.state && coreStatus.state.status) || 'IDLE').toUpperCase();
      if (coreSt === 'RUNNING') return false;
      for (const [key, slot] of projectDriverSlots.entries()) {
        if (stoppedPrj && key === stoppedPrj) continue;
        const stObj = slot && typeof slot.getStatus === 'function' ? slot.getStatus() : null;
        const st = String((stObj && stObj.state && stObj.state.status) || 'IDLE').toUpperCase();
        if (st === 'RUNNING') return false;
      }
      const allSlots = listAllDriverSlots();
      for (const slot of allSlots) {
        const prjKey = String((slot && slot.project) || '').trim();
        if (stoppedPrj && prjKey === stoppedPrj) continue;
        const st = String((slot && slot.state && slot.state.status) || 'IDLE').toUpperCase();
        if (st === 'RUNNING') return false;
      }
      return true;
    } catch (err) {
      log('[ag] areAllStudioSlotsIdle check error: ' + (err && err.message));
      return false;
    }
  }

  function buildSubprojectStopPmWakePrompt(prj, noticeId, info, triggerReasons) {
    const status = String((info && info.status) || 'GOAL_SATISFIED').toUpperCase();
    const isAlert = status !== 'GOAL_SATISFIED';
    const counters = (info && info.counters) || {};
    const round = Number(counters.round) || 0;
    const totalDispatches = Number(counters.totalDispatches) || 0;
    const triggerText = Array.isArray(triggerReasons) && triggerReasons.length > 0 ? triggerReasons.join(' + ') : status;
    return [
      '【子项目收官请示 · 自动上报顶层 PM】子项目 `' + prj + '` 自治槽位已' + (isAlert ? ('异常停机（' + status + '）') : '达成目标顺利收官（GOAL_SATISFIED）') + '：',
      '- **请示编号**：`' + noticeId + '`（已原子写入 `SimpleFileBrain/Agent_Inbox/inbox-PM.md`）',
      '- **来源项目**：`' + prj + '` · **runId**：`' + ((info && info.runId) || '') + '` · **轮次/派单**：`' + round + '/' + totalDispatches + '` · **触发条件**：' + triggerText,
      '- **停机原因**：' + String((info && info.reason) || status).replace(/[\r\n]+/g, ' '),
      (info && info.mission) ? ('- **本轮目标**：' + String(info.mission).replace(/[\r\n]+/g, ' ').slice(0, 200)) : '',
      (info && info.pmSummary) ? ('- **项目执行 PM 总结**：' + String(info.pmSummary).replace(/[\r\n]+/g, ' ').slice(0, 360)) : '',
      '- **项目看板**：`' + prj + '/SimpleFileBrain/Agent_Inbox/board.md`',
      '',
      '请你作为顶层 `PM` 审阅 `SimpleFileBrain/Agent_Inbox/inbox-PM.md` 中的 `' + noticeId + '` 及 `' + prj + '/SimpleFileBrain/Agent_Inbox/board.md`：',
      isAlert
        ? '1. 本轮为子项目异常停机告警，请优先核查停机原因并决定排查/止损或汇报人类拍板；'
        : '1. 核对子项目本轮里程碑成果、推送状态与中台同步情况，并向人类汇报验收或批示下一阶段任务；',
      '2. 处理完毕后请将 `' + noticeId + '` 标为 `[DONE]`（本自动上报遵循单 ID 幂等防刷屏，仅唤醒 1 次）。',
    ].filter(Boolean).join('\n');
  }

  // 决策 #159：子项目槽位停机时幂等向顶层 PM 上报 P-UP-<prj>-<runId> 并温和唤醒空闲 PM（绝不打断 running 会话）
  function notifyCorePmOnSubprojectStop(prj, info) {
    if (!prj || !info) return { written: false, woken: false, skipped: 'core-or-empty' };
    const st = String(info.status || '').toUpperCase();
    if (!UPWARD_CALLBACK_STATUSES.has(st)) {
      return { written: false, woken: false, skipped: 'non-callback-status:' + st };
    }
    const initiator = String(info.initiator || '').trim().toUpperCase();
    const isPmInitiated = initiator === 'PM';
    const isAbnormalStop = st !== 'GOAL_SATISFIED';
    const allSlotsIdle = areAllStudioSlotsIdle(prj);
    if (!isPmInitiated && !isAbnormalStop && !allSlotsIdle) {
      return { written: false, woken: false, skipped: 'trigger-not-met' };
    }
    const coreInbox = getInboxDir();
    if (!coreInbox) return { written: false, woken: false, skipped: 'no-core-inbox' };

    const triggerReasons = [];
    if (isPmInitiated) triggerReasons.push('initiator=PM');
    if (isAbnormalStop) triggerReasons.push('异常停机:' + st);
    if (allSlotsIdle) triggerReasons.push('全工作室所有槽位均已停机空闲');

    const runId = String(info.runId || 'unknown').trim() || 'unknown';
    const noticeId = 'P-UP-' + prj + '-' + runId;
    const priority = st === 'GOAL_SATISFIED' ? 'P1' : 'P0';
    const fromRole = String(info.reviewRoleId || ('PM_Ops_' + prj)).trim();
    const counters = info.counters || {};
    const round = Number(counters.round) || 0;
    const totalDispatches = Number(counters.totalDispatches) || 0;
    const stopTs = info.stoppedAt != null
      ? info.stoppedAt
      : (typeof opts.nowFn === 'function' ? opts.nowFn() : Date.now());
    const nowStr = formatLocalTime(stopTs).slice(0, 16);
    const titleTag = st === 'GOAL_SATISFIED' ? '子项目里程碑收官请示' : ('子项目异常停机告警 · ' + st);
    const title = '[' + titleTag + '] ' + prj + ' 槽位停机（' + runId + '）';
    const refText = '`' + prj + '/SimpleFileBrain/Agent_Inbox/board.md`, `' + prj + '/SimpleFileBrain/Agent_Inbox/auto-driver-state.json`';
    const detailParts = [
      '子项目 `' + prj + '` 自治槽位（`runId=' + runId + '`）已停机，状态=`' + st + '`',
      '触发条件：' + triggerReasons.join(' + '),
      '原因：' + String(info.reason || st).replace(/[\r\n]+/g, ' '),
      '轮次/派单：' + round + '/' + totalDispatches,
    ];
    if (info.mission) detailParts.push('目标：' + String(info.mission).replace(/[\r\n]+/g, ' ').slice(0, 200));
    if (info.pmSummary) detailParts.push('项目执行 PM 总结：' + String(info.pmSummary).replace(/[\r\n]+/g, ' ').slice(0, 320));
    const block = [
      '### [PENDING] ' + noticeId + ' | ' + title,
      '- **from**: ' + fromRole,
      '- **to**: PM',
      '- **priority**: ' + priority,
      '- **created**: ' + nowStr,
      '- **ref**: ' + refText,
      '- **detail**: ' + detailParts.join('；'),
      '- **reply**: （待顶层 PM 审阅子项目成果/异常并批示下一阶段后标为 [DONE]）',
    ].join('\n') + '\n';

    const pmInboxFile = path.join(coreInbox, 'inbox-PM.md');
    let written = false;
    let alreadyExists = false;
    try {
      const updRes = atomicStore.atomicUpdateFileSync(pmInboxFile, (existing, exists) => {
        const cur = exists && existing ? existing : '# 收件箱 — PM\n\n> 协议说明：见 `./README.md`\n';
        const dupRe = new RegExp('^###\\s+\\[(?:PENDING|DISPATCHED|DONE|REJECTED)\\]\\s+' + noticeId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\|', 'm');
        if (dupRe.test(cur)) {
          alreadyExists = true;
          return undefined;
        }
        const eol = cur.includes('\r\n') ? '\r\n' : '\n';
        const normalizedBlock = eol === '\r\n' ? block.replace(/\n/g, '\r\n') : block;
        const prefix = cur.length === 0 ? '' : (cur.endsWith(eol + eol) ? '' : (cur.endsWith(eol) ? eol : (eol + eol)));
        return cur + prefix + normalizedBlock;
      });
      written = Boolean(updRes && updRes.written);
      log('[ag] subproject PM report ' + (alreadyExists ? 'already exists (skipped)' : 'persisted') + ': ' + noticeId + ' -> ' + pmInboxFile);
      if (written) {
        flowLogger.appendEvent({
          ts: stopTs,
          scope: prj,
          action: '上报',
          project: prj,
          summary: '子项目停机(' + st + ')上报顶层 PM：' + noticeId + '（' + round + '/' + totalDispatches + '）',
        }).catch((err) => {
          log('[ag] subproject PM report flowLogger error: ' + (err && err.message));
        });
      }
    } catch (e) {
      log('[ag] subproject PM report write failed [' + prj + ']: ' + (e && e.message));
      return { written: false, woken: false, noticeId, error: e && e.message };
    }

    if (disableUpwardWake || disableCoreStopWake || alreadyExists) {
      return { written, alreadyExists, woken: false, noticeId, triggerReasons };
    }

    if (!hasMappedRoleSession('PM')) {
      log('[ag] subproject PM wake skipped: top-level PM role not mapped (report ' + noticeId + ' persisted)');
      return { written, alreadyExists, woken: false, noticeId, triggerReasons, wakeSkipped: 'unmapped' };
    }

    const timer = setTimeout(() => {
      upwardWakeTimers.delete(timer);
      try {
        const wakePrompt = buildSubprojectStopPmWakePrompt(prj, noticeId, info, triggerReasons);
        const watcher = typeof getIdleInboxWatcher === 'function' ? getIdleInboxWatcher() : null;
        if (watcher && typeof watcher.wakeRole === 'function') {
          const wakeRes = watcher.wakeRole({
            roleId: 'PM',
            project: '',
            ticketId: noticeId,
            priority,
            status: 'PENDING',
            from: fromRole,
            title,
            inboxDisplayPath: 'SimpleFileBrain/Agent_Inbox/inbox-PM.md',
            prompt: wakePrompt,
            source: 'subproject-stop',
            flowScope: prj,
            flowAction: '唤醒',
            flowSummary: '已异步温和唤醒空闲顶层 PM 验收子项目请示 ' + noticeId,
          });
          log('[ag] subproject PM wake result [' + noticeId + ']: ' + ((wakeRes && wakeRes.status) || 'unknown'));
          return;
        }
        if (!hasMappedRoleSession('PM')) return;
        const { targetSession } = resolveOrCreateRoleSession('PM');
        if (!targetSession || targetSession.status === 'running') {
          log('[ag] subproject PM wake skipped: top-level PM is busy (report ' + noticeId + ' persisted)');
          return;
        }
        sendUserMessage(targetSession, wakePrompt);
        flowLogger.appendEvent({
          ts: typeof opts.nowFn === 'function' ? opts.nowFn() : Date.now(),
          scope: prj,
          action: '唤醒',
          project: prj,
          summary: '已异步温和唤醒空闲顶层 PM 验收子项目请示 ' + noticeId,
        }).catch((err) => {
          log('[ag] subproject PM wake flowLogger error: ' + (err && err.message));
        });
        log('[ag] subproject PM wake dispatched directly to idle top-level PM for ' + noticeId);
      } catch (wakeErr) {
        log('[ag] subproject PM wake non-fatal error [' + noticeId + ']: ' + (wakeErr && wakeErr.message));
      }
    }, upwardWakeDelayMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
    upwardWakeTimers.add(timer);
    return { written, alreadyExists, woken: true, noticeId, triggerReasons };
  }

  function handleSubprojectDriverStop(prj, info) {
    // 严防自递归：中台主槽 (prj === '') 绝对禁止触发向上回调
    if (!prj || !info) return { written: false, woken: false, skipped: 'core-or-empty' };
    const st = String(info.status || '').toUpperCase();
    if (!UPWARD_CALLBACK_STATUSES.has(st)) {
      return { written: false, woken: false, skipped: 'non-callback-status:' + st };
    }
    const coreInbox = getInboxDir();
    if (!coreInbox) return { written: false, woken: false, skipped: 'no-core-inbox' };

    const runId = String(info.runId || 'unknown').trim() || 'unknown';
    const receiptId = 'R-UP-' + prj + '-' + runId;
    const priority = st === 'GOAL_SATISFIED' ? 'P1' : 'P0';
    const fromRole = String(info.reviewRoleId || ('PM_Ops_' + prj)).trim();
    const counters = info.counters || {};
    const round = Number(counters.round) || 0;
    const totalDispatches = Number(counters.totalDispatches) || 0;
    const nowStr = formatLocalTime(info.stoppedAt || Date.now()).slice(0, 16);
    const titleTag = st === 'GOAL_SATISFIED' ? '子项目结项回执' : ('子项目异常停机告警 · ' + st);
    const title = '[' + titleTag + '] ' + prj + ' 槽位停机（' + runId + '）';
    const refText = '`' + prj + '/SimpleFileBrain/Agent_Inbox/board.md`, `' + prj + '/SimpleFileBrain/Agent_Inbox/auto-driver-state.json`';
    const detailParts = [
      '子项目 `' + prj + '` 自治槽位（`runId=' + runId + '`）已停机，状态=`' + st + '`',
      '原因：' + String(info.reason || st).replace(/[\r\n]+/g, ' '),
      '轮次/派单：' + round + '/' + totalDispatches,
    ];
    if (info.mission) detailParts.push('目标：' + String(info.mission).replace(/[\r\n]+/g, ' ').slice(0, 200));
    if (info.pmSummary) detailParts.push('项目 PM 总结：' + String(info.pmSummary).replace(/[\r\n]+/g, ' ').slice(0, 320));
    const block = [
      '### [PENDING] ' + receiptId + ' | ' + title,
      '- **from**: ' + fromRole,
      '- **to**: PM_Ops',
      '- **priority**: ' + priority,
      '- **created**: ' + nowStr,
      '- **ref**: ' + refText,
      '- **detail**: ' + detailParts.join('；'),
      '- **reply**: （待中台 PM_Ops 同步全局 board.md、排查待转中台需求后标为 [DONE]）',
    ].join('\n') + '\n';

    const pmOpsInboxFile = path.join(coreInbox, 'inbox-PM_Ops.md');
    let written = false;
    let alreadyExists = false;
    try {
      const updRes = atomicStore.atomicUpdateFileSync(pmOpsInboxFile, (existing, exists) => {
        const cur = exists && existing ? existing : '# 收件箱 — PM_Ops\n\n> 协议说明：见 `./README.md`\n';
        const dupRe = new RegExp('^###\\s+\\[(?:PENDING|DISPATCHED|DONE|REJECTED)\\]\\s+' + receiptId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\|', 'm');
        if (dupRe.test(cur)) {
          alreadyExists = true;
          return undefined;
        }
        const eol = cur.includes('\r\n') ? '\r\n' : '\n';
        const normalizedBlock = eol === '\r\n' ? block.replace(/\n/g, '\r\n') : block;
        const prefix = cur.length === 0 ? '' : (cur.endsWith(eol + eol) ? '' : (cur.endsWith(eol) ? eol : (eol + eol)));
        return cur + prefix + normalizedBlock;
      });
      written = Boolean(updRes && updRes.written);
      log('[ag] subproject upward receipt ' + (alreadyExists ? 'already exists (skipped)' : 'persisted') + ': ' + receiptId + ' -> ' + pmOpsInboxFile);
      if (written) {
        flowLogger.appendEvent({
          scope: prj,
          action: '回传',
          project: prj,
          summary: '子项目停机(' + st + ')回传中台 PM_Ops：' + receiptId + '（' + round + '/' + totalDispatches + '）',
        }).catch(() => {});
      }
    } catch (e) {
      log('[ag] subproject upward receipt write failed [' + prj + ']: ' + (e && e.message));
      return { written: false, woken: false, error: e && e.message };
    }

    // 决策 #159：同步执行子项目停机顶层 PM 幂等上报与温和唤醒（即使 PM_Ops 未映射或 R-UP 已存在也不漏报）
    const pmReport = notifyCorePmOnSubprojectStop(prj, info);

    if (disableUpwardWake || alreadyExists) {
      return { written, alreadyExists, woken: false, receiptId, pmReport };
    }

    if (!hasMappedRoleSession('PM_Ops')) {
      log('[ag] upward wake skipped: core PM_Ops role not mapped (receipt ' + receiptId + ' persisted)');
      return { written, alreadyExists, woken: false, receiptId, wakeSkipped: 'unmapped', pmReport };
    }

    const timer = setTimeout(() => {
      upwardWakeTimers.delete(timer);
      try {
        if (!hasMappedRoleSession('PM_Ops')) {
          log('[ag] upward wake skipped on fire: core PM_Ops role not mapped');
          return;
        }
        const { targetSession } = resolveOrCreateRoleSession('PM_Ops');
        if (!targetSession) return;
        if (targetSession.status === 'running') {
          log('[ag] upward wake skipped: core PM_Ops is busy (receipt ' + receiptId + ' safely persisted in inbox-PM_Ops.md)');
          return;
        }
        const wakePrompt = buildUpwardWakePrompt(prj, receiptId, info);
        sendUserMessage(targetSession, wakePrompt);
        flowLogger.appendEvent({
          scope: prj,
          action: '回传',
          project: prj,
          summary: '已异步唤醒空闲中台 PM_Ops 受理子项目结项回执 ' + receiptId,
        }).catch((err) => {
          log('[ag] upward wake flowLogger error: ' + (err && err.message));
        });
        log('[ag] upward wake dispatched to idle core PM_Ops for ' + receiptId);
      } catch (wakeErr) {
        log('[ag] upward wake non-fatal error [' + receiptId + ']: ' + (wakeErr && wakeErr.message));
      }
    }, upwardWakeDelayMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
    upwardWakeTimers.add(timer);
    return { written, alreadyExists, woken: true, receiptId, pmReport };
  }

  function buildCoreStopWakePrompt(receiptId, info) {
    const status = String((info && info.status) || 'GOAL_SATISFIED').toUpperCase();
    const isAlert = status !== 'GOAL_SATISFIED';
    const counters = (info && info.counters) || {};
    const round = Number(counters.round) || 0;
    const totalDispatches = Number(counters.totalDispatches) || 0;
    return [
      '【中台里程碑收官请示 · 自动上报】中台主槽自治驱动已' + (isAlert ? ('异常停机（' + status + '）') : '达成目标顺利收官（GOAL_SATISFIED）') + '：',
      '- **请示编号**：`' + receiptId + '`（已原子写入 `SimpleFileBrain/Agent_Inbox/inbox-PM.md`）',
      '- **runId**：`' + ((info && info.runId) || '') + '` · **轮次/派单**：`' + round + '/' + totalDispatches + '` · **停机原因**：' + String((info && info.reason) || status).replace(/[\r\n]+/g, ' '),
      (info && info.mission) ? ('- **本轮目标**：' + String(info.mission).replace(/[\r\n]+/g, ' ').slice(0, 200)) : '',
      (info && info.pmSummary) ? ('- **执行 PM 总结**：' + String(info.pmSummary).replace(/[\r\n]+/g, ' ').slice(0, 360)) : '',
      '',
      '请你作为顶层 `PM` 审阅 `SimpleFileBrain/Agent_Inbox/inbox-PM.md` 中的 `' + receiptId + '` 及 `SimpleFileBrain/Agent_Inbox/board.md`：',
      isAlert
        ? '1. 本轮为异常停机告警，请优先核查停机原因并决定排查/止损或汇报人类拍板；'
        : '1. 核对本轮中台里程碑成果、推送状态与待人类确认事项，并向人类汇总或批示下一阶段任务；',
      '2. 处理完毕后请将 `' + receiptId + '` 标为 `[DONE]`（本自动上报遵循单 ID 幂等防刷屏，仅唤醒 1 次）。',
    ].filter(Boolean).join('\n');
  }

  // 决策 #47（dsh-remote v0.0.6.2）：中台主槽里程碑停机自动落盘 P-UP-CORE-<runId> 并复走空闲哨兵温和唤醒顶层 PM（零打扰/严格幂等）
  function handleCoreDriverStop(info) {
    if (!info) return { written: false, woken: false, skipped: 'empty' };
    const st = String(info.status || '').toUpperCase();
    if (!UPWARD_CALLBACK_STATUSES.has(st)) {
      return { written: false, woken: false, skipped: 'non-callback-status:' + st };
    }
    const initiator = String(info.initiator || '').trim().toUpperCase();
    if (initiator !== 'PM') {
      return { written: false, woken: false, skipped: 'non-pm-initiator:' + (initiator || 'empty') };
    }
    const coreInbox = getInboxDir();
    if (!coreInbox) return { written: false, woken: false, skipped: 'no-core-inbox' };

    const runId = String(info.runId || 'unknown').trim() || 'unknown';
    const receiptId = 'P-UP-CORE-' + runId;
    const priority = st === 'GOAL_SATISFIED' ? 'P1' : 'P0';
    const fromRole = String(info.reviewRoleId || 'PM_Ops').trim() || 'PM_Ops';
    const counters = info.counters || {};
    const round = Number(counters.round) || 0;
    const totalDispatches = Number(counters.totalDispatches) || 0;
    const stopTs = info.stoppedAt != null
      ? info.stoppedAt
      : (typeof opts.nowFn === 'function' ? opts.nowFn() : Date.now());
    const nowStr = formatLocalTime(stopTs).slice(0, 16);
    const titleTag = st === 'GOAL_SATISFIED' ? '中台里程碑收官请示' : ('中台主槽异常停机告警 · ' + st);
    const title = '[' + titleTag + '] 中台主槽停机（' + runId + '）';
    const refText = '`SimpleFileBrain/Agent_Inbox/board.md`, `SimpleFileBrain/Agent_Inbox/auto-driver-state.json`';
    const detailParts = [
      '中台主槽自治驱动（`runId=' + runId + '`）已停机，状态=`' + st + '`',
      '原因：' + String(info.reason || st).replace(/[\r\n]+/g, ' '),
      '轮次/派单：' + round + '/' + totalDispatches,
    ];
    if (info.mission) detailParts.push('目标：' + String(info.mission).replace(/[\r\n]+/g, ' ').slice(0, 200));
    if (info.pmSummary) detailParts.push('执行 PM 总结：' + String(info.pmSummary).replace(/[\r\n]+/g, ' ').slice(0, 320));
    const block = [
      '### [PENDING] ' + receiptId + ' | ' + title,
      '- **from**: ' + fromRole,
      '- **to**: PM',
      '- **priority**: ' + priority,
      '- **created**: ' + nowStr,
      '- **ref**: ' + refText,
      '- **detail**: ' + detailParts.join('；'),
      '- **reply**: （待顶层 PM 审阅本轮中台里程碑并批示下一阶段后标为 [DONE]）',
    ].join('\n') + '\n';

    const pmInboxFile = path.join(coreInbox, 'inbox-PM.md');
    let written = false;
    let alreadyExists = false;
    try {
      const updRes = atomicStore.atomicUpdateFileSync(pmInboxFile, (existing, exists) => {
        const cur = exists && existing ? existing : '# 收件箱 — PM\n\n> 协议说明：见 `./README.md`\n';
        const dupRe = new RegExp('^###\\s+\\[(?:PENDING|DISPATCHED|DONE|REJECTED)\\]\\s+' + receiptId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\|', 'm');
        if (dupRe.test(cur)) {
          alreadyExists = true;
          return undefined;
        }
        const eol = cur.includes('\r\n') ? '\r\n' : '\n';
        const normalizedBlock = eol === '\r\n' ? block.replace(/\n/g, '\r\n') : block;
        const prefix = cur.length === 0 ? '' : (cur.endsWith(eol + eol) ? '' : (cur.endsWith(eol) ? eol : (eol + eol)));
        return cur + prefix + normalizedBlock;
      });
      written = Boolean(updRes && updRes.written);
      log('[ag] core stop report ' + (alreadyExists ? 'already exists (skipped)' : 'persisted') + ': ' + receiptId + ' -> ' + pmInboxFile);
      if (written) {
        flowLogger.appendEvent({
          ts: stopTs,
          scope: '中台',
          action: '上报',
          project: '',
          summary: '中台主槽停机(' + st + ')上报顶层 PM：' + receiptId + '（' + round + '/' + totalDispatches + '）',
        }).catch(() => {});
      }
    } catch (e) {
      log('[ag] core stop report write failed: ' + (e && e.message));
      return { written: false, woken: false, error: e && e.message };
    }

    if (disableCoreStopWake || alreadyExists) {
      return { written, alreadyExists, woken: false, receiptId };
    }

    if (!hasMappedRoleSession('PM')) {
      log('[ag] core stop wake skipped: top-level PM role not mapped (report ' + receiptId + ' persisted)');
      return { written, alreadyExists, woken: false, receiptId, wakeSkipped: 'unmapped' };
    }

    const timer = setTimeout(() => {
      upwardWakeTimers.delete(timer);
      try {
        if (!getIdleInboxWatcher() || typeof getIdleInboxWatcher().wakeRole !== 'function') return;
        const wakeRes = getIdleInboxWatcher().wakeRole({
          roleId: 'PM',
          project: '',
          ticketId: receiptId,
          priority,
          status: 'PENDING',
          from: fromRole,
          title,
          inboxDisplayPath: 'SimpleFileBrain/Agent_Inbox/inbox-PM.md',
          prompt: buildCoreStopWakePrompt(receiptId, info),
          source: 'core-stop',
          flowScope: '中台',
          flowAction: '唤醒',
          flowSummary: '已异步温和唤醒空闲顶层 PM 批示中台结项请示 ' + receiptId,
        });
        log('[ag] core stop wake result [' + receiptId + ']: ' + ((wakeRes && wakeRes.status) || 'unknown'));
      } catch (wakeErr) {
        log('[ag] core stop wake non-fatal error [' + receiptId + ']: ' + (wakeErr && wakeErr.message));
      }
    }, upwardWakeDelayMs);
    if (timer && typeof timer.unref === 'function') timer.unref();
    upwardWakeTimers.add(timer);
    return { written, alreadyExists, woken: true, receiptId };
  }

  function getProjectsForSlot(projectName) {
    const base = getProjects().slice();
    if (!projectName) {
      if (!base.some((p) => p.id === 'FeiTuCart')) {
        const cartProj = resolveVirtualDshRoleProject('FeiTuCart');
        if (cartProj && canLaunchDsh()) base.push(cartProj);
      }
      return base;
    }
    const studioRoot = getPrimaryStudioRoot();
    const fedRoles = getFederatedRolesForStudioDir(studioRoot).filter((r) => r.project === projectName);
    const seen = new Set(fedRoles.map((r) => r.id));
    return fedRoles.concat(base.filter((p) => !seen.has(p.id)));
  }

  function buildRestartPausedPmWakePrompt(info) {
    const noticeId = String((info && info.noticeId) || '');
    const slotLabel = String((info && info.slotId) || 'core');
    return [
      '【服务重启自愈告警 · 必唤醒 PM】槽位 `' + slotLabel + '` 因服务重启处于 `PAUSED_BY_RESTART` 且未自动续跑：',
      '- **通知编号**：`' + noticeId + '`（已原子写入 `SimpleFileBrain/Agent_Inbox/inbox-PM.md`）',
      '- **runId**：`' + ((info && info.runId) || '') + '` · **自动续跑计数**：`' + ((info && info.restartAutoResumeCount) || 0) + '/' + ((info && info.maxRestartAutoResumes) || autoDriverMod.DEFAULT_MAX_RESTART_AUTO_RESUMES) + '`',
      '- **暂停原因**：' + String((info && info.reason) || '重启中断').replace(/[\r\n]+/g, ' '),
      (info && info.mission) ? ('- **原任务目标**：' + String(info.mission).replace(/[\r\n]+/g, ' ').slice(0, 200)) : '',
      '',
      '请你作为顶层 `PM` 立刻审阅 `SimpleFileBrain/Agent_Inbox/inbox-PM.md` 中 `' + noticeId + '` 及槽位未完 `[DISPATCHED]`/`[PENDING]` 工单，决定重新点火续跑或向人类汇报，处理后将 `' + noticeId + '` 标为 `[DONE]`。',
    ].filter(Boolean).join('\n');
  }

  function handleRestartRecoveryPaused(info) {
    if (!info) return { written: false, woken: false, skipped: 'empty' };
    const coreInbox = getInboxDir();
    if (!coreInbox) return { written: false, woken: false, skipped: 'no-core-inbox' };
    const slotLabel = String(info.slotId || info.projectName || 'core').trim() || 'core';
    const runId = String(info.runId || 'unknown').trim() || 'unknown';
    const noticeId = String(info.noticeId || ('P-RESTART-PAUSED-' + slotLabel + '-' + runId)).trim();
    const reasonText = String(info.reason || '服务重启中断，槽位保持 PAUSED_BY_RESTART').replace(/[\r\n]+/g, ' ');
    const nowTs = info.pausedAt || (typeof opts.nowFn === 'function' ? opts.nowFn() : Date.now());
    const nowStr = formatLocalTime(nowTs).slice(0, 16);
    const title = '[重启自愈暂停告警] 槽位 ' + slotLabel + '（' + runId + '）暂停待 PM 接管';
    const block = [
      '### [PENDING] ' + noticeId + ' | ' + title,
      '- **from**: AutoDriver',
      '- **to**: PM',
      '- **priority**: P1',
      '- **created**: ' + nowStr,
      '- **ref**: `SimpleFileBrain/Agent_Inbox/auto-driver-state.json`',
      '- **detail**: 槽位 `' + slotLabel + '`（`runId=' + runId + '`）重启前处于 `RUNNING`，重启后保持 `PAUSED_BY_RESTART`。原因：' + reasonText + (info.mission ? ('；原目标：' + String(info.mission).replace(/[\r\n]+/g, ' ').slice(0, 180)) : ''),
      '- **reply**: （请顶层 PM 核查未完工单与待审回执后决定恢复续跑或汇报人类，完成后置为 [DONE]）',
    ].join('\n') + '\n';

    const pmInboxFile = path.join(coreInbox, 'inbox-PM.md');
    let written = false;
    let alreadyExists = false;
    try {
      const updRes = atomicStore.atomicUpdateFileSync(pmInboxFile, (existing, exists) => {
        const cur = exists && existing ? existing : '# 收件箱 — PM\n\n> 协议说明：见 `./README.md`\n';
        const dupRe = new RegExp('^###\\s+\\[(?:PENDING|DISPATCHED|DONE|REJECTED)\\]\\s+' + noticeId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\|', 'm');
        if (dupRe.test(cur)) {
          alreadyExists = true;
          return undefined;
        }
        const eol = cur.includes('\r\n') ? '\r\n' : '\n';
        const normBlock = eol === '\r\n' ? block.replace(/\n/g, '\r\n') : block;
        const prefix = cur.length === 0 ? '' : (cur.endsWith(eol + eol) ? '' : (cur.endsWith(eol) ? eol : (eol + eol)));
        return cur + prefix + normBlock;
      });
      written = Boolean(updRes && updRes.written);
      if (written) {
        flowLogger.appendEvent({
          ts: nowTs,
          scope: slotLabel === 'core' ? '中台' : slotLabel,
          action: '重启告警',
          project: info.projectName || '',
          summary: '槽位 ' + slotLabel + ' 重启暂停已通知 PM：' + noticeId,
        }).catch((err) => {
          log('[ag] restart alert flowLogger error: ' + (err && err.message));
        });
      }
    } catch (err) {
      log('[ag] handleRestartRecoveryPaused write failed: ' + (err && err.message));
      return { written: false, woken: false, noticeId, error: err && err.message };
    }

    if (opts.disableRestartPmWake || alreadyExists) {
      return { written, alreadyExists, woken: false, noticeId };
    }
    if (!hasMappedRoleSession('PM')) {
      log('[ag] restart recovery PM wake skipped: PM role not mapped (notice ' + noticeId + ' persisted)');
      return { written, alreadyExists, woken: false, noticeId, wakeSkipped: 'unmapped' };
    }

    const wakePrompt = buildRestartPausedPmWakePrompt(Object.assign({}, info, { noticeId }));
    const watcher = typeof getIdleInboxWatcher === 'function' ? getIdleInboxWatcher() : null;
    if (watcher && typeof watcher.wakeRole === 'function') {
      try {
        const wakeRes = watcher.wakeRole({
          roleId: 'PM',
          project: '',
          ticketId: noticeId,
          priority: 'P1',
          status: 'PENDING',
          from: 'AutoDriver',
          title,
          inboxDisplayPath: 'SimpleFileBrain/Agent_Inbox/inbox-PM.md',
          prompt: wakePrompt,
          source: 'restart-recovery-paused',
          flowScope: '中台',
          flowAction: '唤醒',
          flowSummary: '服务重启暂停已唤醒顶层 PM 接管 ' + noticeId,
        });
        return { written, alreadyExists, woken: Boolean(wakeRes && wakeRes.status === 'woken'), wakeStatus: wakeRes && wakeRes.status, noticeId };
      } catch (wakeErr) {
        log('[ag] restart recovery PM wake error: ' + (wakeErr && wakeErr.message));
        return { written, alreadyExists, woken: false, noticeId, error: wakeErr && wakeErr.message };
      }
    }
    try {
      const { targetSession } = resolveOrCreateRoleSession('PM');
      if (targetSession && targetSession.status !== 'running') {
        sendUserMessage(targetSession, wakePrompt);
        return { written, alreadyExists, woken: true, noticeId };
      }
    } catch (wakeErr) {
      log('[ag] restart recovery direct PM wake error: ' + (wakeErr && wakeErr.message));
    }
    return { written, alreadyExists, woken: false, noticeId };
  }

  function buildWorkerStallPmWakePrompt(alert) {
    const noticeId = String((alert && alert.noticeId) || '');
    const slotLabel = String((alert && alert.slotId) || 'core');
    const elapsedTxt = flowLoggerMod.formatDurationHuman(alert && alert.elapsedMs);
    const silentTxt = flowLoggerMod.formatDurationHuman(alert && alert.silentMs);
    return [
      '【Worker 静默卡死巡检告警 · 必唤醒 PM】槽位 `' + slotLabel + '` 检测到在途 Worker 长时间无输出静默：',
      '- **告警编号**：`' + noticeId + '`（已原子写入 `SimpleFileBrain/Agent_Inbox/inbox-PM.md`）',
      '- **卡死角色 / 工单**：`' + ((alert && alert.roleId) || '') + '` · `' + ((alert && alert.ticketId) || '') + '`（第 ' + ((alert && alert.attempt) || 1) + ' 次尝试）',
      '- **会话 ID**：`' + ((alert && alert.sessionId) || '') + '` · **已运行**：' + elapsedTxt + ' · **连续静默**：' + silentTxt,
      '- **克制保护**：哨兵未强杀任何 Worker 进程或 Chrome，避免误伤正常长编译/大推理任务。',
      '',
      '请你作为顶层 `PM` 立刻排查该会话状态（确认是否子进程死锁/等待输入），决定继续等待、人工疏通或取消重派；处理后将 `' + noticeId + '` 标为 `[DONE]`。',
    ].join('\n');
  }

  function handleWorkerStallAlert(alert) {
    if (!alert) return { written: false, woken: false, skipped: 'empty' };
    const coreInbox = getInboxDir();
    if (!coreInbox) return { written: false, woken: false, skipped: 'no-core-inbox' };
    const slotLabel = String(alert.slotId || alert.projectName || 'core').trim() || 'core';
    const ticketId = String(alert.ticketId || alert.roleId || 'worker').trim();
    const attempt = Math.max(1, Number(alert.attempt) || 1);
    const noticeId = String(alert.noticeId || ('P-STALL-' + slotLabel + '-' + ticketId + '-a' + attempt)).trim();
    const nowTs = alert.alertedAt || (typeof opts.nowFn === 'function' ? opts.nowFn() : Date.now());
    const nowStr = formatLocalTime(nowTs).slice(0, 16);
    const elapsedTxt = flowLoggerMod.formatDurationHuman(alert.elapsedMs);
    const silentTxt = flowLoggerMod.formatDurationHuman(alert.silentMs);
    const title = '[Worker 静默卡死告警] ' + (alert.roleId || '') + ' 执行 ' + ticketId + ' 已静默 ' + silentTxt;
    const block = [
      '### [PENDING] ' + noticeId + ' | ' + title,
      '- **from**: AutoDriver',
      '- **to**: PM',
      '- **priority**: P1',
      '- **created**: ' + nowStr,
      '- **ref**: `SimpleFileBrain/Agent_Inbox/auto-driver-state.json`',
      '- **detail**: 槽位 `' + slotLabel + '`（`runId=' + (alert.runId || '') + '`）中角色 `' + (alert.roleId || '') + '` 执行工单 `' + ticketId + '`（第 ' + attempt + ' 次尝试，会话 `' + (alert.sessionId || '') + '`）已累计运行 ' + elapsedTxt + '，且连续静默 ' + silentTxt + '。哨兵遵循克制底线未强杀进程，请顶层 PM 第一时间排查介入。',
      '- **reply**: （请顶层 PM 排查该 Worker 会话后决定继续等待、疏通或取消重派，处理完毕标为 [DONE]）',
    ].join('\n') + '\n';

    const pmInboxFile = path.join(coreInbox, 'inbox-PM.md');
    let written = false;
    let alreadyExists = false;
    try {
      const updRes = atomicStore.atomicUpdateFileSync(pmInboxFile, (existing, exists) => {
        const cur = exists && existing ? existing : '# 收件箱 — PM\n\n> 协议说明：见 `./README.md`\n';
        const dupRe = new RegExp('^###\\s+\\[(?:PENDING|DISPATCHED|DONE|REJECTED)\\]\\s+' + noticeId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\|', 'm');
        if (dupRe.test(cur)) {
          alreadyExists = true;
          return undefined;
        }
        const eol = cur.includes('\r\n') ? '\r\n' : '\n';
        const normBlock = eol === '\r\n' ? block.replace(/\n/g, '\r\n') : block;
        const prefix = cur.length === 0 ? '' : (cur.endsWith(eol + eol) ? '' : (cur.endsWith(eol) ? eol : (eol + eol)));
        return cur + prefix + normBlock;
      });
      written = Boolean(updRes && updRes.written);
      if (written) {
        flowLogger.appendEvent({
          ts: nowTs,
          scope: slotLabel === 'core' ? '中台' : slotLabel,
          action: '卡死告警',
          project: alert.projectName || '',
          summary: (alert.roleId || '') + ' ' + ticketId + ' 静默 ' + silentTxt + '，已写入 ' + noticeId + ' 并唤醒 PM',
        }).catch((err) => {
          log('[ag] stall alert flowLogger error: ' + (err && err.message));
        });
      }
    } catch (err) {
      log('[ag] handleWorkerStallAlert write failed: ' + (err && err.message));
      return { written: false, woken: false, noticeId, error: err && err.message };
    }

    if (opts.disableStallPmWake || alreadyExists) {
      return { written, alreadyExists, woken: false, noticeId };
    }
    if (!hasMappedRoleSession('PM')) {
      log('[ag] worker stall PM wake skipped: PM role not mapped (notice ' + noticeId + ' persisted)');
      return { written, alreadyExists, woken: false, noticeId, wakeSkipped: 'unmapped' };
    }

    const wakePrompt = buildWorkerStallPmWakePrompt(Object.assign({}, alert, { noticeId }));
    const watcher = typeof getIdleInboxWatcher === 'function' ? getIdleInboxWatcher() : null;
    if (watcher && typeof watcher.wakeRole === 'function') {
      try {
        const wakeRes = watcher.wakeRole({
          roleId: 'PM',
          project: '',
          ticketId: noticeId,
          priority: 'P1',
          status: 'PENDING',
          from: 'AutoDriver',
          title,
          inboxDisplayPath: 'SimpleFileBrain/Agent_Inbox/inbox-PM.md',
          prompt: wakePrompt,
          source: 'worker-stall-watchdog',
          flowScope: '中台',
          flowAction: '唤醒',
          flowSummary: 'Worker 静默卡死已唤醒顶层 PM 排查 ' + noticeId,
        });
        return { written, alreadyExists, woken: Boolean(wakeRes && wakeRes.status === 'woken'), wakeStatus: wakeRes && wakeRes.status, noticeId };
      } catch (wakeErr) {
        log('[ag] worker stall PM wake error: ' + (wakeErr && wakeErr.message));
        return { written, alreadyExists, woken: false, noticeId, error: wakeErr && wakeErr.message };
      }
    }
    try {
      const { targetSession } = resolveOrCreateRoleSession('PM');
      if (targetSession && targetSession.status !== 'running') {
        sendUserMessage(targetSession, wakePrompt);
        return { written, alreadyExists, woken: true, noticeId };
      }
    } catch (wakeErr) {
      log('[ag] worker stall direct PM wake error: ' + (wakeErr && wakeErr.message));
    }
    return { written, alreadyExists, woken: false, noticeId };
  }

  function createSlotDriverInstance(projectName) {
    const prj = String(projectName || '').trim();
    return autoDriverMod.createAutoDriver({
      projectName: prj,
      defaultReviewRoleId: prj ? ('PM_Ops_' + prj) : 'PM_Ops',
      getInboxDir: () => bus.resolveInboxDirForProject(getInboxDir(), prj),
      getProjects: () => getProjectsForSlot(prj),
      hasRoleSession: hasMappedRoleSession,
      flowLogger,
      onRestartRecoveryPaused: handleRestartRecoveryPaused,
      onWorkerStallAlert: handleWorkerStallAlert,
      workerStallWarnMs: opts.workerStallWarnMs,
      restartResumeDelayMs: opts.restartResumeDelayMs,
      maxRestartAutoResumes: opts.maxRestartAutoResumes,
      autoResumeOnRestart: opts.autoResumeOnRestart,
      disableRestartAutoResumeTimer: Boolean(opts.disableRestartAutoResumeTimer),
      onStop: (info) => {
        memoryArchiver.onAutoDriverStop(info);
        if (prj) {
          try {
            handleSubprojectDriverStop(prj, info);
          } catch (e) {
            log('[ag] handleSubprojectDriverStop error [' + prj + ']: ' + (e && e.message));
          }
        } else {
          try {
            handleCoreDriverStop(info);
          } catch (e) {
            log('[ag] handleCoreDriverStop error [core]: ' + (e && e.message));
          }
        }
      },
      dispatchRolePrompt: ({ roleId, prompt, model, effort }) => {
        const { targetProj, targetSession } = resolveOrCreateRoleSession(roleId);
        if (targetSession.status === 'running') {
          const err = new Error('目标角色 ' + targetProj.name + ' 正在执行中');
          err.statusCode = 409;
          throw err;
        }
        const reqModel = String(model || '').trim();
        const reqEffort = String(effort || '').trim();
        let settingsChanged = false;
        if (reqModel && reqModel !== targetSession.model) {
          targetSession.model = reqModel;
          settingsChanged = true;
        }
        if (reqEffort && ALLOWED_EFFORTS.has(reqEffort) && reqEffort !== targetSession.effort) {
          targetSession.effort = reqEffort;
          settingsChanged = true;
        }
        const resolved = typeof resolveEffectiveSessionModel === 'function'
          ? resolveEffectiveSessionModel(targetSession, targetProj)
          : { effectiveModel: targetSession.model || targetProj.defaultModel || '', effectiveEffort: targetSession.effort || '' };
        const needsProcessRefresh = Boolean(
          targetSession.processActive &&
          (targetSession.engine || 'agy') === 'agy' &&
          (settingsChanged || (targetSession._spawnedModel || '') !== resolved.effectiveModel || (targetSession._spawnedEffort || '') !== resolved.effectiveEffort)
        );
        if (needsProcessRefresh) {
          releaseProcess(targetSession, false);
        }
        if (settingsChanged) {
          writeSessionProfile(targetSession, { ui: { model: targetSession.model, effort: targetSession.effort, mode: targetSession.mode } });
          broadcast(targetSession, 'status', { status: targetSession.status, processActive: targetSession.processActive, session: serializeSessionSummary(targetSession) });
          persistSessions();
        }
        sendUserMessage(targetSession, prompt);
        return { sessionId: targetSession.id, cwd: targetSession.cwd, session: targetSession, model: resolved.effectiveModel || '' };
      },
      getSessionById: (sid) => sessions.get(sid) || null,
      cancelSession: (sid) => {
        const s = sessions.get(sid);
        if (!s) return;
        releaseProcess(s, true);
        s.status = 'idle';
        if (s.currentAssistantMsg) {
          s.currentAssistantMsg.status = 'CANCELED';
          s.currentAssistantMsg = null;
        }
        broadcast(s, 'status', { status: 'idle', processActive: false, canceled: true, session: serializeSessionSummary(s) });
        persistSessions();
      },
      nowFn: opts.nowFn,
      log,
      rootDir: opts.rootDir || ROOT_DIR,
      logFile: prj ? undefined : opts.autoDriverLogFile,
      disableTimer: Boolean(opts.disableAutoDriverTimer),
      disableCommandWatcher: Boolean(opts.disableAutoDriverCmdWatcher),
      cmdPollMs: opts.autoDriverCmdPollMs,
      deferFirstTick: Boolean(opts.deferAutoDriverFirstTick),
    });
  }

  const autoDriver = createSlotDriverInstance('');

  function bootstrapSubprojectRestartRecovery() {
    const coreInbox = getInboxDir();
    const studioRoot = memoryArchiveMod.resolveStudioDirFromInbox(coreInbox);
    if (!studioRoot || !fs.existsSync(studioRoot)) return;
    const subBrains = memoryArchiveMod.discoverStudioBrains(studioRoot).filter((b) => !b.isCore);
    for (const sb of subBrains) {
      const sf = path.join(sb.dir, 'Agent_Inbox', 'auto-driver-state.json');
      if (!fs.existsSync(sf)) continue;
      try {
        const disk = JSON.parse(fs.readFileSync(sf, 'utf8'));
        const st = String((disk && disk.status) || '');
        if (st === 'RUNNING' || (st === 'PAUSED_BY_RESTART' && disk.restartRecoveryPending === true)) {
          getDriverSlot(sb.project);
        }
      } catch (err) {
        log('[ag] bootstrapSubprojectRestartRecovery skip [' + sb.project + ']: ' + (err && err.message));
      }
    }
  }
  if (!opts.disableRestartAutoResumeTimer) {
    bootstrapSubprojectRestartRecovery();
  }

  function getRestartRecoverySummary() {
    const entries = [];
    const collectFrom = (slot) => {
      if (!slot || typeof slot.getStatus !== 'function') return;
      const st = slot.getStatus();
      if (st && st.restartRecovery && st.restartRecovery.triggeredOnStartup) {
        entries.push(st.restartRecovery);
      }
    };
    collectFrom(autoDriver);
    for (const slot of projectDriverSlots.values()) {
      collectFrom(slot);
    }
    return {
      totalRecoveredOrPaused: entries.length,
      autoResumed: entries.filter((x) => x.action === 'auto_resumed'),
      pausedNeedsHuman: entries.filter((x) => x.action === 'paused_notify_pm'),
      scheduled: entries.filter((x) => x.action === 'scheduled'),
      slots: entries,
    };
  }

  function getStallWatchdogSummary() {
    const activeAlerts = [];
    let warnMs = opts.workerStallWarnMs != null && Number.isFinite(Number(opts.workerStallWarnMs))
      ? Math.max(0, Number(opts.workerStallWarnMs))
      : autoDriverMod.DEFAULT_WORKER_STALL_WARN_MS;
    const collectFrom = (slot) => {
      if (!slot || typeof slot.getStatus !== 'function') return;
      const st = slot.getStatus();
      if (st && st.stallWatchdog) {
        if (st.stallWatchdog.warnMs != null) warnMs = st.stallWatchdog.warnMs;
        if (Array.isArray(st.stallWatchdog.activeAlerts)) {
          for (const a of st.stallWatchdog.activeAlerts) {
            if (a) activeAlerts.push(a);
          }
        }
      }
    };
    collectFrom(autoDriver);
    for (const slot of projectDriverSlots.values()) {
      collectFrom(slot);
    }
    return {
      warnMs,
      totalActiveAlerts: activeAlerts.length,
      activeAlerts,
    };
  }

  function getDriverSlot(projectName) {
    const prj = String(projectName || '').trim();
    if (!prj || prj.toLowerCase() === 'core') return autoDriver;
    if (!bus.SAFE_PROJECT_RE.test(prj)) {
      const err = new Error('非法子项目槽位名：' + prj);
      err.statusCode = 400;
      throw err;
    }
    if (!projectDriverSlots.has(prj)) {
      const subInbox = bus.resolveInboxDirForProject(getInboxDir(), prj);
      if (!subInbox || !fs.existsSync(subInbox)) {
        const err = new Error('子项目大脑收件箱不存在：' + prj + '/SimpleFileBrain/Agent_Inbox（及兼容路径 SimpleFileBrain_' + prj + '/Agent_Inbox）');
        err.statusCode = 404;
        throw err;
      }
      projectDriverSlots.set(prj, createSlotDriverInstance(prj));
    }
    return projectDriverSlots.get(prj);
  }

  function pollSubprojectCommandFiles() {
    const coreInbox = getInboxDir();
    const studioRoot = memoryArchiveMod.resolveStudioDirFromInbox(coreInbox);
    if (!studioRoot || !fs.existsSync(studioRoot)) return;
    const subBrains = memoryArchiveMod.discoverStudioBrains(studioRoot).filter((b) => !b.isCore);
    for (const sb of subBrains) {
      const cmdFile = path.join(sb.dir, 'Agent_Inbox', 'auto-driver-command.json');
      if (!fs.existsSync(cmdFile)) continue;
      try {
        const cmd = JSON.parse(fs.readFileSync(cmdFile, 'utf8'));
        if (cmd && cmd.cmdId && !cmd.consumedAt) {
          const slot = getDriverSlot(sb.project);
          slot.processCommandFile();
        }
      } catch (e) {}
    }
  }

  const subprojectCmdTimer = (!opts.disableAutoDriverCmdWatcher)
    ? setInterval(() => {
        try { pollSubprojectCommandFiles(); } catch (e) {}
      }, opts.autoDriverCmdPollMs != null ? Number(opts.autoDriverCmdPollMs) : 2500)
    : null;
  if (subprojectCmdTimer && typeof subprojectCmdTimer.unref === 'function') subprojectCmdTimer.unref();

  function listAllDriverSlots() {
    const out = [Object.assign({ slotId: 'core', project: '', label: '🏛️ 中台' }, autoDriver.getStatus())];
    const studioRoot = getPrimaryStudioRoot();
    const subBrains = memoryArchiveMod.discoverStudioBrains(studioRoot).filter((b) => !b.isCore);
    for (const sb of subBrains) {
      const label = parseBrainLabel(sb.dir, sb.project);
      if (projectDriverSlots.has(sb.project)) {
        out.push(Object.assign({ slotId: sb.project, project: sb.project, label }, projectDriverSlots.get(sb.project).getStatus()));
      } else {
        const subInbox = path.join(sb.dir, 'Agent_Inbox');
        let diskState = null;
        try {
          const sf = path.join(subInbox, 'auto-driver-state.json');
          if (fs.existsSync(sf)) diskState = JSON.parse(fs.readFileSync(sf, 'utf8'));
        } catch (e) {}
        out.push({
          slotId: sb.project,
          project: sb.project,
          label,
          state: Object.assign({
            slotId: sb.project,
            projectName: sb.project,
            status: 'IDLE',
            reviewRoleId: 'PM_Ops_' + sb.project,
            activeDispatches: [],
          }, diskState || {}),
          stateFile: path.join(subInbox, 'auto-driver-state.json'),
          commandFile: path.join(subInbox, 'auto-driver-command.json'),
        });
      }
    }
    return out;
  }


  return {
    projectDriverSlots,
    upwardWakeTimers,
    autoDriver,
    subprojectCmdTimer,
    buildUpwardWakePrompt,
    buildSubprojectStopPmWakePrompt,
    notifyCorePmOnSubprojectStop,
    handleSubprojectDriverStop,
    buildCoreStopWakePrompt,
    handleCoreDriverStop,
    handleRestartRecoveryPaused,
    getRestartRecoverySummary,
    handleWorkerStallAlert,
    getStallWatchdogSummary,
    getProjectsForSlot,
    createSlotDriverInstance,
    getDriverSlot,
    pollSubprojectCommandFiles,
    listAllDriverSlots,
  };
}

module.exports = { createDriverSlotsManager };
