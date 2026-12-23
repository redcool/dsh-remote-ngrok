'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const autoDriverMod = require('./auto-driver');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createReceiptGateEnv(prefix, extraDeps) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const inboxDir = path.join(tmpDir, 'SimpleFileBrain', 'Agent_Inbox');
  fs.mkdirSync(inboxDir, { recursive: true });
  fs.writeFileSync(path.join(inboxDir, 'inbox-ToolsDev.md'), '# ToolsDev\n', 'utf8');
  fs.writeFileSync(path.join(inboxDir, 'inbox-PM_Ops.md'), '# PM_Ops\n', 'utf8');
  fs.writeFileSync(path.join(inboxDir, 'inbox-PM.md'), '# PM\n', 'utf8');

  const sessions = new Map();
  const dispatches = [];
  const stopEvents = [];
  const stateFlags = { workerBusy: false, reviewerBusy: false };

  const driver = autoDriverMod.createAutoDriver(Object.assign({
    projectName: '',
    getInboxDir: () => inboxDir,
    getProjects: () => [
      { id: 'ToolsDev', name: '工具开发', cwd: tmpDir },
      { id: 'PM_Ops', name: '执行PM', cwd: tmpDir },
      { id: 'PM', name: '顶层PM', cwd: tmpDir },
    ],
    dispatchRolePrompt: ({ roleId, prompt, ticketId }) => {
      if (roleId === 'ToolsDev' && stateFlags.workerBusy) {
        throw new Error('目标角色 工具开发 正在执行中');
      }
      if (roleId === 'PM_Ops' && stateFlags.reviewerBusy) {
        throw new Error('目标角色 执行PM 正在执行中');
      }
      const sid = 'sess_' + roleId + '_' + (dispatches.length + 1);
      const sess = { id: sid, roleId, status: 'running', messages: [] };
      sessions.set(sid, sess);
      dispatches.push({ roleId, ticketId, prompt, sessionId: sid });
      return { sessionId: sid, cwd: tmpDir, session: sess };
    },
    getSessionById: (sid) => sessions.get(sid) || null,
    cancelSession: (sid) => {
      const s = sessions.get(sid);
      if (s) s.status = 'idle';
    },
    onStop: (info) => stopEvents.push(info),
    rootDir: tmpDir,
    disableTimer: true,
    disableCommandWatcher: true,
    deferFirstTick: true,
    queueDrainDelayMs: 20,
    log: () => {},
  }, extraDeps || {}));

  return {
    tmpDir,
    inboxDir,
    driver,
    sessions,
    dispatches,
    stopEvents,
    stateFlags,
    cleanup: () => {
      driver.shutdown();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('场景 1（核心复现）：DISPATCH_DEFERRED(0/0) 后外部标 [DONE] 并写 [PENDING] R-001-DEV -> 严禁 0/0 假结项与误出队 q1，精准派发 PM_Ops pm_review，收到 STOP[runId] 后再正常出队 q1', async () => {
  const env = createReceiptGateEnv('ad-pr-s1-');
  try {
    // 1) T-001 处于 [DISPATCHED]，且 ToolsDev 正忙（模拟前序会话仍在执行）
    fs.writeFileSync(path.join(env.inboxDir, 'inbox-ToolsDev.md'), [
      '# ToolsDev',
      '',
      '### [DISPATCHED] T-001 | 前序在途工单',
      '- **from**: PM',
      '- **to**: ToolsDev',
      '- **priority**: P0',
      '- **detail**: 前序会话持续执行中',
      '',
    ].join('\n'), 'utf8');
    env.stateFlags.workerBusy = true;

    const st0 = env.driver.start({
      initiator: 'PM',
      reviewRoleId: 'PM_Ops',
      mission: 'Wave 9 续跑验收',
      mode: 'day',
      ticketIds: ['T-001'],
      maxTotalDispatches: 10,
    });
    const run1 = st0.state.runId;

    // 排队下一波任务 q1
    const q1 = env.driver.enqueueOrStart({
      initiator: 'PM',
      reviewRoleId: 'PM_Ops',
      mission: 'Wave 9.5 排队下一波',
      mode: 'day',
      ticketIds: ['T-002'],
    });
    assert.equal(q1.queued, true);
    assert.equal(env.driver.getStatus().state.pendingRuns.length, 1);

    // 第 1 拍：ToolsDev 忙碌 -> DISPATCH_DEFERRED，totalDispatches 仍为 0
    env.driver.tick();
    assert.equal(env.driver.getStatus().state.status, 'RUNNING');
    assert.equal(env.driver.getStatus().state.counters.totalDispatches, 0);
    assert.equal(env.dispatches.length, 0);

    // 2) 外部会话完工：将 T-001 改为 [DONE]，并向 inbox-PM_Ops.md 写入 [PENDING] R-001-DEV
    env.stateFlags.workerBusy = false;
    fs.writeFileSync(path.join(env.inboxDir, 'inbox-ToolsDev.md'), [
      '# ToolsDev',
      '',
      '### [DONE] T-001 | 前序在途工单',
      '- **from**: PM',
      '- **to**: ToolsDev',
      '- **priority**: P0',
      '- **completed_at**: 2026-12-23 12:58',
      '- **reply**: 已完工并投递 R-001-DEV',
      '',
    ].join('\n'), 'utf8');
    fs.writeFileSync(path.join(env.inboxDir, 'inbox-PM_Ops.md'), [
      '# PM_Ops',
      '',
      '### [PENDING] R-001-DEV | 完工验收申请：前序会话已交付待验收',
      '- **from**: ToolsDev',
      '- **to**: PM_Ops',
      '- **priority**: P0',
      '- **pm_status**: `[PENDING]`',
      '- **detail**: 请验收后决定派 QA 或收口',
      '',
    ].join('\n'), 'utf8');

    // 3) 下一拍：严禁 0/0 GOAL_SATISFIED，严禁误出队 q1，必须派发 PM_Ops 执行 pm_review！
    env.driver.tick();
    await sleep(60);
    const stAfter = env.driver.getStatus().state;
    assert.equal(stAfter.status, 'RUNNING', '存在待审 [PENDING] R-001-DEV 时绝不可误停 GOAL_SATISFIED');
    assert.equal(stAfter.runId, run1, '绝不可提前切换至下一波 q1');
    assert.equal(stAfter.pendingRuns.length, 1, 'q1 必须仍在排队队列中未被误出队');
    assert.equal(stAfter.pendingRuns[0].queueId, q1.queueId);
    assert.equal(env.stopEvents.length, 0);
    assert.equal(env.dispatches.length, 1);
    assert.equal(env.dispatches[0].roleId, 'PM_Ops');
    assert.equal(env.dispatches[0].ticketId, 'R-001-DEV');
    assert.equal(stAfter.activeDispatches[0].kind, 'pm_review');
    assert.match(env.dispatches[0].prompt, /R-001-DEV/);

    // 4) PM_Ops 完成验收，写入 STOP[runId]: GOAL_SATISFIED -> 正常收官并自动出队 q1！
    const pmSess = env.sessions.get(env.dispatches[0].sessionId);
    pmSess.status = 'idle';
    fs.writeFileSync(path.join(env.inboxDir, 'inbox-PM_Ops.md'), [
      '# PM_Ops',
      '',
      '### [DONE] R-001-DEV | 完工验收申请：前序会话已交付待验收',
      '- **from**: ToolsDev',
      '- **to**: PM_Ops',
      '- **priority**: P0',
      '- **pm_status**: `[DONE]`',
      '- **reply**: 验收通过，STOP[' + run1 + ']: GOAL_SATISFIED',
      '',
    ].join('\n'), 'utf8');

    env.driver.tick();
    assert.equal(env.stopEvents.length, 1);
    assert.equal(env.stopEvents[0].runId, run1);
    assert.equal(env.stopEvents[0].status, 'GOAL_SATISFIED');

    await sleep(80);
    const stNext = env.driver.getStatus().state;
    assert.equal(stNext.status, 'RUNNING');
    assert.notEqual(stNext.runId, run1);
    assert.equal(stNext.mission, 'Wave 9.5 排队下一波');
    assert.deepEqual(stNext.scope.ticketIds, ['T-002']);
    assert.equal(stNext.pendingRuns.length, 0);
  } finally {
    env.cleanup();
  }
});

test('场景 1B（非 scope 精确串匹配回执 + 1秒写盘竞态）：任意未审 [PENDING] R-* 回执与刚转 [DONE] 礼让工单均阻断 0/0 假结项', async () => {
  // 子用例 A：inbox-PM_Ops.md 存在未含 T-999 字样的独立 [PENDING] R-LEGACY-DEV 回执 -> Step 11A 门禁捕获并唤醒 PM_Ops
  const envA = createReceiptGateEnv('ad-pr-s1b-a-');
  try {
    fs.writeFileSync(path.join(envA.inboxDir, 'inbox-PM_Ops.md'), [
      '# PM_Ops',
      '',
      '### [PENDING] R-LEGACY-DEV | 独立遗留验收回执',
      '- **from**: OtherRole',
      '- **to**: PM_Ops',
      '- **priority**: P1',
      '- **detail**: 无 T-999 字样但仍为未审 R-* 回执',
      '',
    ].join('\n'), 'utf8');

    const st0 = envA.driver.start({
      initiator: 'PM',
      reviewRoleId: 'PM_Ops',
      mission: '空派单但存在未审回执',
      ticketIds: ['T-999'],
    });
    envA.driver.enqueueOrStart({ initiator: 'PM', mission: 'Next Q', ticketIds: ['T-1000'] });

    envA.driver.tick();
    await sleep(60);
    const stA = envA.driver.getStatus().state;
    assert.equal(stA.status, 'RUNNING');
    assert.equal(stA.runId, st0.state.runId);
    assert.equal(stA.pendingRuns.length, 1);
    assert.equal(envA.dispatches.length, 1);
    assert.equal(envA.dispatches[0].roleId, 'PM_Ops');
    assert.equal(envA.dispatches[0].ticketId, 'R-LEGACY-DEV');
    assert.equal(stA.activeDispatches[0].kind, 'pm_review');
    assert.match(envA.dispatches[0].prompt, /R-LEGACY-DEV/);
  } finally {
    envA.cleanup();
  }

  // 子用例 B（真实事故 12:59:24->12:59:25 写盘秒级窗口）：工人刚把 T-001 标为 [DONE]，尚差 1 秒未写回执 -> Step 11B 门禁同样拦截 0/0 假结项
  const envB = createReceiptGateEnv('ad-pr-s1b-b-');
  try {
    fs.writeFileSync(path.join(envB.inboxDir, 'inbox-ToolsDev.md'), [
      '# ToolsDev',
      '',
      '### [DISPATCHED] T-001 | 正在收尾工单',
      '- **from**: PM',
      '- **to**: ToolsDev',
      '- **priority**: P0',
      '',
    ].join('\n'), 'utf8');
    envB.stateFlags.workerBusy = true;

    const st0 = envB.driver.start({
      initiator: 'PM',
      reviewRoleId: 'PM_Ops',
      mission: '写盘竞态门禁验证',
      ticketIds: ['T-001'],
    });
    envB.driver.enqueueOrStart({ initiator: 'PM', mission: 'Queued Wave', ticketIds: ['T-002'] });

    // 第 1 拍：礼让忙碌工人
    envB.driver.tick();
    assert.equal(envB.driver.getStatus().state.counters.totalDispatches, 0);

    // 工人先改 inbox-ToolsDev.md 为 [DONE]，尚未落盘 inbox-PM_Ops.md 回执
    envB.stateFlags.workerBusy = false;
    fs.writeFileSync(path.join(envB.inboxDir, 'inbox-ToolsDev.md'), [
      '# ToolsDev',
      '',
      '### [DONE] T-001 | 正在收尾工单',
      '- **from**: PM',
      '- **to**: ToolsDev',
      '- **priority**: P0',
      '- **reply**: 刚标 DONE',
      '',
    ].join('\n'), 'utf8');

    envB.driver.tick();
    await sleep(60);
    const stB = envB.driver.getStatus().state;
    assert.equal(stB.status, 'RUNNING', '礼让工单刚转 [DONE] 时绝不可 0/0 假结项');
    assert.equal(stB.runId, st0.state.runId);
    assert.equal(stB.pendingRuns.length, 1, '绝不可误出队 Queued Wave');
    assert.equal(envB.dispatches.length, 1);
    assert.equal(envB.dispatches[0].roleId, 'PM_Ops');
    assert.equal(stB.activeDispatches[0].kind, 'pm_review');
  } finally {
    envB.cleanup();
  }
});

test('场景 2（真无回执防回归）：0 个 [DISPATCHED] 且 reviewRoleId 收件箱 0 个未审 [PENDING] 回执（含 DONE/ACKED 排除）-> 正常 GOAL_SATISFIED 不卡死', async () => {
  const env = createReceiptGateEnv('ad-pr-s2-');
  try {
    // inbox-PM_Ops.md 只有已标记 [DONE] 和 pm_status=[ACKED] 的历史条目 -> 均视为已审
    fs.writeFileSync(path.join(env.inboxDir, 'inbox-PM_Ops.md'), [
      '# PM_Ops',
      '',
      '### [DONE] R-OLD-001-DEV | 已结项历史回执',
      '- **from**: ToolsDev',
      '- **to**: PM_Ops',
      '- **priority**: P0',
      '- **pm_status**: `[DONE]`',
      '',
      '### [PENDING] R-OLD-002-DEV | 已人工 ACKED 历史回执',
      '- **from**: ToolsDev',
      '- **to**: PM_Ops',
      '- **priority**: P1',
      '- **pm_status**: `[ACKED 2026-12-23 08:50]` PM 初审通过',
      '',
    ].join('\n'), 'utf8');

    const st0 = env.driver.start({
      initiator: 'PM',
      reviewRoleId: 'PM_Ops',
      mission: '空队列正常收口校验',
      ticketIds: ['T-EMPTY-001'],
    });
    env.driver.tick();
    const stEnd = env.driver.getStatus().state;
    assert.equal(stEnd.runId, st0.state.runId);
    assert.equal(stEnd.status, 'GOAL_SATISFIED', '无未审回执且无待派单时必须正常收口不卡死');
    assert.equal(env.dispatches.length, 0);
  } finally {
    env.cleanup();
  }
});

test('场景 3（防死循环护栏）：reviewRoleId 被唤醒后未清空同一 [PENDING] 回执且未发 STOP[runId] -> 达上限安全停机 PAUSED_WAITING_HUMAN，绝不无限刷屏与误出队', async () => {
  const env = createReceiptGateEnv('ad-pr-s3-');
  try {
    fs.writeFileSync(path.join(env.inboxDir, 'inbox-PM_Ops.md'), [
      '# PM_Ops',
      '',
      '### [PENDING] R-STUCK-001-DEV | 未被清空的同一待审回执',
      '- **from**: ToolsDev',
      '- **to**: PM_Ops',
      '- **priority**: P0',
      '- **pm_status**: `[PENDING]`',
      '- **detail**: 模拟 PM_Ops 唤醒后未修改状态也未发停机信号',
      '',
    ].join('\n'), 'utf8');

    env.driver.start({
      initiator: 'PM',
      reviewRoleId: 'PM_Ops',
      mission: '防死循环护栏校验',
      ticketIds: ['T-STUCK-001'],
      maxTotalDispatches: 10,
    });
    const q1 = env.driver.enqueueOrStart({
      initiator: 'PM',
      mission: '不可在异常护栏下误出队的下一波',
      ticketIds: ['T-NEXT'],
    });
    assert.equal(q1.queued, true);

    // 连续跑 6 拍：每次 PM_Ops 结束后均不清空 R-STUCK-001-DEV
    for (let i = 0; i < 6; i++) {
      env.driver.tick();
      for (const s of env.sessions.values()) {
        if (s.status === 'running') s.status = 'idle';
      }
    }
    await sleep(80);

    const st = env.driver.getStatus().state;
    assert.equal(st.status, 'PAUSED_WAITING_HUMAN', '同一批 [PENDING] 回执复核达上限必须触发防死循环护栏安全停机');
    assert.equal(
      env.dispatches.length,
      autoDriverMod.DEFAULT_MAX_SAME_PENDING_RECEIPT_REVIEWS,
      '唤醒次数必须被严格封顶在 DEFAULT_MAX_SAME_PENDING_RECEIPT_REVIEWS（默认 2），远小于 maxTotalDispatches=10'
    );
    assert.equal(st.queuePaused, true, '护栏停机必须暂停 pendingRuns 严禁误出队');
    assert.equal(st.pendingRuns.length, 1);
    assert.equal(st.pendingRuns[0].queueId, q1.queueId);
  } finally {
    env.cleanup();
  }
});
