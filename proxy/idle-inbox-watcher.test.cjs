'use strict';
// idle-inbox-watcher.test.cjs — 决策 #43（dsh-remote v0.0.6.0）专项单测：
//   1. inbox-PM.md 新到 P-20261210-001 且 PM IDLE -> 精准唤醒 1 次并持久化 wokenIds，二轮及重启均 0 重复，多单合并为 1 条提示；
//   2. PM 处于 BUSY 时绝不打断且不记入 wokenIds，转为 IDLE 后下一轮顺利补醒；
//   3. N-* 纯知会、P2 低优与历史老旧 R-* 结项汇报严格忽略不误醒（含冷启动水位基线）；
//   4. auto-driver RUNNING 时哨兵主动让位不抢单；子项目停机态 inbox-PM_Ops_<Prj>.md 正常唤醒空闲子项目 PM_Ops；
//   5. post-receipt.mjs --wake 走真实 POST /ag/api/roles/wake 幂等生效（且防哨兵二次唤醒）、3200 离线静默降级不报错、--no-wake / DSH_NO_WAKE=1 跳过；
//   6. shutdown() 清理定时器无残留句柄。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);
const { EventEmitter } = require('node:events');

const { createIdleInboxWatcher, isTicketEligibleForIdleWake } = require('./idle-inbox-watcher');
const { createAntigravityAdapter } = require('./antigravity');

function writeInboxFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

function makeTicketBlock({ status = 'PENDING', id, title, from = 'FTEngineMaster', to = 'PM', priority = 'P0', created = '2026-12-10 09:05', detail = 'detail' }) {
  return [
    `### [${status}] ${id} | ${title}`,
    `- **from**: ${from}`,
    `- **to**: ${to}`,
    `- **priority**: ${priority}`,
    `- **created**: ${created}`,
    `- **detail**: ${detail}`,
    '- **reply**: （待处理）',
    '',
  ].join('\n');
}

function createFakeSpawnProcess(onStdinWrite) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stdout.setEncoding = () => {};
  proc.stderr = new EventEmitter();
  proc.stderr.setEncoding = () => {};
  proc.stdin = {
    destroyed: false,
    writable: true,
    write(chunk) { if (onStdinWrite) onStdinWrite(String(chunk)); },
    end() {},
  };
  proc.killed = false;
  proc.kill = () => { proc.killed = true; };
  return proc;
}

test('方案 A 场景 1 & 3：inbox-PM.md 新提案精准唤醒 1 次并持久化幂等，多单合并为 1 条，严格过滤 N-*/P2/历史 R-*', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-idle-watcher-s1-'));
  try {
    const coreInbox = path.join(tmpDir, 'SimpleFileBrain', 'Agent_Inbox');
    const stateFile = path.join(tmpDir, 'tmp', 'idle-inbox-watcher-state.json');
    const fixedNow = Date.parse('2026-12-10T09:10:00+08:00');

    // 启动前先放历史老旧 R-* 结项单、N-* 知会单与 P2 低优单，以及 1 条历史旧提案和 1 条今日新提案
    writeInboxFile(
      path.join(coreInbox, 'inbox-PM.md'),
      '# 收件箱 — PM\n\n' +
      makeTicketBlock({ id: 'R-20261208-009', title: '历史结项汇报', priority: 'P0', created: '2026-12-08 18:00' }) +
      makeTicketBlock({ id: 'N-20261210-001', title: '纯知会播报', priority: 'P0', created: '2026-12-10 09:00' }) +
      makeTicketBlock({ id: 'P-20261210-099', title: '低优想法', priority: 'P2', created: '2026-12-10 09:01' }) +
      makeTicketBlock({ id: 'P-20261208-001', title: '往日未清理旧提案', priority: 'P1', created: '2026-12-08 11:00' }) +
      makeTicketBlock({ id: 'P-20261210-001', title: '渲染路线架构提案', priority: 'P0', created: '2026-12-10 00:41' })
    );
    writeInboxFile(
      path.join(coreInbox, 'inbox-PM_Ops.md'),
      '# 收件箱 — PM_Ops\n\n' +
      makeTicketBlock({ id: 'R-20261209-001', title: '历史遗留未销号回执', to: 'PM_Ops', priority: 'P0', created: '2026-12-09 23:00' })
    );

    const wakes = [];
    const makeWatcher = () => createIdleInboxWatcher({
      stateFile,
      disableTimer: true,
      nowFn: () => fixedNow,
      getCoreInboxDir: () => coreInbox,
      listSubprojectInboxes: () => [],
      getDriverSlotState: () => ({ running: false, reviewRoleId: 'PM_Ops' }),
      hasRoleSession: (r) => r === 'PM' || r === 'PM_Ops',
      isRoleBusy: () => false,
      dispatchWake: (payload) => {
        wakes.push(payload);
        return { ok: true, status: 'woken', sessionId: 'sess_' + payload.roleId };
      },
    });

    const w1 = makeWatcher();
    w1.start();
    const res1 = w1.tick();
    // 只有今日新提案 P-20261210-001 命中唤醒 PM；历史 R-*、往日旧单、N-* 与 P2 全部 0 误醒！
    assert.equal(res1.wokenCount, 1);
    assert.equal(wakes.length, 1);
    assert.equal(wakes[0].roleId, 'PM');
    assert.deepEqual(wakes[0].tickets.map((t) => t.id), ['P-20261210-001']);
    assert.ok(wakes[0].prompt.includes('P-20261210-001'));
    assert.equal(fs.existsSync(stateFile), true);

    // 二轮扫描严格幂等：0 重复唤醒
    const res2 = w1.tick();
    assert.equal(res2.wokenCount, 0);
    assert.equal(wakes.length, 1);
    w1.shutdown();

    // 重启新实例后读盘恢复 wokenIds：依旧 0 重复唤醒
    const w2 = makeWatcher();
    w2.start();
    const res3 = w2.tick();
    assert.equal(res3.wokenCount, 0);
    assert.equal(wakes.length, 1);

    // 同时新到 2 条 P0/P1 请求 -> 单轮对同一角色合并为 1 条提示词（绝不连发 2 条）
    fs.appendFileSync(
      path.join(coreInbox, 'inbox-PM.md'),
      '\n' +
      makeTicketBlock({ id: 'P-20261210-002', title: '美术管线提案', priority: 'P1', created: '2026-12-10 09:12' }) +
      makeTicketBlock({ id: 'T-20261210-003', title: '紧急跨仓裁决', priority: 'P0', created: '2026-12-10 09:13' }),
      'utf8'
    );
    const res4 = w2.tick();
    assert.equal(res4.wokenCount, 1);
    assert.equal(wakes.length, 2, '同一角色 2 条新单必须合并为 1 次唤醒');
    assert.deepEqual(wakes[1].tickets.map((t) => t.id), ['P-20261210-002', 'T-20261210-003']);
    assert.ok(wakes[1].prompt.includes('P-20261210-002') && wakes[1].prompt.includes('T-20261210-003'));

    // 纯函数精筛规则校验
    assert.equal(isTicketEligibleForIdleWake({ id: 'R-20261210-005', status: 'PENDING', priority: 'P0' }, 'PM').eligible, false);
    assert.equal(isTicketEligibleForIdleWake({ id: 'N-20261210-005', status: 'PENDING', priority: 'P0' }, 'PM_Ops').eligible, false);
    assert.equal(isTicketEligibleForIdleWake({ id: 'P-20261210-005', status: 'DONE', priority: 'P0' }, 'PM').eligible, false);
    w2.shutdown();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('方案 A 场景 2：目标角色 BUSY 时绝不打断且不记入 wokenIds，转 IDLE 后下一轮顺利补醒', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-idle-watcher-s2-'));
  try {
    const coreInbox = path.join(tmpDir, 'SimpleFileBrain', 'Agent_Inbox');
    const stateFile = path.join(tmpDir, 'tmp', 'idle-inbox-watcher-state.json');
    const fixedNow = Date.parse('2026-12-10T09:20:00+08:00');
    writeInboxFile(path.join(coreInbox, 'inbox-PM.md'), '# 收件箱 — PM\n');

    let pmBusy = true;
    const wakes = [];
    const watcher = createIdleInboxWatcher({
      stateFile,
      disableTimer: true,
      nowFn: () => fixedNow,
      getCoreInboxDir: () => coreInbox,
      listSubprojectInboxes: () => [],
      getDriverSlotState: () => ({ running: false, reviewRoleId: 'PM_Ops' }),
      hasRoleSession: () => true,
      isRoleBusy: (r) => r === 'PM' && pmBusy,
      dispatchWake: (payload) => {
        wakes.push(payload);
        return { ok: true, status: 'woken', sessionId: 'sess_pm' };
      },
    });
    watcher.start();

    // 写入新提案，此时 PM 正在忙（人类正与 PM 对话）
    fs.appendFileSync(
      path.join(coreInbox, 'inbox-PM.md'),
      '\n' + makeTicketBlock({ id: 'P-20261210-010', title: '等待 PM 空闲的提案', priority: 'P0', created: '2026-12-10 09:21' }),
      'utf8'
    );
    const busyTick = watcher.tick();
    assert.equal(busyTick.wokenCount, 0);
    assert.equal(busyTick.skippedBusy, 1);
    assert.equal(wakes.length, 0);
    // 绝不记入 wokenIds
    assert.equal(Boolean(watcher.getStatus().wokenIds['core:pm:P-20261210-010']), false);

    // PM 转为 IDLE -> 下一轮立即温和补醒并记入 wokenIds
    pmBusy = false;
    const idleTick = watcher.tick();
    assert.equal(idleTick.wokenCount, 1);
    assert.equal(wakes.length, 1);
    assert.equal(Boolean(watcher.getStatus().wokenIds['core:pm:P-20261210-010']), true);

    // 再次巡检 -> 0 重复
    assert.equal(watcher.tick().wokenCount, 0);
    watcher.shutdown();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('方案 A 场景 4：auto-driver RUNNING 时主动让位不抢单；子项目停机态正常唤醒空闲 PM_Ops_<Prj>', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-idle-watcher-s4-'));
  try {
    const coreInbox = path.join(tmpDir, 'SimpleFileBrain', 'Agent_Inbox');
    const subInbox = path.join(tmpDir, 'FeiTuGameWorld', 'SimpleFileBrain', 'Agent_Inbox');
    const stateFile = path.join(tmpDir, 'tmp', 'idle-inbox-watcher-state.json');
    const fixedNow = Date.parse('2026-12-10T09:30:00+08:00');

    writeInboxFile(path.join(coreInbox, 'inbox-PM.md'), '# 收件箱 — PM\n');
    writeInboxFile(path.join(coreInbox, 'inbox-PM_Ops.md'), '# 收件箱 — PM_Ops\n');
    writeInboxFile(path.join(subInbox, 'inbox-PM_Ops_FeiTuGameWorld.md'), '# 收件箱 — PM_Ops_FeiTuGameWorld\n');

    let coreDriverRunning = true;
    let subDriverRunning = true;
    const wakes = [];
    const watcher = createIdleInboxWatcher({
      stateFile,
      disableTimer: true,
      nowFn: () => fixedNow,
      getCoreInboxDir: () => coreInbox,
      listSubprojectInboxes: () => [
        { project: 'FeiTuGameWorld', roleId: 'PM_Ops_FeiTuGameWorld', inboxDir: subInbox },
      ],
      getDriverSlotState: (prj) => (
        prj === 'FeiTuGameWorld'
          ? { running: subDriverRunning, reviewRoleId: 'PM_Ops_FeiTuGameWorld' }
          : { running: coreDriverRunning, reviewRoleId: 'PM_Ops' }
      ),
      hasRoleSession: () => true,
      isRoleBusy: () => false,
      dispatchWake: (payload) => {
        wakes.push(payload);
        return { ok: true, status: 'woken', sessionId: 's_' + payload.roleId };
      },
    });
    watcher.start();

    fs.appendFileSync(
      path.join(coreInbox, 'inbox-PM_Ops.md'),
      '\n' + makeTicketBlock({ id: 'R-20261210-050', title: '中台新回执', to: 'PM_Ops', priority: 'P0', created: '2026-12-10 09:31' }),
      'utf8'
    );
    fs.appendFileSync(
      path.join(subInbox, 'inbox-PM_Ops_FeiTuGameWorld.md'),
      '\n' + makeTicketBlock({ id: 'P-GW-20261210-001', title: '子项目玩法提案', to: 'PM_Ops_FeiTuGameWorld', priority: 'P1', created: '2026-12-10 09:32' }),
      'utf8'
    );

    // 双槽 auto-driver 均在 RUNNING -> 哨兵主动让位 0 抢单
    const t1 = watcher.tick();
    assert.equal(t1.wokenCount, 0);
    assert.equal(t1.skippedDriver, 2);
    assert.equal(wakes.length, 0);

    // 停机后 -> 中台 PM_Ops 与子项目 PM_Ops_FeiTuGameWorld 均顺利唤醒各 1 次
    coreDriverRunning = false;
    subDriverRunning = false;
    const t2 = watcher.tick();
    assert.equal(t2.wokenCount, 2);
    assert.deepEqual(wakes.map((w) => w.roleId).sort(), ['PM_Ops', 'PM_Ops_FeiTuGameWorld']);
    watcher.shutdown();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('方案 A 场景 5 & 6：post-receipt.mjs --wake 走真实 POST /ag/api/roles/wake 幂等生效、离线静默降级、shutdown 零定时器泄漏', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-idle-watcher-s5-'));
  const studioDir = path.join(tmpDir, 'Studio');
  const coreInbox = path.join(studioDir, 'SimpleFileBrain', 'Agent_Inbox');
  const cfgFile = path.join(tmpDir, 'config.json');
  const sessionsFile = path.join(tmpDir, 'ag_sessions.json');
  const watcherStateFile = path.join(tmpDir, 'idle-inbox-watcher-state.json');
  const cliDir = path.join(tmpDir, 'cli_data');
  const deskDir = path.join(tmpDir, 'desk_data');
  fs.mkdirSync(coreInbox, { recursive: true });
  fs.mkdirSync(cliDir, { recursive: true });
  fs.mkdirSync(deskDir, { recursive: true });
  writeInboxFile(path.join(coreInbox, 'inbox-PM.md'), '# 收件箱 — PM\n');

  const pmConvId = '55555555-6666-4777-8888-999999999999';
  const dbp = path.join(cliDir, 'conversations', pmConvId + '.db');
  fs.mkdirSync(path.dirname(dbp), { recursive: true });
  fs.writeFileSync(dbp, Buffer.from('SQLite format 3\0'));

  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      default_cwd: studioDir,
      inbox_dir: coreInbox,
      workspaces: [{ id: 'Studio', name: 'Studio', cwd: studioDir }],
      projects: [{ id: 'PM', name: '总控PM', cwd: studioDir, default_conversation_id: pmConvId }],
    },
  }), 'utf8');

  const spawnedPrompts = [];
  const adapter = createAntigravityAdapter({
    agyBin: process.execPath,
    configFile: cfgFile,
    sessionsFile,
    idleWatcherStateFile: watcherStateFile,
    idleWatcherIntervalMs: 60000,
    disableIdleInboxWatcher: false,
    cliDataDir: cliDir,
    desktopDataDir: deskDir,
    spawnFn: () => createFakeSpawnProcess((chunk) => spawnedPrompts.push(chunk)),
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    deferAutoDriverFirstTick: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
  });

  // 拦截 sendUserMessage 记录真实唤醒次数，避免真实拉起 agy 子进程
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
    const wakeUrl = `http://127.0.0.1:${port}/ag/api/roles/wake`;
    const cliPath = path.join(__dirname, 'post-receipt.mjs');

    // 确认定时器已启动
    const statusRes = await fetch(`http://127.0.0.1:${port}/ag/api/idle-watcher/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.ok, true);
    assert.equal(statusJson.watcher.running, true);

    // 1. post-receipt.mjs --wake 投递 P-20261210-001 至 inbox-PM.md -> 命中 POST /ag/api/roles/wake 并唤醒空闲 PM
    const envWithWake = Object.assign({}, process.env);
    delete envWithWake.DSH_NO_WAKE;
    const { stdout: outWake } = await execFileAsync(process.execPath, [
      cliPath,
      '--inbox', coreInbox,
      '--id', 'P-20261210-001',
      '--from', 'FTEngineMaster',
      '--to', 'PM',
      '--priority', 'P0',
      '--title', '渲染路线提案',
      '--detail', '需要 PM 拍板',
      '--wake',
      '--wake-url', wakeUrl,
      '--config', cfgFile,
      '--json',
    ], { encoding: 'utf8', env: envWithWake });
    const resWake = JSON.parse(outWake);
    assert.equal(resWake.ok, true);
    assert.equal(resWake.alreadyExists, false);
    assert.equal(resWake.wakeResult.attempted, true);
    assert.equal(resWake.wakeResult.status, 'woken');
    assert.ok(resWake.wakeResult.sessionId);

    // 同一 ID 再次直呼 /ag/api/roles/wake -> 严格幂等 already-woken
    const dupWakeResp = await fetch(wakeUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roleId: 'PM', ticketId: 'P-20261210-001', priority: 'P0', status: 'PENDING' }),
    });
    const dupWakeJson = await dupWakeResp.json();
    assert.equal(dupWakeJson.status, 'already-woken');

    // 哨兵紧接着扫描 -> 也绝不二次重复唤醒
    const watcherTick = adapter._internal.idleInboxWatcher.tick();
    assert.equal(watcherTick.wokenCount, 0);

    // 2. N-* 知会单与 --no-wake 跳过网络请求
    const { stdout: outNotice } = await execFileAsync(process.execPath, [
      cliPath,
      '--inbox', coreInbox,
      '--id', 'N-20261210-001',
      '--from', 'ToolsDev',
      '--to', 'PM',
      '--priority', 'P0',
      '--title', '纯知会单',
      '--wake',
      '--wake-url', wakeUrl,
      '--config', cfgFile,
      '--json',
    ], { encoding: 'utf8', env: envWithWake });
    const resNotice = JSON.parse(outNotice);
    assert.equal(resNotice.ok, true);
    assert.equal(resNotice.wakeResult.attempted, false);
    assert.equal(resNotice.wakeResult.status, 'skipped');

    const { stdout: outNoWake } = await execFileAsync(process.execPath, [
      cliPath,
      '--inbox', coreInbox,
      '--id', 'P-20261210-002',
      '--from', 'ToolsDev',
      '--to', 'PM',
      '--priority', 'P0',
      '--title', '关闭唤醒测试',
      '--no-wake',
      '--wake-url', wakeUrl,
      '--config', cfgFile,
      '--json',
    ], { encoding: 'utf8', env: envWithWake });
    assert.equal(JSON.parse(outNoWake).wakeResult.attempted, false);

    // 3. 3200 离线（不可达端口）-> 静默降级不抛错，文件照常原子落盘成功
    const deadServer = http.createServer();
    await new Promise((r) => deadServer.listen(0, '127.0.0.1', r));
    const deadPort = deadServer.address().port;
    await new Promise((r) => deadServer.close(r));

    const { stdout: outOffline } = await execFileAsync(process.execPath, [
      cliPath,
      '--inbox', coreInbox,
      '--id', 'P-20261210-003',
      '--from', 'ToolsDev',
      '--to', 'PM',
      '--priority', 'P0',
      '--title', '代理离线容错测试',
      '--wake',
      '--wake-url', `http://127.0.0.1:${deadPort}/ag/api/roles/wake`,
      '--wake-timeout', '800',
      '--config', cfgFile,
      '--json',
    ], { encoding: 'utf8', env: envWithWake });
    const resOffline = JSON.parse(outOffline);
    assert.equal(resOffline.ok, true, '3200 离线时 post-receipt 绝不可失败');
    assert.equal(resOffline.wakeResult.attempted, true);
    assert.ok(['offline', 'timeout', 'error'].includes(resOffline.wakeResult.status));
    assert.equal(fs.readFileSync(path.join(coreInbox, 'inbox-PM.md'), 'utf8').includes('P-20261210-003'), true);

    // 4. shutdown() 清理定时器零泄漏，且验证 PM 仅被真实唤醒 1 次
    adapter.shutdown();
    assert.equal(adapter._internal.idleInboxWatcher.getStatus().running, false);
    assert.equal(spawnedPrompts.length, 1);
    assert.ok(spawnedPrompts[0].includes('P-20261210-001'));
  } finally {
    adapter.shutdown();
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ==================== 决策 #47（dsh-remote v0.0.6.2）：中台主槽停机自动上报 P-UP-CORE-<runId> 与温和唤醒顶层 PM（5 大场景） ====================

function createCoreStopHarness(opts = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-core-stop-'));
  const studioDir = path.join(tmpDir, 'Studio');
  const coreInbox = path.join(studioDir, 'SimpleFileBrain', 'Agent_Inbox');
  const subInbox = path.join(studioDir, 'FeiTuGameWorld', 'SimpleFileBrain', 'Agent_Inbox');
  const cfgFile = path.join(tmpDir, 'config.json');
  const sessionsFile = path.join(tmpDir, 'ag_sessions.json');
  const watcherStateFile = path.join(tmpDir, 'idle-inbox-watcher-state.json');
  const cliDir = path.join(tmpDir, 'cli_data');
  const deskDir = path.join(tmpDir, 'desk_data');
  fs.mkdirSync(coreInbox, { recursive: true });
  fs.mkdirSync(subInbox, { recursive: true });
  fs.mkdirSync(cliDir, { recursive: true });
  fs.mkdirSync(deskDir, { recursive: true });
  writeInboxFile(path.join(coreInbox, 'inbox-PM.md'), '# 收件箱 — PM\n');
  writeInboxFile(path.join(coreInbox, 'inbox-PM_Ops.md'), '# 收件箱 — PM_Ops\n');
  writeInboxFile(path.join(subInbox, 'inbox-PM_Ops_FeiTuGameWorld.md'), '# 收件箱 — PM_Ops_FeiTuGameWorld\n');

  const pmConvId = '11111111-2222-4333-8444-555555555551';
  const pmOpsConvId = '11111111-2222-4333-8444-555555555552';
  for (const cid of [pmConvId, pmOpsConvId]) {
    const dbp = path.join(cliDir, 'conversations', cid + '.db');
    fs.mkdirSync(path.dirname(dbp), { recursive: true });
    fs.writeFileSync(dbp, Buffer.from('SQLite format 3\0'));
  }

  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      default_cwd: studioDir,
      inbox_dir: coreInbox,
      workspaces: [{ id: 'Studio', name: 'Studio', cwd: studioDir }],
      projects: [
        { id: 'PM', name: '总控PM', cwd: studioDir, default_conversation_id: pmConvId },
        { id: 'PM_Ops', name: '执行PM', cwd: studioDir, default_conversation_id: pmOpsConvId },
      ],
    },
  }), 'utf8');

  const wakes = [];
  const fixedNow = opts.nowMs || new Date(2026, 11, 10, 14, 20, 0).getTime();
  const adapter = createAntigravityAdapter({
    agyBin: process.execPath,
    configFile: cfgFile,
    sessionsFile,
    idleWatcherStateFile: watcherStateFile,
    disableIdleInboxWatcher: true,
    upwardWakeDelayMs: 20,
    nowFn: () => fixedNow,
    cliDataDir: cliDir,
    desktopDataDir: deskDir,
    spawnFn: (_bin, args) => {
      const convIdx = Array.isArray(args) ? args.indexOf('--conversation') : -1;
      const cid = convIdx >= 0 ? args[convIdx + 1] : '';
      const role = cid === pmConvId ? 'PM' : (cid === pmOpsConvId ? 'PM_Ops' : cid);
      return createFakeSpawnProcess((chunk) => wakes.push({ role, chunk }));
    },
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    deferAutoDriverFirstTick: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
  });

  return {
    tmpDir,
    studioDir,
    coreInbox,
    subInbox,
    pmConvId,
    pmOpsConvId,
    wakes,
    fixedNow,
    adapter,
    cleanup() {
      adapter.shutdown();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('决策#47 场景 1 & 2：中台主槽 GOAL_SATISFIED 落盘 P1 P-UP-CORE 并幂等唤醒 PM 1 次；REDLINE_STOP/FUSE_TRIPPED 升级 P0', async () => {
  const h = createCoreStopHarness();
  try {
    // 场景 1：GOAL_SATISFIED + initiator=PM + PM IDLE
    const r1 = h.adapter._internal.handleCoreDriverStop({
      status: 'GOAL_SATISFIED',
      runId: 'ad_core0001',
      initiator: 'PM',
      reviewRoleId: 'PM_Ops',
      mission: 'FTEditor Stage 1 闭环',
      reason: 'PM_Ops 复测全绿并推送',
      pmSummary: 'FTCommonTools v0.0.1.25 130/130 PASS',
      stoppedAt: h.fixedNow,
      counters: { round: 2, totalDispatches: 3 },
    });
    assert.equal(r1.written, true);
    assert.equal(r1.woken, true);
    assert.equal(r1.receiptId, 'P-UP-CORE-ad_core0001');

    // 等待异步定时器触发温和唤醒与 FlowLogs 原子刷盘
    await waitMs(90);

    const pmInboxText = fs.readFileSync(path.join(h.coreInbox, 'inbox-PM.md'), 'utf8');
    assert.ok(pmInboxText.includes('### [PENDING] P-UP-CORE-ad_core0001 |'), '应写入 [PENDING] P-UP-CORE');
    assert.ok(pmInboxText.includes('- **priority**: P1'), 'GOAL_SATISFIED 应记 P1');
    assert.ok(pmInboxText.includes('- **from**: PM_Ops'));
    assert.ok(pmInboxText.includes('- **to**: PM'));
    assert.ok(pmInboxText.includes('FTCommonTools v0.0.1.25'));

    // PM 仅被唤醒 1 次，且 wokenIds 已登记 core:pm:P-UP-CORE-ad_core0001
    const pmWakes1 = h.wakes.filter((w) => w.role === 'PM');
    assert.equal(pmWakes1.length, 1);
    assert.ok(pmWakes1[0].chunk.includes('P-UP-CORE-ad_core0001'));
    const watcherStatus = h.adapter._internal.idleInboxWatcher.getStatus();
    assert.ok(watcherStatus.wokenIds['core:pm:P-UP-CORE-ad_core0001'], '应写入统一 wokenIds 幂等键');

    // 二次重复触发 handleCoreDriverStop 与后续哨兵 tick() 必须 0 重复写单、0 重复唤醒
    const rDup = h.adapter._internal.handleCoreDriverStop({
      status: 'GOAL_SATISFIED',
      runId: 'ad_core0001',
      initiator: 'PM',
      reviewRoleId: 'PM_Ops',
      stoppedAt: h.fixedNow,
    });
    assert.equal(rDup.alreadyExists, true);
    assert.equal(rDup.woken, false);

    // 将 PM 置回 idle 后手动跑哨兵 tick()，依旧严格幂等 0 重复唤醒
    for (const s of h.adapter._internal.sessions.values()) {
      if (s.projectId === 'PM') s.status = 'idle';
    }
    const tickAfter = h.adapter._internal.idleInboxWatcher.tick();
    assert.equal(tickAfter.wokenCount, 0);
    await waitMs(50);
    assert.equal(h.wakes.filter((w) => w.role === 'PM').length, 1);

    // FlowLogs 应落盘 [中台·上报] 与 [中台·唤醒]
    const flowLogFile = path.join(h.studioDir, 'SimpleFileBrain', 'ProjectManager', 'FlowLogs', '流程日志-2026-12-10.md');
    assert.equal(fs.existsSync(flowLogFile), true);
    const flowText = fs.readFileSync(flowLogFile, 'utf8');
    assert.ok(flowText.includes('[中台·上报]') && flowText.includes('P-UP-CORE-ad_core0001'), 'missing [中台·上报]:\n' + flowText);
    assert.ok(flowText.includes('[中台·唤醒]') && flowText.includes('P-UP-CORE-ad_core0001'), 'missing [中台·唤醒]:\n' + flowText);

    // 场景 2：REDLINE_STOP 与 FUSE_TRIPPED 告警升级为 P0
    const rAlert1 = h.adapter._internal.handleCoreDriverStop({
      status: 'REDLINE_STOP',
      runId: 'ad_alert01',
      initiator: 'PM',
      reviewRoleId: 'PM_Ops',
      reason: '触及合规红线',
      stoppedAt: h.fixedNow,
    });
    const rAlert2 = h.adapter._internal.handleCoreDriverStop({
      status: 'FUSE_TRIPPED',
      runId: 'ad_alert02',
      initiator: 'PM',
      reviewRoleId: 'PM_Ops',
      reason: '连续失败熔断',
      stoppedAt: h.fixedNow,
    });
    assert.equal(rAlert1.written, true);
    assert.equal(rAlert2.written, true);
    const pmInboxAfterAlerts = fs.readFileSync(path.join(h.coreInbox, 'inbox-PM.md'), 'utf8');
    const seg1 = pmInboxAfterAlerts.slice(pmInboxAfterAlerts.indexOf('P-UP-CORE-ad_alert01'));
    const seg2 = pmInboxAfterAlerts.slice(pmInboxAfterAlerts.indexOf('P-UP-CORE-ad_alert02'));
    assert.ok(seg1.includes('- **priority**: P0'), 'REDLINE_STOP 应升级为 P0');
    assert.ok(seg2.includes('- **priority**: P0'), 'FUSE_TRIPPED 应升级为 P0');
  } finally {
    h.cleanup();
  }
});

test('决策#47 场景 3：中台主槽 GOAL_SATISFIED 时 PM 处于 BUSY -> 落盘但零打断且不占 wokenIds，转 IDLE 后哨兵精准补醒 1 次', async () => {
  const h = createCoreStopHarness();
  try {
    // 先创建 PM 会话并标记为 running（模拟正在陪人类对话）
    const pmSess = h.adapter._internal.createSession({ projectId: 'PM', title: '总控PM', conversationId: h.pmConvId });
    pmSess.status = 'running';

    const rBusy = h.adapter._internal.handleCoreDriverStop({
      status: 'GOAL_SATISFIED',
      runId: 'ad_busy001',
      initiator: 'PM',
      reviewRoleId: 'PM_Ops',
      reason: '全部任务完成',
      stoppedAt: h.fixedNow,
      counters: { round: 1, totalDispatches: 2 },
    });
    assert.equal(rBusy.written, true);

    await waitMs(80);

    // PM BUSY 期间：文件已落盘，但 0 打断且绝不提前占 wokenIds
    const pmInboxText = fs.readFileSync(path.join(h.coreInbox, 'inbox-PM.md'), 'utf8');
    assert.ok(pmInboxText.includes('### [PENDING] P-UP-CORE-ad_busy001 |'));
    assert.equal(h.wakes.filter((w) => w.role === 'PM').length, 0, 'PM BUSY 时绝不可打断');
    assert.equal(Boolean(h.adapter._internal.idleInboxWatcher.getStatus().wokenIds['core:pm:P-UP-CORE-ad_busy001']), false);

    // 模拟 PM 回合结束转为空闲，哨兵巡检精准补醒 1 次
    pmSess.status = 'idle';
    const tickRes = h.adapter._internal.idleInboxWatcher.tick();
    assert.equal(tickRes.wokenCount, 1);
    assert.equal(h.wakes.filter((w) => w.role === 'PM').length, 1);
    assert.ok(h.wakes[0].chunk.includes('P-UP-CORE-ad_busy001'));
    assert.ok(h.adapter._internal.idleInboxWatcher.getStatus().wokenIds['core:pm:P-UP-CORE-ad_busy001']);

    // 再次置空闲并巡检：严格幂等 0 重复唤醒
    pmSess.status = 'idle';
    const tickRes2 = h.adapter._internal.idleInboxWatcher.tick();
    assert.equal(tickRes2.wokenCount, 0);
    assert.equal(h.wakes.filter((w) => w.role === 'PM').length, 1);
  } finally {
    h.cleanup();
  }
});

test('决策#47 场景 4 & 5：STOPPED_BY_HUMAN/非 PM 发起不写单不唤醒；子项目停机仍仅报 PM_Ops，inbox-PM 保持 0 写入 0 唤醒', async () => {
  const h = createCoreStopHarness();
  try {
    // 场景 4a：STOPPED_BY_HUMAN 绝不触发
    const rHumanStop = h.adapter._internal.handleCoreDriverStop({
      status: 'STOPPED_BY_HUMAN',
      runId: 'ad_hstop01',
      initiator: 'PM',
      reviewRoleId: 'PM_Ops',
      stoppedAt: h.fixedNow,
    });
    assert.equal(rHumanStop.written, false);
    assert.equal(rHumanStop.woken, false);

    // 场景 4b：initiator !== 'PM'（如 HUMAN 或 PM_Ops 调试运行）绝不触发
    const rNonPm1 = h.adapter._internal.handleCoreDriverStop({
      status: 'GOAL_SATISFIED',
      runId: 'ad_human01',
      initiator: 'HUMAN',
      reviewRoleId: 'PM_Ops',
      stoppedAt: h.fixedNow,
    });
    const rNonPm2 = h.adapter._internal.handleCoreDriverStop({
      status: 'GOAL_SATISFIED',
      runId: 'ad_ops01',
      initiator: 'PM_Ops',
      reviewRoleId: 'PM_Ops',
      stoppedAt: h.fixedNow,
    });
    assert.equal(rNonPm1.written, false);
    assert.equal(rNonPm2.written, false);

    // 场景 5（决策 #159 升级）：子项目槽位由 PM 发起停机时，除写 R-UP 至 inbox-PM_Ops.md 并唤醒 PM_Ops 外，
    // 还必须同步落盘 P-UP-<prj>-<runId> 至核心 inbox-PM.md（不误写 P-UP-CORE-）并温和唤醒空闲顶层 PM 1 次
    const rSub = h.adapter._internal.handleSubprojectDriverStop('FeiTuGameWorld', {
      status: 'GOAL_SATISFIED',
      runId: 'ad_sub0001',
      initiator: 'PM',
      reviewRoleId: 'PM_Ops_FeiTuGameWorld',
      reason: '子项目完成',
      stoppedAt: h.fixedNow,
    });
    assert.equal(rSub.written, true);
    assert.equal(rSub.woken, true);
    assert.ok(rSub.pmReport && rSub.pmReport.written === true && rSub.pmReport.noticeId === 'P-UP-FeiTuGameWorld-ad_sub0001');

    await waitMs(80);

    const pmInboxText = fs.readFileSync(path.join(h.coreInbox, 'inbox-PM.md'), 'utf8');
    const pmOpsInboxText = fs.readFileSync(path.join(h.coreInbox, 'inbox-PM_Ops.md'), 'utf8');
    assert.equal(pmInboxText.includes('P-UP-CORE-'), false, '子项目停机不得误写 P-UP-CORE-');
    assert.ok(pmInboxText.includes('### [PENDING] P-UP-FeiTuGameWorld-ad_sub0001 |'), '决策#159：子项目停机应写入 P-UP-<prj>-<runId> 至 inbox-PM.md');
    assert.ok(pmOpsInboxText.includes('R-UP-FeiTuGameWorld-ad_sub0001'), '子项目停机仍应写入 inbox-PM_Ops.md');
    assert.equal(h.wakes.filter((w) => w.role === 'PM').length, 1, '决策#159：顶层 PM 应被温和唤醒 1 次');
    assert.equal(h.wakes.filter((w) => w.role === 'PM_Ops').length, 1, '中台 PM_Ops 应被唤醒 1 次');
  } finally {
    h.cleanup();
  }
});
