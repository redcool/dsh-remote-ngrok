'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const { createAntigravityAdapter } = require('./antigravity');

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createIsolatedSubprojectHarness(extraOpts) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-subproj-pm-wake-'));
  const studioDir = path.join(tmpDir, 'studio');
  const coreInbox = path.join(studioDir, 'SimpleFileBrain', 'Agent_Inbox');
  const cartDir = path.join(studioDir, 'FeiTuCart');
  const cartInbox = path.join(cartDir, 'SimpleFileBrain', 'Agent_Inbox');
  const cliDir = path.join(tmpDir, 'cli-data');
  const deskDir = path.join(tmpDir, 'desk-data');
  fs.mkdirSync(coreInbox, { recursive: true });
  fs.mkdirSync(cartInbox, { recursive: true });
  fs.mkdirSync(cliDir, { recursive: true });
  fs.mkdirSync(deskDir, { recursive: true });

  fs.writeFileSync(path.join(coreInbox, 'inbox-PM.md'), '# 收件箱 — PM\n\n> 协议说明：见 `./README.md`\n', 'utf8');
  fs.writeFileSync(path.join(coreInbox, 'inbox-PM_Ops.md'), '# 收件箱 — PM_Ops\n\n> 协议说明：见 `./README.md`\n', 'utf8');
  fs.writeFileSync(
    path.join(cartInbox, 'README.md'),
    '# FeiTuCart\n| `PM_Ops_FeiTuCart` | 执行PM | DSH | `inbox-PM_Ops_FeiTuCart.md` | `Agent同步状态-执行PM.md` |\n',
    'utf8'
  );
  fs.writeFileSync(path.join(cartInbox, 'inbox-PM_Ops_FeiTuCart.md'), '# 收件箱 — PM_Ops_FeiTuCart\n', 'utf8');

  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      agy_bin: 'mock-agy',
      inbox_dir: coreInbox,
      projects: [
        { id: 'PM', name: '项目经理', cwd: studioDir },
        { id: 'PM_Ops', name: '执行PM', cwd: studioDir },
        { id: 'ToolsDev', name: '工具开发', cwd: studioDir },
      ],
    },
  }, null, 2), 'utf8');

  const fixedNow = Date.now();
  const wakes = [];
  const spawnFn = (_cmd, _args, _spawnOpts) => {
    const proc = new EventEmitter();
    proc.stdin = new PassThrough();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.killed = false;
    proc.kill = () => { proc.killed = true; proc.emit('close', 0, 'SIGTERM'); return true; };
    proc.stdin.on('data', (chunk) => {
      const txt = String(chunk || '');
      let role = 'OTHER';
      if (txt.includes('【子项目收官请示 · 自动上报顶层 PM】')) role = 'PM';
      else if (txt.includes('【子项目自治槽位停机向上回传')) role = 'PM_Ops';
      wakes.push({ role, chunk: txt });
    });
    return proc;
  };

  const sessionsFile = path.join(tmpDir, 'ag_sessions.json');
  fs.writeFileSync(sessionsFile, JSON.stringify([
    { id: 'ag_pm_top', projectId: 'PM', projectName: '项目经理', cwd: studioDir, title: '_PM_', mode: 'bypass', engine: 'agy', updatedAt: fixedNow, messages: [] },
    { id: 'ag_pm_ops', projectId: 'PM_Ops', projectName: '执行PM', cwd: studioDir, title: '_PM_Ops_', mode: 'bypass', engine: 'agy', updatedAt: fixedNow, messages: [] },
    { id: 'ag_tools_dev', projectId: 'ToolsDev', projectName: '工具开发', cwd: studioDir, title: '_ToolsDev_', mode: 'bypass', engine: 'agy', updatedAt: fixedNow, messages: [] },
  ]), 'utf8');

  const adapter = createAntigravityAdapter(Object.assign({
    configFile: cfgFile,
    sessionsFile,
    cliDataDir: cliDir,
    desktopDataDir: deskDir,
    spawnFn,
    nowFn: () => fixedNow,
    upwardWakeDelayMs: 15,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    disableRestartAutoResumeTimer: true,
    disableMemoryArchiveTimer: true,
    disableReloadWatcher: true,
    disableDshDiskScan: true,
    disableExternalHarnessDiscovery: true,
    disableIdleInboxWatcher: true,
  }, extraOpts || {}));

  return {
    tmpDir,
    studioDir,
    coreInbox,
    cartInbox,
    fixedNow,
    wakes,
    adapter,
    cleanup() {
      adapter.shutdown();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('T-20261231-001 场景 1 & 2：FeiTuCart GOAL_SATISFIED (initiator=PM) 同时落盘 R-UP 给 PM_Ops 与 [P1] P-UP 给顶层 PM 并温和唤醒空闲 PM；同 runId 重复触发严格幂等', async () => {
  const h = createIsolatedSubprojectHarness();
  try {
    const info = {
      status: 'GOAL_SATISFIED',
      runId: 'ad_cart_001',
      initiator: 'PM',
      reviewRoleId: 'PM_Ops_FeiTuCart',
      reason: 'FeiTuCart v0.3.0 全部工单已验收',
      mission: '交付 FeiTuCart v0.3.0 并推送',
      pmSummary: 'FeiTuCart 赛道与 AI 验收 100% PASS，commit abc9999 已推送',
      counters: { round: 4, totalDispatches: 6 },
      stoppedAt: h.fixedNow,
    };

    const r1 = h.adapter._internal.handleSubprojectDriverStop('FeiTuCart', info);
    assert.equal(r1.written, true);
    assert.equal(r1.woken, true);
    assert.equal(r1.receiptId, 'R-UP-FeiTuCart-ad_cart_001');
    assert.ok(r1.pmReport && r1.pmReport.written === true && r1.pmReport.woken === true);
    assert.equal(r1.pmReport.noticeId, 'P-UP-FeiTuCart-ad_cart_001');

    await waitMs(80);

    const pmOpsMd = fs.readFileSync(path.join(h.coreInbox, 'inbox-PM_Ops.md'), 'utf8');
    const pmMd = fs.readFileSync(path.join(h.coreInbox, 'inbox-PM.md'), 'utf8');

    assert.ok(pmOpsMd.includes('### [PENDING] R-UP-FeiTuCart-ad_cart_001 |'), '应向 inbox-PM_Ops.md 写入 R-UP 回执');
    assert.ok(pmMd.includes('### [PENDING] P-UP-FeiTuCart-ad_cart_001 |'), '应向核心 inbox-PM.md 写入 P-UP 请示');
    const pmBlock = pmMd.slice(pmMd.indexOf('P-UP-FeiTuCart-ad_cart_001'));
    assert.ok(pmBlock.includes('- **priority**: P1'), 'GOAL_SATISFIED 请示应为 P1');
    assert.ok(pmBlock.includes('FeiTuCart/SimpleFileBrain/Agent_Inbox/board.md'), '应附子项目 board.md 路径');
    assert.ok(pmBlock.includes('4/6'), '应包含轮次/派单统计');
    assert.ok(pmBlock.includes('FeiTuCart 赛道与 AI 验收 100% PASS'), '应包含项目 PM 总结');

    const pmWakes1 = h.wakes.filter((w) => w.role === 'PM');
    const pmOpsWakes1 = h.wakes.filter((w) => w.role === 'PM_Ops');
    assert.equal(pmWakes1.length, 1, '应温和唤醒空闲顶层 PM 1 次');
    assert.equal(pmOpsWakes1.length, 1, '应异步唤醒空闲中台 PM_Ops 1 次');
    assert.ok(pmWakes1[0].chunk.includes('P-UP-FeiTuCart-ad_cart_001'));
    assert.ok(h.adapter._internal.idleInboxWatcher.getStatus().wokenIds['core:pm:P-UP-FeiTuCart-ad_cart_001'], '应登记统一 wokenIds 幂等键');

    // 场景 2：同 runId 重复触发严格幂等（不重复写入，不二次唤醒，即使 PM 与 PM_Ops 均已回归 idle）
    h.adapter._internal.sessions.get('ag_pm_top').status = 'idle';
    h.adapter._internal.sessions.get('ag_pm_ops').status = 'idle';
    const r2 = h.adapter._internal.handleSubprojectDriverStop('FeiTuCart', info);
    assert.equal(r2.written, false);
    assert.equal(r2.alreadyExists, true);
    assert.equal(r2.woken, false);
    assert.equal(r2.pmReport.written, false);
    assert.equal(r2.pmReport.alreadyExists, true);
    assert.equal(r2.pmReport.woken, false);

    await waitMs(80);

    const pmMdAfter = fs.readFileSync(path.join(h.coreInbox, 'inbox-PM.md'), 'utf8');
    const pmOpsMdAfter = fs.readFileSync(path.join(h.coreInbox, 'inbox-PM_Ops.md'), 'utf8');
    assert.equal((pmMdAfter.match(/### \[PENDING\] P-UP-FeiTuCart-ad_cart_001 \|/g) || []).length, 1, 'inbox-PM.md 严禁重复写入同 runId');
    assert.equal((pmOpsMdAfter.match(/### \[PENDING\] R-UP-FeiTuCart-ad_cart_001 \|/g) || []).length, 1, 'inbox-PM_Ops.md 严禁重复写入同 runId');
    assert.equal(h.wakes.filter((w) => w.role === 'PM').length, 1, '同 runId 严禁二次唤醒 PM');
    assert.equal(h.wakes.filter((w) => w.role === 'PM_Ops').length, 1, '同 runId 严禁二次唤醒 PM_Ops');
  } finally {
    h.cleanup();
  }
});

test('T-20261231-001 场景 3：子项目 FUSE_TRIPPED 异常停机即使 initiator 非 PM 且其他槽位仍在 RUNNING，仍落盘 [P0] P-UP 必唤醒空闲 PM；绝不打断 running PM', async () => {
  const h = createIsolatedSubprojectHarness();
  try {
    // 让中台 core 槽实际派发 1 条 [DISPATCHED] 工单进入 RUNNING，验证非 PM 发起的正常 GOAL_SATISFIED 不会过早打扰 PM，而异常停机 FUSE_TRIPPED 必报 P0 唤醒 PM
    fs.writeFileSync(
      path.join(h.coreInbox, 'inbox-ToolsDev.md'),
      [
        '# 收件箱 — ToolsDev',
        '',
        '### [DISPATCHED] T-CORE-RUN-1 | 中台运行中占位任务',
        '- **from**: PM',
        '- **to**: ToolsDev',
        '- **priority**: P1',
        '- **detail**: keep core slot running',
      ].join('\n') + '\n',
      'utf8'
    );
    const coreDriver = h.adapter._internal.autoDriver;
    coreDriver.start({ initiator: 'PM_Ops', mode: 'day', ticketIds: ['T-CORE-RUN-1'], mission: '中台其他任务在跑' });
    assert.equal(coreDriver.getStatus().state.status, 'RUNNING');

    const rSkip = h.adapter._internal.handleSubprojectDriverStop('FeiTuCart', {
      status: 'GOAL_SATISFIED',
      runId: 'ad_cart_nonpm_busy',
      initiator: 'PM_Ops_FeiTuCart',
      reviewRoleId: 'PM_Ops_FeiTuCart',
      reason: '子项目局部自检完成',
      stoppedAt: h.fixedNow,
    });
    assert.equal(rSkip.pmReport.written, false);
    assert.equal(rSkip.pmReport.skipped, 'trigger-not-met');

    // 异常停机 FUSE_TRIPPED（即使 initiator !== 'PM' 且 core 仍在 RUNNING）-> 必写 P0 并唤醒空闲 PM！
    const rFuse = h.adapter._internal.handleSubprojectDriverStop('FeiTuCart', {
      status: 'FUSE_TRIPPED',
      runId: 'ad_cart_fuse01',
      initiator: 'PM_Ops_FeiTuCart',
      reviewRoleId: 'PM_Ops_FeiTuCart',
      reason: '连续 4 次构建失败触发熔断',
      counters: { round: 5, totalDispatches: 5 },
      stoppedAt: h.fixedNow,
    });
    assert.equal(rFuse.pmReport.written, true);
    assert.equal(rFuse.pmReport.woken, true);
    assert.equal(rFuse.pmReport.noticeId, 'P-UP-FeiTuCart-ad_cart_fuse01');

    await waitMs(80);

    const pmMd = fs.readFileSync(path.join(h.coreInbox, 'inbox-PM.md'), 'utf8');
    assert.equal(pmMd.includes('P-UP-FeiTuCart-ad_cart_nonpm_busy'), false);
    assert.ok(pmMd.includes('### [PENDING] P-UP-FeiTuCart-ad_cart_fuse01 |'), 'FUSE_TRIPPED 必须写入 P-UP 告警至 inbox-PM.md');
    const fuseBlock = pmMd.slice(pmMd.indexOf('P-UP-FeiTuCart-ad_cart_fuse01'));
    assert.ok(fuseBlock.includes('- **priority**: P0'), 'FUSE_TRIPPED 告警必须为 P0');
    assert.equal(h.wakes.filter((w) => w.role === 'PM').length, 1, '空闲 PM 必须被唤醒 1 次');

    // 此时 PM 处于 running 忙碌态：再来一条 REDLINE_STOP 仅落盘 P0、绝不打断正在 running 的 PM
    const pmSess = h.adapter._internal.sessions.get('ag_pm_top');
    assert.equal(pmSess.status, 'running');
    const rRedline = h.adapter._internal.handleSubprojectDriverStop('FeiTuCart', {
      status: 'REDLINE_STOP',
      runId: 'ad_cart_redline01',
      initiator: 'PM_Ops_FeiTuCart',
      reviewRoleId: 'PM_Ops_FeiTuCart',
      reason: '越权红线停机',
      stoppedAt: h.fixedNow,
    });
    assert.equal(rRedline.pmReport.written, true);
    await waitMs(80);

    const pmMd2 = fs.readFileSync(path.join(h.coreInbox, 'inbox-PM.md'), 'utf8');
    assert.ok(pmMd2.includes('### [PENDING] P-UP-FeiTuCart-ad_cart_redline01 |'));
    assert.equal(h.wakes.filter((w) => w.role === 'PM').length, 1, 'running 态 PM 绝不得被强行打断二次唤醒');

    // 停掉 core 槽使全工作室所有槽位均停机空闲 -> 非 PM 发起的 GOAL_SATISFIED 也必须落盘 P1 并温和唤醒空闲 PM
    coreDriver.emergencyStop('core done');
    pmSess.status = 'idle';
    const rAllIdle = h.adapter._internal.handleSubprojectDriverStop('FeiTuCart', {
      status: 'GOAL_SATISFIED',
      runId: 'ad_cart_allidle01',
      initiator: 'PM_Ops_FeiTuCart',
      reviewRoleId: 'PM_Ops_FeiTuCart',
      reason: '全工作室最后活跃槽位完工',
      stoppedAt: h.fixedNow,
    });
    assert.equal(rAllIdle.pmReport.written, true);
    assert.equal(rAllIdle.pmReport.woken, true);
    await waitMs(80);

    const pmMd3 = fs.readFileSync(path.join(h.coreInbox, 'inbox-PM.md'), 'utf8');
    assert.ok(pmMd3.includes('### [PENDING] P-UP-FeiTuCart-ad_cart_allidle01 |'));
    assert.equal(h.wakes.filter((w) => w.role === 'PM').length, 2, '全槽空闲停机必须温和唤醒空闲 PM');
  } finally {
    h.cleanup();
  }
});

test('T-20261231-001 场景 4：buildUpwardWakePrompt 已彻底移除「绝不直接强行唤醒顶层 PM」旧禁令，并准确指引 P-UP 协同机制', () => {
  const h = createIsolatedSubprojectHarness();
  try {
    const prompt = h.adapter._internal.buildUpwardWakePrompt('FeiTuCart', 'R-UP-FeiTuCart-ad_cart99', {
      status: 'GOAL_SATISFIED',
      runId: 'ad_cart99',
      reason: '版本验收通过',
      pmSummary: '全部通过',
    });
    assert.equal(prompt.includes('绝不直接强行唤醒顶层'), false, '必须彻底移除旧禁令文案');
    assert.equal(prompt.includes('打扰人类对话'), false, '必须移除阻止唤醒 PM 的旧文案');
    assert.ok(prompt.includes('P-UP-FeiTuCart-ad_cart99'), '应明确提示平台已自动落盘 P-UP-<prj>-<runId> 通知顶层 PM');
    assert.ok(prompt.includes('[PENDING] [P1]'), '应指引发现待人类确认或跨项目阻断时向 inbox-PM.md 补写 [PENDING] [P1]');
  } finally {
    h.cleanup();
  }
});
