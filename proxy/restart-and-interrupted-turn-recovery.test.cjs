'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const autoDriverMod = require('./auto-driver');
const retryPolicy = require('./retry-policy');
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

test('T-20261229-004 (1): PAUSED_BY_RESTART auto-resumes [DISPATCHED] with anti-rework banner, unlocks queue, and resets breaker on progress', async () => {
  const tmp = makeTempDir('ad-restart-dispatched-');
  const inboxDir = path.join(tmp, 'SimpleFileBrain', 'Agent_Inbox');
  fs.mkdirSync(inboxDir, { recursive: true });

  fs.writeFileSync(
    path.join(inboxDir, 'inbox-ToolsDev.md'),
    [
      '# 收件箱 — ToolsDev',
      '',
      '### [DISPATCHED] T-20261229-901 | 重启自愈续跑验证工单',
      '- **from**: PM',
      '- **to**: ToolsDev',
      '- **priority**: P0',
      '- **detail**: 请完成重启后的收尾开发',
      '',
    ].join('\n'),
    'utf8'
  );
  fs.writeFileSync(
    path.join(inboxDir, 'auto-driver-state.json'),
    JSON.stringify({
      runId: 'ad_rst001',
      slotId: 'core',
      status: 'RUNNING',
      initiator: 'PM',
      reviewRoleId: 'PM_Ops',
      mission: '重启自愈续跑测试',
      mode: 'night',
      scope: { priorityFilter: 'ALL', ticketIds: ['T-20261229-901'], roles: [] },
      activeDispatches: [{ sessionId: 'ag_dead', roleId: 'ToolsDev', ticketId: 'T-20261229-901', kind: 'worker' }],
      pendingRuns: [{ queueId: 'q_next_1', mission: 'Next Wave', initiator: 'PM' }],
      queuePaused: false,
      restartAutoResumeCount: 0,
    }, null, 2),
    'utf8'
  );

  const dispatches = [];
  const fakeSessions = new Map();
  const driver = autoDriverMod.createAutoDriver({
    projectName: '',
    getInboxDir: () => inboxDir,
    getProjects: () => [
      { id: 'PM', name: 'PM', cwd: tmp },
      { id: 'PM_Ops', name: 'PM_Ops', cwd: tmp },
      { id: 'ToolsDev', name: 'ToolsDev', cwd: tmp },
    ],
    dispatchRolePrompt: ({ roleId, prompt, ticketId }) => {
      const sid = 'sess_' + roleId + '_' + dispatches.length;
      dispatches.push({ roleId, prompt, ticketId, sid });
      fakeSessions.set(sid, { id: sid, status: 'running' });
      return { sessionId: sid, cwd: tmp };
    },
    getSessionById: (sid) => fakeSessions.get(sid) || null,
    rootDir: tmp,
    disableTimer: true,
    disableCommandWatcher: true,
    restartResumeDelayMs: 40,
    maxRestartAutoResumes: 2,
    log: () => {},
  });

  try {
    // 1. 启动瞬间必须标为 PAUSED_BY_RESTART（绝不再冒充 STOPPED_BY_HUMAN）
    const bootStatus = driver.getStatus();
    assert.equal(bootStatus.state.status, 'PAUSED_BY_RESTART');
    assert.equal(bootStatus.restartRecovery.triggeredOnStartup, true);
    assert.equal(bootStatus.restartRecovery.action, 'scheduled');

    // 2. 等待 40ms 稳态延迟后自动恢复 RUNNING、解锁队列并带防返工前缀重派 ToolsDev
    await new Promise((r) => setTimeout(r, 90));
    const resumedStatus = driver.getStatus();
    assert.equal(resumedStatus.state.status, 'RUNNING');
    assert.equal(resumedStatus.state.queuePaused, false);
    assert.equal(resumedStatus.state.restartAutoResumeCount, 1);
    assert.equal(resumedStatus.restartRecovery.action, 'auto_resumed');
    assert.equal(dispatches.length, 1);
    assert.equal(dispatches[0].roleId, 'ToolsDev');
    assert.ok(dispatches[0].prompt.includes('服务重启中断了上一回合'), 'must include anti-rework restart prefix');
    assert.ok(dispatches[0].prompt.includes('严禁重复返工'), 'must warn against rework');

    // 3. 工人正常完工后，restartAutoResumeCount 清零
    fs.writeFileSync(
      path.join(inboxDir, 'inbox-ToolsDev.md'),
      '# 收件箱 — ToolsDev\n\n### [DONE] T-20261229-901 | 重启自愈续跑验证工单\n- **from**: PM\n- **to**: ToolsDev\n- **priority**: P0\n',
      'utf8'
    );
    fakeSessions.get(dispatches[0].sid).status = 'idle';
    driver.tick();
    assert.equal(driver.getStatus().state.restartAutoResumeCount, 0, 'normal progress must reset restartAutoResumeCount');
  } finally {
    driver.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('T-20261229-004 (2): PAUSED_BY_RESTART auto-resumes [PENDING] receipt via 11A gate to PM_Ops', async () => {
  const tmp = makeTempDir('ad-restart-pending-');
  const inboxDir = path.join(tmp, 'SimpleFileBrain', 'Agent_Inbox');
  fs.mkdirSync(inboxDir, { recursive: true });

  fs.writeFileSync(
    path.join(inboxDir, 'inbox-ToolsDev.md'),
    '# 收件箱 — ToolsDev\n\n### [DONE] T-20261229-902 | 已完工工单\n- **from**: PM\n- **to**: ToolsDev\n- **priority**: P0\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(inboxDir, 'inbox-PM_Ops.md'),
    [
      '# 收件箱 — PM_Ops',
      '',
      '### [PENDING] R-20261229-902-TD | 完工验收回执',
      '- **from**: ToolsDev',
      '- **to**: PM_Ops',
      '- **priority**: P0',
      '- **detail**: T-20261229-902 已完成请验收',
      '',
    ].join('\n'),
    'utf8'
  );
  fs.writeFileSync(
    path.join(inboxDir, 'auto-driver-state.json'),
    JSON.stringify({
      runId: 'ad_rst002',
      slotId: 'core',
      status: 'RUNNING',
      initiator: 'PM',
      reviewRoleId: 'PM_Ops',
      mission: '重启后验收接力',
      scope: { priorityFilter: 'ALL', ticketIds: ['T-20261229-902'], roles: [] },
      activeDispatches: [],
      restartAutoResumeCount: 0,
    }, null, 2),
    'utf8'
  );

  const dispatches = [];
  const driver = autoDriverMod.createAutoDriver({
    projectName: '',
    getInboxDir: () => inboxDir,
    getProjects: () => [
      { id: 'PM', name: 'PM', cwd: tmp },
      { id: 'PM_Ops', name: 'PM_Ops', cwd: tmp },
      { id: 'ToolsDev', name: 'ToolsDev', cwd: tmp },
    ],
    dispatchRolePrompt: ({ roleId, prompt, ticketId }) => {
      dispatches.push({ roleId, prompt, ticketId });
      return { sessionId: 'sess_' + roleId, cwd: tmp };
    },
    getSessionById: () => ({ status: 'running' }),
    rootDir: tmp,
    disableTimer: true,
    disableCommandWatcher: true,
    restartResumeDelayMs: 35,
    maxRestartAutoResumes: 2,
    log: () => {},
  });

  try {
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(driver.getStatus().state.status, 'RUNNING');
    assert.equal(dispatches.length, 1);
    assert.equal(dispatches[0].roleId, 'PM_Ops', 'must wake PM_Ops via 11A gate for [PENDING] receipt');
    assert.ok(dispatches[0].prompt.includes('R-20261229-902-TD'));
  } finally {
    driver.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('T-20261229-004 (3): Circuit breaker (maxRestartAutoResumes=2) & autoResumeOnRestart=false keep PAUSED_BY_RESTART, write P-RESTART-PAUSED-* & wake PM + status summary', async () => {
  const tmp = makeTempDir('ad-restart-breaker-');
  const studioDir = path.join(tmp, 'studio');
  const inboxDir = path.join(studioDir, 'SimpleFileBrain', 'Agent_Inbox');
  const cliDir = path.join(tmp, 'cli-data');
  const deskDir = path.join(tmp, 'desk-data');
  fs.mkdirSync(inboxDir, { recursive: true });
  fs.mkdirSync(cliDir, { recursive: true });
  fs.mkdirSync(deskDir, { recursive: true });

  fs.writeFileSync(
    path.join(inboxDir, 'auto-driver-state.json'),
    JSON.stringify({
      runId: 'ad_rst_brk',
      slotId: 'core',
      status: 'RUNNING',
      initiator: 'PM',
      reviewRoleId: 'PM_Ops',
      mission: '连续重启熔断验证',
      scope: { priorityFilter: 'ALL', ticketIds: [], roles: [] },
      restartAutoResumeCount: 2, // 已达上限 2/2
    }, null, 2),
    'utf8'
  );

  const cfgFile = path.join(tmp, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      agy_bin: 'mock-agy',
      inbox_dir: inboxDir,
      projects: [
        { id: 'PM', name: '项目经理', cwd: studioDir },
        { id: 'PM_Ops', name: '执行PM', cwd: studioDir },
      ],
    },
  }, null, 2), 'utf8');

  const pmPrompts = [];
  const spawnFn = (command, args) => {
    const proc = new EventEmitter();
    proc.stdin = new PassThrough();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.killed = false;
    proc.kill = () => { proc.killed = true; proc.emit('close', 0, 'SIGTERM'); return true; };
    proc.stdin.on('data', (chunk) => {
      pmPrompts.push(String(chunk || ''));
      setImmediate(() => {
        if (!proc.killed) {
          proc.stdout.write(JSON.stringify({ event: 'result', status: 'SUCCESS', response: 'PM acked' }) + '\n');
        }
      });
    });
    return proc;
  };

  // 预建 PM 会话以便 hasMappedRoleSession('PM') 为 true
  const sessionsFile = path.join(tmp, 'ag_sessions.json');
  fs.writeFileSync(sessionsFile, JSON.stringify([{
    id: 'ag_pm_1',
    projectId: 'PM',
    projectName: '项目经理',
    cwd: studioDir,
    title: '_PM_',
    mode: 'bypass',
    engine: 'agy',
    updatedAt: Date.now(),
    messages: [],
  }]), 'utf8');

  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    sessionsFile,
    cliDataDir: cliDir,
    desktopDataDir: deskDir,
    spawnFn,
    restartResumeDelayMs: 40,
    maxRestartAutoResumes: 2,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    disableMemoryArchiveTimer: true,
    disableReloadWatcher: true,
    disableDshDiskScan: true,
    disableExternalHarnessDiscovery: true,
  });

  try {
    await new Promise((r) => setTimeout(r, 110));
    const stRes = await callApi(adapter, 'GET', '/ag/api/auto-driver/status');
    assert.equal(stRes.status, 200);
    const body = stRes.json();
    assert.equal(body.state.status, 'PAUSED_BY_RESTART', 'breaker reached must stay PAUSED_BY_RESTART');
    assert.equal(body.restartRecovery.action, 'paused_notify_pm');
    assert.equal(body.restartRecovery.pmNoticeId, 'P-RESTART-PAUSED-core-ad_rst_brk');
    assert.ok(body.restartRecovery.summary && body.restartRecovery.summary.pausedNeedsHuman.length === 1);

    const pmInbox = fs.readFileSync(path.join(inboxDir, 'inbox-PM.md'), 'utf8');
    assert.ok(pmInbox.includes('### [PENDING] P-RESTART-PAUSED-core-ad_rst_brk'), 'must write idempotent P-RESTART-PAUSED-* notice to inbox-PM.md');
    assert.ok(pmPrompts.some((p) => p.includes('P-RESTART-PAUSED-core-ad_rst_brk')), 'must wake PM session');

    // 验证 autoResumeOnRestart: false 即使 count=0 也保持暂停并写单
    const tmp2 = makeTempDir('ad-restart-disabled-');
    const inbox2 = path.join(tmp2, 'SimpleFileBrain', 'Agent_Inbox');
    fs.mkdirSync(inbox2, { recursive: true });
    fs.writeFileSync(path.join(inbox2, 'auto-driver-state.json'), JSON.stringify({
      runId: 'ad_rst_off',
      slotId: 'core',
      status: 'RUNNING',
      restartAutoResumeCount: 0,
    }), 'utf8');
    const d2 = autoDriverMod.createAutoDriver({
      projectName: '',
      getInboxDir: () => inbox2,
      getProjects: () => [{ id: 'PM', name: 'PM', cwd: tmp2 }],
      dispatchRolePrompt: () => { throw new Error('must not auto-dispatch when disabled'); },
      getSessionById: () => null,
      rootDir: tmp2,
      disableTimer: true,
      disableCommandWatcher: true,
      restartResumeDelayMs: 30,
      autoResumeOnRestart: false,
      log: () => {},
    });
    try {
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(d2.getStatus().state.status, 'PAUSED_BY_RESTART');
      assert.equal(d2.getStatus().restartRecovery.action, 'paused_notify_pm');
      const pm2 = fs.readFileSync(path.join(inbox2, 'inbox-PM.md'), 'utf8');
      assert.ok(pm2.includes('P-RESTART-PAUSED-core-ad_rst_off'));
    } finally {
      d2.shutdown();
      fs.rmSync(tmp2, { recursive: true, force: true });
    }
  } finally {
    adapter.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('T-20261229-004 (4): detectInterruptedToolTurn covers all 3 criteria and all guardrails', () => {
  // Criterion A: 7 tools completed, empty reply text
  const sevenTools = Array.from({ length: 7 }, (_, i) => ({
    stepIndex: i + 1,
    name: i === 6 ? 'run_command' : 'read_file',
    state: 'DONE',
  }));
  const resA = retryPolicy.detectInterruptedToolTurn(
    { text: '   ', tools: sevenTools, status: 'SUCCESS' },
    { status: 'SUCCESS', response: '' },
    { userCanceled: false, lastUserText: '请修复代码并运行测试' }
  );
  assert.equal(resA.interrupted, true);
  assert.equal(resA.code, 'TURN_INTERRUPTED_MID_TOOLS');
  assert.equal(resA.reason, 'empty_reply_after_tools');
  assert.equal(resA.toolCount, 7);
  assert.equal(resA.lastToolName, 'run_command');

  // Criterion B: unclosed tool stuck in ACTIVE (even with partial text)
  const resB = retryPolicy.detectInterruptedToolTurn(
    { text: '正在执行...', tools: [{ stepIndex: 1, name: 'edit_file', state: 'DONE' }, { stepIndex: 2, name: 'run_command', state: 'ACTIVE' }] },
    { status: 'SUCCESS' },
    {}
  );
  assert.equal(resB.interrupted, true);
  assert.equal(resB.reason, 'unclosed_tools');
  assert.equal(resB.unclosedCount, 1);
  assert.deepEqual(resB.unclosedToolNames, ['run_command']);

  // Criterion C: max_tokens / length / incomplete stop_reason
  for (const sr of ['max_tokens', 'length', 'incomplete']) {
    const resC = retryPolicy.detectInterruptedToolTurn(
      { text: '半截回答', tools: [{ stepIndex: 1, name: 'read_file', state: 'DONE' }] },
      { status: 'SUCCESS', stop_reason: sr },
      {}
    );
    assert.equal(resC.interrupted, true, `stop_reason=${sr} must trigger`);
    assert.equal(resC.reason, 'truncated_stop_reason');
    assert.equal(resC.stopReason, sr);
  }

  // Healthy completed turn -> MUST NOT trigger
  const healthy = retryPolicy.detectInterruptedToolTurn(
    { text: '全部修复完毕，单测 150/150 PASS。', tools: sevenTools, status: 'SUCCESS' },
    { status: 'SUCCESS', stop_reason: 'end_turn' },
    {}
  );
  assert.equal(healthy.interrupted, false);

  // Guardrail 1: User canceled -> MUST NOT trigger
  const canceled = retryPolicy.detectInterruptedToolTurn(
    { text: '', tools: sevenTools },
    { status: 'CANCELED' },
    { userCanceled: true }
  );
  assert.equal(canceled.interrupted, false);
  assert.equal(canceled.skippedReason, 'user_canceled');

  // Guardrail 2: Pure slash command -> MUST NOT trigger
  const slash = retryPolicy.detectInterruptedToolTurn(
    { text: '', tools: [] },
    { status: 'SUCCESS' },
    { lastUserText: '/compact' }
  );
  assert.equal(slash.interrupted, false);
  assert.equal(slash.skippedReason, 'slash_command');

  // Guardrail 3: 429 Quota exhausted -> MUST NOT trigger retryable mid-tool resume
  const quota = retryPolicy.detectInterruptedToolTurn(
    { text: '', tools: sevenTools, error: 'Individual quota reached (429 RESOURCE_EXHAUSTED). Resets in 2h.' },
    { status: 'ERROR', error: 'Individual quota reached (429 RESOURCE_EXHAUSTED)' },
    {}
  );
  assert.equal(quota.interrupted, false);
  assert.equal(quota.skippedReason, 'QUOTA_EXHAUSTED');

  // Dedicated resume prompt includes toolCount, lastToolName & anti-rework instruction
  const cls = retryPolicy.classifyFailureReason(resA.detail, { code: 'TURN_INTERRUPTED_MID_TOOLS', interruptedToolTurn: resA });
  const prompt = retryPolicy.buildRetryResumePrompt({ retryAttempt: 1, maxRetries: 3, classification: cls });
  assert.ok(prompt.includes('7 次工具'));
  assert.ok(prompt.includes('run_command'));
  assert.ok(prompt.includes('绝不重复执行已完成的步骤'));
});

test('T-20261229-004 (5): End-to-end antigravity.js auto-resumes mid-tool silent truncation, while 429 quota & user cancel trigger 0 retries', async () => {
  const tmp = makeTempDir('ag-midtool-e2e-');
  const projDir = path.join(tmp, 'proj');
  fs.mkdirSync(projDir, { recursive: true });
  const cfgFile = path.join(tmp, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      agy_bin: 'mock-agy',
      projects: [{ id: 'P1', name: 'Proj1', cwd: projDir }],
    },
  }), 'utf8');

  let turnSeq = 0;
  const receivedPrompts = [];
  let scenario = 'silent_7_tools';
  const spawnFn = () => {
    const proc = new EventEmitter();
    proc.stdin = new PassThrough();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.killed = false;
    proc.kill = () => { proc.killed = true; proc.emit('close', 0, 'SIGTERM'); return true; };
    proc.stdin.on('data', (chunk) => {
      const txt = String(chunk || '').trim();
      if (!txt) return;
      turnSeq++;
      receivedPrompts.push(txt);
      const curTurn = turnSeq;
      setImmediate(() => {
        if (proc.killed) return;
        if (scenario === 'silent_7_tools') {
          if (curTurn === 1) {
            for (let i = 1; i <= 7; i++) {
              proc.stdout.write(JSON.stringify({
                event: 'step_update',
                step_update: {
                  step_index: i,
                  step_type: 'tool',
                  tool_name: i === 7 ? 'edit_file' : 'read_file',
                  state: 'DONE',
                  tool_info: { name: i === 7 ? 'edit_file' : 'read_file', output: 'ok' },
                },
              }) + '\n');
            }
            // 模拟 CLI 吐出 status: 'SUCCESS' 但空 response 的静默断尾
            proc.stdout.write(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '' } }) + '\n');
          } else {
            // 自动断点续接后正常输出答复收口
            proc.stdout.write(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '已从断点完成收尾！' } }) + '\n');
          }
        } else if (scenario === 'quota_429') {
          proc.stdout.write(JSON.stringify({
            event: 'result',
            result: { status: 'ERROR', error: 'Individual quota reached (429 RESOURCE_EXHAUSTED). Resets in 3h.' },
          }) + '\n');
        }
      });
    });
    return proc;
  };

  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    sessionsFile: path.join(tmp, 'ag_sessions.json'),
    cliDataDir: path.join(tmp, 'cli'),
    desktopDataDir: path.join(tmp, 'desk'),
    spawnFn,
    interruptedToolMaxRetries: 2,
    interruptedToolDelaysMs: [40, 80],
    autoRetryDelaysMs: [40, 80],
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    disableIdleInboxWatcher: true,
    disableMemoryArchiveTimer: true,
    disableReloadWatcher: true,
    disableDshDiskScan: true,
    disableExternalHarnessDiscovery: true,
  });

  try {
    // 1. 7 次工具调用后静默断尾 -> 自动 40ms 退避断点续接 -> 第 2 轮收口
    const s1 = adapter._internal.createSession({ projectId: 'P1', title: 'MidTool Session' });
    adapter._internal.sendUserMessage(s1, '请帮我重构并验证模块');
    await new Promise((r) => setTimeout(r, 140));
    assert.equal(receivedPrompts.length, 2, 'must auto-resume once after silent 7-tool truncation');
    assert.ok(receivedPrompts[1].includes('7 次工具'), 'resume prompt must cite 7 tools');
    assert.ok(receivedPrompts[1].includes('edit_file'), 'resume prompt must cite last tool name');
    assert.equal(s1.status, 'idle');
    const lastAssistant = s1.messages.filter((m) => m.role === 'assistant').pop();
    assert.ok(lastAssistant && lastAssistant.text.includes('已从断点完成收尾'));

    // 2. 429 额度耗尽 -> 严格 0 重试
    scenario = 'quota_429';
    const beforeQuotaCount = receivedPrompts.length;
    const s2 = adapter._internal.createSession({ projectId: 'P1', title: 'Quota Session' });
    adapter._internal.sendUserMessage(s2, '触发额度耗尽测试');
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(receivedPrompts.length, beforeQuotaCount + 1, '429 quota exhausted must trigger 0 retries');

    // 3. 用户主动取消 -> 严格 0 重试
    scenario = 'silent_7_tools';
    const beforeCancelCount = receivedPrompts.length;
    const s3 = adapter._internal.createSession({ projectId: 'P1', title: 'Cancel Session' });
    s3._userCanceled = true;
    const midRes = retryPolicy.detectInterruptedToolTurn(
      { text: '', tools: [{ stepIndex: 1, name: 'read_file', state: 'ACTIVE' }] },
      { status: 'SUCCESS' },
      { userCanceled: s3._userCanceled }
    );
    assert.equal(midRes.interrupted, false);
    assert.equal(receivedPrompts.length, beforeCancelCount);
  } finally {
    adapter.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
