'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { createAntigravityAdapter } = require('./antigravity');
const harnessesMod = require('./harnesses');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeReqRes(method, urlPath, bodyObj) {
  const req = new EventEmitter();
  req.method = method;
  req.url = urlPath;
  req.headers = {};
  req.socket = { remoteAddress: '127.0.0.1', setTimeout() {} };

  let statusCode = 0;
  let headers = {};
  const chunks = [];
  let resolveEnd;
  const done = new Promise((r) => { resolveEnd = r; });
  const res = {
    writeHead(code, h) {
      statusCode = code;
      headers = Object.assign({}, h || {});
    },
    write(chunk) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
    },
    end(chunk) {
      if (chunk !== undefined) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
      }
      resolveEnd({
        status: statusCode,
        headers,
        text: Buffer.concat(chunks).toString('utf8'),
        json() {
          return JSON.parse(Buffer.concat(chunks).toString('utf8'));
        },
      });
    },
  };

  setImmediate(() => {
    if (bodyObj !== undefined) {
      req.emit('data', Buffer.from(JSON.stringify(bodyObj), 'utf8'));
    }
    req.emit('end');
  });

  return { req, res, done };
}

async function callApi(adapter, method, urlPath, bodyObj) {
  const { req, res, done } = makeFakeReqRes(method, urlPath, bodyObj);
  const handled = await adapter.handleRequest(req, res);
  assert.equal(handled, true, 'expected adapter to handle ' + method + ' ' + urlPath);
  return await done;
}

function createMockAgyProcess(replyText, convId, capturedInputs) {
  const proc = new EventEmitter();
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.killed = false;
  proc.kill = () => {
    proc.killed = true;
    proc.emit('close', 0, 'SIGTERM');
  };
  let buf = '';
  proc.stdin.on('data', (c) => {
    buf += c.toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const obj = JSON.parse(line);
      const content = obj && obj.message ? String(obj.message.content || '') : '';
      capturedInputs.push({ engine: 'agy', content });
      setImmediate(() => {
        proc.stdout.write(JSON.stringify({
          event: 'init',
          conversation_id: convId,
          init: { cwd: process.cwd(), model: 'gemini-neon', permission_mode: 'bypass', tools: [] },
        }) + '\n');
        proc.stdout.write(JSON.stringify({
          event: 'result',
          result: { conversation_id: convId, status: 'SUCCESS', response: replyText },
        }) + '\n');
      });
    }
  });
  return proc;
}

function createMockCodexProcess(replyText, threadId, capturedInputs, capturedArgs) {
  const proc = new EventEmitter();
  proc.stdin = new PassThrough();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.killed = false;
  proc.kill = () => {
    proc.killed = true;
    proc.emit('close', 0, 'SIGTERM');
  };
  let stdinText = '';
  proc.stdin.on('data', (c) => { stdinText += c.toString('utf8'); });
  proc.stdin.on('end', () => {
    capturedInputs.push({ engine: 'codex', content: stdinText, args: capturedArgs });
    setImmediate(() => {
      proc.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: threadId }) + '\n');
      proc.stdout.write(JSON.stringify({
        type: 'item.completed',
        item: { id: 'msg_1', type: 'agent_message', text: replyText },
      }) + '\n');
      proc.stdout.write(JSON.stringify({
        type: 'turn.completed',
        usage: { input_tokens: 42, output_tokens: 18 },
      }) + '\n');
      proc.stdout.end();
      proc.emit('close', 0, null);
    });
  });
  return proc;
}

test('harnesses module: normalizeHarnessId, non-secret codex config summary & handoff summary', () => {
  assert.equal(harnessesMod.normalizeHarnessId('AGY'), 'agy');
  assert.equal(harnessesMod.normalizeHarnessId('deepseek'), 'dsh');
  assert.equal(harnessesMod.normalizeHarnessId('openai-codex'), 'codex');
  assert.equal(harnessesMod.normalizeHarnessId('unknown', ''), '');

  const tmp = makeTempDir('codex-cfg-');
  try {
    fs.writeFileSync(path.join(tmp, 'config.toml'), [
      'model = "gpt-5.4"',
      'model_provider = "custom-proxy"',
      'api_key = "SHOULD_NEVER_BE_READ"',
      '[profiles.other]',
      'model = "ignored-section-model"',
    ].join('\n'), 'utf8');
    const summary = harnessesMod.readCodexConfigSummary(tmp);
    assert.equal(summary.model, 'gpt-5.4');
    assert.equal(summary.provider, 'custom-proxy');
    assert.equal('api_key' in summary, false);

    const handoff = harnessesMod.buildHarnessHandoffSummary({
      cwd: 'H:\\demo',
      messages: [
        { role: 'system', text: 'sys' },
        { role: 'user', text: '帮我检查物理模块' },
        { role: 'assistant', text: '已确认物理模块碰撞框偏移了 2px。' },
      ],
    }, 'agy', 'codex');
    assert.match(handoff, /Antigravity \(AGY\)/);
    assert.match(handoff, /OpenAI Codex/);
    assert.match(handoff, /帮我检查物理模块/);
    assert.match(handoff, /碰撞框偏移/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Multi-Harness API: default harness isolation, per-engine models & mid-session handoff bounce (AGY -> Codex -> AGY)', async () => {
  const tmp = makeTempDir('multi-harness-');
  const projDir = path.join(tmp, 'demo-proj');
  const codexHome = path.join(tmp, 'codex-home');
  fs.mkdirSync(projDir, { recursive: true });
  fs.mkdirSync(codexHome, { recursive: true });
  fs.writeFileSync(path.join(codexHome, 'config.toml'), 'model = "gpt-5.4"\n', 'utf8');

  const cfgPath = path.join(tmp, 'config.json');
  const origCfg = {
    proxy_user: 'keep-me',
    antigravity: {
      default_mode: 'bypass',
      projects: [{ id: 'demo', name: 'DemoProj', cwd: projDir }],
    },
  };
  fs.writeFileSync(cfgPath, JSON.stringify(origCfg, null, 2), 'utf8');

  const capturedInputs = [];
  const agyConvId = '11111111-1111-4111-8111-111111111111';
  const codexThreadId = '22222222-2222-4222-8222-222222222222';
  const prefsFile = path.join(tmp, 'exp-3201', 'harness_prefs.json');

  const adapter = createAntigravityAdapter({
    configFile: cfgPath,
    sessionsFile: path.join(tmp, 'exp-3201', 'ag_sessions.json'),
    harnessPrefsFile: prefsFile,
    codexHome,
    experimentMode: true,
    experimentLabel: 'Multi-Harness 实验服 :3201',
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    disableIdleInboxWatcher: true,
    disableMemoryArchiveTimer: true,
    disableReloadWatcher: true,
    disableDshDiskScan: true,
    execFileFn: (bin, args, _opts, cb) => {
      if (Array.isArray(args) && args.includes('--version')) return cb(null, '0.9.9\n', '');
      if (Array.isArray(args) && args.includes('models')) return cb(null, 'gemini-neon  Gemini 4 Neon\n', '');
      return cb(null, '', '');
    },
    spawnFn: () => createMockAgyProcess('AGY 收到并处理完毕。', agyConvId, capturedInputs),
    codexSpawnFn: (_cmd, args) => createMockCodexProcess('Codex 已接力完成检查。', codexThreadId, capturedInputs, args),
    dshWebClient: {
      readToken: () => 'fake-dsh-token',
      listSessions: async () => [],
      startDshWebTurn: () => {
        const h = new EventEmitter();
        h.kill = () => {};
        return h;
      },
      cancelSession: async () => {},
    },
  });

  try {
    // 1. /ag/api/harnesses & /ag/api/status report all 3 harnesses + experimentMode
    const hRes = await callApi(adapter, 'GET', '/ag/api/harnesses');
    assert.equal(hRes.status, 200);
    const hBody = hRes.json();
    assert.equal(hBody.experimentMode, true);
    assert.equal(hBody.experimentLabel, 'Multi-Harness 实验服 :3201');
    assert.equal(hBody.defaultHarness, 'agy');
    assert.deepEqual(hBody.harnesses.map((x) => x.id), ['agy', 'dsh', 'codex', 'openai-compat', 'openai-responses', 'anthropic']);
    const directApiIds = new Set(['openai-compat', 'openai-responses', 'anthropic']);
    assert.equal(hBody.harnesses.filter((x) => !directApiIds.has(x.id)).every((x) => x.available === true), true);

    // 2. Setting default harness in experiment mode persists to isolated harnessPrefsFile and NEVER mutates config.json
    const defRes = await callApi(adapter, 'POST', '/ag/api/harnesses/default', { engine: 'codex' });
    assert.equal(defRes.status, 200);
    assert.equal(defRes.json().defaultHarness, 'codex');
    assert.equal(fs.existsSync(prefsFile), true);
    const cfgDisk = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    assert.equal(cfgDisk.default_harness, undefined);

    // 3. Per-engine models endpoint
    const codexModels = (await callApi(adapter, 'GET', '/ag/api/models?engine=codex')).json();
    assert.equal(codexModels.engine, 'codex');
    assert.equal(codexModels.defaultModel, 'gpt-5.4');
    assert.ok(codexModels.models.some((m) => m.id === 'gpt-5.4'));

    // 4. Create session explicitly on AGY (overrides defaultHarness=codex)
    const createRes = await callApi(adapter, 'POST', '/ag/api/sessions', {
      projectId: 'demo',
      title: '跨引擎实验对话',
      engine: 'agy',
      mode: 'bypass',
    });
    assert.equal(createRes.status, 201);
    const sess = createRes.json().session;
    assert.equal(sess.engine, 'agy');

    // 5. Turn 1 on AGY
    const m1 = await callApi(adapter, 'POST', '/ag/api/sessions/' + sess.id + '/message', { content: '第一轮请 AGY 分析目录结构' });
    assert.equal(m1.status, 200);
    await new Promise((r) => setTimeout(r, 80));

    // 6. Switch mid-session AGY -> Codex
    const sw1 = await callApi(adapter, 'POST', '/ag/api/sessions/' + sess.id + '/harness', { engine: 'codex' });
    assert.equal(sw1.status, 200);
    const sw1Body = sw1.json();
    assert.equal(sw1Body.changed, true);
    assert.equal(sw1Body.session.engine, 'codex');
    assert.equal(sw1Body.session.conversationId, '');
    assert.equal(sw1Body.session.harnessThreads.agy, agyConvId);
    assert.match(sw1Body.message.text, /AGY → ⚡ Codex/);

    // 7. Turn 2 on Codex should silently receive AGY handoff context while keeping user bubble clean
    const m2 = await callApi(adapter, 'POST', '/ag/api/sessions/' + sess.id + '/message', { content: '第二轮请 Codex 继续补单测' });
    assert.equal(m2.status, 200);
    assert.equal(m2.json().message.text, '第二轮请 Codex 继续补单测');
    await new Promise((r) => setTimeout(r, 80));

    const codexTurnInput = capturedInputs.find((x) => x.engine === 'codex');
    assert.ok(codexTurnInput, 'expected codex turn to run');
    assert.match(codexTurnInput.content, /跨引擎接力上下文/);
    assert.match(codexTurnInput.content, /第一轮请 AGY 分析目录结构/);
    assert.match(codexTurnInput.content, /第二轮请 Codex 继续补单测/);

    // 8. Switch back Codex -> AGY restores original AGY conversationId thread!
    const sw2 = await callApi(adapter, 'POST', '/ag/api/sessions/' + sess.id + '/harness', { engine: 'agy' });
    assert.equal(sw2.status, 200);
    const sw2Body = sw2.json();
    assert.equal(sw2Body.session.engine, 'agy');
    assert.equal(sw2Body.session.conversationId, agyConvId);
    assert.equal(sw2Body.session.harnessThreads.codex, codexThreadId);
    assert.match(sw2Body.message.text, /已恢复该引擎原线程/);
  } finally {
    adapter.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Web AG Multi-Harness UI gates: HTML < 350 lines and client ES5-clean', () => {
  const html = fs.readFileSync(path.join(__dirname, 'antigravity.html'), 'utf8');
  const htmlLines = html.split(/\r?\n/).length;
  assert.ok(htmlLines < 350, 'antigravity.html must stay < 350 lines, got ' + htmlLines);
  assert.match(html, /id="btnHarnessPicker"/);

  const clientJs = fs.readFileSync(path.join(__dirname, 'web', 'antigravity-client.js'), 'utf8');
  const clientModDir = path.join(__dirname, 'web', 'client');
  const modFiles = fs.readdirSync(clientModDir).filter((f) => f.endsWith('.js')).sort();
  const allClientParts = [clientJs].concat(modFiles.map((f) => fs.readFileSync(path.join(clientModDir, f), 'utf8')));
  const allClientSrc = allClientParts.join('\n');
  assert.match(allClientSrc, /switchActiveSessionHarness/);
  assert.match(allClientSrc, /openNewSessionModal/);
  assert.match(allClientSrc, /renderExperimentBanner/);
  assert.match(allClientSrc, /切换 DSH 模型/);
  assert.match(allClientSrc, /syncFilesPanelOnSessionChange/);
  assert.match(allClientSrc, /loadedWorkspaceKey/);
  // Strict ES5 check: no const/let/arrow declarations in client JS or modular subfiles
  assert.equal(/^\s*(?:const|let)\s+/m.test(clientJs), false, 'antigravity-client.js must remain strict ES5');
  for (const modFile of modFiles) {
    const modSrc = fs.readFileSync(path.join(clientModDir, modFile), 'utf8');
    assert.equal(/^\s*(?:const|let)\s+/m.test(modSrc), false, modFile + ' must remain strict ES5');
    assert.equal(/=>/.test(modSrc), false, modFile + ' must not contain arrow functions');
    new Function(modSrc);
    assert.ok(html.includes('/ag/assets/client/' + modFile), 'antigravity.html must load ' + modFile);
  }

  const hubHtml = fs.readFileSync(path.join(__dirname, 'templates', 'hub.html'), 'utf8');
  assert.match(hubHtml, /id="adTargetModel"/);
  const serverJs = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  assert.match(serverJs, /SESSION_COOKIE_NAME/);
  assert.match(serverJs, /dsh_session_/);
});

test('DSH modelCatalog + auto-driver target model & roleModels dispatch override', async () => {
  const { createAutoDriver } = require('./auto-driver');
  const tmp = makeTempDir('ad-model-');
  const inboxDir = path.join(tmp, 'SimpleFileBrain', 'Agent_Inbox');
  fs.mkdirSync(inboxDir, { recursive: true });
  fs.writeFileSync(path.join(inboxDir, 'inbox-ToolsDev.md'), [
    '# 收件箱 — ToolsDev',
    '',
    '### [DISPATCHED] T-20261219-901 | 验证目标模型派发',
    '- **from**: PM',
    '- **to**: ToolsDev',
    '- **priority**: P0',
    '- **created**: 2026-12-19 12:00',
    '- **detail**: 测试 auto-driver model 参数透传',
    '- **reply**: （待处理）',
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(inboxDir, 'inbox-PM_Ops.md'), '# 收件箱 — PM_Ops\n', 'utf8');

  const dispatched = [];
  const fakeSessions = new Map();
  const driver = createAutoDriver({
    getInboxDir: () => inboxDir,
    getProjects: () => [{ id: 'ToolsDev', name: 'ToolsDev', cwd: tmp }],
    hasRoleSession: () => true,
    dispatchRolePrompt: ({ roleId, prompt, ticketId, model, effort }) => {
      dispatched.push({ roleId, ticketId, model, effort });
      const sid = 'sess_' + dispatched.length;
      fakeSessions.set(sid, { id: sid, status: 'running', messages: [] });
      return { sessionId: sid, cwd: tmp };
    },
    getSessionById: (sid) => fakeSessions.get(sid) || null,
    cancelSession: () => {},
    rootDir: tmp,
    disableTimer: true,
    disableCommandWatcher: true,
    deferFirstTick: true,
  });

  try {
    const started = driver.start({
      initiator: 'PM',
      mission: '验证目标模型指定',
      mode: 'night',
      model: 'gemini-neon',
      effort: 'high',
      roleModels: 'ToolsDev=litellm-funplus::dashscope/deepseek-v4.1-flash-1214',
    });
    assert.equal(started.state.targetModel, 'gemini-neon');
    assert.equal(started.state.targetEffort, 'high');
    assert.equal(started.state.roleModels.ToolsDev, 'litellm-funplus::dashscope/deepseek-v4.1-flash-1214');

    driver.tick();
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0].roleId, 'ToolsDev');
    assert.equal(dispatched[0].model, 'litellm-funplus::dashscope/deepseek-v4.1-flash-1214');
    assert.equal(dispatched[0].effort, 'high');

    // Finish ToolsDev ticket -> review role should receive global fallback targetModel 'gemini-neon'
    fs.writeFileSync(path.join(inboxDir, 'inbox-ToolsDev.md'), [
      '# 收件箱 — ToolsDev',
      '',
      '### [DONE] T-20261219-901 | 验证目标模型派发',
      '- **from**: PM',
      '- **to**: ToolsDev',
      '- **priority**: P0',
      '- **created**: 2026-12-19 12:00',
      '- **detail**: 测试 auto-driver model 参数透传',
      '- **reply**: 已完成',
    ].join('\n'), 'utf8');
    fakeSessions.get('sess_1').status = 'idle';
    driver.tick();
    assert.equal(dispatched.length, 2);
    assert.equal(dispatched[1].model, 'gemini-neon');
    assert.equal(dispatched[1].effort, 'high');

    // Enqueued run also preserves model/effort/roleModels
    const enq = driver.enqueueOrStart({
      initiator: 'PM',
      mission: '第二波任务',
      model: 'gpt-6-astra',
      effort: 'medium',
    });
    assert.equal(enq.queued, true);
    const qList = driver.listQueue().pendingRuns;
    assert.equal(qList.length, 1);
    assert.equal(qList[0].model, 'gpt-6-astra');
    assert.equal(qList[0].effort, 'medium');
  } finally {
    driver.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // Verify DSH modelCatalog flattening via harnessRegistry
  const reg = harnessesMod.createHarnessRegistry({
    shouldUseDshWebRpc: () => true,
    canLaunchDsh: () => true,
    getDshModelCatalog: async () => ({
      default: { provider: 'litellm-funplus', model: 'dashscope/deepseek-v4.1-flash-1214' },
      groups: [
        {
          id: 'litellm-funplus',
          name: 'LiteLLM FunPlus',
          models: [{ id: 'dashscope/deepseek-v4.1-flash-1214', name: 'DeepSeek v4.1 Flash', reasoning: { efforts: [{ id: 'medium' }] } }],
        },
      ],
    }),
  });
  const dshModels = await reg.listModelsForHarness('dsh', true);
  assert.equal(dshModels.engine, 'dsh');
  assert.equal(dshModels.defaultModel, 'litellm-funplus::dashscope/deepseek-v4.1-flash-1214');
  assert.equal(dshModels.models.length, 1);
  assert.equal(dshModels.models[0].id, 'litellm-funplus::dashscope/deepseek-v4.1-flash-1214');
  assert.equal(dshModels.models[0].group, 'LiteLLM FunPlus');
});

test('dsh-web-client: permissionMode sync via commands/execute & streaming continues after input-required approval', async () => {
  const dshWebClientMod = require('./dsh-web-client');
  const rpcLog = [];
  let waitCalls = 0;

  const client = dshWebClientMod.createDshWebClient({
    dshTarget: 'http://127.0.0.1:3080',
    dshToken: 'test-token',
    waitSliceMs: 120,
    fetchFn: async (url, init) => {
      const u = String(url);
      if (u.includes('/?token=')) {
        return {
          status: 302,
          ok: true,
          headers: { get: (k) => (k.toLowerCase() === 'set-cookie' ? 'dsh_auth=ok; Path=/' : '') },
          text: async () => '',
        };
      }
      const m = /\/api\/(.+)$/.exec(u);
      const method = m ? m[1] : '';
      const rawBody = init && init.body ? JSON.parse(init.body) : {};
      const body = (rawBody && rawBody.payload && rawBody.payload.args) ? rawBody.payload.args : rawBody;
      rpcLog.push({ method, body });

      let value = {};
      if (method === 'session/state') {
        value = { cursor: 1, running: false, queue: [] };
      } else if (method === 'commands/execute') {
        value = { result: { kind: 'ok' } };
      } else if (method === 'session/prompt') {
        value = { accepted: true };
      } else if (method === 'session/wait') {
        waitCalls++;
        if (waitCalls === 1) {
          value = { reason: 'input-required', state: { cursor: 2, running: true, pendingInput: ['approval'], queue: [] } };
        } else {
          value = { reason: 'idle', state: { cursor: 4, running: false, pendingInput: [], queue: [] } };
        }
      } else if (method === 'session/events') {
        if (waitCalls === 1) {
          value = {
            cursor: 2,
            records: [
              { event: { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '正在请求执行命令...' }] } } } },
            ],
          };
        } else {
          value = {
            cursor: 4,
            records: [
              { event: { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '正在请求执行命令...' }] } } } },
              { event: { seq: 3, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '授权通过，任务已全部完成！' }] } } } },
              { event: { seq: 4, type: 'turn/end', data: { reason: { kind: 'completed' } } } },
            ],
          };
        }
      }
      return {
        status: 200,
        ok: true,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify({ result: { ok: true, value } }),
      };
    },
  });

  assert.equal(client.mapAgModeToDshPermissionPreset('bypass'), 'danger-full-access');
  assert.equal(client.mapAgModeToDshPermissionPreset('plan'), 'read-only');
  assert.equal(client.mapAgModeToDshPermissionPreset('auto'), 'workspace-write');

  const events = [];
  const inputStates = [];
  await new Promise((resolve, reject) => {
    const h = client.startDshWebTurn({
      sessionId: 'session-12345678',
      cwd: process.cwd(),
      prompt: '请执行检查',
      permissionMode: 'bypass',
      onInputRequired: (info) => inputStates.push(Boolean(info && info.active)),
      onAgEvent: (ev) => events.push(ev),
    });
    h.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error('unexpected close code ' + code));
    });
  });

  const permCall = rpcLog.find((x) => x.method === 'commands/execute');
  assert.ok(permCall, 'expected commands/execute to sync permission preset');
  assert.equal(permCall.body.line, '/permission danger-full-access');
  assert.equal(permCall.body.agentId, 'session-12345678');

  // Verify input-required toggled true -> false WITHOUT aborting turn, and final reply arrived!
  assert.deepEqual(inputStates, [true, false]);
  const resEv = events.find((e) => e && e.event === 'result');
  assert.ok(resEv, 'expected final result event');
  assert.equal(resEv.result.status, 'SUCCESS');
  assert.match(resEv.result.response, /授权通过，任务已全部完成/);
});

test('external harness discovery: DSH workspaces (excluding archived) + Codex projects & rollout history replay', () => {
  const discovery = require('./harnesses/discovery');
  const tmp = makeTempDir('ext-disc-');
  const projA = path.join(tmp, 'ProjA');
  const projB = path.join(tmp, 'ProjB');
  fs.mkdirSync(projA, { recursive: true });
  fs.mkdirSync(projB, { recursive: true });

  // Fake DSH home
  const dshHome = path.join(tmp, 'dsh-home');
  fs.mkdirSync(path.join(dshHome, 'storages'), { recursive: true });
  fs.writeFileSync(path.join(dshHome, 'storages', 'workspace.json'), JSON.stringify({
    global: { archivedSessionIds: ['session-archived01'] },
    tables: {
      workspaces: {
        ws_1: { cwd: projA, sessionIds: ['session-active0001', 'session-archived01'] },
      },
    },
  }), 'utf8');

  // Fake Codex home
  const codexHome = path.join(tmp, 'codex-home');
  const sessDir = path.join(codexHome, 'sessions', '2026', '12', '19');
  fs.mkdirSync(sessDir, { recursive: true });
  const tid = '33333333-3333-4333-8333-333333333333';
  fs.writeFileSync(path.join(codexHome, '.codex-global-state.json'), JSON.stringify({
    'local-projects': {
      p1: { id: 'p1', name: 'MyCodexProject', rootPaths: [projB], updatedAt: 1790000000000 },
    },
    'thread-project-assignments': {
      [tid]: { projectKind: 'local', projectId: 'p1' },
    },
  }), 'utf8');
  fs.writeFileSync(path.join(codexHome, 'session_index.jsonl'), JSON.stringify({
    id: tid,
    thread_name: 'Refactor Codex Pipeline',
    updated_at: '2026-12-19T08:00:00Z',
  }) + '\n', 'utf8');
  fs.writeFileSync(path.join(sessDir, 'rollout-2026-12-19-' + tid + '.jsonl'), [
    JSON.stringify({ type: 'session_meta', payload: { id: tid, cwd: projB } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions skipped' }] } }),
    JSON.stringify({ type: 'event_msg', timestamp: '2026-12-19T08:00:01Z', payload: { type: 'user_message', message: '帮我重构管线' } }),
    JSON.stringify({ type: 'event_msg', timestamp: '2026-12-19T08:00:05Z', payload: { type: 'agent_message', message: '已完成管线重构并跑通单测。' } }),
  ].join('\n') + '\n', 'utf8');

  try {
    const liveMap = new Map([['session-active0001', { running: true, title: 'Live DSH Session', updatedAt: 1790000005000 }]]);
    const groups = discovery.discoverExternalHarnessGroups({ dshHome, codexHome, disableDshDiskScan: true }, liveMap);
    assert.equal(groups.length, 2);
    const dshGrp = groups.find((g) => g.id === 'dsh');
    assert.equal(dshGrp.projectCount, 1);
    assert.equal(dshGrp.projects[0].sessions.length, 1); // archived excluded
    assert.equal(dshGrp.projects[0].sessions[0].title, 'Live DSH Session');
    assert.equal(dshGrp.projects[0].sessions[0].running, true);

    const codexGrp = groups.find((g) => g.id === 'codex');
    assert.equal(codexGrp.projectCount, 1);
    assert.equal(codexGrp.projects[0].name, 'MyCodexProject');
    assert.equal(codexGrp.projects[0].sessions[0].conversationId, tid);
    assert.equal(codexGrp.projects[0].sessions[0].title, 'Refactor Codex Pipeline');

    const hist = discovery.loadCodexSessionHistory({ codexHome }, tid, 20);
    assert.equal(hist.length, 2);
    assert.equal(hist[0].role, 'user');
    assert.equal(hist[0].text, '帮我重构管线');
    assert.equal(hist[1].role, 'assistant');
    assert.match(hist[1].text, /已完成管线重构/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('win-hidden-spawn: wraps worker CLI into FT_HiddenWorkers and preserves stdio/exitCode on Windows', async () => {
  const winHiddenSpawn = require('./win-hidden-spawn');
  const cp = require('node:child_process');
  if (process.platform !== 'win32') return;

  const statusOn = winHiddenSpawn.getHiddenDesktopStatus({ hiddenWorkerDesktop: true }, {});
  assert.equal(statusOn.launcherReady, true);
  assert.equal(statusOn.enabled, true);
  assert.equal(statusOn.desktopName, 'FT_HiddenWorkers');

  const wrapped = winHiddenSpawn.wrapHiddenDesktopCommand(process.execPath, ['-v'], { hiddenWorkerDesktop: true }, {});
  assert.equal(wrapped.wrapped, true);
  assert.equal(wrapped.args[0], 'FT_HiddenWorkers');
  assert.equal(wrapped.args[1], process.execPath);
  assert.equal(wrapped.args[2], '-v');

  const unwrapped = winHiddenSpawn.wrapHiddenDesktopCommand(process.execPath, ['-v'], { hiddenWorkerDesktop: false }, {});
  assert.equal(unwrapped.wrapped, false);
  assert.equal(unwrapped.command, process.execPath);

  // Live pipe + exit code test through real win-hidden-exec.exe
  const out = await new Promise((resolve, reject) => {
    const child = cp.spawn(
      wrapped.command,
      [
        'FT_HiddenWorkers',
        process.execPath,
        '-e',
        'process.stdin.setEncoding("utf8");let s="";process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>{process.stdout.write("HID:"+s.trim());process.exit(0);});',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
    );
    let buf = '';
    child.stdout.on('data', (c) => { buf += c.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, buf }));
    child.stdin.end('ping-hidden\n');
  });
  assert.equal(out.code, 0);
  assert.equal(out.buf, 'HID:ping-hidden');
});

test('large transcript_full.jsonl streaming extraction & auto-heal of persisted <truncated N bytes> messages', async () => {
  const agMod = require('./antigravity');
  const tmp = makeTempDir('trunc-heal-');
  const cliDataDir = path.join(tmp, 'cli-data');
  const desktopDataDir = path.join(tmp, 'desktop-data');
  const projDir = path.join(tmp, 'proj');
  const convId = '44444444-4444-4444-8444-444444444444';
  const logsDir = path.join(cliDataDir, 'brain', convId, '.system_generated', 'logs');
  const convDbDir = path.join(cliDataDir, 'conversations');
  fs.mkdirSync(logsDir, { recursive: true });
  fs.mkdirSync(convDbDir, { recursive: true });
  fs.mkdirSync(projDir, { recursive: true });
  fs.writeFileSync(path.join(convDbDir, convId + '.db'), 'db', 'utf8');

  const fullReply = '这是完整恢复后的核心答复内容：' + '段落详细说明。'.repeat(400);
  const compactLines = [
    JSON.stringify({
      type: 'USER_INPUT',
      source: 'USER_EXPLICIT',
      step_index: 1,
      created_at: '2026-12-20T07:00:00Z',
      content: '<USER_REQUEST>\n请汇报完整方案\n</USER_REQUEST>',
    }),
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      step_index: 2,
      created_at: '2026-12-20T07:00:05Z',
      status: 'DONE',
      truncated_fields: ['content'],
      content: '前面一丁点…\n<truncated 2653 bytes>',
    }),
  ];
  const fullLines = [
    compactLines[0],
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      step_index: 2,
      created_at: '2026-12-20T07:00:05Z',
      status: 'DONE',
      content: fullReply,
    }),
  ];
  fs.writeFileSync(path.join(logsDir, 'transcript.jsonl'), compactLines.join('\n') + '\n', 'utf8');
  fs.writeFileSync(path.join(logsDir, 'transcript_full.jsonl'), fullLines.join('\r\n') + '\r\n', 'utf8');

  // Direct unit check on streaming extractor
  const needed = agMod.collectTruncatedContentLineIndices(compactLines.join('\n'));
  assert.deepEqual(Array.from(needed), [1]);
  const extracted = agMod.extractLinesByIndexFromFile(path.join(logsDir, 'transcript_full.jsonl'), needed);
  assert.equal(extracted.size, 1);
  assert.equal(JSON.parse(extracted.get(1)).content, fullReply);

  // Persisted ag_sessions.json containing old <truncated 2653 bytes> must auto-heal on session GET
  const sessionsFile = path.join(tmp, 'ag_sessions.json');
  fs.writeFileSync(sessionsFile, JSON.stringify([{
    id: 'ag_healtest',
    projectId: 'proj',
    projectName: 'Proj',
    cwd: projDir,
    conversationId: convId,
    engine: 'agy',
    originSource: 'cli',
    title: 'HealTest',
    mode: 'bypass',
    status: 'idle',
    createdAt: Date.now() - 10000,
    updatedAt: Date.now() - 5000,
    messages: [
      { id: 'hist_u_1', role: 'user', text: '请汇报完整方案', ts: Date.parse('2026-12-20T07:00:00Z') },
      { id: 'hist_a_2', role: 'assistant', text: '前面一丁点…\n<truncated 2653 bytes>', status: 'SUCCESS', ts: Date.parse('2026-12-20T07:00:05Z') },
    ],
  }]), 'utf8');

  const cfgPath = path.join(tmp, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    antigravity: { projects: [{ id: 'proj', name: 'Proj', cwd: projDir }] },
  }), 'utf8');

  const adapter = createAntigravityAdapter({
    configFile: cfgPath,
    sessionsFile,
    cliDataDir,
    desktopDataDir,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    disableIdleInboxWatcher: true,
    disableMemoryArchiveTimer: true,
    disableReloadWatcher: true,
    disableDshDiskScan: true,
    disableExternalHarnessDiscovery: true,
  });

  try {
    const res = await callApi(adapter, 'GET', '/ag/api/sessions/ag_healtest');
    assert.equal(res.status, 200);
    const msgs = res.json().session.messages;
    const assistant = msgs.find((m) => m.role === 'assistant');
    assert.ok(assistant, 'expected assistant message');
    assert.equal(assistant.text.includes('<truncated '), false, 'truncated placeholder should be healed');
    assert.equal(assistant.text, fullReply);
  } finally {
    adapter.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Edge TTS module & HTTP API: Markdown cleaning, rate/voice validation, MP3 synthesis + LRU cache', async () => {
  const ttsMod = require('./tts');
  const cleaned = ttsMod.cleanMarkdownForSpeech([
    '---',
    'title: demo',
    '---',
    '### 第一章 **废土**',
    '> 参考 [设计文档](https://example.com/a) 与 `config.json`',
    '```js',
    'console.log(123);',
    '```',
    '| 列A | 列B |',
    '|---|---|',
    '| 甲 | 乙 |',
  ].join('\n'));
  assert.match(cleaned, /第一章 废土/);
  assert.match(cleaned, /参考 设计文档 与 config\.json/);
  assert.match(cleaned, /甲，乙/);
  assert.equal(cleaned.includes('https://'), false);
  assert.equal(cleaned.includes('###'), false);
  assert.equal(ttsMod.normalizeRate(1.25), '+25%');
  assert.equal(ttsMod.normalizeRate('0.8x'), '-20%');
  assert.equal(ttsMod.normalizeVoice('bad voice; rm -rf'), ttsMod.DEFAULT_VOICE);

  let spawnCount = 0;
  const fakeMp3 = Buffer.from([0xff, 0xf3, 0x64, 0xc4, 0x01, 0x02, 0x03, 0x04]);
  const ttsService = ttsMod.createTtsService({
    pythonBin: 'fake-python',
    execFileSyncFn: () => '',
    spawnFn: () => {
      spawnCount++;
      const proc = new EventEmitter();
      proc.stdin = new PassThrough();
      proc.stdout = new PassThrough();
      proc.stderr = new PassThrough();
      proc.kill = () => {};
      proc.stdin.on('end', () => {
        setImmediate(() => {
          proc.stdout.end(fakeMp3);
          proc.emit('close', 0);
        });
      });
      proc.stdin.resume();
      return proc;
    },
  });

  const tmp = makeTempDir('tts-api-');
  const projDir = path.join(tmp, 'proj');
  fs.mkdirSync(projDir, { recursive: true });
  const cfgPath = path.join(tmp, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({ antigravity: { projects: [{ id: 'p', name: 'P', cwd: projDir }] } }), 'utf8');
  const adapter = createAntigravityAdapter({
    configFile: cfgPath,
    disablePersistence: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    disableIdleInboxWatcher: true,
    disableMemoryArchiveTimer: true,
    disableReloadWatcher: true,
    disableDshDiskScan: true,
    disableExternalHarnessDiscovery: true,
    ttsService,
  });

  try {
    const vRes = await callApi(adapter, 'GET', '/ag/api/tts/voices');
    assert.equal(vRes.status, 200);
    const vJson = vRes.json();
    assert.equal(vJson.available, true);
    assert.ok(vJson.voices.some((v) => v.id === 'zh-CN-YunjianNeural'));

    const s1 = await callApi(adapter, 'POST', '/ag/api/tts/speak', {
      text: '## 测试标题\n这是**朗读**正文。',
      voice: 'zh-CN-YunjianNeural',
      rate: 1.2,
    });
    assert.equal(s1.status, 200);
    assert.equal(s1.headers['Content-Type'], 'audio/mpeg');
    assert.equal(s1.headers['X-TTS-Cached'], '0');
    assert.equal(spawnCount, 1);

    // Same text/voice/rate hits in-memory LRU cache without spawning Python again
    const s2 = await callApi(adapter, 'POST', '/ag/api/tts/speak', {
      text: '## 测试标题\n这是**朗读**正文。',
      voice: 'zh-CN-YunjianNeural',
      rate: 1.2,
    });
    assert.equal(s2.status, 200);
    assert.equal(s2.headers['X-TTS-Cached'], '1');
    assert.equal(spawnCount, 1);
  } finally {
    adapter.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Hidden-desktop isolation covers fs-explorer git, memory-archive, and flash-catcher tool', async () => {
  const fsExplorer = require('./fs-explorer');
  const memoryArchive = require('./memory-archive');
  const repoRoot = path.resolve(__dirname, '..');

  // 1. fs-explorer gitStatus works via win-hidden-exec.exe on real repo (deterministic temp git repo)
  const tmpGit = makeTempDir('fs-git-wrap-');
  try {
    const cp = require('child_process');
    cp.execFileSync('git', ['init'], { cwd: tmpGit, stdio: 'ignore', windowsHide: true });
    fs.writeFileSync(path.join(tmpGit, '中文笔记.md'), '# hello\n', 'utf8');
    const gitRes = await fsExplorer.getWorkspaceGitChangesAsync(tmpGit, true);
    assert.equal(gitRes.ok, true);
    assert.equal(gitRes.isGitRepo, true);
    assert.equal(gitRes.totalChanged, 1);
    assert.equal(gitRes.repos[0].files[0].relPath, '中文笔记.md');
  } finally {
    fs.rmSync(tmpGit, { recursive: true, force: true });
  }

  // 2. memory-archive forwards script spawns through wrapCommandFn
  const tmp = makeTempDir('mem-wrap-');
  const scriptFile = path.join(tmp, 'dummy-archive.mjs');
  fs.writeFileSync(scriptFile, 'console.log("ok");\n', 'utf8');
  const invoked = [];
  const archiver = memoryArchive.createMemoryArchiver({
    studioDir: tmp,
    archiveScriptPath: scriptFile,
    disablePersistence: true,
    disableTimer: true,
    wrapCommandFn: (cmd, args) => ({ command: 'win-hidden-exec.exe', args: ['FT_HiddenWorkers', cmd].concat(args) }),
    execFileFn: (cmd, args, opts, cb) => {
      invoked.push({ cmd, args });
      cb(null, 'archived ok\n', '');
    },
  });
  try {
    await archiver.runArchive({ date: '2026-12-21', dryRun: true, reason: 'unit-test' });
    assert.equal(invoked.length, 1);
    assert.equal(invoked[0].cmd, 'win-hidden-exec.exe');
    assert.equal(invoked[0].args[0], 'FT_HiddenWorkers');
    assert.equal(invoked[0].args[1], process.execPath);
  } finally {
    archiver.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // 3. Flash catcher diagnostic files exist
  assert.equal(fs.existsSync(path.join(repoRoot, 'tools', 'catch-cmd-flash.ps1')), true);
  assert.equal(fs.existsSync(path.join(repoRoot, 'tools', '抓捕CMD闪窗.bat')), true);
});

test('T-20261205-020: /ag/api/roles/spawn-missing idempotently creates missing DSH & AG idle shells + /hub UI contract', async () => {
  const tmp = makeTempDir('spawn-missing-');
  const coreInbox = path.join(tmp, 'SimpleFileBrain', 'Agent_Inbox');
  const cartInbox = path.join(tmp, 'FeiTuCart', 'SimpleFileBrain', 'Agent_Inbox');
  fs.mkdirSync(coreInbox, { recursive: true });
  fs.mkdirSync(cartInbox, { recursive: true });
  fs.writeFileSync(path.join(coreInbox, 'README.md'), [
    '| 角色 ID | 名称 | 平台 | 收件箱 | 同步档案 |',
    '| --- | --- | --- | --- | --- |',
    '| `PM` | 项目经理 | Antigravity | `inbox-PM.md` | `Agent同步状态-项目经理.md` |',
    '| `ToolsDev` | 工具开发 | Antigravity | `inbox-ToolsDev.md` | `Agent同步状态-工具开发.md` |',
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(cartInbox, 'README.md'), [
    '| 角色 ID | 名称 | 平台 | 收件箱 | 同步档案 |',
    '| --- | --- | --- | --- | --- |',
    '| `PM_Ops_FeiTuCart` | 废土狂飙·执行PM | DSH | `inbox-PM_Ops_FeiTuCart.md` | `Agent同步状态-执行PM.md` |',
    '| `Dev_FeiTuCart` | 废土狂飙·研发 | DSH | `inbox-Dev_FeiTuCart.md` | `Agent同步状态-研发.md` |',
  ].join('\n'), 'utf8');

  const cfgPath = path.join(tmp, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    antigravity: {
      inbox_dir: coreInbox,
      workspaces: [{ id: 'studio', name: 'Studio', cwd: tmp }],
      projects: [{ id: 'PM', name: '项目经理', cwd: tmp }, { id: 'ToolsDev', name: '工具开发', cwd: tmp }],
    },
  }), 'utf8');

  const dshSessions = [{ sessionId: 'dsh_existing_1', cwd: path.join(tmp, 'FeiTuCart'), projections: { values: { title: 'Dev_FeiTuCart', workingDirectory: path.join(tmp, 'FeiTuCart') } } }];
  const dshCreated = [];
  const fakeDshWebClient = {
    isAvailable: async () => true,
    listSessions: async () => dshSessions.slice(),
    createVisibleSession: async ({ cwd, title }) => {
      const created = { sessionId: 'dsh_new_' + (dshCreated.length + 1), workspaceId: 'ws_1', cwd, title };
      dshCreated.push(created);
      dshSessions.push({ sessionId: created.sessionId, title: created.title, workspacePath: cwd });
      return created;
    },
  };

  const adapter = createAntigravityAdapter({
    configFile: cfgPath,
    cliDataDir: path.join(tmp, 'empty-cli'),
    desktopDataDir: path.join(tmp, 'empty-desktop'),
    dshWebClient: fakeDshWebClient,
    disablePersistence: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    disableIdleInboxWatcher: true,
    disableMemoryArchiveTimer: true,
    disableReloadWatcher: true,
    disableDshDiskScan: true,
    disableExternalHarnessDiscovery: true,
  });

  try {
    // 1. GET preview (dryRun) detects 1 existing DSH + 1 missing DSH + 2 missing AG
    const preview = await callApi(adapter, 'GET', '/ag/api/roles/spawn-missing?platform=all');
    assert.equal(preview.status, 200);
    const pj = preview.json();
    assert.equal(pj.ok, true);
    assert.equal(pj.dryRun, true);
    assert.equal(pj.dshWebAvailable, true);
    assert.equal(pj.totalScanned, 4);
    assert.equal(pj.existingCount, 1);
    assert.equal(pj.missingCount, 3);
    assert.equal(dshCreated.length, 0);

    // 2. POST spawns missing DSH via dshWebClient + missing AG via idle shells
    const run1 = await callApi(adapter, 'POST', '/ag/api/roles/spawn-missing', { platform: 'all', dryRun: false });
    assert.equal(run1.status, 200);
    const r1 = run1.json();
    assert.equal(r1.createdCount, 3);
    assert.equal(r1.failedCount, 0);
    assert.equal(dshCreated.length, 1);
    assert.match(dshCreated[0].title, /PM_Ops_FeiTuCart/);

    // 3. Second POST is 100% idempotent (0 new creations)
    const run2 = await callApi(adapter, 'POST', '/ag/api/roles/spawn-missing', { platform: 'all', dryRun: false });
    assert.equal(run2.status, 200);
    const r2 = run2.json();
    assert.equal(r2.missingCount, 0);
    assert.equal(r2.createdCount, 0);
    assert.equal(r2.existingCount, 4);

    // 4. /hub UI & strict ES5 check
    const hubHtml = fs.readFileSync(path.join(__dirname, 'templates', 'hub.html'), 'utf8');
    const hubJs = fs.readFileSync(path.join(__dirname, 'web', 'hub-client.js'), 'utf8');
    assert.match(hubHtml, /id="spawnRunBtn"/);
    assert.match(hubJs, /\/ag\/api\/roles\/spawn-missing/);
    assert.equal(/^\s*(?:const|let)\s+/m.test(hubJs), false, 'hub-client.js must remain strict ES5');
  } finally {
    adapter.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Phase 1+2 audit fixes: single dshSsePollers.clear, zero hardcoded paths, openai-compat SSE, pluggable HarnessDriver & Codex effort', async () => {
  const http = require('http');
  const codexHeadless = require('./codex-headless');

  // 1. P0 regression guard: dshSsePollers.clear() ONLY inside shutdown() & zero H:\Works\dsh-remote hardcoding
  const agSrc = fs.readFileSync(path.join(__dirname, 'antigravity.js'), 'utf8');
  const clearHits = agSrc.match(/dshSsePollers\.clear\(\)/g) || [];
  assert.equal(clearHits.length, 1, 'dshSsePollers.clear() must only exist once in shutdown(), got ' + clearHits.length);
  const adSrc = fs.readFileSync(path.join(__dirname, 'auto-driver.js'), 'utf8');
  assert.equal(adSrc.includes('H:\\\\Works\\\\dsh-remote'), false, 'auto-driver.js must not hardcode H:\\Works\\dsh-remote');
  assert.equal(agSrc.includes('H:\\\\Works\\\\dsh-remote'), false, 'antigravity.js must not hardcode H:\\Works\\dsh-remote');
  const clientDir = path.join(__dirname, 'web', 'client');
  const clientSrc = [
    fs.readFileSync(path.join(__dirname, 'web', 'antigravity-client.js'), 'utf8'),
    ...fs.readdirSync(clientDir).filter((f) => f.endsWith('.js')).sort().map((f) => fs.readFileSync(path.join(clientDir, f), 'utf8')),
  ].join('\n');
  assert.equal(clientSrc.includes('H:\\\\Works\\\\'), false, 'frontend client modules must not hardcode personal paths');
  assert.match(clientSrc, /customModelInput/);
  assert.match(clientSrc, /openai-compat/);

  // 2. Codex reasoning effort argument pass-through
  const codexArgs = codexHeadless.buildCodexExecArgs({ model: 'gpt-5.4', effort: 'high', cwd: __dirname });
  assert.ok(codexArgs.includes('-m') && codexArgs.includes('gpt-5.4'));
  assert.ok(codexArgs.includes('model_reasoning_effort="high"'));

  // 3. OpenAI-Compatible Direct API driver E2E + pluggable custom HarnessDriver E2E
  let capturedAuth = '';
  let capturedModel = '';
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }] }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      capturedAuth = String(req.headers.authorization || '');
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        const body = JSON.parse(raw || '{}');
        capturedModel = body.model;
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '你好，' } }] }) + '\n\n');
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: '直连成功！' } }], usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 } }) + '\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1';
  const tmp = makeTempDir('oai-plugin-');
  const projDir = path.join(tmp, 'proj');
  fs.mkdirSync(projDir, { recursive: true });
  const cfgPath = path.join(tmp, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    antigravity: {
      projects: [{ id: 'p', name: 'P', cwd: projDir }],
      openai_providers: [{
        id: 'ds',
        name: 'DeepSeek Direct',
        base_url: baseUrl,
        api_key: 'sk-secret-do-not-leak',
        default_model: 'deepseek-chat',
      }],
    },
  }), 'utf8');

  const pluginCalls = [];
  const adapter = createAntigravityAdapter({
    configFile: cfgPath,
    cliDataDir: path.join(tmp, 'empty-cli'),
    desktopDataDir: path.join(tmp, 'empty-desktop'),
    disablePersistence: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    disableIdleInboxWatcher: true,
    disableMemoryArchiveTimer: true,
    disableReloadWatcher: true,
    disableDshDiskScan: true,
    disableExternalHarnessDiscovery: true,
    customHarnessDrivers: [{
      id: 'claude-code',
      aliases: ['claude'],
      label: 'Claude Code CLI',
      shortLabel: 'Claude',
      icon: '🟣',
      probe: async () => ({ available: true, mode: 'plugin-cli', detail: 'Claude Code 插件就绪', defaultModel: 'claude-sonnet' }),
      listModels: async () => ({ engine: 'claude-code', models: [{ id: 'claude-sonnet', label: 'Claude Sonnet' }], defaultModel: 'claude-sonnet' }),
      startTurn: ({ prompt, model, onAgEvent }) => {
        pluginCalls.push({ prompt, model });
        const handle = new EventEmitter();
        handle.kill = () => true;
        setImmediate(() => {
          onAgEvent({ event: 'init', conversation_id: 'cc_1', init: { model: model || 'claude-sonnet' } });
          onAgEvent({ event: 'step_update', step_update: { step_index: 1, step_type: 'agent_response', state: 'ACTIVE', text_delta: '来自插件驱动的回复' } });
          onAgEvent({ event: 'result', result: { conversation_id: 'cc_1', status: 'SUCCESS', response: '来自插件驱动的回复' } });
          handle.emit('close', 0);
        });
        return handle;
      },
    }],
  });

  try {
    // Verify /ag/api/harnesses lists openai-compat + custom plugin AND never leaks api_key
    const hRes = await callApi(adapter, 'GET', '/ag/api/harnesses?refresh=1');
    assert.equal(hRes.status, 200);
    const hJson = hRes.json();
    assert.equal(JSON.stringify(hJson).includes('sk-secret-do-not-leak'), false, 'api_key must never leak in /ag/api/harnesses');
    assert.ok(hJson.harnesses.some((h) => h.id === 'openai-compat' && h.available === true));
    assert.ok(hJson.harnesses.some((h) => h.id === 'claude-code' && h.available === true));

    // Verify dynamic /v1/models discovery
    const mRes = await callApi(adapter, 'GET', '/ag/api/models?engine=openai-compat&refresh=1');
    assert.equal(mRes.status, 200);
    const mJson = mRes.json();
    assert.ok(mJson.models.some((m) => m.id === 'ds::deepseek-reasoner'));

    // Run real SSE turn with arbitrary custom model ID on openai-compat
    const created = await callApi(adapter, 'POST', '/ag/api/sessions', {
      projectId: 'p',
      engine: 'openai-compat',
      model: 'ds::custom-model-v9',
    });
    assert.equal(created.status, 201);
    const sid = created.json().session.id;
    const sent = await callApi(adapter, 'POST', '/ag/api/sessions/' + sid + '/message', { content: '测试直连' });
    assert.equal(sent.status, 200);
    await new Promise((r) => setTimeout(r, 120));
    const after = await callApi(adapter, 'GET', '/ag/api/sessions/' + sid);
    const msgs = after.json().session.messages;
    const lastAssist = msgs.filter((m) => m.role === 'assistant').pop();
    assert.equal(lastAssist.status, 'SUCCESS');
    assert.equal(lastAssist.text, '你好，直连成功！');
    assert.equal(lastAssist.usage && lastAssist.usage.total_tokens, 20);
    assert.equal(capturedAuth, 'Bearer sk-secret-do-not-leak');
    assert.equal(capturedModel, 'custom-model-v9');

    // Switch same session mid-flight to custom registered plugin driver 'claude-code'
    const sw = await callApi(adapter, 'POST', '/ag/api/sessions/' + sid + '/harness', { engine: 'claude' });
    assert.equal(sw.status, 200);
    assert.equal(sw.json().session.engine, 'claude-code');
    await callApi(adapter, 'POST', '/ag/api/sessions/' + sid + '/message', { content: '插件接力测试' });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(pluginCalls.length, 1);
    assert.match(pluginCalls[0].prompt, /跨引擎接力上下文/);
    const afterPlugin = await callApi(adapter, 'GET', '/ag/api/sessions/' + sid);
    const pluginAssist = afterPlugin.json().session.messages.filter((m) => m.role === 'assistant').pop();
    assert.equal(pluginAssist.text, '来自插件驱动的回复');
  } finally {
    adapter.shutdown();
    await new Promise((r) => server.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
