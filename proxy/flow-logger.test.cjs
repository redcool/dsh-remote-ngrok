'use strict';
// flow-logger.test.cjs — 决策 #45（dsh-remote v0.0.6.1）全工作室每日流程运行日志专项单测：
//   1. 每日新建文件、跨零点自动切日、单行防换行注入与 160 字截断、UTF-8 无 BOM、故障静默降级；
//   2. 子项目双写（同时落子项目与中台当日日志）与无内嵌大脑目录安全降级；
//   3. 20 并发 Promise.all 原子写入零丢失、零撕裂、零 .tmp 残留；
//   4. auto-driver 全周期事件（启动/派单/加单/完工含耗时/验收/重试/熔断/停机）自动落盘；
//   5. post-receipt.mjs（中台 + 子项目双写）自动落盘 `[<scope>·回执]`，重复投递不重复写日志；
//   6. idle-inbox-watcher（哨兵唤醒 + 回环唤醒）自动落盘 `[哨兵·唤醒]` / `[回环·唤醒]`；
//   7. memory-archive 归档中台与子项目 FlowLogs 至 MemoryArchive/.../flow_logs/（原文件 0 删除 + 去重）并写 `[归档·完成]`；
//   8. GET /ag/api/flow-log/today 正确返回今日/指定日期/子项目日志，非法 date/project 返回 400。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);

const {
  createFlowLogger,
  formatYmd,
  formatDurationHuman,
  isValidCalendarDate,
  sanitizeSingleLineSummary,
} = require('./flow-logger');
const { createAutoDriver } = require('./auto-driver');
const { createIdleInboxWatcher } = require('./idle-inbox-watcher');
const { createMemoryArchiver } = require('./memory-archive');
const { createAntigravityAdapter } = require('./antigravity');

function writeText(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

function listEventLines(mdText) {
  return String(mdText || '')
    .split(/\r?\n/)
    .filter((line) => line.startsWith('- `'));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('1. flow-logger 每日新建、跨日切换、换行剥离与 160 字截断、UTF-8 无 BOM 及静默容错', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-flowlog-t1-'));
  try {
    let fakeNow = new Date(2026, 11, 10, 23, 59, 50).getTime(); // 2026-12-10 23:59:50 local
    const logger = createFlowLogger({
      studioDir: tmpDir,
      nowFn: () => fakeNow,
    });

    // 校验工具函数
    assert.equal(isValidCalendarDate('2026-12-10'), true);
    assert.equal(isValidCalendarDate('2026-02-30'), false);
    assert.equal(isValidCalendarDate('../etc'), false);
    assert.equal(formatDurationHuman(8000), '8s');
    assert.equal(formatDurationHuman(192000), '3m12s');
    assert.equal(formatDurationHuman(3725000), '1h02m');

    const longRaw = '第一行\n第二行\r\n第三行 ' + '甲'.repeat(220);
    const sanitized = sanitizeSingleLineSummary(longRaw, 160);
    assert.equal(/[\r\n]/.test(sanitized), false);
    assert.equal(sanitized.length, 160);
    assert.ok(sanitized.endsWith('…'));

    // 写入 Day 1
    const r1 = await logger.appendEvent({
      scope: '中台',
      action: '启动',
      summary: '多行\n测试\r\n摘要 ' + 'A'.repeat(200),
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.writtenFiles.length, 1);

    // 跨零点写入 Day 2
    fakeNow = new Date(2026, 11, 11, 0, 0, 5).getTime(); // 2026-12-11 00:00:05 local
    const r2 = await logger.appendEvent({
      scope: '中台',
      action: '停机',
      summary: '跨日切分验证',
    });
    assert.equal(r2.ok, true);
    assert.equal(r2.writtenFiles.length, 1);

    const file1 = path.join(tmpDir, 'SimpleFileBrain', 'ProjectManager', 'FlowLogs', '流程日志-2026-12-10.md');
    const file2 = path.join(tmpDir, 'SimpleFileBrain', 'ProjectManager', 'FlowLogs', '流程日志-2026-12-11.md');
    assert.equal(fs.existsSync(file1), true);
    assert.equal(fs.existsSync(file2), true);

    // 验证 UTF-8 无 BOM
    const rawBuf = fs.readFileSync(file1);
    assert.notEqual(rawBuf[0], 0xef);

    const text1 = rawBuf.toString('utf8');
    assert.ok(text1.includes('# 工作室流程运行日志 — 2026-12-10'));
    const lines1 = listEventLines(text1);
    assert.equal(lines1.length, 1);
    assert.ok(lines1[0].startsWith('- `23:59:50` [中台·启动] 多行 测试 摘要 '));
    assert.ok(lines1[0].endsWith('…'));

    const lines2 = listEventLines(fs.readFileSync(file2, 'utf8'));
    assert.equal(lines2.length, 1);
    assert.equal(lines2[0], '- `00:00:05` [中台·停机] 跨日切分验证');

    // 验证 disableFlowLog 静默跳过
    const disabledLogger = createFlowLogger({ studioDir: tmpDir, disableFlowLog: true });
    const rd = await disabledLogger.appendEvent({ scope: '中台', action: '测试', summary: '不写入' });
    assert.equal(rd.skipped, 'disabled');

    // 验证无 studioDir 容错不抛异常
    const emptyLogger = createFlowLogger({ studioDir: '' });
    const re = await emptyLogger.appendEvent({ scope: '中台', action: '测试', summary: '无根目录' });
    assert.equal(re.skipped, 'no-studio-dir');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('2. 子项目双写：同时落子项目与中台当日日志；无子项目内嵌大脑目录时仅写中台不报错', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-flowlog-t2-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'SimpleFileBrain'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'FeiTuGameWorld', 'SimpleFileBrain'), { recursive: true });

    const ts = new Date(2026, 11, 10, 10, 15, 30).getTime();
    const logger = createFlowLogger({ studioDir: tmpDir, nowFn: () => ts });

    const res = await logger.appendEvent({
      scope: 'FeiTuGameWorld',
      action: '派单',
      summary: 'T-20261210-101 -> FTEngineMaster_FeiTuGameWorld',
      project: 'FeiTuGameWorld',
    });
    assert.equal(res.ok, true);
    assert.equal(res.writtenFiles.length, 2);

    const coreLog = path.join(tmpDir, 'SimpleFileBrain', 'ProjectManager', 'FlowLogs', '流程日志-2026-12-10.md');
    const subLog = path.join(tmpDir, 'FeiTuGameWorld', 'SimpleFileBrain', 'ProjectManager', 'FlowLogs', '流程日志-2026-12-10.md');
    assert.equal(fs.existsSync(coreLog), true);
    assert.equal(fs.existsSync(subLog), true);
    assert.ok(fs.readFileSync(coreLog, 'utf8').includes('[FeiTuGameWorld·派单] T-20261210-101'));
    assert.ok(fs.readFileSync(subLog, 'utf8').includes('[FeiTuGameWorld·派单] T-20261210-101'));

    // 未创建 <NoBrainPrj>/SimpleFileBrain 时，仅写中台不报错
    const res2 = await logger.appendEvent({
      scope: 'NoBrainPrj',
      action: '停机',
      summary: '仅中台写入验证',
      project: 'NoBrainPrj',
    });
    assert.equal(res2.ok, true);
    assert.equal(res2.writtenFiles.length, 1);
    assert.equal(fs.existsSync(path.join(tmpDir, 'NoBrainPrj')), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('3. 20 并发 Promise.all 写入原子无丢失、无撕裂、无 .tmp 残留', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-flowlog-t3-'));
  try {
    const ts = new Date(2026, 11, 10, 11, 22, 33).getTime();
    const logger = createFlowLogger({ studioDir: tmpDir, nowFn: () => ts });

    const jobs = [];
    for (let i = 1; i <= 20; i++) {
      jobs.push(logger.appendEvent({
        scope: '中台',
        action: '并发测试',
        summary: `EVENT_${String(i).padStart(2, '0')} 并发原子写检验`,
      }));
    }
    const results = await Promise.all(jobs);
    assert.equal(results.every((r) => r.ok), true);

    const logDir = path.join(tmpDir, 'SimpleFileBrain', 'ProjectManager', 'FlowLogs');
    const logFile = path.join(logDir, '流程日志-2026-12-10.md');
    const lines = listEventLines(fs.readFileSync(logFile, 'utf8'));
    assert.equal(lines.length, 20);
    for (let i = 1; i <= 20; i++) {
      const marker = `EVENT_${String(i).padStart(2, '0')}`;
      assert.equal(lines.filter((l) => l.includes(marker)).length, 1, `missing or duplicate ${marker}`);
    }

    const leftovers = fs.readdirSync(logDir).filter((n) => n.includes('.tmp'));
    assert.deepEqual(leftovers, []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('4. auto-driver 全生命周期审计自动落盘至当日 FlowLogs（启动/派单/加单/完工耗时/验收/重试/停机）', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-flowlog-t4-'));
  try {
    const inboxDir = path.join(tmpDir, 'SimpleFileBrain', 'Agent_Inbox');
    const auditLog = path.join(tmpDir, 'tmp', 'auto_driver.jsonl');
    fs.mkdirSync(inboxDir, { recursive: true });

    let fakeNow = new Date(2026, 11, 10, 14, 0, 0).getTime();
    const flowLogger = createFlowLogger({ studioDir: tmpDir, nowFn: () => fakeNow });

    writeText(path.join(inboxDir, 'inbox-ToolsDev.md'), [
      '# 收件箱 — ToolsDev',
      '',
      '### [DISPATCHED] T-20261210-701 | 流程日志测试单1',
      '- **from**: PM',
      '- **to**: ToolsDev',
      '- **priority**: P0',
      '- **created**: 2026-12-10 14:00',
      '- **detail**: test1',
      '- **reply**: （待处理）',
      '',
      '### [DISPATCHED] T-20261210-702 | 流程日志测试单2',
      '- **from**: PM',
      '- **to**: ToolsDev',
      '- **priority**: P1',
      '- **created**: 2026-12-10 14:00',
      '- **detail**: test2',
      '- **reply**: （待处理）',
      '',
    ].join('\n'));
    writeText(path.join(inboxDir, 'inbox-PM_Ops.md'), '# 收件箱 — PM_Ops\n');

    const sessions = new Map();
    let seq = 0;
    const driver = createAutoDriver({
      logFile: auditLog,
      disableTimer: true,
      disableCmdWatcher: true,
      deferFirstTick: true,
      retryDelaysMs: [1000, 2000, 3000],
      flowLogger,
      nowFn: () => fakeNow,
      getInboxDir: () => inboxDir,
      getProjects: () => [
        { id: 'ToolsDev', name: '工具开发', cwd: tmpDir },
        { id: 'PM_Ops', name: '执行PM', cwd: tmpDir },
      ],
      hasRoleSession: (r) => r === 'ToolsDev' || r === 'PM_Ops',
      dispatchRolePrompt: ({ roleId }) => {
        const sid = 'sess_' + roleId + '_' + (++seq);
        const sess = { id: sid, roleId, status: 'busy', busy: true, lastError: '' };
        sessions.set(sid, sess);
        return { sessionId: sid, cwd: tmpDir, session: sess };
      },
      getSessionById: (sid) => sessions.get(sid) || null,
      cancelSession: (sid) => {
        const s = sessions.get(sid);
        if (s) { s.busy = false; s.status = 'idle'; }
      },
    });

    // START + DISPATCH T-701
    const st = driver.start({
      initiator: 'PM',
      reviewRoleId: 'PM_Ops',
      mission: '验证流程日志全周期',
      ticketIds: ['T-20261210-701'],
      maxRetriesPerTicket: 2,
    });
    assert.equal(st.state.status, 'RUNNING');
    driver.tick();
    assert.equal(driver.getStatus().state.activeDispatches.length, 1);

    // ADD_TICKETS T-702
    driver.addTicketsToScope({ ticketIds: ['T-20261210-702'] });

    // 模拟 T-701 第 1 次失败（未标 DONE 且带错误）-> 触发重试排队
    const active1 = driver.getStatus().state.activeDispatches[0];
    fakeNow += 15000;
    sessions.get(active1.sessionId).busy = false;
    sessions.get(active1.sessionId).status = 'error';
    sessions.get(active1.sessionId).lastError = 'network timeout ECONNRESET';
    driver.tick();

    // 推进到重试退避时间后重新派发
    fakeNow += 2000;
    driver.tick();
    assert.equal(driver.getStatus().state.activeDispatches.length, 1);

    // 第 2 次成功完工（标记 DONE + 写 R-701）
    const active2 = driver.getStatus().state.activeDispatches[0];
    fakeNow += 125000; // 2m05s
    const curTools = fs.readFileSync(path.join(inboxDir, 'inbox-ToolsDev.md'), 'utf8');
    writeText(
      path.join(inboxDir, 'inbox-ToolsDev.md'),
      curTools.replace('### [DISPATCHED] T-20261210-701', '### [DONE] T-20261210-701')
    );
    writeText(path.join(inboxDir, 'inbox-PM_Ops.md'), [
      '# 收件箱 — PM_Ops',
      '',
      '### [PENDING] R-20261210-701 | 验收 T-701',
      '- **from**: ToolsDev',
      '- **to**: PM_Ops',
      '- **priority**: P0',
      '- **created**: 2026-12-10 14:02',
      '- **detail**: done',
      '- **reply**: （待验收）',
      '',
    ].join('\n'));
    sessions.get(active2.sessionId).busy = false;
    sessions.get(active2.sessionId).status = 'idle';
    sessions.get(active2.sessionId).lastError = '';
    driver.tick(); // WORKER_DONE + 派发 PM_Ops 验收

    // PM_Ops 验收完成
    const activePm = driver.getStatus().state.activeDispatches.find((d) => d.roleId === 'PM_Ops');
    assert.ok(activePm, 'PM_Ops should be dispatched for review');
    fakeNow += 30000;
    sessions.get(activePm.sessionId).busy = false;
    sessions.get(activePm.sessionId).status = 'idle';
    writeText(
      path.join(inboxDir, 'inbox-PM_Ops.md'),
      fs.readFileSync(path.join(inboxDir, 'inbox-PM_Ops.md'), 'utf8').replace('[PENDING]', '[DONE]')
    );
    driver.tick(); // PM_DONE

    // 停机
    driver.emergencyStop('unit_test_done');
    driver.shutdown();

    // 等待异步原子写队列全部刷盘（并行跑全套单测时磁盘 IO 较忙，轮询等待至停机行落盘或最多 2s）
    const logFile = path.join(tmpDir, 'SimpleFileBrain', 'ProjectManager', 'FlowLogs', '流程日志-2026-12-10.md');
    for (let i = 0; i < 100; i++) {
      if (fs.existsSync(logFile) && fs.readFileSync(logFile, 'utf8').includes('[中台·停机]')) break;
      await sleep(20);
    }
    assert.equal(fs.existsSync(logFile), true);
    const content = fs.readFileSync(logFile, 'utf8');
    assert.ok(content.includes('[中台·启动]'), 'missing 启动:\n' + content);
    assert.ok(content.includes('[中台·派单]'), 'missing 派单:\n' + content);
    assert.ok(content.includes('[中台·加单]'), 'missing 加单:\n' + content);
    assert.ok(content.includes('[中台·重试]'), 'missing 重试:\n' + content);
    assert.ok(content.includes('[中台·完工]') && content.includes('2m05s'), 'missing 完工 with 2m05s:\n' + content);
    assert.ok(content.includes('[中台·验收]'), 'missing 验收:\n' + content);
    assert.ok(content.includes('[中台·停机]'), 'missing 停机:\n' + content);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('5. post-receipt.mjs 自动写 `[<scope>·回执]`（中台单写 + 子项目双写 + 重复 ID 去重）', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-flowlog-t5-'));
  try {
    const coreInbox = path.join(tmpDir, 'SimpleFileBrain', 'Agent_Inbox');
    const subInbox = path.join(tmpDir, 'FeiTuGameWorld', 'SimpleFileBrain', 'Agent_Inbox');
    fs.mkdirSync(coreInbox, { recursive: true });
    fs.mkdirSync(subInbox, { recursive: true });

    const cliPath = path.join(__dirname, 'post-receipt.mjs');
    const cleanEnv = Object.assign({}, process.env);
    delete cleanEnv.DSH_NO_FLOW_LOG;

    // 中台回执
    const { stdout: out1 } = await execFileAsync(process.execPath, [
      cliPath, '--no-wake', '--json',
      '--inbox', coreInbox,
      '--id', 'R-20261210-801',
      '--from', 'ToolsDev',
      '--to', 'PM_Ops',
      '--priority', 'P0',
      '--title', '中台流程日志联调回执',
      '--detail', 'ok',
    ], { env: cleanEnv });
    assert.equal(JSON.parse(out1.trim()).alreadyExists, false);

    // 重复投递同一 ID -> alreadyExists=true，不应重复追加日志
    const { stdout: outDup } = await execFileAsync(process.execPath, [
      cliPath, '--no-wake', '--json',
      '--inbox', coreInbox,
      '--id', 'R-20261210-801',
      '--from', 'ToolsDev',
      '--to', 'PM_Ops',
      '--priority', 'P0',
      '--title', '中台流程日志联调回执',
      '--detail', 'ok',
    ], { env: cleanEnv });
    assert.equal(JSON.parse(outDup.trim()).alreadyExists, true);

    // 子项目回执（同时验证直接传 --inbox <subInbox> --project FeiTuGameWorld 不重复拼路径）
    const { stdout: outSub } = await execFileAsync(process.execPath, [
      cliPath, '--no-wake', '--json',
      '--inbox', subInbox,
      '--project', 'FeiTuGameWorld',
      '--id', 'R-20261210-802',
      '--from', 'FTEngineMaster_FeiTuGameWorld',
      '--to', 'PM_Ops_FeiTuGameWorld',
      '--priority', 'P0',
      '--title', '子项目双写回执验证',
      '--detail', 'ok',
    ], { env: cleanEnv });
    assert.equal(JSON.parse(outSub.trim()).alreadyExists, false);

    const today = formatYmd(Date.now());
    const coreLog = path.join(tmpDir, 'SimpleFileBrain', 'ProjectManager', 'FlowLogs', `流程日志-${today}.md`);
    const subLog = path.join(tmpDir, 'FeiTuGameWorld', 'SimpleFileBrain', 'ProjectManager', 'FlowLogs', `流程日志-${today}.md`);
    assert.equal(fs.existsSync(coreLog), true);
    assert.equal(fs.existsSync(subLog), true);

    const coreLines = listEventLines(fs.readFileSync(coreLog, 'utf8'));
    assert.equal(coreLines.filter((l) => l.includes('R-20261210-801')).length, 1);
    assert.equal(coreLines.filter((l) => l.includes('R-20261210-802')).length, 1);
    assert.ok(coreLines.some((l) => l.includes('[中台·回执] ToolsDev -> PM_Ops [P0] R-20261210-801')));
    assert.ok(coreLines.some((l) => l.includes('[FeiTuGameWorld·回执] FTEngineMaster_FeiTuGameWorld -> PM_Ops_FeiTuGameWorld [P0] R-20261210-802')));

    const subLines = listEventLines(fs.readFileSync(subLog, 'utf8'));
    assert.equal(subLines.length, 1);
    assert.ok(subLines[0].includes('[FeiTuGameWorld·回执]') && subLines[0].includes('R-20261210-802'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('6. idle-inbox-watcher 自动记录 `[哨兵·唤醒]` 与 `[回环·唤醒]`', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-flowlog-t6-'));
  try {
    const coreInbox = path.join(tmpDir, 'SimpleFileBrain', 'Agent_Inbox');
    const stateFile = path.join(tmpDir, 'tmp', 'idle-state.json');
    const fixedNow = new Date(2026, 11, 10, 15, 30, 0).getTime();
    const flowLogger = createFlowLogger({ studioDir: tmpDir, nowFn: () => fixedNow });

    writeText(path.join(coreInbox, 'inbox-PM.md'), [
      '# 收件箱 — PM',
      '',
      '### [PENDING] P-20261210-901 | 哨兵测试提案',
      '- **from**: FTEngineMaster',
      '- **to**: PM',
      '- **priority**: P0',
      '- **created**: 2026-12-10 15:25',
      '- **detail**: test',
      '- **reply**: （待处理）',
      '',
    ].join('\n'));

    const watcher = createIdleInboxWatcher({
      stateFile,
      disableTimer: true,
      nowFn: () => fixedNow,
      flowLogger,
      getCoreInboxDir: () => coreInbox,
      listSubprojectInboxes: () => [],
      getDriverSlotState: () => ({ running: false }),
      hasRoleSession: () => true,
      isRoleBusy: () => false,
      dispatchWake: (payload) => ({ ok: true, status: 'woken', sessionId: 'sess_' + payload.roleId }),
    });

    watcher.start();
    const tickRes = watcher.tick();
    assert.equal(tickRes.wokenCount, 1);

    const wakeRes = watcher.wakeRole({
      roleId: 'PM_Ops',
      ticketId: 'R-20261210-902',
      title: '测试回环唤醒',
      from: 'ToolsDev',
      priority: 'P0',
    });
    assert.equal(wakeRes.status, 'woken');
    watcher.shutdown();

    await sleep(60);

    const logFile = path.join(tmpDir, 'SimpleFileBrain', 'ProjectManager', 'FlowLogs', '流程日志-2026-12-10.md');
    assert.equal(fs.existsSync(logFile), true);
    const text = fs.readFileSync(logFile, 'utf8');
    assert.ok(text.includes('[哨兵·唤醒]'), 'missing [哨兵·唤醒]:\n' + text);
    assert.ok(text.includes('P-20261210-901'));
    assert.ok(text.includes('[回环·唤醒]'), 'missing [回环·唤醒]:\n' + text);
    assert.ok(text.includes('R-20261210-902'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('7. memory-archive 归档中台与子项目 FlowLogs（不删原文件 + 哈希去重）并写 `[归档·完成]`', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-flowlog-t7-'));
  try {
    const coreBrain = path.join(tmpDir, 'SimpleFileBrain');
    const subBrain = path.join(tmpDir, 'FeiTuGameWorld', 'SimpleFileBrain');
    fs.mkdirSync(path.join(coreBrain, 'Agent_Inbox'), { recursive: true });
    fs.mkdirSync(path.join(subBrain, 'Agent_Inbox'), { recursive: true });

    const coreFlowFile = path.join(coreBrain, 'ProjectManager', 'FlowLogs', '流程日志-2026-12-09.md');
    const subFlowFile = path.join(subBrain, 'ProjectManager', 'FlowLogs', '流程日志-2026-12-09.md');
    writeText(coreFlowFile, '# 工作室流程运行日志 — 2026-12-09\n\n- `09:00:00` [中台·启动] core\n');
    writeText(subFlowFile, '# 工作室流程运行日志 — 2026-12-09\n\n- `09:05:00` [FeiTuGameWorld·派单] sub\n');

    const stubScript = path.join(tmpDir, 'stub-archive.mjs');
    writeText(stubScript, 'console.log("stub ok");\n');

    const fixedNow = new Date(2026, 11, 10, 4, 0, 0).getTime();
    const flowLogger = createFlowLogger({ studioDir: tmpDir, nowFn: () => fixedNow });

    const archiver = createMemoryArchiver({
      studioDir: tmpDir,
      archiveScriptPath: stubScript,
      execFileFn: (_bin, _args, _opts, cb) => cb(null, 'archived core ok\n', ''),
      stateFile: path.join(tmpDir, 'tmp', 'memory_archive_state.json'),
      disableTimer: true,
      disableStartupCheck: true,
      flowLogger,
      nowFn: () => fixedNow,
    });

    const r1 = await archiver.runArchive({ date: '2026-12-09', reason: 'manual-test' });
    assert.equal(r1.ok, true);
    assert.equal(r1.coreFlowArchived, 1);
    assert.equal(r1.subprojectBrains.length, 1);
    assert.equal(r1.subprojectBrains[0].writtenCount, 1);

    // 原文件绝不删除
    assert.equal(fs.existsSync(coreFlowFile), true);
    assert.equal(fs.existsSync(subFlowFile), true);

    // 检查归档目录中已落盘 flow_logs
    const coreArchDir = path.join(coreBrain, 'MemoryArchive', '2026', '12', 'W2', 'flow_logs');
    const subArchDir = path.join(subBrain, 'MemoryArchive', '2026', '12', 'W2', 'flow_logs');
    assert.equal(fs.existsSync(path.join(coreArchDir, '流程日志-2026-12-09.md')), true);
    assert.equal(fs.existsSync(path.join(subArchDir, '流程日志-2026-12-09.md')), true);

    await sleep(60);

    // 检查写入 `[归档·完成]`
    const todayLog = path.join(coreBrain, 'ProjectManager', 'FlowLogs', '流程日志-2026-12-10.md');
    assert.equal(fs.existsSync(todayLog), true);
    assert.ok(fs.readFileSync(todayLog, 'utf8').includes('[归档·完成]'));

    // 二次运行应哈希去重（新增 0 份）
    const r2 = await archiver.runArchive({ date: '2026-12-09', reason: 'dedup-check' });
    assert.equal(r2.ok, true);
    assert.equal(r2.coreFlowArchived, 0);
    assert.equal(r2.subprojectBrains[0].writtenCount, 0);
    archiver.shutdown();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('8. GET /ag/api/flow-log/today 支持当日/指定日期/子项目查询，严格拦截非法 date 与 project（400）', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-flowlog-t8-'));
  const studioDir = path.join(tmpDir, 'Studio');
  const coreInbox = path.join(studioDir, 'SimpleFileBrain', 'Agent_Inbox');
  const subBrain = path.join(studioDir, 'FeiTuGameWorld', 'SimpleFileBrain');
  const cfgFile = path.join(tmpDir, 'config.json');
  const sessionsFile = path.join(tmpDir, 'ag_sessions.json');
  const cliDir = path.join(tmpDir, 'cli_data');
  const deskDir = path.join(tmpDir, 'desk_data');

  fs.mkdirSync(coreInbox, { recursive: true });
  fs.mkdirSync(subBrain, { recursive: true });
  fs.mkdirSync(cliDir, { recursive: true });
  fs.mkdirSync(deskDir, { recursive: true });
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      default_cwd: studioDir,
      inbox_dir: coreInbox,
      workspaces: [{ id: 'Studio', name: 'Studio', cwd: studioDir }],
      projects: [],
    },
  }), 'utf8');

  const today = formatYmd(Date.now());
  const coreLog = path.join(studioDir, 'SimpleFileBrain', 'ProjectManager', 'FlowLogs', `流程日志-${today}.md`);
  const histLog = path.join(studioDir, 'SimpleFileBrain', 'ProjectManager', 'FlowLogs', '流程日志-2026-12-08.md');
  const subLog = path.join(subBrain, 'ProjectManager', 'FlowLogs', `流程日志-${today}.md`);
  writeText(coreLog, `# 工作室流程运行日志 — ${today}\n\n- \`10:00:00\` [中台·启动] API测试今日日志\n`);
  writeText(histLog, '# 工作室流程运行日志 — 2026-12-08\n\n- `09:00:00` [中台·停机] 历史日期测试\n');
  writeText(subLog, `# 工作室流程运行日志 — ${today}\n\n- \`10:05:00\` [FeiTuGameWorld·派单] 子项目API查询\n`);

  const adapter = createAntigravityAdapter({
    agyBin: process.execPath,
    configFile: cfgFile,
    sessionsFile,
    cliDataDir: cliDir,
    desktopDataDir: deskDir,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    deferAutoDriverFirstTick: true,
    disableIdleInboxWatcher: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
  });

  const server = http.createServer(async (req, res) => {
    const handled = await adapter.handleRequest(req, res);
    if (!handled) {
      res.writeHead(404);
      res.end('Not found');
    }
  });

  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}/ag/api/flow-log/today`;

    // 1. 默认今日中台日志
    const rToday = await fetch(base);
    assert.equal(rToday.status, 200);
    const jToday = await rToday.json();
    assert.equal(jToday.ok, true);
    assert.equal(jToday.date, today);
    assert.equal(jToday.exists, true);
    assert.equal(jToday.lineCount, 1);
    assert.ok(jToday.content.includes('API测试今日日志'));

    // 2. 指定历史日期
    const rHist = await fetch(`${base}?date=2026-12-08`);
    assert.equal(rHist.status, 200);
    const jHist = await rHist.json();
    assert.equal(jHist.ok, true);
    assert.equal(jHist.date, '2026-12-08');
    assert.ok(jHist.content.includes('历史日期测试'));

    // 3. 指定子项目
    const rSub = await fetch(`${base}?project=FeiTuGameWorld`);
    assert.equal(rSub.status, 200);
    const jSub = await rSub.json();
    assert.equal(jSub.ok, true);
    assert.equal(jSub.project, 'FeiTuGameWorld');
    assert.ok(jSub.content.includes('子项目API查询'));

    // 4. 不存在的有效日期返回 200 + exists:false
    const rMissing = await fetch(`${base}?date=2026-01-01`);
    assert.equal(rMissing.status, 200);
    const jMissing = await rMissing.json();
    assert.equal(jMissing.ok, true);
    assert.equal(jMissing.exists, false);

    // 5. 非法日期与路径遍历 -> 400
    for (const badQuery of ['?date=../etc', '?date=2026-02-30', '?date=2026-13-01', '?project=../evil', '?project=a/b']) {
      const rBad = await fetch(base + badQuery);
      assert.equal(rBad.status, 400, `expected 400 for ${badQuery}`);
      const jBad = await rBad.json();
      assert.equal(jBad.ok, false);
    }
  } finally {
    adapter.shutdown();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
