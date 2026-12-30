'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const autoDriverMod = require('./auto-driver');
const { createAntigravityAdapter } = require('./antigravity');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function callApi(adapter, method, reqPath, bodyObj) {
  const req = new EventEmitter();
  req.method = method;
  req.url = reqPath;
  req.headers = { host: '127.0.0.1:3200' };
  req.socket = { setTimeout() {} };

  let status = 200;
  let headers = {};
  const chunks = [];
  const res = {
    writeHead(code, h) {
      status = code;
      headers = h || {};
    },
    write(buf) {
      chunks.push(Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf)));
    },
    end(buf) {
      if (buf !== undefined && buf !== null) {
        chunks.push(Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf)));
      }
    },
    setTimeout() {},
  };

  const p = adapter.handleRequest(req, res);
  setImmediate(() => {
    if (bodyObj !== undefined) {
      req.emit('data', Buffer.from(JSON.stringify(bodyObj), 'utf8'));
    }
    req.emit('end');
  });
  await p;
  const raw = Buffer.concat(chunks).toString('utf8');
  return {
    status,
    headers,
    raw,
    json() { return JSON.parse(raw); },
  };
}

function readAuditEntries(logFile) {
  if (!fs.existsSync(logFile)) return [];
  return fs.readFileSync(logFile, 'utf8')
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

test('T-20261230-014 (1 & 2 & 4): Silent Worker triggers WORKER_STALL_ALERT + idempotent P-STALL notice + PM wake without killing worker, zero spam on repeat ticks, and auto-clears on completion', () => {
  const tmp = makeTempDir('ad-stall-core-');
  try {
    const inboxDir = path.join(tmp, 'SimpleFileBrain', 'Agent_Inbox');
    fs.mkdirSync(inboxDir, { recursive: true });
    fs.writeFileSync(
      path.join(inboxDir, 'inbox-FTEngineQA.md'),
      [
        '# 收件箱 — FTEngineQA',
        '',
        '### [DISPATCHED] T-20261230-801 | 引擎回归单测防死锁验证',
        '- **from**: PM',
        '- **to**: FTEngineQA',
        '- **priority**: P0',
        '- **detail**: 请执行引擎核心单测',
        '',
      ].join('\n'),
      'utf8'
    );

    let fakeNow = Date.UTC(2026, 11, 30, 8, 0, 0);
    const sessionsMap = new Map();
    const cancelCalls = [];
    const stallHookAlerts = [];

    const driver = autoDriverMod.createAutoDriver({
      projectName: '',
      getInboxDir: () => inboxDir,
      getProjects: () => [
        { id: 'PM', name: 'PM', cwd: tmp },
        { id: 'PM_Ops', name: 'PM_Ops', cwd: tmp },
        { id: 'FTEngineQA', name: 'FT 引擎测试专家', cwd: tmp },
      ],
      hasRoleSession: () => true,
      dispatchRolePrompt: ({ roleId, ticketId }) => {
        const sid = 'sess_' + roleId + '_' + ticketId;
        sessionsMap.set(sid, {
          id: sid,
          status: 'running',
          lastActivityAt: fakeNow,
          updatedAt: fakeNow,
        });
        return { sessionId: sid, cwd: tmp };
      },
      getSessionById: (sid) => sessionsMap.get(sid) || null,
      cancelSession: (sid) => { cancelCalls.push(sid); },
      workerStallWarnMs: 50,
      nowFn: () => fakeNow,
      rootDir: tmp,
      disableTimer: true,
      disableCommandWatcher: true,
      log: () => {},
    });

    try {
      assert.equal(autoDriverMod.DEFAULT_WORKER_STALL_WARN_MS, 15 * 60 * 1000);
      driver.start({
        initiator: 'PM',
        mode: 'day',
        ticketIds: ['T-20261230-801'],
        maxConcurrency: 2,
      });

      const sid = 'sess_FTEngineQA_T-20261230-801';
      assert.equal(sessionsMap.get(sid).status, 'running');
      assert.equal(driver.getStatus().stallWatchdog.activeAlerts.length, 0);

      // 推进 30ms（低于 50ms 阈值）-> 绝不提前告警
      fakeNow += 30;
      driver.tick();
      assert.equal(driver.getStatus().stallWatchdog.activeAlerts.length, 0);

      // 再推进 25ms（累计静默 55ms >= 50ms）-> 触发 WORKER_STALL_ALERT + 写入 inbox-PM.md
      fakeNow += 25;
      driver.tick();

      const st1 = driver.getStatus();
      assert.equal(st1.stallWatchdog.warnMs, 50);
      assert.equal(st1.stallWatchdog.activeAlerts.length, 1);
      const alert = st1.stallWatchdog.activeAlerts[0];
      assert.equal(alert.noticeId, 'P-STALL-core-T-20261230-801-a1');
      assert.equal(alert.roleId, 'FTEngineQA');
      assert.equal(alert.ticketId, 'T-20261230-801');
      assert.equal(alert.attempt, 1);
      assert.ok(alert.silentMs >= 50);

      // 严守克制底线：绝不强杀正在运行的 Worker
      assert.equal(cancelCalls.length, 0, 'stall watchdog must NEVER auto-kill running worker');
      assert.equal(sessionsMap.get(sid).status, 'running');

      // 验证 inbox-PM.md 原子写入 [P1] P-STALL-...
      const pmInboxPath = path.join(inboxDir, 'inbox-PM.md');
      assert.equal(fs.existsSync(pmInboxPath), true);
      const pmMd = fs.readFileSync(pmInboxPath, 'utf8');
      assert.ok(pmMd.includes('### [PENDING] P-STALL-core-T-20261230-801-a1'));
      assert.ok(pmMd.includes('**priority**: P1'));
      assert.ok(pmMd.includes(sid));

      // 场景 2：同一 (runId, ticketId, attempt) 连续多次 tick 严格幂等（0 刷屏）
      for (let i = 0; i < 4; i++) {
        fakeNow += 60;
        driver.tick();
      }
      const auditEvents = readAuditEntries(st1.logFile).filter((e) => e.event === 'WORKER_STALL_ALERT');
      assert.equal(auditEvents.length, 1, 'same (runId, ticketId, attempt) must only emit WORKER_STALL_ALERT once');
      const pmMdAfter = fs.readFileSync(pmInboxPath, 'utf8');
      const noticeMatches = pmMdAfter.match(/P-STALL-core-T-20261230-801-a1/g) || [];
      assert.equal(noticeMatches.length, 1, 'inbox-PM.md must contain exactly 1 idempotent stall notice');
      assert.equal(driver.getStatus().stallWatchdog.activeAlerts.length, 1);
      assert.equal(stallHookAlerts.length, 0);

      // 场景 4：Worker 正常完工后自动清除 activeAlerts
      fs.writeFileSync(
        path.join(inboxDir, 'inbox-FTEngineQA.md'),
        '# 收件箱 — FTEngineQA\n\n### [DONE] T-20261230-801 | 引擎回归单测防死锁验证\n- **from**: PM\n- **to**: FTEngineQA\n- **priority**: P0\n',
        'utf8'
      );
      sessionsMap.get(sid).status = 'idle';
      fakeNow += 20;
      driver.tick();

      assert.equal(driver.getStatus().stallWatchdog.activeAlerts.length, 0, 'completed worker must auto-clear stallWatchdog.activeAlerts');
    } finally {
      driver.shutdown();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('T-20261230-014 (3): Continuously active Worker (refreshing lastActivityAt) never triggers false stall alert even when elapsedMs >> workerStallWarnMs', () => {
  const tmp = makeTempDir('ad-stall-active-');
  try {
    const inboxDir = path.join(tmp, 'SimpleFileBrain', 'Agent_Inbox');
    fs.mkdirSync(inboxDir, { recursive: true });
    fs.writeFileSync(
      path.join(inboxDir, 'inbox-FTEngineMaster.md'),
      '# 收件箱 — FTEngineMaster\n\n### [DISPATCHED] T-20261230-802 | 长编译任务\n- **from**: PM\n- **to**: FTEngineMaster\n- **priority**: P0\n- **detail**: long build\n',
      'utf8'
    );

    let fakeNow = Date.UTC(2026, 11, 30, 9, 0, 0);
    const sessionsMap = new Map();
    const alerts = [];
    const driver = autoDriverMod.createAutoDriver({
      projectName: '',
      getInboxDir: () => inboxDir,
      getProjects: () => [
        { id: 'PM', name: 'PM', cwd: tmp },
        { id: 'PM_Ops', name: 'PM_Ops', cwd: tmp },
        { id: 'FTEngineMaster', name: 'FTEngineMaster', cwd: tmp },
      ],
      hasRoleSession: () => true,
      dispatchRolePrompt: ({ roleId, ticketId }) => {
        const sid = 'sess_' + roleId;
        sessionsMap.set(sid, { id: sid, status: 'running', lastActivityAt: fakeNow, updatedAt: fakeNow });
        return { sessionId: sid, cwd: tmp };
      },
      getSessionById: (sid) => sessionsMap.get(sid) || null,
      onWorkerStallAlert: (a) => alerts.push(a),
      workerStallWarnMs: 50,
      nowFn: () => fakeNow,
      rootDir: tmp,
      disableTimer: true,
      disableCommandWatcher: true,
      log: () => {},
    });

    try {
      driver.start({ initiator: 'PM', mode: 'day', ticketIds: ['T-20261230-802'] });
      const sess = sessionsMap.get('sess_FTEngineMaster');

      // 连续运行 300ms（6 倍于 50ms 阈值），每 30ms 刷新一次 lastActivityAt -> 绝不误报
      for (let i = 0; i < 10; i++) {
        fakeNow += 30;
        sess.lastActivityAt = fakeNow;
        sess.updatedAt = fakeNow;
        driver.tick();
      }
      assert.equal(alerts.length, 0, 'active worker refreshing lastActivityAt must never false-alert');
      assert.equal(driver.getStatus().stallWatchdog.activeAlerts.length, 0);
      assert.equal(fs.existsSync(path.join(inboxDir, 'inbox-PM.md')), false);
    } finally {
      driver.shutdown();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('T-20261230-014 (5): End-to-end adapter exposes status.stallWatchdog, writes P-STALL to core inbox-PM.md, wakes PM, and covers subproject slots', async () => {
  const tmp = makeTempDir('ad-stall-e2e-');
  const studioDir = path.join(tmp, 'studio');
  const coreInbox = path.join(studioDir, 'SimpleFileBrain', 'Agent_Inbox');
  const subProjDir = path.join(studioDir, 'FeiTuDemo');
  const subInbox = path.join(subProjDir, 'SimpleFileBrain', 'Agent_Inbox');
  const cliDir = path.join(tmp, 'cli-data');
  const deskDir = path.join(tmp, 'desk-data');
  fs.mkdirSync(coreInbox, { recursive: true });
  fs.mkdirSync(subInbox, { recursive: true });
  fs.mkdirSync(cliDir, { recursive: true });
  fs.mkdirSync(deskDir, { recursive: true });

  fs.writeFileSync(
    path.join(subInbox, 'README.md'),
    '# FeiTuDemo\n| `Dev_FeiTuDemo` | 开发 | Antigravity | `inbox-Dev_FeiTuDemo.md` | `Agent同步状态-开发.md` |\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(subInbox, 'inbox-Dev_FeiTuDemo.md'),
    '# 收件箱 — Dev_FeiTuDemo\n\n### [DISPATCHED] T-20261230-803 | 子项目测试卡死验证\n- **from**: PM_Ops_FeiTuDemo\n- **to**: Dev_FeiTuDemo\n- **priority**: P0\n- **detail**: test stall in subproject\n',
    'utf8'
  );

  const cfgFile = path.join(tmp, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      agy_bin: 'mock-agy',
      inbox_dir: coreInbox,
      projects: [
        { id: 'PM', name: '项目经理', cwd: studioDir },
        { id: 'PM_Ops', name: '执行PM', cwd: studioDir },
        { id: 'Dev_FeiTuDemo', name: 'FeiTuDemo 开发', cwd: subProjDir },
      ],
    },
  }, null, 2), 'utf8');

  let fakeNow = Date.UTC(2026, 11, 30, 10, 0, 0);
  const pmPrompts = [];
  const spawnedProcs = [];
  const spawnFn = () => {
    const proc = new EventEmitter();
    proc.stdin = new PassThrough();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.killed = false;
    proc.kill = () => { proc.killed = true; proc.emit('close', 0, 'SIGTERM'); return true; };
    proc.stdin.on('data', (chunk) => {
      const txt = String(chunk || '');
      if (txt.includes('P-STALL-')) {
        pmPrompts.push(txt);
        setImmediate(() => {
          if (!proc.killed) {
            proc.stdout.write(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'PM investigating stall' } }) + '\n');
          }
        });
      }
      // Worker 进程刻意保持静默不回 result，模拟死锁卡死
    });
    spawnedProcs.push(proc);
    return proc;
  };

  const sessionsFile = path.join(tmp, 'ag_sessions.json');
  fs.writeFileSync(sessionsFile, JSON.stringify([
    { id: 'ag_pm_slot', projectId: 'PM', projectName: '项目经理', cwd: studioDir, title: '_PM_', mode: 'bypass', engine: 'agy', updatedAt: fakeNow, messages: [] },
    { id: 'ag_dev_sub', projectId: 'Dev_FeiTuDemo', projectName: 'FeiTuDemo 开发', cwd: subProjDir, title: '_Dev_FeiTuDemo_', mode: 'bypass', engine: 'agy', updatedAt: fakeNow, messages: [] },
  ]), 'utf8');

  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    sessionsFile,
    cliDataDir: cliDir,
    desktopDataDir: deskDir,
    spawnFn,
    nowFn: () => fakeNow,
    workerStallWarnMs: 50,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    disableRestartAutoResumeTimer: true,
    disableMemoryArchiveTimer: true,
    disableReloadWatcher: true,
    disableDshDiskScan: true,
    disableExternalHarnessDiscovery: true,
  });

  try {
    const startRes = await callApi(adapter, 'POST', '/ag/api/auto-driver/start', {
      project: 'FeiTuDemo',
      initiator: 'PM',
      ticketIds: ['T-20261230-803'],
    });
    assert.equal(startRes.status, 200);

    // 静默超过 50ms -> 触发子项目槽位卡死告警并唤醒中台顶层 PM
    fakeNow += 80;
    const tickRes = await callApi(adapter, 'POST', '/ag/api/auto-driver/tick', { project: 'FeiTuDemo' });
    assert.equal(tickRes.status, 200);
    await new Promise((r) => setTimeout(r, 50));

    const stRes = await callApi(adapter, 'GET', '/ag/api/auto-driver/status?project=FeiTuDemo');
    assert.equal(stRes.status, 200);
    const body = stRes.json();
    assert.ok(body.stallWatchdog && body.stallWatchdog.warnMs === 50);
    assert.equal(body.stallWatchdog.activeAlerts.length, 1);
    assert.equal(body.stallWatchdog.activeAlerts[0].noticeId, 'P-STALL-FeiTuDemo-T-20261230-803-a1');
    assert.equal(body.stallWatchdog.summary.totalActiveAlerts, 1);

    // 核心 inbox-PM.md 必须收到子项目卡死告警并已唤醒顶层 PM
    const corePmMd = fs.readFileSync(path.join(coreInbox, 'inbox-PM.md'), 'utf8');
    assert.ok(corePmMd.includes('### [PENDING] P-STALL-FeiTuDemo-T-20261230-803-a1'));
    assert.ok(pmPrompts.some((p) => p.includes('P-STALL-FeiTuDemo-T-20261230-803-a1')), 'must immediately wake top-level PM');

    // 确认未强杀子项目 Worker 进程
    const devSess = adapter._internal.sessions.get('ag_dev_sub');
    assert.equal(devSess.status, 'running');
    assert.equal(spawnedProcs[0].killed, false);
  } finally {
    adapter.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
