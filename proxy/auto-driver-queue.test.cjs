'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');

const autoDriverMod = require('./auto-driver');

const execFileAsync = promisify(execFile);
const CLI_PATH = path.join(__dirname, 'auto-driver-cli.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createTestEnv(prefix, extraDeps) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const inboxDir = path.join(tmpDir, 'SimpleFileBrain', 'Agent_Inbox');
  fs.mkdirSync(inboxDir, { recursive: true });
  fs.writeFileSync(path.join(inboxDir, 'inbox-ToolsDev.md'), '# ToolsDev\n', 'utf8');
  fs.writeFileSync(path.join(inboxDir, 'inbox-PM_Ops.md'), '# PM_Ops\n', 'utf8');
  fs.writeFileSync(path.join(inboxDir, 'inbox-PM.md'), '# PM\n', 'utf8');

  const sessions = new Map();
  const dispatches = [];
  const stopEvents = [];

  const driver = autoDriverMod.createAutoDriver(Object.assign({
    projectName: '',
    getInboxDir: () => inboxDir,
    getProjects: () => [
      { id: 'ToolsDev', name: '工具开发', cwd: tmpDir },
      { id: 'PM_Ops', name: '执行PM', cwd: tmpDir },
      { id: 'PM', name: '顶层PM', cwd: tmpDir },
    ],
    dispatchRolePrompt: ({ roleId, prompt, ticketId }) => {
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

  const writeCmdAndConsume = (payload) => {
    const cmdFile = path.join(inboxDir, 'auto-driver-command.json');
    const cmd = Object.assign({ cmdId: 'cmd_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), createdAt: Date.now() }, payload);
    fs.writeFileSync(cmdFile, JSON.stringify(cmd, null, 2), 'utf8');
    return driver.processCommandFile();
  };

  return {
    tmpDir,
    inboxDir,
    driver,
    sessions,
    dispatches,
    stopEvents,
    writeCmdAndConsume,
    cleanup: () => {
      driver.shutdown();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('1. 空闲直启：ENQUEUE_START 与 START(enqueueIfBusy:true) 在槽位空闲时直接启动（queued=false）', () => {
  const env = createTestEnv('ad-q-idle-');
  try {
    const c1 = env.writeCmdAndConsume({
      action: 'ENQUEUE_START',
      initiator: 'PM',
      mission: 'Wave 1 空闲直启',
      mode: 'night',
      ticketIds: ['T-W1-001'],
      maxConcurrency: 2,
    });
    assert.equal(c1.result.ok, true);
    assert.equal(c1.result.queued, false);
    assert.equal(c1.result.status, 'RUNNING');
    assert.ok(c1.result.runId);

    // 停机后测试 START + enqueueIfBusy: true 同样空闲直启
    env.driver.applySignal({ runId: c1.result.runId, status: 'GOAL_SATISFIED', summary: 'W1 达标' });
    const c2 = env.writeCmdAndConsume({
      action: 'START',
      enqueueIfBusy: true,
      initiator: 'PM',
      mission: 'Wave 2 START+enqueueIfBusy 直启',
      mode: 'day',
      ticketIds: ['T-W2-001'],
    });
    assert.equal(c2.result.ok, true);
    assert.equal(c2.result.queued, false);
    assert.equal(c2.result.status, 'RUNNING');
    assert.notEqual(c2.result.runId, c1.result.runId);
  } finally {
    env.cleanup();
  }
});

test('2. 忙碌入队 FIFO + GOAL_SATISFIED 0ms 自动出队接力（含 auto-driver-state.json 持久化与 LIST_QUEUE）', async () => {
  const env = createTestEnv('ad-q-fifo-');
  try {
    // 启动 Wave 1
    const w1 = env.writeCmdAndConsume({
      action: 'START',
      initiator: 'PM',
      mission: 'Wave 1',
      mode: 'night',
      ticketIds: ['T-1'],
    });
    const run1 = w1.result.runId;
    assert.equal(w1.result.ok, true);

    // 忙碌期间按序入队 Wave 2（ENQUEUE_START）与 Wave 3（START + enqueueIfBusy: true）
    const q2 = env.writeCmdAndConsume({
      action: 'ENQUEUE_START',
      initiator: 'PM',
      mission: 'Wave 2 FIFO',
      mode: 'night',
      ticketIds: ['T-2A', 'T-2B'],
      maxConcurrency: 2,
      maxTotalDispatches: 12,
    });
    assert.equal(q2.result.ok, true);
    assert.equal(q2.result.queued, true);
    assert.equal(q2.result.position, 1);
    assert.equal(q2.result.pendingCount, 1);

    const q3 = env.writeCmdAndConsume({
      action: 'START',
      enqueueIfBusy: true,
      initiator: 'PM_Ops',
      mission: 'Wave 3 FIFO',
      mode: 'day',
      ticketIds: ['T-3'],
      roles: ['ToolsDev'],
    });
    assert.equal(q3.result.ok, true);
    assert.equal(q3.result.queued, true);
    assert.equal(q3.result.position, 2);
    assert.equal(q3.result.pendingCount, 2);

    // 验证持久化 auto-driver-state.json 暴露 pendingRuns
    const diskState = JSON.parse(fs.readFileSync(path.join(env.inboxDir, 'auto-driver-state.json'), 'utf8'));
    assert.equal(Array.isArray(diskState.pendingRuns), true);
    assert.equal(diskState.pendingRuns.length, 2);
    assert.equal(diskState.pendingRuns[0].queueId, q2.result.queueId);
    assert.equal(diskState.pendingRuns[0].mission, 'Wave 2 FIFO');
    assert.equal(diskState.pendingRuns[1].queueId, q3.result.queueId);

    // LIST_QUEUE 返回完整排队列表
    const listed = env.writeCmdAndConsume({ action: 'LIST_QUEUE' });
    assert.equal(listed.result.ok, true);
    assert.equal(listed.result.pendingCount, 2);
    assert.equal(listed.result.pendingRuns[0].queueId, q2.result.queueId);
    assert.equal(listed.result.pendingRuns[1].queueId, q3.result.queueId);

    // Wave 1 正常 GOAL_SATISFIED 停机 -> onStop 先执行，随后 20ms 自动出队启动 Wave 2
    env.driver.applySignal({ runId: run1, status: 'GOAL_SATISFIED', summary: 'Wave 1 圆满收口' });
    assert.equal(env.stopEvents.length, 1);
    assert.equal(env.stopEvents[0].runId, run1);

    await sleep(80);
    const st2 = env.driver.getStatus().state;
    assert.equal(st2.status, 'RUNNING');
    assert.equal(st2.mission, 'Wave 2 FIFO');
    assert.deepEqual(st2.scope.ticketIds, ['T-2A', 'T-2B']);
    assert.equal(st2.limits.maxConcurrency, 2);
    assert.equal(st2.limits.maxTotalDispatches, 12);
    assert.equal(st2.pendingRuns.length, 1);
    assert.equal(st2.pendingRuns[0].queueId, q3.result.queueId);

    // Wave 2 再次 GOAL_SATISFIED -> 自动出队启动 Wave 3
    env.driver.applySignal({ runId: st2.runId, status: 'GOAL_SATISFIED', summary: 'Wave 2 圆满收口' });
    await sleep(80);
    const st3 = env.driver.getStatus().state;
    assert.equal(st3.status, 'RUNNING');
    assert.equal(st3.mission, 'Wave 3 FIFO');
    assert.deepEqual(st3.scope.ticketIds, ['T-3']);
    assert.deepEqual(st3.scope.roles, ['ToolsDev']);
    assert.equal(st3.pendingRuns.length, 0);
  } finally {
    env.cleanup();
  }
});

test('3. 防雪崩护栏：FUSE_TRIPPED / REDLINE_STOP / STOPPED_BY_HUMAN 停机均严禁自动出队并标记 queuePaused', async () => {
  for (const stopKind of ['STOPPED_BY_HUMAN', 'REDLINE_STOP', 'FUSE_TRIPPED']) {
    const env = createTestEnv('ad-q-pause-' + stopKind + '-');
    try {
      const w1 = env.writeCmdAndConsume({ action: 'START', initiator: 'PM', mission: 'Wave 1', ticketIds: ['T-1'] });
      const run1 = w1.result.runId;
      const qNext = env.writeCmdAndConsume({ action: 'ENQUEUE_START', initiator: 'PM', mission: 'Wave 2 不可误跑', ticketIds: ['T-2'] });
      assert.equal(qNext.result.queued, true);

      if (stopKind === 'STOPPED_BY_HUMAN') {
        env.driver.emergencyStop('人类急停测试');
      } else if (stopKind === 'REDLINE_STOP') {
        env.driver.applySignal({ runId: run1, status: 'REDLINE_STOP', summary: '红线触发' });
      } else {
        // 触发 FUSE_TRIPPED：用 1 条超重试上限工单推进 tick
        fs.writeFileSync(path.join(env.inboxDir, 'inbox-ToolsDev.md'), [
          '# ToolsDev',
          '',
          '### [DISPATCHED] T-1 | 必卡死工单',
          '- **from**: PM',
          '- **to**: ToolsDev',
          '- **priority**: P0',
          '',
        ].join('\n'), 'utf8');
        // 强制将当前工单尝试次数置到上限并跑 tick 触发 FUSE_TRIPPED
        const st = env.driver.getStatus().state;
        const sf = path.join(env.inboxDir, 'auto-driver-state.json');
        // 直接把 dispatch 改为抛异常触发连续失败上限熔断
        const fuseEnv = createTestEnv('ad-q-fuse-real-', {
          dispatchRolePrompt: () => { throw new Error('模拟致命分发异常'); },
        });
        try {
          const fw1 = fuseEnv.writeCmdAndConsume({
            action: 'START',
            initiator: 'PM',
            mission: 'Fuse Wave 1',
            ticketIds: ['T-20261218-901'],
            maxConsecutiveFailures: 1,
          });
          fuseEnv.writeCmdAndConsume({ action: 'ENQUEUE_START', initiator: 'PM', mission: 'Fuse Wave 2 不可误跑', ticketIds: ['T-20261218-902'] });
          fs.writeFileSync(path.join(fuseEnv.inboxDir, 'inbox-ToolsDev.md'), [
            '# ToolsDev',
            '',
            '### [DISPATCHED] T-20261218-901 | 熔断测试',
            '- **from**: PM',
            '- **to**: ToolsDev',
            '- **priority**: P0',
            '',
          ].join('\n'), 'utf8');
          fuseEnv.driver.tick();
          fuseEnv.driver.tick();
          await sleep(80);
          const fst = fuseEnv.driver.getStatus().state;
          assert.equal(fst.status, 'FUSE_TRIPPED');
          assert.equal(fst.queuePaused, true);
          assert.equal(fst.pendingRuns.length, 1);
          assert.equal(fst.pendingRuns[0].mission, 'Fuse Wave 2 不可误跑');
          assert.equal(fst.runId, fw1.result.runId);
        } finally {
          fuseEnv.cleanup();
        }
        assert.ok(st && sf);
        continue;
      }

      await sleep(80);
      const after = env.driver.getStatus().state;
      assert.equal(after.status, stopKind);
      assert.equal(after.queuePaused, true);
      assert.ok(after.queuePauseReason.includes(stopKind));
      assert.equal(after.pendingRuns.length, 1);
      assert.equal(after.pendingRuns[0].queueId, qNext.result.queueId);
    } finally {
      env.cleanup();
    }
  }
});

test('4. CANCEL_QUEUED（单条撤销、* 全部清空与不存在 ID 报错）+ 重启恢复保留队列', () => {
  const env = createTestEnv('ad-q-cancel-');
  try {
    env.writeCmdAndConsume({ action: 'START', initiator: 'PM', mission: 'Wave 1' });
    const q1 = env.writeCmdAndConsume({ action: 'ENQUEUE_START', mission: 'Q1' });
    const q2 = env.writeCmdAndConsume({ action: 'ENQUEUE_START', mission: 'Q2' });
    const q3 = env.writeCmdAndConsume({ action: 'ENQUEUE_START', mission: 'Q3' });

    // 单条取消 Q2
    const c2 = env.writeCmdAndConsume({ action: 'CANCEL_QUEUED', queueId: q2.result.queueId });
    assert.equal(c2.result.ok, true);
    assert.equal(c2.result.pendingCount, 2);
    assert.deepEqual(c2.result.pendingRuns.map((x) => x.queueId), [q1.result.queueId, q3.result.queueId]);

    // 取消不存在的 ID 报错 ok:false
    const cMiss = env.writeCmdAndConsume({ action: 'CANCEL_QUEUED', queueId: 'q_nonexistent' });
    assert.equal(cMiss.result.ok, false);

    // 模拟重启加载：保留剩余 2 条队列，状态标为 PAUSED_BY_RESTART（不再冒充 STOPPED_BY_HUMAN）且暂置 queuePaused=true 等待自愈
    const driverReloaded = autoDriverMod.createAutoDriver({
      projectName: '',
      getInboxDir: () => env.inboxDir,
      getProjects: () => [],
      dispatchRolePrompt: () => { throw new Error('should not dispatch'); },
      getSessionById: () => null,
      rootDir: env.tmpDir,
      disableTimer: true,
      disableCommandWatcher: true,
      disableRestartAutoResumeTimer: true,
      deferFirstTick: true,
      log: () => {},
    });
    try {
      const reloadedState = driverReloaded.getStatus().state;
      assert.equal(reloadedState.status, 'PAUSED_BY_RESTART');
      assert.equal(reloadedState.queuePaused, true);
      assert.equal(reloadedState.pendingRuns.length, 2);
      assert.deepEqual(reloadedState.pendingRuns.map((x) => x.queueId), [q1.result.queueId, q3.result.queueId]);

      // "*" 清空全部队列
      const clr = driverReloaded.cancelQueued('*');
      assert.equal(clr.ok, true);
      assert.equal(clr.removedCount, 2);
      assert.equal(driverReloaded.getStatus().state.pendingRuns.length, 0);
      assert.equal(driverReloaded.getStatus().state.queuePaused, false);
    } finally {
      driverReloaded.shutdown();
    }
  } finally {
    env.cleanup();
  }
});

test('5. 上限 MAX_PENDING_RUNS=10 保护：超出上限拒绝入队且不破坏现有队列', () => {
  const env = createTestEnv('ad-q-limit-');
  try {
    assert.equal(autoDriverMod.MAX_PENDING_RUNS, 10);
    env.writeCmdAndConsume({ action: 'START', initiator: 'PM', mission: 'Running Wave' });
    for (let i = 1; i <= 10; i += 1) {
      const r = env.writeCmdAndConsume({ action: 'ENQUEUE_START', mission: 'Queued #' + i });
      assert.equal(r.result.ok, true);
      assert.equal(r.result.position, i);
    }
    const over = env.writeCmdAndConsume({ action: 'ENQUEUE_START', mission: 'Queued #11 Overflow' });
    assert.equal(over.result.ok, false);
    assert.match(over.result.error, /上限|MAX_PENDING_RUNS/);
    assert.equal(env.driver.getStatus().state.pendingRuns.length, 10);
  } finally {
    env.cleanup();
  }
});

test('6. auto-driver-cli.mjs --enqueue / list-queue / cancel-queued 端到端命令行联调', async () => {
  const env = createTestEnv('ad-q-cli-');
  // 后台每 50ms 消费一次命令文件模拟常驻 3200
  const pump = setInterval(() => {
    try { env.driver.processCommandFile(); } catch (e) { /* noop in mock pump */ }
  }, 50);
  try {
    // 1) 空闲时 start --enqueue 直接启动
    const r1 = await execFileAsync(process.execPath, [
      CLI_PATH, 'start', '--inbox', env.inboxDir, '--mission', 'CLI Wave 1', '--tickets', 'T-C1', '--enqueue', '--wait', '3',
    ], { encoding: 'utf8', windowsHide: true });
    const j1 = JSON.parse(r1.stdout);
    assert.equal(j1.consumed, true);
    assert.equal(j1.command.result.ok, true);
    assert.equal(j1.command.result.queued, false);

    // 2) 忙碌时 start --enqueue 自动入队
    const r2 = await execFileAsync(process.execPath, [
      CLI_PATH, 'start', '--inbox', env.inboxDir, '--mission', 'CLI Wave 2', '--tickets', 'T-C2', '--enqueue', '--wait', '3',
    ], { encoding: 'utf8', windowsHide: true });
    const j2 = JSON.parse(r2.stdout);
    assert.equal(j2.consumed, true);
    assert.equal(j2.command.result.ok, true);
    assert.equal(j2.command.result.queued, true);
    const qid = j2.command.result.queueId;
    assert.ok(qid);

    // 3) list-queue 查看队列
    const r3 = await execFileAsync(process.execPath, [
      CLI_PATH, 'list-queue', '--inbox', env.inboxDir, '--wait', '3',
    ], { encoding: 'utf8', windowsHide: true });
    const j3 = JSON.parse(r3.stdout);
    assert.equal(j3.consumed, true);
    assert.equal(j3.command.result.pendingCount, 1);
    assert.equal(j3.command.result.pendingRuns[0].queueId, qid);

    // 4) cancel-queued 取消排队项
    const r4 = await execFileAsync(process.execPath, [
      CLI_PATH, 'cancel-queued', '--inbox', env.inboxDir, '--queue-id', qid, '--wait', '3',
    ], { encoding: 'utf8', windowsHide: true });
    const j4 = JSON.parse(r4.stdout);
    assert.equal(j4.consumed, true);
    assert.equal(j4.command.result.ok, true);
    assert.equal(j4.command.result.pendingCount, 0);
  } finally {
    clearInterval(pump);
    env.cleanup();
  }
});
