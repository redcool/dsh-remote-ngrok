'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const PROXY_DIR = __dirname;
const WEB_DIR = path.join(PROXY_DIR, 'web');
const CLIENT_DIR = path.join(WEB_DIR, 'client');
const AG_DIR = path.join(PROXY_DIR, 'ag');

const KNOWN_GLOBALS = new Set([
  'window', 'document', 'navigator', 'location', 'history', 'localStorage', 'sessionStorage',
  'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame',
  'cancelAnimationFrame', 'Math', 'Date', 'JSON', 'Array', 'Object', 'String', 'Number', 'Boolean',
  'RegExp', 'Error', 'TypeError', 'RangeError', 'SyntaxError', 'Promise', 'Map', 'Set', 'WeakMap', 'WeakSet',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent',
  'encodeURI', 'decodeURI', 'atob', 'btoa', 'URL', 'URLSearchParams', 'Blob', 'File', 'FileReader',
  'FormData', 'Image', 'Audio', 'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent',
  'MutationObserver', 'ResizeObserver', 'IntersectionObserver', 'XMLHttpRequest', 'fetch',
  'AbortController', 'EventSource', 'WebSocket', 'Clipboard', 'performance', 'crypto',
  'getComputedStyle', 'matchMedia', 'confirm', 'prompt', 'alert', 'scrollTo', 'AudioContext',
  'webkitAudioContext', 'speechSynthesis', 'SpeechSynthesisUtterance', 'NaN', 'Infinity', 'undefined',
  'arguments', 'this', 'self', 'globalThis', 'Uint8Array', 'Int32Array', 'Float32Array', 'ArrayBuffer',
  'Buffer', 'process', 'require', 'module', 'exports', '__dirname', '__filename', 'setImmediate', 'clearImmediate',
]);

const JS_KEYWORDS = new Set([
  'var', 'let', 'const', 'function', 'return', 'if', 'else', 'for', 'while', 'do', 'switch', 'case',
  'default', 'break', 'continue', 'try', 'catch', 'finally', 'throw', 'new', 'typeof', 'instanceof',
  'in', 'of', 'delete', 'void', 'true', 'false', 'null', 'undefined', 'this', 'with', 'debugger',
  'class', 'extends', 'super', 'import', 'export', 'async', 'await', 'yield', 'static', 'get', 'set',
]);

function stripStringsAndComments(src, opts) {
  const keepBackticks = Boolean(opts && opts.keepBackticks);
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    const nxt = src[i + 1];
    if (ch === '/' && nxt === '/') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && nxt === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      out += ' ';
      continue;
    }
    if (ch === "'" || ch === '"' || (!keepBackticks && ch === '`')) {
      const q = ch;
      i++;
      out += ' "" ';
      while (i < n && src[i] !== q) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '\n') out += '\n';
        i++;
      }
      i++;
      continue;
    }
    if (ch === '/') {
      const prevNonWs = out.trimEnd().slice(-1);
      if ('=(:[!&|?;{},'.includes(prevNonWs) || /\breturn$/.test(out.trimEnd())) {
        let j = i + 1;
        let inCls = false;
        let ok = false;
        while (j < n && src[j] !== '\n') {
          if (src[j] === '\\') { j += 2; continue; }
          if (src[j] === '[') inCls = true;
          else if (src[j] === ']') inCls = false;
          else if (src[j] === '/' && !inCls) { ok = true; j++; break; }
          j++;
        }
        if (ok) {
          while (j < n && /[gimsuyd]/.test(src[j])) j++;
          out += ' 0 ';
          i = j;
          continue;
        }
      }
    }
    out += ch;
    i++;
  }
  return out;
}

function findUndeclaredIdentifiers(src) {
  const stripped = stripStringsAndComments(src);
  const declared = new Set();
  for (const m of stripped.matchAll(/\b(?:var|let|const)\s+([A-Za-z_$][\w$]*)/g)) declared.add(m[1]);
  for (const m of stripped.matchAll(/\bvar\s+([^;]+)/g)) {
    for (const seg of m[1].split(',')) {
      const mm = seg.trim().match(/^([A-Za-z_$][\w$]*)/);
      if (mm) declared.add(mm[1]);
    }
  }
  for (const m of stripped.matchAll(/\b(?:const|let|var)\s*\{([^}]+)\}/g)) {
    for (const part of m[1].split(',')) {
      const kv = part.split(':').pop().split('=')[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(kv)) declared.add(kv);
    }
  }
  for (const m of stripped.matchAll(/\b(?:const|let|var)\s*\[([^\]]+)\]/g)) {
    for (const part of m[1].split(',')) {
      const nm = part.replace(/^\.\.\./, '').split('=')[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(nm)) declared.add(nm);
    }
  }
  for (const m of stripped.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)/g)) declared.add(m[1]);
  for (const m of stripped.matchAll(/\bfunction\s*[A-Za-z_$]*\s*\(([^)]*)\)/g)) {
    for (const p of m[1].split(',')) {
      const nm = p.replace(/^\.\.\./, '').split('=')[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(nm)) declared.add(nm);
      if (nm.includes('{')) {
        for (const id of nm.matchAll(/\b([A-Za-z_$][\w$]*)\b/g)) declared.add(id[1]);
      }
    }
  }
  for (const m of stripped.matchAll(/\(([^()]*)\)\s*=>/g)) {
    for (const id of m[1].matchAll(/\b([A-Za-z_$][\w$]*)\b/g)) declared.add(id[1]);
  }
  for (const m of stripped.matchAll(/\b([A-Za-z_$][\w$]*)\s*=>/g)) declared.add(m[1]);
  for (const m of stripped.matchAll(/\bcatch\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/g)) declared.add(m[1]);

  const undeclared = [];
  const seen = new Set();
  const lines = stripped.split(/\r?\n/);
  lines.forEach((line, idx) => {
    const re = /(^|[^.\w$])([A-Za-z_$][\w$]*)\b(?!\s*:)/g;
    for (const m of line.matchAll(re)) {
      const id = m[2];
      if (JS_KEYWORDS.has(id) || KNOWN_GLOBALS.has(id) || declared.has(id) || seen.has(id)) continue;
      seen.add(id);
      undeclared.push(`${id}@L${idx + 1}`);
    }
  });
  return undeclared;
}

test('Static scope integrity: zero undeclared identifiers across web/client, antigravity-client, ag/*, and antigravity.js', () => {
  const targets = [
    ...fs.readdirSync(CLIENT_DIR).filter(f => f.endsWith('.js')).sort().map(f => path.join(CLIENT_DIR, f)),
    path.join(WEB_DIR, 'antigravity-client.js'),
    ...fs.readdirSync(AG_DIR).filter(f => f.endsWith('.js')).sort().map(f => path.join(AG_DIR, f)),
    path.join(PROXY_DIR, 'antigravity.js'),
  ];
  for (const fp of targets) {
    const src = fs.readFileSync(fp, 'utf8');
    const missing = findUndeclaredIdentifiers(src);
    assert.deepEqual(missing, [], `${path.relative(PROXY_DIR, fp)} has undeclared identifiers: ${missing.join(', ')}`);
  }
});

test('Frontend strict ES5 & HTML asset integrity', () => {
  const webJsFiles = [
    ...fs.readdirSync(CLIENT_DIR).filter(f => f.endsWith('.js')).sort().map(f => path.join(CLIENT_DIR, f)),
    path.join(WEB_DIR, 'antigravity-client.js'),
  ];
  for (const fp of webJsFiles) {
    const src = fs.readFileSync(fp, 'utf8');
    const stripped = stripStringsAndComments(src);
    assert.equal(/\b(?:const|let)\b/.test(stripped), false, `${path.basename(fp)} must not use const/let (ES5 only)`);
    assert.equal(/=>/.test(stripped), false, `${path.basename(fp)} must not use arrow functions (ES5 only)`);
    const strippedKeepTicks = stripStringsAndComments(src, { keepBackticks: true });
    assert.equal(strippedKeepTicks.includes('`'), false, `${path.basename(fp)} must not use template literals (ES5 only)`);
  }

  const htmlPath = path.join(PROXY_DIR, 'antigravity.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const lineCount = html.split(/\r?\n/).length;
  assert.ok(lineCount < 350, `antigravity.html must remain < 350 lines (got ${lineCount})`);
  for (const m of html.matchAll(/(?:src|href)="\/ag\/assets\/([^"?]+)/g)) {
    const assetPath = path.join(WEB_DIR, m[1]);
    assert.ok(fs.existsSync(assetPath), `Referenced asset missing on disk: ${m[1]}`);
  }
});

test('Composer model picker opens cleanly with signed-in AGY quota (regression for getQuotaLevelClass)', () => {
  const listeners = new Map();
  const makeEl = (id) => ({
    id: id || '',
    className: '',
    innerHTML: '',
    textContent: '',
    value: '',
    style: {},
    children: [],
    appendChild(child) { this.children.push(child); return child; },
    addEventListener(ev, fn) {
      if (!listeners.has(this)) listeners.set(this, {});
      listeners.get(this)[ev] = fn;
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  });

  const composerWrap = makeEl('composerWrap');
  const btnModelPicker = makeEl('btnModelPicker');
  const btnHarnessPicker = makeEl('btnHarnessPicker');
  const btnModeToggle = makeEl('btnModeToggle');
  const selModel = makeEl('selModel');
  const selMode = makeEl('selMode');
  const inputEl = makeEl('input');

  const doc = {
    querySelector(sel) { return sel === '.composer-wrap' ? composerWrap : null; },
    getElementById() { return null; },
    createElement() { return makeEl(''); },
    addEventListener() {},
  };
  const win = { document: doc };
  const ctx = vm.createContext({ window: win, document: doc, setTimeout, clearTimeout, Array, Object, String, Number, Boolean, Math, Date, RegExp, isNaN, parseInt, encodeURIComponent });
  vm.runInContext(fs.readFileSync(path.join(CLIENT_DIR, 'composer-pickers.js'), 'utf8'), ctx);

  const accountState = {
    data: {
      signedIn: true,
      usageAvailable: true,
      gemini: { fiveHour: { percent: 85 }, weekly: { percent: 30 } },
      groups: [
        { name: 'Claude / GPT', buckets: [{ window: '5h', percent: 12 }, { window: 'weekly', percent: 60 }] },
      ],
    },
  };
  const state = {
    activeId: 's1',
    activeSession: { id: 's1', engine: 'agy', model: '', effort: '', mode: 'bypass' },
    defaultHarness: 'agy',
    models: [
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
      { id: 'claude-5-5-sonnet', label: 'Claude 5.5 Sonnet' },
    ],
    modelsByEngine: {},
    harnesses: [],
    wsExpanded: {},
  };

  const ctrl = win.AgComposerPickers.create({
    state,
    api: () => Promise.resolve({}),
    escHtml: s => String(s || ''),
    showToast() {},
    autoResize() {},
    updateComposerButtons() {},
    updateHeader() {},
    saveSessionDraft() {},
    saveWsExpanded() {},
    applySessionSettingsPatch() {},
    createAndOpenSession() {},
    loadModelsForEngine() {},
    pushLiveMessage() {},
    findMsg() { return null; },
    syncActiveSessionIntoList() {},
    lightboxState: { open: false },
    closeImgLightbox() {},
    getAccountState: () => accountState,
    elInput: inputEl,
    elSelMode: selMode,
    elSelModel: selModel,
    elBtnHarnessPicker: btnHarnessPicker,
    elBtnModeToggle: btnModeToggle,
    elBtnModelPicker: btnModelPicker,
  });

  // Trigger real click on #btnModelPicker (without passing getQuotaLevelClass to also verify fallback!)
  const clickFn = listeners.get(btnModelPicker).click;
  assert.equal(typeof clickFn, 'function');
  clickFn({ stopPropagation() {} });

  assert.equal(ctrl.modelPopState.open, true, 'modelPopState.open should be true after clicking #btnModelPicker');
  const modelPop = composerWrap.children.find(c => c.id === 'modelPop');
  assert.ok(modelPop, '#modelPop element should be created');
  assert.equal(modelPop.className, 'model-pop open');
  assert.ok(modelPop.innerHTML.includes('5h 85%'), 'Gemini quota badge should render');
  assert.ok(modelPop.innerHTML.includes('model-grp-quota warn'), 'Warn class should apply for 30%');
  assert.ok(modelPop.innerHTML.includes('model-grp-quota danger'), 'Danger class should apply for 12%');
});

test('Account modal renders cleanly with signed-in groups & Codex quota (regression for groups var)', () => {
  const els = {};
  const ids = [
    'acctCard', 'acctAvatar', 'acctName', 'acctSub', 'acctRing5', 'acctRingW',
    'acctCollapsedPct', 'btnAcctRefresh', 'acctModalMask', 'btnCloseAcctModal',
    'btnAcctModalRefresh', 'acctModalSummary', 'acctQuotaGroups', 'btnAcctOauthLogin',
    'btnAskLogout', 'acctConfirmBox', 'btnCancelLogout', 'btnConfirmLogout',
    'acctOauthBox', 'acctOauthUrl', 'acctOauthOpenLink', 'btnAcctOauthCopy',
    'acctOauthCodeInput', 'btnAcctOauthSubmit', 'acctOauthStatus',
  ];
  for (const id of ids) {
    els[id] = { id, className: '', innerHTML: '', textContent: '', value: '', style: {}, addEventListener() {} };
  }
  const doc = {
    getElementById(id) { return els[id] || null; },
    addEventListener() {},
  };
  const win = { document: doc };
  const ctx = vm.createContext({ window: win, document: doc, setTimeout, clearTimeout, Array, Object, String, Number, Boolean, Math, Date, RegExp, isNaN, parseInt, encodeURIComponent });
  vm.runInContext(fs.readFileSync(path.join(CLIENT_DIR, 'account-ui.js'), 'utf8'), ctx);

  const ctrl = win.AgAccountUi.create({
    api: () => Promise.resolve({
      signedIn: true,
      email: 'dev@example.com',
      provider: 'Google OAuth',
      usageAvailable: true,
      gemini: { fiveHour: { percent: 88 }, weekly: { percent: 75 } },
      groups: [{ name: 'Gemini', buckets: [{ window: '5h', percent: 88 }, { window: 'weekly', percent: 75 }] }],
      codex: { available: true, usageAvailable: true, planType: 'plus', fiveHour: { percent: 91 }, weekly: { percent: 64 } },
    }),
    showToast() {},
    escHtml: s => String(s || ''),
    copyText() {},
    getActiveEngine: () => 'agy',
    onQuotaUpdated() {},
  });

  ctrl.state.data = {
    signedIn: true,
    email: 'dev@example.com',
    provider: 'Google OAuth',
    usageAvailable: true,
    gemini: { fiveHour: { percent: 88 }, weekly: { percent: 75 } },
    groups: [{ name: 'Gemini', buckets: [{ window: '5h', percent: 88 }, { window: 'weekly', percent: 75 }] }],
    codex: { available: true, usageAvailable: true, planType: 'plus', fiveHour: { percent: 91 }, weekly: { percent: 64 } },
  };
  ctrl.renderAccountModalContent();
  assert.ok(els.acctQuotaGroups.innerHTML.includes('Gemini'), 'AGY quota group should render');
  assert.ok(els.acctQuotaGroups.innerHTML.includes('OpenAI Codex'), 'Codex quota group should render');
});

test('File manager first-open guard: git-status completion before root tree load never renders fake 空目录 & skipReloadSameWs requires cached root tree', async () => {
  // 1. Live VM test on git-diff.js: when /git-status resolves before /tree populates state.files.cache[""],
  //    renderFileTree MUST NOT be invoked (preventing premature "空目录").
  let renderTreeCalls = 0;
  const fakeTreeEl = { id: 'fileTreeView', style: {}, parentNode: { insertBefore() {} } };
  const fakeMask = { querySelector() { return null; } };
  const doc = {
    getElementById() { return null; },
    createElement() { return { className: '', id: '', style: {}, innerHTML: '', addEventListener() {} }; },
  };
  const win = { document: doc };
  const ctx = vm.createContext({ window: win, document: doc, Array, Object, String, Number, Boolean, Math, Date, RegExp, encodeURIComponent, Promise });
  vm.runInContext(fs.readFileSync(path.join(CLIENT_DIR, 'git-diff.js'), 'utf8'), ctx);

  const state = { files: { rootIndex: 0, cache: {}, currentFile: null, editMode: false, diffMode: false } };
  const gitCtrl = win.AgGitDiff.create({
    state,
    api: () => Promise.resolve({ totalChanged: 1, repos: [{ repoName: 'repo', branch: 'master', files: [{ status: 'M', relPath: 'a.js', fullRelPath: 'a.js' }] }] }),
    escHtml: s => String(s || ''),
    showToast() {},
    autoResize() {},
    updateComposerButtons() {},
    getFilesApiBase: () => '/ag/api/sessions/s1/files',
    openFilesModal() {},
    openWorkspaceFile() {},
    renderCurrentFile() {},
    renderFileTree() { renderTreeCalls++; },
    saveFileScrollPos() {},
    elFilesMask: fakeMask,
    elFileTreeView: fakeTreeEl,
    elFileEditorView: { className: 'file-pane' },
    elFileCurPath: null,
    elBtnFileMdToggle: null,
    elInput: { value: '', focus() {} },
  });

  gitCtrl.loadWorkspaceGitChanges(true);
  await new Promise(r => setImmediate(r));
  assert.equal(renderTreeCalls, 0, 'git-status finishing before tree load must NOT trigger renderFileTree()');

  // Once root tree cache is populated, git-status refresh SHOULD re-render tree badges
  state.files.cache[''] = [{ name: 'a.js', relPath: 'a.js', isDir: false, size: 12 }];
  gitCtrl.loadWorkspaceGitChanges(true);
  await new Promise(r => setImmediate(r));
  assert.equal(renderTreeCalls, 1, 'git-status finishing after tree load should refresh tree badges');

  // 2. Verify antigravity-client.js guards skipReloadSameWs, in-flight race, and renderFileTree loading state
  const clientSrc = fs.readFileSync(path.join(WEB_DIR, 'antigravity-client.js'), 'utf8');
  assert.ok(clientSrc.includes("Array.isArray(state.files.cache[''])"), 'must check root cache array before skipping reload or rendering 空目录');
  assert.ok(clientSrc.includes('正在加载目录…'), 'must render loading state while fetching root tree');
  assert.ok(clientSrc.includes('isSameWsInFlight'), 'must guard in-flight workspace tree load against duplicate reset');
});
