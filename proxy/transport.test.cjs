'use strict';
const test=require('node:test'), assert=require('node:assert/strict'), vm=require('node:vm');
const {EventEmitter}=require('node:events');
const fs=require('node:fs'), path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'server.js'),'utf8');
test('WebSocket upgrade preserves raw bytes without injecting timer frames',()=>{
  let handler, calls=0, timers=[];
  const socket=new EventEmitter(); socket.writable=true; socket.destroyed=false;
  const output=[]; socket.write=c=>output.push(Buffer.from(c)); socket.destroy=()=>{socket.destroyed=true;}; socket.setKeepAlive=(enabled)=>assert.equal(enabled,true);
  const section=source.slice(source.indexOf("server.on('upgrade'"), source.indexOf('\nloadSessions();'));
  const ctx={server:{on:(event,fn)=>{handler=fn;}},proxy:{ws:()=>{calls++;}},sessionOk:()=>true,clientIp:()=>'',logLine(){},TARGET:'http://unused',Date,Buffer,setInterval:fn=>{timers.push(fn);return 1;},clearInterval(){}};
  vm.runInNewContext(section,ctx);
  handler({headers:{origin:'https://example'},url:'/api/remote.mux'},socket,Buffer.alloc(0));
  for(const tick of timers)tick(); assert.equal(calls,1); assert.equal(output.length,0,'no bytes before upstream 101');
  const frame=Buffer.from([0x81,6,65,66,67,68,69,70]);socket.write(frame.subarray(0,4));for(const tick of timers)tick();socket.write(frame.subarray(4));
  assert.deepEqual(Buffer.concat(output),frame,'no control bytes inserted inside split data frame');
  socket.emit('close');
});
test('iOS Map upsert shim preserves undefined values and lazy callback semantics',()=>{
  const begin=source.indexOf('// ---- Map upsert helpers'), end=source.indexOf('// ---- ES2024 Iterator',begin);
  assert.ok(begin>0&&end>begin);
  const ctx=vm.createContext({});
  vm.runInContext('delete Map.prototype.getOrInsert; delete Map.prototype.getOrInsertComputed;',ctx);
  vm.runInContext(source.slice(begin,end),ctx);
  const result=vm.runInContext('(function(){var m=new Map(),calls=0;m.set("old",undefined);var a=m.getOrInsertComputed("old",function(){calls++;return 2;});var b=m.getOrInsertComputed("new",function(k){calls++;return k;});return [a,b,calls,m.getOrInsert("new",3),m.getOrInsert("x",4)];})()',ctx);
  assert.deepEqual(Array.from(result),[undefined,'new',1,'new',4]);
});
test('request logs retain bundle revision but redact tokens and session queries',()=>{
  const start=source.indexOf('function reqShort(req)'), end=source.indexOf('const server =',start);
  const ctx=vm.createContext({URL});vm.runInContext(source.slice(start,end)+';globalThis.short=reqShort;',ctx);
  assert.equal(ctx.short({method:'GET',url:'/?token=secret'}),'GET /');
  assert.equal(ctx.short({method:'GET',url:'/plugins/??a.js&rev=abcd'}),'GET /plugins/ rev=abcd');
  assert.equal(ctx.short({method:'GET',url:'/api/list?sessionId=private'}),'GET /api/list');
});
test('resolveListenHost defaults to 127.0.0.1 and honors config listen_lan and env overrides', () => {
  const os = require('node:os');
  const start = source.indexOf('function resolveListenHost(');
  const end = source.indexOf('const LISTEN_HOST =', start);
  assert.ok(start > 0 && end > start);
  const ctx = vm.createContext({ fs, os, path, process });
  vm.runInContext(source.slice(start, end) + ';globalThis.resolveListenHost = resolveListenHost;', ctx);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-lan-test-'));
  try {
    const cfgPath = path.join(tmpDir, 'config.json');
    assert.equal(ctx.resolveListenHost({}, cfgPath), '127.0.0.1');
    fs.writeFileSync(cfgPath, JSON.stringify({ listen_lan: false }), 'utf8');
    assert.equal(ctx.resolveListenHost({}, cfgPath), '127.0.0.1');
    fs.writeFileSync(cfgPath, JSON.stringify({ listen_lan: true }), 'utf8');
    assert.equal(ctx.resolveListenHost({}, cfgPath), '0.0.0.0');
    assert.equal(ctx.resolveListenHost({ DSH_PROXY_LISTEN_LAN: '0' }, cfgPath), '127.0.0.1');
    assert.equal(ctx.resolveListenHost({ DSH_PROXY_LISTEN_LAN: '1' }, path.join(tmpDir, 'missing.json')), '0.0.0.0');
    assert.equal(ctx.resolveListenHost({ DSH_PROXY_HOST: '192.168.1.10' }, cfgPath), '192.168.1.10');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Web AG client preserves reading scroll on reconnect/reload and avoids false CLI unavailable on network errors', () => {
  const clientJs = fs.readFileSync(path.join(__dirname, 'web', 'antigravity-client.js'), 'utf8');
  assert.ok(clientJs.includes('ag_chat_scroll_pos_v1'));
  assert.ok(clientJs.includes('preserveScroll: true'));
  assert.ok(clientJs.includes('ngrok-skip-browser-warning'));
  assert.ok(clientJs.includes('accountState.networkError'));
  // SSE 收到后台新工单/外部 user 消息时不得强制跳底，需保持原阅读位置并标亮「有新消息 · 回到底部」
  const userEvIdx = clientJs.indexOf("es.addEventListener('user'");
  assert.ok(userEvIdx > 0);
  const userEvBlock = clientJs.slice(userEvIdx, userEvIdx + 700);
  assert.ok(userEvBlock.includes('pushLiveMessage(d.message, false)'));
  assert.ok(userEvBlock.includes('pushLiveMessage(d.assistantMessage, false)'));
  assert.ok(clientJs.includes('var keepReadingPos = !forceScroll && !near;'));
  assert.doesNotThrow(() => new Function(clientJs));
});
test('fs-explorer previews oversized UTF-8 Chinese text up to 512 KB without corrupting trailing characters', () => {
  const os = require('node:os');
  const fsExplorer = require('./fs-explorer.js');
  assert.equal(fsExplorer.PREVIEW_BYTES, 512 * 1024);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-fsexp-512k-'));
  try {
    // 超过 1 MB 的中文长文本，且在 512 KB 边界刻意偏移 1 字节以触发 UTF-8 多字节截断保护
    const prefix = 'A';
    const unit = '第一章 荒原晨雾：林凡推开铁门，远方风沙卷起残阳。\r\n';
    const repeatCount = Math.ceil((1150 * 1024) / Buffer.byteLength(unit, 'utf8'));
    const fullText = prefix + unit.repeat(repeatCount);
    const novelPath = path.join(tmpDir, 'long-novel.txt');
    fs.writeFileSync(novelPath, fullText, 'utf8');
    const res = fsExplorer.readWorkspaceFile(tmpDir, 'long-novel.txt');
    assert.equal(res.kind, 'too_large');
    assert.equal(res.editable, false);
    assert.ok(res.previewBytes > 500 * 1024 && res.previewBytes <= 512 * 1024);
    assert.equal(res.content.includes('\uFFFD'), false, 'no broken trailing UTF-8 char');
    assert.ok(res.lineCount > 5000);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Web AG long-text preview rail, reader parser, paragraph splice, and ES5/HTML gates hold', () => {
  const html = fs.readFileSync(path.join(__dirname, 'antigravity.html'), 'utf8');
  const htmlLines = html.split(/\r?\n/).length;
  assert.ok(htmlLines < 350, 'antigravity.html must stay < 350 lines, got ' + htmlLines);
  for (const id of ['fileStage', 'fileRail', 'filePreviewCard', 'btnFileSearch', 'fileFontCtrl', 'btnFileFontDec', 'btnFileFontInc']) {
    assert.ok(html.includes('id="' + id + '"'), 'missing #' + id);
  }
  const clientJs = fs.readFileSync(path.join(__dirname, 'web', 'antigravity-client.js'), 'utf8');
  const start = clientJs.indexOf('var FILE_SCROLL_KEY =');
  const end = clientJs.indexOf('function showFileTreeView()', start);
  assert.ok(start > 0 && end > start);
  const section = clientJs.slice(start, end);
  assert.equal(/\b(const|let)\s+/.test(section), false, 'file reader section must be pure ES5 (no const/let)');
  assert.equal(/=>/.test(section), false, 'file reader section must be pure ES5 (no arrow functions)');
  assert.ok(clientJs.includes('ag_file_scroll_pos_v1'));
  assert.ok(clientJs.includes('saveInlineParaEdit'));
  assert.ok(clientJs.includes('quoteParagraphToAgent'));
  assert.ok(clientJs.includes('runFileSearch'));
  // 直接在沙箱测试核心段落解析与单段保序回写逻辑（验证单换行中文小说 & CRLF 保留）
  const helperStart = clientJs.indexOf('function detectFileEol(');
  const helperEnd = clientJs.indexOf('function getFileViewMode(', helperStart);
  const ctx = vm.createContext({});
  vm.runInContext(clientJs.slice(helperStart, helperEnd) + ';globalThis.parse=parseFileParagraphBlocks;globalThis.splice=spliceParagraphIntoContent;', ctx);
  const sample = '第一章 启程\r\n　　林凡推开木门。\r\n　　外头下着细雨。\r\n　　他紧了紧衣领。\r\n　　远处传来钟声。\r\n　　街巷空无一人。\r\n第二章 相遇\r\n　　茶馆里灯火昏黄。';
  const blocks = ctx.parse(sample);
  assert.equal(blocks.length, 8);
  assert.equal(blocks[0].isChapter, true);
  assert.equal(blocks[6].isChapter, true);
  assert.equal(blocks[2].startLine, 3);
  const spliced = ctx.splice(sample, blocks[2].startLine, blocks[2].endLine, '　　外头暴雨倾盆。');
  assert.ok(spliced.includes('\r\n'), 'preserves CRLF line endings');
  assert.ok(spliced.includes('　　外头暴雨倾盆。\r\n　　他紧了紧衣领。'));
  assert.ok(spliced.startsWith('第一章 启程\r\n　　林凡推开木门。\r\n'));
});
test('patient idle reload defers when session or auto-driver is busy without force-kill, and reloads once idle', async () => {
  const os = require('node:os');
  const { Readable } = require('node:stream');
  const { createAntigravityAdapter } = require('./antigravity.js');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-patient-reload-'));
  const flagFile = path.join(tmpDir, 'reload-proxy.flag');
  let exitCode = null;
  const adapter = createAntigravityAdapter({
    agyBin: process.execPath,
    defaultCwd: tmpDir,
    stateFile: path.join(tmpDir, 'sessions.json'),
    agyHome: path.join(tmpDir, 'agy_home'),
    appDataDir: path.join(tmpDir, 'appdata'),
    autoDriver: { stateFile: path.join(tmpDir, 'ad.json'), auditFile: path.join(tmpDir, 'ad.jsonl') },
    disablePersistence: true,
    reloadFlagFile: flagFile,
    reloadPollMs: 25,
    reloadBusyRetryMs: 80,
    reloadSettleMs: 0,
    exitFn: (c) => { exitCode = c; },
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    deferAutoDriverFirstTick: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
  });
  try {
    // 1. 模拟活跃会话 running：等待超过多个重试周期绝不强杀，并对外暴露 pendingReload 状态
    adapter._internal.sessions.set('s_busy', { id: 's_busy', status: 'running', messages: [], updatedAt: Date.now() });
    fs.writeFileSync(flagFile, JSON.stringify({ requestedAt: Date.now(), reason: 'patient-test' }), 'utf8');
    await new Promise((r) => setTimeout(r, 220));
    assert.equal(exitCode, null, 'must NOT force-exit while agent is busy');
    const stBusy = adapter._internal.getPendingReloadState();
    assert.equal(stBusy.pending, true);
    assert.equal(stBusy.busyCount, 1);
    assert.ok(stBusy.retryCount >= 2, 'retried patiently across multiple intervals');

    // 验证 /ag/api/conversations?includeDesktop=0 不混入桌面会话，且 /ag/api/desktop-conversations 可按需读取
    async function callGet(url) {
      const req = Readable.from([]);
      req.method = 'GET';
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
    const convNoDesk = await callGet('/ag/api/conversations?includeDesktop=0');
    assert.equal(convNoDesk.status, 200);
    assert.equal(convNoDesk.json.includeDesktop, false);
    assert.deepEqual(convNoDesk.json.desktopConversations, []);
    assert.equal(convNoDesk.json.pendingReload.pending, true);
    const deskOnly = await callGet('/ag/api/desktop-conversations');
    assert.equal(deskOnly.status, 200);
    assert.equal(deskOnly.json.ok, true);
    assert.ok(Array.isArray(deskOnly.json.desktopConversations));

    // 2. 会话转 idle 后，下一轮检查自动安全重载
    adapter._internal.sessions.get('s_busy').status = 'idle';
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(exitCode, 0, 'reloads cleanly once all agents are idle');
    const flagDone = JSON.parse(fs.readFileSync(flagFile, 'utf8'));
    assert.ok(flagDone.consumedAt > 0);
    assert.equal(flagDone.forcedByTimeout, false);
    assert.ok(flagDone.deferredChecks >= 2);
  } finally {
    adapter.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
test('QA rail highlight sync + auto-scroll, pending reload banner, and manual desktop import modal exist in UI', () => {
  const html = fs.readFileSync(path.join(__dirname, 'antigravity.html'), 'utf8');
  assert.ok(html.split(/\r?\n/).length < 350);
  assert.ok(html.includes('id="btnImportDesktop"'));
  const css = fs.readFileSync(path.join(__dirname, 'web', 'antigravity.css'), 'utf8');
  assert.ok(css.includes('.qa-tick-hit.active .qa-tick-bar'));
  assert.ok(css.includes('#60a5fa'));
  assert.ok(css.includes('.reload-pending-banner'));
  const clientJs = fs.readFileSync(path.join(__dirname, 'web', 'antigravity-client.js'), 'utf8');
  assert.ok(clientJs.includes('scrollTickIntoRailView'));
  assert.ok(clientJs.includes('applyActiveQaTickDom'));
  assert.ok(clientJs.includes('openDesktopImportModal'));
  assert.ok(clientJs.includes('/ag/api/desktop-conversations'));
  assert.ok(clientJs.includes('includeDesktop=0'));
  assert.ok(clientJs.includes('renderPendingReloadBanner'));
});
test('fs-explorer Git changes & unified diff work for modified and untracked files, plus stepProgress & contextStats', async () => {
  const os = require('node:os');
  const { execFileSync } = require('node:child_process');
  const fsExplorer = require('./fs-explorer.js');
  const { buildSessionOutline } = require('./antigravity.js');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-git-diff-test-'));
  try {
    execFileSync('git', ['init'], { cwd: tmpDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmpDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: tmpDir, stdio: 'ignore' });
    fs.writeFileSync(path.join(tmpDir, 'chapter1.txt'), '第一章\n旧段落一\n旧段落二\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: tmpDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: tmpDir, stdio: 'ignore' });
    // 修改一个已追踪文件 + 新建一个未追踪文件 + 新建一个未追踪目录
    fs.writeFileSync(path.join(tmpDir, 'chapter1.txt'), '第一章\n新段落一（润色版）\n旧段落二\n新增尾段\n', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'chapter2.txt'), '第二章\n新章节正文\n', 'utf8');
    fs.mkdirSync(path.join(tmpDir, 'drafts'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'drafts', 'idea.txt'), '灵感草稿\n', 'utf8');

    const status = fsExplorer.getWorkspaceGitChanges(tmpDir);
    assert.equal(status.ok, true);
    assert.equal(status.isGitRepo, true);
    assert.equal(status.totalChanged, 3);
    const modEntry = status.repos[0].files.find((f) => f.relPath === 'chapter1.txt');
    const newEntry = status.repos[0].files.find((f) => f.relPath === 'chapter2.txt');
    const dirEntry = status.repos[0].files.find((f) => f.relPath === 'drafts');
    assert.ok(modEntry && modEntry.status === 'M' && modEntry.insertions >= 2 && modEntry.deletions >= 1);
    assert.ok(newEntry && newEntry.status === '?');
    assert.ok(dirEntry && dirEntry.status === '?' && dirEntry.isDir === true);

    const modDiff = fsExplorer.getWorkspaceGitFileDiff(tmpDir, 'chapter1.txt', '');
    assert.ok(modDiff.diff.includes('-旧段落一'));
    assert.ok(modDiff.diff.includes('+新段落一（润色版）'));
    const newDiff = fsExplorer.getWorkspaceGitFileDiff(tmpDir, 'chapter2.txt', '');
    assert.equal(newDiff.synthesized, true);
    assert.ok(newDiff.diff.includes('+第二章'));
    const dirDiff = fsExplorer.getWorkspaceGitFileDiff(tmpDir, 'drafts', '');
    assert.equal(dirDiff.isDir, true);
    assert.ok(dirDiff.diff.includes('idea.txt'));

    // 子目录工作区向上探仓（src/ 本身无 .git）
    fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'src', 'mod.js'), 'export const a = 1;\n', 'utf8');
    execFileSync('git', ['add', 'src/mod.js'], { cwd: tmpDir, stdio: 'pipe' });
    execFileSync('git', ['commit', '-m', 'add mod'], { cwd: tmpDir, stdio: 'pipe' });
    fs.writeFileSync(path.join(tmpDir, 'src', 'mod.js'), 'export const a = 2;\n', 'utf8');
    const subStatus = await fsExplorer.getWorkspaceGitChangesAsync(path.join(tmpDir, 'src'), true);
    assert.equal(subStatus.isGitRepo, true);
    assert.equal(subStatus.totalChanged, 1);
    assert.equal(subStatus.repos[0].files[0].relPath, 'mod.js');
    assert.equal(subStatus.repos[0].files[0].fullRelPath, 'mod.js');
    const subDiff = await fsExplorer.getWorkspaceGitFileDiffAsync(path.join(tmpDir, 'src'), 'mod.js', '');
    assert.ok(subDiff.diff.includes('+export const a = 2;'));

    // 多仓父目录：全干净时 isGitRepo 仍为 true；有改动时自动拆解 repoRel
    const multiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-multi-git-'));
    try {
      const childRepo = path.join(multiDir, 'childA');
      fs.mkdirSync(childRepo, { recursive: true });
      execFileSync('git', ['init'], { cwd: childRepo, stdio: 'pipe' });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: childRepo, stdio: 'pipe' });
      execFileSync('git', ['config', 'user.name', 'Tester'], { cwd: childRepo, stdio: 'pipe' });
      fs.writeFileSync(path.join(childRepo, 'index.js'), 'console.log(1);\n', 'utf8');
      execFileSync('git', ['add', '.'], { cwd: childRepo, stdio: 'pipe' });
      execFileSync('git', ['commit', '-m', 'init'], { cwd: childRepo, stdio: 'pipe' });
      const cleanMulti = await fsExplorer.getWorkspaceGitChangesAsync(multiDir, true);
      assert.equal(cleanMulti.isGitRepo, true, 'clean multi-repo root must still report isGitRepo=true');
      assert.equal(cleanMulti.totalChanged, 0);
      fs.writeFileSync(path.join(childRepo, 'index.js'), 'console.log(2);\n', 'utf8');
      const autoSplitDiff = await fsExplorer.getWorkspaceGitFileDiffAsync(multiDir, 'childA/index.js', '');
      assert.equal(autoSplitDiff.repoRel, 'childA');
      assert.equal(autoSplitDiff.relPath, 'index.js');
      assert.ok(autoSplitDiff.diff.includes('+console.log(2);'));
    } finally {
      fs.rmSync(multiDir, { recursive: true, force: true });
    }

    // 校验 buildSessionOutline contextStats（同时覆盖 agy 真实 parameters/output 字段）
    const outline = buildSessionOutline([
      { id: 'u1', role: 'user', text: '请帮我优化章节结构' },
      {
        id: 'a1',
        role: 'assistant',
        text: '已完成优化：' + '正文内容'.repeat(200),
        tools: [{ name: 'update_steps', state: 'DONE', parameters: { steps: [{ title: '步骤1', status: 'done' }] }, output: 'OK' }],
      },
    ]);
    assert.ok(outline.contextStats && outline.contextStats.turnCount === 1 && outline.contextStats.approxTokens > 200);
    const agSrc = fs.readFileSync(path.join(__dirname, 'antigravity.js'), 'utf8');
    assert.ok(agSrc.includes('t.parameters !== undefined && t.parameters !== null ? t.parameters : t.args'));
    assert.ok(agSrc.includes('reload aborted during settle window'));

    // 校验前端桌面平齐特性契约（无自动上下文长会话提示条，保留 /compact 手动入口与单轮耗时/Token 缩写）
    const clientJs = fs.readFileSync(path.join(__dirname, 'web', 'antigravity-client.js'), 'utf8');
    for (const sym of ['switchFilesTab', 'openGitFileDiff', 'findFileGitInfo', 'updateFilePreviewGitControls', 'toggleCurrentFileDiff', 'openImgLightbox', 'openSlashPalette', 'renderStepProgressHtml', 'formatDurationSec', 'formatCompactTokens', 'SLASH_PRESETS']) {
      assert.ok(clientJs.includes(sym), 'missing ' + sym);
    }
    assert.equal(clientJs.includes('updateContextHintBar'), false, 'auto long-context hint banner should be removed');
    assert.equal(clientJs.includes('ctxHintBar'), false, 'ctxHintBar should be removed');
    assert.equal(clientJs.includes('btnSlashMenu'), false, 'standalone / button should be removed');
    assert.ok(clientJs.includes("cmd: '/compact'"), 'manual /compact slash menu entry must remain');
    const htmlStr = fs.readFileSync(path.join(__dirname, 'antigravity.html'), 'utf8');
    assert.ok(htmlStr.includes('class="composer-side-acts"'), 'composer-side-acts wrapper must exist');
    assert.ok(htmlStr.indexOf('id="input"') < htmlStr.indexOf('id="btnUploadImg"'), 'textarea must come before upload button');
    assert.ok(htmlStr.indexOf('id="btnUploadImg"') < htmlStr.indexOf('id="btnSend"'), 'upload button must be above send button');
    const startIdx = clientJs.indexOf('// ===== 1. Git 改动 / Diff 预览面板');
    const endIdx = clientJs.indexOf('function initFilesPanel(', startIdx);
    const gitSection = clientJs.slice(startIdx, endIdx);
    assert.equal(/\b(const|let)\s+/.test(gitSection), false, 'git UI section must be ES5');
    assert.equal(/=>/.test(gitSection), false, 'git UI section must not use arrow functions');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('turn duration, token delta, /compact auto-reply, CHECKPOINT replay & persisted sanitization', () => {
  const ag = require('./antigravity');
  // 1. 拦截 agy 会话级 746106.7s 累计耗时，回落本轮真实墙钟 32.7s
  const startTs = 1797129884826;
  const endTs = 1797129917479;
  assert.equal(ag.resolveTurnDurationSeconds(746106.675, startTs, endTs), 32.7);
  // 合理单轮耗时则保留
  assert.equal(ag.resolveTurnDurationSeconds(31.2, startTs, endTs), 31.2);
  assert.equal(ag.formatDurationLabel(32.7), '32.7s');
  assert.equal(ag.formatDurationLabel(135), '2m 15s');
  assert.equal(ag.formatDurationLabel(3900), '1h 05m');
  assert.equal(ag.formatTokenLabel(5790), '5.8k');
  assert.equal(ag.formatTokenLabel(19248101), '19.2M');

  // 2. 本轮 token 计算优先级：transcript 本轮实录 > prevSessionUsage 差值 > cumulative 标注
  const fromTranscript = ag.computeTurnUsage(
    { input_tokens: 16665277, output_tokens: 2582824, cache_read_tokens: 395642311, total_tokens: 19248101 },
    null,
    null,
    { input_tokens: 2145, output_tokens: 3645, cache_read_tokens: 404362, total_tokens: 5790 },
  );
  assert.equal(fromTranscript.total_tokens, 5790);
  assert.equal(fromTranscript.cache_read_tokens, 404362);
  assert.equal(fromTranscript.cumulative, undefined);

  const fromDelta = ag.computeTurnUsage(
    { input_tokens: 100500, output_tokens: 20400, cache_read_tokens: 500000, total_tokens: 120900 },
    { input_tokens: 100000, output_tokens: 20000, cache_read_tokens: 450000, total_tokens: 120000 },
    null,
    null,
  );
  assert.deepEqual(fromDelta, { input_tokens: 500, output_tokens: 400, cache_read_tokens: 50000, total_tokens: 900 });

  const cumulativeFallback = ag.computeTurnUsage(
    { input_tokens: 16665277, output_tokens: 2582824, cache_read_tokens: 395642311, total_tokens: 19248101 },
    null,
    null,
    null,
  );
  assert.equal(cumulativeFallback.cumulative, true);

  // 3. /compact 自动确认响应
  const compactReply = ag.buildSlashCommandReply('/compact', 32.7, fromTranscript, 'SUCCESS');
  assert.ok(compactReply.includes('上下文压缩已完成'));
  assert.ok(compactReply.includes('32.7s'));
  assert.ok(compactReply.includes('5.8k'));

  // 4. 历史回放 parseTranscriptJsonl 遇到 /compact -> CHECKPOINT 自动生成确认回复与精确单轮 usage
  const fakeJsonl = [
    JSON.stringify({ step_index: 10, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: '2026-12-13T02:44:47Z', content: '<USER_REQUEST>\n/compact\n</USER_REQUEST>' }),
    JSON.stringify({ step_index: 11, source: 'SYSTEM', type: 'CHECKPOINT', created_at: '2026-12-13T02:45:19Z', input_tokens: 2145, output_tokens: 3645, cache_read_tokens: 404362, content: '# Resuming from a compaction' }),
  ].join('\n');
  const parsed = ag.parseTranscriptJsonl(fakeJsonl, null, 50);
  assert.equal(parsed.messages.length, 2);
  assert.equal(parsed.messages[1].role, 'assistant');
  assert.ok(parsed.messages[1].text.includes('上下文压缩已完成'));
  assert.equal(parsed.messages[1].usage.total_tokens, 5790);
  assert.equal(parsed.messages[1].durationSeconds, 32);

  // 5. 持久化历史消息纠偏（746106.7s -> 32.7s、空 /compact 补确认、旧累计大数打 cumulative 标）
  const sanitized = ag.sanitizePersistedMessages([
    { id: 'u1', role: 'user', text: '/compact', ts: startTs - 1 },
    {
      id: 'a1',
      role: 'assistant',
      text: '',
      status: 'SUCCESS',
      durationSeconds: 746106.6752632,
      usage: { input_tokens: 16665277, output_tokens: 2582824, cache_read_tokens: 395642311, total_tokens: 19248101 },
      ts: startTs,
      completedTs: endTs,
    },
  ]);
  assert.equal(sanitized[1].durationSeconds, 32.7);
  assert.equal(sanitized[1].usage.cumulative, true);
  assert.ok(sanitized[1].text.includes('上下文压缩已完成'));
  assert.ok(sanitized[1].text.includes('32.7s'));

  // 6. 端到端 handleStreamEvent：/compact 收到 746106.7s + 空 response + 1924万累计 usage 时，自动读取本轮 transcript 实录并生成友好确认回复
  const os = require('os');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-compact-e2e-'));
  try {
    const cid = '11111111-2222-3333-4444-555555555555';
    const logDir = path.join(tmpDir, 'brain', cid, '.system_generated', 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    const nowIso = new Date().toISOString();
    fs.writeFileSync(path.join(logDir, 'transcript.jsonl'), [
      JSON.stringify({ step_index: 100, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: nowIso, content: '<USER_REQUEST>\n/compact\n</USER_REQUEST>' }),
      JSON.stringify({ step_index: 101, source: 'SYSTEM', type: 'CHECKPOINT', created_at: nowIso, input_tokens: 2145, output_tokens: 3645, cache_read_tokens: 404362, content: '# Resuming from a compaction' }),
    ].join('\n') + '\n', 'utf8');
    const adapter = ag.createAntigravityAdapter({
      cliDataDir: tmpDir,
      desktopDataDir: path.join(tmpDir, 'desk'),
      configFile: path.join(tmpDir, 'cfg.json'),
      disablePersistence: true,
      log: () => {},
    });
    const fakeSess = {
      id: 'ag_compact_test',
      cwd: tmpDir,
      conversationId: cid,
      status: 'running',
      messages: [
        { id: 'u_c', role: 'user', text: '/compact', ts: Date.now() - 1200 },
      ],
      sseClients: new Set(),
      _turnStartTs: Date.now() - 1200,
      _turnBaseUsage: null,
      _turnLastUserText: '/compact',
      _turnStepUsage: null,
      currentAssistantMsg: null,
    };
    adapter._internal.handleStreamEvent(fakeSess, {
      event: 'result',
      result: {
        conversation_id: cid,
        status: 'SUCCESS',
        response: '',
        duration_seconds: 746106.6752632,
        usage: { input_tokens: 16665277, output_tokens: 2582824, cache_read_tokens: 395642311, total_tokens: 19248101 },
      },
    });
    const reply = fakeSess.messages[fakeSess.messages.length - 1];
    assert.equal(reply.role, 'assistant');
    assert.ok(reply.durationSeconds >= 0.1 && reply.durationSeconds < 10, 'must reject 746106.7s cumulative span, got ' + reply.durationSeconds);
    assert.equal(reply.usage.total_tokens, 5790);
    assert.equal(reply.usage.cache_read_tokens, 404362);
    assert.ok(reply.text.includes('✅ 上下文压缩已完成'));
    assert.ok(reply.text.includes('5.8k tokens'));
    adapter.shutdown();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('per-session profile JSON store, API isolation, stale-timestamp protection & client anti-crosstalk guards', async () => {
  const os = require('os');
  const http = require('http');
  const ag = require('./antigravity');
  // 1. 键名净化防路径穿越 + 时间戳保护合并
  assert.equal(ag.sanitizeSessionProfileKey('../evil/../../sess:1'), 'evil_sess_1');
  const mergedNew = ag.mergeSessionProfilePatch(
    { scroll: { mid: 'm20', idx: 20, relTop: -5, atBottom: false, savedAt: 2000 }, draft: 'hi', ui: { theme: 'dark' } },
    { scroll: { mid: 'm10', idx: 10, relTop: 0, atBottom: false, savedAt: 1000 }, ui: { fontSize: 16 } },
    'conv_1',
  );
  assert.equal(mergedNew.scroll.mid, 'm20', 'older scroll timestamp must not overwrite newer anchor');
  assert.equal(mergedNew.ui.theme, 'dark');
  assert.equal(mergedNew.ui.fontSize, 16);

  // 2. 服务端按会话独立 JSON 文件落盘 + GET/PATCH /profile + GET /sessions/:id 附带 profile + 跨会话严格隔离
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-sess-prof-'));
  const profilesDir = path.join(tmpDir, 'session-profiles');
  const sessionsFile = path.join(tmpDir, 'ag_sessions.json');
  const cfgFile = path.join(tmpDir, 'cfg.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ antigravity: { projects: [{ id: 'p1', name: 'P1', cwd: tmpDir }] } }));
  const adapter = ag.createAntigravityAdapter({
    cliDataDir: tmpDir,
    desktopDataDir: path.join(tmpDir, 'desk'),
    configFile: cfgFile,
    sessionsFile,
    sessionProfilesDir: profilesDir,
    log: () => {},
  });
  const sA = adapter._internal.createSession({ projectId: 'p1', cwd: tmpDir, title: 'Session A' });
  const sB = adapter._internal.createSession({ projectId: 'p1', cwd: tmpDir, title: 'Session B' });
  sA.conversationId = 'aaaaaaaa-1111-2222-3333-444444444444';
  sB.conversationId = 'bbbbbbbb-1111-2222-3333-444444444444';

  const server = http.createServer((req, res) => adapter.handleRequest(req, res, { log: () => {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const reqJson = (method, urlPath, body) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers: body ? { 'Content-Type': 'application/json' } : {} }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(data) }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });

  try {
    const pA = await reqJson('PATCH', '/ag/api/sessions/' + sA.id + '/profile', {
      scroll: { mid: 'a_m12', idx: 12, relTop: -14.5, atBottom: false, savedAt: 5000 },
      draft: 'draft for A',
      ui: { lastFilePath: 'README.md' },
    });
    assert.equal(pA.status, 200);
    assert.equal(pA.json.profile.scroll.mid, 'a_m12');

    const pB = await reqJson('PATCH', '/ag/api/sessions/' + sB.id + '/profile', {
      scroll: { mid: 'b_m88', idx: 88, relTop: 8, atBottom: false, savedAt: 5001 },
      draft: 'draft for B',
    });
    assert.equal(pB.status, 200);
    assert.equal(pB.json.profile.scroll.mid, 'b_m88');

    // 等待异步原子落盘完成，验证磁盘上确实为每个会话生成了独立 JSON 文件
    await new Promise((r) => setTimeout(r, 120));
    const fileA = path.join(profilesDir, sA.conversationId + '.json');
    const fileB = path.join(profilesDir, sB.conversationId + '.json');
    assert.equal(fs.existsSync(fileA), true);
    assert.equal(fs.existsSync(fileB), true);
    assert.equal(JSON.parse(fs.readFileSync(fileA, 'utf8')).scroll.mid, 'a_m12');
    assert.equal(JSON.parse(fs.readFileSync(fileB, 'utf8')).scroll.mid, 'b_m88');

    // GET /ag/api/sessions/:id 快照自带 profile，且 A/B 互不串台
    const snapA = await reqJson('GET', '/ag/api/sessions/' + sA.id + '?limit=20&compactTools=1');
    const snapB = await reqJson('GET', '/ag/api/sessions/' + sB.id + '?limit=20&compactTools=1');
    assert.equal(snapA.json.profile.scroll.mid, 'a_m12');
    assert.equal(snapA.json.profile.draft, 'draft for A');
    assert.equal(snapB.json.profile.scroll.mid, 'b_m88');
    assert.equal(snapB.json.profile.draft, 'draft for B');

    // 校验前端逐会话独立 Profile 与 4 道防串台门禁均存在且严格 ES5
    const clientJs = fs.readFileSync(path.join(__dirname, 'web', 'antigravity-client.js'), 'utf8');
    for (const sym of ['SESSION_PROFILE_KEY_PREFIX', 'resolveSessionProfileKey', 'mergeServerSessionProfile', 'updateSessionProfile', 'renderedSessionId', 'switchingLock', 'cancelPendingScrollPosSave']) {
      assert.ok(clientJs.includes(sym), 'missing ' + sym);
    }
    const pStart = clientJs.indexOf('// ===== 逐会话独立配置文件管理');
    const pEnd = clientJs.indexOf('function clearSearchMarks(', pStart);
    const profSec = clientJs.slice(pStart, pEnd);
    assert.equal(/\b(const|let)\s+/.test(profSec), false, 'profile manager must be ES5');
    assert.equal(/=>/.test(profSec), false, 'profile manager must not use arrow functions');
  } finally {
    server.close();
    adapter.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('workspace @ file search, /files/search HTTP endpoint, planMode tag, circular rings & ES5 model picker gates', async () => {
  const os = require('os');
  const http = require('http');
  const fsExplorer = require('./fs-explorer');
  const ag = require('./antigravity');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-plan-mention-'));
  const cfgFile = path.join(tmpDir, 'cfg.json');
  const profilesDir = path.join(tmpDir, 'session-profiles');
  fs.mkdirSync(path.join(tmpDir, 'src', 'ui'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, 'node_modules', 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(tmpDir, 'README.md'), '# hello\n', 'utf8');
  fs.writeFileSync(path.join(tmpDir, 'src', 'hero.js'), 'export const hp = 1;\n', 'utf8');
  fs.writeFileSync(path.join(tmpDir, 'src', 'ui', 'heroCard.js'), 'export const card = 1;\n', 'utf8');
  fs.writeFileSync(path.join(tmpDir, 'node_modules', 'pkg', 'hero.js'), 'ignored\n', 'utf8');
  fs.writeFileSync(cfgFile, JSON.stringify({ antigravity: { projects: [{ id: 'p1', name: 'P1', cwd: tmpDir }] } }));

  // 1. fs-explorer.searchWorkspaceFiles 过滤 node_modules 且按文件名优先排序
  const sRes = fsExplorer.searchWorkspaceFiles(tmpDir, 'hero', { limit: 10 });
  assert.equal(sRes.ok, true);
  assert.equal(sRes.matches.length, 2);
  assert.equal(sRes.matches[0].relPath, 'src/hero.js');
  assert.equal(sRes.matches[1].relPath, 'src/ui/heroCard.js');

  // 2. HTTP /files/search、/settings (model + effort + mode -> profile 落盘) 与 planMode 标记
  const adapter = ag.createAntigravityAdapter({
    cliDataDir: tmpDir,
    desktopDataDir: path.join(tmpDir, 'desk'),
    configFile: cfgFile,
    sessionsFile: path.join(tmpDir, 'ag_sessions.json'),
    sessionProfilesDir: profilesDir,
    log: () => {},
  });
  const sess = adapter._internal.createSession({ projectId: 'p1', cwd: tmpDir, title: 'Plan Test' });
  const server = http.createServer((req, res) => adapter.handleRequest(req, res, { log: () => {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const reqJson = (method, urlPath, body) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers: body ? { 'Content-Type': 'application/json' } : {} }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(data) }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });

  try {
    const fRes = await reqJson('GET', '/ag/api/sessions/' + sess.id + '/files/search?root=0&q=hero');
    assert.equal(fRes.status, 200);
    assert.equal(fRes.json.matches[0].relPath, 'src/hero.js');

    const setRes = await reqJson('POST', '/ag/api/sessions/' + sess.id + '/settings', {
      model: 'gemini-4-neon-high',
      effort: 'high',
      mode: 'plan',
    });
    assert.equal(setRes.status, 200);
    assert.equal(setRes.json.session.model, 'gemini-4-neon-high');
    assert.equal(setRes.json.session.effort, 'high');
    assert.equal(setRes.json.session.mode, 'plan');

    // 验证 plan 模式下收到助手回复时自动打上 planMode=true
    adapter._internal.handleStreamEvent(sess, {
      event: 'result',
      result: { status: 'SUCCESS', response: '## 实施计划\n1. 修改 hero.js' },
    });
    const lastMsg = sess.messages[sess.messages.length - 1];
    assert.equal(lastMsg.planMode, true);

    // 3. 验证 HTML < 350 行门禁、双圆形进度圈 DOM 契约、输入框底栏无语音按钮、以及新增 JS 纯 ES5
    const html = fs.readFileSync(path.join(__dirname, 'antigravity.html'), 'utf8');
    assert.ok(html.split(/\r?\n/).length < 350, 'antigravity.html must stay < 350 lines');
    for (const id of ['acctBar5h', 'acctBarWk', 'acctPct5h', 'acctPctWk', 'composerMetaBar', 'btnModelPicker', 'btnModeToggle']) {
      assert.ok(html.includes('id="' + id + '"'), 'HTML missing #' + id);
    }
    assert.equal(html.includes('btnVoiceInput'), false, 'voice input button should not be present per user decision');
    const topbarStart = html.indexOf('<div class="topbar">');
    const topbarEnd = html.indexOf('<div class="conn-banner"', topbarStart);
    const topbarHtml = html.slice(topbarStart, topbarEnd);
    assert.ok(topbarHtml.includes('id="btnFiles"') && topbarHtml.includes('id="btnSettings"'));
    assert.equal(topbarHtml.includes('id="btnBus"'), false, 'btnBus moved into settingsBar');
    assert.equal(topbarHtml.includes('id="btnHandoff"'), false, 'btnHandoff moved into settingsBar');
    assert.equal(topbarHtml.includes('id="btnChatSearch"'), false, 'btnChatSearch moved into settingsBar');
    const settingsStart = html.indexOf('<div class="settings-bar"');
    const settingsEnd = html.indexOf('<div class="chat-search-bar"', settingsStart);
    const settingsHtml = html.slice(settingsStart, settingsEnd);
    for (const id of ['btnChatSearch', 'btnBus', 'btnHandoff']) {
      assert.ok(settingsHtml.includes('id="' + id + '"'), 'settingsBar missing #' + id);
    }
    const clientJs = fs.readFileSync(path.join(__dirname, 'web', 'antigravity-client.js'), 'utf8');
    const secStart = clientJs.indexOf('// ===== 4. 输入框底栏：分组模型+深度+额度联动选单');
    const secEnd = clientJs.indexOf('elInput.addEventListener(\'keydown\'', secStart);
    assert.ok(secStart > 0 && secEnd > secStart);
    const addedJs = clientJs.slice(secStart, secEnd);
    assert.equal(/\b(const|let)\s+/.test(addedJs), false, 'new composer picker/mention section must be ES5');
    assert.equal(/=>/.test(addedJs), false, 'new composer picker/mention section must not use arrow functions');
    assert.equal(/`/.test(addedJs), false, 'new composer picker/mention section must not use template literals');
  } finally {
    server.close();
    adapter.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('auto-driver defers busy target role without incrementing consecutiveFailures or tripping fuse', async () => {
  const os = require('os');
  const { createAutoDriver } = require('./auto-driver');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-busy-defer-'));
  const inboxDir = path.join(tmpDir, 'SimpleFileBrain', 'Agent_Inbox');
  fs.mkdirSync(inboxDir, { recursive: true });
  fs.writeFileSync(path.join(inboxDir, 'inbox-AssetDev.md'), [
    '# AssetDev 收件箱',
    '',
    '### [DISPATCHED] T-20261215-099 | 测试忙碌礼让工单',
    '- **from**: PM',
    '- **to**: AssetDev',
    '- **priority**: P0',
    '- **created_at**: 2026-12-15 17:00',
    '',
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(inboxDir, 'inbox-PM_Ops.md'), '# PM_Ops 收件箱\n', 'utf8');

  let pmBusy = true;
  let pmDispatchedCount = 0;
  let lastPmPrompt = '';
  const sessAsset = { id: 'sess_asset', status: 'idle' };
  const sessPmOps = { id: 'sess_pmops', status: 'running' };
  const driver = createAutoDriver({
    stateFile: path.join(tmpDir, 'state.json'),
    logFile: path.join(tmpDir, 'log.jsonl'),
    getInboxDir: () => inboxDir,
    getProjects: () => [
      { id: 'AssetDev', name: 'AssetDev', cwd: tmpDir },
      { id: 'PM_Ops', name: '执行PM', cwd: tmpDir },
    ],
    getSessionById: (id) => (id === 'sess_asset' ? sessAsset : sessPmOps),
    dispatchRolePrompt: ({ roleId, prompt }) => {
      if (roleId === 'AssetDev') {
        sessAsset.status = 'running';
        return { sessionId: 'sess_asset', cwd: tmpDir };
      }
      if (roleId === 'PM_Ops') {
        if (pmBusy) throw new Error('目标角色 执行PM 正在执行中');
        pmDispatchedCount++;
        lastPmPrompt = prompt;
        sessPmOps.status = 'running';
        return { sessionId: 'sess_pmops', cwd: tmpDir };
      }
      throw new Error('unknown role ' + roleId);
    },
    disableTimer: true,
    disableCmdWatcher: true,
    deferFirstTick: true,
    maxBusyWaitMs: 60000,
    log: () => {},
  });

  try {
    driver.start({
      mission: '忙碌礼让测试',
      initiator: 'PM',
      reviewRoleId: 'PM_Ops',
      scope: { ticketIds: ['T-20261215-099'] },
      limits: { maxConsecutiveFailures: 2, maxTotalDispatches: 6 },
    });
    // 第 1 拍：派发 AssetDev
    await driver.tick();
    assert.equal(driver.getStatus().state.activeDispatches.length, 1);

    // AssetDev 完工落盘 [DONE]
    fs.writeFileSync(path.join(inboxDir, 'inbox-AssetDev.md'), [
      '# AssetDev 收件箱',
      '',
      '### [DONE] T-20261215-099 | 测试忙碌礼让工单',
      '- **from**: PM',
      '- **to**: AssetDev',
      '- **priority**: P0',
      '- **reply**: done',
      '',
    ].join('\n'), 'utf8');
    sessAsset.status = 'idle';

    // 连续 5 拍（远超 maxConsecutiveFailures=2），PM_Ops 处于忙碌状态 -> 绝不误熔断，consecutiveFailures 保持 0
    for (let i = 0; i < 5; i++) {
      await driver.tick();
      const st = driver.getStatus().state;
      assert.equal(st.status, 'RUNNING', 'busy reviewer must not trip fuse on tick ' + i);
      assert.equal(st.counters.consecutiveFailures, 0);
    }
    assert.equal(pmDispatchedCount, 0);

    // PM_Ops 转空闲后下一拍立即派发 pm_review 且保留原完工提示
    pmBusy = false;
    sessPmOps.status = 'idle';
    await driver.tick();
    assert.equal(pmDispatchedCount, 1);
    assert.ok(lastPmPrompt.includes('T-20261215-099'));
    assert.equal(driver.getStatus().state.status, 'RUNNING');
  } finally {
    driver.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('dsh-headless driver: Web AG notify, bus dispatch, session-id resume, tool/usage mapping & auto-driver FeiTuCart execution', async () => {
  const os = require('os');
  const http = require('http');
  const { EventEmitter } = require('events');
  const { PassThrough } = require('stream');
  const dshHeadless = require('./dsh-headless');
  const ag = require('./antigravity');

  // 1. 参数构造与事件映射单测
  const args1 = dshHeadless.buildDshHeadlessArgs({
    webPatchFile: 'D:\\Users\\Admin\\.dsh\\profiles\\web\\cordis.patch.yml',
    sessionId: 'session-815c8e5a-4724-434e-a964-f3760eeaeec1',
    permissionMode: 'workspace-write',
    approvalPolicy: 'never',
  });
  assert.ok(args1.includes('--profile') && args1.includes('headless'));
  assert.ok(args1.includes('--patch') && args1.includes('D:\\Users\\Admin\\.dsh\\profiles\\web\\cordis.patch.yml'));
  assert.ok(args1.includes('--session-id') && args1.includes('session-815c8e5a-4724-434e-a964-f3760eeaeec1'));
  assert.equal(args1[args1.length - 1], '-');

  const st = dshHeadless.createDshTurnMapperState();
  const evsInit = dshHeadless.mapDshEventToAgEvents({ type: 'session', sessionId: 'session-abc12345', cwd: '/repo' }, st);
  assert.equal(evsInit[0].event, 'init');
  assert.equal(evsInit[0].conversation_id, 'session-abc12345');
  const evsToolCall = dshHeadless.mapDshEventToAgEvents({ type: 'tool_call', callId: 'c1', tool: 'bash', input: { command: 'ls' } }, st);
  assert.equal(evsToolCall[0].step_update.step_type, 'tool');
  assert.equal(evsToolCall[0].step_update.state, 'ACTIVE');
  const evsToolRes = dshHeadless.mapDshEventToAgEvents({ type: 'tool_result', callId: 'c1', status: 'completed', result: 'ok' }, st);
  assert.equal(evsToolRes[0].step_update.step_index, evsToolCall[0].step_update.step_index);
  assert.equal(evsToolRes[0].step_update.state, 'DONE');
  dshHeadless.mapDshEventToAgEvents({ type: 'status', phase: 'step_end', usage: { inputTokens: 1200, outputTokens: 350, cacheReadTokens: 8000, totalTokens: 1550 } }, st);
  const evsFinal = dshHeadless.mapDshEventToAgEvents({ type: 'final', sessionId: 'session-abc12345', reason: 'stop', text: '已完成任务' }, st);
  assert.equal(evsFinal[0].event, 'result');
  assert.equal(evsFinal[0].result.status, 'SUCCESS');
  assert.equal(evsFinal[0].result.usage.total_tokens, 1550);

  // 2. 端到端 HTTP + Mock DSH 进程：PM 派工单给 FeiTuCart -> 自动唤醒 DSH 开工 -> 记录 sessionId -> 二次唤醒自动带 --session-id 续接
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-dsh-drive-'));
  const studioDir = path.join(tmpDir, 'Studio');
  const cartDir = path.join(studioDir, 'FeiTuCart');
  const inboxDir = path.join(studioDir, 'SimpleFileBrain', 'Agent_Inbox');
  const dshHome = path.join(tmpDir, 'dsh_home');
  const webPatch = path.join(dshHome, 'profiles', 'web', 'cordis.patch.yml');
  fs.mkdirSync(cartDir, { recursive: true });
  fs.mkdirSync(inboxDir, { recursive: true });
  fs.mkdirSync(path.dirname(webPatch), { recursive: true });
  fs.writeFileSync(webPatch, 'plugins: {}\n', 'utf8');
  fs.writeFileSync(path.join(inboxDir, 'inbox-FeiTuCart.md'), [
    '# FeiTuCart 收件箱',
    '',
    '### [PENDING] T-20261215-777 | 狂飙赛道雾效优化',
    '- **from**: PM',
    '- **to**: FeiTuCart',
    '- **priority**: P0',
    '- **created_at**: 2026-12-15 20:40',
    '',
  ].join('\n'), 'utf8');
  const cfgFile = path.join(tmpDir, 'cfg.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      default_cwd: studioDir,
      inbox_dir: inboxDir,
      workspaces: [{ id: 'Studio', name: 'Studio', cwd: studioDir }],
      projects: [],
    },
  }), 'utf8');

  const spawnedCalls = [];
  const fakeDshSpawn = (cmd, args, spawnOpts) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;
    child.kill = () => { child.killed = true; child.emit('close', 0, 'SIGTERM'); };
    let stdinData = '';
    child.stdin.on('data', (c) => { stdinData += c.toString('utf8'); });
    child.stdin.on('end', () => {
      spawnedCalls.push({ cmd, args: args.slice(), cwd: spawnOpts.cwd, prompt: stdinData });
      setTimeout(() => {
        child.stdout.write(JSON.stringify({ type: 'session', sessionId: 'session-cart-998877', cwd: spawnOpts.cwd }) + '\n');
        child.stdout.write(JSON.stringify({ type: 'tool_call', callId: 'tc1', tool: 'bash', input: { cmd: 'npm test' } }) + '\n');
        child.stdout.write(JSON.stringify({ type: 'tool_result', callId: 'tc1', status: 'completed', result: 'PASS' }) + '\n');
        child.stdout.write(JSON.stringify({ type: 'text', text: 'DSH 已完成 T-20261215-777 赛道雾效优化' }) + '\n');
        child.stdout.write(JSON.stringify({ type: 'status', phase: 'step_end', usage: { inputTokens: 500, outputTokens: 200, cacheReadTokens: 3000, totalTokens: 700 } }) + '\n');
        child.stdout.write(JSON.stringify({ type: 'final', sessionId: 'session-cart-998877', reason: 'stop', text: 'DSH 已完成 T-20261215-777 赛道雾效优化' }) + '\n');
        child.stdout.end();
        child.emit('close', 0, null);
      }, 20);
    });
    return child;
  };

  const adapter = ag.createAntigravityAdapter({
    cliDataDir: path.join(tmpDir, 'cli'),
    desktopDataDir: path.join(tmpDir, 'desk'),
    configFile: cfgFile,
    sessionsFile: path.join(tmpDir, 'ag_sessions.json'),
    dshHome,
    dshBin: 'mock-dsh',
    dshSpawnFn: fakeDshSpawn,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    deferAutoDriverFirstTick: true,
    disableIdleInboxWatcher: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
    log: () => {},
  });

  const server = http.createServer((req, res) => adapter.handleRequest(req, res, { log: () => {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const reqJson = (method, urlPath, body) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers: body ? { 'Content-Type': 'application/json' } : {} }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(data) }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });

  try {
    // 1) PM 通过工单总线派发给 FeiTuCart -> 自动唤醒 DSH 开工
    const dispRes = await reqJson('POST', '/ag/api/bus/tickets/T-20261215-777/dispatch', {});
    assert.equal(dispRes.status, 200);
    assert.equal(dispRes.json.platform, 'dsh');
    assert.equal(dispRes.json.engine, 'dsh');
    assert.ok(dispRes.json.targetSessionId);

    await new Promise((r) => setTimeout(r, 120));
    assert.equal(spawnedCalls.length, 1);
    assert.equal(spawnedCalls[0].cwd, cartDir);
    assert.ok(spawnedCalls[0].args.includes('--patch') && spawnedCalls[0].args.includes(webPatch));
    assert.ok(spawnedCalls[0].prompt.includes('T-20261215-777'));

    // 检查会话已收口、拿到 sessionId 与本轮 usage
    const snap1 = await reqJson('GET', '/ag/api/sessions/' + dispRes.json.targetSessionId);
    assert.equal(snap1.json.session.engine, 'dsh');
    assert.equal(snap1.json.session.conversationId, 'session-cart-998877');
    assert.equal(snap1.json.session.status, 'idle');
    const lastA = snap1.json.session.messages[snap1.json.session.messages.length - 1];
    assert.ok(lastA.text.includes('赛道雾效优化'));
    assert.equal(lastA.usage.total_tokens, 700);

    // 2) 二次唤醒（POST /ag/api/roles/FeiTuCart/notify）自动带 --session-id session-cart-998877 续接
    const notifyRes = await reqJson('POST', '/ag/api/roles/FeiTuCart/notify', { ticketId: 'T-20261215-777' });
    assert.equal(notifyRes.status, 200);
    assert.equal(notifyRes.json.status, 'notified');
    assert.equal(notifyRes.json.engine, 'dsh');
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(spawnedCalls.length, 2);
    assert.ok(spawnedCalls[1].args.includes('--session-id'));
    assert.ok(spawnedCalls[1].args.includes('session-cart-998877'));
  } finally {
    server.close();
    adapter.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('pendingQueue: enqueue while running, edit-lock anti-race, auto-drain on DONE, per-item interrupt, and pause on cancel', async () => {
  const os = require('os');
  const http = require('http');
  const ag = require('./antigravity');
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-pqueue-'));
  const projDir = path.join(tmpDir, 'proj');
  fs.mkdirSync(projDir, { recursive: true });
  const cfgFile = path.join(tmpDir, 'cfg.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: { projects: [{ id: 'ToolsDev', name: '工具开发', cwd: projDir }] },
  }), 'utf8');

  const procs = [];
  const fakeSpawn = () => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.written = [];
    child.killed = false;
    child.stdin.on('data', (c) => child.written.push(c.toString('utf8')));
    child.kill = () => { child.killed = true; child.emit('close', 0, 'SIGTERM'); };
    procs.push(child);
    return child;
  };

  const adapter = ag.createAntigravityAdapter({
    cliDataDir: path.join(tmpDir, 'cli'),
    desktopDataDir: path.join(tmpDir, 'desk'),
    configFile: cfgFile,
    sessionsFile: path.join(tmpDir, 'ag_sessions.json'),
    spawnFn: fakeSpawn,
    interruptSettleMs: 10,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    deferAutoDriverFirstTick: true,
    disableIdleInboxWatcher: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
    log: () => {},
  });

  const server = http.createServer((req, res) => adapter.handleRequest(req, res, { log: () => {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const reqJson = (method, urlPath, body) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers: body ? { 'Content-Type': 'application/json' } : {} }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(data) }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });

  try {
    const cRes = await reqJson('POST', '/ag/api/sessions', { projectId: 'ToolsDev' });
    const sid = cRes.json.session.id;

    // 1) 发送第一条消息，使会话进入 running
    const m1 = await reqJson('POST', '/ag/api/sessions/' + sid + '/message', { content: '第一轮任务' });
    assert.equal(m1.status, 200);
    assert.equal(m1.json.session.status, 'running');
    assert.equal(procs.length, 1);

    // 2) 运行期间排队两条待接收请求
    const q1 = await reqJson('POST', '/ag/api/sessions/' + sid + '/queue', { content: '第二轮待发原稿' });
    assert.equal(q1.status, 200);
    assert.equal(q1.json.queued, true);
    const q2 = await reqJson('POST', '/ag/api/sessions/' + sid + '/queue', { content: '第三轮待发' });
    assert.equal(q2.status, 200);
    assert.equal(q2.json.pendingQueue.length, 2);

    // 3) 锁定队首进入编辑态，此时第一轮正常结束也不应抢跑消费
    const lk = await reqJson('PATCH', '/ag/api/sessions/' + sid + '/queue/' + q1.json.item.id, { editing: true });
    assert.equal(lk.status, 200);
    procs[0].stdout.write(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '第一轮完成' } }) + '\n');
    await new Promise((r) => setTimeout(r, 80));
    const snapLocked = await reqJson('GET', '/ag/api/sessions/' + sid);
    assert.equal(snapLocked.json.session.status, 'idle');
    assert.equal(snapLocked.json.session.pendingQueue.length, 2);

    // 4) 保存修改并解锁 -> 立即自动出队派发修改后的内容
    const sv = await reqJson('PATCH', '/ag/api/sessions/' + sid + '/queue/' + q1.json.item.id, { content: '第二轮修改版', editing: false });
    assert.equal(sv.status, 200);
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(procs[0].written.join('').includes('第二轮修改版'));
    const snapAfterDrain = await reqJson('GET', '/ag/api/sessions/' + sid);
    assert.equal(snapAfterDrain.json.session.status, 'running');
    assert.equal(snapAfterDrain.json.session.pendingQueue.length, 1);

    // 对已消费条目修改应返回 409
    const stale = await reqJson('PATCH', '/ag/api/sessions/' + sid + '/queue/' + q1.json.item.id, { content: '过期修改' });
    assert.equal(stale.status, 409);

    // 5) 对剩余条目点「插话」-> 立即杀旧进程并派发该条
    const q3 = await reqJson('POST', '/ag/api/sessions/' + sid + '/queue', { content: '第四轮待保留' });
    assert.equal(q3.json.pendingQueue.length, 2);
    const intr = await reqJson('POST', '/ag/api/sessions/' + sid + '/queue/' + q2.json.item.id + '/interrupt', {});
    assert.equal(intr.status, 200);
    assert.equal(intr.json.interrupted, true);
    assert.equal(intr.json.message.text, '第三轮待发');
    assert.equal(procs[0].killed, true);
    assert.equal(procs.length, 2);
    assert.ok(procs[1].written.join('').includes('第三轮待发'));
    assert.equal(intr.json.pendingQueue.length, 1);
    assert.equal(intr.json.pendingQueue[0].id, q3.json.item.id);

    // 6) 手动停止 cancel -> 剩余队列暂停不盲发，且可删除
    const can = await reqJson('POST', '/ag/api/sessions/' + sid + '/cancel', {});
    assert.equal(can.status, 200);
    await new Promise((r) => setTimeout(r, 60));
    const snapPaused = await reqJson('GET', '/ag/api/sessions/' + sid);
    assert.equal(snapPaused.json.session.status, 'idle');
    assert.equal(snapPaused.json.session.queuePaused, true);
    assert.equal(snapPaused.json.session.pendingQueue.length, 1);

    const del = await reqJson('DELETE', '/ag/api/sessions/' + sid + '/queue/' + q3.json.item.id);
    assert.equal(del.status, 200);
    assert.equal(del.json.pendingQueue.length, 0);

    // 7) 静态检查：HTML < 350 行、移除外置 btnInterruptSend、保留 btnStopTurn & pendingQueueBar、server.js 含手机 DSH 回车换行补丁
    const html = fs.readFileSync(path.join(__dirname, 'antigravity.html'), 'utf8');
    assert.ok(html.split('\n').length < 350, 'antigravity.html 应保持 < 350 行');
    assert.ok(!html.includes('id="btnInterruptSend"'), '不应再保留外置插话按钮');
    assert.ok(html.includes('id="btnStopTurn"') && html.includes('id="pendingQueueBar"'));
    assert.ok(html.includes('id="btnFileBack"') && html.includes('back-btn') && html.includes('id="btnFileShowTree"'));
    const clientSrc = [
      fs.readFileSync(path.join(__dirname, 'web', 'antigravity-client.js'), 'utf8'),
      ...fs.readdirSync(path.join(__dirname, 'web', 'client')).filter((f) => f.endsWith('.js')).sort().map((f) => fs.readFileSync(path.join(__dirname, 'web', 'client', f), 'utf8')),
    ].join('\n');
    assert.ok(clientSrc.includes('pushOverlayHistory') && clientSrc.includes('popOverlayHistory') && clientSrc.includes('id="btnLbBack"'));
    assert.ok(clientSrc.includes('fed-dsh-pill') && clientSrc.includes('fed-codex-pill'));
    const srvJs = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
    assert.ok(srvJs.includes('__dshMobileEnterFix') && srvJs.includes('[data-composer-input]') && srvJs.includes('enterkeyhint'));
  } finally {
    server.close();
    adapter.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('codex-headless driver: exec/resume args, JSONL event mapping, federated Codex role dispatch & session resume', async () => {
  const os = require('os');
  const http = require('http');
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');
  const codexHeadless = require('./codex-headless');
  const ag = require('./antigravity');

  // 1) 参数构造与 JSONL 事件映射单测
  const newArgs = codexHeadless.buildCodexExecArgs({
    cwd: 'H:\\aiworks\\openGamePrj\\CodexGame',
    addDirs: ['H:\\aiworks\\openGamePrj\\SharedAssets'],
    mode: 'auto',
  });
  assert.equal(newArgs[0], 'exec');
  assert.ok(newArgs.includes('--json') && newArgs.includes('--skip-git-repo-check'));
  assert.ok(newArgs.includes('--sandbox') && newArgs.includes('workspace-write'));
  assert.ok(newArgs.includes('-C') && newArgs.includes('--add-dir'));
  assert.equal(newArgs[newArgs.length - 1], '-');

  const planArgs = codexHeadless.buildCodexExecArgs({ mode: 'plan' });
  assert.ok(planArgs.includes('--sandbox') && planArgs.includes('read-only'));

  const threadUuid = '019b1234-5678-7abc-8def-0123456789ab';
  const resumeArgs = codexHeadless.buildCodexExecArgs({
    sessionId: threadUuid,
    cwd: 'H:\\aiworks\\openGamePrj\\CodexGame',
    addDirs: ['H:\\aiworks\\openGamePrj\\SharedAssets'],
  });
  assert.equal(resumeArgs[0], 'exec');
  assert.equal(resumeArgs[1], 'resume');
  assert.ok(!resumeArgs.includes('-C') && !resumeArgs.includes('--sandbox') && !resumeArgs.includes('--add-dir'));
  assert.equal(resumeArgs[resumeArgs.length - 2], threadUuid);
  assert.equal(resumeArgs[resumeArgs.length - 1], '-');

  const st = codexHeadless.createCodexTurnMapperState();
  const evInit = codexHeadless.mapCodexEventToAgEvents({ type: 'thread.started', thread_id: threadUuid }, st);
  assert.equal(evInit[0].event, 'init');
  assert.equal(evInit[0].conversation_id, threadUuid);
  const evCmdStart = codexHeadless.mapCodexEventToAgEvents({
    type: 'item.started',
    item: { id: 'it_1', type: 'command_execution', command: 'npm test', status: 'in_progress' },
  }, st);
  assert.equal(evCmdStart[0].step_update.step_type, 'tool');
  assert.equal(evCmdStart[0].step_update.tool_name, 'shell');
  assert.equal(evCmdStart[0].step_update.state, 'ACTIVE');
  const evCmdDone = codexHeadless.mapCodexEventToAgEvents({
    type: 'item.completed',
    item: { id: 'it_1', type: 'command_execution', command: 'npm test', aggregated_output: 'PASS', exit_code: 0, status: 'completed' },
  }, st);
  assert.equal(evCmdDone[0].step_update.step_index, evCmdStart[0].step_update.step_index);
  assert.equal(evCmdDone[0].step_update.state, 'DONE');
  const evReason = codexHeadless.mapCodexEventToAgEvents({
    type: 'item.completed',
    item: { id: 'it_r', type: 'reasoning', text: 'internal thought' },
  }, st);
  assert.equal(evReason.length, 0);
  const evMsg = codexHeadless.mapCodexEventToAgEvents({
    type: 'item.completed',
    item: { id: 'it_2', type: 'agent_message', text: 'Codex 已完成任务' },
  }, st);
  assert.equal(evMsg[0].step_update.step_type, 'agent_response');
  const evDone = codexHeadless.mapCodexEventToAgEvents({
    type: 'turn.completed',
    usage: { input_tokens: 900, cached_input_tokens: 2000, output_tokens: 180 },
  }, st);
  assert.equal(evDone[0].event, 'result');
  assert.equal(evDone[0].result.status, 'SUCCESS');
  assert.equal(evDone[0].result.usage.total_tokens, 1080);
  assert.equal(evDone[0].result.usage.cache_read_tokens, 2000);

  // 2) 端到端 HTTP + Mock Codex 进程：联邦子项目 README 写明 Codex -> 派单自动唤醒 -> 记录 thread_id -> 二次唤醒自动 exec resume
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-codex-drive-'));
  const studioDir = path.join(tmpDir, 'Studio');
  const rootInbox = path.join(studioDir, 'SimpleFileBrain', 'Agent_Inbox');
  const gameDir = path.join(studioDir, 'CodexGame');
  const subInbox = path.join(gameDir, 'SimpleFileBrain', 'Agent_Inbox');
  fs.mkdirSync(rootInbox, { recursive: true });
  fs.mkdirSync(subInbox, { recursive: true });
  fs.writeFileSync(path.join(rootInbox, 'README.md'), '# Core\n| 角色 ID | 名称 | 平台 | 收件箱 | 同步档案 |\n| --- | --- | --- | --- | --- |\n| `PM` | PM | Antigravity | `inbox-PM.md` | `Agent同步状态-PM.md` |\n', 'utf8');
  fs.writeFileSync(path.join(subInbox, 'README.md'), [
    '# CodexGame',
    '| 角色 ID | 名称 | 平台 | 收件箱 | 同步档案 |',
    '| --- | --- | --- | --- | --- |',
    '| `Dev_CodexGame` | Codex研发 | Codex | `inbox-Dev_CodexGame.md` | `Agent同步状态-研发.md` |',
  ].join('\n'), 'utf8');
  fs.writeFileSync(path.join(subInbox, 'inbox-Dev_CodexGame.md'), [
    '# Dev_CodexGame 收件箱',
    '',
    '### [PENDING] T-20261218-888 | Codex 自动唤醒回归验证',
    '- **from**: PM',
    '- **to**: Dev_CodexGame',
    '- **priority**: P0',
    '- **created_at**: 2026-12-18 12:45',
    '',
  ].join('\n'), 'utf8');
  const cfgFile = path.join(tmpDir, 'cfg.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      default_cwd: studioDir,
      inbox_dir: rootInbox,
      workspaces: [{ id: 'Studio', name: 'Studio', cwd: studioDir }],
      projects: [],
    },
  }), 'utf8');

  const spawnedCalls = [];
  const fakeCodexSpawn = (cmd, args, spawnOpts) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;
    child.kill = () => { child.killed = true; child.emit('close', 0, 'SIGTERM'); };
    let stdinData = '';
    child.stdin.on('data', (c) => { stdinData += c.toString('utf8'); });
    child.stdin.on('end', () => {
      spawnedCalls.push({ cmd, args: args.slice(), cwd: spawnOpts.cwd, prompt: stdinData });
      setTimeout(() => {
        child.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: threadUuid }) + '\n');
        child.stdout.write(JSON.stringify({ type: 'item.started', item: { id: 'c1', type: 'command_execution', command: 'node -v', status: 'in_progress' } }) + '\n');
        child.stdout.write(JSON.stringify({ type: 'item.completed', item: { id: 'c1', type: 'command_execution', command: 'node -v', aggregated_output: 'v24', exit_code: 0, status: 'completed' } }) + '\n');
        child.stdout.write(JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'Codex 已完成 T-20261218-888 回归验证' } }) + '\n');
        child.stdout.write(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 400, cached_input_tokens: 1000, output_tokens: 120 } }) + '\n');
        child.stdout.end();
        child.emit('close', 0, null);
      }, 20);
    });
    return child;
  };

  const adapter = ag.createAntigravityAdapter({
    cliDataDir: path.join(tmpDir, 'cli'),
    desktopDataDir: path.join(tmpDir, 'desk'),
    configFile: cfgFile,
    sessionsFile: path.join(tmpDir, 'ag_sessions.json'),
    codexBin: 'mock-codex',
    codexSpawnFn: fakeCodexSpawn,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    deferAutoDriverFirstTick: true,
    disableIdleInboxWatcher: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
    log: () => {},
  });

  const server = http.createServer((req, res) => adapter.handleRequest(req, res, { log: () => {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const reqJson = (method, urlPath, body) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers: body ? { 'Content-Type': 'application/json' } : {} }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(data) }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });

  try {
    // 确认联邦工作室发现正确标记 engine=codex, platform=Codex
    const convRes = await reqJson('GET', '/ag/api/conversations');
    const sub = convRes.json.studios[0].subprojects.find((p) => p.id === 'CodexGame');
    assert.ok(sub);
    assert.equal(sub.roles[0].engine, 'codex');
    assert.equal(sub.roles[0].platform, 'Codex');

    // 1) 工单总线派发 -> 自动唤醒 Codex CLI
    const dispRes = await reqJson('POST', '/ag/api/bus/tickets/T-20261218-888/dispatch', { project: 'CodexGame' });
    assert.equal(dispRes.status, 200);
    assert.equal(dispRes.json.platform, 'codex');
    assert.equal(dispRes.json.engine, 'codex');
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(spawnedCalls.length, 1);
    assert.equal(spawnedCalls[0].cwd, gameDir);
    assert.equal(spawnedCalls[0].args[0], 'exec');
    assert.ok(spawnedCalls[0].prompt.includes('T-20261218-888'));

    const snap1 = await reqJson('GET', '/ag/api/sessions/' + dispRes.json.targetSessionId);
    assert.equal(snap1.json.session.engine, 'codex');
    assert.equal(snap1.json.session.conversationId, threadUuid);
    assert.equal(snap1.json.session.status, 'idle');
    const lastA = snap1.json.session.messages[snap1.json.session.messages.length - 1];
    assert.ok(lastA.text.includes('T-20261218-888'));
    assert.equal(lastA.usage.total_tokens, 520);

    // 2) 二次唤醒 -> 自动走 codex exec resume <threadUuid> -
    const notifyRes = await reqJson('POST', '/ag/api/roles/Dev_CodexGame/notify', { ticketId: 'T-20261218-888' });
    assert.equal(notifyRes.status, 200);
    assert.equal(notifyRes.json.status, 'notified');
    assert.equal(notifyRes.json.engine, 'codex');
    assert.equal(notifyRes.json.platform, 'codex');
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(spawnedCalls.length, 2);
    assert.equal(spawnedCalls[1].args[0], 'exec');
    assert.equal(spawnedCalls[1].args[1], 'resume');
    assert.ok(spawnedCalls[1].args.includes(threadUuid));
  } finally {
    server.close();
    adapter.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('dsh-headless: sanitized patch strips webServer plugins & enables credentials, auto-adopts renamed DSH session and creates missing role sessions', async () => {
  const os = require('os');
  const http = require('http');
  const zlib = require('zlib');
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');
  const dshHeadless = require('./dsh-headless');
  const ag = require('./antigravity');

  // 1) 过滤 web/cordis.patch.yml：启用 credentials、保留模型/默认模型/有效 MCP、剔除 webServer 插件、禁用缺失全局脚本
  const sampleWebPatch = [
    '- insert:',
    '    - id: mcp-simple',
    '      name: \'@deepseek-ai/dsh-mcp-client\'',
    '      config:',
    '        url: http://127.0.0.1:45678/mcp-stream',
    '- id: ui-theme',
    '  name: "@deepseek-ai/dsh-client-ui-theme"',
    '- id: llm-pi-ai',
    '  name: "@deepseek-ai/dsh-llm-pi-ai"',
    '  config:',
    '    providers:',
    '      litellm-funplus:',
    '        models:',
    '          - id: dashscope/deepseek-v4.1-flash-1214',
    '- id: agent-default-model',
    '  name: "@deepseek-ai/dsh-agent-default-model"',
    '  config:',
    '    provider: litellm-funplus',
    '    model: dashscope/deepseek-v4.1-flash-1214',
    '- insert:',
    '    - id: openmotion-workspace',
    '      name: H:\\missing\\openmotion\\index.js',
    '- insert:',
    '    - id: client-ui-action-cards',
    '      name: "@deepseek-ai/dsh-client-ui-action-cards"',
  ].join('\n');
  const sampleGlobalPatch = [
    '- insert:',
    '    - id: rea-mcp',
    '      name: "@deepseek-ai/dsh-mcp-client"',
    '      config:',
    '        args:',
    '          - F:\\nonexistent\\rea.mjs',
    '- insert:',
    '    - id: hooks-claude-code',
    '      name: "@deepseek-ai/dsh-hooks-claude-code"',
  ].join('\n');
  const sanitized = dshHeadless.buildSanitizedHeadlessPatchYaml(sampleWebPatch, sampleGlobalPatch, () => false);
  assert.ok(sanitized.includes('- id: credentials\n  disabled: false'));
  assert.ok(sanitized.includes('dashscope/deepseek-v4.1-flash-1214'));
  assert.ok(sanitized.includes('id: agent-default-model'));
  assert.ok(sanitized.includes('id: mcp-simple'));
  assert.ok(sanitized.includes('- id: rea-mcp\n  disabled: true'));
  assert.ok(sanitized.includes('- id: hooks-claude-code\n  disabled: true'));
  assert.ok(!sanitized.includes('openmotion-workspace'));
  assert.ok(!sanitized.includes('client-ui-action-cards'));
  assert.ok(!sanitized.includes('ui-theme'));

  // 2) final 事件 object reason 错误映射
  const errEvs = dshHeadless.mapDshEventToAgEvents({
    type: 'final',
    sessionId: 'session-err-111111',
    reason: { kind: 'error', error: { message: 'MISSING_CREDENTIAL' } },
    text: '',
  }, dshHeadless.createDshTurnMapperState());
  assert.equal(errEvs[0].event, 'result');
  assert.equal(errEvs[0].result.status, 'ERROR');
  assert.ok(errEvs[0].result.error.includes('MISSING_CREDENTIAL'));

  // 3) 多帧 zstd DSH 会话自动发现、按重命名标题匹配（Dev_FeiTuCart）、历史回灌、及缺失席位（QA_FeiTuCart）自动新建
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-dsh-adopt-'));
  const studioDir = path.join(tmpDir, 'openGamePrj');
  const cartDir = path.join(studioDir, 'FeiTuCart');
  const rootInbox = path.join(studioDir, 'SimpleFileBrain', 'Agent_Inbox');
  const cartInbox = path.join(cartDir, 'SimpleFileBrain', 'Agent_Inbox');
  const dshHome = path.join(tmpDir, 'dsh_home');
  const webPatch = path.join(dshHome, 'profiles', 'web', 'cordis.patch.yml');
  const headlessPatchOut = path.join(tmpDir, 'dsh-headless.patch.yml');
  const existingSessId = 'session-610c8167-ef25-449e-b435-0286367f0da2';
  const existingSessDir = path.join(dshHome, 'sessions', '--openGamePrj--', existingSessId);

  fs.mkdirSync(rootInbox, { recursive: true });
  fs.mkdirSync(cartInbox, { recursive: true });
  fs.mkdirSync(path.dirname(webPatch), { recursive: true });
  fs.mkdirSync(existingSessDir, { recursive: true });
  fs.writeFileSync(webPatch, sampleWebPatch, 'utf8');
  fs.writeFileSync(path.join(dshHome, 'cordis.patch.yml'), sampleGlobalPatch, 'utf8');
  fs.writeFileSync(path.join(rootInbox, 'README.md'), '# Core\n| 角色 ID | 名称 | 平台 | 收件箱 | 同步档案 |\n| --- | --- | --- | --- | --- |\n| `PM` | PM | Antigravity | `inbox-PM.md` | `Agent同步状态-PM.md` |\n', 'utf8');
  fs.writeFileSync(path.join(cartInbox, 'README.md'), [
    '# FeiTuCart',
    '| 角色 ID | 名称 | 平台 | 收件箱 | 同步档案 |',
    '| --- | --- | --- | --- | --- |',
    '| `Dev_FeiTuCart` | 废土狂飙·研发 | DSH | `inbox-Dev_FeiTuCart.md` | `Agent同步状态-研发.md` |',
    '| `QA_FeiTuCart` | 废土狂飙·测试 | DSH | `inbox-QA_FeiTuCart.md` | `Agent同步状态-测试.md` |',
  ].join('\n'), 'utf8');

  // 写入多帧 zstd DSH 会话（先标题 FeiTuCart，后被用户改名为 Dev_FeiTuCart，cwd 在 studioDir）
  const frame1 = Buffer.from([
    JSON.stringify({ type: 'session', version: 4, id: existingSessId, createdAt: 1700000000000, cwd: studioDir, delegationDepth: 0, agentPreset: 'standard' }),
    JSON.stringify({ type: 'session/title', seq: 1, time: 1700000001000, data: { title: 'FeiTuCart', source: { kind: 'user' } } }),
    JSON.stringify({ type: 'user/message', seq: 2, time: 1700000002000, data: { content: [{ type: 'text', text: '旧会话历史提问' }] } }),
    JSON.stringify({ type: 'assistant/message', seq: 3, time: 1700000003000, data: { content: [{ type: 'text', text: '旧会话历史回答' }] } }),
  ].join('\n') + '\n', 'utf8');
  const frame2 = Buffer.from(JSON.stringify({ type: 'session/title', seq: 9, time: 1700000009000, data: { title: 'Dev_FeiTuCart', source: { kind: 'user' } } }) + '\n', 'utf8');
  const multiZstd = Buffer.concat([zlib.zstdCompressSync(frame1), zlib.zstdCompressSync(frame2)]);
  fs.writeFileSync(path.join(existingSessDir, 'session.v4.jsonl.zstd'), multiZstd);

  const cfgFile = path.join(tmpDir, 'cfg.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      default_cwd: studioDir,
      inbox_dir: rootInbox,
      workspaces: [{ id: 'openGamePrj', name: 'openGamePrj', cwd: studioDir }],
      projects: [],
    },
  }), 'utf8');

  const spawnedCalls = [];
  const fakeDshSpawn = (cmd, args, spawnOpts) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;
    child.kill = () => { child.killed = true; child.emit('close', 0, 'SIGTERM'); };
    let stdinData = '';
    child.stdin.on('data', (c) => { stdinData += c.toString('utf8'); });
    child.stdin.on('end', () => {
      spawnedCalls.push({ cmd, args: args.slice(), cwd: spawnOpts.cwd, prompt: stdinData });
      setTimeout(() => {
        const sidIdx = args.indexOf('--session-id');
        const usedSid = sidIdx >= 0 ? args[sidIdx + 1] : 'session-new-qa-999999';
        child.stdout.write(JSON.stringify({ type: 'session', sessionId: usedSid, cwd: spawnOpts.cwd }) + '\n');
        child.stdout.write(JSON.stringify({ type: 'text', text: 'OK_DSH' }) + '\n');
        child.stdout.write(JSON.stringify({ type: 'final', sessionId: usedSid, reason: { kind: 'completed' }, text: 'OK_DSH' }) + '\n');
        child.stdout.end();
        child.emit('close', 0, null);
      }, 20);
    });
    return child;
  };

  const adapter = ag.createAntigravityAdapter({
    cliDataDir: path.join(tmpDir, 'cli'),
    desktopDataDir: path.join(tmpDir, 'desk'),
    configFile: cfgFile,
    sessionsFile: path.join(tmpDir, 'ag_sessions.json'),
    dshHome,
    headlessPatchOutputFile: headlessPatchOut,
    dshBin: 'mock-dsh',
    dshSpawnFn: fakeDshSpawn,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    deferAutoDriverFirstTick: true,
    disableIdleInboxWatcher: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
    log: () => {},
  });

  const server = http.createServer((req, res) => adapter.handleRequest(req, res, { log: () => {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const reqJson = (method, urlPath, body) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers: body ? { 'Content-Type': 'application/json' } : {} }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(data) }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });

  try {
    // 确认联邦扫描已自动发现 Dev_FeiTuCart 对应的已有 DSH 会话（含原始 cwd），而 QA_FeiTuCart 待自动新建
    const convRes = await reqJson('GET', '/ag/api/conversations');
    const cartSub = convRes.json.studios[0].subprojects.find((p) => p.id === 'FeiTuCart');
    const devRole = cartSub.roles.find((r) => r.id === 'Dev_FeiTuCart');
    const qaRole = cartSub.roles.find((r) => r.id === 'QA_FeiTuCart');
    assert.equal(devRole.conversationId, existingSessId);
    assert.equal(devRole.cwd, studioDir);
    assert.equal(devRole.hasSession, true);
    assert.equal(qaRole.conversationId, '');
    assert.equal(qaRole.cwd, cartDir);

    // 唤醒 Dev_FeiTuCart -> 复用 existingSessId + 原 studioDir cwd + 使用净化后的 headless patch + 回灌旧历史
    const nDev = await reqJson('POST', '/ag/api/roles/Dev_FeiTuCart/notify', { prompt: '继续开发' });
    assert.equal(nDev.status, 200);
    assert.equal(nDev.json.conversationId, existingSessId);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(spawnedCalls[0].cwd, studioDir);
    assert.ok(spawnedCalls[0].args.includes('--session-id') && spawnedCalls[0].args.includes(existingSessId));
    assert.ok(spawnedCalls[0].args.includes('--patch') && spawnedCalls[0].args.includes(headlessPatchOut));
    const devSnap = await reqJson('GET', '/ag/api/sessions/' + nDev.json.sessionId);
    assert.ok(devSnap.json.session.messages.some((m) => m.text && m.text.includes('旧会话历史提问')));

    // 唤醒不存在的 QA_FeiTuCart -> 自动不带 --session-id 在 cartDir 新建，随后记录新 sessionId
    const nQa = await reqJson('POST', '/ag/api/roles/QA_FeiTuCart/notify', { prompt: '开始测试' });
    assert.equal(nQa.status, 200);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(spawnedCalls[1].cwd, cartDir);
    assert.ok(!spawnedCalls[1].args.includes('--session-id'));
    const qaSnap = await reqJson('GET', '/ag/api/sessions/' + nQa.json.sessionId);
    assert.equal(qaSnap.json.session.conversationId, 'session-new-qa-999999');
  } finally {
    server.close();
    adapter.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('file preview media & document kinds (mp4/mp3/pdf/csv/binary) and HTTP Range 206/416/HEAD/download streaming', async () => {
  const os = require('os');
  const http = require('http');
  const fsExplorer = require('./fs-explorer');
  const ag = require('./antigravity');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-media-prev-'));
  const projDir = path.join(tmpDir, 'proj');
  fs.mkdirSync(projDir, { recursive: true });
  const mp4Bytes = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  fs.writeFileSync(path.join(projDir, 'demo.mp4'), mp4Bytes);
  fs.writeFileSync(path.join(projDir, 'bgm.mp3'), Buffer.from('ID3_FAKE_AUDIO_BYTES'));
  fs.writeFileSync(path.join(projDir, 'doc.pdf'), Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n'));
  fs.writeFileSync(path.join(projDir, 'items.csv'), 'id,name,damage\n1,"废土机枪",42\n2,"火箭筒",120\n', 'utf8');
  fs.writeFileSync(path.join(projDir, 'pack.bin'), Buffer.from([0, 1, 2, 3, 255, 0, 9]));

  assert.equal(fsExplorer.readWorkspaceFile(projDir, 'demo.mp4').kind, 'video');
  assert.equal(fsExplorer.readWorkspaceFile(projDir, 'demo.mp4').mime, 'video/mp4');
  assert.equal(fsExplorer.readWorkspaceFile(projDir, 'bgm.mp3').kind, 'audio');
  assert.equal(fsExplorer.readWorkspaceFile(projDir, 'bgm.mp3').mime, 'audio/mpeg');
  assert.equal(fsExplorer.readWorkspaceFile(projDir, 'doc.pdf').kind, 'pdf');
  assert.equal(fsExplorer.readWorkspaceFile(projDir, 'doc.pdf').mime, 'application/pdf');
  assert.equal(fsExplorer.readWorkspaceFile(projDir, 'items.csv').kind, 'text');
  assert.equal(fsExplorer.readWorkspaceFile(projDir, 'pack.bin').kind, 'binary');

  const cfgFile = path.join(tmpDir, 'cfg.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: { projects: [{ id: 'MediaProj', name: '媒体测试', cwd: projDir }] },
  }), 'utf8');
  const adapter = ag.createAntigravityAdapter({
    cliDataDir: path.join(tmpDir, 'cli'),
    desktopDataDir: path.join(tmpDir, 'desk'),
    configFile: cfgFile,
    disablePersistence: true,
    disableAutoDriverTimer: true,
    disableIdleInboxWatcher: true,
    disableMemoryArchiveTimer: true,
    log: () => {},
  });
  const sess = adapter._internal.createSession({ projectId: 'MediaProj', cwd: projDir, title: '媒体预览' });
  const server = http.createServer((req, res) => adapter.handleRequest(req, res, { log: () => {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const rawReq = (method, urlPath, headers) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers: headers || {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });

  try {
    // 1) /files/content 均返回 rawUrl
    const cMp4 = await rawReq('GET', '/ag/api/sessions/' + sess.id + '/files/content?root=0&path=demo.mp4');
    const mp4Info = JSON.parse(cMp4.body.toString('utf8'));
    assert.equal(mp4Info.kind, 'video');
    assert.ok(mp4Info.rawUrl && mp4Info.rawUrl.includes('/files/raw'));

    // 2) HTTP Range 206 Partial Content（移动端 video/audio 拖动进度条核心）
    const r206 = await rawReq('GET', mp4Info.rawUrl, { Range: 'bytes=10-19' });
    assert.equal(r206.status, 206);
    assert.equal(r206.headers['content-type'], 'video/mp4');
    assert.equal(r206.headers['accept-ranges'], 'bytes');
    assert.equal(r206.headers['content-range'], 'bytes 10-19/' + mp4Bytes.length);
    assert.equal(r206.body.toString('utf8'), 'ABCDEFGHIJ');

    // 3) 越界 Range 返回 416
    const r416 = await rawReq('GET', mp4Info.rawUrl, { Range: 'bytes=999-1000' });
    assert.equal(r416.status, 416);

    // 4) HEAD 请求返回 200 且空体
    const rHead = await rawReq('HEAD', mp4Info.rawUrl);
    assert.equal(rHead.status, 200);
    assert.equal(rHead.headers['accept-ranges'], 'bytes');
    assert.equal(rHead.body.length, 0);

    // 5) ?download=1 返回 attachment Content-Disposition
    const rDl = await rawReq('GET', mp4Info.rawUrl + '&download=1');
    assert.equal(rDl.status, 200);
    assert.ok(String(rDl.headers['content-disposition'] || '').includes('attachment'));
    assert.equal(rDl.body.toString('utf8'), mp4Bytes.toString('utf8'));
  } finally {
    server.close();
    adapter.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('dsh-web-client: auth cookie exchange, visible workspace+session creation, adopting standard-preset session & cancel', async () => {
  const os = require('os');
  const http = require('http');
  const dshWebMod = require('./dsh-web-client');
  const ag = require('./antigravity');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-web-rpc-'));
  const cartDir = path.join(tmpDir, 'FeiTuCart');
  const inboxDir = path.join(cartDir, 'SimpleFileBrain', 'Agent_Inbox');
  const dshHome = path.join(tmpDir, 'dsh_home');
  fs.mkdirSync(inboxDir, { recursive: true });
  fs.mkdirSync(path.join(dshHome, 'storages'), { recursive: true });
  fs.writeFileSync(path.join(inboxDir, 'README.md'), [
    '| Role ID | 角色 | 平台 | 收件箱 |',
    '|---|---|---|---|',
    '| Dev_FeiTuCart | 主程 | DSH | inbox-Dev_FeiTuCart.md |',
    '| PM_Ops_FeiTuCart | 项目管家 | DSH | inbox-PM_Ops_FeiTuCart.md |',
  ].join('\n'), 'utf8');

  const VALID_TOKEN = 'test-launch-token-123';
  const VALID_COOKIE = 'dsh-auth-mock=v1.valid.sig';
  const workspaces = new Map();
  const mockSessions = new Map();
  mockSessions.set('session-existing-dev-001', {
    id: 'session-existing-dev-001',
    cwd: tmpDir,
    title: 'Dev_FeiTuCart',
    agentPreset: 'standard',
    cursor: 10,
    events: [],
    canceled: false,
  });
  fs.writeFileSync(path.join(dshHome, 'storages', 'workspace.json'), JSON.stringify({
    tables: {
      workspaces: {
        ws_existing: { path: tmpDir, title: 'root', sessionIds: ['session-existing-dev-001'] },
      },
    },
  }), 'utf8');

  const rpcCalls = [];
  let cookieExpireOnce = true;

  const mockDshServer = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && u.pathname === '/') {
      if (u.searchParams.get('token') === VALID_TOKEN) {
        res.writeHead(303, { location: './', 'set-cookie': VALID_COOKIE + '; Path=/; HttpOnly' });
        res.end();
        return;
      }
      res.writeHead(401);
      res.end('unauthorized');
      return;
    }
    if (req.method === 'POST' && u.pathname.startsWith('/api/')) {
      const ck = String(req.headers.cookie || '');
      if (!ck.includes(VALID_COOKIE)) {
        res.writeHead(401);
        res.end('unauthorized');
        return;
      }
      // 测试 401 自动重新换票恢复一次
      if (cookieExpireOnce && u.pathname === '/api/session/state') {
        cookieExpireOnce = false;
        res.writeHead(401);
        res.end('expired');
        return;
      }
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        const body = JSON.parse(raw);
        const method = body.method;
        const args = (body.payload && body.payload.args) || {};
        rpcCalls.push({ method, args });
        const replyOk = (value) => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ type: 'server-response', rpcId: body.rpcId, result: { ok: true, value } }));
        };
        if (method === 'workspace/create') {
          const p = args.request.path;
          let ws = workspaces.get(p);
          const created = !ws;
          if (!ws) {
            ws = { workspaceId: 'ws_' + (workspaces.size + 1), path: p, title: path.basename(p), sessionIds: [] };
            workspaces.set(p, ws);
          }
          return replyOk({ workspace: ws, created });
        }
        if (method === 'session/create') {
          const wsId = args.request.workspaceId;
          const sid = 'session-visible-' + (mockSessions.size + 1);
          const wsObj = Array.from(workspaces.values()).find((w) => w.workspaceId === wsId);
          if (wsObj) wsObj.sessionIds.push(sid);
          mockSessions.set(sid, { id: sid, cwd: wsObj ? wsObj.path : cartDir, title: '', agentPreset: 'standard', cursor: 0, events: [], canceled: false });
          return replyOk({ sessionId: sid, agentPreset: 'standard' });
        }
        if (method === 'session/rename') {
          const s = mockSessions.get(args.request.sessionId);
          if (s) s.title = args.request.title;
          return replyOk({ title: args.request.title, seq: 1 });
        }
        if (method === 'session/state') {
          const s = mockSessions.get(args.request.sessionId);
          return replyOk({ cursor: s.cursor, active: true, running: false, queue: [], pendingInput: [] });
        }
        if (method === 'session/prompt') {
          const s = mockSessions.get(args.request.sessionId);
          const promptText = args.request.content[0].text;
          const seq1 = ++s.cursor;
          const seq2 = ++s.cursor;
          const seq3 = ++s.cursor;
          const seq4 = ++s.cursor;
          s.events.push(
            { event: { seq: seq1, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'tool-call', id: 'tc_1', name: 'bash', arguments: { cmd: 'echo hi' } }] } } } },
            { event: { seq: seq2, type: 'tool/result', data: { message: { toolCallId: 'tc_1', content: [{ type: 'text', text: 'hi' }] } } } },
            { event: { seq: seq3, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '收到指令：' + promptText }] }, usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 200, totalTokens: 150 } } } },
            { event: { seq: seq4, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } } },
          );
          return replyOk({ accepted: true });
        }
        if (method === 'session/wait') {
          const s = mockSessions.get(args.request.sessionId);
          return replyOk({ reason: 'idle', state: { cursor: s.cursor, active: true, running: false, queue: [], pendingInput: [] }, output: { records: [], truncated: false } });
        }
        if (method === 'session/events') {
          const s = mockSessions.get(args.request.address.sessionId);
          return replyOk({ cursor: s.cursor, records: s.events, hasMore: false });
        }
        if (method === 'session/cancel') {
          const s = mockSessions.get(args.request.sessionId);
          if (s) s.canceled = true;
          return replyOk({ accepted: true });
        }
        res.writeHead(404);
        res.end('not found');
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((r) => mockDshServer.listen(0, '127.0.0.1', r));
  const dshPort = mockDshServer.address().port;
  const dshTarget = 'http://127.0.0.1:' + dshPort;

  const cfgFile = path.join(tmpDir, 'cfg.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      default_cwd: tmpDir,
      workspaces: [{ id: 'Root', name: 'Root', cwd: tmpDir }],
      projects: [],
    },
  }), 'utf8');

  const adapter = ag.createAntigravityAdapter({
    cliDataDir: path.join(tmpDir, 'cli'),
    desktopDataDir: path.join(tmpDir, 'desk'),
    configFile: cfgFile,
    sessionsFile: path.join(tmpDir, 'ag_sessions.json'),
    dshHome,
    dshTarget,
    dshToken: VALID_TOKEN,
    dshWaitSliceMs: 200,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    deferAutoDriverFirstTick: true,
    disableIdleInboxWatcher: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
    log: () => {},
  });

  const agServer = http.createServer((req, res) => adapter.handleRequest(req, res, { log: () => {} }));
  await new Promise((r) => agServer.listen(0, '127.0.0.1', r));
  const agPort = agServer.address().port;
  const reqJson = (method, urlPath, body) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: agPort, path: urlPath, method, headers: body ? { 'Content-Type': 'application/json' } : {} }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(data) }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });

  try {
    // 1) 直接驱动已有 standard preset 会话（模拟用户的 Dev_FeiTuCart）
    const devSess = adapter._internal.createSession({
      projectId: 'Dev_FeiTuCart',
      cwd: tmpDir,
      conversationId: 'session-existing-dev-001',
      engine: 'dsh',
      source: 'dsh',
      title: 'Dev_FeiTuCart',
    });
    const send1 = await reqJson('POST', '/ag/api/sessions/' + devSess.id + '/message', { content: '继续' });
    assert.equal(send1.status, 200);
    await new Promise((r) => setTimeout(r, 150));

    const snap1 = await reqJson('GET', '/ag/api/sessions/' + devSess.id);
    assert.equal(snap1.json.session.status, 'idle');
    assert.equal(snap1.json.session.conversationId, 'session-existing-dev-001');
    const lastA1 = snap1.json.session.messages[snap1.json.session.messages.length - 1];
    assert.ok(lastA1.text.includes('收到指令：继续'));
    assert.equal(lastA1.tools.length, 1);
    assert.equal(lastA1.tools[0].state, 'DONE');
    assert.equal(lastA1.usage.total_tokens, 150);

    // 2) 缺失席位 PM_Ops_FeiTuCart 自动经 workspace/create + session/create + session/rename 在 DSH Web 中建立可见会话
    const notify2 = await reqJson('POST', '/ag/api/roles/PM_Ops_FeiTuCart/notify', { prompt: '请验收本轮产出' });
    assert.equal(notify2.status, 200);
    assert.equal(notify2.json.engine, 'dsh');
    await new Promise((r) => setTimeout(r, 150));

    assert.ok(rpcCalls.some((c) => c.method === 'workspace/create' && c.args.request.path === cartDir));
    assert.ok(rpcCalls.some((c) => c.method === 'session/create'));
    assert.ok(rpcCalls.some((c) => c.method === 'session/rename' && c.args.request.title === 'PM_Ops_FeiTuCart'));
    const wsCreated = workspaces.get(cartDir);
    assert.ok(wsCreated && wsCreated.sessionIds.length === 1);
    const createdSid = wsCreated.sessionIds[0];
    assert.equal(mockSessions.get(createdSid).title, 'PM_Ops_FeiTuCart');

    const snap2 = await reqJson('GET', '/ag/api/sessions/' + notify2.json.sessionId);
    assert.equal(snap2.json.session.conversationId, createdSid);
    assert.equal(snap2.json.session.status, 'idle');
    assert.ok(snap2.json.session.messages[snap2.json.session.messages.length - 1].text.includes('收到指令：请验收本轮产出'));

    // 3) cancelSession 直接透传至 DSH Web session/cancel
    const directClient = dshWebMod.createDshWebClient({ dshTarget, dshToken: VALID_TOKEN });
    const cancelRes = await directClient.cancelSession('session-existing-dev-001');
    assert.equal(cancelRes.accepted, true);
    assert.equal(mockSessions.get('session-existing-dev-001').canceled, true);
  } finally {
    agServer.close();
    mockDshServer.close();
    adapter.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('universal message fold (user/assistant/error-only/system) & archived DSH session exclusion', () => {
  const os = require('os');
  const dshHeadless = require('./dsh-headless');

  // 1) archivedSessionIds 中的旧 DSH 会话不再被视为 inWorkspace，确保自动切换至新迁入会话
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-arch-ws-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'storages'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'storages', 'workspace.json'), JSON.stringify({
      global: { archivedSessionIds: ['session-old-archived-001'] },
      tables: {
        workspaces: {
          ws_old: { path: 'H:\\old', title: 'openGamePrj', sessionIds: ['session-old-archived-001'] },
          ws_new: { path: 'H:\\new', title: 'FeiTuCart', sessionIds: ['session-new-active-002'] },
        },
      },
    }), 'utf8');
    const wsSet = dshHeadless.loadDshWorkspaceSessionIdSet({ dshHome: tmpDir });
    assert.equal(wsSet.has('session-old-archived-001'), false);
    assert.equal(wsSet.has('session-new-active-002'), true);
    const matched = dshHeadless.matchDshSessionForRole('Dev_FeiTuCart', '研发', [
      { id: 'session-old-archived-001', title: 'Dev_FeiTuCart', adoptable: true, inWorkspace: false },
      { id: 'session-new-active-002', title: 'Dev_FeiTuCart', adoptable: true, inWorkspace: true },
    ], 'FeiTuCart');
    assert.equal(matched && matched.id, 'session-new-active-002');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 2) Web AG 客户端全部消息（用户/助手/纯报错/系统提示）均支持折叠、折叠后隐藏 err-box、持久化至 localStorage
  const clientSrc = fs.readFileSync(path.join(__dirname, 'web', 'antigravity-client.js'), 'utf8');
  assert.ok(clientSrc.includes("m.role === 'system'"));
  assert.ok(clientSrc.includes("var errHtml = (!aFolded && m.error)"));
  assert.ok(clientSrc.includes('ag_msg_fold_overrides'));
  assert.ok(clientSrc.includes('msg-system-body'));
  // 确保严格 ES5 兼容（语法可被 Function 解析）
  assert.doesNotThrow(() => new Function(clientSrc));
});

test('DSH Web -> Web AG live bidirectional sync: external running status, session history pull, SSE push & remote cancel', async () => {
  const os = require('os');
  const http = require('http');
  const ag = require('./antigravity');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-live-sync-'));
  const cartDir = path.join(tmpDir, 'FeiTuCart');
  const inboxDir = path.join(cartDir, 'SimpleFileBrain', 'Agent_Inbox');
  const dshHome = path.join(tmpDir, 'dsh_home');
  fs.mkdirSync(inboxDir, { recursive: true });
  fs.mkdirSync(path.join(dshHome, 'storages'), { recursive: true });
  fs.writeFileSync(path.join(inboxDir, 'README.md'), [
    '| Role ID | 角色 | 平台 | 收件箱 |',
    '|---|---|---|---|',
    '| Dev_FeiTuCart | 主程 | DSH | inbox-Dev_FeiTuCart.md |',
  ].join('\n'), 'utf8');

  const VALID_TOKEN = 'sync-tok-456';
  const VALID_COOKIE = 'dsh-auth-sync=v1.ok.sig';
  const DEV_SID = 'session-live-dev-999';
  fs.writeFileSync(path.join(dshHome, 'storages', 'workspace.json'), JSON.stringify({
    tables: { workspaces: { ws_cart: { path: cartDir, title: 'FeiTuCart', sessionIds: [DEV_SID] } } },
  }), 'utf8');

  // 模拟外部人类直接在 DSH Web 里开工的实时状态
  let extRunning = true;
  let extCursor = 2;
  let extCanceled = false;
  let extEvents = [
    { event: { seq: 1, time: 1797590001000, type: 'user/message', data: { content: [{ type: 'text', text: '在 DSH 里直接发出的测试任务' }] } } },
    { event: { seq: 2, time: 1797590002000, type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content: [{ type: 'tool-call', id: 'tc_ext', name: 'read_file', arguments: { path: 'README.md' } }] } } } },
  ];

  const mockDshServer = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && u.pathname === '/') {
      res.writeHead(303, { location: './', 'set-cookie': VALID_COOKIE + '; Path=/' });
      res.end();
      return;
    }
    if (req.method === 'POST' && u.pathname.startsWith('/api/')) {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        const body = JSON.parse(raw);
        const replyOk = (value) => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ type: 'server-response', rpcId: body.rpcId, result: { ok: true, value } }));
        };
        if (body.method === 'session/list') {
          return replyOk({
            items: [{
              sessionId: DEV_SID,
              running: extRunning,
              blank: false,
              updatedAt: 1797590005000,
              cwd: cartDir,
              projections: { kind: 'sequenced', asOfSeq: extCursor, values: { title: 'Dev_FeiTuCart' } },
            }],
          });
        }
        if (body.method === 'session/state') {
          return replyOk({ cursor: extCursor, active: true, running: extRunning, queue: [], pendingInput: [] });
        }
        if (body.method === 'session/events') {
          return replyOk({ cursor: extCursor, records: extEvents, hasMore: false });
        }
        if (body.method === 'session/cancel') {
          extCanceled = true;
          extRunning = false;
          return replyOk({ accepted: true });
        }
        res.writeHead(404);
        res.end();
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((r) => mockDshServer.listen(0, '127.0.0.1', r));
  const dshTarget = 'http://127.0.0.1:' + mockDshServer.address().port;

  const cfgFile = path.join(tmpDir, 'cfg.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    antigravity: {
      default_cwd: tmpDir,
      workspaces: [{ id: 'Root', name: 'Root', cwd: tmpDir }],
      projects: [],
    },
  }), 'utf8');

  const adapter = ag.createAntigravityAdapter({
    cliDataDir: path.join(tmpDir, 'cli'),
    desktopDataDir: path.join(tmpDir, 'desk'),
    configFile: cfgFile,
    sessionsFile: path.join(tmpDir, 'ag_sessions.json'),
    dshHome,
    dshTarget,
    dshToken: VALID_TOKEN,
    dshLiveStatusTtlMs: 300,
    dshSsePollIntervalMs: 400,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    deferAutoDriverFirstTick: true,
    disableIdleInboxWatcher: true,
    disableMemoryArchiveTimer: true,
    disableMemoryArchiveStartupCheck: true,
    log: () => {},
  });

  const devSess = adapter._internal.createSession({
    projectId: 'Dev_FeiTuCart',
    cwd: cartDir,
    conversationId: DEV_SID,
    engine: 'dsh',
    source: 'dsh',
    title: 'Dev_FeiTuCart',
  });

  const agServer = http.createServer((req, res) => adapter.handleRequest(req, res, { log: () => {} }));
  await new Promise((r) => agServer.listen(0, '127.0.0.1', r));
  const agPort = agServer.address().port;
  const reqJson = (method, urlPath, body) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: agPort, path: urlPath, method, headers: body ? { 'Content-Type': 'application/json' } : {} }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(data) }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });

  try {
    // 1) /ag/api/conversations 实时同步 DSH 外部 running 状态到侧边栏角色节点
    const convs = await reqJson('GET', '/ag/api/conversations?includeDesktop=0');
    const cartSub = convs.json.studios[0].subprojects.find((sp) => sp.id === 'FeiTuCart');
    const devRole = cartSub.roles.find((r) => r.id === 'Dev_FeiTuCart');
    assert.equal(devRole.isRunning, true);

    // 2) GET /ag/api/sessions/:id 实时拉取 DSH Web 正在执行中的消息与工具调用
    const snap1 = await reqJson('GET', '/ag/api/sessions/' + devSess.id);
    assert.equal(snap1.json.session.status, 'running');
    assert.equal(snap1.json.session.messages.length, 2);
    assert.equal(snap1.json.session.messages[0].text, '在 DSH 里直接发出的测试任务');
    assert.equal(snap1.json.session.messages[1].status, 'RUNNING');
    assert.equal(snap1.json.session.messages[1].tools[0].name, 'read_file');

    // 3) 打开 SSE 连接后，DSH 外部推进并收口 -> Web AG 通过 SSE 自动收到最新 snapshot 与 DONE 回复
    const sseEvents = [];
    const sseReq = http.get({ host: '127.0.0.1', port: agPort, path: '/ag/api/sessions/' + devSess.id + '/events?skipSnapshot=1' }, (res) => {
      let buf = '';
      res.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const evMatch = /^event:\s*(\S+)/m.exec(block);
          const dataMatch = /^data:\s*(.+)$/m.exec(block);
          if (evMatch && dataMatch) {
            try { sseEvents.push({ event: evMatch[1], data: JSON.parse(dataMatch[1]) }); } catch (e) {}
          }
        }
      });
    });

    await new Promise((r) => setTimeout(r, 150));
    extRunning = false;
    extCursor = 5;
    extEvents = extEvents.concat([
      { event: { seq: 3, time: 1797590003000, type: 'tool/result', data: { message: { toolCallId: 'tc_ext', content: [{ type: 'text', text: '# README' }] } } } },
      { event: { seq: 4, time: 1797590004000, type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'DSH 外部执行已完成！' }] } } } },
      { event: { seq: 5, time: 1797590005000, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } } },
    ]);

    await new Promise((r) => setTimeout(r, 650));
    sseReq.destroy();

    const snapPush = sseEvents.find((e) => e.event === 'snapshot' && e.data && e.data.status === 'idle');
    assert.ok(snapPush, 'SSE 应主动推送外部 DSH 收口后的 snapshot');
    assert.ok(snapPush.data.messages.some((m) => m.role === 'assistant' && m.text.includes('DSH 外部执行已完成')));

    // 4) 从 Web AG 点取消也能透传到 DSH Web session/cancel
    const cancelRes = await reqJson('POST', '/ag/api/sessions/' + devSess.id + '/cancel', {});
    assert.equal(cancelRes.status, 200);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(extCanceled, true);
  } finally {
    agServer.close();
    mockDshServer.close();
    adapter.shutdown();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
