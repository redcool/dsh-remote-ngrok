'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  createAntigravityAdapter,
  parseModelsOutput,
  parseConversationsOutput,
  parsePbtxtTitle,
  extractUserPromptText,
  parseTranscriptJsonl,
  matchProjectForText,
  buildSessionOutline,
  sanitizePersistedMessages,
  buildAgyArgs,
  buildCleanAgyEnv,
} = require('./antigravity');

function readAgUiCombinedSource() {
  const html = fs.readFileSync(path.join(__dirname, 'antigravity.html'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, 'web', 'antigravity.css'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, 'web', 'antigravity-client.js'), 'utf8');
  return {
    html,
    css,
    js,
    all: html + '\n<style>\n' + css + '\n</style>\n<script>\n' + js + '\n</script>',
  };
}

test('parseModelsOutput handles tab and space separated agy models output', () => {
  const sample = [
    'Fetching available models...',
    'gemini-4-neon-high\tGemini 4 Neon (High)',
    'gemini-4-hydrogen-low  Gemini 4 Hydrogen (Low)',
    'claude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)',
  ].join('\n');
  const models = parseModelsOutput(sample);
  assert.deepEqual(models, [
    { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
    { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)' },
    { id: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 (Medium)' },
  ]);
});

test('parseConversationsOutput parses agy conversations list rows', () => {
  const sample = [
    'Saved conversations: 2 (total 102.9 MB)',
    '',
    'ID                                    SIZE      MODIFIED          STATUS  TITLE',
    '3c587aa5-f234-4b1e-9d04-3a1f8c2b9e41  81.3 MB   2026-11-20 14:30  idle    (untitled)',
    '0f6f107f-c720-4c9a-8e12-7d4b1f9a2c08  21.6 KB   2026-12-04 19:40  active  废土要塞 修复',
  ].join('\n');
  const rows = parseConversationsOutput(sample);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].id, '3c587aa5-f234-4b1e-9d04-3a1f8c2b9e41');
  assert.equal(rows[0].status, 'idle');
  assert.equal(rows[1].status, 'active');
  assert.equal(rows[1].title, '废土要塞 修复');
});

test('buildAgyArgs builds valid headless stream-json flags', () => {
  assert.deepEqual(buildAgyArgs({ mode: 'auto' }), [
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--mode', 'auto',
  ]);
  assert.deepEqual(
    buildAgyArgs({ conversationId: 'conv-1', model: 'gemini-4-neon-high', effort: 'high', mode: 'bypass' }),
    [
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--conversation', 'conv-1',
      '--model', 'gemini-4-neon-high',
      '--effort', 'high',
      '--dangerously-skip-permissions',
    ]
  );
});

test('buildCleanAgyEnv strips nested agent host vars', () => {
  const cleaned = buildCleanAgyEnv({
    PATH: '/usr/bin',
    ANTIGRAVITY_AGENT: '1',
    ANTIGRAVITY_CONVERSATION_ID: 'abc',
    ANTIGRAVITY_TRAJECTORY_ID: 'def',
  });
  assert.equal(cleaned.PATH, '/usr/bin');
  assert.equal(cleaned.ANTIGRAVITY_AGENT, undefined);
  assert.equal(cleaned.ANTIGRAVITY_CONVERSATION_ID, undefined);
});

test('adapter streams NDJSON deltas, tools, and result over SSE', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-test-'));
  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      projects: [{ id: 'demo', name: '演示项目', cwd: tmpDir }],
    },
  }));

  const fakeProc = new EventEmitter();
  fakeProc.stdin = new PassThrough();
  fakeProc.stdout = new PassThrough();
  fakeProc.stderr = new PassThrough();
  fakeProc.killed = false;
  fakeProc.kill = () => { fakeProc.killed = true; fakeProc.emit('close', 0, null); };

  const stdinChunks = [];
  fakeProc.stdin.on('data', (c) => stdinChunks.push(c.toString('utf8')));

  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    disablePersistence: true,
    spawnFn: () => fakeProc,
  });

  const session = adapter._internal.createSession({ projectId: 'demo', mode: 'auto' });
  const sseChunks = [];
  const sseClient = { write: (s) => sseChunks.push(s), end: () => {} };
  session.sseClients.add(sseClient);

  adapter._internal.sendUserMessage(session, '你好');
  assert.equal(session.status, 'running');
  assert.equal(JSON.parse(stdinChunks.join('').trim()).message.content, '你好');

  fakeProc.stdout.write(JSON.stringify({ event: 'init', conversation_id: '11111111-1111-1111-1111-111111111111', init: { cwd: tmpDir, permission_mode: 'auto' } }) + '\n');
  fakeProc.stdout.write(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'tool', tool_name: 'list_dir', duration_seconds: 0.1, tool_info: { name: 'list_dir', parameters: { path: '.' }, output: 'a.txt' } } }) + '\n');
  fakeProc.stdout.write(JSON.stringify({ event: 'step_update', step_update: { step_index: 2, state: 'ACTIVE', step_type: 'agent_response', text_delta: '世界' } }) + '\n');
  fakeProc.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: '11111111-1111-1111-1111-111111111111', status: 'SUCCESS', response: '世界', duration_seconds: 0.5, num_turns: 1, usage: { total_tokens: 42 } } }) + '\n');

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(session.status, 'idle');
  assert.equal(session.conversationId, '11111111-1111-1111-1111-111111111111');
  const assistant = session.messages.find((m) => m.role === 'assistant');
  assert.equal(assistant.text, '世界');
  assert.equal(assistant.tools.length, 1);
  assert.equal(assistant.tools[0].name, 'list_dir');
  assert.ok(sseChunks.some((x) => x.includes('event: delta')));
  assert.ok(sseChunks.some((x) => x.includes('event: tool')));
  assert.ok(sseChunks.some((x) => x.includes('event: result')));

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});



test('parsePbtxtTitle handles UTF-8 and octal escaped protobuf text titles', () => {
  assert.equal(parsePbtxtTitle('title:"废土要塞<FeiTuFortress>"  last_user_view_time:{seconds:123}'), '废土要塞<FeiTuFortress>');
  assert.equal(parsePbtxtTitle('title:"\\345\\272\\237\\345\\234\\237"'), '废土');
  assert.equal(parsePbtxtTitle('last_user_view_time:{seconds:123}'), '');
});

test('matchProjectForText distinguishes overlapping project names accurately', () => {
  const projects = [
    { id: 'FeiTuGameWorld', name: '废土中的正义', cwd: '/a' },
    { id: 'FeiTuGamePrj_rpg', name: '废土中的正义 RPG', cwd: '/b' },
    { id: 'FeiTuFortress', name: '废土要塞', cwd: '/c' },
    { id: 'openGamePrj', name: 'openGamePrj 根目录', cwd: '/root' },
  ];
  assert.equal(matchProjectForText('废土中的正义rpg<FeiTuGamePrj_rpg>', '', projects).id, 'FeiTuGamePrj_rpg');
  assert.equal(matchProjectForText('废土中的正义<FeiTuGameWorld>', '', projects).id, 'FeiTuGameWorld');
  assert.equal(matchProjectForText('废土要塞<FeiTuFortress>', '', projects).id, 'FeiTuFortress');
  assert.equal(matchProjectForText('未匹配标题', '请检查 FeiTuFortress 目录', projects).id, 'FeiTuFortress');
  assert.equal(matchProjectForText('其他', '通用任务', projects).id, 'openGamePrj');
});

test('parseTranscriptJsonl extracts user prompts, assistant replies, tools, and full fallback', () => {
  const compact = [
    JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-04T10:00:00Z', content: '<USER_REQUEST>\n查看进度\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>' }),
    JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', created_at: '2026-12-04T10:00:05Z', tool_calls: [{ name: 'read_file', args: { Path: 'README.md' } }] }),
    JSON.stringify({ step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-04T10:00:08Z', content: '截断...', truncated_fields: ['content'], input_tokens: 100, output_tokens: 50 }),
  ].join('\n');
  const fullLines = [
    '',
    '',
    JSON.stringify({ step_index: 2, content: '完整回复内容：当前项目一切正常。' }),
  ];
  const res = parseTranscriptJsonl(compact, fullLines, 20);
  assert.equal(res.totalMessages, 2);
  assert.equal(res.messages[0].role, 'user');
  assert.equal(res.messages[0].text, '查看进度');
  assert.equal(res.messages[1].role, 'assistant');
  assert.equal(res.messages[1].text, '完整回复内容：当前项目一切正常。');
  assert.equal(res.messages[1].tools.length, 1);
  assert.equal(res.messages[1].tools[0].name, 'read_file');
});

test('adapter scans desktop conversations, imports .db read-only, and hydrates history', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-desk-'));
  const desktopDir = path.join(tmpDir, 'desktop');
  const cliDir = path.join(tmpDir, 'cli');
  const projDir = path.join(tmpDir, 'FeiTuFortress');
  const convId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

  fs.mkdirSync(projDir, { recursive: true });
  fs.mkdirSync(path.join(desktopDir, 'conversations'), { recursive: true });
  fs.mkdirSync(path.join(desktopDir, 'annotations'), { recursive: true });
  fs.mkdirSync(path.join(desktopDir, 'brain', convId, '.system_generated', 'logs'), { recursive: true });

  fs.writeFileSync(path.join(desktopDir, 'conversations', convId + '.db'), Buffer.from('FAKE_SQLITE_BYTES'));
  fs.writeFileSync(path.join(desktopDir, 'annotations', convId + '.pbtxt'), 'title:"废土要塞<FeiTuFortress>"');
  fs.writeFileSync(
    path.join(desktopDir, 'brain', convId, '.system_generated', 'logs', 'transcript.jsonl'),
    [
      JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>\n检查要塞状态\n</USER_REQUEST>' }),
      JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content: '要塞状态正常。' }),
    ].join('\n')
  );

  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      extra_dirs: [tmpDir],
      projects: [{ id: 'FeiTuFortress', name: '废土要塞', cwd: projDir }],
    },
  }));

  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    desktopDataDir: desktopDir,
    cliDataDir: cliDir,
    disablePersistence: true,
  });

  const deskList = adapter._internal.listDesktopConversations();
  assert.equal(deskList.length, 1);
  assert.equal(deskList[0].id, convId);
  assert.equal(deskList[0].title, '废土要塞<FeiTuFortress>');
  assert.equal(deskList[0].projectId, 'FeiTuFortress');
  assert.equal(deskList[0].importedToCli, false);

  const sess = adapter._internal.createSession({ projectId: 'FeiTuFortress', conversationId: convId, source: 'app' });
  assert.equal(fs.existsSync(path.join(cliDir, 'conversations', convId + '.db')), true);
  assert.ok(sess.messages.some((m) => m.role === 'user' && m.text === '检查要塞状态'));
  assert.ok(sess.messages.some((m) => m.role === 'assistant' && m.text === '要塞状态正常。'));

  const argsWithExtra = buildAgyArgs({ mode: 'auto', cwd: projDir, extraDirs: [tmpDir, projDir] });
  assert.deepEqual(argsWithExtra.slice(-2), ['--add-dir', path.resolve(tmpDir)]);

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});



test('adapter handoff quick mode appends markdown to configured sync_file and returns desktop prompt', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-handoff-'));
  const projDir = path.join(tmpDir, 'FeiTuFortress');
  const syncFile = path.join(tmpDir, 'SimpleFileBrain', 'Human_AI_Sync_Info', 'Agent同步状态-废土要塞.md');
  fs.mkdirSync(projDir, { recursive: true });
  fs.mkdirSync(path.dirname(syncFile), { recursive: true });
  fs.writeFileSync(syncFile, '# 原同步文档\n\n- 旧记录\n', 'utf8');

  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      default_mode: 'bypass',
      projects: [{ id: 'FeiTuFortress', name: '废土要塞', cwd: projDir, sync_file: syncFile }],
    },
  }));

  const adapter = createAntigravityAdapter({ configFile: cfgFile, disablePersistence: true });
  const s = adapter._internal.createSession({ projectId: 'FeiTuFortress' });
  assert.equal(s.mode, 'bypass');
  s.messages.push({ id: 'u1', role: 'user', text: '检查音频素材目录', ts: Date.now() });
  s.messages.push({ id: 'a1', role: 'assistant', text: '已盘点 F:\\Assets\\Assets\\audio 并确认 ffmpeg 可用。', ts: Date.now() });

  // 模拟 POST /ag/api/sessions/:id/handoff (quick)
  const { Readable } = require('node:stream');
  const req = Readable.from([JSON.stringify({ mode: 'quick', note: '音频检查完毕' })]);
  req.url = '/ag/api/sessions/' + s.id + '/handoff';
  req.method = 'POST';
  let statusCode = 0;
  let bodyStr = '';
  const res = {
    writeHead(code) { statusCode = code; },
    end(chunk) { bodyStr += chunk || ''; },
  };
  await adapter.handleRequest(req, res);
  assert.equal(statusCode, 200);
  const json = JSON.parse(bodyStr);
  assert.equal(json.ok, true);
  assert.equal(json.mode, 'quick');
  assert.ok(json.desktopPrompt.includes('SimpleFileBrain/Human_AI_Sync_Info/Agent同步状态-废土要塞.md'));

  const updatedDoc = fs.readFileSync(syncFile, 'utf8');
  assert.ok(updatedDoc.includes('# 原同步文档'));
  assert.ok(updatedDoc.includes('移动端远程交接记录'));
  assert.ok(updatedDoc.includes('音频检查完毕'));
  assert.ok(updatedDoc.includes('检查音频素材目录'));

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});



test('bus.js creates, parses, updates status, and dispatches Markdown tickets cleanly', async () => {
  const bus = require('./bus');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-bus-'));
  const inboxDir = path.join(tmpDir, 'Agent_Inbox');
  const projDir = path.join(tmpDir, 'FeiTuTeamPrj');
  fs.mkdirSync(projDir, { recursive: true });

  const created = bus.createTicket(inboxDir, {
    from: 'FTEngineMaster',
    to: 'FeiTuTeamPrj',
    priority: 'P1',
    title: '接入 anim-texture v2',
    ref: 'FTCommonTools/anim-texture',
    detail: '新增 GPU 多动作混合，请接入。',
    acceptance: '单测全绿',
  });
  assert.match(created.id, /^T-\d{8}-001$/);

  const listed = bus.listAllTickets(inboxDir);
  assert.equal(listed.tickets.length, 1);
  assert.equal(listed.counts.PENDING, 1);
  assert.equal(listed.tickets[0].from, 'FTEngineMaster');
  assert.equal(listed.tickets[0].to, 'FeiTuTeamPrj');

  const updated = bus.updateTicketStatus(inboxDir, created.id, {
    status: 'DONE',
    reply: '已完成接入，59/59 单测通过',
  });
  assert.equal(updated.status, 'DONE');
  assert.ok(updated.reply.includes('已完成接入'));

  // 测试别名匹配 (_项目经理_ / _FT引擎开发大师_ / _工具开发_)
  const projects = [
    { id: 'PM', name: '项目经理（总控）', aliases: ['_项目经理_', '项目经理'], cwd: tmpDir },
    { id: 'FTEngineMaster', name: 'FT 引擎开发大师', aliases: ['_FT引擎开发大师_'], cwd: tmpDir },
    { id: 'ToolsDev', name: '工具开发', aliases: ['_工具开发_'], cwd: tmpDir },
  ];
  assert.equal(matchProjectForText('_项目经理_', '', projects).id, 'PM');
  assert.equal(matchProjectForText('_FT引擎开发大师_', '', projects).id, 'FTEngineMaster');
  assert.equal(matchProjectForText('_工具开发_', '', projects).id, 'ToolsDev');

  // 测试通过适配器 API 派发工单给模拟 agy 进程
  const t2 = bus.createTicket(inboxDir, {
    from: 'PM',
    to: 'FeiTuTeamPrj',
    title: '巡检同步状态',
    detail: '请检查最新提交。',
  });
  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      inbox_dir: inboxDir,
      projects: [{ id: 'FeiTuTeamPrj', name: '废土小队', cwd: projDir }],
    },
  }));
  const fakeProc = new EventEmitter();
  fakeProc.stdin = new PassThrough();
  fakeProc.stdout = new PassThrough();
  fakeProc.stderr = new PassThrough();
  fakeProc.killed = false;
  fakeProc.kill = () => { fakeProc.killed = true; fakeProc.emit('close', 0, null); };
  const sentStdin = [];
  fakeProc.stdin.on('data', (c) => sentStdin.push(c.toString('utf8')));

  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    inboxDir,
    disablePersistence: true,
    spawnFn: () => fakeProc,
  });
  const { Readable } = require('node:stream');
  const req = Readable.from([Buffer.from('{}')]);
  req.url = '/ag/api/bus/tickets/' + t2.id + '/dispatch';
  req.method = 'POST';
  let code = 0, out = '';
  await adapter.handleRequest(req, { writeHead(c) { code = c; }, end(s) { out += s || ''; } });
  assert.equal(code, 200);
  const resJson = JSON.parse(out);
  assert.equal(resJson.ok, true);
  assert.equal(resJson.ticket.status, 'DISPATCHED');
  assert.ok(sentStdin.join('').includes(t2.id));

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});



test('adapter filters desktop-only update_focus tool errors and injects one-time CLI hint for imported app sessions', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-focus-'));
  const desktopDir = path.join(tmpDir, 'desktop');
  const cliDir = path.join(tmpDir, 'cli');
  const convId = '12345678-1234-1234-1234-123456789abc';
  fs.mkdirSync(path.join(desktopDir, 'conversations'), { recursive: true });
  fs.writeFileSync(path.join(desktopDir, 'conversations', convId + '.db'), Buffer.from('DB'));

  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: { projects: [{ id: 'PM', name: '项目经理', cwd: tmpDir }] },
  }));

  const fakeProc = new EventEmitter();
  fakeProc.stdin = new PassThrough();
  fakeProc.stdout = new PassThrough();
  fakeProc.stderr = new PassThrough();
  fakeProc.killed = false;
  fakeProc.kill = () => { fakeProc.killed = true; fakeProc.emit('close', 0, null); };
  const sentLines = [];
  fakeProc.stdin.on('data', (c) => sentLines.push(c.toString('utf8')));

  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    desktopDataDir: desktopDir,
    cliDataDir: cliDir,
    disablePersistence: true,
    spawnFn: () => fakeProc,
  });

  const s = adapter._internal.createSession({ projectId: 'PM', conversationId: convId, source: 'app' });
  const u1 = adapter._internal.sendUserMessage(s, '汇报昨晚进度');
  assert.equal(u1.text, '汇报昨晚进度');
  const wire1 = JSON.parse(sentLines.join('').trim());
  assert.ok(wire1.message.content.includes('update_focus'));
  assert.ok(wire1.message.content.includes('汇报昨晚进度'));

  fakeProc.stdout.write(JSON.stringify({
    event: 'step_update',
    step_update: {
      step_index: 1,
      state: 'DONE',
      step_type: 'tool',
      tool_name: 'update_focus',
      tool_info: { name: 'update_focus', parameters: { focus: 'x' }, error: { type: 'TOOL_ERROR', message: 'unknown tool: "update_focus"' } },
    },
  }) + '\n');
  fakeProc.stdout.write(JSON.stringify({
    event: 'step_update',
    step_update: { step_index: 2, state: 'DONE', step_type: 'agent_response', text_delta: '昨晚进展正常' },
  }) + '\n');
  fakeProc.stdout.write(JSON.stringify({
    event: 'result',
    result: { conversation_id: convId, status: 'SUCCESS', response: '昨晚进展正常', num_turns: 2 },
  }) + '\n');

  await new Promise((r) => setTimeout(r, 25));
  const lastA = s.messages.filter((m) => m.role === 'assistant').pop();
  assert.equal(lastA.tools.length, 0);
  assert.equal(lastA.text, '昨晚进展正常');

  // 第二轮不再重复附加环境说明
  sentLines.length = 0;
  adapter._internal.sendUserMessage(s, '继续');
  const wire2 = JSON.parse(sentLines.join('').trim());
  assert.equal(wire2.message.content, '继续');

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});



test('adapter merges desktop and CLI transcripts chronologically and never wipes CLI turns on reopen', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-merge-'));
  const desktopDir = path.join(tmpDir, 'desktop');
  const cliDir = path.join(tmpDir, 'cli');
  const projDir = path.join(tmpDir, 'openGamePrj');
  const convId = '44a85be7-a261-42a7-88eb-e999e3578214';

  fs.mkdirSync(projDir, { recursive: true });
  fs.mkdirSync(path.join(desktopDir, 'conversations'), { recursive: true });
  fs.mkdirSync(path.join(cliDir, 'conversations'), { recursive: true });
  fs.mkdirSync(path.join(desktopDir, 'brain', convId, '.system_generated', 'logs'), { recursive: true });
  fs.mkdirSync(path.join(cliDir, 'brain', convId, '.system_generated', 'logs'), { recursive: true });

  fs.writeFileSync(path.join(desktopDir, 'conversations', convId + '.db'), Buffer.from('APP_DB'));
  fs.writeFileSync(path.join(cliDir, 'conversations', convId + '.db'), Buffer.from('CLI_DB'));
  fs.writeFileSync(
    path.join(desktopDir, 'brain', convId, '.system_generated', 'logs', 'transcript.jsonl'),
    [
      JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-04T13:26:00Z', content: '<USER_REQUEST>\n桌面端首条消息\n</USER_REQUEST>' }),
      JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-04T13:27:00Z', content: '桌面端首条回复' }),
    ].join('\n')
  );
  fs.writeFileSync(
    path.join(cliDir, 'brain', convId, '.system_generated', 'logs', 'transcript.jsonl'),
    [
      JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-05T02:29:00Z', content: '<USER_REQUEST>\n[环境说明：当前运行在 agy CLI 远程环境，不含桌面端 UI 工具 update_focus / update_steps，请勿调用这两个工具，直接使用现有工具作答。]\n\n废土世界观小说讨论\n</USER_REQUEST>' }),
      JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-05T02:32:00Z', content: '已完成废土世界观与小说总纲校准' }),
    ].join('\n')
  );

  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: { projects: [{ id: 'PM', name: '项目经理', cwd: projDir }] },
  }));

  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    desktopDataDir: desktopDir,
    cliDataDir: cliDir,
    disablePersistence: true,
  });

  // 即使通过桌面入口（source: 'app'）打开，也应合并展示桌面端 + 远程 CLI 全部历史
  const s = adapter._internal.createSession({ projectId: 'PM', conversationId: convId, source: 'app' });
  const texts = s.messages.map((m) => m.text);
  assert.ok(texts.includes('桌面端首条消息'));
  assert.ok(texts.includes('桌面端首条回复'));
  assert.ok(texts.includes('废土世界观小说讨论'));
  assert.ok(texts.includes('已完成废土世界观与小说总纲校准'));

  // 再次点桌面入口（模拟重启后 historyLoaded=false）也不得覆盖抹掉 CLI 消息
  s.historyLoaded = false;
  const s2 = adapter._internal.createSession({ projectId: 'PM', conversationId: convId, source: 'app' });
  assert.equal(s2.id, s.id);
  assert.ok(s2.messages.some((m) => m.text === '废土世界观小说讨论'));

  // 校验前端 HTML 不存在 .tag.app 与全屏 .app 容器类冲突
  const uiHtml = fs.readFileSync(path.join(__dirname, 'antigravity.html'), 'utf8');
  assert.equal(uiHtml.includes('tag app'), false);
  assert.equal(/\.app\s*\{[^}]*100vh/.test(uiHtml), false);

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});



test('loadTranscriptMessages sorts interleaved desktop and CLI turns strictly by timestamp and serves PWA assets', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-sort-'));
  const desktopDir = path.join(tmpDir, 'desktop');
  const cliDir = path.join(tmpDir, 'cli');
  const projDir = path.join(tmpDir, 'proj');
  const convId = '12345678-1234-1234-1234-1234567890ab';

  fs.mkdirSync(projDir, { recursive: true });
  fs.mkdirSync(path.join(desktopDir, 'brain', convId, '.system_generated', 'logs'), { recursive: true });
  fs.mkdirSync(path.join(cliDir, 'brain', convId, '.system_generated', 'logs'), { recursive: true });

  fs.writeFileSync(
    path.join(desktopDir, 'brain', convId, '.system_generated', 'logs', 'transcript.jsonl'),
    [
      JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-04T10:00:00Z', content: '<USER_REQUEST>\nT1_桌面\n</USER_REQUEST>' }),
      JSON.stringify({ step_index: 2, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-05T03:00:00Z', content: '<USER_REQUEST>\nT3_桌面新增\n</USER_REQUEST>' }),
    ].join('\n')
  );
  fs.writeFileSync(
    path.join(cliDir, 'brain', convId, '.system_generated', 'logs', 'transcript.jsonl'),
    [
      JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-05T01:00:00Z', content: '<USER_REQUEST>\nT2_手机早上\n</USER_REQUEST>' }),
      JSON.stringify({ step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-05T05:00:00Z', content: '<USER_REQUEST>\nT4_手机下午\n</USER_REQUEST>' }),
    ].join('\n')
  );

  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ antigravity: { projects: [{ id: 'PM', name: 'PM', cwd: projDir }] } }));
  const adapter = createAntigravityAdapter({ configFile: cfgFile, desktopDataDir: desktopDir, cliDataDir: cliDir, disablePersistence: true });

  const merged = adapter._internal.loadTranscriptMessages(convId, 'merged', 50);
  assert.deepEqual(
    merged.messages.map((m) => [m.text, m.origin]),
    [['T1_桌面', 'app'], ['T2_手机早上', 'cli'], ['T3_桌面新增', 'app'], ['T4_手机下午', 'cli']]
  );

  // 验证 PWA manifest & icon 接口
  let code = 0, body = '';
  await adapter.handleRequest({ url: '/ag/manifest.webmanifest', method: 'GET' }, { writeHead(c) { code = c; }, end(s) { body += s || ''; } });
  assert.equal(code, 200);
  const mf = JSON.parse(body);
  assert.equal(mf.start_url, '/ag');
  assert.equal(mf.display, 'standalone');

  let iconCode = 0, iconBody = '';
  await adapter.handleRequest({ url: '/ag/icon.svg', method: 'GET' }, { writeHead(c) { iconCode = c; }, end(s) { iconBody += s || ''; } });
  assert.equal(iconCode, 200);
  assert.ok(iconBody.includes('<svg'));

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});



test('fs-explorer blocks path traversal, browses host dirs, and moves deleted files to .trash', () => {
  const fsExplorer = require('./fs-explorer');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-fs-unit-'));
  const subDir = path.join(tmpDir, 'docs');
  fs.mkdirSync(subDir, { recursive: true });
  fs.writeFileSync(path.join(subDir, 'readme.md'), '# Hello\n', 'utf8');

  // 1. 路径穿越拦截
  assert.throws(
    () => fsExplorer.resolveSafePath(tmpDir, '../outside.txt'),
    (err) => err && err.statusCode === 403
  );
  assert.throws(
    () => fsExplorer.resolveSafePath(tmpDir, 'docs/../../outside.txt'),
    (err) => err && err.statusCode === 403
  );

  // 2. 宿主机目录浏览（Windows 空路径返回盘符；指定目录返回子目录与上级）
  const rootBrowse = fsExplorer.browseHostDirectories('');
  assert.ok(Array.isArray(rootBrowse.entries) && rootBrowse.entries.length > 0);
  const subBrowse = fsExplorer.browseHostDirectories(tmpDir);
  assert.equal(path.resolve(subBrowse.current), path.resolve(tmpDir));
  assert.ok(subBrowse.entries.some((e) => e.name === 'docs'));

  // 3. 安全删除移入 .trash，绝不永久删除
  const trashed = fsExplorer.trashWorkspaceEntry(tmpDir, 'docs/readme.md');
  assert.equal(trashed.ok, true);
  assert.equal(fs.existsSync(path.join(subDir, 'readme.md')), false);
  assert.ok(trashed.trashRelPath.startsWith('.trash/'));
  assert.equal(fs.existsSync(path.join(tmpDir, trashed.trashRelPath)), true);
  assert.equal(fs.readFileSync(path.join(tmpDir, trashed.trashRelPath), 'utf8'), '# Hello\n');

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('adapter workspace APIs add/remove projects cleanly and preserve unrelated config keys', async () => {
  const { Readable } = require('node:stream');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-ws-api-'));
  const cfgFile = path.join(tmpDir, 'config.json');
  const existingDir = path.join(tmpDir, 'ExistingProj');
  const newDir = path.join(tmpDir, 'NewSub', '测试项目');
  fs.mkdirSync(existingDir, { recursive: true });

  fs.writeFileSync(cfgFile, JSON.stringify({
    ngrok_token: 'SECRET_TOKEN_KEEP',
    proxy_password: 'SECRET_PASS_KEEP',
    antigravity: {
      projects: [{ id: 'openGamePrj', name: 'openGamePrj 根目录', cwd: existingDir }],
    },
  }, null, 2));

  const adapter = createAntigravityAdapter({ configFile: cfgFile, disablePersistence: true });

  async function callApi(method, url, body) {
    const req = body !== undefined ? Readable.from([JSON.stringify(body)]) : Readable.from([]);
    req.method = method;
    req.url = url;
    let status = 0;
    const chunks = [];
    await adapter.handleRequest(req, {
      writeHead(code) { status = code; },
      end(chunk) { if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))); },
    });
    const buf = Buffer.concat(chunks);
    return { status, buf, json: () => JSON.parse(buf.toString('utf8')) };
  }

  // 宿主机目录浏览接口
  const br = await callApi('GET', '/ag/api/fs/browse?path=' + encodeURIComponent(tmpDir));
  assert.equal(br.status, 200);
  assert.ok(br.json().entries.some((e) => e.name === 'ExistingProj'));

  // 不存在的目录未勾选 createIfMissing 时应返回 400
  const badAdd = await callApi('POST', '/ag/api/projects', { cwd: newDir, name: '新测试区' });
  assert.equal(badAdd.status, 400);

  // 勾选 createIfMissing 后自动创建目录并写入 config.json，且插入到 openGamePrj 之前
  const okAdd = await callApi('POST', '/ag/api/projects', {
    cwd: newDir,
    name: '新测试区',
    createIfMissing: true,
  });
  assert.equal(okAdd.status, 201);
  const addedId = okAdd.json().project.id;
  assert.match(addedId, /^ws_[0-9a-f]{6}$/);
  assert.equal(fs.existsSync(newDir), true);
  assert.equal(okAdd.json().projects[0].id, addedId);
  assert.equal(okAdd.json().projects[1].id, 'openGamePrj');

  // 验证 config.json 中原有密钥字段未被破坏
  const savedCfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  assert.equal(savedCfg.ngrok_token, 'SECRET_TOKEN_KEEP');
  assert.equal(savedCfg.proxy_password, 'SECRET_PASS_KEEP');

  // 重复 ID 返回 409
  const dupAdd = await callApi('POST', '/ag/api/projects', { id: addedId, cwd: newDir });
  assert.equal(dupAdd.status, 409);

  // 移除工作区只移出 config，不删硬盘目录
  const delRes = await callApi('DELETE', '/ag/api/projects/' + addedId);
  assert.equal(delRes.status, 200);
  assert.equal(fs.existsSync(newDir), true);
  assert.equal(delRes.json().projects.some((p) => p.id === addedId), false);

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});



test('adapter session file tree, preview, edit conflict detection, create, rename, and trash APIs work end-to-end', async () => {
  const { Readable } = require('node:stream');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-files-api-'));
  const projDir = path.join(tmpDir, 'proj');
  const extraDir = path.join(tmpDir, 'assets');
  fs.mkdirSync(path.join(projDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(projDir, 'node_modules', 'pkg'), { recursive: true });
  fs.mkdirSync(extraDir, { recursive: true });

  fs.writeFileSync(path.join(projDir, 'README.md'), '# 项目说明\n初始内容', 'utf8');
  fs.writeFileSync(path.join(projDir, 'src', 'app.js'), 'console.log(1);\n', 'utf8');
  fs.writeFileSync(path.join(projDir, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]));
  fs.writeFileSync(path.join(projDir, 'data.bin'), Buffer.from([1, 2, 0, 3, 4]));

  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      extra_dirs: [extraDir],
      projects: [{ id: 'Demo', name: '演示工程', cwd: projDir }],
    },
  }));

  const adapter = createAntigravityAdapter({ configFile: cfgFile, disablePersistence: true });
  const s = adapter._internal.createSession({ projectId: 'Demo', title: '自定义标题会话' });
  assert.equal(s.title, '自定义标题会话');

  async function callApi(method, url, body) {
    const req = body !== undefined ? Readable.from([JSON.stringify(body)]) : Readable.from([]);
    req.method = method;
    req.url = url;
    let status = 0;
    const chunks = [];
    await adapter.handleRequest(req, {
      writeHead(code) { status = code; },
      end(chunk) { if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))); },
    });
    const buf = Buffer.concat(chunks);
    return { status, buf, json: () => JSON.parse(buf.toString('utf8')) };
  }

  // 1. roots 返回当前工作区 + extra_dirs
  const rootsRes = await callApi('GET', '/ag/api/sessions/' + s.id + '/files/roots');
  assert.equal(rootsRes.status, 200);
  assert.equal(rootsRes.json().roots.length, 2);

  // 2. tree 默认过滤 node_modules；showHidden=1 时可见
  const tree1 = await callApi('GET', '/ag/api/sessions/' + s.id + '/files/tree?root=0');
  assert.equal(tree1.status, 200);
  assert.equal(tree1.json().entries.some((e) => e.name === 'node_modules'), false);
  assert.ok(tree1.json().entries.some((e) => e.name === 'src' && e.isDir));

  const tree2 = await callApi('GET', '/ag/api/sessions/' + s.id + '/files/tree?root=0&showHidden=1');
  assert.equal(tree2.json().entries.some((e) => e.name === 'node_modules'), true);

  // 3. 读取 Markdown、图片、二进制文件
  const mdRes = await callApi('GET', '/ag/api/sessions/' + s.id + '/files/content?root=0&path=README.md');
  assert.equal(mdRes.status, 200);
  const mdData = mdRes.json();
  assert.equal(mdData.kind, 'text');
  assert.equal(mdData.isMarkdown, true);
  assert.equal(mdData.editable, true);

  const imgRes = await callApi('GET', '/ag/api/sessions/' + s.id + '/files/content?root=0&path=logo.png');
  assert.equal(imgRes.json().kind, 'image');
  assert.ok(imgRes.json().rawUrl.includes('/files/raw?'));
  const rawImg = await callApi('GET', imgRes.json().rawUrl);
  assert.equal(rawImg.status, 200);
  assert.equal(rawImg.buf[0], 0x89);

  const binRes = await callApi('GET', '/ag/api/sessions/' + s.id + '/files/content?root=0&path=data.bin');
  assert.equal(binRes.json().kind, 'binary');
  assert.equal(binRes.json().editable, false);

  // 4. 保存 + mtime 乐观锁冲突检测 + force 覆盖
  const save1 = await callApi('PUT', '/ag/api/sessions/' + s.id + '/files/content', {
    root: 0,
    path: 'README.md',
    content: '# 项目说明\n已修改',
    expectedMtimeMs: mdData.mtimeMs,
  });
  assert.equal(save1.status, 200);
  assert.equal(fs.readFileSync(path.join(projDir, 'README.md'), 'utf8'), '# 项目说明\n已修改');

  // 模拟过期 expectedMtimeMs（相差超过 500ms）触发 409 CONFLICT
  const conflict = await callApi('PUT', '/ag/api/sessions/' + s.id + '/files/content', {
    root: 0,
    path: 'README.md',
    content: '# 冲突覆盖',
    expectedMtimeMs: save1.json().mtimeMs - 5000,
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.json().code, 'CONFLICT');

  const forced = await callApi('PUT', '/ag/api/sessions/' + s.id + '/files/content', {
    root: 0,
    path: 'README.md',
    content: '# 强制覆盖成功',
    expectedMtimeMs: save1.json().mtimeMs - 5000,
    force: true,
  });
  assert.equal(forced.status, 200);
  assert.equal(fs.readFileSync(path.join(projDir, 'README.md'), 'utf8'), '# 强制覆盖成功');

  // 5. 新建文件（不覆盖同名）、重命名、移入 .trash
  const mkFile = await callApi('POST', '/ag/api/sessions/' + s.id + '/files/create', {
    root: 0,
    path: 'src/notes.md',
    type: 'file',
  });
  assert.equal(mkFile.status, 201);
  const mkDup = await callApi('POST', '/ag/api/sessions/' + s.id + '/files/create', {
    root: 0,
    path: 'src/notes.md',
    type: 'file',
  });
  assert.equal(mkDup.status, 409);

  const ren = await callApi('POST', '/ag/api/sessions/' + s.id + '/files/rename', {
    root: 0,
    path: 'src/notes.md',
    newName: 'todo.md',
  });
  assert.equal(ren.status, 200);
  assert.equal(ren.json().relPath, 'src/todo.md');

  const tr = await callApi('POST', '/ag/api/sessions/' + s.id + '/files/trash', {
    root: 0,
    path: 'src/todo.md',
  });
  assert.equal(tr.status, 200);
  assert.ok(tr.json().trashRelPath.startsWith('.trash/'));
  assert.equal(fs.existsSync(path.join(projDir, tr.json().trashRelPath)), true);

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});



test('T-016: discovers antigravity-cli top-level conversations (e.g. _QA_) by title/ft-role tag and binds /hub & dispatch', async () => {
  const { parsePbtxtTags } = require('./antigravity');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-cli-disc-'));
  const desktopDir = path.join(tmpDir, 'desktop');
  const cliDir = path.join(tmpDir, 'cli');
  const projDir = path.join(tmpDir, 'openGamePrj');
  const qaConvId = 'bb1b7a13-0d35-46b8-8def-02820754634d';
  const internalConvId = '2cfed3b5-795c-4aa7-b657-bb50df417a3d';

  fs.mkdirSync(projDir, { recursive: true });
  fs.mkdirSync(path.join(cliDir, 'conversations'), { recursive: true });
  fs.mkdirSync(path.join(cliDir, 'annotations'), { recursive: true });
  fs.mkdirSync(path.join(cliDir, 'cache'), { recursive: true });

  fs.writeFileSync(path.join(cliDir, 'conversations', qaConvId + '.db'), Buffer.from('QA_DB'));
  fs.writeFileSync(path.join(cliDir, 'annotations', qaConvId + '.pbtxt'), 'title:"_QA_ 测试与发行高手"\ntags:"ft-studio"\ntags:"ft-role:QA"\n');
  fs.writeFileSync(path.join(cliDir, 'cache', 'conversation_metadata.json'), JSON.stringify({
    conversations: {
      [internalConvId]: { is_internal: true, last_modified_time: '2026-12-05T21:00:00+08:00' },
      [qaConvId]: {
        is_internal: false,
        summary: { ID: qaConvId, Title: '_QA_ 测试与发行高手', Preview: '测试基线摸底', AppDataDir: 'antigravity-cli' },
        last_modified_time: '2026-12-05T21:16:00+08:00',
      },
    },
  }));

  assert.deepEqual(parsePbtxtTags('title:"x"\ntags:"ft-studio"\ntags:"ft-role:QA"'), ['ft-studio', 'ft-role:QA']);

  const projects = [
    { id: 'PM', name: '项目经理', aliases: ['_项目经理_'], cwd: projDir },
    { id: 'QA', name: '测试与发行高手', aliases: ['_QA_'], cwd: projDir },
    { id: 'openGamePrj', name: 'openGamePrj 根目录', cwd: projDir },
  ];
  // 防误匹配：equal 不应命中 QA，npm 不应命中 PM；ft-role:QA 最高优先级
  assert.equal(matchProjectForText('equal check with npm', '', projects, []).id, 'openGamePrj');
  assert.equal(matchProjectForText('随便标题', '', projects, ['ft-role:QA']).id, 'QA');

  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ antigravity: { projects } }));

  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    desktopDataDir: desktopDir,
    cliDataDir: cliDir,
    disablePersistence: true,
    disableAutoDriverTimer: true,
  });

  const cliConvs = adapter._internal.listCliDiskConversations();
  assert.equal(cliConvs.length, 1);
  assert.equal(cliConvs[0].id, qaConvId);
  assert.equal(cliConvs[0].projectId, 'QA');
  assert.equal(cliConvs[0].title, '_QA_ 测试与发行高手');

  // /hub 页面应自动把 QA 卡片绑定到该 CLI 会话（source=cli）
  let hubCode = 0, hubHtml = '';
  await adapter.handleRequest({ url: '/hub', method: 'GET' }, { writeHead(c) { hubCode = c; }, end(s) { hubHtml += s || ''; } });
  assert.equal(hubCode, 200);
  assert.ok(hubHtml.includes(qaConvId));
  assert.ok(hubHtml.includes('source=cli'));
  assert.ok(hubHtml.includes('有界自治驱动与夜班托管'));

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});



test('T-025: auto-driver converges via dispatch -> worker DONE -> PM GOAL_SATISFIED, enforces fuse & night log', async () => {
  const bus = require('./bus');
  const autoDriverMod = require('./auto-driver');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-driver-'));
  const brainDir = path.join(tmpDir, 'SimpleFileBrain');
  const inboxDir = path.join(brainDir, 'Agent_Inbox');
  const logFile = path.join(tmpDir, 'tmp', 'auto-driver-log.jsonl');
  const projDir = path.join(tmpDir, 'FeiTuTeamPrj');
  fs.mkdirSync(inboxDir, { recursive: true });
  fs.mkdirSync(projDir, { recursive: true });

  // 1. 验证夜班时段规则（22:00 - 10:00）
  assert.equal(autoDriverMod.resolveEffectiveMode('auto', new Date(2026, 11, 5, 22, 30).getTime()), 'night');
  assert.equal(autoDriverMod.resolveEffectiveMode('auto', new Date(2026, 11, 6, 8, 15).getTime()), 'night');
  assert.equal(autoDriverMod.resolveEffectiveMode('auto', new Date(2026, 11, 5, 14, 0).getTime()), 'day');
  assert.equal(autoDriverMod.resolveEffectiveMode('night', new Date(2026, 11, 5, 14, 0).getTime()), 'night');

  // 2. 验证夜班决策三段日志写入格式（问题描述 / 分析过程 / 决定）
  const nightFile = autoDriverMod.resolveNightLogFile(inboxDir, new Date(2026, 11, 5, 23, 0).getTime());
  autoDriverMod.appendNightDecisionRecord(nightFile, {
    ticketId: 'T-20261205-099',
    problem: '音频采样率选 44.1k 还是 48k',
    analysis: '三端浏览器均原生支持 44.1k 且体积更小',
    decision: '采用 44.1kHz OGG/MP3 双轨',
  });
  const nightDoc = fs.readFileSync(nightFile, 'utf8');
  assert.ok(nightDoc.includes('问题描述'));
  assert.ok(nightDoc.includes('分析过程'));
  assert.ok(nightDoc.includes('决定'));

  // 3. 跑通完整闭环：派发 -> 执行完工 -> 自动唤醒 PM -> PM 写 GOAL_SATISFIED 温和停机
  const t1 = bus.createTicket(inboxDir, { from: 'PM', to: 'FeiTuTeamPrj', priority: 'P0', title: '修复测试任务', detail: '执行测试' });
  bus.updateTicketStatus(inboxDir, t1.id, { status: 'DISPATCHED' });

  const mockSessions = new Map();
  const dispatched = [];
  let sidSeq = 1;
  const driver = autoDriverMod.createAutoDriver({
    getInboxDir: () => inboxDir,
    getProjects: () => [
      { id: 'PM', name: '项目经理', cwd: tmpDir },
      { id: 'FeiTuTeamPrj', name: '废土小队', cwd: projDir },
    ],
    dispatchRolePrompt: ({ roleId, prompt, ticketId }) => {
      const sid = 's_' + (sidSeq++);
      const sess = { id: sid, roleId, status: 'running' };
      mockSessions.set(sid, sess);
      dispatched.push({ sid, roleId, ticketId, prompt });
      return { sessionId: sid, cwd: roleId === 'PM' ? tmpDir : projDir, session: sess };
    },
    getSessionById: (sid) => mockSessions.get(sid) || null,
    cancelSession: (sid) => { const s = mockSessions.get(sid); if (s) s.status = 'idle'; },
    rootDir: tmpDir,
    logFile,
    disableTimer: true,
  });

  // 启动（不填 mission，直接执行已有 [DISPATCHED] 队列）
  const st0 = driver.start({ mode: 'day', maxTotalDispatches: 6, maxRetriesPerTicket: 2, maxConcurrency: 1 });
  assert.equal(st0.state.status, 'RUNNING');
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].roleId, 'FeiTuTeamPrj');
  assert.equal(dispatched[0].ticketId, t1.id);

  // 模拟执行角色完工：改 [DONE] 并投验收单给 PM
  bus.updateTicketStatus(inboxDir, t1.id, { status: 'DONE', reply: '单测全绿' });
  const tReview = bus.createTicket(inboxDir, { from: 'FeiTuTeamPrj', to: 'PM', priority: 'P0', title: '提请验收 ' + t1.id, detail: '请复核' });
  mockSessions.get(dispatched[0].sid).status = 'idle';

  // 下一拍：自动结算 worker 并唤醒 PM 验收
  driver.tick();
  assert.equal(dispatched.length, 2);
  assert.equal(dispatched[1].roleId, 'PM');

  // 模拟 PM 判定达标满意，写入 auto-driver-state.json（status = GOAL_SATISFIED）
  bus.updateTicketStatus(inboxDir, tReview.id, { status: 'DONE', reply: '验收 PASS' });
  const statePath = path.join(inboxDir, 'auto-driver-state.json');
  const curDisk = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  curDisk.status = 'GOAL_SATISFIED';
  curDisk.pmSummary = '全部工单验收通过，单测全绿。';
  fs.writeFileSync(statePath, JSON.stringify(curDisk, null, 2), 'utf8');
  mockSessions.get(dispatched[1].sid).status = 'idle';

  driver.tick();
  const finalSt = driver.getStatus();
  assert.equal(finalSt.state.status, 'GOAL_SATISFIED');
  assert.ok(finalSt.state.pmSummary.includes('验收通过'));
  assert.ok(finalSt.recentLogs.length >= 3);
  assert.equal(fs.existsSync(logFile), true);

  // 4. 验证白班遇 [PENDING] 自动暂停，夜班自动唤醒 PM 决策；以及超上限熔断与一键急停
  const tPend = bus.createTicket(inboxDir, { from: 'AssetDev', to: 'FeiTuTeamPrj', priority: 'P1', title: '待拍板方案', detail: '二选一' });
  const stDay = driver.start({ mode: 'day', maxTotalDispatches: 5, maxRetriesPerTicket: 2 });
  assert.equal(stDay.state.status, 'PAUSED_WAITING_HUMAN');
  assert.ok(stDay.state.humanNotice.includes(tPend.id));

  // 切夜班模式：遇 [PENDING] 不停，唤醒 PM 并带上夜班日志要求
  dispatched.length = 0;
  const stNight = driver.start({ mode: 'night', maxTotalDispatches: 5, maxRetriesPerTicket: 2 });
  assert.equal(stNight.state.status, 'RUNNING');
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].roleId, 'PM');
  assert.ok(dispatched[0].prompt.includes('夜班'));

  // 一键急停：立即取消活跃会话并停机
  const stStopped = driver.emergencyStop('测试急停');
  assert.equal(stStopped.state.status, 'STOPPED_BY_HUMAN');
  assert.equal(mockSessions.get(dispatched[0].sid).status, 'idle');

  // 超上限熔断测试（连续未完工触达单单重试上限）
  bus.updateTicketStatus(inboxDir, tPend.id, { status: 'DISPATCHED' });
  dispatched.length = 0;
  driver.start({ mode: 'day', maxTotalDispatches: 5, maxRetriesPerTicket: 1, maxConsecutiveFailures: 3 });
  assert.equal(dispatched.length, 1);
  // 会话结束但工单仍未改 DONE，已达 maxRetriesPerTicket=1 -> 熔断
  mockSessions.get(dispatched[0].sid).status = 'idle';
  driver.tick();
  assert.equal(driver.getStatus().state.status, 'FUSE_TRIPPED');

  driver.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('T-025 wave notify API maps roles, skips busy sessions, and handles DSH gracefully', async () => {
  const { Readable } = require('node:stream');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-notify-'));
  const projDir = path.join(tmpDir, 'proj');
  fs.mkdirSync(projDir, { recursive: true });
  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      projects: [{ id: 'QA', name: '测试与发行高手', cwd: projDir }],
    },
  }));

  const fakeProc = new EventEmitter();
  fakeProc.stdin = new PassThrough();
  fakeProc.stdout = new PassThrough();
  fakeProc.stderr = new PassThrough();
  fakeProc.killed = false;
  fakeProc.kill = () => { fakeProc.killed = true; fakeProc.emit('close', 0, null); };

  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    disablePersistence: true,
    disableAutoDriverTimer: true,
    spawnFn: () => fakeProc,
  });

  async function callApi(method, url, body) {
    const req = body !== undefined ? Readable.from([JSON.stringify(body)]) : Readable.from([]);
    req.method = method;
    req.url = url;
    let status = 0;
    let raw = '';
    await adapter.handleRequest(req, { writeHead(c) { status = c; }, end(s) { raw += s || ''; } });
    return { status, json: JSON.parse(raw) };
  }

  const mapRes = await callApi('GET', '/ag/api/roles/map');
  assert.equal(mapRes.status, 200);
  assert.ok(mapRes.json.roles.some((r) => r.roleId === 'QA'));
  assert.ok(mapRes.json.roles.some((r) => r.roleId === 'FeiTuCart' && r.platform === 'dsh'));

  // 首次波浪唤醒成功
  const n1 = await callApi('POST', '/ag/api/roles/QA/notify', { ticketId: 'T-20261205-099' });
  assert.equal(n1.status, 200);
  assert.equal(n1.json.status, 'notified');

  // 目标仍在运行中，再次唤醒自动跳过防并发冲突
  const n2 = await callApi('POST', '/ag/api/roles/QA/notify', { ticketId: 'T-20261205-099' });
  assert.equal(n2.status, 200);
  assert.equal(n2.json.status, 'skipped-busy');

  // DSH 角色优雅返回手动/Web 提示
  const nDsh = await callApi('POST', '/ag/api/roles/FeiTuCart/notify', { ticketId: 'T-20261205-024' });
  assert.equal(nDsh.status, 200);
  assert.equal(nDsh.json.status, 'dsh-manual-required');

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});



test('T-028: ignores historical detail STOP: GOAL_SATISFIED text and enforces runId-bound stop signals', () => {
  const bus = require('./bus');
  const autoDriverMod = require('./auto-driver');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-t028-bug-'));
  const inboxDir = path.join(tmpDir, 'SimpleFileBrain', 'Agent_Inbox');
  const teamDir = path.join(tmpDir, 'FeiTuTeamPrj');
  fs.mkdirSync(inboxDir, { recursive: true });
  fs.mkdirSync(teamDir, { recursive: true });

  // 复现 23:44 线上 2ms 误停现场：历史 [DONE] 工单 detail 中包含 STOP: GOAL_SATISFIED 说明文字
  const hist = bus.createTicket(inboxDir, {
    from: 'ToolsDev',
    to: 'PM',
    priority: 'P0',
    title: '历史交付说明',
    detail: '支持 PM 通过写入 auto-driver-state.json 或 STOP: GOAL_SATISFIED 温和停机',
  });
  bus.updateTicketStatus(inboxDir, hist.id, { status: 'DONE', reply: '历史验收 PASS' });

  const work = bus.createTicket(inboxDir, {
    from: 'PM',
    to: 'FeiTuTeamPrj',
    priority: 'P0',
    title: '商业资产紧急止血',
    detail: '修复商业资产泄漏',
  });
  bus.updateTicketStatus(inboxDir, work.id, { status: 'DISPATCHED' });

  const mockSessions = new Map();
  const dispatched = [];
  let seq = 1;
  const driver = autoDriverMod.createAutoDriver({
    getInboxDir: () => inboxDir,
    getProjects: () => [
      { id: 'PM', name: '项目经理', cwd: tmpDir },
      { id: 'FeiTuTeamPrj', name: '废土小队', cwd: teamDir },
    ],
    dispatchRolePrompt: ({ roleId, prompt, ticketId }) => {
      const sid = 's_' + (seq++);
      const sess = { id: sid, roleId, status: 'running' };
      mockSessions.set(sid, sess);
      dispatched.push({ sid, roleId, ticketId, prompt });
      return { sessionId: sid, cwd: teamDir, session: sess };
    },
    getSessionById: (sid) => mockSessions.get(sid) || null,
    cancelSession: (sid) => { const s = mockSessions.get(sid); if (s) s.status = 'idle'; },
    rootDir: tmpDir,
    disableTimer: true,
    disableCommandWatcher: true,
  });

  // 启动后绝不能被历史 detail 2ms 误停，必须真正派发 work
  const st = driver.start({ initiator: 'PM', mode: 'night', ticketIds: [work.id] });
  assert.equal(st.state.status, 'RUNNING');
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].roleId, 'FeiTuTeamPrj');
  assert.equal(dispatched[0].ticketId, work.id);

  // 错误 runId 的外部 signal 必须被拒绝（409）
  assert.throws(
    () => driver.applySignal({ runId: 'ad_wrong999', status: 'GOAL_SATISFIED' }),
    (err) => err && err.statusCode === 409
  );
  assert.equal(driver.getStatus().state.status, 'RUNNING');

  // 错误 runId 的 reply 标记也必须忽略
  bus.updateTicketStatus(inboxDir, hist.id, { reply: 'STOP[ad_old00000]: GOAL_SATISFIED' });
  driver.tick();
  assert.equal(driver.getStatus().state.status, 'RUNNING');

  // 精确匹配当前 runId 的 reply 标记 STOP[<runId>]: GOAL_SATISFIED 才合法停机
  bus.updateTicketStatus(inboxDir, hist.id, { reply: 'STOP[' + st.state.runId + ']: GOAL_SATISFIED' });
  driver.tick();
  assert.equal(driver.getStatus().state.status, 'GOAL_SATISFIED');

  driver.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('T-028: PM-initiated command bus (START -> worker DONE -> immediate PM preemption -> ADD_TICKETS QA -> SIGNAL) and scope isolation', () => {
  const bus = require('./bus');
  const autoDriverMod = require('./auto-driver');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-t028-cmd-'));
  const inboxDir = path.join(tmpDir, 'SimpleFileBrain', 'Agent_Inbox');
  const teamDir = path.join(tmpDir, 'FeiTuTeamPrj');
  const worldDir = path.join(tmpDir, 'FeiTuGameWorld');
  fs.mkdirSync(inboxDir, { recursive: true });
  fs.mkdirSync(teamDir, { recursive: true });
  fs.mkdirSync(worldDir, { recursive: true });

  // 造一张目标 P0 单 + 一张无关 P1 单（测试作用域隔离与抢占回唤 PM）
  const p0Ticket = bus.createTicket(inboxDir, { from: 'PM', to: 'FeiTuTeamPrj', priority: 'P0', title: 'P0 止血', detail: '止血' });
  bus.updateTicketStatus(inboxDir, p0Ticket.id, { status: 'DISPATCHED' });
  const p1Unrelated = bus.createTicket(inboxDir, { from: 'PM', to: 'FeiTuGameWorld', priority: 'P1', title: '无关 P1 任务', detail: '不要跑我' });
  bus.updateTicketStatus(inboxDir, p1Unrelated.id, { status: 'DISPATCHED' });

  const mockSessions = new Map();
  const dispatched = [];
  let seq = 1;
  const driver = autoDriverMod.createAutoDriver({
    getInboxDir: () => inboxDir,
    getProjects: () => [
      { id: 'PM', name: '项目经理', cwd: tmpDir },
      { id: 'QA', name: '测试与发行高手', cwd: tmpDir },
      { id: 'FeiTuTeamPrj', name: '废土小队', cwd: teamDir },
      { id: 'FeiTuGameWorld', name: '废土中的正义', cwd: worldDir },
    ],
    dispatchRolePrompt: ({ roleId, prompt, ticketId }) => {
      const sid = 's_' + (seq++);
      const sess = { id: sid, roleId, status: 'running' };
      mockSessions.set(sid, sess);
      dispatched.push({ sid, roleId, ticketId, prompt });
      return { sessionId: sid, cwd: roleId === 'FeiTuTeamPrj' ? teamDir : (roleId === 'FeiTuGameWorld' ? worldDir : tmpDir), session: sess };
    },
    getSessionById: (sid) => mockSessions.get(sid) || null,
    cancelSession: (sid) => { const s = mockSessions.get(sid); if (s) s.status = 'idle'; },
    rootDir: tmpDir,
    disableTimer: true,
    disableCommandWatcher: true,
  });

  const cmdFile = path.join(inboxDir, 'auto-driver-command.json');
  // 1. PM 通过 auto-driver-command.json 发起 START（带 mission + initiator: "PM" + priorityFilter: "P0_ONLY" + ticketIds）
  fs.writeFileSync(cmdFile, JSON.stringify({
    cmdId: 'cmd_start_1',
    action: 'START',
    initiator: 'PM',
    mission: '完成 FeiTuTeamPrj P0 商业资产止血并经 QA 复测',
    mode: 'night',
    priorityFilter: 'P0_ONLY',
    ticketIds: [p0Ticket.id],
    maxTotalDispatches: 8,
    maxConcurrency: 1,
  }, null, 2));

  const c1 = driver.processCommandFile();
  assert.equal(c1.result.ok, true);
  const runId = c1.result.runId;
  assert.ok(runId);
  // 重复调用不得二次消费
  assert.equal(driver.processCommandFile(), null);

  // initiator === 'PM' 跳过首轮自我回唤，第 1 轮直接派发 FeiTuTeamPrj（不碰无关 P1）
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].roleId, 'FeiTuTeamPrj');
  assert.equal(dispatched[0].ticketId, p0Ticket.id);

  // 2. 工人完工 [DONE] -> 即使仓库里还有其他工单，下一拍立即抢占回唤 PM 验收！
  bus.updateTicketStatus(inboxDir, p0Ticket.id, { status: 'DONE', reply: '已清除 38 份商业媒体' });
  mockSessions.get(dispatched[0].sid).status = 'idle';
  driver.tick();
  assert.equal(dispatched.length, 2);
  assert.equal(dispatched[1].roleId, 'PM');

  // 3. PM 验收轮写新 QA 复测单并通过 ADD_TICKETS 动态纳入作用域
  const qaTicket = bus.createTicket(inboxDir, { from: 'PM', to: 'QA', priority: 'P0', title: '复测 FeiTuTeamPrj 止血', detail: '复测' });
  bus.updateTicketStatus(inboxDir, qaTicket.id, { status: 'DISPATCHED' });
  fs.writeFileSync(cmdFile, JSON.stringify({
    cmdId: 'cmd_add_2',
    action: 'ADD_TICKETS',
    runId,
    ticketIds: [qaTicket.id],
  }, null, 2));
  const c2 = driver.processCommandFile();
  assert.equal(c2.result.ok, true);
  assert.ok(c2.result.scope.ticketIds.includes(qaTicket.id));

  // PM 本轮结束 -> 下一拍立刻派发 QA 复测！
  mockSessions.get(dispatched[1].sid).status = 'idle';
  driver.tick();
  assert.equal(dispatched.length, 3);
  assert.equal(dispatched[2].roleId, 'QA');
  assert.equal(dispatched[2].ticketId, qaTicket.id);

  // 4. QA 复测完工 -> 立刻再次抢占回唤 PM！
  bus.updateTicketStatus(inboxDir, qaTicket.id, { status: 'DONE', reply: 'QA 复测 PASS' });
  mockSessions.get(dispatched[2].sid).status = 'idle';
  driver.tick();
  assert.equal(dispatched.length, 4);
  assert.equal(dispatched[3].roleId, 'PM');

  // 5. PM 发送 SIGNAL (GOAL_SATISFIED) 收口停机
  fs.writeFileSync(cmdFile, JSON.stringify({
    cmdId: 'cmd_sig_3',
    action: 'SIGNAL',
    runId,
    status: 'GOAL_SATISFIED',
    summary: 'P0 商业止血开发与 QA 独立复测全部 PASS',
  }, null, 2));
  const c3 = driver.processCommandFile();
  assert.equal(c3.result.ok, true);
  assert.equal(driver.getStatus().state.status, 'GOAL_SATISFIED');
  // 全程未触碰无关的 P1 工单
  assert.equal(dispatched.some((d) => d.roleId === 'FeiTuGameWorld'), false);

  driver.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('T-028: notify-role.mjs detects desktop-only conversation needing read-only import and passes --add-dir', async () => {
  const { execFileSync } = require('node:child_process');
  // 使用真实仓库脚本运行 --dry-run 检查（零磁盘写入），验证输出字段完整
  const out = execFileSync(process.execPath, [
    path.join(__dirname, 'notify-role.mjs'),
    '--to', 'FeiTuTeamPrj',
    '--ticket', 'T-20261205-021',
    '--dry-run',
  ], { encoding: 'utf8', timeout: 10000 });
  const parsed = JSON.parse(out);
  assert.equal(parsed.status, 'planned-notify');
  assert.equal(parsed.roleId, 'FeiTuTeamPrj');
  assert.equal(typeof parsed.needsDesktopImport, 'boolean');
  assert.ok(Array.isArray(parsed.args));
  assert.ok(parsed.args.includes('--add-dir'));

  // 同时验证 auto-driver-cli.mjs status 在临时 inbox 下可用
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-cli-test-'));
  const cliOut = execFileSync(process.execPath, [
    path.join(__dirname, 'auto-driver-cli.mjs'),
    'status',
    '--inbox', tmpDir,
  ], { encoding: 'utf8', timeout: 10000 });
  const cliJson = JSON.parse(cliOut);
  assert.equal(cliJson.ok, true);
  assert.equal(cliJson.inboxDir, tmpDir);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('T-014: supports 13th role ArtDirector discovery and dynamic role count in /hub', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-art-'));
  const cliDir = path.join(tmpDir, 'cli');
  const projDir = path.join(tmpDir, 'openGamePrj');
  const artConvId = '0f130019-b55f-4a79-b68f-def924ea20e6';
  fs.mkdirSync(projDir, { recursive: true });
  fs.mkdirSync(path.join(cliDir, 'conversations'), { recursive: true });
  fs.mkdirSync(path.join(cliDir, 'annotations'), { recursive: true });
  fs.writeFileSync(path.join(cliDir, 'conversations', artConvId + '.db'), Buffer.from('ART_DB'));
  fs.writeFileSync(path.join(cliDir, 'annotations', artConvId + '.pbtxt'), 'title:"_ArtDirector_ 美术与 TA 高手"\n');

  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      projects: [
        { id: 'PM', name: '项目经理（总控）', aliases: ['_项目经理_'], cwd: projDir },
        { id: 'ArtDirector', name: '美术与 TA 高手', aliases: ['_美术与TA高手_', '_ArtDirector_', '美术', 'ft-role:ArtDirector'], cwd: projDir },
      ],
    },
  }));

  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    cliDataDir: cliDir,
    desktopDataDir: path.join(tmpDir, 'desktop'),
    disablePersistence: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
  });

  let hubHtml = '';
  await adapter.handleRequest({ url: '/hub', method: 'GET' }, { writeHead() {}, end(s) { hubHtml += s || ''; } });
  assert.ok(hubHtml.includes('3 角色全员覆盖'));
  assert.ok(hubHtml.includes(artConvId));
  assert.ok(hubHtml.includes('project=ArtDirector'));

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});



test('T-029: supports 14th role PM_Ops discovery, /hub reviewRoleId selector, and bus v2 ticket fields', async () => {
  const bus = require('./bus');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-t029-pmops-'));
  const cliDir = path.join(tmpDir, 'cli');
  const projDir = path.join(tmpDir, 'openGamePrj');
  const pmOpsConvId = 'b4d9941b-91db-4ab8-abe5-bb5b00ca26ce';
  fs.mkdirSync(projDir, { recursive: true });
  fs.mkdirSync(path.join(cliDir, 'conversations'), { recursive: true });
  fs.mkdirSync(path.join(cliDir, 'annotations'), { recursive: true });
  fs.writeFileSync(path.join(cliDir, 'conversations', pmOpsConvId + '.db'), Buffer.from('PMOPS_DB'));
  fs.writeFileSync(path.join(cliDir, 'annotations', pmOpsConvId + '.pbtxt'), 'title:"_执行PM_ 自治执行总控"\n');

  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      projects: [
        { id: 'PM', name: '项目经理（总控）', aliases: ['_项目经理_'], cwd: projDir },
        { id: 'PM_Ops', name: '执行PM', aliases: ['_执行PM_', '_PM_Ops_', '执行PM', 'PM_Ops', 'ft-role:PM_Ops'], cwd: projDir },
      ],
    },
  }));

  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    cliDataDir: cliDir,
    desktopDataDir: path.join(tmpDir, 'desktop'),
    disablePersistence: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
  });

  let mapRaw = '';
  await adapter.handleRequest({ url: '/ag/api/roles/map', method: 'GET' }, { writeHead() {}, end(s) { mapRaw += s || ''; } });
  const mapJson = JSON.parse(mapRaw);
  const pmOpsRow = mapJson.roles.find((r) => r.roleId === 'PM_Ops');
  assert.ok(pmOpsRow);
  assert.equal(pmOpsRow.conversationId, pmOpsConvId);
  assert.equal(pmOpsRow.source, 'cli');

  let hubHtml = '';
  await adapter.handleRequest({ url: '/hub', method: 'GET' }, { writeHead() {}, end(s) { hubHtml += s || ''; } });
  assert.ok(hubHtml.includes('adReviewRole'));
  assert.ok(hubHtml.includes('验收执行角色（默认 PM_Ops）'));
  assert.ok(hubHtml.includes('project=PM_Ops'));
  assert.ok(hubHtml.includes(pmOpsConvId));

  // 工单 v2 字段解析与向后兼容校验
  const inboxDir = path.join(tmpDir, 'Agent_Inbox');
  fs.mkdirSync(inboxDir, { recursive: true });
  const v2Sample = [
    '# 收件箱 — PM_Ops',
    '',
    '### [DONE] T-20261206-901 | 工单 v2 完整字段测试',
    '- **from**: ToolsDev',
    '- **to**: PM_Ops',
    '- **priority**: P0',
    '- **created**: 2026-12-06 18:10',
    '- **ref**: `proxy/bus.js`',
    '- **detail**: 解析 completed_at / score / review_swot',
    '- **acceptance**: 单测通过',
    '- **completed_at**: 2026-12-06 18:25',
    '- **score**: 96',
    '- **reply**: 已交付并通过全部验证',
    '- **review_swot**: S(优势): 零依赖向后兼容 | W(不足): 无',
    '  O(可复用机会): 全工作室复用 | T(风险/建议): 保持字段命名一致',
    '',
    '### [PENDING] T-20261206-902 | 占位符与旧格式兼容测试',
    '- **from**: QA',
    '- **to**: PM_Ops',
    '- **priority**: P1',
    '- **created**: 2026-12-06 18:12',
    '- **detail**: 模板占位不应误解析为数字分数',
    '- **score**: （发起人验收后打分 [0-100]，量化是否达预期）',
    '- **reply**: （待接收方完成后填写回执）',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(inboxDir, 'inbox-PM_Ops.md'), v2Sample, 'utf8');

  const parsed = bus.listAllTickets(inboxDir).tickets;
  const t901 = parsed.find((t) => t.id === 'T-20261206-901');
  const t902 = parsed.find((t) => t.id === 'T-20261206-902');
  assert.equal(t901.completed_at, '2026-12-06 18:25');
  assert.equal(t901.score, 96);
  assert.ok(t901.review_swot.includes('S(优势): 零依赖向后兼容'));
  assert.ok(t901.review_swot.includes('T(风险/建议): 保持字段命名一致'));
  assert.equal(t902.completed_at, '');
  assert.equal(t902.score, null);
  assert.equal(t902.review_swot, '');

  const updated = bus.updateTicketStatus(inboxDir, 'T-20261206-902', {
    status: 'DONE',
    completed_at: '2026-12-06 18:30',
    score: 92,
    review_swot: 'S: 清晰 | W: 无 | O: 可复用 | T: 低',
    reply: '验收 PASS',
  });
  assert.equal(updated.completed_at, '2026-12-06 18:30');
  assert.equal(updated.score, 92);
  assert.ok(updated.review_swot.includes('S: 清晰'));
  assert.throws(() => bus.updateTicketStatus(inboxDir, 'T-20261206-902', { score: 150 }));

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});



test('T-029: auto-driver routes reviews to PM_Ops by default, scans both inboxes, and falls back to PM when unmapped', () => {
  const bus = require('./bus');
  const autoDriverMod = require('./auto-driver');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-t029-route-'));
  const inboxDir = path.join(tmpDir, 'SimpleFileBrain', 'Agent_Inbox');
  const teamDir = path.join(tmpDir, 'FeiTuTeamPrj');
  fs.mkdirSync(inboxDir, { recursive: true });
  fs.mkdirSync(teamDir, { recursive: true });

  const work = bus.createTicket(inboxDir, { from: 'PM', to: 'FeiTuTeamPrj', priority: 'P0', title: '执行任务', detail: '实现功能' });
  bus.updateTicketStatus(inboxDir, work.id, { status: 'DISPATCHED' });

  const mockSessions = new Map();
  const dispatched = [];
  let seq = 1;
  let pmOpsMapped = true;

  const driver = autoDriverMod.createAutoDriver({
    getInboxDir: () => inboxDir,
    getProjects: () => [
      { id: 'PM', name: '项目经理（总控）', cwd: tmpDir },
      { id: 'PM_Ops', name: '执行PM', cwd: tmpDir },
      { id: 'FeiTuTeamPrj', name: '废土小队', cwd: teamDir },
    ],
    hasRoleSession: (roleId) => (roleId === 'PM_Ops' ? pmOpsMapped : true),
    dispatchRolePrompt: ({ roleId, prompt, ticketId }) => {
      const sid = 's_' + (seq++);
      const sess = { id: sid, roleId, status: 'running' };
      mockSessions.set(sid, sess);
      dispatched.push({ sid, roleId, ticketId, prompt });
      return { sessionId: sid, cwd: roleId === 'FeiTuTeamPrj' ? teamDir : tmpDir, session: sess };
    },
    getSessionById: (sid) => mockSessions.get(sid) || null,
    cancelSession: (sid) => { const s = mockSessions.get(sid); if (s) s.status = 'idle'; },
    rootDir: tmpDir,
    disableTimer: true,
    disableCommandWatcher: true,
  });

  // 1. 默认优先路由至 PM_Ops（不打扰顶层 PM）
  const st1 = driver.start({ initiator: 'PM', mode: 'day', ticketIds: [work.id] });
  assert.equal(st1.state.reviewRoleId, 'PM_Ops');
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].roleId, 'FeiTuTeamPrj');
  assert.ok(dispatched[0].prompt.includes('inbox-PM_Ops.md'));

  // 工人完工后抢占回唤 PM_Ops（而不是顶层 PM），且能识别投递在 inbox-PM.md 中的验收标记工单
  bus.updateTicketStatus(inboxDir, work.id, { status: 'DONE', completed_at: '2026-12-06 18:20', reply: '已完工' });
  const accInTopPm = bus.createTicket(inboxDir, {
    from: 'FeiTuTeamPrj',
    to: 'PM',
    priority: 'P0',
    title: '提请验收 ' + work.id,
    detail: '验收汇报',
  });
  mockSessions.get(dispatched[0].sid).status = 'idle';
  driver.tick();
  assert.equal(dispatched.length, 2);
  assert.equal(dispatched[1].roleId, 'PM_Ops');
  assert.ok(dispatched[1].prompt.includes(accInTopPm.id));
  assert.equal(dispatched.some((d) => d.roleId === 'PM'), false);

  // PM_Ops 在 inbox-PM_Ops.md 写入 STOP[<runId>]: GOAL_SATISFIED 合法停机
  const opsTicket = bus.createTicket(inboxDir, { from: 'ToolsDev', to: 'PM_Ops', priority: 'P0', title: '收口单', detail: '验收' });
  bus.updateTicketStatus(inboxDir, opsTicket.id, { status: 'DONE', reply: 'STOP[' + st1.state.runId + ']: GOAL_SATISFIED' });
  mockSessions.get(dispatched[1].sid).status = 'idle';
  driver.tick();
  assert.equal(driver.getStatus().state.status, 'GOAL_SATISFIED');

  // 2. 若当前环境未映射 PM_Ops 会话，自动平滑回退至 PM
  pmOpsMapped = false;
  dispatched.length = 0;
  const stFallback = driver.start({ initiator: 'HUMAN', mission: '回退检查', mode: 'day' });
  assert.equal(stFallback.state.reviewRoleId, 'PM');
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].roleId, 'PM');
  driver.emergencyStop('测试收尾');

  // 3. 显式指定 reviewRoleId: 'PM' 时即使 PM_Ops 可用也遵循指定值
  pmOpsMapped = true;
  dispatched.length = 0;
  const stExplicitPm = driver.start({ initiator: 'HUMAN', reviewRoleId: 'PM', mission: '显式顶层PM', mode: 'day' });
  assert.equal(stExplicitPm.state.reviewRoleId, 'PM');
  assert.equal(dispatched[0].roleId, 'PM');

  driver.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('T-031: sliceSessionMessages & searchSessionMessages handle cursor paging and optional tool search', () => {
  const { sliceSessionMessages, searchSessionMessages } = require('./antigravity');
  const list = [];
  for (let i = 0; i < 120; i++) {
    list.push({
      id: 'm_' + i,
      role: i % 2 === 0 ? 'user' : 'assistant',
      text: i === 5 ? '早期锚点消息 ALPHA_NEEDLE 在这里' : ('普通消息内容 #' + i),
      ts: 1700000000000 + i * 1000,
      tools: i === 12
        ? [{ name: 'run_command', parameters: { cmd: 'npm test' }, output: 'TOOL_ONLY_ERR_CODE_42', error: '' }]
        : [],
    });
  }
  // 注入内部历史提示条，应被搜索自动忽略
  list.push({ id: 'hist_div_1', role: 'system', text: 'ALPHA_NEEDLE 系统分割提示', ts: 1700000999000 });

  const tail = sliceSessionMessages(list, { limit: 30 });
  assert.equal(tail.messages.length, 30);
  assert.equal(tail.windowStart, 91);
  assert.equal(tail.windowEnd, 121);
  assert.equal(tail.hasMoreBefore, true);
  assert.equal(tail.hasMoreAfter, false);

  const prev = sliceSessionMessages(list, { before: 91, limit: 15 });
  assert.equal(prev.messages.length, 15);
  assert.equal(prev.windowStart, 76);
  assert.equal(prev.windowEnd, 91);
  assert.equal(prev.hasMoreBefore, true);
  assert.equal(prev.hasMoreAfter, true);

  const next = sliceSessionMessages(list, { after: 91, limit: 15 });
  assert.equal(next.messages.length, 15);
  assert.equal(next.windowStart, 91);
  assert.equal(next.windowEnd, 106);

  const around = sliceSessionMessages(list, { around: 5, limit: 30 });
  assert.equal(around.messages.length, 30);
  assert.equal(around.windowStart, 0);
  assert.equal(around.windowEnd, 30);
  assert.equal(around.messages[5].id, 'm_5');

  const rText = searchSessionMessages(list, 'alpha_needle', { includeTools: false });
  assert.equal(rText.totalMatches, 1);
  assert.equal(rText.matches[0].index, 5);
  assert.equal(rText.matches[0].id, 'm_5');
  assert.equal(rText.matches[0].matchedInTool, false);

  const rToolOff = searchSessionMessages(list, 'TOOL_ONLY_ERR_CODE_42', { includeTools: false });
  assert.equal(rToolOff.totalMatches, 0);
  const rToolOn = searchSessionMessages(list, 'TOOL_ONLY_ERR_CODE_42', { includeTools: true });
  assert.equal(rToolOn.totalMatches, 1);
  assert.equal(rToolOn.matches[0].index, 12);
  assert.equal(rToolOn.matches[0].matchedInTool, true);
});

test('T-031: /ag session paging & search HTTP endpoints, windowed SSE snapshot, and UI inline script syntax', async () => {
  const { Readable } = require('node:stream');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-t031-api-'));
  const projDir = path.join(tmpDir, 'proj');
  fs.mkdirSync(projDir, { recursive: true });
  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: { projects: [{ id: 'ToolsDev', name: '工具开发', cwd: projDir }] },
  }));

  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    disablePersistence: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
  });

  const sess = adapter._internal.createSession({ projectId: 'ToolsDev', title: '长会话测试' });
  for (let i = 0; i < 80; i++) {
    sess.messages.push({
      id: 'msg_' + i,
      role: i % 2 === 0 ? 'user' : 'assistant',
      text: i === 4 ? '远古关键锚点 FIND_ME_EARLY' : ('第 ' + i + ' 条对话记录'),
      ts: 1700000000000 + i * 1000,
      tools: i === 10 ? [{ name: 'run_command', parameters: { cmd: 'check' }, output: 'SECRET_TOOL_OUTPUT_99' }] : [],
    });
  }

  async function callApi(method, url) {
    const req = Readable.from([]);
    req.method = method;
    req.url = url;
    let status = 0;
    let raw = '';
    await adapter.handleRequest(req, { writeHead(c) { status = c; }, end(s) { raw += s || ''; } });
    return { status, raw };
  }

  const pageBefore = await callApi('GET', '/ag/api/sessions/' + sess.id + '/messages?before=50&limit=15');
  assert.equal(pageBefore.status, 200);
  const pb = JSON.parse(pageBefore.raw);
  assert.equal(pb.totalMessages, 80);
  assert.equal(pb.windowStart, 35);
  assert.equal(pb.windowEnd, 50);
  assert.equal(pb.messages.length, 15);

  const pageAround = await callApi('GET', '/ag/api/sessions/' + sess.id + '/messages?around=4&limit=30');
  const pa = JSON.parse(pageAround.raw);
  assert.equal(pa.windowStart, 0);
  assert.equal(pa.messages[4].id, 'msg_4');

  const s1 = JSON.parse((await callApi('GET', '/ag/api/sessions/' + sess.id + '/search?q=FIND_ME_EARLY')).raw);
  assert.equal(s1.totalMatches, 1);
  assert.equal(s1.matches[0].index, 4);

  const s2 = JSON.parse((await callApi('GET', '/ag/api/sessions/' + sess.id + '/search?q=SECRET_TOOL_OUTPUT_99&includeTools=0')).raw);
  assert.equal(s2.totalMatches, 0);

  const s3 = JSON.parse((await callApi('GET', '/ag/api/sessions/' + sess.id + '/search?q=SECRET_TOOL_OUTPUT_99&includeTools=1')).raw);
  assert.equal(s3.totalMatches, 1);
  assert.equal(s3.matches[0].index, 10);

  const sseReq = new EventEmitter();
  sseReq.method = 'GET';
  sseReq.url = '/ag/api/sessions/' + sess.id + '/events?limit=25';
  let sseBuf = '';
  await adapter.handleRequest(sseReq, {
    writeHead() {},
    write(chunk) { sseBuf += chunk; },
    end() {},
  });
  const snapLine = sseBuf.split('\n').find((l) => l.startsWith('data: '));
  const snapObj = JSON.parse(snapLine.slice(6));
  assert.equal(snapObj.messages.length, 25);
  assert.equal(snapObj.totalMessages, 80);
  assert.equal(snapObj.windowStart, 55);
  assert.equal(snapObj.hasMoreBefore, true);
  sseReq.emit('close');

  const html = readAgUiCombinedSource().all;
  assert.ok(html.includes('var(--chat-width, 85%)'));
  assert.ok(html.includes('id="rngChatWidth"'));
  assert.ok(html.includes('id="chatSearchBar"'));
  assert.ok(html.includes('id="chkSearchTools"'));
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(scriptMatch);
  new Function(scriptMatch[1]);

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});



test('T-033: atomic interrupt-send kills active process, marks old turn CANCELED, and starts new turn', async () => {
  const { Readable } = require('node:stream');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-t033-int-'));
  const projDir = path.join(tmpDir, 'proj');
  fs.mkdirSync(projDir, { recursive: true });
  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: { projects: [{ id: 'ToolsDev', name: '工具开发', cwd: projDir }] },
  }));

  const spawnedProcs = [];
  function makeMockProc() {
    const p = new EventEmitter();
    p.stdin = new PassThrough();
    p.stdout = new PassThrough();
    p.stderr = new PassThrough();
    p.killed = false;
    p.written = [];
    p.stdin.on('data', (c) => p.written.push(c.toString('utf8')));
    p.kill = () => {
      if (p.killed) return;
      p.killed = true;
      setImmediate(() => p.emit('close', null, 'SIGTERM'));
    };
    spawnedProcs.push(p);
    return p;
  }

  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    disablePersistence: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    interruptSettleMs: 10,
    spawnFn: makeMockProc,
  });

  const sess = adapter._internal.createSession({ projectId: 'ToolsDev', title: '插话原子测试' });

  async function callPost(url, body) {
    const req = Readable.from([JSON.stringify(body || {})]);
    req.method = 'POST';
    req.url = url;
    let status = 0;
    let raw = '';
    await adapter.handleRequest(req, { writeHead(c) { status = c; }, end(s) { raw += s || ''; } });
    return { status, json: JSON.parse(raw) };
  }

  // 空内容应返回 400
  const bad = await callPost('/ag/api/sessions/' + sess.id + '/interrupt-send', { content: '   ' });
  assert.equal(bad.status, 400);

  // 第 1 轮开始执行，模拟进行中的助手消息
  const r1 = await callPost('/ag/api/sessions/' + sess.id + '/message', { content: '第一轮慢任务' });
  assert.equal(r1.status, 200);
  assert.equal(spawnedProcs.length, 1);
  assert.equal(sess.status, 'running');
  adapter._internal.handleStreamEvent(sess, {
    event: 'step_update',
    step_update: { step_type: 'agent_response', text_delta: '正在执行旧任务...' },
  });
  const oldAssistant = sess.currentAssistantMsg;
  assert.ok(oldAssistant);

  // 调用原子 interrupt-send：应立即杀死旧进程、标记旧助手消息 CANCELED，并拉起新进程发送插话内容
  const r2 = await callPost('/ag/api/sessions/' + sess.id + '/interrupt-send', { content: '停下！先改这里' });
  assert.equal(r2.status, 200);
  assert.equal(r2.json.ok, true);
  assert.equal(r2.json.interrupted, true);
  assert.equal(r2.json.message.text, '停下！先改这里');
  assert.equal(spawnedProcs[0].killed, true);
  assert.ok(oldAssistant.status === 'INTERRUPTED' || oldAssistant.status === 'CANCELED');
  assert.equal(spawnedProcs.length, 2);
  assert.ok(spawnedProcs[1].written.join('').includes('停下！先改这里'));

  // 前端 UI 含 tools-group、pendingQueueBar、btnStopTurn 与 /interrupt-send 且内联 JS 无语法错误
  const html = readAgUiCombinedSource().all;
  assert.ok(html.includes('details.tools-group'));
  assert.ok(html.includes('id="pendingQueueBar"'));
  assert.ok(html.includes('id="btnStopTurn"'));
  assert.ok(html.includes('/interrupt-send'));
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(scriptMatch);
  new Function(scriptMatch[1]);

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});



test('T-20261207-001: Brotli/Gzip compression + ETag 304 on /ag & API, image upload endpoint, and v0.0.4.7 UI syntax', async () => {
  const zlib = require('node:zlib');
  const { Readable } = require('node:stream');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-v0047-'));
  const projDir = path.join(tmpDir, 'proj');
  fs.mkdirSync(projDir, { recursive: true });
  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: { projects: [{ id: 'ToolsDev', name: '工具开发', cwd: projDir }] },
  }));

  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    disablePersistence: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
  });

  async function callReq(method, url, headers, body) {
    const req = body !== undefined ? Readable.from([JSON.stringify(body)]) : Readable.from([]);
    req.method = method;
    req.url = url;
    req.headers = headers || {};
    let status = 0;
    let resHeaders = {};
    const chunks = [];
    await adapter.handleRequest(req, {
      writeHead(c, h) { status = c; resHeaders = h || {}; },
      end(b) { if (b) chunks.push(Buffer.isBuffer(b) ? b : Buffer.from(String(b), 'utf8')); },
    });
    return { status, headers: resHeaders, body: Buffer.concat(chunks) };
  }

  // 1. /ag 返回 Brotli 压缩 + ETag，携带 If-None-Match 返回 304
  const agBr = await callReq('GET', '/ag', { 'accept-encoding': 'gzip, deflate, br' });
  assert.equal(agBr.status, 200);
  assert.equal(agBr.headers['Content-Encoding'], 'br');
  assert.ok(agBr.headers['ETag']);
  const decompressedHtml = zlib.brotliDecompressSync(agBr.body).toString('utf8');
  assert.ok(agBr.body.length < Buffer.byteLength(decompressedHtml) * 0.45);
  assert.ok(decompressedHtml.includes('id="roleQuickList"'));
  assert.ok(decompressedHtml.includes('id="btnUploadImg"'));
  assert.ok(decompressedHtml.includes('/ag/assets/antigravity.css'));
  assert.ok(readAgUiCombinedSource().css.includes('md-table'));
  assert.ok(readAgUiCombinedSource().css.includes('code-lines'));

  const ag304 = await callReq('GET', '/ag', { 'accept-encoding': 'br', 'if-none-match': agBr.headers['ETag'] });
  assert.equal(ag304.status, 304);
  assert.equal(ag304.body.length, 0);

  // 2. 大 JSON 响应支持透明 Gzip 压缩
  const sess = adapter._internal.createSession({ projectId: 'ToolsDev', title: '压缩与传图验证' });
  for (let i = 0; i < 20; i++) {
    sess.messages.push({ id: 'm_' + i, role: 'assistant', text: '长文本压缩测试内容 '.repeat(20), ts: Date.now() + i });
  }
  const msgGz = await callReq('GET', '/ag/api/sessions/' + sess.id + '/messages?limit=20', { 'accept-encoding': 'gzip' });
  assert.equal(msgGz.status, 200);
  assert.equal(msgGz.headers['Content-Encoding'], 'gzip');
  const parsedMsgs = JSON.parse(zlib.gunzipSync(msgGz.body).toString('utf8'));
  assert.equal(parsedMsgs.messages.length, 20);

  // 3. 图片上传接口：写入 <cwd>/tmp/web-uploads/，拒绝非法 MIME
  const badMime = await callReq('POST', '/ag/api/sessions/' + sess.id + '/upload-image', {}, {
    name: 'bad.txt',
    mimeType: 'text/plain',
    dataBase64: Buffer.from('hello').toString('base64'),
  });
  assert.equal(badMime.status, 400);

  const png1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
  const up = await callReq('POST', '/ag/api/sessions/' + sess.id + '/upload-image', {}, {
    name: 'bug-shot.png',
    dataUrl: 'data:image/png;base64,' + png1x1,
  });
  assert.equal(up.status, 200);
  const upJson = JSON.parse(up.body.toString('utf8'));
  assert.equal(upJson.ok, true);
  assert.ok(upJson.relPath.startsWith('tmp/web-uploads/img_'));
  assert.equal(fs.existsSync(upJson.absPath), true);
  assert.ok(upJson.rawUrl.includes('/files/raw'));

  // 4. 验证 antigravity.html 引用外置 JS 且外置 JS 语法完整通过
  assert.ok(decompressedHtml.includes('/ag/assets/antigravity-client.js'));
  new Function(readAgUiCombinedSource().js);

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});



test('T-20261207-003: persisted RUNNING sanitization, Q&A outline API, graceful idle reload, and UI rail', async () => {
  const { Readable } = require('node:stream');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-v0048-'));
  const projDir = path.join(tmpDir, 'proj');
  fs.mkdirSync(projDir, { recursive: true });
  const cfgFile = path.join(tmpDir, 'config.json');
  const sessionsFile = path.join(tmpDir, 'ag_sessions.json');
  const reloadFlagFile = path.join(tmpDir, 'reload-proxy.flag');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: { projects: [{ id: 'ToolsDev', name: '工具开发', cwd: projDir }] },
  }));

  // 1. 写入含僵尸 RUNNING 消息与未完成工具调用的持久化会话文件，验证重启加载后自动清洗为 INTERRUPTED
  const staleSession = [{
    id: 'ag_stale_1',
    projectId: 'ToolsDev',
    projectName: '工具开发',
    cwd: projDir,
    title: '重启恢复测试',
    status: 'running',
    createdAt: Date.now() - 5000,
    updatedAt: Date.now() - 1000,
    messages: [
      { id: 'u1', role: 'user', text: '第一个问题：**如何优化渲染**？', ts: 1000 },
      { id: 'a1', role: 'assistant', text: '使用 `rAF` 节流与局部 DOM 更新即可。', status: 'SUCCESS', ts: 2000 },
      { id: 'hist_div_1', role: 'system', text: '分割线', ts: 2500 },
      { id: 'u2', role: 'user', text: '[附图路径：C:\\tmp\\a.png]\n为什么一直卡在思考中？', ts: 3000 },
      {
        id: 'a2',
        role: 'assistant',
        text: '',
        status: 'RUNNING',
        tools: [
          { stepIndex: 1, name: 'read_file', state: 'DONE', error: null },
          { stepIndex: 2, name: 'run_command', state: 'RUNNING', error: null },
        ],
        ts: 4000,
      },
    ],
  }];
  fs.writeFileSync(sessionsFile, JSON.stringify(staleSession, null, 2));

  // 同时直接单测 sanitizePersistedMessages 与 buildSessionOutline
  const sanitized = sanitizePersistedMessages(staleSession[0].messages);
  assert.equal(sanitized[4].status, 'INTERRUPTED');
  assert.equal(sanitized[4].tools[0].state, 'DONE');
  assert.equal(sanitized[4].tools[1].state, 'INTERRUPTED');

  const directOutline = buildSessionOutline(sanitized);
  assert.equal(directOutline.totalTurns, 2);
  assert.equal(directOutline.turns[0].msgIndex, 0);
  assert.equal(directOutline.turns[0].q, '第一个问题： 如何优化渲染 ？');
  assert.ok(directOutline.turns[0].a.includes('rAF'));
  assert.equal(directOutline.turns[1].msgIndex, 3);
  assert.ok(directOutline.turns[1].q.includes('[图片]'));
  assert.equal(directOutline.turns[1].a, '（该回合已中断）');

  let exitCalledWith = null;
  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    sessionsFile,
    reloadFlagFile,
    reloadPollMs: 40,
    reloadSettleMs: 0,
    reloadMaxWaitMs: 5000,
    exitFn: (code) => { exitCalledWith = code; },
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
  });

  // 确认持久化加载已把僵尸 RUNNING 清洗干净
  const restored = adapter._internal.sessions.get('ag_stale_1');
  assert.ok(restored);
  assert.equal(restored.status, 'idle');
  assert.equal(restored.messages[4].status, 'INTERRUPTED');
  assert.equal(restored.messages[4].tools[1].state, 'INTERRUPTED');

  async function callReq(method, url) {
    const req = Readable.from([]);
    req.method = method;
    req.url = url;
    req.headers = {};
    let status = 0;
    const chunks = [];
    await adapter.handleRequest(req, {
      writeHead(c) { status = c; },
      end(b) { if (b) chunks.push(Buffer.isBuffer(b) ? b : Buffer.from(String(b), 'utf8')); },
    });
    return { status, body: Buffer.concat(chunks).toString('utf8') };
  }

  // 2. GET /ag/api/sessions/:id/outline 接口返回准确问答目录
  const outlineRes = await callReq('GET', '/ag/api/sessions/ag_stale_1/outline');
  assert.equal(outlineRes.status, 200);
  const outlineJson = JSON.parse(outlineRes.body);
  assert.equal(outlineJson.ok, true);
  assert.equal(outlineJson.totalTurns, 2);
  assert.equal(outlineJson.turns[0].msgId, 'u1');
  assert.equal(outlineJson.turns[1].msgId, 'u2');

  // 3. 优雅空闲重载：会话处于 running 时等待不退出，切换 idle 后立刻写 consumedAt 并调用 exitFn(0)
  restored.status = 'running';
  fs.writeFileSync(reloadFlagFile, JSON.stringify({ requestedAt: Date.now(), reason: 'test-v0048' }));
  await new Promise((r) => setTimeout(r, 110));
  assert.equal(exitCalledWith, null);

  restored.status = 'idle';
  await new Promise((r) => setTimeout(r, 130));
  assert.equal(exitCalledWith, 0);
  const flagAfter = JSON.parse(fs.readFileSync(reloadFlagFile, 'utf8'));
  assert.ok(flagAfter.consumedAt > 0);
  assert.equal(flagAfter.forcedByTimeout, false);

  // 4. 前端 HTML 包含右侧问答轨控件与有效 ES5 脚本
  const html = readAgUiCombinedSource().all;
  assert.ok(html.includes('id="qaRail"'));
  assert.ok(html.includes('id="qaPreviewCard"'));
  assert.ok(html.includes('上一回合已中断'));
  const sm = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(sm);
  new Function(sm[1]);

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});


test('T-20261207-005: instant RUNNING assistant placeholder, close status sync, tool-only INTERRUPTED transcript, and watchdog -KeepProxyIfUp', async () => {
  const { EventEmitter } = require('events');
  const { PassThrough } = require('stream');

  // 1. parseTranscriptJsonl：仅有工具调用、无最终正文时应标为 INTERRUPTED 而非 SUCCESS
  const interruptedJsonl = [
    JSON.stringify({ step_index: 1, type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE', created_at: '2026-12-07T06:01:56Z', content: '<USER_REQUEST>\n帮我查一下\n</USER_REQUEST>' }),
    JSON.stringify({ step_index: 2, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-07T06:02:11Z', tool_calls: [{ name: 'run_command', args: { CommandLine: 'dir' } }] }),
  ].join('\n');
  const parsed = parseTranscriptJsonl(interruptedJsonl, null, 20);
  assert.equal(parsed.messages.length, 2);
  assert.equal(parsed.messages[1].role, 'assistant');
  assert.equal(parsed.messages[1].tools.length, 1);
  assert.equal(parsed.messages[1].status, 'INTERRUPTED');

  // 2. 后端发送即刻创建 RUNNING 占位助手气泡，后续 tool/delta/result 复用同一 id；进程异常退出通过 status 同步 assistantMessage
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-v0049-'));
  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: { projects: [{ id: 'ToolsDev', name: '工具开发', cwd: tmpDir }] },
  }));

  let lastProc = null;
  function fakeSpawn() {
    const proc = new EventEmitter();
    proc.stdin = new PassThrough();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.killed = false;
    proc.kill = () => {
      proc.killed = true;
      setImmediate(() => proc.emit('close', 1, 'SIGTERM'));
    };
    lastProc = proc;
    return proc;
  }

  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    sessionsFile: path.join(tmpDir, 'ag_sessions.json'),
    disablePersistence: true,
    disableReloadWatcher: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    desktopDataDir: path.join(tmpDir, 'desktop'),
    cliDataDir: path.join(tmpDir, 'cli'),
    spawnFn: fakeSpawn,
    agyBin: 'fake-agy',
    log: () => {},
  });

  async function callPost(urlPath, bodyObj) {
    const req = new PassThrough();
    req.method = 'POST';
    req.url = urlPath;
    req.headers = { 'content-type': 'application/json' };
    req.end(JSON.stringify(bodyObj));
    let status = 0;
    const chunks = [];
    await adapter.handleRequest(req, {
      writeHead(s) { status = s; },
      end(b) { if (b) chunks.push(Buffer.isBuffer(b) ? b : Buffer.from(String(b), 'utf8')); },
    });
    return { status, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  }

  const created = await callPost('/ag/api/sessions', { projectId: 'ToolsDev', title: 'v0049测试' });
  assert.equal(created.status, 201);
  const sid = created.json.session.id;

  // 连接 SSE 捕获 user / tool / delta / status 事件
  const sseChunks = [];
  const sseReq = new EventEmitter();
  sseReq.method = 'GET';
  sseReq.url = '/ag/api/sessions/' + sid + '/events?limit=20';
  sseReq.headers = {};
  const sseRes = {
    writeHead() {},
    write(chunk) { sseChunks.push(String(chunk)); },
    end() {},
  };
  await adapter.handleRequest(sseReq, sseRes);

  // 发送消息：在 agy 输出任何 stdout 之前，POST /message 就已返回 RUNNING 占位 assistantMessage
  const sent = await callPost('/ag/api/sessions/' + sid + '/message', { content: '测试秒出状态' });
  assert.equal(sent.status, 200);
  assert.ok(sent.json.assistantMessage && sent.json.assistantMessage.id);
  assert.equal(sent.json.assistantMessage.status, 'RUNNING');
  const placeholderId = sent.json.assistantMessage.id;

  // 推送 tool 事件，应复用同一 placeholderId，且之后进程异常退出（code=1）时通过 status 广播 INTERRUPTED
  lastProc.stdout.write(JSON.stringify({
    event: 'step_update',
    step_update: { step_index: 1, step_type: 'tool', state: 'ACTIVE', tool_name: 'run_command', tool_info: { name: 'run_command' } },
  }) + '\n');
  await new Promise((r) => setTimeout(r, 20));
  lastProc.emit('close', 1, null);
  await new Promise((r) => setTimeout(r, 20));

  const sseText = sseChunks.join('');
  assert.ok(sseText.includes('event: user\n'));
  assert.ok(sseText.includes('"assistantMessage"'));
  assert.ok(sseText.includes(placeholderId));
  assert.ok(sseText.includes('event: status\n'));
  assert.ok(sseText.includes('"INTERRUPTED"'));

  // 3. 核验看门狗隔离参数与前端 ES5 语法
  const startPs1 = fs.readFileSync(path.join(__dirname, '..', 'start_remote_all.ps1'), 'utf8');
  const watchPs1 = fs.readFileSync(path.join(__dirname, '..', 'watch-dsh-restart.ps1'), 'utf8');
  assert.ok(startPs1.includes('[switch]$KeepProxyIfUp'));
  assert.ok(watchPs1.includes('-KeepProxyIfUp'));

  const html = readAgUiCombinedSource().all;
  assert.ok(html.includes('thinking-line'));
  assert.ok(html.includes('正在启动并思考...'));
  assert.ok(html.includes('该回合在工具调用后已中断，未生成最终正文'));
  assert.ok(html.includes("mdEl.className = 'md'"));
  const sm = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(sm);
  new Function(sm[1]);

  sseReq.emit('close');
  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});


test('T-20261205-027: zero-token daily memory auto-archive hook, night-stop trigger, weekly PM reminder, and /hub UI', async () => {
  const { Readable } = require('node:stream');
  const memoryArchive = require('./memory-archive');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-t027-mem-'));
  const studioDir = path.join(tmpDir, 'studio');
  const inboxDir = path.join(studioDir, 'SimpleFileBrain', 'Agent_Inbox');
  const syncDir = path.join(studioDir, 'SimpleFileBrain', 'Human_AI_Sync_Info');
  const scriptDir = path.join(studioDir, 'FTAgentSkills', 'ft-multi-agent-game-studio', 'scripts');
  fs.mkdirSync(inboxDir, { recursive: true });
  fs.mkdirSync(syncDir, { recursive: true });
  fs.mkdirSync(scriptDir, { recursive: true });
  fs.writeFileSync(path.join(inboxDir, 'inbox-PM.md'), '# 收件箱 — PM\n', 'utf8');

  // 复制真实的 archive-daily-memory.mjs 到隔离临时工作室，实测零改动不建空目录 + 幂等归档
  const realScript = 'H:\\aiworks\\openGamePrj\\FTAgentSkills\\ft-multi-agent-game-studio\\scripts\\archive-daily-memory.mjs';
  const testScript = path.join(scriptDir, 'archive-daily-memory.mjs');
  fs.copyFileSync(realScript, testScript);

  const stateFile = path.join(tmpDir, 'mem-state.json');
  // 1. 测试 00:02 时不提前触发，00:10 时自动执行 --yesterday，且重复调用严格幂等跳过
  let mockNow = new Date(2026, 11, 7, 0, 2, 0).getTime();
  const archiver = memoryArchive.createMemoryArchiver({
    getInboxDir: () => inboxDir,
    stateFile,
    nowFn: () => mockNow,
    disableTimer: true,
    disableStartupCheck: true,
  });

  const before5 = await archiver.checkAndRunDailyAutoArchive('test-early');
  assert.equal(before5.skipped, true);
  assert.equal(before5.reason, 'before-00-05');

  mockNow = new Date(2026, 11, 7, 0, 10, 0).getTime();
  // 空同步目录（零改动日）跑真实归档脚本：应成功且不创建空 MemoryArchive 子目录
  const firstRun = await archiver.checkAndRunDailyAutoArchive('test-00-10');
  assert.equal(firstRun.ok, true);
  assert.equal(firstRun.date, '2026-12-06');
  assert.equal(fs.existsSync(path.join(studioDir, 'SimpleFileBrain', 'MemoryArchive', '2026', '12', 'W1')), false);

  // 第二次重复检测同一天：应幂等跳过
  const secondRun = await archiver.checkAndRunDailyAutoArchive('test-dup');
  assert.equal(secondRun.skipped, true);
  assert.equal(secondRun.reason, 'already-archived');
  archiver.shutdown();

  // 2. 放入真实同步文档，通过 adapter 的 HTTP API 测试 /ag/api/memory/* 与 /hub 按钮渲染
  fs.writeFileSync(path.join(syncDir, 'Agent同步状态-工具开发.md'), '# 工具开发同步状态\n测试归档内容 v1\n', 'utf8');
  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      inbox_dir: inboxDir,
      projects: [{ id: 'PM', name: '项目经理（总控）', cwd: studioDir }],
    },
  }));

  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    memoryArchiveStateFile: path.join(tmpDir, 'adapter-mem-state.json'),
    nowFn: () => new Date(2026, 11, 7, 15, 0, 0).getTime(),
    disablePersistence: true,
    disableReloadWatcher: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
  });

  async function callApi(method, url, body) {
    const req = body !== undefined ? Readable.from([JSON.stringify(body)]) : Readable.from([]);
    req.method = method;
    req.url = url;
    req.headers = {};
    let status = 0;
    const chunks = [];
    await adapter.handleRequest(req, {
      writeHead(c) { status = c; },
      end(b) { if (b) chunks.push(Buffer.isBuffer(b) ? b : Buffer.from(String(b), 'utf8')); },
    });
    const raw = Buffer.concat(chunks).toString('utf8');
    return { status, raw, json: raw.startsWith('{') ? JSON.parse(raw) : null };
  }

  const st1 = await callApi('GET', '/ag/api/memory/status');
  assert.equal(st1.status, 200);
  assert.equal(st1.json.scriptExists, true);
  assert.equal(st1.json.weekly.weekKey, '2026-12_W1');
  assert.equal(st1.json.weekly.due, true);

  const runRes = await callApi('POST', '/ag/api/memory/archive', { mode: 'today' });
  assert.equal(runRes.status, 200);
  assert.equal(runRes.json.ok, true);
  assert.equal(runRes.json.date, '2026-12-07');
  assert.equal(
    fs.existsSync(path.join(studioDir, 'SimpleFileBrain', 'MemoryArchive', '2026', '12', 'W1', 'agents', 'ToolsDev', 'ToolsDev_2026-12-07.md')),
    true
  );

  // 3. 测试「提醒 PM 生成本周记忆摘要」（在无真实 agy 子进程环境下通过 inbox-ticket 优雅降级送达）
  const pmSess = adapter._internal.createSession({ projectId: 'PM', title: 'PM' });
  pmSess.status = 'running'; // 模拟 PM 正忙，验证自动降级写 inbox-PM.md 周摘要提醒工单
  const remRes = await callApi('POST', '/ag/api/memory/remind-weekly', { roleId: 'PM' });
  assert.equal(remRes.status, 200);
  assert.equal(remRes.json.ok, true);
  assert.equal(remRes.json.deliveredVia, 'inbox-ticket');
  assert.ok(remRes.json.ticketId);
  const st2 = await callApi('GET', '/ag/api/memory/status');
  assert.equal(st2.json.weekly.remindedThisWeek, true);
  assert.equal(st2.json.weekly.due, false);

  // 4. 验证 /hub 页面包含长期记忆自动归档卡片与有效 ES5 脚本
  const hubRes = await callApi('GET', '/hub');
  assert.equal(hubRes.status, 200);
  assert.ok(hubRes.raw.includes('id="memoryArchiveBox"'));
  assert.ok(hubRes.raw.includes('id="memRunBtn"'));
  assert.ok(hubRes.raw.includes('id="memWeeklyBtn"'));
  assert.ok(hubRes.raw.includes('/ag/assets/hub-client.js'));
  const hubClientJs = fs.readFileSync(path.join(__dirname, 'web', 'hub-client.js'), 'utf8');
  new Function(hubClientJs);

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});



test('T-20261207-008: workspace grouping by cwd, default workspace persistence, workspace file routes, and Projects tree UI', async () => {
  const { Readable } = require('node:stream');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-v00411-ws-'));
  const rootDir = path.join(tmpDir, 'openGamePrj');
  const subGameDir = path.join(rootDir, 'FeiTuGameWorld');
  const customDir = path.join(tmpDir, 'CustomLab');
  fs.mkdirSync(subGameDir, { recursive: true });
  fs.mkdirSync(customDir, { recursive: true });
  fs.writeFileSync(path.join(customDir, 'hello.txt'), 'CUSTOM_WS_FILE_OK', 'utf8');

  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      projects: [
        { id: 'PM', name: '项目经理', cwd: rootDir },
        { id: 'ToolsDev', name: '工具开发', cwd: rootDir },
        { id: 'FeiTuGameWorld', name: '废土中的正义', cwd: subGameDir },
        { id: 'CustomLab', name: '自定义实验室', cwd: customDir },
        { id: 'openGamePrj', name: 'openGamePrj 根目录', cwd: rootDir },
      ],
    },
  }));

  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    disablePersistence: true,
    disableReloadWatcher: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
  });

  async function callApi(method, url, body) {
    const req = body !== undefined ? Readable.from([JSON.stringify(body)]) : Readable.from([]);
    req.method = method;
    req.url = url;
    req.headers = {};
    let status = 0;
    const chunks = [];
    await adapter.handleRequest(req, {
      writeHead(c) { status = c; },
      end(b) { if (b) chunks.push(Buffer.isBuffer(b) ? b : Buffer.from(String(b), 'utf8')); },
    });
    const raw = Buffer.concat(chunks).toString('utf8');
    return { status, raw, json: raw.startsWith('{') ? JSON.parse(raw) : null };
  }

  // 1. 按真实 cwd 归并工作区：PM/ToolsDev/openGamePrj 归入同一个 openGamePrj 且排第 1 位为默认工作区
  const ws1 = await callApi('GET', '/ag/api/workspaces');
  assert.equal(ws1.status, 200);
  assert.equal(ws1.json.workspaces.length, 3);
  assert.equal(ws1.json.workspaces[0].id, 'openGamePrj');
  assert.equal(ws1.json.workspaces[0].isDefault, true);
  assert.equal(ws1.json.defaultWorkspaceId, 'openGamePrj');
  assert.ok(ws1.json.workspaces[0].roleIds.includes('ToolsDev'));
  assert.ok(ws1.json.workspaces[0].roleIds.includes('PM'));

  // 2. 切换默认工作区为 CustomLab 并持久化到 config.json
  const setDef = await callApi('POST', '/ag/api/workspaces/default', { workspaceId: 'CustomLab' });
  assert.equal(setDef.status, 200);
  assert.equal(setDef.json.defaultWorkspaceId, 'CustomLab');
  assert.equal(setDef.json.workspaces.find((w) => w.id === 'CustomLab').isDefault, true);
  const savedCfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  assert.equal(savedCfg.antigravity.default_workspace_id, 'CustomLab');

  // 3. 无需先开会话，直接通过 /ag/api/workspaces/:wsId/files/* 读取工作区目录与文件
  const rootsRes = await callApi('GET', '/ag/api/workspaces/CustomLab/files/roots');
  assert.equal(rootsRes.status, 200);
  assert.ok(rootsRes.json.roots.length >= 1);
  const treeRes = await callApi('GET', '/ag/api/workspaces/CustomLab/files/tree?root=0&path=');
  assert.equal(treeRes.status, 200);
  assert.ok(treeRes.json.entries.some((e) => e.name === 'hello.txt'));
  const fileRes = await callApi('GET', '/ag/api/workspaces/CustomLab/files/content?root=0&path=hello.txt');
  assert.equal(fileRes.status, 200);
  assert.equal(fileRes.json.content, 'CUSTOM_WS_FILE_OK');

  // 4. 保护主工作区 openGamePrj 不可误删；移除 CustomLab 后磁盘文件完好且默认工作区回落至首项
  const delRoot = await callApi('DELETE', '/ag/api/workspaces/openGamePrj');
  assert.equal(delRoot.status, 400);
  const delCustom = await callApi('DELETE', '/ag/api/workspaces/CustomLab');
  assert.equal(delCustom.status, 200);
  assert.equal(delCustom.json.defaultWorkspaceId, 'openGamePrj');
  assert.equal(fs.existsSync(path.join(customDir, 'hello.txt')), true);

  // 5. 验证前端包含桌面 AG 工作区树结构与有效 ES5 脚本
  const html = readAgUiCombinedSource().all;
  assert.ok(html.includes('id="wsTree"'));
  assert.ok(html.includes('id="tabProjects"'));
  assert.ok(html.includes('id="tabQuick"'));
  assert.ok(html.includes('id="btnQuickDefault"'));
  assert.ok(html.includes('data-ws-menu'));
  assert.ok(html.includes('id="drawerResizer"'));
  const sm = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(sm);
  new Function(sm[1]);

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});


test('T-20261207-010: decoupled workspaces config, subdirectory rollup, internal/untitled ghost filtering, and drawer resizer + 2-button menu', async () => {
  const { Readable } = require('node:stream');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-v00412-'));
  const rootDir = path.join(tmpDir, 'openGamePrj');
  const subDir = path.join(rootDir, 'FeiTuGameWorld');
  const cliDir = path.join(tmpDir, 'cli');
  const deskDir = path.join(tmpDir, 'desktop');
  fs.mkdirSync(subDir, { recursive: true });
  fs.mkdirSync(path.join(cliDir, 'cache'), { recursive: true });
  fs.mkdirSync(path.join(cliDir, 'conversations'), { recursive: true });
  fs.mkdirSync(path.join(deskDir, 'conversations'), { recursive: true });
  fs.mkdirSync(path.join(deskDir, 'annotations'), { recursive: true });

  const realId = '44a85be7-1111-4111-8111-111111111111';
  const ghostInternalId = '92977551-2222-4222-8222-222222222222';
  const ghostCmdId = '6d16224b-3333-4333-8333-333333333333';
  fs.writeFileSync(path.join(deskDir, 'conversations', realId + '.db'), Buffer.from('REAL'));
  fs.writeFileSync(path.join(deskDir, 'annotations', realId + '.pbtxt'), 'title:"_项目经理_"\n');
  fs.writeFileSync(path.join(deskDir, 'conversations', ghostInternalId + '.db'), Buffer.from('GHOST1'));
  fs.writeFileSync(path.join(cliDir, 'conversations', ghostInternalId + '.db'), Buffer.from('GHOST1'));
  fs.writeFileSync(path.join(cliDir, 'cache', 'conversation_metadata.json'), JSON.stringify({
    conversations: {
      [realId]: { is_internal: false, summary: { Title: '_项目经理_', WorkspaceURIs: ['file:///' + rootDir.replace(/\\/g, '/')] } },
      [ghostInternalId]: { is_internal: true, summary: { Title: '', Preview: 'internal subagent' } },
    },
  }));

  const sessionsFile = path.join(tmpDir, 'ag_sessions.json');
  fs.writeFileSync(sessionsFile, JSON.stringify([
    { id: 's_real', projectId: 'PM', cwd: rootDir, conversationId: realId, title: '_项目经理_', updatedAt: Date.now() },
    { id: 's_ghost1', projectId: 'openGamePrj', cwd: rootDir, conversationId: ghostInternalId, title: '(未命名)', updatedAt: Date.now() - 100 },
    { id: 's_ghost2', projectId: 'openGamePrj', cwd: rootDir, conversationId: ghostCmdId, title: 'Run powershell command: Get-ChildItem', updatedAt: Date.now() - 200 },
  ]));

  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      workspaces: [{ id: 'openGamePrj', name: 'openGamePrj', cwd: rootDir }],
      projects: [
        { id: 'PM', name: '项目经理', cwd: rootDir },
        { id: 'FeiTuGameWorld', name: '废土中的正义', cwd: subDir },
        { id: 'openGamePrj', name: 'openGamePrj 根目录', cwd: rootDir },
      ],
    },
  }));

  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    sessionsFile,
    cliDataDir: cliDir,
    desktopDataDir: deskDir,
    execFileFn: (b, a, o, cb) => cb(null, '', ''),
    disableReloadWatcher: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
  });

  async function callApi(method, url) {
    const req = Readable.from([]);
    req.method = method;
    req.url = url;
    req.headers = {};
    let status = 0;
    const chunks = [];
    await adapter.handleRequest(req, {
      writeHead(c) { status = c; },
      end(b) { if (b) chunks.push(Buffer.isBuffer(b) ? b : Buffer.from(String(b), 'utf8')); },
    });
    return { status, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  }

  // 1. 仅返回 1 个真实项目 openGamePrj，子目录角色 FeiTuGameWorld 自动归口到其 roleIds
  const wsRes = await callApi('GET', '/ag/api/workspaces');
  assert.equal(wsRes.json.workspaces.length, 1);
  assert.equal(wsRes.json.workspaces[0].id, 'openGamePrj');
  assert.ok(wsRes.json.workspaces[0].roleIds.includes('FeiTuGameWorld'));
  assert.ok(wsRes.json.workspaces[0].roleIds.includes('PM'));

  // 2. 启动加载已自动清洗 2 条内部幽灵持久化会话，默认列表绝不出现 (未命名) 与 Run powershell command
  const convDefault = await callApi('GET', '/ag/api/conversations');
  assert.equal(convDefault.json.sessions.length, 1);
  assert.equal(convDefault.json.sessions[0].id, 's_real');
  assert.equal(convDefault.json.cliConversations.some((c) => c.id === ghostInternalId), false);
  assert.equal(convDefault.json.desktopConversations.some((c) => c.id === ghostInternalId), false);

  // 3. 显式 ?includeInternal=1 可按需展示内部会话
  const convInc = await callApi('GET', '/ag/api/conversations?includeInternal=1');
  assert.equal(convInc.json.cliConversations.some((c) => c.id === ghostInternalId), true);

  // 4. 前端包含左侧拖拽缩放手柄与 ⋯ 弹出菜单
  const html = readAgUiCombinedSource().all;
  assert.ok(html.includes('id="drawerResizer"'));
  assert.ok(html.includes('id="wsMenuPop"'));
  assert.ok(html.includes('data-ws-menu-action="toggle-internal"'));

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});


test('T-20261207-012: orphan brain filter, hide/unhide API without deleting db, error summary fields, and collapse rail + status dots UI', async () => {
  const { Readable } = require('node:stream');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-v00413-'));
  const rootDir = path.join(tmpDir, 'openGamePrj');
  const cliDir = path.join(tmpDir, 'cli');
  const deskDir = path.join(tmpDir, 'desktop');
  const orphanId = '9e9e7e7f-d2b5-47d1-971f-ff8f1df51f6e';
  const testDbId = '8201f7cc-74d9-419c-9772-5629dd803335';
  fs.mkdirSync(rootDir, { recursive: true });
  fs.mkdirSync(path.join(cliDir, 'brain', orphanId, '.system_generated', 'logs'), { recursive: true });
  fs.mkdirSync(path.join(cliDir, 'brain', testDbId, '.system_generated', 'logs'), { recursive: true });
  fs.mkdirSync(path.join(cliDir, 'conversations'), { recursive: true });

  // 仅剩 brain/ 日志、无 .db 且无 .pbtxt 的孤儿测试残影（Reply with exactly: OK_AGY）
  fs.writeFileSync(
    path.join(cliDir, 'brain', orphanId, '.system_generated', 'logs', 'transcript.jsonl'),
    JSON.stringify({ step_index: 0, type: 'USER_INPUT', source: 'USER_EXPLICIT', content: '<USER_REQUEST>\nReply with exactly: OK_AGY\n</USER_REQUEST>' }) + '\n'
  );
  // 带真实 .db 的早期测试会话（hi,说下当前的进展）
  const testDbPath = path.join(cliDir, 'conversations', testDbId + '.db');
  fs.writeFileSync(testDbPath, Buffer.from('REAL_TEST_DB'));
  fs.writeFileSync(
    path.join(cliDir, 'brain', testDbId, '.system_generated', 'logs', 'transcript.jsonl'),
    JSON.stringify({ step_index: 0, type: 'USER_INPUT', source: 'USER_EXPLICIT', content: '<USER_REQUEST>\nhi,说下当前的进展\n</USER_REQUEST>' }) + '\n'
  );

  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      workspaces: [{ id: 'openGamePrj', name: 'openGamePrj', cwd: rootDir }],
      projects: [{ id: 'ToolsDev', name: '工具开发', cwd: rootDir }, { id: 'openGamePrj', name: 'openGamePrj', cwd: rootDir }],
    },
  }));

  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    cliDataDir: cliDir,
    desktopDataDir: deskDir,
    execFileFn: (b, a, o, cb) => cb(null, '', ''),
    disablePersistence: true,
    disableReloadWatcher: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
  });

  async function callApi(method, url, body) {
    const req = body !== undefined ? Readable.from([JSON.stringify(body)]) : Readable.from([]);
    req.method = method;
    req.url = url;
    req.headers = {};
    let status = 0;
    const chunks = [];
    await adapter.handleRequest(req, {
      writeHead(c) { status = c; },
      end(b) { if (b) chunks.push(Buffer.isBuffer(b) ? b : Buffer.from(String(b), 'utf8')); },
    });
    return { status, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  }

  // 1. 无 .db 的孤儿 brain 残影被默认过滤，而有真实 .db 的会话保留
  const c1 = await callApi('GET', '/ag/api/conversations');
  assert.equal(c1.json.cliConversations.some((c) => c.id === orphanId), false);
  assert.equal(c1.json.cliConversations.some((c) => c.id === testDbId), true);

  // 2. 一键隐藏早期测试会话：列表消失、磁盘 .db 绝不删除、?includeInternal=1 可见 isHidden 并可恢复
  const hideRes = await callApi('POST', '/ag/api/conversations/hide', { conversationId: testDbId, hidden: true });
  assert.equal(hideRes.status, 200);
  assert.equal(fs.existsSync(testDbPath), true);
  const c2 = await callApi('GET', '/ag/api/conversations');
  assert.equal(c2.json.cliConversations.some((c) => c.id === testDbId), false);
  const c2Inc = await callApi('GET', '/ag/api/conversations?includeInternal=1');
  const hiddenRow = c2Inc.json.cliConversations.find((c) => c.id === testDbId);
  assert.ok(hiddenRow && hiddenRow.isHidden === true);

  await callApi('POST', '/ag/api/conversations/hide', { conversationId: testDbId, hidden: false });
  const c3 = await callApi('GET', '/ag/api/conversations');
  assert.equal(c3.json.cliConversations.some((c) => c.id === testDbId), true);

  // 3. 会话摘要准确暴露 hasError / lastTurnStatus 供小黄点通知使用
  const sErr = adapter._internal.createSession({ projectId: 'ToolsDev', title: '_工具开发_' });
  sErr.messages.push({ id: 'm_err', role: 'assistant', text: '', status: 'INTERRUPTED', error: '进程退出（code=1）', ts: Date.now() });
  const c4 = await callApi('GET', '/ag/api/conversations');
  const sSum = c4.json.sessions.find((x) => x.id === sErr.id);
  assert.equal(sSum.hasError, true);
  assert.equal(sSum.lastTurnStatus, 'INTERRUPTED');
  assert.ok(sSum.lastTurnError.includes('code=1'));

  // 4. 前端包含折叠按钮、1s 递进点动画、未读绿点与异常黄点，且内联 ES5 语法有效
  const html = readAgUiCombinedSource().all;
  assert.ok(html.includes('id="btnCollapseDrawer"'));
  assert.ok(html.includes('@keyframes runDotsAnim'));
  assert.ok(html.includes('.dot.unread'));
  assert.ok(html.includes('.dot.warn'));
  const sm = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(sm);
  new Function(sm[1]);

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('T-20261207-014: purge no-db orphan adapter sessions, disable SSE requestTimeout, topbar alert jump pill, click-to-clear badges, and hover-only ⋮ menu', async () => {
  const { Readable } = require('node:stream');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-v00414-'));
  const rootDir = path.join(tmpDir, 'openGamePrj');
  const cliDir = path.join(tmpDir, 'cli');
  const deskDir = path.join(tmpDir, 'desktop');
  const realId = '789166ef-a46a-411d-8c1b-eaf21f41fe76';
  const orphanSessConvId = '9e9e7e7f-d2b5-47d1-971f-ff8f1df51f6e';
  fs.mkdirSync(rootDir, { recursive: true });
  fs.mkdirSync(path.join(cliDir, 'conversations'), { recursive: true });
  fs.writeFileSync(path.join(cliDir, 'conversations', realId + '.db'), Buffer.from('REAL_DB'));

  const sessionsFile = path.join(tmpDir, 'ag_sessions.json');
  fs.writeFileSync(sessionsFile, JSON.stringify([
    { id: 's_real', projectId: 'ToolsDev', cwd: rootDir, conversationId: realId, title: '_工具开发_', updatedAt: Date.now() },
    { id: 's_orphan', projectId: 'openGamePrj', cwd: rootDir, conversationId: orphanSessConvId, title: 'Reply with exactly: OK_AGY', updatedAt: Date.now() - 500 },
  ]));

  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      workspaces: [{ id: 'openGamePrj', name: 'openGamePrj', cwd: rootDir }],
      projects: [{ id: 'ToolsDev', name: '工具开发', cwd: rootDir }, { id: 'openGamePrj', name: 'openGamePrj', cwd: rootDir }],
    },
  }));

  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    sessionsFile,
    cliDataDir: cliDir,
    desktopDataDir: deskDir,
    execFileFn: (b, a, o, cb) => cb(null, '', ''),
    disableReloadWatcher: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
  });

  // 1. 启动自动清洗 ag_sessions.json 中无 .db 的孤儿会话并落盘
  const req = Readable.from([]);
  req.method = 'GET';
  req.url = '/ag/api/conversations';
  req.headers = {};
  const chunks = [];
  await adapter.handleRequest(req, {
    writeHead() {},
    end(b) { if (b) chunks.push(Buffer.isBuffer(b) ? b : Buffer.from(String(b), 'utf8')); },
  });
  const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  assert.equal(payload.sessions.some((s) => s.id === 's_real'), true);
  assert.equal(payload.sessions.some((s) => s.id === 's_orphan'), false);
  const persistedAfter = JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
  assert.equal(persistedAfter.some((s) => s.id === 's_orphan'), false);

  // 2. server.js 禁用 Node.js 5 分钟 requestTimeout 保护 SSE 长流
  const srvSrc = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  assert.ok(srvSrc.includes('server.requestTimeout = 0'));

  // 3. 前端包含顶栏跳转胶囊、点消黄绿徽标、悬停竖三点菜单、2.5s 防抖断连逻辑与 ↑/↓ 20 条输入历史且 ES5 语法有效
  const html = readAgUiCombinedSource().all;
  assert.ok(html.includes('id="btnNextAlert"'));
  assert.ok(html.includes('acknowledgeSessionAlerts'));
  assert.ok(html.includes('data-sess-menu='));
  assert.ok(html.includes('scheduleServerDisconnected'));
  assert.ok(html.includes('ag_input_history'));
  assert.ok(html.includes('pushInputHistory'));
  const sm = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(sm);
  new Function(sm[1]);

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('T-20261207-016: manual session & workspace ordering (no auto-jump) and idle session ignores cli active keepalive status', () => {
  const html = readAgUiCombinedSource().all;
  assert.ok(html.includes('ag_ws_order'));
  assert.ok(html.includes('ag_sess_order'));
  assert.ok(html.includes('applyManualOrder'));
  assert.ok(html.includes('initDrawerDragSort'));
  assert.ok(html.includes('data-drag-sess='));
  assert.ok(html.includes('data-drag-ws='));
  assert.equal(html.includes("isRunning: cc.status === 'active'"), false);
  const sm = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(sm);
  new Function(sm[1]);
});

test('POST /ag/api/workspaces/:wsId/open-dir opens Windows Explorer on host and mobile client shows friendly toast', async () => {
  const { Readable } = require('node:stream');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-open-dir-'));
  const rootDir = path.join(tmpDir, 'openGamePrj');
  fs.mkdirSync(rootDir, { recursive: true });
  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      workspaces: [{ id: 'openGamePrj', name: 'openGamePrj', cwd: rootDir }],
      projects: [{ id: 'openGamePrj', name: 'openGamePrj', cwd: rootDir }],
    },
  }));
  const openedPaths = [];
  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    openDirFn: (dir) => { openedPaths.push(dir); },
    execFileFn: (b, a, o, cb) => cb(null, '', ''),
    disablePersistence: true,
    disableReloadWatcher: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
  });

  async function callPost(url) {
    const req = Readable.from([]);
    req.method = 'POST';
    req.url = url;
    req.headers = {};
    let status = 0;
    const chunks = [];
    await adapter.handleRequest(req, {
      writeHead(c) { status = c; },
      end(b) { if (b) chunks.push(Buffer.isBuffer(b) ? b : Buffer.from(String(b), 'utf8')); },
    });
    return { status, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  }

  const r1 = await callPost('/ag/api/workspaces/openGamePrj/open-dir');
  assert.equal(r1.status, 200);
  assert.equal(r1.json.ok, true);
  assert.equal(openedPaths.length, 1);
  assert.equal(path.resolve(openedPaths[0]), path.resolve(rootDir));

  const r404 = await callPost('/ag/api/workspaces/notExistWs/open-dir');
  assert.equal(r404.status, 404);

  const html = readAgUiCombinedSource().all;
  assert.ok(html.includes('openWorkspaceInHostExplorer'));
  assert.ok(html.includes('isMobileClient'));
  assert.ok(html.includes('手机端无此本地目录'));
  const sm = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(sm);
  new Function(sm[1]);

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('T-20261207-027: MoE federated studios discovery, create studio/subproject APIs, parallel auto-driver slots, and federated memory archive', async () => {
  const { Readable } = require('node:stream');
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');
  const { execFileSync } = require('node:child_process');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-v0050-moe-'));
  const studioDir = path.join(tmpDir, 'openGamePrj');
  const coreInbox = path.join(studioDir, 'SimpleFileBrain', 'Agent_Inbox');
  const subBrainDir = path.join(studioDir, 'SimpleFileBrain_FeiTuGameWorld');
  const subInbox = path.join(subBrainDir, 'Agent_Inbox');
  const scriptsDir = path.join(studioDir, 'FTAgentSkills', 'ft-multi-agent-game-studio', 'scripts');

  fs.mkdirSync(coreInbox, { recursive: true });
  fs.mkdirSync(subInbox, { recursive: true });
  fs.mkdirSync(path.join(subBrainDir, 'Human_AI_Sync_Info', 'agents', 'Dev_FeiTuGameWorld'), { recursive: true });
  fs.mkdirSync(path.join(subBrainDir, '.git'), { recursive: true });
  fs.mkdirSync(scriptsDir, { recursive: true });
  fs.writeFileSync(path.join(scriptsDir, 'archive-daily-memory.mjs'), '// stub\n');
  fs.writeFileSync(path.join(scriptsDir, 'create-project-brain.mjs'), '// stub\n');
  fs.writeFileSync(path.join(scriptsDir, 'spawn-studio-sessions.mjs'), '// stub\n');
  fs.writeFileSync(path.join(scriptsDir, 'bootstrap-studio.mjs'), '// stub\n');

  fs.writeFileSync(path.join(coreInbox, 'README.md'), '| 角色 ID | 名称 | 平台 | 收件箱 | 同步档案 |\n| --- | --- | --- | --- | --- |\n| `PM_Ops` | 执行PM | Antigravity | `inbox-PM_Ops.md` | `Agent同步状态-执行PM.md` |\n| `ToolsDev` | 工具开发 | Antigravity | `inbox-ToolsDev.md` | `Agent同步状态-工具开发.md` |\n');
  fs.writeFileSync(path.join(coreInbox, 'inbox-ToolsDev.md'), '# inbox-ToolsDev\n\n### [DISPATCHED] T-CORE-1 | 核心任务\n- **from**: PM_Ops\n- **to**: ToolsDev\n- **priority**: P0\n- **detail**: core task\n');

  fs.writeFileSync(
    path.join(subInbox, 'README.md'),
    '# 项目工单总线协议 — 「废土中的正义」（`FeiTuGameWorld`）\n\n| 角色 ID | 名称 | 平台 | 收件箱 | 同步档案 |\n| --- | --- | --- | --- | --- |\n' +
      '| `PM_Ops_FeiTuGameWorld` | 废土中的正义·执行PM | Antigravity | `inbox-PM_Ops_FeiTuGameWorld.md` | `Agent同步状态-执行PM.md` |\n' +
      '| `Designer_FeiTuGameWorld` | 废土中的正义·策划 | Antigravity | `inbox-Designer_FeiTuGameWorld.md` | `Agent同步状态-策划.md` |\n' +
      '| `Art_FeiTuGameWorld` | 废土中的正义·艺术 | Antigravity | `inbox-Art_FeiTuGameWorld.md` | `Agent同步状态-艺术.md` |\n' +
      '| `Dev_FeiTuGameWorld` | 废土中的正义·研发 | Antigravity | `inbox-Dev_FeiTuGameWorld.md` | `Agent同步状态-研发.md` |\n' +
      '| `QA_FeiTuGameWorld` | 废土中的正义·测试 | Antigravity | `inbox-QA_FeiTuGameWorld.md` | `Agent同步状态-测试.md` |\n'
  );
  fs.writeFileSync(path.join(subInbox, 'board.md'), '# 项目看板 — 废土中的正义\n');
  fs.writeFileSync(path.join(subInbox, 'inbox-Dev_FeiTuGameWorld.md'), '# inbox-Dev\n\n### [DISPATCHED] T-GW-1 | 子项目任务\n- **from**: PM_Ops_FeiTuGameWorld\n- **to**: Dev_FeiTuGameWorld\n- **priority**: P0\n- **detail**: gw task\n');
  fs.writeFileSync(path.join(subBrainDir, 'Human_AI_Sync_Info', 'Agent同步状态-研发.md'), '# 同步档案\n今日进度\n');

  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      inbox_dir: coreInbox,
      workspaces: [{ id: 'openGamePrj', name: 'openGamePrj', cwd: studioDir }],
      projects: [
        { id: 'PM', name: '项目经理', cwd: studioDir },
        { id: 'PM_Ops', name: '执行PM', cwd: studioDir, default_conversation_id: 'b4d9941b-91db-4ab8-abe5-bb5b00ca26ce' },
        { id: 'ToolsDev', name: '工具开发', cwd: studioDir },
        { id: 'openGamePrj', name: 'openGamePrj', cwd: studioDir },
      ],
    },
  }));

  const scriptCalls = [];
  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    inboxDir: coreInbox,
    rootDir: tmpDir,
    execFileFn: (bin, args, o, cb) => {
      if (args && args[0] && String(args[0]).endsWith('.mjs')) {
        scriptCalls.push({ bin, args: args.slice(), cwd: o && o.cwd });
        return cb(null, JSON.stringify({ ok: true, mocked: path.basename(args[0]) }), '');
      }
      return cb(null, '', '');
    },
    memoryArchiveExecFileFn: (bin, args, o, cb) => cb(null, JSON.stringify({ status: 'archived', writtenCount: 1 }), ''),
    spawnFn: () => {
      const p = new EventEmitter();
      p.stdin = new PassThrough();
      p.stdout = new PassThrough();
      p.stderr = new PassThrough();
      p.kill = () => {};
      return p;
    },
    disablePersistence: true,
    disableReloadWatcher: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    deferAutoDriverFirstTick: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
  });

  async function callApi(method, url, body) {
    const req = body !== undefined ? Readable.from([JSON.stringify(body)]) : Readable.from([]);
    req.method = method;
    req.url = url;
    req.headers = {};
    let status = 0;
    const chunks = [];
    await adapter.handleRequest(req, {
      writeHead(c) { status = c; },
      end(b) { if (b) chunks.push(Buffer.isBuffer(b) ? b : Buffer.from(String(b), 'utf8')); },
    });
    return { status, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  }

  // 1. 联邦工作室发现：自动扫描中台 + SimpleFileBrain_FeiTuGameWorld（5 席 + 标签 + Git 态）
  const stRes = await callApi('GET', '/ag/api/studios');
  assert.equal(stRes.status, 200);
  assert.equal(stRes.json.studios.length, 1);
  const studio = stRes.json.studios[0];
  assert.equal(studio.hasCoreBrain, true);
  assert.equal(studio.subprojects.length, 1);
  assert.equal(studio.subprojects[0].id, 'FeiTuGameWorld');
  assert.equal(studio.subprojects[0].label, '废土中的正义');
  assert.equal(studio.subprojects[0].hasGit, true);
  assert.equal(studio.subprojects[0].roles.length, 5);

  // 2. 新建子项目安全校验（非法名称拦截 400）+ 正常创建触发 create-project-brain & spawn-studio-sessions
  const badSub = await callApi('POST', '/ag/api/studios/openGamePrj/subprojects', { project: '../evil' });
  assert.equal(badSub.status, 400);
  const okSub = await callApi('POST', '/ag/api/studios/openGamePrj/subprojects', {
    project: 'FeiTuDemo',
    label: '废土试点',
    port: '5179',
    initGit: true,
    spawnSessions: true,
  });
  assert.equal(okSub.status, 201);
  assert.equal(okSub.json.brainName, 'FeiTuDemo/SimpleFileBrain');
  assert.equal(okSub.json.relativeBrainPath, 'FeiTuDemo/SimpleFileBrain');
  assert.equal(okSub.json.isEmbedded, true);
  assert.equal(scriptCalls.some((c) => c.args[0].endsWith('create-project-brain.mjs') && !c.args.includes('--init-git') && c.args.includes('FeiTuDemo')), true);
  assert.equal(scriptCalls.some((c) => c.args[0].endsWith('spawn-studio-sessions.mjs') && c.args.includes('--project') && c.args.includes('FeiTuDemo')), true);

  // 3. 新建工作室 API + 可选 bootstrap-studio --skip-clone
  const newStudioDir = path.join(tmpDir, 'SecondStudio');
  const okStudio = await callApi('POST', '/ag/api/studios', {
    cwd: newStudioDir,
    name: 'SecondStudio',
    createIfMissing: true,
    initBrain: true,
  });
  assert.equal(okStudio.status, 201);
  assert.equal(fs.existsSync(newStudioDir), true);
  assert.equal(scriptCalls.some((c) => c.args[0].endsWith('bootstrap-studio.mjs') && c.args.includes('--skip-clone')), true);

  // 4. 中台 + 子项目双槽位并行启动，独立 state 文件零覆盖，reviewRoleId 精确隔离
  const startCore = await callApi('POST', '/ag/api/auto-driver/start', { initiator: 'PM_Ops', mission: '中台任务' });
  const startSub = await callApi('POST', '/ag/api/auto-driver/start', { project: 'FeiTuGameWorld', initiator: 'PM_Ops', mission: '子项目任务' });
  assert.equal(startCore.status, 200);
  assert.equal(startSub.status, 200);
  assert.equal(startCore.json.state.slotId, 'core');
  assert.equal(startSub.json.state.slotId, 'FeiTuGameWorld');
  assert.equal(startSub.json.state.reviewRoleId, 'PM_Ops_FeiTuGameWorld');
  assert.notEqual(startCore.json.state.runId, startSub.json.state.runId);
  assert.equal(fs.existsSync(path.join(coreInbox, 'auto-driver-state.json')), true);
  assert.equal(fs.existsSync(path.join(subInbox, 'auto-driver-state.json')), true);

  const slotsRes = await callApi('GET', '/ag/api/auto-driver/slots');
  assert.equal(slotsRes.status, 200);
  assert.equal(slotsRes.json.slots.length >= 2, true);
  assert.equal(slotsRes.json.slots.find((s) => s.slotId === 'FeiTuGameWorld').state.status, 'RUNNING');

  // CLI --project 精确读取子项目槽位状态
  const cliOut = execFileSync(process.execPath, [
    path.join(__dirname, 'auto-driver-cli.mjs'),
    'status',
    '--inbox', coreInbox,
    '--project', 'FeiTuGameWorld',
  ], { encoding: 'utf8' });
  const cliJson = JSON.parse(cliOut);
  assert.equal(cliJson.slotId, 'FeiTuGameWorld');
  assert.equal(cliJson.state.runId, startSub.json.state.runId);

  // 5. 联邦 0 点记忆归档：中台 + 子项目大脑各自幂等归档，二次运行 0 重复写入
  const arc1 = await adapter._internal.memoryArchiver.runArchive({ date: '2026-12-07', reason: 'test-fed' });
  assert.equal(arc1.ok, true);
  assert.equal(arc1.subprojectBrains.length, 1);
  assert.equal(arc1.subprojectBrains[0].writtenCount >= 2, true);
  assert.equal(fs.existsSync(path.join(subBrainDir, 'MemoryArchive', '2026', '12', 'W1', 'MANIFEST.md')), true);
  const arc2 = await adapter._internal.memoryArchiver.runArchive({ date: '2026-12-07', reason: 'test-fed-idem' });
  assert.equal(arc2.subprojectBrains[0].writtenCount, 0);
  assert.equal(arc2.subprojectBrains[0].skippedExisting >= 2, true);

  // 6. 前端包含 MoE 联邦二级树（按决策 #23 KISS 收敛为导入工作室与按身份归属展示），且 ES5 语法有效
  const html = readAgUiCombinedSource().all;
  assert.ok(html.includes('id="btnImportStudio"'));
  assert.ok(html.includes('id="importStudioModalMask"'));
  assert.ok(html.includes('data-subproj-toggle='));
  assert.ok(html.includes('data-open-fed-role='));
  const sm = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(sm);
  new Function(sm[1]);

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('T-20261207-032: POST /ag/api/studios/import 导入已有工作室、按身份归属与找回记忆口令', async () => {
  const { Readable } = require('stream');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-import-kiss-'));
  const defaultRoot = path.join(tmpDir, 'DefaultRoot');
  const existingStudio = path.join(tmpDir, 'ExistingStudio');
  const emptyDir = path.join(tmpDir, 'NoBrainDir');
  fs.mkdirSync(path.join(defaultRoot, 'SimpleFileBrain', 'Agent_Inbox'), { recursive: true });
  fs.mkdirSync(emptyDir, { recursive: true });

  // 构造一个已存在的完整工作室目录（中台大脑 + 子项目大脑 SimpleFileBrain_FeiTuGameWorld）
  fs.mkdirSync(path.join(existingStudio, 'SimpleFileBrain', 'Agent_Inbox'), { recursive: true });
  fs.mkdirSync(path.join(existingStudio, 'SimpleFileBrain', 'Human_AI_Sync_Info'), { recursive: true });
  fs.writeFileSync(
    path.join(existingStudio, 'SimpleFileBrain', 'Agent_Inbox', 'README.md'),
    '# 路由\n| `ToolsDev` | 工具开发 | Antigravity | `inbox-ToolsDev.md` |\n| `PM_Ops` | 执行PM | Antigravity | `inbox-PM_Ops.md` |\n',
    'utf8'
  );
  const subBrain = path.join(existingStudio, 'SimpleFileBrain_FeiTuGameWorld');
  fs.mkdirSync(path.join(subBrain, 'Agent_Inbox'), { recursive: true });
  fs.writeFileSync(
    path.join(subBrain, 'Agent_Inbox', 'README.md'),
    '# 子项目大脑（废土大世界）\n| `Dev_FeiTuGameWorld` | 废土大世界研发 | Antigravity | `inbox-Dev_FeiTuGameWorld.md` |\n| `QA_FeiTuGameWorld` | 废土大世界测试 | Antigravity | `inbox-QA_FeiTuGameWorld.md` |\n',
    'utf8'
  );

  const configPath = path.join(tmpDir, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify({
    antigravity: {
      workspaces: [{ id: 'default_ws', name: '默认根', cwd: defaultRoot }],
      default_workspace: 'default_ws',
      projects: [{ id: 'ToolsDev', name: '工具开发', cwd: defaultRoot, sync_file: '' }],
    },
  }), 'utf8');

  const adapter = createAntigravityAdapter({
    agyBin: process.execPath,
    defaultCwd: defaultRoot,
    configFile: configPath,
    stateFile: path.join(tmpDir, 'ag_sessions.json'),
    agyHome: path.join(tmpDir, 'agy_home'),
    appDataDir: path.join(tmpDir, 'appdata'),
    autoDriver: { stateFile: path.join(tmpDir, 'ad.json'), auditFile: path.join(tmpDir, 'ad.jsonl') },
    disablePersistence: true,
    disableReloadWatcher: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    deferAutoDriverFirstTick: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
  });

  async function callApi(method, url, body) {
    const req = body !== undefined ? Readable.from([JSON.stringify(body)]) : Readable.from([]);
    req.method = method;
    req.url = url;
    req.headers = {};
    let status = 0;
    const chunks = [];
    await adapter.handleRequest(req, {
      writeHead(c) { status = c; },
      end(b) { if (b) chunks.push(Buffer.isBuffer(b) ? b : Buffer.from(String(b), 'utf8')); },
    });
    return { status, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  }

  // 1. 不存在的目录返回 400
  const rMissing = await callApi('POST', '/ag/api/studios/import', {
    cwd: path.join(tmpDir, 'NotExistStudio'),
  });
  assert.equal(rMissing.status, 400);
  assert.match(rMissing.json.error, /不存在/);

  // 2. 不含 SimpleFileBrain/ 的目录返回 400，且绝不污染 config.json
  const rNoBrain = await callApi('POST', '/ag/api/studios/import', {
    cwd: emptyDir,
  });
  assert.equal(rNoBrain.status, 400);
  assert.match(rNoBrain.json.error, /SimpleFileBrain/);

  // 3. 首次导入有效工作室目录返回 201，并自动扫描中台角色与子项目及找回记忆口令
  const rImp = await callApi('POST', '/ag/api/studios/import', {
    cwd: existingStudio,
  });
  assert.equal(rImp.status, 201);
  assert.equal(rImp.json.ok, true);
  assert.equal(rImp.json.alreadyImported, false);
  assert.ok(rImp.json.studio);
  assert.equal(rImp.json.studio.subprojects.length, 1);
  assert.equal(rImp.json.studio.subprojects[0].id, 'FeiTuGameWorld');

  const coreTools = rImp.json.studio.coreRoles.find((r) => r.id === 'ToolsDev');
  assert.ok(coreTools, '应识别中台角色 ToolsDev');
  assert.equal(coreTools.brainName, 'SimpleFileBrain');
  assert.match(coreTools.recoveryPrompt, /【按身份找回记忆】/);
  assert.match(coreTools.recoveryPrompt, /inbox-ToolsDev\.md/);

  const subDev = rImp.json.studio.subprojects[0].roles.find((r) => r.id === 'Dev_FeiTuGameWorld');
  assert.ok(subDev, '应识别子项目角色 Dev_FeiTuGameWorld');
  assert.equal(subDev.brainName, 'SimpleFileBrain_FeiTuGameWorld');
  assert.match(subDev.recoveryPrompt, /SimpleFileBrain_FeiTuGameWorld/);
  assert.match(subDev.recoveryPrompt, /inbox-Dev_FeiTuGameWorld\.md/);

  // 4. 重复导入同一工作室目录保持幂等（200, alreadyImported=true, 工作区不重复）
  const wsCountAfterFirst = rImp.json.workspaces.length;
  const rImpAgain = await callApi('POST', '/ag/api/studios/import', {
    cwd: existingStudio,
  });
  assert.equal(rImpAgain.status, 200);
  assert.equal(rImpAgain.json.alreadyImported, true);
  assert.equal(rImpAgain.json.workspaces.length, wsCountAfterFirst);

  // 5. 前端 KISS 收敛断言：保留极简导入与找回记忆入口，移除厚重新建弹窗，且严格符合 ES5
  const html = readAgUiCombinedSource().all;
  assert.ok(html.includes('id="btnImportStudio"'));
  assert.ok(html.includes('id="btnScanStudios"'));
  assert.ok(html.includes('id="importStudioModalMask"'));
  assert.ok(html.includes('/ag/api/studios/import'));
  assert.ok(html.includes('data-recover-role='));
  assert.ok(html.includes('data-sess-menu-action="recover-memory"'));
  assert.equal(html.includes('id="subprojModalMask"'), false);
  const sm = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(sm);
  new Function(sm[1]);

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('reload-proxy.flag 保险兼容：纯文本、空文件与缺 requestedAt 的 JSON 均可触发优雅重载且消费后不循环', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-reload-compat-'));
  const flagFile = path.join(tmpDir, 'reload-proxy.flag');

  const makeAdapter = (onExit) => createAntigravityAdapter({
    agyBin: process.execPath,
    defaultCwd: tmpDir,
    stateFile: path.join(tmpDir, 'ag_sessions.json'),
    agyHome: path.join(tmpDir, 'agy_home'),
    appDataDir: path.join(tmpDir, 'appdata'),
    autoDriver: { stateFile: path.join(tmpDir, 'ad.json'), auditFile: path.join(tmpDir, 'ad.jsonl') },
    disablePersistence: true,
    reloadFlagFile: flagFile,
    reloadPollMs: 25,
    reloadSettleMs: 15,
    exitFn: onExit,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    deferAutoDriverFirstTick: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
  });

  // 1. 纯文本标记 -> 正常触发重载并规范回写为含 consumedAt 的 JSON
  let exit1 = null;
  const a1 = makeAdapter((c) => { exit1 = c; });
  fs.writeFileSync(flagFile, 'reload requested by PM_Ops plain text', 'utf8');
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(exit1, 0);
  const consumed1 = JSON.parse(fs.readFileSync(flagFile, 'utf8'));
  assert.ok(consumed1.consumedAt > 0);
  assert.equal(consumed1.reason, 'reload requested by PM_Ops plain text');
  a1.shutdown();

  // 2. 重启后的新实例面对已消费的 JSON 不应二次触发（防止死循环）
  let exit2 = null;
  const a2 = makeAdapter((c) => { exit2 = c; });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(exit2, null);

  // 3. 空文件标记 -> 回退 mtimeMs 正常触发重载并回写 JSON
  fs.writeFileSync(flagFile, '', 'utf8');
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(exit2, 0);
  const consumed2 = JSON.parse(fs.readFileSync(flagFile, 'utf8'));
  assert.ok(consumed2.consumedAt > 0);
  a2.shutdown();

  // 4. 缺少 requestedAt 的 JSON -> 回退 mtimeMs 正常触发重载
  let exit3 = null;
  const a3 = makeAdapter((c) => { exit3 = c; });
  fs.writeFileSync(flagFile, JSON.stringify({ reason: 'partial-json' }), 'utf8');
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(exit3, 0);
  const consumed3 = JSON.parse(fs.readFileSync(flagFile, 'utf8'));
  assert.ok(consumed3.consumedAt > 0);
  assert.equal(consumed3.reason, 'partial-json');
  a3.shutdown();

  // 5. 陈旧的纯文本文件（mtime 早于启动时间 30s）不应触发误重载
  fs.writeFileSync(flagFile, 'stale plain text', 'utf8');
  const oldSec = (Date.now() - 30000) / 1000;
  fs.utimesSync(flagFile, oldSec, oldSec);
  let exit4 = null;
  const a4 = makeAdapter((c) => { exit4 = c; });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(exit4, null);
  a4.shutdown();

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('T-20261208-001: 决策 #25 项目内嵌 <Project>/SimpleFileBrain/ 优先发现、旧 SimpleFileBrain_* 回退、无嵌套 .git 归档与 --project 槽位', async () => {
  const { Readable } = require('stream');
  const { execFileSync } = require('child_process');
  const memoryArchiveMod = require('./memory-archive.js');
  const bus = require('./bus.js');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-embedded-brain-'));
  const studioDir = path.join(tmpDir, 'StudioV25');
  const coreInbox = path.join(studioDir, 'SimpleFileBrain', 'Agent_Inbox');
  fs.mkdirSync(coreInbox, { recursive: true });
  fs.mkdirSync(path.join(studioDir, 'SimpleFileBrain', 'Human_AI_Sync_Info'), { recursive: true });
  fs.writeFileSync(
    path.join(coreInbox, 'README.md'),
    '# 中台\n| `PM` | 总控PM | Antigravity | `inbox-PM.md` | `Agent同步状态-项目管理.md` |\n| `ToolsDev` | 工具开发 | Antigravity | `inbox-ToolsDev.md` | `Agent同步状态-工具开发.md` |\n',
    'utf8'
  );
  // 假中台归档脚本供联邦记忆归档单测调用
  const scriptsDir = path.join(studioDir, 'FTAgentSkills', 'ft-multi-agent-game-studio', 'scripts');
  fs.mkdirSync(scriptsDir, { recursive: true });
  fs.writeFileSync(path.join(scriptsDir, 'archive-daily-memory.mjs'), 'console.log("core archived ok");\n', 'utf8');

  // 1. 项目内嵌大脑：FeiTuGameWorld/SimpleFileBrain/（无嵌套 .git，同时故意保留同名旧 SimpleFileBrain_FeiTuGameWorld/ 验证优先内嵌不重复）
  const embBrain = path.join(studioDir, 'FeiTuGameWorld', 'SimpleFileBrain');
  fs.mkdirSync(path.join(embBrain, 'Agent_Inbox'), { recursive: true });
  fs.mkdirSync(path.join(embBrain, 'Human_AI_Sync_Info', 'agents', 'Dev_FeiTuGameWorld'), { recursive: true });
  fs.writeFileSync(path.join(embBrain, 'Readme.md'), '# FeiTuGameWorld/SimpleFileBrain — 「废土中的正义」项目内嵌记忆大脑\n', 'utf8');
  fs.writeFileSync(
    path.join(embBrain, 'Agent_Inbox', 'README.md'),
    '# 项目工单总线协议 — 「废土中的正义」（`FeiTuGameWorld`）\n| `PM_Ops_FeiTuGameWorld` | 废土中的正义·执行PM | Antigravity | `inbox-PM_Ops_FeiTuGameWorld.md` | `Agent同步状态-执行PM.md` |\n| `Dev_FeiTuGameWorld` | 废土中的正义·研发 | Antigravity | `inbox-Dev_FeiTuGameWorld.md` | `Agent同步状态-研发.md` |\n',
    'utf8'
  );
  fs.writeFileSync(path.join(embBrain, 'Human_AI_Sync_Info', 'Agent同步状态-研发.md'), '# 研发状态\n内嵌大脑实测\n', 'utf8');
  fs.writeFileSync(path.join(embBrain, 'Human_AI_Sync_Info', 'agents', 'Dev_FeiTuGameWorld', 'Dev_2026-12-08_sample.md'), '# 示例工单\n内嵌归档\n', 'utf8');
  fs.writeFileSync(path.join(embBrain, 'Agent_Inbox', 'board.md'), '# 看板\n', 'utf8');
  fs.writeFileSync(path.join(embBrain, 'Agent_Inbox', 'inbox-Dev_FeiTuGameWorld.md'), '# 收件箱\n', 'utf8');

  // 同名旧外置目录（应被内嵌优先去重，绝不重复返回）
  const dupLegacy = path.join(studioDir, 'SimpleFileBrain_FeiTuGameWorld');
  fs.mkdirSync(path.join(dupLegacy, 'Agent_Inbox'), { recursive: true });

  // 2. 仅有旧外置目录的兼容项目：SimpleFileBrain_LegacyPrj/
  const legacyBrain = path.join(studioDir, 'SimpleFileBrain_LegacyPrj');
  fs.mkdirSync(path.join(legacyBrain, 'Agent_Inbox'), { recursive: true });
  fs.writeFileSync(
    path.join(legacyBrain, 'Agent_Inbox', 'README.md'),
    '# 兼容旧项目（`LegacyPrj`）\n| `Dev_LegacyPrj` | 旧项目·研发 | Antigravity | `inbox-Dev_LegacyPrj.md` | `Agent同步状态-研发.md` |\n',
    'utf8'
  );

  // 3. 噪声/非项目目录（必须自动忽略：.trash / SharedAssets / FTCommonTools / 无 Agent_Inbox 的目录 / 深层 vendor）
  fs.mkdirSync(path.join(studioDir, '.trash', 'OldPrj', 'SimpleFileBrain', 'Agent_Inbox'), { recursive: true });
  fs.mkdirSync(path.join(studioDir, 'SharedAssets', 'SimpleFileBrain', 'Agent_Inbox'), { recursive: true });
  fs.mkdirSync(path.join(studioDir, 'FTCommonTools', 'SimpleFileBrain', 'Agent_Inbox'), { recursive: true });
  fs.mkdirSync(path.join(studioDir, 'NoInboxDir', 'SimpleFileBrain'), { recursive: true });
  fs.mkdirSync(path.join(studioDir, 'FeiTuGameWorld', 'vendor', 'DeepPkg', 'SimpleFileBrain', 'Agent_Inbox'), { recursive: true });

  // 验证 discoverStudioBrains 精准输出：1 中台 + 1 内嵌 FeiTuGameWorld + 1 兼容 LegacyPrj（共 3 个）
  const discovered = memoryArchiveMod.discoverStudioBrains(studioDir);
  assert.equal(discovered.length, 3);
  assert.equal(discovered[0].isCore, true);
  assert.equal(discovered[0].relativeBrainPath, 'SimpleFileBrain');
  const gw = discovered.find((b) => b.project === 'FeiTuGameWorld');
  assert.ok(gw);
  assert.equal(gw.isEmbedded, true);
  assert.equal(gw.relativeBrainPath, 'FeiTuGameWorld/SimpleFileBrain');
  assert.equal(gw.dir, embBrain);
  const leg = discovered.find((b) => b.project === 'LegacyPrj');
  assert.ok(leg);
  assert.equal(leg.isEmbedded, false);
  assert.equal(leg.relativeBrainPath, 'SimpleFileBrain_LegacyPrj');

  // 验证 bus.resolveInboxDirForProject 与 resolveBrainRelPathForProject 优先内嵌、回退旧目录
  assert.equal(bus.resolveInboxDirForProject(coreInbox, 'FeiTuGameWorld'), path.join(embBrain, 'Agent_Inbox'));
  assert.equal(bus.resolveBrainRelPathForProject(coreInbox, 'FeiTuGameWorld'), 'FeiTuGameWorld/SimpleFileBrain');
  assert.equal(bus.resolveInboxDirForProject(coreInbox, 'LegacyPrj'), path.join(legacyBrain, 'Agent_Inbox'));
  assert.equal(bus.resolveBrainRelPathForProject(coreInbox, 'LegacyPrj'), 'SimpleFileBrain_LegacyPrj');

  const configPath = path.join(tmpDir, 'config.json');
  fs.writeFileSync(configPath, JSON.stringify({
    antigravity: {
      inbox_dir: coreInbox,
      workspaces: [{ id: 'StudioV25', name: 'StudioV25', cwd: studioDir }],
      projects: [{ id: 'ToolsDev', name: '工具开发', cwd: studioDir }],
    },
  }), 'utf8');

  const adapter = createAntigravityAdapter({
    agyBin: process.execPath,
    defaultCwd: studioDir,
    configFile: configPath,
    stateFile: path.join(tmpDir, 'ag_sessions.json'),
    agyHome: path.join(tmpDir, 'agy_home'),
    appDataDir: path.join(tmpDir, 'appdata'),
    autoDriver: { stateFile: path.join(tmpDir, 'ad.json'), auditFile: path.join(tmpDir, 'ad.jsonl') },
    disablePersistence: true,
    disableReloadWatcher: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    deferAutoDriverFirstTick: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
  });

  async function callApi(method, url, body) {
    const req = body !== undefined ? Readable.from([JSON.stringify(body)]) : Readable.from([]);
    req.method = method;
    req.url = url;
    req.headers = {};
    let status = 0;
    const chunks = [];
    await adapter.handleRequest(req, {
      writeHead(c) { status = c; },
      end(b) { if (b) chunks.push(Buffer.isBuffer(b) ? b : Buffer.from(String(b), 'utf8')); },
    });
    return { status, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  }

  // 验证 /ag/api/studios/refresh 返回内嵌大脑字段与精准 recoveryPrompt（不含旧 SimpleFileBrain_FeiTuGameWorld）
  const refRes = await callApi('POST', '/ag/api/studios/refresh', {});
  assert.equal(refRes.status, 200);
  const st = refRes.json.studios[0];
  assert.equal(st.subprojects.length, 2);
  const spGw = st.subprojects.find((s) => s.id === 'FeiTuGameWorld');
  assert.equal(spGw.isEmbedded, true);
  assert.equal(spGw.relativeBrainPath, 'FeiTuGameWorld/SimpleFileBrain');
  assert.equal(spGw.brainDir, embBrain);
  assert.equal(spGw.hasNestedGit, false);
  const devGw = spGw.roles.find((r) => r.id === 'Dev_FeiTuGameWorld');
  assert.ok(devGw);
  assert.match(devGw.recoveryPrompt, /FeiTuGameWorld\/SimpleFileBrain\/Agent_Inbox\/README\.md/);
  assert.match(devGw.recoveryPrompt, /FeiTuGameWorld\/SimpleFileBrain\/Agent_Inbox\/inbox-Dev_FeiTuGameWorld\.md/);
  assert.match(devGw.recoveryPrompt, /FeiTuGameWorld\/SimpleFileBrain\/Human_AI_Sync_Info\/Agent同步状态-研发\.md/);
  assert.equal(devGw.recoveryPrompt.includes('SimpleFileBrain_FeiTuGameWorld'), false);

  // 验证旧兼容项目 LegacyPrj 依然正常返回与找回记忆
  const spLeg = st.subprojects.find((s) => s.id === 'LegacyPrj');
  assert.equal(spLeg.isEmbedded, false);
  assert.equal(spLeg.relativeBrainPath, 'SimpleFileBrain_LegacyPrj');

  // 验证无嵌套 .git 的项目内嵌大脑联邦归档幂等成功
  const arc1 = await adapter._internal.memoryArchiver.runArchive({ date: '2026-12-08', reason: 'test-v25' });
  assert.equal(arc1.ok, true);
  const gwArc = arc1.subprojectBrains.find((b) => b.project === 'FeiTuGameWorld');
  assert.ok(gwArc);
  assert.equal(gwArc.isEmbedded, true);
  assert.equal(gwArc.writtenCount >= 2, true);
  assert.equal(fs.existsSync(path.join(embBrain, 'MemoryArchive', '2026', '12', 'W2', 'MANIFEST.md')), true);
  const arc2 = await adapter._internal.memoryArchiver.runArchive({ date: '2026-12-08', reason: 'test-v25-idem' });
  assert.equal(arc2.subprojectBrains.find((b) => b.project === 'FeiTuGameWorld').writtenCount, 0);

  // 验证多项目并行 auto-driver 槽位与 auto-driver-cli.mjs --project 精准落盘至内嵌 <Project>/SimpleFileBrain/Agent_Inbox/
  const startGw = await callApi('POST', '/ag/api/auto-driver/start?project=FeiTuGameWorld', {
    mode: 'day',
    scope: 'ALL',
    maxDurationMinutes: 20,
    maxRounds: 2,
  });
  assert.equal(startGw.status, 200);
  assert.equal(fs.existsSync(path.join(embBrain, 'Agent_Inbox', 'auto-driver-state.json')), true);
  const cliOut = execFileSync(process.execPath, [
    path.join(__dirname, 'auto-driver-cli.mjs'),
    'status',
    '--inbox', coreInbox,
    '--project', 'FeiTuGameWorld',
  ], { encoding: 'utf8' });
  const cliJson = JSON.parse(cliOut);
  assert.equal(cliJson.slotId, 'FeiTuGameWorld');
  assert.equal(cliJson.state.runId, startGw.json.state.runId);

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Web AG 三栏模式分离（项目/工作室/直达）、收起固定角色直达、子项目统一状态灯与 configPath 防污染', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-drawer-3tab-'));
  const studioDir = path.join(tmpDir, 'StudioClean');
  const embBrain = path.join(studioDir, 'FeiTuDemo', 'SimpleFileBrain');
  fs.mkdirSync(path.join(studioDir, 'SimpleFileBrain', 'Agent_Inbox'), { recursive: true });
  fs.mkdirSync(path.join(embBrain, 'Agent_Inbox'), { recursive: true });
  fs.writeFileSync(
    path.join(embBrain, 'Agent_Inbox', 'README.md'),
    '# Demo\n| `Dev_FeiTuDemo` | 研发 | Antigravity | `inbox-Dev_FeiTuDemo.md` | `Agent同步状态-研发.md` |\n',
    'utf8'
  );
  const cfgPath = path.join(tmpDir, 'isolated-config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    antigravity: {
      inbox_dir: path.join(studioDir, 'SimpleFileBrain', 'Agent_Inbox'),
      workspaces: [{ id: 'StudioClean', name: 'StudioClean', cwd: studioDir }],
      projects: [],
    },
  }), 'utf8');

  // 故意传 configPath（旧别名）验证绝不污染真实 config.json
  const adapter = createAntigravityAdapter({
    configPath: cfgPath,
    stateFile: path.join(tmpDir, 'ag_sessions.json'),
    agyHome: path.join(tmpDir, 'cli'),
    appDataDir: path.join(tmpDir, 'desktop'),
    disablePersistence: true,
    disableReloadWatcher: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    deferAutoDriverFirstTick: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
  });

  const devSess = adapter._internal.createSession({ projectId: 'Dev_FeiTuDemo', cwd: studioDir, title: '_Dev_FeiTuDemo_' });
  devSess.status = 'error';
  devSess.messages.push({ id: 'm1', role: 'assistant', status: 'INTERRUPTED', error: '模拟超时', ts: Date.now() });

  const studios = adapter._internal.discoverFederatedStudios();
  const roleNode = studios[0].subprojects[0].roles.find((r) => r.id === 'Dev_FeiTuDemo');
  assert.ok(roleNode);
  assert.equal(roleNode.hasError, true);
  assert.equal(roleNode.lastTurnStatus, 'INTERRUPTED');
  assert.equal(roleNode.lastTurnError, '模拟超时');
  assert.ok(roleNode.lastTurnTs > 0);
  assert.equal(roleNode.messageCount, 1);

  const html = readAgUiCombinedSource().all;
  assert.ok(html.includes('id="tabProjects"'));
  assert.ok(html.includes('id="tabStudio"'));
  assert.ok(html.includes('id="tabQuick"'));
  assert.ok(html.includes('id="paneStudio"'));
  assert.ok(html.includes('id="studioTree"'));
  assert.ok(html.includes('id="btnAddProject"'));
  assert.ok(html.includes('.drawer.collapsed #paneQuick{display:block!important}'));
  assert.equal(html.includes("rr.hasSession ? 'dot ok'"), false);
  const sm = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(sm);
  new Function(sm[1]);

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('KISS 重构校验：antigravity.html 精简外置 CSS/JS、HTML 模板化与 /ag/assets/* Brotli+ETag 304', async () => {
  const { Readable } = require('node:stream');
  const zlib = require('node:zlib');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-kiss-refactor-'));
  const cfgPath = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({ antigravity: { workspaces: [], projects: [] } }), 'utf8');

  // 1. antigravity.html 必须清爽精简（< 350 行，无内联 <style> 与大段内联 <script>）
  const rawHtml = fs.readFileSync(path.join(__dirname, 'antigravity.html'), 'utf8');
  assert.ok(rawHtml.split(/\r?\n/).length < 350, 'antigravity.html 应保持精简 HTML 骨架');
  assert.equal(rawHtml.includes('<style>'), false);
  assert.equal(/<script>\s*\(function/.test(rawHtml), false);
  assert.ok(rawHtml.includes('/ag/assets/antigravity.css'));
  assert.ok(rawHtml.includes('/ag/assets/antigravity-client.js'));

  // 2. 外置客户端 JS 严格保持 ES5 兼容（iOS 16.4 Safari）
  const clientJs = fs.readFileSync(path.join(__dirname, 'web', 'antigravity-client.js'), 'utf8');
  const hubJs = fs.readFileSync(path.join(__dirname, 'web', 'hub-client.js'), 'utf8');
  new Function(clientJs);
  new Function(hubJs);
  assert.equal(/\b(?:const|let)\s+[a-zA-Z_$]/.test(clientJs), false);
  assert.equal(/=>/.test(clientJs), false);

  // 3. 模板文件存在且正常渲染
  assert.equal(fs.existsSync(path.join(__dirname, 'templates', 'hub.html')), true);
  assert.equal(fs.existsSync(path.join(__dirname, 'templates', 'login.html')), true);
  assert.equal(fs.existsSync(path.join(__dirname, 'templates', 'html-templates.js')), true);

  // 4. 静态资源路由支持 Brotli 压缩与 ETag 304
  const adapter = createAntigravityAdapter({
    configFile: cfgPath,
    stateFile: path.join(tmpDir, 'ag_sessions.json'),
    agyHome: path.join(tmpDir, 'cli'),
    appDataDir: path.join(tmpDir, 'desktop'),
    disablePersistence: true,
    disableReloadWatcher: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    deferAutoDriverFirstTick: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
  });

  async function reqAsset(url, headers) {
    const req = Readable.from([]);
    req.method = 'GET';
    req.url = url;
    req.headers = headers || {};
    let status = 0;
    let resHeaders = {};
    const chunks = [];
    await adapter.handleRequest(req, {
      writeHead(c, h) { status = c; resHeaders = h || {}; },
      end(b) { if (b) chunks.push(Buffer.isBuffer(b) ? b : Buffer.from(String(b), 'utf8')); },
    });
    return { status, headers: resHeaders, body: Buffer.concat(chunks) };
  }

  for (const assetUrl of ['/ag/assets/antigravity.css', '/ag/assets/antigravity-client.js', '/ag/assets/hub-client.js']) {
    const r1 = await reqAsset(assetUrl, { 'accept-encoding': 'br, gzip' });
    assert.equal(r1.status, 200);
    assert.equal(r1.headers['Content-Encoding'], 'br');
    assert.ok(r1.headers['ETag']);
    const decoded = zlib.brotliDecompressSync(r1.body).toString('utf8');
    assert.ok(decoded.length > 200);

    const r304 = await reqAsset(assetUrl, { 'if-none-match': r1.headers['ETag'] });
    assert.equal(r304.status, 304);
  }

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('T-20261208-004: Web AG 前端零 MoE 与子项目小队文案，统一极简显示「🎮 项目」', () => {
  const staticFiles = [
    path.join(__dirname, 'antigravity.html'),
    path.join(__dirname, 'web', 'antigravity-client.js'),
    path.join(__dirname, 'web', 'hub-client.js'),
    path.join(__dirname, 'web', 'antigravity.css'),
    path.join(__dirname, 'templates', 'hub.html'),
    path.join(__dirname, 'templates', 'login.html'),
  ];
  for (const filePath of staticFiles) {
    const text = fs.readFileSync(filePath, 'utf8');
    assert.equal(/\bMoE\b/i.test(text), false, `前端静态文件不应包含 MoE 文案: ${path.basename(filePath)}`);
    assert.equal(text.includes('子项目小队'), false, `前端静态文件不应包含「子项目小队」文案: ${path.basename(filePath)}`);
  }

  const clientJs = fs.readFileSync(path.join(__dirname, 'web', 'antigravity-client.js'), 'utf8');
  assert.ok(clientJs.includes('<span>🎮 项目</span>'), '工作室分组标题应统一简洁显示「🎮 项目」');
  assert.ok(clientJs.includes('🏛️ 中台'), '中台分组标题应保留「🏛️ 中台」');
  assert.ok(clientJs.includes(" 个项目）'"), '导入提示应简洁显示「个项目」');
  new Function(clientJs);
});

test('会话切换性能优化：compactTools+withOutline 单次 Brotli 压缩拉取、skipSnapshot 轻量 SSE、transcript mtime 缓存与前端状态胶囊', async () => {
  const { Readable } = require('node:stream');
  const zlib = require('node:zlib');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-fast-switch-'));
  const projDir = path.join(tmpDir, 'proj');
  const cliDir = path.join(tmpDir, 'cli');
  const deskDir = path.join(tmpDir, 'desktop');
  fs.mkdirSync(projDir, { recursive: true });
  const convId = '11111111-2222-3333-4444-555555555555';
  const logDir = path.join(cliDir, 'brain', convId, '.system_generated', 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  fs.mkdirSync(path.join(cliDir, 'conversations'), { recursive: true });
  fs.writeFileSync(path.join(cliDir, 'conversations', convId + '.db'), 'db');

  const hugeArg = 'X'.repeat(1800);
  const lines = [];
  for (let i = 0; i < 6; i++) {
    const ts = new Date(Date.now() - (20 - i) * 1000).toISOString();
    lines.push(JSON.stringify({ step_index: i * 2 + 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: ts, content: '问题 ' + i }));
    lines.push(JSON.stringify({
      step_index: i * 2 + 2,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      created_at: ts,
      content: '回答 ' + i,
      tool_calls: Array.from({ length: 12 }, (_, k) => ({ name: 'read_file', args: { Path: 'f' + k + '.js', blob: hugeArg } })),
    }));
  }
  const compactPath = path.join(logDir, 'transcript.jsonl');
  fs.writeFileSync(compactPath, lines.join('\n') + '\n', 'utf8');

  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      workspaces: [{ id: 'proj', name: 'proj', cwd: projDir }],
      projects: [{ id: 'proj', name: 'proj', cwd: projDir }],
    },
  }));

  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    sessionsFile: path.join(tmpDir, 'ag_sessions.json'),
    cliDataDir: cliDir,
    desktopDataDir: deskDir,
    disableReloadWatcher: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    deferAutoDriverFirstTick: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
  });

  async function callApi(method, url, body, headers) {
    const req = Readable.from(body ? [JSON.stringify(body)] : []);
    req.method = method;
    req.url = url;
    req.headers = headers || {};
    let status = 0;
    let resHeaders = {};
    const chunks = [];
    await adapter.handleRequest(req, {
      writeHead(c, h) { status = c; resHeaders = h || {}; },
      end(b) { if (b) chunks.push(Buffer.isBuffer(b) ? b : Buffer.from(String(b), 'utf8')); },
    });
    const rawBuf = Buffer.concat(chunks);
    const decoded = resHeaders['Content-Encoding'] === 'br'
      ? zlib.brotliDecompressSync(rawBuf).toString('utf8')
      : rawBuf.toString('utf8');
    return { status, headers: resHeaders, rawLen: rawBuf.length, json: JSON.parse(decoded) };
  }

  // 1. POST /ag/api/sessions 支持 compactTools + windowLimit + withOutline 一次返回
  const created = await callApi('POST', '/ag/api/sessions', {
    projectId: 'proj',
    conversationId: convId,
    source: 'cli',
    compactTools: true,
    windowLimit: 30,
    withOutline: true,
  }, { 'accept-encoding': 'br, gzip' });
  assert.equal(created.status, 201);
  assert.ok(created.json.session && created.json.session.id);
  assert.ok(created.json.outline && created.json.outline.turns.length === 6);
  const aMsg = created.json.session.messages.find((m) => m.role === 'assistant');
  assert.ok(aMsg);
  assert.deepEqual(aMsg.tools, []);
  assert.equal(aMsg.toolSummary.count, 12);

  // 2. GET /ag/api/sessions/:id?limit=30&compactTools=1&withOutline=1 走 Brotli 且体量远小于全量 tools
  const sid = created.json.session.id;
  const fullRes = await callApi('GET', `/ag/api/sessions/${sid}?limit=30`, null, {});
  const compactRes = await callApi('GET', `/ag/api/sessions/${sid}?limit=30&compactTools=1&withOutline=1`, null, { 'accept-encoding': 'br, gzip' });
  assert.equal(compactRes.status, 200);
  assert.equal(compactRes.headers['Content-Encoding'], 'br');
  assert.ok(compactRes.rawLen < fullRes.rawLen * 0.25, `压缩精简包应显著小于原始全量包: ${compactRes.rawLen} vs ${fullRes.rawLen}`);
  assert.equal(compactRes.json.outline.turns.length, 6);

  // 3. GET /ag/api/sessions/:id/events?skipSnapshot=1 不下发大体积 snapshot
  const sseChunks = [];
  const sseReq = Readable.from([]);
  sseReq.method = 'GET';
  sseReq.url = `/ag/api/sessions/${sid}/events?skipSnapshot=1`;
  sseReq.headers = {};
  sseReq.socket = { setTimeout() {} };
  await adapter.handleRequest(sseReq, {
    setTimeout() {},
    writeHead() {},
    write(c) { sseChunks.push(String(c)); },
    end() {},
  });
  assert.equal(sseChunks.some((x) => x.includes('event: snapshot')), false);
  assert.equal(sseChunks.some((x) => x.includes('retry: 3000')), true);

  // 4. 前端使用轻量 tool-status-bar 与 LRU sessionCache，且保持 ES5 兼容
  const clientJs = fs.readFileSync(path.join(__dirname, 'web', 'antigravity-client.js'), 'utf8');
  assert.ok(clientJs.includes('tool-status-bar'));
  assert.ok(clientJs.includes('skipSnapshot=1'));
  assert.ok(clientJs.includes('compactTools=1&withOutline=1'));
  assert.ok(clientJs.includes('sessionCache'));
  assert.equal(/\b(?:const|let)\s+[a-zA-Z_$]/.test(clientJs), false);
  assert.equal(/=>/.test(clientJs), false);
  new Function(clientJs);

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('修复项目残留 RUNNING 误报「工作中」、中台去重项目角色及 DELETE ?hide=1 真正隐藏会话', async () => {
  const { Readable } = require('node:stream');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-fix-slot-hide-'));
  const studioDir = path.join(tmpDir, 'StudioFix');
  const cliDir = path.join(tmpDir, 'cli');
  const deskDir = path.join(tmpDir, 'desktop');
  const rpgInbox = path.join(studioDir, 'FeiTuGamePrj_rpg', 'SimpleFileBrain', 'Agent_Inbox');
  fs.mkdirSync(path.join(studioDir, 'SimpleFileBrain', 'Agent_Inbox'), { recursive: true });
  fs.mkdirSync(rpgInbox, { recursive: true });
  fs.writeFileSync(
    path.join(rpgInbox, 'README.md'),
    '# RPG\n| `QA_FeiTuGamePrj_rpg` | 测试 | Antigravity | `inbox-QA_FeiTuGamePrj_rpg.md` | `Agent同步状态-测试.md` |\n',
    'utf8'
  );
  // 模拟服务重启后磁盘残留的 RUNNING 槽位状态
  const staleStatePath = path.join(rpgInbox, 'auto-driver-state.json');
  fs.writeFileSync(staleStatePath, JSON.stringify({
    runId: 'ad_stale_01',
    slotId: 'FeiTuGamePrj_rpg',
    status: 'RUNNING',
    activeDispatches: [{ sessionId: 'ag_old', roleId: 'QA_FeiTuGamePrj_rpg' }],
  }), 'utf8');

  // 准备一个带磁盘 .db 的会话用于验证 DELETE ?hide=1 不会反弹复活
  const convId = '22222222-3333-4444-5555-666666666666';
  fs.mkdirSync(path.join(cliDir, 'conversations'), { recursive: true });
  fs.mkdirSync(path.join(cliDir, 'annotations'), { recursive: true });
  fs.writeFileSync(path.join(cliDir, 'conversations', convId + '.db'), 'db');
  fs.writeFileSync(path.join(cliDir, 'annotations', convId + '.pbtxt'), 'title: "_QA_FeiTuGamePrj_rpg_"\n');

  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      inbox_dir: path.join(studioDir, 'SimpleFileBrain', 'Agent_Inbox'),
      workspaces: [{ id: 'StudioFix', name: 'StudioFix', cwd: studioDir }],
      projects: [{ id: 'StudioFix', name: 'StudioFix', cwd: studioDir }],
    },
  }));

  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    sessionsFile: path.join(tmpDir, 'ag_sessions.json'),
    cliDataDir: cliDir,
    desktopDataDir: deskDir,
    execFileFn: (b, a, o, cb) => cb(null, '', ''),
    disableReloadWatcher: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    deferAutoDriverFirstTick: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
    disableRestartAutoResumeTimer: true,
  });

  // 1. 磁盘残留 RUNNING 必须自动修正为 PAUSED_BY_RESTART（不再冒充 STOPPED_BY_HUMAN），且项目 state 不得误报 running
  const studios = adapter._internal.discoverFederatedStudios();
  const sp = studios[0].subprojects[0];
  assert.equal(sp.slotStatus, 'PAUSED_BY_RESTART');
  assert.notEqual(sp.state, 'running');
  const healedDisk = JSON.parse(fs.readFileSync(staleStatePath, 'utf8'));
  assert.equal(healedDisk.status, 'PAUSED_BY_RESTART');
  assert.deepEqual(healedDisk.activeDispatches, []);

  // 2. DELETE /ag/api/sessions/:id?hide=1 删除内存会话并同步隐藏底层 conversationId，刷新不再复活
  const s = adapter._internal.createSession({ projectId: 'StudioFix', conversationId: convId, source: 'cli', title: '_QA_FeiTuGamePrj_rpg_' });
  async function callApi(method, url) {
    const req = Readable.from([]);
    req.method = method;
    req.url = url;
    req.headers = {};
    let status = 0;
    const chunks = [];
    await adapter.handleRequest(req, {
      writeHead(c) { status = c; },
      end(b) { if (b) chunks.push(Buffer.isBuffer(b) ? b : Buffer.from(String(b), 'utf8')); },
    });
    return { status, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  }
  const delRes = await callApi('DELETE', `/ag/api/sessions/${s.id}?hide=1`);
  assert.equal(delRes.status, 200);
  assert.equal(delRes.json.hidden, true);
  const convRes = await callApi('GET', '/ag/api/conversations');
  assert.equal(convRes.json.sessions.some((x) => x.id === s.id), false);
  assert.equal(convRes.json.cliConversations.some((x) => x.id === convId), false);

  // 3. 前端包含中台去重项目角色逻辑、项目状态不依赖陈旧 slotStatus 且移除带 ?hide=1
  const clientJs = fs.readFileSync(path.join(__dirname, 'web', 'antigravity-client.js'), 'utf8');
  assert.ok(clientJs.includes('subRoleProjIds'));
  assert.equal(clientJs.includes("sp.slotStatus === 'RUNNING'"), false);
  assert.ok(clientJs.includes("? '?hide=1' : ''"));
  assert.equal(/\b(?:const|let)\s+[a-zA-Z_$]/.test(clientJs), false);
  assert.equal(/=>/.test(clientJs), false);
  new Function(clientJs);

  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('有界自动重试策略：根因归类、15s→30s→60s 递增退避、3 次同因彻底放弃（直连对话 + auto-driver）', async () => {
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');
  const retryPolicy = require('./retry-policy');
  const { createAutoDriver } = require('./auto-driver');

  // 1. 根因归类：硬错误不重试，瞬态错误递增退避并在 3 次同因后放弃
  assert.equal(retryPolicy.classifyFailureReason('401 Invalid API key').retryable, false);
  assert.equal(retryPolicy.classifyFailureReason('USER_CANCELED', { canceled: true }).retryable, false);
  assert.equal(retryPolicy.classifyFailureReason('项目目录不存在：X:\\bad').retryable, false);
  const netCls = retryPolicy.classifyFailureReason('fetch failed: ECONNRESET');
  assert.equal(netCls.code, 'NETWORK_ERROR');
  assert.equal(netCls.retryable, true);

  let hist = [];
  const d1 = retryPolicy.evaluateRetryDecision(hist, netCls);
  assert.equal(d1.shouldRetry, true);
  assert.equal(d1.retryAttempt, 1);
  assert.equal(d1.delayMs, 15000);
  hist = d1.history;

  const d2 = retryPolicy.evaluateRetryDecision(hist, netCls);
  assert.equal(d2.shouldRetry, true);
  assert.equal(d2.retryAttempt, 2);
  assert.equal(d2.delayMs, 30000);
  hist = d2.history;

  const d3 = retryPolicy.evaluateRetryDecision(hist, netCls);
  assert.equal(d3.shouldRetry, true);
  assert.equal(d3.retryAttempt, 3);
  assert.equal(d3.delayMs, 60000);
  hist = d3.history;

  const d4 = retryPolicy.evaluateRetryDecision(hist, netCls);
  assert.equal(d4.shouldRetry, false);
  assert.equal(d4.giveUpKind, 'SAME_REASON_EXHAUSTED');
  assert.ok(d4.summary.includes('均因同一原因失败'));

  // 2. 直连对话：网络异常自动 3 次递增重试并带断点诊断，第 3 次重试仍同因失败后彻底放弃；401 硬错 0 重试
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-retry-test-'));
  const projDir = path.join(tmpDir, 'proj');
  fs.mkdirSync(projDir, { recursive: true });
  const cfgFile = path.join(tmpDir, 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: { projects: [{ id: 'Eng', name: '引擎', cwd: projDir }] },
  }));

  const spawnTimes = [];
  const sentPrompts = [];
  let mode = 'net-fail';
  const adapter = createAntigravityAdapter({
    configFile: cfgFile,
    sessionsFile: path.join(tmpDir, 'ag_sessions.json'),
    disablePersistence: true,
    disableReloadWatcher: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    deferAutoDriverFirstTick: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
    autoRetryDelaysMs: [20, 45, 80],
    spawnFn: () => {
      spawnTimes.push(Date.now());
      const p = new EventEmitter();
      p.stdout = new PassThrough();
      p.stderr = new PassThrough();
      p.stdin = new PassThrough();
      p.stdin.on('data', (buf) => {
        const line = String(buf).trim();
        if (!line) return;
        try {
          const parsed = JSON.parse(line);
          sentPrompts.push(parsed.message.content);
        } catch {}
        setTimeout(() => {
          if (mode === 'net-fail') {
            p.stderr.write('Error: read ECONNRESET socket hang up\n');
            p.emit('close', 1, null);
          } else if (mode === 'auth-fail') {
            p.stderr.write('HTTP 401 Unauthorized: invalid api key\n');
            p.emit('close', 1, null);
          }
        }, 5);
      });
      p.kill = () => {};
      return p;
    },
  });

  const s1 = adapter._internal.createSession({ projectId: 'Eng' });
  adapter._internal.sendUserMessage(s1, '请修复渲染器 Bug');
  await new Promise((r) => setTimeout(r, 320));

  assert.equal(spawnTimes.length, 4, '应执行 1 次初始 + 3 次重试，绝不超限');
  assert.equal(sentPrompts.length, 4);
  assert.ok(sentPrompts[1].includes('第 1/3 次重试') && sentPrompts[1].includes('NETWORK_ERROR'));
  assert.ok(sentPrompts[2].includes('第 2/3 次重试'));
  assert.ok(sentPrompts[3].includes('第 3/3 次重试'));
  const gap1 = spawnTimes[1] - spawnTimes[0];
  const gap2 = spawnTimes[2] - spawnTimes[1];
  const gap3 = spawnTimes[3] - spawnTimes[2];
  assert.ok(gap3 > gap1, `重试间隔应递增: gap1=${gap1}ms, gap2=${gap2}ms, gap3=${gap3}ms`);
  assert.ok(s1.messages.some((m) => m.role === 'system' && m.text.includes('均因同一原因失败')));

  // 2b. 硬错（401）绝不自动重试
  mode = 'auth-fail';
  spawnTimes.length = 0;
  const s2 = adapter._internal.createSession({ projectId: 'Eng' });
  adapter._internal.sendUserMessage(s2, '检查登录态');
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(spawnTimes.length, 1, '认证错误应 0 次重试');

  // 3. auto-driver 工单级 15s→30s→60s 递增退避 + 冷却期不误停 + 3 次同因熔断
  const inboxDir = path.join(tmpDir, 'SimpleFileBrain', 'Agent_Inbox');
  fs.mkdirSync(inboxDir, { recursive: true });
  fs.writeFileSync(path.join(inboxDir, 'inbox-Eng.md'), [
    '# inbox-Eng',
    '',
    '### [DISPATCHED] T-RETRY-001 | 引擎任务',
    '- **from**: PM',
    '- **to**: Eng',
    '- **priority**: P0',
    '- **created**: 2026-12-08 17:00',
    '- **detail**: 测试 3 次递增退避',
    '- **acceptance**: PASS',
  ].join('\n'), 'utf8');

  let fakeNow = 1000000;
  let drvDispatches = [];
  let fakeSess = { id: 's_drv', status: 'idle', messages: [] };
  const drv = createAutoDriver({
    rootDir: tmpDir,
    getInboxDir: () => inboxDir,
    getProjects: () => [{ id: 'Eng', name: '引擎', cwd: projDir }, { id: 'PM_Ops', name: 'PM_Ops', cwd: projDir }],
    getSessionById: () => fakeSess,
    dispatchRolePrompt: ({ roleId, prompt, ticketId }) => {
      drvDispatches.push({ roleId, prompt, ticketId, at: fakeNow });
      fakeSess = { id: 's_drv', status: 'running', messages: [], _lastStderr: '' };
      return { sessionId: 's_drv', cwd: projDir };
    },
    nowFn: () => fakeNow,
    disableTimer: true,
    disableCmdWatcher: true,
    retryDelaysMs: [15000, 30000, 60000],
  });

  drv.start({ mode: 'day', initiator: 'PM', ticketIds: ['T-RETRY-001'], maxRetriesPerTicket: 4, maxConsecutiveFailures: 5, maxTotalDispatches: 10 });
  assert.equal(drvDispatches.length, 1);

  // 初始失败 (503) -> 排第 1 次重试 (+15s)
  fakeSess = { id: 's_drv', status: 'error', _lastStderr: '503 Service Unavailable', messages: [] };
  drv.tick();
  assert.equal(drv.getStatus().state.status, 'RUNNING');
  fakeNow += 10000; // 仅过 10s，还在 15s 冷却期 -> 不派发、不误停
  drv.tick();
  assert.equal(drvDispatches.length, 1);
  assert.equal(drv.getStatus().state.status, 'RUNNING');

  fakeNow += 6000; // 到 16s -> 触发第 1 次重试，携带根因提示
  drv.tick();
  assert.equal(drvDispatches.length, 2);
  assert.ok(drvDispatches[1].prompt.includes('第 1/3 次重试') && drvDispatches[1].prompt.includes('UPSTREAM_5XX'));

  // 第 1 次重试仍 503 -> 排第 2 次重试 (+30s)
  fakeSess = { id: 's_drv', status: 'error', _lastStderr: '503 Service Unavailable', messages: [] };
  drv.tick();
  fakeNow += 20000; // 20s < 30s -> 仍在冷却
  drv.tick();
  assert.equal(drvDispatches.length, 2);
  fakeNow += 11000; // 31s -> 触发第 2 次重试
  drv.tick();
  assert.equal(drvDispatches.length, 3);
  assert.ok(drvDispatches[2].prompt.includes('第 2/3 次重试'));

  // 第 2 次重试仍 503 -> 排第 3 次重试 (+60s)
  fakeSess = { id: 's_drv', status: 'error', _lastStderr: '503 Service Unavailable', messages: [] };
  drv.tick();
  fakeNow += 50000; // 50s < 60s -> 仍在冷却
  drv.tick();
  assert.equal(drvDispatches.length, 3);
  fakeNow += 11000; // 61s -> 触发第 3 次重试
  drv.tick();
  assert.equal(drvDispatches.length, 4);
  assert.ok(drvDispatches[3].prompt.includes('第 3/3 次重试'));

  // 第 3 次重试仍同因 503 -> 彻底放弃并 FUSE_TRIPPED
  fakeSess = { id: 's_drv', status: 'error', _lastStderr: '503 Service Unavailable', messages: [] };
  drv.tick();
  const finalSt = drv.getStatus().state;
  assert.equal(finalSt.status, 'FUSE_TRIPPED');
  assert.ok(finalSt.stopReason.includes('均因同一原因失败'));

  drv.shutdown();
  adapter.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('未读绿点持久化水位：ag_read_state.json 跨重启留存、POST /ag/api/conversations/ack 单调推进、result/磁盘 transcript 精确产出 lastActivityTs 且前端 ES5 合规', async () => {
  const { Readable } = require('node:stream');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-read-state-'));
  const cfgFile = path.join(tmpDir, 'config.json');
  const sessionsFile = path.join(tmpDir, 'ag_sessions.json');
  const readStateFile = path.join(tmpDir, 'ag_read_state.json');
  const cliDir = path.join(tmpDir, 'cli_data');
  const deskDir = path.join(tmpDir, 'desk_data');
  const wsDir = path.join(tmpDir, 'MyStudio');
  fs.mkdirSync(wsDir, { recursive: true });
  fs.mkdirSync(cliDir, { recursive: true });
  fs.mkdirSync(deskDir, { recursive: true });

  const convId = '11111111-2222-4333-8444-555555555555';
  const dbPath = path.join(cliDir, 'conversations', convId + '.db');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  fs.writeFileSync(dbPath, Buffer.from('SQLite format 3\0'));
  const transcriptPath = path.join(cliDir, 'brain', convId, '.system_generated', 'logs', 'transcript.jsonl');
  fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
  fs.writeFileSync(transcriptPath, JSON.stringify({ role: 'assistant', text: 'done' }) + '\n', 'utf8');

  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      default_cwd: wsDir,
      workspaces: [{ id: 'MyStudio', name: 'MyStudio', cwd: wsDir }],
      projects: [{ id: 'Eng', name: '引擎', cwd: wsDir }],
    },
  }), 'utf8');

  const baseTs = Date.now() - 60000;
  const makeAdapter = () => createAntigravityAdapter({
    agyBin: process.execPath,
    configFile: cfgFile,
    sessionsFile,
    readStateFile,
    cliDataDir: cliDir,
    desktopDataDir: deskDir,
    initialReadBaselineTs: baseTs,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    deferAutoDriverFirstTick: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
  });

  async function callApi(adapterObj, method, url, body) {
    const req = body !== undefined ? Readable.from([JSON.stringify(body)]) : Readable.from([]);
    req.method = method;
    req.url = url;
    req.headers = {};
    let status = 0;
    const chunks = [];
    await adapterObj.handleRequest(req, {
      writeHead(c) { status = c; },
      end(b) { if (b) chunks.push(Buffer.isBuffer(b) ? b : Buffer.from(String(b), 'utf8')); },
    });
    return { status, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  }

  const a1 = makeAdapter();
  try {
    // 1. 首次启动固化 baselineTs 并落盘 ag_read_state.json
    assert.equal(fs.existsSync(readStateFile), true);
    const rs1 = a1._internal.getReadStatePayload();
    assert.equal(rs1.baselineTs, baseTs);

    // 2. 创建会话并触发 result 完成事件 -> lastActivityTs 大于 baselineTs（驱动刷新后仍亮绿点）
    const sess = a1._internal.createSession({ projectId: 'Eng', cwd: wsDir, title: '引擎任务', conversationId: convId });
    a1._internal.handleStreamEvent(sess, {
      event: 'result',
      result: { status: 'SUCCESS', response: '任务已完工', conversation_id: convId },
    });
    const convResp1 = await callApi(a1, 'GET', '/ag/api/conversations');
    assert.equal(convResp1.status, 200);
    assert.ok(convResp1.json.readState && convResp1.json.readState.baselineTs === baseTs);
    const serialized = convResp1.json.sessions.find((x) => x.id === sess.id);
    assert.ok(serialized);
    assert.ok(serialized.lastActivityTs > baseTs, '完工后 lastActivityTs 必须大于 baselineTs');
    assert.ok(serialized.lastCompletedTurnTs > baseTs, 'result 事件必须记录完成时刻 lastCompletedTurnTs');

    // 3. POST /ag/api/conversations/ack 单调推进水位（忽略更小时间戳）
    const ackTs = serialized.lastActivityTs + 500;
    const ackResp = await callApi(a1, 'POST', '/ag/api/conversations/ack', {
      keys: [convId, 'sess:' + sess.id, 'role:Eng'],
      ts: ackTs,
      ackWarn: true,
    });
    assert.equal(ackResp.status, 200);
    assert.equal(ackResp.json.ok, true);
    assert.equal(ackResp.json.readState.readAckTs[convId], ackTs);
    assert.equal(ackResp.json.readState.readAckTs['sess:' + sess.id], ackTs);
    assert.equal(ackResp.json.readState.warnAckTs[convId], ackTs);

    // 尝试回退更小 ts 不得覆盖
    const olderAck = await callApi(a1, 'POST', '/ag/api/conversations/ack', {
      keys: [convId],
      ts: ackTs - 10000,
    });
    assert.equal(olderAck.json.readState.readAckTs[convId], ackTs);
  } finally {
    a1.shutdown();
  }

  // 4. 重启新 adapter 实例：ag_read_state.json 中的 baselineTs 与 readAckTs 完整恢复
  const a2 = makeAdapter();
  try {
    const rs2 = a2._internal.getReadStatePayload();
    assert.equal(rs2.baselineTs, baseTs);
    assert.ok(rs2.readAckTs[convId] > baseTs, '重启后已读水位必须从 ag_read_state.json 恢复');

    // 5. 模拟后台 CLI 独立追加 transcript.jsonl（更新磁盘 mtime）-> lastActivityTs 自动感知最新时间
    const futureSec = (Date.now() + 5000) / 1000;
    fs.utimesSync(transcriptPath, futureSec, futureSec);
    const convResp2 = await callApi(a2, 'GET', '/ag/api/conversations');
    const sess2 = convResp2.json.sessions.find((x) => x.conversationId === convId);
    assert.ok(sess2);
    assert.ok(sess2.lastActivityTs > rs2.readAckTs[convId], '后台 CLI 刷新 transcript 后 lastActivityTs 必须超过旧已读水位');

    // 6. 前端脚本 ES5 语法校验与持久化绿点关键函数断言
    const clientJs = fs.readFileSync(path.join(__dirname, 'web', 'antigravity-client.js'), 'utf8');
    new Function(clientJs);
    assert.ok(clientJs.includes('mergeServerReadState'));
    assert.ok(clientJs.includes('getEffectiveReadAckTs'));
    assert.ok(clientJs.includes('/ag/api/conversations/ack'));
    assert.ok(clientJs.includes('ag_read_ack_ts'));
    assert.ok(clientJs.includes('ag_read_baseline_ts'));
  } finally {
    a2.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('消息底栏快捷操作（复制/折叠）与工单默认单行折叠逻辑：前端 ES5 与样式完整存在', () => {
  const clientFiles = [
    path.join(__dirname, 'web', 'antigravity-client.js'),
    ...fs.readdirSync(path.join(__dirname, 'web', 'client')).filter((f) => f.endsWith('.js')).sort().map((f) => path.join(__dirname, 'web', 'client', f)),
  ];
  const clientParts = clientFiles.map((fp) => fs.readFileSync(fp, 'utf8'));
  const clientJs = clientParts.join('\n');
  const cssText = fs.readFileSync(path.join(__dirname, 'web', 'antigravity.css'), 'utf8');
  // 严格 ES5 可解析（覆盖拆解后的全部前端子模块）
  for (const part of clientParts) new Function(part);
  assert.ok(clientJs.includes('function extractTicketSummaryLine('));
  assert.ok(clientJs.includes('function analyzeMessageFoldMeta('));
  assert.ok(clientJs.includes('function setMessageFolded('));
  assert.ok(clientJs.includes('data-toggle-fold='));
  assert.ok(clientJs.includes('data-copy-msg='));
  assert.ok(clientJs.includes('msg-fold-summary'));
  assert.ok(clientJs.includes('msg-footer'));
  assert.ok(cssText.includes('.msg-fold-summary'));
  assert.ok(cssText.includes('.msg.user.is-ticket'));
  assert.ok(cssText.includes('.msg.user .msg-footer'));
});
