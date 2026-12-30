'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { createAntigravityAdapter } = require('./antigravity');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeSpawnRecorder() {
  const calls = [];
  const spawnFn = (command, args, spawnOpts) => {
    const proc = new EventEmitter();
    proc.stdin = new PassThrough();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.killed = false;
    proc.pid = 40000 + calls.length;
    const convId = '11111111-2222-4333-8444-55555555555' + (calls.length % 10);
    proc.kill = () => {
      proc.killed = true;
      proc.emit('close', 0, 'SIGTERM');
      return true;
    };
    proc.stdin.on('end', () => {
      if (!proc.killed) {
        proc.killed = true;
        setImmediate(() => proc.emit('close', 0, null));
      }
    });
    proc.stdin.on('data', (chunk) => {
      const text = String(chunk || '');
      if (text.trim()) {
        setImmediate(() => {
          if (proc.killed) return;
          proc.stdout.write(JSON.stringify({
            event: 'result',
            status: 'DONE',
            conversation_id: convId,
            response: 'ok from mock agy',
          }) + '\n');
        });
      }
    });
    calls.push({ command, args: Array.isArray(args) ? args.slice() : [], cwd: spawnOpts && spawnOpts.cwd, proc });
    return proc;
  };
  return { spawnFn, calls };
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

function buildTestStudio(tmp) {
  const projDir = path.join(tmp, 'studio');
  const inboxDir = path.join(projDir, 'SimpleFileBrain', 'Agent_Inbox');
  fs.mkdirSync(inboxDir, { recursive: true });
  const cfgFile = path.join(tmp, 'config.json');
  const sessionsFile = path.join(tmp, 'ag_sessions.json');
  const cliDir = path.join(tmp, 'cli-data');
  const deskDir = path.join(tmp, 'desk-data');
  fs.mkdirSync(cliDir, { recursive: true });
  fs.mkdirSync(deskDir, { recursive: true });

  const cfg = {
    antigravity: {
      agy_bin: 'mock-agy',
      default_model: 'gemini-helium-medium',
      default_mode: 'bypass',
      inbox_dir: inboxDir,
      projects: [
        {
          id: 'FTEngineMaster',
          name: 'FT 引擎开发大师',
          cwd: projDir,
          default_model: 'gemini-4-carbon-high',
        },
        {
          id: 'FTEngineQA',
          name: 'FT 引擎测试专家',
          cwd: projDir,
          default_model: 'gemini-4-neon-high',
        },
        {
          id: 'ToolsDev',
          name: '工具开发',
          cwd: projDir,
        },
      ],
    },
  };
  fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2), 'utf8');
  return { projDir, inboxDir, cfgFile, sessionsFile, cliDir, deskDir };
}

test('T-20261228-007 (1): Four-tier model priority & cross-session zero leakage on create/reopen', async () => {
  const tmp = makeTempDir('ag-model-prio-');
  const env = buildTestStudio(tmp);
  const { spawnFn } = makeFakeSpawnRecorder();
  const adapter = createAntigravityAdapter({
    configFile: env.cfgFile,
    sessionsFile: env.sessionsFile,
    cliDataDir: env.cliDir,
    desktopDataDir: env.deskDir,
    spawnFn,
    disablePersistence: false,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    disableIdleInboxWatcher: true,
    disableMemoryArchiveTimer: true,
    disableReloadWatcher: true,
    disableDshDiskScan: true,
    disableExternalHarnessDiscovery: true,
  });

  try {
    // 1. Open FTEngineMaster session without explicit model -> inherits role default (gemini-4-carbon-high)
    const convA = 'aaaaaaaa-1111-4111-8111-111111111111';
    const resA = await callApi(adapter, 'POST', '/ag/api/sessions', {
      projectId: 'FTEngineMaster',
      conversationId: convA,
      title: 'Master Session',
    });
    assert.equal(resA.status, 201);
    const sessA = resA.json().session;
    assert.equal(sessA.model, '');
    assert.equal(sessA.effectiveModel, 'gemini-4-carbon-high');
    assert.equal(sessA.modelSource, 'role');
    assert.equal(sessA.roleDefaultModel, 'gemini-4-carbon-high');

    // 2. Switch session A to explicit model claude-opus-5-5-high
    const swA = await callApi(adapter, 'POST', `/ag/api/sessions/${sessA.id}/settings`, {
      model: 'claude-opus-5-5-high',
    });
    assert.equal(swA.status, 200);
    assert.equal(swA.json().effectiveModel, 'claude-opus-5-5-high');
    assert.equal(swA.json().modelSource, 'session');

    // 3. Reopen session A with a stale model param WITHOUT overrideModel:true -> MUST NOT overwrite existing.model!
    const reopenA = await callApi(adapter, 'POST', '/ag/api/sessions', {
      projectId: 'FTEngineMaster',
      conversationId: convA,
      model: 'gemini-4-neon-low',
    });
    assert.equal(reopenA.status, 201);
    assert.equal(reopenA.json().session.id, sessA.id);
    assert.equal(reopenA.json().session.model, 'claude-opus-5-5-high');
    assert.equal(reopenA.json().session.effectiveModel, 'claude-opus-5-5-high');

    // 4. Reopen session A WITH overrideModel:true -> explicitly overrides
    const overrideA = await callApi(adapter, 'POST', '/ag/api/sessions', {
      projectId: 'FTEngineMaster',
      conversationId: convA,
      model: 'gemini-4-carbon-medium',
      overrideModel: true,
    });
    assert.equal(overrideA.status, 201);
    assert.equal(overrideA.json().session.model, 'gemini-4-carbon-medium');

    // 5. Open FTEngineQA session (no model param) -> strictly uses FTEngineQA role default, zero leakage from session A
    const resB = await callApi(adapter, 'POST', '/ag/api/sessions', {
      projectId: 'FTEngineQA',
      title: 'QA Session',
    });
    assert.equal(resB.status, 201);
    const sessB = resB.json().session;
    assert.equal(sessB.model, '');
    assert.equal(sessB.effectiveModel, 'gemini-4-neon-high');
    assert.equal(sessB.modelSource, 'role');

    // 6. Open ToolsDev session (no role default) -> falls back to global default_model (gemini-helium-medium)
    const resC = await callApi(adapter, 'POST', '/ag/api/sessions', {
      projectId: 'ToolsDev',
      title: 'Tools Session',
    });
    assert.equal(resC.status, 201);
    const sessC = resC.json().session;
    assert.equal(sessC.effectiveModel, 'gemini-helium-medium');
    assert.equal(sessC.modelSource, 'global');
  } finally {
    adapter.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('T-20261228-007 (2): /settings releases old agy process, passes --model in buildAgyArgs, and supports saveAsRoleDefault', async () => {
  const tmp = makeTempDir('ag-model-switch-');
  const env = buildTestStudio(tmp);
  const { spawnFn, calls } = makeFakeSpawnRecorder();
  const adapter = createAntigravityAdapter({
    configFile: env.cfgFile,
    sessionsFile: env.sessionsFile,
    cliDataDir: env.cliDir,
    desktopDataDir: env.deskDir,
    spawnFn,
    disablePersistence: false,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    disableIdleInboxWatcher: true,
    disableMemoryArchiveTimer: true,
    disableReloadWatcher: true,
    disableDshDiskScan: true,
    disableExternalHarnessDiscovery: true,
  });

  try {
    const s1 = adapter._internal.createSession({ projectId: 'FTEngineMaster', title: 'Master #1' });
    const s2 = adapter._internal.createSession({ projectId: 'FTEngineMaster', title: 'Master #2 (inherits role)' });

    // First message spawns agy with role default --model gemini-4-carbon-high
    adapter._internal.sendUserMessage(s1, 'hello 1');
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(calls.length, 1);
    const idx1 = calls[0].args.indexOf('--model');
    assert.ok(idx1 >= 0, 'spawned args must include --model');
    assert.equal(calls[0].args[idx1 + 1], 'gemini-4-carbon-high');
    assert.equal(s1.processActive, true);
    assert.equal(s1.status, 'idle');

    // Switch s1 to gemini-4-neon-xhigh -> releases old idle process
    const rSw = await callApi(adapter, 'POST', `/ag/api/sessions/${s1.id}/settings`, {
      model: 'gemini-4-neon-xhigh',
    });
    assert.equal(rSw.status, 200);
    assert.equal(rSw.json().effectiveModel, 'gemini-4-neon-xhigh');
    assert.equal(rSw.json().modelSource, 'session');
    assert.equal(s1.processActive, false, 'switching model must release old agy process');

    // Second message respawns agy with --model gemini-4-neon-xhigh
    adapter._internal.sendUserMessage(s1, 'hello 2');
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(calls.length, 2);
    const idx2 = calls[1].args.indexOf('--model');
    assert.equal(calls[1].args[idx2 + 1], 'gemini-4-neon-xhigh');

    // Save as role default via saveAsRoleDefault: true -> persists to config.json & updates inheriting s2
    const rSaveDef = await callApi(adapter, 'POST', `/ag/api/sessions/${s1.id}/settings`, {
      model: 'gemini-4-carbon-medium',
      saveAsRoleDefault: true,
    });
    assert.equal(rSaveDef.status, 200);
    const saveBody = rSaveDef.json();
    assert.equal(saveBody.roleDefaultSaved, true);
    assert.equal(saveBody.roleDefaultModel, 'gemini-4-carbon-medium');
    assert.equal(saveBody.effectiveModel, 'gemini-4-carbon-medium');

    // Verify disk config.json was updated atomically
    const persistedCfg = JSON.parse(fs.readFileSync(env.cfgFile, 'utf8'));
    const masterProj = persistedCfg.antigravity.projects.find((p) => p.id === 'FTEngineMaster');
    assert.equal(masterProj.default_model, 'gemini-4-carbon-medium');

    // Verify inheriting s2 immediately resolves to the new role default
    const s2Info = adapter._internal.resolveEffectiveSessionModel(s2);
    assert.equal(s2Info.effectiveModel, 'gemini-4-carbon-medium');
    assert.equal(s2Info.modelSource, 'role');

    // Reset s1 model to '' -> falls back to role default (gemini-4-carbon-medium)
    const rReset = await callApi(adapter, 'POST', `/ag/api/sessions/${s1.id}/settings`, {
      model: '',
    });
    assert.equal(rReset.status, 200);
    assert.equal(rReset.json().session.model, '');
    assert.equal(rReset.json().effectiveModel, 'gemini-4-carbon-medium');
    assert.equal(rReset.json().modelSource, 'role');
  } finally {
    adapter.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('T-20261228-007 (3): GET/POST /ag/api/roles/models & FTEngineMaster/FTEngineQA defaults', async () => {
  const tmp = makeTempDir('ag-role-models-');
  const env = buildTestStudio(tmp);
  const { spawnFn } = makeFakeSpawnRecorder();
  const adapter = createAntigravityAdapter({
    configFile: env.cfgFile,
    sessionsFile: env.sessionsFile,
    cliDataDir: env.cliDir,
    desktopDataDir: env.deskDir,
    spawnFn,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    disableIdleInboxWatcher: true,
    disableMemoryArchiveTimer: true,
    disableReloadWatcher: true,
    disableDshDiskScan: true,
    disableExternalHarnessDiscovery: true,
  });

  try {
    const getRes = await callApi(adapter, 'GET', '/ag/api/roles/models');
    assert.equal(getRes.status, 200);
    const roles = getRes.json().roles;
    const master = roles.find((r) => r.roleId === 'FTEngineMaster');
    const qa = roles.find((r) => r.roleId === 'FTEngineQA');
    assert.ok(master && master.defaultModel === 'gemini-4-carbon-high');
    assert.ok(qa && qa.defaultModel === 'gemini-4-neon-high');

    // Update FTEngineQA via POST /ag/api/roles/models
    const postRes = await callApi(adapter, 'POST', '/ag/api/roles/models', {
      roleId: 'FTEngineQA',
      model: 'gemini-4-neon-xhigh',
      effort: 'high',
    });
    assert.equal(postRes.status, 200);
    assert.equal(postRes.json().defaultModel, 'gemini-4-neon-xhigh');
    assert.equal(postRes.json().defaultEffort, 'high');

    // Verify persisted in config.json
    const diskCfg = JSON.parse(fs.readFileSync(env.cfgFile, 'utf8'));
    const diskQa = diskCfg.antigravity.projects.find((p) => p.id === 'FTEngineQA');
    assert.equal(diskQa.default_model, 'gemini-4-neon-xhigh');
    assert.equal(diskQa.default_effort, 'high');

    // Invalid roleId & invalid effort return 400
    const badRole = await callApi(adapter, 'POST', '/ag/api/roles/models', { roleId: '../hack', model: 'x' });
    assert.equal(badRole.status, 400);
    const badEff = await callApi(adapter, 'POST', '/ag/api/roles/models', { roleId: 'FTEngineQA', model: 'x', effort: 'ultra' });
    assert.equal(badEff.status, 400);
  } finally {
    adapter.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('T-20261228-007 (4): driver-slots dispatchRolePrompt preserves role default_model without clearing it', async () => {
  const tmp = makeTempDir('ag-driver-model-');
  const env = buildTestStudio(tmp);
  const { spawnFn, calls } = makeFakeSpawnRecorder();

  // Create a [DISPATCHED] ticket for FTEngineQA
  fs.writeFileSync(
    path.join(env.inboxDir, 'inbox-FTEngineQA.md'),
    [
      '# 收件箱 — FTEngineQA',
      '',
      '### [DISPATCHED] T-20261228-999 | 验证引擎测试专家默认模型派单',
      '- **from**: PM',
      '- **to**: FTEngineQA',
      '- **priority**: P0',
      '- **detail**: 请执行回归测试',
      '',
    ].join('\n'),
    'utf8'
  );

  const adapter = createAntigravityAdapter({
    configFile: env.cfgFile,
    sessionsFile: env.sessionsFile,
    cliDataDir: env.cliDir,
    desktopDataDir: env.deskDir,
    spawnFn,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    disableIdleInboxWatcher: true,
    disableMemoryArchiveTimer: true,
    disableReloadWatcher: true,
    disableDshDiskScan: true,
    disableExternalHarnessDiscovery: true,
  });

  try {
    // Pre-create FTEngineQA session so hasMappedRoleSession is true
    const qaSess = adapter._internal.createSession({ projectId: 'FTEngineQA', title: '_FTEngineQA_ FT 引擎测试专家' });
    assert.equal(qaSess.model, '');

    const startRes = await callApi(adapter, 'POST', '/ag/api/auto-driver/start', {
      mission: 'Verify role default model on dispatch',
      initiator: 'PM',
      ticketIds: ['T-20261228-999'],
      maxMinutes: 5,
    });
    assert.equal(startRes.status, 200);
    await callApi(adapter, 'POST', '/ag/api/auto-driver/tick', {});
    await new Promise((r) => setTimeout(r, 60));

    assert.ok(calls.length >= 1, 'driver must dispatch FTEngineQA');
    const qaCall = calls[0];
    const mIdx = qaCall.args.indexOf('--model');
    assert.ok(mIdx >= 0, 'driver-dispatched agy must include --model');
    assert.equal(qaCall.args[mIdx + 1], 'gemini-4-neon-high', 'driver must preserve FTEngineQA default_model (gemini-4-neon-high)');
  } finally {
    adapter.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('T-20261228-007 (5): Frontend static regression guard (zero elSelModel leakage + picker role default UI)', () => {
  const clientSrc = fs.readFileSync(path.join(__dirname, 'web', 'antigravity-client.js'), 'utf8');
  const pickerSrc = fs.readFileSync(path.join(__dirname, 'web', 'client', 'composer-pickers.js'), 'utf8');

  // Ensure createAndOpenSession calls in antigravity-client.js never pass elSelModel.value
  const createBlocks = clientSrc.match(/createAndOpenSession\(\{[\s\S]*?\}\)/g) || [];
  assert.ok(createBlocks.length >= 5, 'expected createAndOpenSession call sites');
  for (const blk of createBlocks) {
    assert.equal(blk.includes('elSelModel'), false, 'createAndOpenSession must not leak previous session elSelModel.value: ' + blk);
  }
  const pickerCreateBlocks = pickerSrc.match(/createAndOpenSession\(\{[\s\S]*?\}\)/g) || [];
  for (const blk of pickerCreateBlocks) {
    assert.equal(blk.includes('elSelModel'), false, 'composer-pickers createAndOpenSession must not leak elSelModel.value');
  }

  // Ensure picker includes Helium family, saveAsRoleDefault UI & formatting helpers
  assert.ok(pickerSrc.includes('Gemini Helium'));
  assert.ok(pickerSrc.includes('chkSaveAsRoleDefault'));
  assert.ok(pickerSrc.includes('btnSaveCurAsRoleDefault'));
  assert.ok(pickerSrc.includes('saveAsRoleDefault: true'));
});

test('Allow switching model/effort/mode while session is running (deferred until next turn without disturbing current turn)', async () => {
  const tmp = makeTempDir('ag-model-running-switch-');
  const env = buildTestStudio(tmp);
  const spawned = [];
  const spawnFn = (command, args) => {
    const proc = new EventEmitter();
    proc.stdin = new PassThrough();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.killed = false;
    proc.kill = () => {
      proc.killed = true;
      proc.emit('close', 0, 'SIGTERM');
      return true;
    };
    proc.stdin.on('end', () => {
      if (!proc.killed) {
        proc.killed = true;
        setImmediate(() => proc.emit('close', 0, null));
      }
    });
    spawned.push({ command, args: Array.isArray(args) ? args.slice() : [], proc });
    return proc;
  };

  const adapter = createAntigravityAdapter({
    configFile: env.cfgFile,
    sessionsFile: env.sessionsFile,
    cliDataDir: env.cliDir,
    desktopDataDir: env.deskDir,
    spawnFn,
    disablePersistence: false,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    disableIdleInboxWatcher: true,
    disableMemoryArchiveTimer: true,
    disableReloadWatcher: true,
    disableDshDiskScan: true,
    disableExternalHarnessDiscovery: true,
  });

  try {
    const s1 = adapter._internal.createSession({ projectId: 'FTEngineMaster', title: 'Running Switch Test' });
    // Start Turn 1 and leave it actively running
    adapter._internal.sendUserMessage(s1, 'turn 1 running');
    assert.equal(s1.status, 'running');
    assert.equal(spawned.length, 1);
    const proc1 = spawned[0].proc;
    assert.equal(spawned[0].args[spawned[0].args.indexOf('--model') + 1], 'gemini-4-carbon-high');

    // Switch model, mode & title WHILE running -> must succeed 200 with deferredUntilNextTurn=true and NOT kill proc1!
    const swRes = await callApi(adapter, 'POST', `/ag/api/sessions/${s1.id}/settings`, {
      model: 'gemini-4-neon-xhigh',
      mode: 'plan',
      title: '重命名测试标题',
    });
    assert.equal(swRes.status, 200);
    const swBody = swRes.json();
    assert.equal(swBody.ok, true);
    assert.equal(swBody.deferredUntilNextTurn, true);
    assert.equal(swBody.effectiveModel, 'gemini-4-neon-xhigh');
    assert.equal(swBody.session.mode, 'plan');
    assert.equal(swBody.session.title, '重命名测试标题');
    assert.equal(s1.status, 'running', 'current running turn must stay running');
    assert.equal(proc1.killed, false, 'active process must NOT be killed mid-turn');

    // Switching backend harness engine mid-turn must still be rejected with 409
    const engRes = await callApi(adapter, 'POST', `/ag/api/sessions/${s1.id}/settings`, {
      engine: 'codex',
    });
    assert.equal(engRes.status, 409);

    // Complete Turn 1 cleanly
    proc1.stdout.write(JSON.stringify({
      event: 'result',
      result: { status: 'SUCCESS', response: 'turn 1 finished cleanly' },
    }) + '\n');
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(s1.status, 'idle');

    // Start Turn 2 -> must spawn fresh agy process with NEW model & NEW mode!
    adapter._internal.sendUserMessage(s1, 'turn 2 with new model');
    assert.equal(spawned.length, 2, 'next turn must spawn a fresh process with updated settings');
    const args2 = spawned[1].args;
    assert.equal(args2[args2.indexOf('--model') + 1], 'gemini-4-neon-xhigh');
    assert.equal(args2[args2.indexOf('--mode') + 1], 'plan');
  } finally {
    adapter.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
