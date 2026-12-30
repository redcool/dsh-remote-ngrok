'use strict';
// workflow-hardening.test.cjs — 决策 #49（dsh-remote v0.0.6.3）专项单测：
//   1. 48h 收件箱滚存瘦身：未完单 100% 保留 + 近 48h/近 20 条 [DONE] 保留 + 老 [DONE] 零删除滚存至 MemoryArchive/YYYY/MM + 忽略 archive_legacy + 二次运行严格幂等；
//   2. board.md 滚存瘦身：顶部摘要/架构/决策/表头完整保留 + 未完行与近 15 条 [DONE] 保留 + 老行迁入 board-archive-YYYY-MM.md + 表末跳转提示不重复；
//   3. 中台分仓真并发写域：FTEngineMaster(code:ftengine) + ToolsDev(code:tools) + AssetDev(assets:sharedassets) 同根 cwd 3 线真并发，支持 write_domain 显式覆盖与同仓双 code 互斥；
//   4. FlowLogs [归档·完成] 美化：彻底消除 "tempMaterializedSample": [] 等原始 JSON 碎片，输出整洁 1 行统计。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  compactInboxesAndBoards,
  createMemoryArchiver,
  parseCoreArchiveMetrics,
} = require('./memory-archive');
const { createAutoDriver, resolveRoleWriteDomain } = require('./auto-driver');
const { createFlowLogger } = require('./flow-logger');

function writeText(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('1. 48h 收件箱零删除滚存瘦身：全未完单+近48h/近20条[DONE]保留、老[DONE]幂等迁入 archive、忽略 archive_legacy', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-compact-inbox-'));
  try {
    const coreInbox = path.join(tmpDir, 'SimpleFileBrain', 'Agent_Inbox');
    const legacyDir = path.join(coreInbox, 'archive_legacy');
    fs.mkdirSync(legacyDir, { recursive: true });
    writeText(path.join(legacyDir, 'inbox-OldRole.md'), '### [DONE] T-20261201-001 | legacy\n');

    const blocks = ['# 收件箱 — PM_Ops', '', '> 协议说明：见 `./README.md`', ''];
    // 25 条老旧 [DONE]（2026-12-05，远超 48h）
    for (let i = 1; i <= 25; i++) {
      const id = `T-20261205-${String(i).padStart(3, '0')}`;
      blocks.push(
        `### [DONE] ${id} | 历史已完成工单 #${i}\n` +
        `- **from**: PM\n- **to**: PM_Ops\n- **priority**: P1\n` +
        `- **created**: 2026-12-05 10:${String(i).padStart(2, '0')}\n` +
        `- **completed_at**: 2026-12-05 11:${String(i).padStart(2, '0')}\n` +
        `- **reply**: 已完工 #${i}\n`
      );
    }
    // 3 条近 48h 内 [DONE]（2026-12-10，应全部保留，且会进入最新 20 条）
    for (let i = 1; i <= 3; i++) {
      const id = `T-20261210-00${i}`;
      blocks.push(
        `### [DONE] ${id} | 今日已完成工单 #${i}\n` +
        `- **from**: PM\n- **to**: PM_Ops\n- **priority**: P0\n` +
        `- **created**: 2026-12-10 09:0${i}\n` +
        `- **completed_at**: 2026-12-10 10:0${i}\n` +
        `- **reply**: 今日完工 #${i}\n`
      );
    }
    // 6 条各类非 [DONE] 条目（必须 100% 保留，一条不动！）
    const activeStatuses = ['PENDING', 'DISPATCHED', 'IN_PROGRESS', 'BLOCKED', 'REVIEWING', 'REJECTED'];
    activeStatuses.forEach((st, idx) => {
      blocks.push(
        `### [${st}] T-20261204-90${idx + 1} | 活跃或未完单 ${st}\n` +
        `- **from**: PM\n- **to**: PM_Ops\n- **priority**: P0\n` +
        `- **created**: 2026-12-04 08:00\n- **detail**: 绝对不可被瘦身迁走\n`
      );
    });

    const inboxPath = path.join(coreInbox, 'inbox-PM_Ops.md');
    writeText(inboxPath, blocks.join('\n'));

    const fixedNow = new Date(2026, 11, 10, 20, 0, 0).getTime();
    const res1 = compactInboxesAndBoards(tmpDir, {
      nowMs: fixedNow,
      retentionHours: 48,
      keepRecentDone: 20,
      keepRecentBoardRows: 15,
    });

    // 共 28 条 [DONE]：保留最新 20 条（3 条今日 + 17 条 12-05 较新），迁出 8 条最老 [DONE]（001..008）
    assert.equal(res1.totalArchivedInboxes, 8);
    assert.equal(res1.totalArchivedBoardRows, 0);

    const activeText = fs.readFileSync(inboxPath, 'utf8');
    // 全部 6 种非 DONE 状态 100% 保留
    for (let idx = 0; idx < activeStatuses.length; idx++) {
      assert.ok(activeText.includes(`T-20261204-90${idx + 1}`), `非 DONE 状态 ${activeStatuses[idx]} 必须保留`);
    }
    // 3 条今日 DONE 保留
    for (let i = 1; i <= 3; i++) {
      assert.ok(activeText.includes(`T-20261210-00${i}`));
    }
    // 最老 8 条已迁入 archive，不在活跃文件
    const archivePath = path.join(tmpDir, 'SimpleFileBrain', 'MemoryArchive', '2026', '12', 'inbox-PM_Ops-archive.md');
    assert.equal(fs.existsSync(archivePath), true);
    const archiveText = fs.readFileSync(archivePath, 'utf8');
    for (let i = 1; i <= 8; i++) {
      const id = `T-20261205-${String(i).padStart(3, '0')}`;
      assert.equal(activeText.includes(id), false, `${id} 应已滚存出活跃收件箱`);
      assert.ok(archiveText.includes(`### [DONE] ${id} |`), `${id} 必须完整保留在归档文件中`);
    }
    // archive_legacy 原封不动
    assert.equal(
      fs.readFileSync(path.join(legacyDir, 'inbox-OldRole.md'), 'utf8'),
      '### [DONE] T-20261201-001 | legacy\n'
    );
    // 零 .tmp 残留
    assert.deepEqual(fs.readdirSync(coreInbox).filter((n) => n.endsWith('.tmp')), []);

    // 二次运行严格幂等：0 迁移、0 重复
    const res2 = compactInboxesAndBoards(tmpDir, {
      nowMs: fixedNow,
      retentionHours: 48,
      keepRecentDone: 20,
      keepRecentBoardRows: 15,
    });
    assert.equal(res2.totalArchived, 0);
    assert.equal(fs.readFileSync(archivePath, 'utf8'), archiveText);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('2. board.md 滚存瘦身：完整保留顶部架构/决策/表头与全部未完行+近15条[DONE]，旧行幂等迁入 board-archive-YYYY-MM.md', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-compact-board-'));
  try {
    const coreInbox = path.join(tmpDir, 'SimpleFileBrain', 'Agent_Inbox');
    const boardPath = path.join(coreInbox, 'board.md');
    const lines = [
      '# 全局多项目总控看板（PM 维护）',
      '',
      '## 1. 工作室协作架构',
      '```text',
      '[PM] -> [PM_Ops]',
      '```',
      '',
      '## 4. 人类已拍板决策归档',
      '- 决策 #49：工作流防退化',
      '',
      '## 5. 工单总线全量追踪',
      '',
      '| 工单号 | 状态 | 发起 → 接收 | 优先级 | 摘要 |',
      '| --- | --- | --- | --- | --- |',
    ];
    for (let i = 1; i <= 22; i++) {
      lines.push(`| \`T-20261206-${String(i).padStart(3, '0')}\` | \`[DONE]\` | \`PM\` → \`ToolsDev\` | P1 | 已完成任务 #${i} |`);
    }
    lines.push('| `T-20261205-020` | `[DISPATCHED]` | `PM` → `ToolsDev` | P2 | 未完成长驻单 |');
    lines.push('| `T-20261210-016` | `[PENDING]` | `PM` → `FTEngineMaster` | P0 | 待物理定稿启动 |');
    lines.push('');

    writeText(boardPath, lines.join('\n'));
    const fixedNow = new Date(2026, 11, 10, 20, 10, 0).getTime();

    const r1 = compactInboxesAndBoards(tmpDir, {
      nowMs: fixedNow,
      keepRecentBoardRows: 15,
    });
    // 22 条 DONE 保留最近 15 条，迁出最早 7 条（001..007）
    assert.equal(r1.totalArchivedBoardRows, 7);

    const newBoard = fs.readFileSync(boardPath, 'utf8');
    assert.ok(newBoard.includes('## 1. 工作室协作架构'));
    assert.ok(newBoard.includes('决策 #49：工作流防退化'));
    assert.ok(newBoard.includes('| 工单号 | 状态 | 发起 → 接收 | 优先级 | 摘要 |'));
    assert.ok(newBoard.includes('`T-20261205-020`') && newBoard.includes('`[DISPATCHED]`'));
    assert.ok(newBoard.includes('`T-20261210-016`') && newBoard.includes('`[PENDING]`'));
    assert.ok(newBoard.includes('`T-20261206-008`'));
    assert.ok(newBoard.includes('`T-20261206-022`'));
    assert.equal(newBoard.includes('`T-20261206-001`'), false);
    assert.ok(newBoard.includes('../MemoryArchive/2026/12/board-archive-2026-12.md'));

    const archBoardPath = path.join(tmpDir, 'SimpleFileBrain', 'MemoryArchive', '2026', '12', 'board-archive-2026-12.md');
    assert.equal(fs.existsSync(archBoardPath), true);
    const archBoardText = fs.readFileSync(archBoardPath, 'utf8');
    for (let i = 1; i <= 7; i++) {
      assert.ok(archBoardText.includes(`\`T-20261206-${String(i).padStart(3, '0')}\``));
    }

    // 二次运行严格幂等
    const r2 = compactInboxesAndBoards(tmpDir, { nowMs: fixedNow, keepRecentBoardRows: 15 });
    assert.equal(r2.totalArchivedBoardRows, 0);
    assert.equal(fs.readFileSync(boardPath, 'utf8'), newBoard);
    assert.equal(fs.readFileSync(archBoardPath, 'utf8'), archBoardText);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('3. 中台分仓真并发写域：FTEngineMaster + ToolsDev + AssetDev 同根 cwd 3 线真并发，支持 write_domain 覆盖与同仓双 code 互斥', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-domain-parallel-'));
  try {
    const inboxDir = path.join(tmpDir, 'SimpleFileBrain', 'Agent_Inbox');
    fs.mkdirSync(inboxDir, { recursive: true });

    // 验证纯函数映射
    assert.equal(resolveRoleWriteDomain('FTEngineMaster', tmpDir), 'code:ftengine');
    assert.equal(resolveRoleWriteDomain('ToolsDev', tmpDir), 'code:tools');
    assert.equal(resolveRoleWriteDomain('AssetDev', tmpDir), 'assets:sharedassets');
    assert.equal(resolveRoleWriteDomain('WorldWriter', tmpDir), 'lore:worldlore');
    assert.ok(resolveRoleWriteDomain('PM_Ops', tmpDir, path.join(tmpDir, 'SimpleFileBrain')).startsWith('pm:'));
    // 显式 write_domain 覆盖
    assert.equal(
      resolveRoleWriteDomain('ToolsDev', tmpDir, { write_domain: 'code:ftengine' }),
      'code:ftengine'
    );
    // 非法 write_domain（含空格/注入）应被忽略并回退默认写域
    assert.equal(
      resolveRoleWriteDomain('ToolsDev', tmpDir, { write_domain: 'bad domain; rm -rf' }),
      'code:tools'
    );

    // 实战 3 线真并发：同根 cwd = tmpDir，同时派发 FTEngineMaster + ToolsDev + AssetDev
    writeText(path.join(inboxDir, 'inbox-FTEngineMaster.md'), [
      '### [DISPATCHED] T-CORE-1 | 引擎升级',
      '- **from**: PM', '- **to**: FTEngineMaster', '- **priority**: P0', '- **created**: 2026-12-10 20:00', '- **detail**: engine',
    ].join('\n') + '\n');
    writeText(path.join(inboxDir, 'inbox-ToolsDev.md'), [
      '### [DISPATCHED] T-CORE-2 | 工具升级',
      '- **from**: PM', '- **to**: ToolsDev', '- **priority**: P0', '- **created**: 2026-12-10 20:00', '- **detail**: tools',
    ].join('\n') + '\n');
    writeText(path.join(inboxDir, 'inbox-AssetDev.md'), [
      '### [DISPATCHED] T-CORE-3 | 资产升级',
      '- **from**: PM', '- **to**: AssetDev', '- **priority**: P0', '- **created**: 2026-12-10 20:00', '- **detail**: assets',
    ].join('\n') + '\n');

    const sessionsMap = new Map();
    const dispatched = [];
    const drv = createAutoDriver({
      getInboxDir: () => inboxDir,
      getProjects: () => [
        { id: 'PM_Ops', name: '执行PM', cwd: tmpDir },
        { id: 'FTEngineMaster', name: '引擎大师', cwd: tmpDir },
        { id: 'ToolsDev', name: '工具开发', cwd: tmpDir },
        { id: 'AssetDev', name: '资产管家', cwd: tmpDir },
      ],
      hasRoleSession: () => true,
      getSessionById: (sid) => sessionsMap.get(sid) || null,
      dispatchRolePrompt: ({ roleId, ticketId }) => {
        const sid = 's_' + roleId + '_' + ticketId;
        sessionsMap.set(sid, { id: sid, status: 'running', messages: [] });
        dispatched.push({ roleId, ticketId });
        return { sessionId: sid, cwd: tmpDir };
      },
      disableTimer: true,
      disableCommandWatcher: true,
    });

    drv.start({
      initiator: 'PM',
      mode: 'day',
      ticketIds: ['T-CORE-1', 'T-CORE-2', 'T-CORE-3'],
      maxConcurrency: 3,
      maxTotalDispatches: 10,
    });

    assert.equal(dispatched.length, 3, '中台 3 个不同仓专家同根 cwd 必须实现 3 线真并发');
    assert.deepEqual(dispatched.map((d) => d.roleId).sort(), ['AssetDev', 'FTEngineMaster', 'ToolsDev']);
    drv.emergencyStop('done-parallel');

    // 验证显式 write_domain 同写域严格互斥：ToolsDev 工单声明 write_domain: code:ftengine 时与 FTEngineMaster 互斥
    writeText(path.join(inboxDir, 'inbox-ToolsDev.md'), [
      '### [DISPATCHED] T-CORE-4 | 临时跨改引擎仓',
      '- **from**: PM', '- **to**: ToolsDev', '- **priority**: P0', '- **created**: 2026-12-10 20:01',
      '- **write_domain**: code:ftengine', '- **detail**: touch engine',
    ].join('\n') + '\n');
    dispatched.length = 0;
    sessionsMap.clear();

    drv.start({
      initiator: 'PM',
      mode: 'day',
      ticketIds: ['T-CORE-1', 'T-CORE-4'],
      maxConcurrency: 3,
      maxTotalDispatches: 10,
    });
    assert.equal(dispatched.length, 1, '显式声明同写域 code:ftengine 时必须严格互斥仅派发 1 个');
    drv.shutdown();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('3B. 决策#150：TechArt (design:ux) 与 FTEngineQA (code:ftengine) 写域映射、并发不冲突、显式互斥及 config.json.temp 模板校验', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-techart-domain-'));
  try {
    const inboxDir = path.join(tmpDir, 'SimpleFileBrain', 'Agent_Inbox');
    fs.mkdirSync(inboxDir, { recursive: true });

    // 1. 纯函数映射校验
    assert.equal(resolveRoleWriteDomain('TechArt', tmpDir), 'design:ux');
    assert.equal(resolveRoleWriteDomain('FTEngineQA', tmpDir), 'code:ftengine');
    assert.equal(resolveRoleWriteDomain('FTEngineMaster', tmpDir), 'code:ftengine');
    assert.equal(
      resolveRoleWriteDomain('TechArt', tmpDir, { write_domain: 'code:ftengine' }),
      'code:ftengine'
    );

    // 2. 实战并发验证：TechArt (默认 design:ux) + FTEngineMaster (code:ftengine) 同根 cwd 必须安全并发
    writeText(path.join(inboxDir, 'inbox-FTEngineMaster.md'), [
      '### [DISPATCHED] T-TA-1 | 引擎渲染管线优化',
      '- **from**: PM', '- **to**: FTEngineMaster', '- **priority**: P0', '- **created**: 2026-12-30 15:10', '- **detail**: engine',
    ].join('\n') + '\n');
    writeText(path.join(inboxDir, 'inbox-TechArt.md'), [
      '### [DISPATCHED] T-TA-2 | 编辑器 UI/UX 视觉方案',
      '- **from**: PM', '- **to**: TechArt', '- **priority**: P0', '- **created**: 2026-12-30 15:10', '- **detail**: ux',
    ].join('\n') + '\n');
    writeText(path.join(inboxDir, 'inbox-FTEngineQA.md'), [
      '### [DISPATCHED] T-TA-3 | 引擎核心回归测试',
      '- **from**: PM', '- **to**: FTEngineQA', '- **priority**: P0', '- **created**: 2026-12-30 15:10', '- **detail**: qa',
    ].join('\n') + '\n');

    const sessionsMap = new Map();
    const dispatched = [];
    const drv = createAutoDriver({
      getInboxDir: () => inboxDir,
      getProjects: () => [
        { id: 'PM_Ops', name: '执行PM', cwd: tmpDir },
        { id: 'FTEngineMaster', name: 'FT 引擎开发大师', cwd: tmpDir },
        { id: 'FTEngineQA', name: 'FT 引擎测试专家', cwd: tmpDir },
        { id: 'TechArt', name: '技术艺术', cwd: tmpDir },
      ],
      hasRoleSession: () => true,
      getSessionById: (sid) => sessionsMap.get(sid) || null,
      dispatchRolePrompt: ({ roleId, ticketId }) => {
        const sid = 's_' + roleId + '_' + ticketId;
        sessionsMap.set(sid, { id: sid, status: 'running', messages: [] });
        dispatched.push({ roleId, ticketId });
        return { sessionId: sid, cwd: tmpDir };
      },
      disableTimer: true,
      disableCommandWatcher: true,
    });

    drv.start({
      initiator: 'PM',
      mode: 'day',
      ticketIds: ['T-TA-1', 'T-TA-2'],
      maxConcurrency: 2,
      maxTotalDispatches: 10,
    });
    assert.equal(dispatched.length, 2, 'TechArt (design:ux) 与 FTEngineMaster (code:ftengine) 必须可安全并发');
    assert.deepEqual(dispatched.map((d) => d.roleId).sort(), ['FTEngineMaster', 'TechArt']);
    drv.emergencyStop('done-ta-parallel');

    // 3. FTEngineMaster + FTEngineQA 同属 code:ftengine 必须严格互斥
    dispatched.length = 0;
    sessionsMap.clear();
    drv.start({
      initiator: 'PM',
      mode: 'day',
      ticketIds: ['T-TA-1', 'T-TA-3'],
      maxConcurrency: 2,
      maxTotalDispatches: 10,
    });
    assert.equal(dispatched.length, 1, 'FTEngineMaster 与 FTEngineQA 默认同域 code:ftengine 必须串行互斥');
    drv.emergencyStop('done-eng-mutex');

    // 4. TechArt 显式声明 write_domain: code:ftengine 时与 FTEngineMaster 必须严格互斥
    writeText(path.join(inboxDir, 'inbox-TechArt.md'), [
      '### [DISPATCHED] T-TA-4 | 直改 FTEngine/editor 样式',
      '- **from**: PM', '- **to**: TechArt', '- **priority**: P0', '- **created**: 2026-12-30 15:11',
      '- **write_domain**: code:ftengine', '- **detail**: editor css',
    ].join('\n') + '\n');
    dispatched.length = 0;
    sessionsMap.clear();
    drv.start({
      initiator: 'PM',
      mode: 'day',
      ticketIds: ['T-TA-1', 'T-TA-4'],
      maxConcurrency: 2,
      maxTotalDispatches: 10,
    });
    assert.equal(dispatched.length, 1, 'TechArt 显式声明 code:ftengine 时必须与 FTEngineMaster 串行互斥');
    drv.shutdown();

    // 5. config.json.temp 脱敏模板完整性与零真实凭据校验
    const tplRaw = fs.readFileSync(path.join(__dirname, '..', 'config.json.temp'), 'utf8');
    const tpl = JSON.parse(tplRaw);
    assert.equal(tpl.ngrok_token, 'YOUR_NGROK_TOKEN_HERE');
    const projs = (tpl.antigravity && tpl.antigravity.projects) || [];
    const masterTpl = projs.find((p) => p && p.id === 'FTEngineMaster');
    const qaTpl = projs.find((p) => p && p.id === 'FTEngineQA');
    const techArtTpl = projs.find((p) => p && p.id === 'TechArt');
    assert.ok(masterTpl && masterTpl.default_model === 'gemini-4-neon-xhigh');
    assert.ok(qaTpl && qaTpl.default_model === 'gemini-4-neon-high');
    assert.ok(techArtTpl && techArtTpl.default_model === 'gemini-4-neon-xhigh');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('4. FlowLogs [归档·完成] 摘要美化：彻底清除 JSON 碎片，输出整洁 1 行统计', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-flowlog-clean-'));
  try {
    const coreBrain = path.join(tmpDir, 'SimpleFileBrain');
    fs.mkdirSync(path.join(coreBrain, 'Agent_Inbox'), { recursive: true });
    const stubScript = path.join(tmpDir, 'stub-archive.mjs');
    writeText(stubScript, 'console.log("{}");\n');

    const rawJsonStdout = JSON.stringify({
      status: 'archived',
      date: '2026-12-10',
      writtenCount: 2,
      writtenTicketsCount: 3,
      writtenMeetingsCount: 0,
      tempMaterializedTicketsCount: 1,
      tempMaterializedSample: [],
      writtenTicketsSample: ['a.md'],
    }, null, 2);

    const parsed = parseCoreArchiveMetrics(rawJsonStdout);
    assert.equal(parsed.parsed, true);
    assert.equal(parsed.coreNewCount, 6);

    const fixedNow = new Date(2026, 11, 10, 20, 15, 0).getTime();
    const flowLogger = createFlowLogger({ studioDir: tmpDir, nowFn: () => fixedNow });
    const archiver = createMemoryArchiver({
      studioDir: tmpDir,
      archiveScriptPath: stubScript,
      execFileFn: (_bin, _args, _opts, cb) => cb(null, rawJsonStdout, ''),
      stateFile: path.join(tmpDir, 'tmp', 'mem_state.json'),
      disableTimer: true,
      disableStartupCheck: true,
      flowLogger,
      nowFn: () => fixedNow,
    });

    const res = await archiver.runArchive({ date: '2026-12-10', reason: 'auto-driver-stop:GOAL_SATISFIED' });
    assert.equal(res.ok, true);
    assert.equal(res.summary.includes('tempMaterializedSample'), false);
    assert.equal(res.summary.includes('{'), false);
    assert.equal(res.summary.includes('"'), false);
    assert.ok(res.summary.includes('中台新增 6 份'));
    assert.ok(res.summary.includes('收件箱/看板滚存瘦身 0 条'));
    assert.ok(res.summary.includes('流程日志 0 份'));

    await sleep(60);
    const todayLog = path.join(coreBrain, 'ProjectManager', 'FlowLogs', '流程日志-2026-12-10.md');
    assert.equal(fs.existsSync(todayLog), true);
    const logContent = fs.readFileSync(todayLog, 'utf8');
    assert.ok(logContent.includes('[归档·完成] 2026-12-10 归档完成（auto-driver-stop:GOAL_SATISFIED）：中台新增 6 份 · 收件箱/看板滚存瘦身 0 条 · 流程日志 0 份'));
    assert.equal(logContent.includes('tempMaterializedSample'), false);
    archiver.shutdown();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
