'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  createAutoDriver,
  resolveRoleWriteDomain,
  writeDomainsConflict,
} = require('./auto-driver');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeText(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

test('T-20261230-023 (1): resolveRoleWriteDomain registers FTEngineSystems -> code:ftengine:systems & preserves explicit write_domain priority', () => {
  const studioCwd = path.join(os.tmpdir(), 'studio-root');
  assert.equal(resolveRoleWriteDomain('FTEngineSystems', studioCwd), 'code:ftengine:systems');
  assert.equal(resolveRoleWriteDomain('FTEngineMaster', studioCwd), 'code:ftengine');
  assert.equal(resolveRoleWriteDomain('FTEngineQA', studioCwd), 'code:ftengine');
  assert.equal(resolveRoleWriteDomain('TechArt', studioCwd), 'design:ux');
  assert.equal(resolveRoleWriteDomain('ToolsDev', studioCwd), 'code:tools');

  // 工单显式 write_domain 拥有最高优先级
  assert.equal(
    resolveRoleWriteDomain('FTEngineMaster', studioCwd, { write_domain: 'code:ftengine:render' }),
    'code:ftengine:render'
  );
  assert.equal(
    resolveRoleWriteDomain('TechArt', studioCwd, { write_domain: '`code:ftengine:editor`' }),
    'code:ftengine:editor'
  );
  assert.equal(
    resolveRoleWriteDomain('FTEngineSystems', studioCwd, { write_domain: 'code:ftengine:core' }),
    'code:ftengine:core'
  );
});

test('T-20261230-023 (2): writeDomainsConflict full matrix (sibling parallel, same-domain & ancestor/descendant strictly mutually exclusive)', () => {
  const siblings = [
    'code:ftengine:render',
    'code:ftengine:systems',
    'code:ftengine:editor',
    'code:ftengine:core',
    'code:tools',
    'design:ux',
  ];

  // 同级兄弟子域两两不冲突，支持真并行
  for (let i = 0; i < siblings.length; i++) {
    for (let j = 0; j < siblings.length; j++) {
      if (i === j) {
        assert.equal(writeDomainsConflict(siblings[i], siblings[j]), true, `同名写域必须互斥: ${siblings[i]}`);
      } else {
        assert.equal(
          writeDomainsConflict(siblings[i], siblings[j]),
          false,
          `兄弟子域不得误报冲突: ${siblings[i]} vs ${siblings[j]}`
        );
      }
    }
  }

  // 根域 code:ftengine 与任意子域（含深层嵌套）双向严格互斥
  const children = [
    'code:ftengine:render',
    'code:ftengine:systems',
    'code:ftengine:editor',
    'code:ftengine:core',
    'code:ftengine:render:water',
  ];
  for (const child of children) {
    assert.equal(writeDomainsConflict('code:ftengine', child), true, `根域与子域必须互斥: ${child}`);
    assert.equal(writeDomainsConflict(child, 'code:ftengine'), true, `子域与根域必须互斥: ${child}`);
  }

  // 深层子域与父域互斥、与同级深层兄弟不冲突
  assert.equal(writeDomainsConflict('code:ftengine:render', 'code:ftengine:render:water'), true);
  assert.equal(writeDomainsConflict('code:ftengine:render:water', 'code:ftengine:render'), true);
  assert.equal(writeDomainsConflict('code:ftengine:render:water', 'code:ftengine:render:sky'), false);

  // 冒号边界与大小写/空值健壮性：非冒号前缀绝不误判冲突
  assert.equal(writeDomainsConflict('code:ftengine:rend', 'code:ftengine:render'), false);
  assert.equal(writeDomainsConflict('code:ftengine', 'code:ftengine2'), false);
  assert.equal(writeDomainsConflict('code:c:\\proj1', 'code:c:\\proj2'), false);
  assert.equal(writeDomainsConflict('code:c:\\proj1', 'code:c:\\proj1'), true);
  assert.equal(writeDomainsConflict(' CODE:FTENGINE:RENDER ', 'code:ftengine'), true);
  assert.equal(writeDomainsConflict('', 'code:ftengine'), false);
  assert.equal(writeDomainsConflict('code:ftengine', null), false);
});

test('T-20261230-023 (3): auto-driver dispatches 3 sibling sub-domains concurrently under maxConcurrency=3 while holding root code:ftengine QA until all 3 finish', () => {
  const tmpDir = makeTempDir('ad-subdomain-3way-');
  try {
    const inboxDir = path.join(tmpDir, 'SimpleFileBrain', 'Agent_Inbox');
    fs.mkdirSync(inboxDir, { recursive: true });

    const renderInbox = path.join(inboxDir, 'inbox-FTEngineMaster.md');
    const systemsInbox = path.join(inboxDir, 'inbox-FTEngineSystems.md');
    const editorInbox = path.join(inboxDir, 'inbox-TechArt.md');
    const qaInbox = path.join(inboxDir, 'inbox-FTEngineQA.md');

    writeText(renderInbox, [
      '### [DISPATCHED] T-SUB-1 | 渲染子域并行任务',
      '- **from**: PM',
      '- **to**: FTEngineMaster',
      '- **priority**: P0',
      '- **write_domain**: code:ftengine:render',
      '- **detail**: 推进 render 子域',
    ].join('\n') + '\n');

    writeText(systemsInbox, [
      '### [DISPATCHED] T-SUB-2 | 系统子域默认写域并行任务',
      '- **from**: PM',
      '- **to**: FTEngineSystems',
      '- **priority**: P0',
      '- **detail**: 推进 systems 子域（使用默认 code:ftengine:systems）',
    ].join('\n') + '\n');

    writeText(editorInbox, [
      '### [DISPATCHED] T-SUB-3 | 编辑器子域并行任务',
      '- **from**: PM',
      '- **to**: TechArt',
      '- **priority**: P0',
      '- **write_domain**: code:ftengine:editor',
      '- **detail**: 推进 editor 子域',
    ].join('\n') + '\n');

    writeText(qaInbox, [
      '### [DISPATCHED] T-SUB-4 | 全仓集成终验（根域 code:ftengine）',
      '- **from**: PM',
      '- **to**: FTEngineQA',
      '- **priority**: P1',
      '- **detail**: 等三路子域全部完工后跑全仓终验',
    ].join('\n') + '\n');

    const sessionsMap = new Map();
    const dispatched = [];
    const drv = createAutoDriver({
      getInboxDir: () => inboxDir,
      getProjects: () => [
        { id: 'PM', name: 'PM', cwd: tmpDir },
        { id: 'PM_Ops', name: 'PM_Ops', cwd: tmpDir },
        { id: 'FTEngineMaster', name: 'FT 引擎开发大师', cwd: tmpDir },
        { id: 'FTEngineSystems', name: 'FT 引擎系统专家', cwd: tmpDir },
        { id: 'TechArt', name: '技术艺术', cwd: tmpDir },
        { id: 'FTEngineQA', name: 'FT 引擎测试专家', cwd: tmpDir },
      ],
      hasRoleSession: () => true,
      getSessionById: (sid) => sessionsMap.get(sid) || null,
      dispatchRolePrompt: ({ roleId, ticketId }) => {
        const sid = 'sess_' + roleId + '_' + ticketId;
        sessionsMap.set(sid, { id: sid, status: 'running', messages: [] });
        dispatched.push({ roleId, ticketId, sid });
        return { sessionId: sid, cwd: tmpDir };
      },
      rootDir: tmpDir,
      disableTimer: true,
      disableCommandWatcher: true,
      log: () => {},
    });

    try {
      drv.start({
        initiator: 'PM',
        mode: 'day',
        ticketIds: ['T-SUB-1', 'T-SUB-2', 'T-SUB-3', 'T-SUB-4'],
        maxConcurrency: 3,
        maxTotalDispatches: 12,
      });

      // Wave 1：三路子域同拍 3 线真并行，根域 QA 严格阻塞
      assert.equal(dispatched.length, 3);
      assert.deepEqual(
        dispatched.map((d) => d.roleId).sort(),
        ['FTEngineMaster', 'FTEngineSystems', 'TechArt']
      );
      const st1 = drv.getStatus();
      assert.equal(st1.state.activeDispatches.length, 3);
      assert.deepEqual(
        st1.state.activeDispatches.map((d) => d.writeDomain).sort(),
        ['code:ftengine:editor', 'code:ftengine:render', 'code:ftengine:systems']
      );

      // 完工 1/3（render）：仍有 systems & editor 运行，根域 QA 仍必须等待
      sessionsMap.get('sess_FTEngineMaster_T-SUB-1').status = 'idle';
      writeText(renderInbox, fs.readFileSync(renderInbox, 'utf8').replace('[DISPATCHED]', '[DONE]'));
      drv.tick();
      assert.equal(dispatched.some((d) => d.roleId === 'FTEngineQA'), false, '仅 1/3 子域完工时根域 QA 不得提前派发');

      // 完工 2/3（systems）：仍有 editor 运行，根域 QA 仍必须等待
      sessionsMap.get('sess_FTEngineSystems_T-SUB-2').status = 'idle';
      writeText(systemsInbox, fs.readFileSync(systemsInbox, 'utf8').replace('[DISPATCHED]', '[DONE]'));
      drv.tick();
      assert.equal(dispatched.some((d) => d.roleId === 'FTEngineQA'), false, '仍有 1 路子域运行时根域 QA 不得提前派发');

      // 完工 3/3（editor）：全部子域结束 -> 立刻允许派发根域 QA（注：因前一步触发 needsPmReview，先让 PM_Ops 复核结束或直接检查）
      sessionsMap.get('sess_TechArt_T-SUB-3').status = 'idle';
      writeText(editorInbox, fs.readFileSync(editorInbox, 'utf8').replace('[DISPATCHED]', '[DONE]'));
      drv.tick();
      // 若先唤醒 PM_Ops 复核，将其置为 idle 后再拍一次即可派发 FTEngineQA
      const pmReview = dispatched.find((d) => d.roleId === 'PM_Ops');
      if (pmReview) {
        sessionsMap.get(pmReview.sid).status = 'idle';
        drv.tick();
      }

      assert.equal(dispatched.some((d) => d.roleId === 'FTEngineQA' && d.ticketId === 'T-SUB-4'), true, '三路子域全部结束后必须派发根域 code:ftengine 终验单');
    } finally {
      drv.shutdown();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('T-20261230-023 (4): active root code:ftengine blocks all child sub-domains while allowing orthogonal code:tools in parallel', () => {
  const tmpDir = makeTempDir('ad-root-blocks-sub-');
  try {
    const inboxDir = path.join(tmpDir, 'SimpleFileBrain', 'Agent_Inbox');
    fs.mkdirSync(inboxDir, { recursive: true });

    const qaInbox = path.join(inboxDir, 'inbox-FTEngineQA.md');
    writeText(qaInbox, [
      '### [DISPATCHED] T-ROOT-1 | 全仓锁域基线校验',
      '- **from**: PM',
      '- **to**: FTEngineQA',
      '- **priority**: P0',
      '- **detail**: 根域 code:ftengine',
    ].join('\n') + '\n');

    writeText(path.join(inboxDir, 'inbox-FTEngineSystems.md'), [
      '### [DISPATCHED] T-ROOT-2 | 系统子域任务',
      '- **from**: PM',
      '- **to**: FTEngineSystems',
      '- **priority**: P1',
      '- **detail**: 子域 code:ftengine:systems，必须等根域完工',
    ].join('\n') + '\n');

    writeText(path.join(inboxDir, 'inbox-FTEngineMaster.md'), [
      '### [DISPATCHED] T-ROOT-3 | 渲染子域任务',
      '- **from**: PM',
      '- **to**: FTEngineMaster',
      '- **priority**: P1',
      '- **write_domain**: code:ftengine:render',
      '- **detail**: 子域 code:ftengine:render，必须等根域完工',
    ].join('\n') + '\n');

    writeText(path.join(inboxDir, 'inbox-ToolsDev.md'), [
      '### [DISPATCHED] T-ROOT-4 | 工具仓正交任务',
      '- **from**: PM',
      '- **to**: ToolsDev',
      '- **priority**: P1',
      '- **detail**: code:tools 与 code:ftengine 完全正交，应可并行',
    ].join('\n') + '\n');

    const sessionsMap = new Map();
    const dispatched = [];
    const drv = createAutoDriver({
      getInboxDir: () => inboxDir,
      getProjects: () => [
        { id: 'PM', name: 'PM', cwd: tmpDir },
        { id: 'PM_Ops', name: 'PM_Ops', cwd: tmpDir },
        { id: 'FTEngineQA', name: 'FT 引擎测试专家', cwd: tmpDir },
        { id: 'FTEngineSystems', name: 'FT 引擎系统专家', cwd: tmpDir },
        { id: 'FTEngineMaster', name: 'FT 引擎开发大师', cwd: tmpDir },
        { id: 'ToolsDev', name: '工具开发', cwd: tmpDir },
      ],
      hasRoleSession: () => true,
      getSessionById: (sid) => sessionsMap.get(sid) || null,
      dispatchRolePrompt: ({ roleId, ticketId }) => {
        const sid = 'sess_' + roleId + '_' + ticketId;
        sessionsMap.set(sid, { id: sid, status: 'running', messages: [] });
        dispatched.push({ roleId, ticketId, sid });
        return { sessionId: sid, cwd: tmpDir };
      },
      rootDir: tmpDir,
      disableTimer: true,
      disableCommandWatcher: true,
      log: () => {},
    });

    try {
      drv.start({
        initiator: 'PM',
        mode: 'day',
        ticketIds: ['T-ROOT-1', 'T-ROOT-2', 'T-ROOT-3', 'T-ROOT-4'],
        maxConcurrency: 3,
        maxTotalDispatches: 12,
      });

      // 根域 FTEngineQA + 正交 ToolsDev 并行；两个子域 FTEngineSystems / FTEngineMaster 必须被严格拦截！
      assert.deepEqual(
        dispatched.map((d) => d.roleId).sort(),
        ['FTEngineQA', 'ToolsDev']
      );

      // 根域 QA 完工释放 code:ftengine 后，两路子域立刻并发拉起（与仍在跑的 ToolsDev 凑满 3 并发！）
      sessionsMap.get('sess_FTEngineQA_T-ROOT-1').status = 'idle';
      writeText(qaInbox, fs.readFileSync(qaInbox, 'utf8').replace('[DISPATCHED]', '[DONE]'));
      drv.tick();

      assert.deepEqual(
        dispatched.map((d) => d.roleId).sort(),
        ['FTEngineMaster', 'FTEngineQA', 'FTEngineSystems', 'ToolsDev']
      );
      assert.equal(drv.getStatus().state.activeDispatches.length, 3);
    } finally {
      drv.shutdown();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('T-20261230-023 (5): config.json.temp includes desensitized FTEngineSystems 9th seat with zero real secrets', () => {
  const tempPath = path.join(__dirname, '..', 'config.json.temp');
  const raw = fs.readFileSync(tempPath, 'utf8');
  const cfg = JSON.parse(raw);
  const projects = (cfg.antigravity && cfg.antigravity.projects) || [];
  const sysSeat = projects.find((p) => p.id === 'FTEngineSystems');
  assert.ok(sysSeat, 'config.json.temp 必须包含 FTEngineSystems 席位');
  assert.equal(sysSeat.name, 'FT 引擎系统专家');
  assert.equal(sysSeat.default_model, 'gemini-4-neon-xhigh');
  assert.ok(Array.isArray(sysSeat.aliases) && sysSeat.aliases.includes('_FT引擎系统专家_'));
  assert.ok(sysSeat.aliases.includes('FTEngineSystems'));
  assert.ok(sysSeat.aliases.includes('ft-role:FTEngineSystems'));
  assert.equal(/[A-Za-z]:\\/.test(sysSeat.cwd || ''), false, 'cwd 严禁盘符硬编码');
  assert.equal(/[A-Za-z]:\\/.test(sysSeat.sync_file || ''), false, 'sync_file 严禁盘符硬编码');
  assert.equal(cfg.ngrok_token, 'YOUR_NGROK_TOKEN_HERE', '模板严禁包含真实 ngrok token');
});
