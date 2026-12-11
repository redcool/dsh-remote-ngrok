'use strict';
// agy-account.test.cjs — 决策 #51（dsh-remote v0.0.6.4）专项单测（全脱敏 mock，绝不含真实个人邮箱/凭据）：
//   1. agy login --status / usage --json / OAuth URL 解析与敏感脱敏；
//   2. GET /ag/api/account/status 60s 缓存 + ?refresh=1 强制刷新 + 未登录/CLI 不可用/超时优雅降级（零 500）；
//   3. POST /ag/api/account/login/{start,code,cancel} & /logout 全状态机（防并发 409、防注入 400、stdin 写码、超时回收、shutdown 清理）；
//   4. 前端 antigravity.html / antigravity.css / antigravity-client.js ES5 兼容与无真实邮箱硬编码校验；
//   5. auto-driver.js + retry-policy.js 429/RESOURCE_EXHAUSTED/Individual quota reached 第 1 次立即熔断秒停（0 无效重试）+ 保留重置倒计时 + FlowLogs [中台·熔断]。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { EventEmitter } = require('node:events');

const {
  createAgyAccountService,
  parseLoginStatusOutput,
  parseUsageJsonOutput,
  extractOAuthUrlFromText,
  redactSensitiveText,
} = require('./agy-account');
const { createAntigravityAdapter } = require('./antigravity');
const retryPolicy = require('./retry-policy');
const { createAutoDriver } = require('./auto-driver');
const { createFlowLogger } = require('./flow-logger');

const MOCK_USAGE_JSON = JSON.stringify({
  status: 'SUCCESS',
  command: {
    name: 'usage',
    data: {
      description: 'Models share weekly and 5-hour limits.',
      groups: [
        {
          name: 'Gemini Models',
          description: 'Gemini 4 Neon, Gemini 4 Carbon',
          buckets: [
            {
              id: 'gemini-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 0.724,
              reset_time: '2026-12-18T08:00:00Z',
            },
            {
              id: 'gemini-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remaining_fraction: 0.123,
              reset_time: '2026-12-11T21:00:00Z',
            },
          ],
        },
        {
          name: 'Claude and GPT models',
          description: 'Claude Opus, Sonnet',
          buckets: [
            { id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 1 },
            { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.95 },
          ],
        },
      ],
    },
  },
});

function createFakeOAuthChild(onCodeWritten) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.killed = false;
  proc.stdin = {
    destroyed: false,
    write(chunk) {
      if (onCodeWritten) onCodeWritten(String(chunk), proc);
    },
    end() {
      this.destroyed = true;
    },
  };
  proc.kill = () => {
    if (!proc.killed) {
      proc.killed = true;
      proc.emit('close', 1);
    }
  };
  return proc;
}

test('1. 解析器单测：agy login --status / usage --json / OAuth URL 提取与日志脱敏', () => {
  const s1 = parseLoginStatusOutput('Signed in as dev-mock@example.com (Google OAuth).\n', '', 0);
  assert.equal(s1.signedIn, true);
  assert.equal(s1.email, 'dev-mock@example.com');
  assert.equal(s1.provider, 'Google OAuth');

  const s2 = parseLoginStatusOutput('Not signed in.\n', '', 1);
  assert.equal(s2.signedIn, false);
  assert.equal(s2.email, '');

  const u = parseUsageJsonOutput(MOCK_USAGE_JSON);
  assert.equal(u.available, true);
  assert.equal(u.groups.length, 2);
  assert.equal(u.gemini.fiveHour.percent, 12);
  assert.equal(u.gemini.weekly.percent, 72);
  assert.equal(u.gemini.fiveHour.resetTime, '2026-12-11T21:00:00Z');
  assert.equal(u.thirdParty.weekly.percent, 100);
  assert.equal(u.thirdParty.fiveHour.percent, 95);

  const url = extractOAuthUrlFromText('Open this link:\nhttps://accounts.google.com/o/oauth2/v2/auth?client_id=abc&scope=openid\nPaste code:');
  assert.equal(url, 'https://accounts.google.com/o/oauth2/v2/auth?client_id=abc&scope=openid');

  const redacted = redactSensitiveText('Signed in as secret.user@example.org with code=XYZ123');
  assert.equal(redacted.includes('secret.user@example.org'), false);
  assert.equal(redacted.includes('XYZ123'), false);
});

test('2. 账号状态 60s 缓存 + ?refresh=1 强制刷新 + 未登录/CLI 不可用优雅降级（零 500）', async () => {
  let fakeNow = Date.parse('2026-12-11T16:00:00Z');
  let callCount = 0;
  let signedIn = true;
  let missingCli = false;

  const svc = createAgyAccountService({
    nowFn: () => fakeNow,
    cacheTtlMs: 60000,
    execFileFn: (_bin, args, _opts, cb) => {
      callCount++;
      if (missingCli) {
        const err = new Error('spawn agy ENOENT');
        err.code = 'ENOENT';
        cb(err, '', '');
        return;
      }
      if (args[0] === 'login' && args[1] === '--status') {
        if (signedIn) cb(null, 'Signed in as mock-user@example.com (Google OAuth).\n', '');
        else cb(Object.assign(new Error('not signed in'), { code: 1 }), '', 'Not signed in');
        return;
      }
      if (args[0] === 'usage') {
        cb(null, MOCK_USAGE_JSON, '');
        return;
      }
      cb(null, '', '');
    },
  });

  // 首次请求调用 status + usage（2 次）
  const r1 = await svc.getStatus({ refresh: false });
  assert.equal(r1.ok, true);
  assert.equal(r1.signedIn, true);
  assert.equal(r1.email, 'mock-user@example.com');
  assert.equal(r1.cached, false);
  assert.equal(r1.gemini.fiveHour.percent, 12);
  assert.equal(callCount, 2);

  // 30 秒内命中 60s 缓存，不再起子进程
  fakeNow += 30000;
  const r2 = await svc.getStatus({ refresh: false });
  assert.equal(r2.cached, true);
  assert.equal(callCount, 2);

  // ?refresh=1 强制刷新
  const r3 = await svc.getStatus({ refresh: true });
  assert.equal(r3.cached, false);
  assert.equal(callCount, 4);

  // 未登录态优雅降级
  signedIn = false;
  const r4 = await svc.getStatus({ refresh: true });
  assert.equal(r4.ok, true);
  assert.equal(r4.signedIn, false);
  assert.equal(r4.usageAvailable, false);

  // CLI 不可用 ENOENT 优雅降级（不抛错、不返回 500）
  missingCli = true;
  const r5 = await svc.getStatus({ refresh: true });
  assert.equal(r5.ok, true);
  assert.equal(r5.cliAvailable, false);
  svc.shutdown();
});

test('3. HTTP 路由全状态机：OAuth URL 提取 -> 防并发 409 -> 非法授权码 400 -> 提交成功刷新 -> 取消/超时/退出与 shutdown 清理', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-acct-http-'));
  const studioDir = path.join(tmpDir, 'Studio');
  const coreInbox = path.join(studioDir, 'SimpleFileBrain', 'Agent_Inbox');
  const cfgFile = path.join(tmpDir, 'config.json');
  fs.mkdirSync(coreInbox, { recursive: true });
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      default_cwd: studioDir,
      inbox_dir: coreInbox,
      workspaces: [{ id: 'Studio', name: 'Studio', cwd: studioDir }],
      projects: [],
    },
  }), 'utf8');

  let currentEmail = '';
  let receivedCodes = [];
  let spawnedChildren = [];

  const adapter = createAntigravityAdapter({
    agyBin: 'mock-agy',
    configFile: cfgFile,
    sessionsFile: path.join(tmpDir, 'sessions.json'),
    cliDataDir: path.join(tmpDir, 'cli'),
    desktopDataDir: path.join(tmpDir, 'desk'),
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    deferAutoDriverFirstTick: true,
    disableIdleInboxWatcher: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
    accountLoginTimeoutMs: 5000,
    accountExecFileFn: (_bin, args, _opts, cb) => {
      if (args[0] === 'login' && args[1] === '--status') {
        if (currentEmail) cb(null, `Signed in as ${currentEmail} (Google OAuth).\n`, '');
        else cb(Object.assign(new Error('not signed in'), { code: 1 }), '', 'Not signed in');
        return;
      }
      if (args[0] === 'usage') {
        cb(null, MOCK_USAGE_JSON, '');
        return;
      }
      if (args[0] === 'logout') {
        currentEmail = '';
        cb(null, 'Signed out.\n', '');
        return;
      }
      cb(null, '', '');
    },
    accountSpawnFn: (_bin, args) => {
      assert.deepEqual(args, ['login', '--no-browser']);
      const child = createFakeOAuthChild((chunk, proc) => {
        const clean = chunk.trim();
        receivedCodes.push(clean);
        if (clean === 'VALID_AUTH_CODE_999') {
          currentEmail = 'switched-mock@example.com';
          setTimeout(() => proc.emit('close', 0), 15);
        } else {
          setTimeout(() => {
            proc.stderr.emit('data', 'Invalid authorization code');
            proc.emit('close', 1);
          }, 15);
        }
      });
      spawnedChildren.push(child);
      setTimeout(() => {
        child.stdout.emit('data', 'Visit https://accounts.google.com/o/oauth2/auth?mock=1 and paste code:\n');
      }, 15);
      return child;
    },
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
    const base = `http://127.0.0.1:${server.address().port}`;

    // 1. 初始未登录
    const st0 = await (await fetch(`${base}/ag/api/account/status`)).json();
    assert.equal(st0.signedIn, false);

    // 2. 启动无浏览器 OAuth 登录
    const startRes = await fetch(`${base}/ag/api/account/login/start`, { method: 'POST' });
    assert.equal(startRes.status, 200);
    const startJson = await startRes.json();
    assert.equal(startJson.ok, true);
    assert.ok(startJson.loginSessionId);
    assert.equal(startJson.authUrl, 'https://accounts.google.com/o/oauth2/auth?mock=1');

    // 3. 单例防并发：第二次立即 start 返回 409
    const dupRes = await fetch(`${base}/ag/api/account/login/start`, { method: 'POST' });
    assert.equal(dupRes.status, 409);
    assert.equal((await dupRes.json()).error, 'login_in_progress');

    // 4. 空码与换行注入拦截（400）
    const badCodeRes = await fetch(`${base}/ag/api/account/login/code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loginSessionId: startJson.loginSessionId, code: 'abc\nevil' }),
    });
    assert.equal(badCodeRes.status, 400);

    // 5. 提交正确授权码 -> 写 stdin 并返回最新已登录状态与额度
    const okCodeRes = await fetch(`${base}/ag/api/account/login/code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ loginSessionId: startJson.loginSessionId, code: '  VALID_AUTH_CODE_999  ' }),
    });
    assert.equal(okCodeRes.status, 200);
    const okCodeJson = await okCodeRes.json();
    assert.equal(okCodeJson.ok, true);
    assert.equal(okCodeJson.status.signedIn, true);
    assert.equal(okCodeJson.status.email, 'switched-mock@example.com');
    assert.equal(okCodeJson.status.gemini.fiveHour.percent, 12);
    assert.deepEqual(receivedCodes, ['VALID_AUTH_CODE_999']);

    // 6. 退出登录
    const logoutRes = await fetch(`${base}/ag/api/account/logout`, { method: 'POST' });
    assert.equal(logoutRes.status, 200);
    const logoutJson = await logoutRes.json();
    assert.equal(logoutJson.ok, true);
    assert.equal(logoutJson.status.signedIn, false);

    // 7. 发起新登录后取消 + 再发起后由 shutdown() 自动清理子进程
    const start2 = await (await fetch(`${base}/ag/api/account/login/start`, { method: 'POST' })).json();
    assert.equal(start2.ok, true);
    const cancelRes = await (await fetch(`${base}/ag/api/account/login/cancel`, { method: 'POST' })).json();
    assert.equal(cancelRes.canceled, true);
    assert.equal(spawnedChildren[1].killed, true);

    const start3 = await (await fetch(`${base}/ag/api/account/login/start`, { method: 'POST' })).json();
    assert.equal(start3.ok, true);
    adapter.shutdown();
    assert.equal(spawnedChildren[2].killed, true, 'shutdown() 必须清理在途登录子进程');
  } finally {
    adapter.shutdown();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('4. 前端静态契约：左下角账号卡片/弹窗 DOM 完整、新增脚本严格 ES5 兼容且零真实个人邮箱硬编码', () => {
  const html = fs.readFileSync(path.join(__dirname, 'antigravity.html'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, 'web', 'antigravity.css'), 'utf8');
  const clientJs = fs.readFileSync(path.join(__dirname, 'web', 'antigravity-client.js'), 'utf8');

  for (const id of ['drawerAccount', 'acctCardBtn', 'acctBar5h', 'acctBarWk', 'acctCollapsedPct', 'accountMask', 'btnStartOAuth', 'acctOAuthBox', 'acctOAuthCode', 'btnSubmitOAuthCode', 'acctLogoutConfirm']) {
    assert.ok(html.includes('id="' + id + '"'), 'HTML missing #' + id);
  }
  assert.ok(css.includes('.drawer.collapsed .acct-collapsed-pct'), 'CSS missing collapsed account badge rule');

  // 确认整份 clientJs 语法合法，且新增的账号段严格 ES5（无 const/let/=>/模板字符串/可选链）
  assert.doesNotThrow(() => new Function(clientJs));
  const sectionIdx = clientJs.indexOf('左下角 Gemini 账号信息');
  assert.ok(sectionIdx > 0);
  const addedSection = clientJs.slice(sectionIdx);
  assert.equal(/\b(?:const|let)\s+/.test(addedSection), false, '新增前端脚本不得使用 const/let（须兼容 iOS 16.4 ES5）');
  assert.equal(/=>/.test(addedSection), false, '新增前端脚本不得使用箭头函数');
  assert.equal(/`/.test(addedSection), false, '新增前端脚本不得使用模板字符串');
  assert.equal(/\?\./.test(addedSection), false, '新增前端脚本不得使用可选链 ?.');

  // 确认新增与改动源码不含真实 gmail/qq 个人邮箱硬编码
  for (const fileText of [html, css, clientJs, fs.readFileSync(path.join(__dirname, 'agy-account.js'), 'utf8')]) {
    assert.equal(/[A-Za-z0-9._%+-]+@(?:gmail|qq|163|outlook|hotmail|icloud)\.com/i.test(fileText), false);
  }
});

test('5. auto-driver + retry-policy 429 额度耗尽第 1 次立即熔断秒停（0 无效重试）+ 保留重置倒计时 + FlowLogs [中台·熔断]', async () => {
  // a. 分类器精准区分「额度耗尽不可重试」vs「瞬态限流可重试」
  const c1 = retryPolicy.classifyFailureReason('API Error 429 RESOURCE_EXHAUSTED: Individual quota reached. Resets in 4h 32m.');
  assert.equal(c1.code, 'QUOTA_EXHAUSTED');
  assert.equal(c1.retryable, false);
  assert.ok(c1.resetHint.includes('4h 32m'));

  const c2 = retryPolicy.classifyFailureReason('Error: quota exceeded for Gemini model, resets in 18 minutes');
  assert.equal(c2.code, 'QUOTA_EXHAUSTED');
  assert.equal(c2.retryable, false);

  const c3 = retryPolicy.classifyFailureReason('HTTP 429 Too Many Requests: rate limit exceeded, try again later');
  assert.equal(c3.code, 'RATE_LIMIT');
  assert.equal(c3.retryable, true);

  // b. auto-driver 端到端验证：1 次 429 额度耗尽立刻 FUSE_TRIPPED，0 次重试！
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-quota-fuse-'));
  try {
    const inboxDir = path.join(tmpDir, 'SimpleFileBrain', 'Agent_Inbox');
    fs.mkdirSync(inboxDir, { recursive: true });
    fs.writeFileSync(path.join(inboxDir, 'inbox-ToolsDev.md'), [
      '# 收件箱 — ToolsDev',
      '',
      '### [DISPATCHED] T-20261211-901 | 额度熔断验证单',
      '- **from**: PM', '- **to**: ToolsDev', '- **priority**: P0',
      '- **created**: 2026-12-11 16:00', '- **detail**: quota fuse test',
    ].join('\n') + '\n', 'utf8');
    fs.writeFileSync(path.join(inboxDir, 'inbox-PM_Ops.md'), '# 收件箱 — PM_Ops\n', 'utf8');

    let fakeNow = new Date(2026, 11, 11, 16, 10, 0).getTime();
    const flowLogger = createFlowLogger({ studioDir: tmpDir, nowFn: () => fakeNow });
    const sessions = new Map();
    let dispatchCount = 0;
    let stopPayload = null;

    const drv = createAutoDriver({
      logFile: path.join(tmpDir, 'tmp', 'ad.jsonl'),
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
      hasRoleSession: () => true,
      dispatchRolePrompt: ({ roleId }) => {
        dispatchCount++;
        const sid = 'sess_' + roleId + '_' + dispatchCount;
        const s = { id: sid, status: 'running', lastTurnError: '' };
        sessions.set(sid, s);
        return { sessionId: sid, cwd: tmpDir, session: s };
      },
      getSessionById: (sid) => sessions.get(sid) || null,
      onStop: (info) => { stopPayload = info; },
    });

    drv.start({
      initiator: 'PM',
      reviewRoleId: 'PM_Ops',
      ticketIds: ['T-20261211-901'],
      maxRetriesPerTicket: 4,
    });
    drv.tick();
    assert.equal(dispatchCount, 1);

    // 第 1 次即返回 429 Individual quota reached
    fakeNow += 5000;
    const s1 = sessions.get('sess_ToolsDev_1');
    s1.status = 'error';
    s1.lastTurnError = 'API Error 429 RESOURCE_EXHAUSTED: Individual quota reached. Resets in 4h 12m.';
    drv.tick();

    const finalState = drv.getStatus().state;
    assert.equal(finalState.status, 'FUSE_TRIPPED', '429 额度耗尽必须第 1 次立即 FUSE_TRIPPED');
    assert.equal(dispatchCount, 1, '必须严格 0 次无效重试');
    assert.ok(finalState.stopReason.includes('Resets in 4h 12m'), '停机原因必须保留重置倒计时');
    assert.ok(stopPayload && stopPayload.status === 'FUSE_TRIPPED', '必须触发 onStop 供 Step 6C 上报');

    await new Promise((r) => setTimeout(r, 70));
    const flowLog = path.join(tmpDir, 'SimpleFileBrain', 'ProjectManager', 'FlowLogs', '流程日志-2026-12-11.md');
    assert.equal(fs.existsSync(flowLog), true);
    const flowText = fs.readFileSync(flowLog, 'utf8');
    assert.ok(flowText.includes('[中台·熔断]') && flowText.includes('T-20261211-901'), 'FlowLogs 应写入 [中台·熔断]');
    assert.ok(flowText.includes('[中台·停机]') && flowText.includes('FUSE_TRIPPED'), 'FlowLogs 应写入 [中台·停机]');
    drv.shutdown();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
