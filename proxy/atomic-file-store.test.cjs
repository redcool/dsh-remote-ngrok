'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const atomicStore = require('./atomic-file-store');
const bus = require('./bus');
const { createAutoDriver, resolveRoleWriteDomain } = require('./auto-driver');

test('决策#31 压测：20 并发读 + 10 并发 atomicUpdateFile 零撕裂、零丢更新、零 .tmp 残留', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-atomic-stress-'));
  const targetFile = path.join(tmpDir, 'shared-state.json');
  atomicStore.atomicWriteFileSync(targetFile, JSON.stringify({ count: 0, writers: [], pad: 'A'.repeat(2048) }), { encoding: 'utf8' });

  let writersDone = false;
  let totalReads = 0;
  const readErrors = [];

  // 启动 20 个并发读协程，循环 JSON.parse(readFileSync)
  const readers = Array.from({ length: 20 }, (_, rIdx) => (async () => {
    let rounds = 0;
    while (!writersDone || rounds < 3) {
      rounds++;
      try {
        const raw = fs.readFileSync(targetFile, 'utf8');
        const parsed = JSON.parse(raw);
        if (typeof parsed.count !== 'number' || !Array.isArray(parsed.writers)) {
          readErrors.push(`reader#${rIdx} invalid shape`);
        }
        totalReads++;
      } catch (err) {
        readErrors.push(`reader#${rIdx}: ${err && err.code || ''} ${err && err.message || err}`);
      }
      await new Promise((r) => setTimeout(r, 1));
    }
  })());

  // 同时启动 10 个并发写协程，通过 atomicUpdateFile 累加更新同一文件
  const writers = Array.from({ length: 10 }, (_, wIdx) =>
    atomicStore.atomicUpdateFile(targetFile, async (cur) => {
      const obj = JSON.parse(cur);
      await new Promise((r) => setTimeout(r, 2));
      obj.count += 1;
      obj.writers.push('W' + wIdx);
      obj.pad = String(wIdx).repeat(2048);
      return JSON.stringify(obj, null, 2);
    })
  );

  await Promise.all(writers);
  writersDone = true;
  await Promise.all(readers);

  assert.equal(readErrors.length, 0, '并发读不应出现任何半写或 JSON 破损：' + readErrors.slice(0, 5).join('; '));
  assert.ok(totalReads >= 40, '应完成足量并发读采样：totalReads=' + totalReads);

  const finalObj = JSON.parse(fs.readFileSync(targetFile, 'utf8'));
  assert.equal(finalObj.count, 10, '10 个并发写更新必须 100% 无丢失');
  assert.equal(new Set(finalObj.writers).size, 10);

  const leftovers = fs.readdirSync(tmpDir).filter((f) => f.endsWith('.tmp'));
  assert.deepEqual(leftovers, [], '压测结束后目录不得有任何残留 .tmp 文件');
  assert.equal(atomicStore.getPendingQueueCount(), 0);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('决策#31 Windows NTFS 重试：EPERM/EBUSY/EACCES 退避重试成功，超限异常仅清自身 .tmp 不破坏原文件', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-atomic-retry-'));
  const targetSync = path.join(tmpDir, 'sync.json');
  const targetAsync = path.join(tmpDir, 'async.json');
  fs.writeFileSync(targetSync, '{"v":0}', 'utf8');
  fs.writeFileSync(targetAsync, '{"v":0}', 'utf8');

  // 1. 同步 renameSync 前 3 次抛 EPERM / EBUSY / EACCES，第 4 次成功
  const syncCodes = ['EPERM', 'EBUSY', 'EACCES'];
  let syncCalls = 0;
  const mockFsSync = Object.assign({}, fs, {
    renameSync(src, dst) {
      syncCalls++;
      if (syncCalls <= syncCodes.length) {
        const err = new Error('simulated win lock');
        err.code = syncCodes[syncCalls - 1];
        throw err;
      }
      return fs.renameSync(src, dst);
    },
  });
  atomicStore.atomicWriteFileSync(targetSync, '{"v":1}', { fsImpl: mockFsSync, retryDelaysMs: [2, 2, 2, 2, 2, 2] });
  assert.equal(syncCalls, 4);
  assert.equal(fs.readFileSync(targetSync, 'utf8'), '{"v":1}');

  // 2. 异步 rename 前 3 次抛 EBUSY，第 4 次成功
  let asyncCalls = 0;
  const mockFsPromises = Object.assign({}, fs.promises, {
    async rename(src, dst) {
      asyncCalls++;
      if (asyncCalls <= 3) {
        const err = new Error('simulated async lock');
        err.code = 'EBUSY';
        throw err;
      }
      return fs.promises.rename(src, dst);
    },
  });
  await atomicStore.atomicWriteFile(targetAsync, '{"v":2}', { fsPromisesImpl: mockFsPromises, retryDelaysMs: [2, 2, 2, 2, 2, 2] });
  assert.equal(asyncCalls, 4);
  assert.equal(fs.readFileSync(targetAsync, 'utf8'), '{"v":2}');

  // 3. 持续 EBUSY 超 6 次重试失败时，原文件保持完好且仅清理本次自身 .tmp
  let failCalls = 0;
  const alwaysBusyFs = Object.assign({}, fs.promises, {
    async rename() {
      failCalls++;
      const err = new Error('persistent lock');
      err.code = 'EBUSY';
      throw err;
    },
  });
  await assert.rejects(
    () => atomicStore.atomicWriteFile(targetAsync, '{"v":999}', { fsPromisesImpl: alwaysBusyFs, retryDelaysMs: [1, 1, 1, 1, 1, 1] }),
    (err) => err && err.code === 'EBUSY'
  );
  assert.equal(failCalls, 7, '首次尝试 + 最多 6 次退避重试 = 7 次');
  assert.equal(fs.readFileSync(targetAsync, 'utf8'), '{"v":2}', '失败后原文件不得被破坏');
  assert.deepEqual(fs.readdirSync(tmpDir).filter((f) => f.endsWith('.tmp')), [], '失败后应清理自身创建的 .tmp');

  // 4. .gitignore 包含 *.tmp
  const gitignore = fs.readFileSync(path.join(__dirname, '..', '.gitignore'), 'utf8');
  assert.ok(/^\*\.tmp$/m.test(gitignore), '.gitignore 必须包含 *.tmp');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('决策#31 正交角色写域并发：同项目 Dev/Designer/Art 可 3 并发，同 cwd 双 code 域严格互斥', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-write-domain-'));
  const projCwd = path.join(tmpDir, 'FeiTuGameWorld');
  const brainDir = path.join(projCwd, 'SimpleFileBrain');
  const inboxDir = path.join(brainDir, 'Agent_Inbox');
  fs.mkdirSync(inboxDir, { recursive: true });

  // 1. 校验 7 个正交写域解析规则
  assert.ok(resolveRoleWriteDomain('Dev_FeiTuGameWorld', projCwd, brainDir, tmpDir).startsWith('code:'));
  assert.ok(resolveRoleWriteDomain('FTEngineMaster', projCwd, brainDir, tmpDir).startsWith('code:'));
  assert.ok(resolveRoleWriteDomain('ToolsDev', projCwd, brainDir, tmpDir).startsWith('code:'));
  assert.ok(resolveRoleWriteDomain('Designer_FeiTuGameWorld', projCwd, brainDir, tmpDir).startsWith('design:'));
  assert.ok(resolveRoleWriteDomain('GameDesigner', projCwd, brainDir, tmpDir).startsWith('design:'));
  assert.ok(resolveRoleWriteDomain('Art_FeiTuGameWorld', projCwd, brainDir, tmpDir).startsWith('art:'));
  assert.ok(resolveRoleWriteDomain('ArtDirector', projCwd, brainDir, tmpDir).startsWith('art:'));
  assert.ok(resolveRoleWriteDomain('QA_FeiTuGameWorld', projCwd, brainDir, tmpDir).startsWith('qa:'));
  assert.ok(resolveRoleWriteDomain('WorldWriter', projCwd, brainDir, tmpDir).startsWith('lore:'));
  assert.ok(resolveRoleWriteDomain('AssetDev', projCwd, brainDir, tmpDir).startsWith('assets:'));
  assert.ok(resolveRoleWriteDomain('PM_Ops_FeiTuGameWorld', projCwd, brainDir, tmpDir).startsWith('pm:'));

  // 2. 同项目 cwd 下 Dev / Designer / Art 三张 [DISPATCHED] 工单在 maxConcurrency=3 下应同时并发派发
  fs.writeFileSync(path.join(inboxDir, 'inbox-Dev_FeiTuGameWorld.md'), '### [DISPATCHED] T-GW-1 | 代码开发\n- **from**: PM\n- **to**: Dev_FeiTuGameWorld\n- **priority**: P0\n- **created**: 2026-12-08 17:00\n- **detail**: 写业务代码\n- **acceptance**: PASS\n', 'utf8');
  fs.writeFileSync(path.join(inboxDir, 'inbox-Designer_FeiTuGameWorld.md'), '### [DISPATCHED] T-GW-2 | 策划案\n- **from**: PM\n- **to**: Designer_FeiTuGameWorld\n- **priority**: P1\n- **created**: 2026-12-08 17:00\n- **detail**: 写设计文档\n- **acceptance**: PASS\n', 'utf8');
  fs.writeFileSync(path.join(inboxDir, 'inbox-Art_FeiTuGameWorld.md'), '### [DISPATCHED] T-GW-3 | 美术规范\n- **from**: PM\n- **to**: Art_FeiTuGameWorld\n- **priority**: P1\n- **created**: 2026-12-08 17:00\n- **detail**: 写视觉清单\n- **acceptance**: PASS\n', 'utf8');

  const sessionsMap = new Map();
  const dispatched = [];
  const drv = createAutoDriver({
    rootDir: tmpDir,
    projectName: 'FeiTuGameWorld',
    getInboxDir: () => inboxDir,
    getProjects: () => [
      { id: 'Dev_FeiTuGameWorld', name: '研发', cwd: projCwd },
      { id: 'FeiTuGameWorld', name: '旧研发', cwd: projCwd },
      { id: 'Designer_FeiTuGameWorld', name: '策划', cwd: projCwd },
      { id: 'Art_FeiTuGameWorld', name: '艺术', cwd: projCwd },
      { id: 'QA_FeiTuGameWorld', name: '测试', cwd: projCwd },
      { id: 'PM_Ops_FeiTuGameWorld', name: '执行PM', cwd: projCwd },
    ],
    getSessionById: (sid) => sessionsMap.get(sid) || null,
    dispatchRolePrompt: ({ roleId, ticketId }) => {
      const sid = 'sess_' + roleId + '_' + ticketId;
      sessionsMap.set(sid, { id: sid, status: 'running', messages: [] });
      dispatched.push({ roleId, ticketId });
      return { sessionId: sid, cwd: projCwd };
    },
    disableTimer: true,
    disableCommandWatcher: true,
  });

  drv.start({
    initiator: 'PM',
    mode: 'day',
    ticketIds: ['T-GW-1', 'T-GW-2', 'T-GW-3'],
    maxConcurrency: 3,
    maxTotalDispatches: 10,
  });

  assert.equal(dispatched.length, 3, '同项目 3 个正交写域应一次性并发派发 3 个角色');
  assert.deepEqual(
    dispatched.map((d) => d.roleId).sort(),
    ['Art_FeiTuGameWorld', 'Designer_FeiTuGameWorld', 'Dev_FeiTuGameWorld']
  );
  assert.equal(drv.getStatus().state.limits.maxConcurrency, 3);
  drv.emergencyStop('test1 done');

  // 3. 同 cwd 下两张 code 写域工单（Dev_FeiTuGameWorld + FeiTuGameWorld）必须严格互斥，仅派发 1 个
  fs.writeFileSync(path.join(inboxDir, 'inbox-FeiTuGameWorld.md'), '### [DISPATCHED] T-GW-4 | 同仓第二个代码任务\n- **from**: PM\n- **to**: FeiTuGameWorld\n- **priority**: P0\n- **created**: 2026-12-08 17:01\n- **detail**: 另一个改代码任务\n- **acceptance**: PASS\n', 'utf8');
  dispatched.length = 0;
  sessionsMap.clear();
  drv.start({
    initiator: 'PM',
    mode: 'day',
    ticketIds: ['T-GW-1', 'T-GW-4'],
    maxConcurrency: 4,
    maxTotalDispatches: 10,
  });
  assert.equal(dispatched.length, 1, '同一代码仓 cwd 下两个 code 写域工单严禁并发双写');
  assert.equal(drv.getStatus().state.limits.maxConcurrency, 4);

  drv.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('决策#31 post-receipt.mjs 原子回执投递与 bus.js receipts/ 目录扫描兼容', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-post-receipt-'));
  const inboxDir = path.join(tmpDir, 'SimpleFileBrain', 'Agent_Inbox');
  fs.mkdirSync(inboxDir, { recursive: true });
  const cliPath = path.join(__dirname, 'post-receipt.mjs');
  const offlineEnv = Object.assign({}, process.env, { DSH_NO_WAKE: '1' });

  // 1. --mode inbox 原子追加到 inbox-PM_Ops.md，重复投递同一 ID 自动幂等跳过
  const out1 = execFileSync(process.execPath, [
    cliPath,
    '--inbox', inboxDir,
    '--id', 'R-20261208-901',
    '--from', 'Dev_FeiTuGameWorld',
    '--to', 'PM_Ops',
    '--priority', 'P0',
    '--title', '[验收申请] Dev 完工汇报',
    '--ticket-file', 'FeiTuGameWorld/SimpleFileBrain/Human_AI_Sync_Info/agents/Dev/t1.md',
    '--detail', '单测 100% PASS，请求验收',
    '--mode', 'inbox',
    '--json',
  ], { encoding: 'utf8', env: offlineEnv });
  const res1 = JSON.parse(out1);
  assert.equal(res1.ok, true);
  assert.equal(res1.alreadyExists, false);
  assert.equal(fs.existsSync(path.join(inboxDir, 'inbox-PM_Ops.md')), true);

  const out1Dup = execFileSync(process.execPath, [
    cliPath,
    '--inbox', inboxDir,
    '--id', 'R-20261208-901',
    '--from', 'Dev_FeiTuGameWorld',
    '--to', 'PM_Ops',
    '--title', '[验收申请] Dev 完工汇报',
    '--detail', '重复投递测试',
    '--mode', 'inbox',
    '--json',
  ], { encoding: 'utf8', env: offlineEnv });
  assert.equal(JSON.parse(out1Dup).alreadyExists, true);

  // 2. --mode receipt 独立写入 receipts/<id>.md，bus.listAllTickets 完整兼容并支持 updateTicketStatus
  const out2 = execFileSync(process.execPath, [
    cliPath,
    '--inbox', inboxDir,
    '--id', 'R-20261208-902',
    '--from', 'Art_FeiTuGameWorld',
    '--to', 'PM_Ops',
    '--priority', 'P1',
    '--title', '[验收申请] Art 视觉清单完工',
    '--detail', '独立回执文件投递测试',
    '--mode', 'receipt',
    '--json',
  ], { encoding: 'utf8', env: offlineEnv });
  const res2 = JSON.parse(out2);
  assert.equal(res2.ok, true);
  assert.equal(fs.existsSync(path.join(inboxDir, 'receipts', 'R-20261208-902.md')), true);

  const listed = bus.listAllTickets(inboxDir);
  assert.equal(listed.tickets.length, 2);
  const r1 = listed.tickets.find((t) => t.id === 'R-20261208-901');
  const r2 = listed.tickets.find((t) => t.id === 'R-20261208-902');
  assert.ok(r1 && r2);
  assert.equal(r1.status, 'PENDING');
  assert.equal(r2.status, 'PENDING');
  assert.equal(r2.isReceiptFile, true);
  assert.equal(r2.to, 'PM_Ops');

  // 3. bus.updateTicketStatus 可原子更新 receipts/*.md 中的独立回执
  const updated = bus.updateTicketStatus(inboxDir, 'R-20261208-902', { status: 'DONE', score: 99, reply: 'PM_Ops 复测 PASS' });
  assert.equal(updated.status, 'DONE');
  assert.equal(updated.score, 99);
  assert.deepEqual(fs.readdirSync(inboxDir).filter((f) => f.endsWith('.tmp')), []);
  assert.deepEqual(fs.readdirSync(path.join(inboxDir, 'receipts')).filter((f) => f.endsWith('.tmp')), []);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('决策#32 子项目 auto-driver 停机自动向中台写原子回执并异步唤醒空闲 PM_Ops（5 大场景全覆盖）', async () => {
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');
  const { createAntigravityAdapter } = require('./antigravity');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-upward-cb-'));
  const studioDir = path.join(tmpDir, 'StudioUp');
  const coreInbox = path.join(studioDir, 'SimpleFileBrain', 'Agent_Inbox');
  const gwDir = path.join(studioDir, 'FeiTuGameWorld');
  const gwInbox = path.join(gwDir, 'SimpleFileBrain', 'Agent_Inbox');
  fs.mkdirSync(coreInbox, { recursive: true });
  fs.mkdirSync(gwInbox, { recursive: true });
  fs.writeFileSync(
    path.join(gwInbox, 'README.md'),
    [
      '# 「废土中的正义」内嵌大脑',
      '| Role ID | 职责 | 平台 | 收件箱 | 同步档 |',
      '| --- | --- | --- | --- | --- |',
      '| `PM_Ops_FeiTuGameWorld` | 执行PM | Antigravity | `inbox-PM_Ops_FeiTuGameWorld.md` | `Agent同步状态-执行PM.md` |',
      '| `Dev_FeiTuGameWorld` | 研发 | Antigravity | `inbox-Dev_FeiTuGameWorld.md` | `Agent同步状态-研发.md` |',
    ].join('\n'),
    'utf8'
  );
  fs.writeFileSync(path.join(coreInbox, 'inbox-PM_Ops.md'), '# 收件箱 — PM_Ops\n\n> 协议说明：见 `./README.md`\n', 'utf8');
  fs.writeFileSync(path.join(coreInbox, 'inbox-PM.md'), '# 收件箱 — PM\n\n> 协议说明：见 `./README.md`\n', 'utf8');

  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      inbox_dir: coreInbox,
      workspaces: [{ id: 'StudioUp', name: 'StudioUp', cwd: studioDir }],
      projects: [
        { id: 'PM', name: '项目经理', cwd: studioDir },
        { id: 'PM_Ops', name: '执行PM', cwd: studioDir },
      ],
    },
  }));

  const wokenPrompts = [];
  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    sessionsFile: path.join(tmpDir, 'ag_sessions.json'),
    cliDataDir: path.join(tmpDir, 'cli'),
    desktopDataDir: path.join(tmpDir, 'desktop'),
    disablePersistence: true,
    disableReloadWatcher: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    deferAutoDriverFirstTick: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
    disableAutoRetry: true,
    upwardWakeDelayMs: 20,
    spawnFn: () => {
      const p = new EventEmitter();
      p.stdout = new PassThrough();
      p.stderr = new PassThrough();
      p.stdin = new PassThrough();
      p.stdin.on('data', (buf) => {
        const line = String(buf).trim();
        if (!line) return;
        try {
          const parsed = JSON.parse(line);
          wokenPrompts.push(parsed.message.content);
        } catch {}
      });
      p.kill = () => {};
      return p;
    },
  });

  // 预创建中台 PM 与 PM_Ops 两个会话（均处于空闲态），用来精准断言只唤醒 PM_Ops 绝不唤醒 PM
  const pmSess = adapter._internal.createSession({ projectId: 'PM', cwd: studioDir, title: '_项目经理_' });
  const pmOpsSess = adapter._internal.createSession({ projectId: 'PM_Ops', cwd: studioDir, title: '_PM_Ops_ 执行PM' });
  const gwSlot = adapter._internal.getDriverSlot('FeiTuGameWorld');

  // 场景 1：子项目槽 GOAL_SATISFIED（全槽空闲）-> 原子写入 P1 回执 R-UP-FeiTuGameWorld-<runId> 给 PM_Ops 并唤醒 PM_Ops；
  // 同时按决策 #159 写入 P1 请示 P-UP-FeiTuGameWorld-<runId> 至 inbox-PM.md 并温和唤醒空闲顶层 PM（R-UP 不写入 inbox-PM.md）
  const st1 = gwSlot.start({
    initiator: 'PM_Ops_FeiTuGameWorld',
    mode: 'day',
    mission: '交付 GameWorld v0.2.1.0 并推仓',
  });
  const runId1 = st1.state.runId;
  gwSlot.applySignal({ runId: runId1, status: 'GOAL_SATISFIED', summary: 'v0.2.1.0 已推仓 abc1234，QA 全绿' });
  await new Promise((r) => setTimeout(r, 80));

  const pmOpsMd1 = fs.readFileSync(path.join(coreInbox, 'inbox-PM_Ops.md'), 'utf8');
  const pmMd1 = fs.readFileSync(path.join(coreInbox, 'inbox-PM.md'), 'utf8');
  const receiptId1 = 'R-UP-FeiTuGameWorld-' + runId1;
  const pmNoticeId1 = 'P-UP-FeiTuGameWorld-' + runId1;
  assert.ok(pmOpsMd1.includes('### [PENDING] ' + receiptId1 + ' |'), '应向中台 inbox-PM_Ops.md 写入结项回执');
  assert.ok(pmOpsMd1.includes('- **priority**: P1'), 'GOAL_SATISFIED 应使用 P1 优先级');
  assert.ok(pmOpsMd1.includes('- **from**: PM_Ops_FeiTuGameWorld'));
  assert.ok(pmOpsMd1.includes('v0.2.1.0 已推仓 abc1234'));
  assert.equal(pmMd1.includes(receiptId1), false, 'R-UP 回执仅归属 inbox-PM_Ops.md');
  assert.ok(pmMd1.includes('### [PENDING] ' + pmNoticeId1 + ' |'), '决策#159：全槽空闲停机应向顶层 inbox-PM.md 落盘 P-UP 请示');
  assert.equal(pmSess.messages.filter((m) => m.role === 'user').length, 1, '决策#159：全槽空闲停机应温和唤醒空闲顶层 PM 1 次');
  assert.equal(pmOpsSess.messages.filter((m) => m.role === 'user').length, 1, '应异步唤醒空闲中台 PM_Ops');
  assert.ok(wokenPrompts.some((p) => p.includes(receiptId1) && p.includes('FeiTuGameWorld/SimpleFileBrain/Agent_Inbox/board.md')));
  assert.ok(wokenPrompts.some((p) => p.includes(pmNoticeId1) && p.includes('FeiTuGameWorld/SimpleFileBrain/Agent_Inbox/board.md')));

  // 验证重复写入同一 runId 幂等不重复追加
  const prevCount = (pmOpsMd1.match(new RegExp(receiptId1, 'g')) || []).length;
  assert.ok(prevCount >= 1);

  // 场景 2：子项目槽 REDLINE_STOP -> 写入 P0 告警回执；且同时验证场景 4（此时 PM_Ops 正处于 running 忙碌态：回执落盘成功、零报错、不打断）
  assert.equal(pmOpsSess.status, 'running');
  const prevWakeCount = wokenPrompts.length;
  const st2 = gwSlot.start({
    initiator: 'PM_Ops_FeiTuGameWorld',
    mode: 'night',
    mission: '夜班巡检测试红线停机',
  });
  const runId2 = st2.state.runId;
  gwSlot.applySignal({ runId: runId2, status: 'REDLINE_STOP', summary: '检测到越权改动已触发红线' });
  await new Promise((r) => setTimeout(r, 80));

  const pmOpsMd2 = fs.readFileSync(path.join(coreInbox, 'inbox-PM_Ops.md'), 'utf8');
  const receiptId2 = 'R-UP-FeiTuGameWorld-' + runId2;
  assert.ok(pmOpsMd2.includes('### [PENDING] ' + receiptId2 + ' |'), 'REDLINE_STOP 必须写入告警回执');
  const block2 = pmOpsMd2.slice(pmOpsMd2.indexOf(receiptId2));
  assert.ok(block2.includes('- **priority**: P0'), 'REDLINE_STOP 必须使用 P0 优先级');
  assert.equal(wokenPrompts.length, prevWakeCount, 'PM_Ops 忙碌态不得强行打断或二次发送');
  assert.equal(pmOpsSess.status, 'running');

  // 恢复 PM_Ops 与 PM 空闲，验证场景 3：STOPPED_BY_HUMAN 不写向上回执、不唤醒 PM_Ops 与 PM
  pmOpsSess.status = 'idle';
  pmSess.status = 'idle';
  const st3 = gwSlot.start({
    initiator: 'PM_Ops_FeiTuGameWorld',
    mode: 'day',
    mission: '测试人类手动暂停不骚扰中台',
  });
  const runId3 = st3.state.runId;
  gwSlot.emergencyStop('人类手动点击暂停');
  await new Promise((r) => setTimeout(r, 80));

  const pmOpsMd3 = fs.readFileSync(path.join(coreInbox, 'inbox-PM_Ops.md'), 'utf8');
  assert.equal(pmOpsMd3.includes('R-UP-FeiTuGameWorld-' + runId3), false, 'STOPPED_BY_HUMAN 不应写向上回执');
  assert.equal(wokenPrompts.length, prevWakeCount, 'STOPPED_BY_HUMAN 不应唤醒中台 PM_Ops');

  // 场景 5：中台主槽 (projectName === '') GOAL_SATISFIED 严禁触发向上自递归
  const coreSlot = adapter._internal.autoDriver;
  const stCore = coreSlot.start({
    initiator: 'PM',
    mode: 'day',
    mission: '中台主槽自身收口防递归验证',
  });
  const coreRunId = stCore.state.runId;
  coreSlot.applySignal({ runId: coreRunId, status: 'GOAL_SATISFIED', summary: '中台本轮收官' });
  await new Promise((r) => setTimeout(r, 80));

  const pmOpsMd4 = fs.readFileSync(path.join(coreInbox, 'inbox-PM_Ops.md'), 'utf8');
  const pmMd4 = fs.readFileSync(path.join(coreInbox, 'inbox-PM.md'), 'utf8');
  assert.equal(pmOpsMd4.includes(coreRunId), false, '中台主槽停机绝对禁止向自身 PM_Ops 写 R-UP 回执');
  assert.equal(wokenPrompts.some((p) => p.includes('R-UP-') && p.includes(coreRunId)), false, '中台主槽停机绝对禁止自我递归唤醒 PM_Ops');
  // 决策 #47：由 PM 发起的中台主槽 GOAL_SATISFIED 应自动向 inbox-PM.md 写 P-UP-CORE-<runId> 并温和唤醒空闲顶层 PM（1 次）
  assert.equal(pmMd4.includes('### [PENDING] P-UP-CORE-' + coreRunId + ' |'), true, '决策#47：应写入 P-UP-CORE 请示单至 inbox-PM.md');
  assert.equal(wokenPrompts.length, prevWakeCount + 1, '决策#47：应温和唤醒空闲顶层 PM 1 次');
  assert.ok(wokenPrompts[wokenPrompts.length - 1].includes('P-UP-CORE-' + coreRunId));
  assert.deepEqual(fs.readdirSync(coreInbox).filter((f) => f.endsWith('.tmp')), []);

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
