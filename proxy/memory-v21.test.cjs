'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { createAntigravityAdapter } = require('./antigravity');
const memoryArchiveMod = require('./memory-archive');

const REAL_SUMMARIZE_SCRIPT = 'H:\\aiworks\\openGamePrj\\FTAgentSkills\\ft-multi-agent-game-studio\\scripts\\summarize-memory.mjs';

function makeMockReq(method, url, bodyObj) {
  const payload = bodyObj !== undefined ? JSON.stringify(bodyObj) : '';
  const req = Readable.from(payload ? [Buffer.from(payload, 'utf8')] : []);
  req.method = method;
  req.url = url;
  req.headers = { 'content-type': 'application/json' };
  return req;
}

function makeMockRes() {
  const chunks = [];
  let statusCode = 200;
  const headers = {};
  return {
    writeHead(code, hdrs) {
      statusCode = code;
      if (hdrs) Object.assign(headers, hdrs);
    },
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    end(buf) { if (buf) chunks.push(Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf))); },
    get statusCode() { return statusCode; },
    get bodyText() { return Buffer.concat(chunks).toString('utf8'); },
    get json() { return JSON.parse(this.bodyText); },
  };
}

function seedStudioWorkspace(tmpDir) {
  const studioDir = path.join(tmpDir, 'DemoStudio');
  const coreInbox = path.join(studioDir, 'SimpleFileBrain', 'Agent_Inbox');
  const coreSync = path.join(studioDir, 'SimpleFileBrain', 'Human_AI_Sync_Info');
  const coreW2Tools = path.join(studioDir, 'SimpleFileBrain', 'MemoryArchive', '2026', '12', 'W2', 'agents', 'ToolsDev');
  fs.mkdirSync(coreInbox, { recursive: true });
  fs.mkdirSync(coreSync, { recursive: true });
  fs.mkdirSync(coreW2Tools, { recursive: true });

  fs.writeFileSync(
    path.join(coreInbox, 'README.md'),
    '| 角色 ID | 名称 | 同步档案 | 收件箱 |\n| --- | --- | --- | --- |\n| `ToolsDev` | 工具开发 | `Agent同步状态-工具开发.md` | `inbox-ToolsDev.md` |\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(coreW2Tools, 'ToolsDev_2026-12-10_测试摘要生成.md'),
    '# 工单 T-20261210-099：测试摘要生成 v0.0.6.5\n- [PINNED] 记忆视图必须零套娃且原子覆盖\n- **实测**：94/94 PASS\n',
    'utf8'
  );

  // 同步准备一个内嵌子项目大脑
  const subBrain = path.join(studioDir, 'SubGameA', 'SimpleFileBrain');
  fs.mkdirSync(path.join(subBrain, 'Agent_Inbox'), { recursive: true });
  fs.mkdirSync(path.join(subBrain, 'Human_AI_Sync_Info'), { recursive: true });
  fs.writeFileSync(
    path.join(subBrain, 'Agent_Inbox', 'README.md'),
    '| 角色 ID | 名称 | 同步档案 | 收件箱 |\n| --- | --- | --- | --- |\n| `Dev_SubGameA` | 研发 | `Agent同步状态-研发.md` | `inbox-Dev_SubGameA.md` |\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(subBrain, 'Human_AI_Sync_Info', 'Agent同步状态-研发.md'),
    '# 研发状态\n- [PINNED] 子项目只读记忆视图校验\n',
    'utf8'
  );
  // 故意放置派生摘要文件在子项目热区，验证 archiveSubprojectBrain 绝对排除
  fs.writeFileSync(
    path.join(subBrain, 'Human_AI_Sync_Info', '_ACTIVE_MEMORY_VIEW.md'),
    '# 绝不可二次归档\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(subBrain, 'Human_AI_Sync_Info', 'MONTHLY-SUMMARY_2026-12.md'),
    '# 月摘要绝不可二次归档\n',
    'utf8'
  );

  return { studioDir, coreInbox, subBrain };
}

test('决策#52 场景 1：memory-archive.js 归档后自动链式触发 summarize-memory.mjs（故障静默降级不阻塞）+ 子项目防套娃过滤', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-mem-v21-chain-'));
  try {
    const { studioDir, subBrain } = seedStudioWorkspace(tmpDir);
    const dummyArchive = path.join(tmpDir, 'fake-archive.mjs');
    const dummySummarize = path.join(tmpDir, 'fake-summarize.mjs');
    fs.writeFileSync(dummyArchive, '// mock\n', 'utf8');
    fs.writeFileSync(dummySummarize, '// mock\n', 'utf8');

    // 1A. archiveSubprojectBrain 必须严格排除 _ACTIVE_MEMORY_VIEW.md 与 MONTHLY-SUMMARY*.md
    const subRes = memoryArchiveMod.archiveSubprojectBrain(
      { name: 'SubGameA/SimpleFileBrain', relativeBrainPath: 'SubGameA/SimpleFileBrain', project: 'SubGameA', dir: subBrain, isEmbedded: true },
      { date: '2026-12-11', dryRun: false }
    );
    assert.equal(
      subRes.writtenFiles.some((f) => /_ACTIVE_MEMORY_VIEW|MONTHLY-SUMMARY/.test(f)),
      false,
      'archiveSubprojectBrain 必须排除派生摘要与 _ACTIVE_MEMORY_VIEW.md'
    );
    assert.equal(subRes.writtenFiles.some((f) => f.includes('研发_2026-12-11.md')), true);

    // 1B. 正常归档 -> 自动链式调用 summarize-memory.mjs --scope all
    const calls = [];
    const archiver = memoryArchiveMod.createMemoryArchiver({
      studioDir,
      archiveScriptPath: dummyArchive,
      summarizeScriptPath: dummySummarize,
      disablePersistence: true,
      disableTimer: true,
      execFileFn: (bin, args, opts, cb) => {
        calls.push(args.slice());
        if (args[0] === dummyArchive) {
          return setImmediate(() => cb(null, JSON.stringify({ status: 'archived', writtenCount: 1 }), ''));
        }
        if (args[0] === dummySummarize) {
          return setImmediate(() =>
            cb(null, JSON.stringify({ ok: true, brainsCount: 2, totalRawRecords: 3, totalWritten: 6 }), '')
          );
        }
        return setImmediate(() => cb(new Error('unexpected call')));
      },
    });

    const runRes = await archiver.runArchive({ date: '2026-12-11', reason: 'unit-test', noCompact: true });
    assert.equal(runRes.ok, true);
    assert.equal(calls.length, 2, '归档后应自动链式触发一次 summarize-memory.mjs');
    assert.equal(calls[1][0], dummySummarize);
    assert.ok(calls[1].includes('--scope') && calls[1].includes('all'));
    assert.equal(runRes.summarize.ok, true);
    assert.equal(runRes.summarize.totalWritten, 6);
    archiver.shutdown();

    // 1C. 若 summarize 脚本抛错，主归档仍须 ok=true 静默降级不阻塞
    const archiverFailSum = memoryArchiveMod.createMemoryArchiver({
      studioDir,
      archiveScriptPath: dummyArchive,
      summarizeScriptPath: dummySummarize,
      disablePersistence: true,
      disableTimer: true,
      execFileFn: (bin, args, opts, cb) => {
        if (args[0] === dummyArchive) {
          return setImmediate(() => cb(null, JSON.stringify({ status: 'archived', writtenCount: 1 }), ''));
        }
        return setImmediate(() => cb(new Error('mock summarize boom'), '', 'boom'));
      },
    });
    const runRes2 = await archiverFailSum.runArchive({ date: '2026-12-11', reason: 'unit-test-fail', noCompact: true });
    assert.equal(runRes2.ok, true, '摘要失败不得阻断主归档成功');
    assert.equal(runRes2.summarize.ok, false);
    archiverFailSum.shutdown();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('决策#52 场景 2：POST /ag/api/memory/refresh-view 实跑生成 _ACTIVE_MEMORY_VIEW.md、拦截非法参数 400 + recoveryPrompt 引导读取滑动视图', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-mem-v21-api-'));
  try {
    const { studioDir, coreInbox } = seedStudioWorkspace(tmpDir);
    const cfgPath = path.join(tmpDir, 'config.json');
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        antigravity: {
          inbox_dir: coreInbox,
          workspaces: [{ id: 'DemoStudio', name: 'DemoStudio', cwd: studioDir }],
          projects: [],
        },
      }),
      'utf8'
    );

    const adapter = createAntigravityAdapter({
      configFile: cfgPath,
      stateFile: path.join(tmpDir, 'ag_sessions.json'),
      agyHome: path.join(tmpDir, 'cli'),
      appDataDir: path.join(tmpDir, 'desktop'),
      memoryStudioDir: studioDir,
      memorySummarizeScriptPath: REAL_SUMMARIZE_SCRIPT,
      disablePersistence: true,
      disableAutoDriverTimer: true,
      disableIdleWatcherTimer: true,
    });

    try {
      // 2A. 非法 scope / date / project 返回 400
      const resBadScope = makeMockRes();
      await adapter.handleRequest(makeMockReq('POST', '/ag/api/memory/refresh-view', { scope: 'invalid' }), resBadScope);
      assert.equal(resBadScope.statusCode, 400);

      const resBadDate = makeMockRes();
      await adapter.handleRequest(makeMockReq('POST', '/ag/api/memory/refresh-view', { date: '2026/12/11' }), resBadDate);
      assert.equal(resBadDate.statusCode, 400);

      const resBadProj = makeMockRes();
      await adapter.handleRequest(makeMockReq('POST', '/ag/api/memory/refresh-view', { project: '../etc' }), resBadProj);
      assert.equal(resBadProj.statusCode, 400);

      // 2B. 合法请求实跑真实 summarize-memory.mjs，成功生成 _ACTIVE_MEMORY_VIEW.md 与周/月摘要
      const resOk = makeMockRes();
      await adapter.handleRequest(
        makeMockReq('POST', '/ag/api/memory/refresh-view', { scope: 'all', date: '2026-12-11', project: 'all' }),
        resOk
      );
      assert.equal(resOk.statusCode, 200);
      assert.equal(resOk.json.ok, true);
      assert.ok(resOk.json.report && resOk.json.report.totalWritten >= 4);
      const coreView = path.join(studioDir, 'SimpleFileBrain', 'MemoryArchive', '_ACTIVE_MEMORY_VIEW.md');
      assert.equal(fs.existsSync(coreView), true);
      assert.ok(fs.readFileSync(coreView, 'utf8').includes('记忆视图必须零套娃且原子覆盖'));

      // 2C. /ag/api/studios 中台与子项目 recoveryPrompt 均引导优先阅读 MemoryArchive/_ACTIVE_MEMORY_VIEW.md
      const resStudios = makeMockRes();
      await adapter.handleRequest(makeMockReq('GET', '/ag/api/studios'), resStudios);
      assert.equal(resStudios.statusCode, 200);
      const studio = resStudios.json.studios[0];
      assert.ok(studio);
      const coreRole = studio.coreRoles.find((r) => r.id === 'ToolsDev');
      assert.ok(coreRole && coreRole.recoveryPrompt.includes('SimpleFileBrain/MemoryArchive/_ACTIVE_MEMORY_VIEW.md'));
      const subProj = studio.subprojects.find((sp) => sp.id === 'SubGameA' || sp.name === 'SubGameA');
      assert.ok(subProj);
      const subRole = subProj.roles.find((r) => r.id === 'Dev_SubGameA');
      assert.ok(subRole && subRole.recoveryPrompt.includes('SubGameA/SimpleFileBrain/MemoryArchive/_ACTIVE_MEMORY_VIEW.md'));
    } finally {
      adapter.shutdown();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
