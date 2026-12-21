'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync, execFile } = require('child_process');
const winHiddenSpawn = require('./win-hidden-spawn');

const MAX_EDIT_BYTES = 1024 * 1024; // 1 MB
const PREVIEW_BYTES = 512 * 1024;   // 512 KB preview for oversized text files

const DEFAULT_IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'library',
  'temp',
  'obj',
  '.trash',
  '.venv',
  'venv',
  '__pycache__',
  '.next',
  '.cache',
]);

const IMAGE_MIMES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
};

const VIDEO_MIMES = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.ogv': 'video/ogg',
};

const AUDIO_MIMES = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.opus': 'audio/opus',
  '.weba': 'audio/webm',
};

const PDF_MIMES = {
  '.pdf': 'application/pdf',
};

function getPreviewMimeByExt(ext) {
  const e = String(ext || '').toLowerCase();
  if (IMAGE_MIMES[e]) return IMAGE_MIMES[e];
  if (VIDEO_MIMES[e]) return VIDEO_MIMES[e];
  if (AUDIO_MIMES[e]) return AUDIO_MIMES[e];
  if (PDF_MIMES[e]) return PDF_MIMES[e];
  if (e === '.html' || e === '.htm') return 'text/html; charset=utf-8';
  if (e === '.json') return 'application/json; charset=utf-8';
  if (e === '.csv') return 'text/csv; charset=utf-8';
  if (e === '.tsv') return 'text/tab-separated-values; charset=utf-8';
  if (e === '.txt' || e === '.md' || e === '.log') return 'text/plain; charset=utf-8';
  return 'application/octet-stream';
}

function isInsideRoot(rootDir, targetPath) {
  const rootResolved = path.resolve(rootDir);
  const targetResolved = path.resolve(targetPath);
  if (process.platform === 'win32') {
    const rLow = rootResolved.toLowerCase();
    const tLow = targetResolved.toLowerCase();
    if (tLow === rLow) return true;
    const prefix = rLow.endsWith(path.sep) ? rLow : (rLow + path.sep);
    return tLow.startsWith(prefix);
  }
  if (targetResolved === rootResolved) return true;
  const prefix = rootResolved.endsWith(path.sep) ? rootResolved : (rootResolved + path.sep);
  return targetResolved.startsWith(prefix);
}

function resolveSafePath(rootDir, relPath) {
  if (!rootDir) throw new Error('工作区根目录为空');
  const rootResolved = path.resolve(rootDir);
  const cleaned = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const full = path.resolve(rootResolved, cleaned);
  if (!isInsideRoot(rootResolved, full)) {
    const err = new Error('禁止访问工作区之外的路径');
    err.statusCode = 403;
    throw err;
  }
  const rel = path.relative(rootResolved, full).replace(/\\/g, '/');
  return { root: rootResolved, full, rel };
}

function listWindowsDrives() {
  const drives = [];
  for (let code = 67; code <= 90; code++) { // C..Z
    const letter = String.fromCharCode(code) + ':\\';
    try {
      if (fs.existsSync(letter)) {
        drives.push({ name: letter, path: letter, isDrive: true });
      }
    } catch (e) {}
  }
  return drives;
}

function browseHostDirectories(dirPath) {
  const raw = String(dirPath || '').trim();
  if (!raw) {
    if (process.platform === 'win32') {
      return { current: '', parent: '', entries: listWindowsDrives() };
    }
    return browseHostDirectories('/');
  }
  const resolved = path.resolve(raw);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error('目录不存在：' + resolved);
  }
  let names = [];
  try {
    names = fs.readdirSync(resolved);
  } catch (e) {
    throw new Error('无法读取目录：' + e.message);
  }
  const entries = [];
  for (const name of names) {
    if (!name || name === '$Recycle.Bin' || name === 'System Volume Information') continue;
    const full = path.join(resolved, name);
    try {
      const st = fs.statSync(full);
      if (st.isDirectory()) {
        entries.push({ name, path: full, isDrive: false });
      }
    } catch (e) {}
  }
  entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

  const parsed = path.parse(resolved);
  let parent = '';
  if (resolved !== parsed.root) {
    parent = path.dirname(resolved);
  } else if (process.platform === 'win32') {
    parent = ''; // 返回盘符列表
  }
  return { current: resolved, parent, atRoot: resolved === parsed.root, entries };
}

function listTree(rootDir, relPath, opts) {
  const showHidden = Boolean(opts && opts.showHidden);
  const target = resolveSafePath(rootDir, relPath);
  if (!fs.existsSync(target.full) || !fs.statSync(target.full).isDirectory()) {
    const err = new Error('目录不存在：' + (target.rel || '/'));
    err.statusCode = 404;
    throw err;
  }
  const names = fs.readdirSync(target.full);
  const dirs = [];
  const files = [];

  for (const name of names) {
    const low = name.toLowerCase();
    const isDot = name.startsWith('.');
    const isIgnored = DEFAULT_IGNORED_DIRS.has(low);
    if (!showHidden && (isIgnored || (isDot && name !== '.gitignore' && name !== '.env.example'))) {
      continue;
    }
    const full = path.join(target.full, name);
    let st;
    try {
      st = fs.lstatSync(full);
    } catch (e) {
      continue;
    }
    const isDir = st.isDirectory();
    const itemRel = target.rel ? (target.rel + '/' + name) : name;
    const entry = {
      name,
      relPath: itemRel,
      isDir,
      size: isDir ? 0 : st.size,
      mtimeMs: st.mtimeMs,
      ext: isDir ? '' : path.extname(name).toLowerCase(),
      hidden: isDot || isIgnored,
    };
    if (isDir) dirs.push(entry);
    else files.push(entry);
  }

  dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  files.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return {
    root: target.root,
    relPath: target.rel,
    entries: dirs.concat(files),
  };
}

function isBinaryBuffer(buf) {
  const len = Math.min(buf.length, 4096);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function trimIncompleteUtf8Tail(buf) {
  if (!buf || !buf.length) return buf;
  let i = buf.length - 1;
  let cont = 0;
  while (i >= 0 && cont < 3 && (buf[i] & 0xc0) === 0x80) {
    cont += 1;
    i -= 1;
  }
  if (i < 0) return buf;
  const lead = buf[i];
  let expected = 1;
  if ((lead & 0x80) === 0x00) expected = 1;
  else if ((lead & 0xe0) === 0xc0) expected = 2;
  else if ((lead & 0xf0) === 0xe0) expected = 3;
  else if ((lead & 0xf8) === 0xf0) expected = 4;
  else return buf;
  const actual = buf.length - i;
  return actual < expected ? buf.subarray(0, i) : buf;
}

function readWorkspaceFile(rootDir, relPath) {
  const target = resolveSafePath(rootDir, relPath);
  if (!fs.existsSync(target.full)) {
    const err = new Error('文件不存在：' + target.rel);
    err.statusCode = 404;
    throw err;
  }
  const st = fs.statSync(target.full);
  if (st.isDirectory()) {
    const err = new Error('目标是目录而非文件：' + target.rel);
    err.statusCode = 400;
    throw err;
  }
  const ext = path.extname(target.full).toLowerCase();
  const base = {
    name: path.basename(target.full),
    relPath: target.rel,
    ext,
    size: st.size,
    mtimeMs: st.mtimeMs,
  };

  if (IMAGE_MIMES[ext]) {
    return Object.assign(base, {
      kind: 'image',
      mime: IMAGE_MIMES[ext],
      editable: ext === '.svg' && st.size <= MAX_EDIT_BYTES,
      content: ext === '.svg' && st.size <= MAX_EDIT_BYTES ? fs.readFileSync(target.full, 'utf8') : '',
    });
  }

  if (VIDEO_MIMES[ext]) {
    return Object.assign(base, {
      kind: 'video',
      mime: VIDEO_MIMES[ext],
      editable: false,
    });
  }

  if (AUDIO_MIMES[ext]) {
    return Object.assign(base, {
      kind: 'audio',
      mime: AUDIO_MIMES[ext],
      editable: false,
    });
  }

  if (PDF_MIMES[ext]) {
    return Object.assign(base, {
      kind: 'pdf',
      mime: PDF_MIMES[ext],
      editable: false,
    });
  }

  if (st.size > MAX_EDIT_BYTES) {
    const fd = fs.openSync(target.full, 'r');
    const buf = Buffer.alloc(Math.min(st.size, PREVIEW_BYTES));
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const slice = trimIncompleteUtf8Tail(buf.subarray(0, n));
    if (isBinaryBuffer(slice)) {
      return Object.assign(base, { kind: 'binary', editable: false });
    }
    const previewText = slice.toString('utf8');
    return Object.assign(base, {
      kind: 'too_large',
      editable: false,
      isMarkdown: ext === '.md' || ext === '.markdown',
      content: previewText,
      previewBytes: slice.length,
      lineCount: previewText ? previewText.split(/\r?\n/).length : 0,
    });
  }

  const buf = fs.readFileSync(target.full);
  if (isBinaryBuffer(buf)) {
    return Object.assign(base, { kind: 'binary', editable: false });
  }
  const content = buf.toString('utf8');
  return Object.assign(base, {
    kind: 'text',
    editable: true,
    isMarkdown: ext === '.md' || ext === '.markdown',
    content,
    lineCount: content ? content.split(/\r?\n/).length : 0,
  });
}

function writeWorkspaceFile(rootDir, relPath, content, expectedMtimeMs, force) {
  const target = resolveSafePath(rootDir, relPath);
  const text = String(content === undefined || content === null ? '' : content);
  if (Buffer.byteLength(text, 'utf8') > MAX_EDIT_BYTES * 2) {
    const err = new Error('保存内容超过 2 MB 上限');
    err.statusCode = 413;
    throw err;
  }
  if (fs.existsSync(target.full)) {
    const st = fs.statSync(target.full);
    if (st.isDirectory()) {
      const err = new Error('不能覆盖目录：' + target.rel);
      err.statusCode = 400;
      throw err;
    }
    if (!force && expectedMtimeMs && Math.abs(st.mtimeMs - Number(expectedMtimeMs)) > 500) {
      const err = new Error('文件已在磁盘上被其他进程（或 Agent）更新，请先重载或确认覆盖');
      err.statusCode = 409;
      err.code = 'CONFLICT';
      err.currentMtimeMs = st.mtimeMs;
      throw err;
    }
  } else {
    fs.mkdirSync(path.dirname(target.full), { recursive: true });
  }
  fs.writeFileSync(target.full, text, 'utf8');
  const nextSt = fs.statSync(target.full);
  return {
    ok: true,
    relPath: target.rel,
    size: nextSt.size,
    mtimeMs: nextSt.mtimeMs,
  };
}

function createWorkspaceEntry(rootDir, relPath, type) {
  const target = resolveSafePath(rootDir, relPath);
  if (!target.rel) throw new Error('路径不能为空');
  if (fs.existsSync(target.full)) {
    const err = new Error('目标已存在（不覆盖同名文件）：' + target.rel);
    err.statusCode = 409;
    throw err;
  }
  if (type === 'dir') {
    fs.mkdirSync(target.full, { recursive: true });
  } else {
    fs.mkdirSync(path.dirname(target.full), { recursive: true });
    fs.writeFileSync(target.full, '', 'utf8');
  }
  return { ok: true, relPath: target.rel, type: type === 'dir' ? 'dir' : 'file' };
}

function renameWorkspaceEntry(rootDir, oldRelPath, newName) {
  const src = resolveSafePath(rootDir, oldRelPath);
  if (!src.rel) throw new Error('不能重命名工作区根目录');
  const cleanName = String(newName || '').trim();
  if (!cleanName || /[\\/:*?"<>|]/.test(cleanName) || cleanName === '.' || cleanName === '..') {
    throw new Error('无效的新名称：' + cleanName);
  }
  if (!fs.existsSync(src.full)) {
    const err = new Error('源文件不存在：' + src.rel);
    err.statusCode = 404;
    throw err;
  }
  const dstFull = path.join(path.dirname(src.full), cleanName);
  if (!isInsideRoot(src.root, dstFull)) {
    const err = new Error('非法目标路径');
    err.statusCode = 403;
    throw err;
  }
  if (fs.existsSync(dstFull)) {
    const err = new Error('同名目标已存在：' + cleanName);
    err.statusCode = 409;
    throw err;
  }
  fs.renameSync(src.full, dstFull);
  return {
    ok: true,
    oldRelPath: src.rel,
    relPath: path.relative(src.root, dstFull).replace(/\\/g, '/'),
  };
}

// 遵循团队工作纪律：删除操作一律移入工作区 .trash 目录，不永久硬删
function trashWorkspaceEntry(rootDir, relPath) {
  const src = resolveSafePath(rootDir, relPath);
  if (!src.rel) throw new Error('不能删除工作区根目录');
  if (src.rel === '.trash' || src.rel.startsWith('.trash/')) {
    throw new Error('目标已在 .trash 目录中');
  }
  if (!fs.existsSync(src.full)) {
    const err = new Error('目标不存在：' + src.rel);
    err.statusCode = 404;
    throw err;
  }
  const trashDir = path.join(src.root, '.trash');
  fs.mkdirSync(trashDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const baseName = path.basename(src.full);
  const dstFull = path.join(trashDir, stamp + '-' + baseName);
  fs.renameSync(src.full, dstFull);
  return {
    ok: true,
    oldRelPath: src.rel,
    trashRelPath: path.relative(src.root, dstFull).replace(/\\/g, '/'),
  };
}

const MAX_GIT_DIFF_BYTES = 160 * 1024;
const GIT_STATUS_CACHE_MS = 3000;
const gitStatusCache = new Map();

function wrapGitCommand(args) {
  const fullArgs = ['-c', 'core.quotepath=false'].concat(args || []);
  return winHiddenSpawn.wrapHiddenDesktopCommand('git', fullArgs);
}

function runGitSafe(cwd, args) {
  try {
    const launch = wrapGitCommand(args);
    return execFileSync(launch.command, launch.args, {
      cwd,
      encoding: 'utf8',
      timeout: 7000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    return null;
  }
}

function runGitSafeAsync(cwd, args) {
  return new Promise((resolve) => {
    const launch = wrapGitCommand(args);
    execFile(launch.command, launch.args, {
      cwd,
      encoding: 'utf8',
      timeout: 7000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
    }, (err, stdout) => {
      if (err) resolve(null);
      else resolve(String(stdout || ''));
    });
  });
}

function unquoteGitPath(p) {
  const s = String(p || '').trim();
  if (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') {
    return s.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return s;
}

function parseSingleGitRepoOutputs(statusOut, branchRaw, numRaw, repoRel, repoName, stripPrefix) {
  if (statusOut === null) return null;
  const branch = branchRaw ? branchRaw.trim() : '';
  const prefixNorm = stripPrefix ? String(stripPrefix).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : '';
  const prefixSlash = prefixNorm ? (prefixNorm + '/') : '';

  const numMap = {};
  for (const line of String(numRaw || '').split(/\r?\n/)) {
    if (!line) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const ins = parts[0] === '-' ? 0 : (parseInt(parts[0], 10) || 0);
    const del = parts[1] === '-' ? 0 : (parseInt(parts[1], 10) || 0);
    let p = unquoteGitPath(parts.slice(2).join('\t')).replace(/\\/g, '/');
    if (prefixSlash) {
      if (!p.startsWith(prefixSlash)) continue;
      p = p.slice(prefixSlash.length);
    }
    numMap[p] = { insertions: ins, deletions: del };
  }

  const files = [];
  for (const line of statusOut.split(/\r?\n/)) {
    if (!line || line.length < 4) continue;
    const x = line[0];
    const y = line[1];
    let filePart = line.slice(3);
    const arrow = filePart.indexOf(' -> ');
    if (arrow >= 0) filePart = filePart.slice(arrow + 4);
    const rawRel = unquoteGitPath(filePart).replace(/\\/g, '/');
    const isDir = rawRel.endsWith('/');
    let rel = rawRel.replace(/\/+$/, '');
    if (prefixSlash) {
      if (!rel.startsWith(prefixSlash)) continue;
      rel = rel.slice(prefixSlash.length);
    }
    if (!rel) continue;
    const code = (x + y).trim() || 'M';
    const untracked = x === '?' && y === '?';
    let status = 'M';
    if (untracked) status = '?';
    else if (x === 'D' || y === 'D') status = 'D';
    else if (x === 'A' || y === 'A') status = 'A';
    else if (x === 'R' || y === 'R') status = 'R';
    const stat = numMap[rel] || { insertions: 0, deletions: 0 };
    const fullRelPath = repoRel ? (repoRel + '/' + rel) : rel;
    files.push({
      status,
      code,
      relPath: rel,
      repoRel,
      fullRelPath,
      isDir,
      staged: x !== ' ' && x !== '?',
      unstaged: y !== ' ' && y !== '?',
      untracked,
      insertions: stat.insertions,
      deletions: stat.deletions,
    });
  }
  return { repoRel, repoName, branch, files };
}

function scanSingleGitRepo(repoDir, repoRel, repoName, stripPrefix) {
  const statusArgs = stripPrefix ? ['status', '--porcelain=v1', '-unormal', '--', '.'] : ['status', '--porcelain=v1', '-unormal'];
  const statusOut = runGitSafe(repoDir, statusArgs);
  if (statusOut === null) return null;
  const branchRaw = runGitSafe(repoDir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const numArgsHead = stripPrefix ? ['diff', '--numstat', 'HEAD', '--', '.'] : ['diff', '--numstat', 'HEAD'];
  const numArgsIdx = stripPrefix ? ['diff', '--numstat', '--', '.'] : ['diff', '--numstat'];
  const numRaw = runGitSafe(repoDir, numArgsHead) || runGitSafe(repoDir, numArgsIdx) || '';
  return parseSingleGitRepoOutputs(statusOut, branchRaw, numRaw, repoRel, repoName, stripPrefix);
}

async function scanSingleGitRepoAsync(repoDir, repoRel, repoName, stripPrefix) {
  const statusArgs = stripPrefix ? ['status', '--porcelain=v1', '-unormal', '--', '.'] : ['status', '--porcelain=v1', '-unormal'];
  const statusOut = await runGitSafeAsync(repoDir, statusArgs);
  if (statusOut === null) return null;
  const numArgsHead = stripPrefix ? ['diff', '--numstat', 'HEAD', '--', '.'] : ['diff', '--numstat', 'HEAD'];
  const numArgsIdx = stripPrefix ? ['diff', '--numstat', '--', '.'] : ['diff', '--numstat'];
  const [branchRaw, numHead] = await Promise.all([
    runGitSafeAsync(repoDir, ['rev-parse', '--abbrev-ref', 'HEAD']),
    runGitSafeAsync(repoDir, numArgsHead),
  ]);
  const numRaw = numHead !== null ? numHead : (await runGitSafeAsync(repoDir, numArgsIdx) || '');
  return parseSingleGitRepoOutputs(statusOut, branchRaw, numRaw, repoRel, repoName, stripPrefix);
}

function getWorkspaceGitChanges(rootDir) {
  const rootResolved = path.resolve(rootDir);
  if (!fs.existsSync(rootResolved)) {
    const err = new Error('工作区目录不存在');
    err.statusCode = 404;
    throw err;
  }
  const repos = [];
  const rootHasGit = fs.existsSync(path.join(rootResolved, '.git'));
  let detectedGitRepo = rootHasGit;
  if (rootHasGit) {
    const info = scanSingleGitRepo(rootResolved, '', path.basename(rootResolved) || 'repo', '');
    if (info) repos.push(info);
  } else {
    let entries = [];
    try { entries = fs.readdirSync(rootResolved, { withFileTypes: true }); } catch (e) {}
    let subRepoCount = 0;
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const name = ent.name;
      if (name.startsWith('.') || DEFAULT_IGNORED_DIRS.has(name.toLowerCase())) continue;
      const childDir = path.join(rootResolved, name);
      if (!fs.existsSync(path.join(childDir, '.git'))) continue;
      subRepoCount++;
      const info = scanSingleGitRepo(childDir, name, name, '');
      if (info && info.files.length > 0) repos.push(info);
    }
    if (subRepoCount > 0) {
      detectedGitRepo = true;
    } else {
      const topRaw = runGitSafe(rootResolved, ['rev-parse', '--show-toplevel']);
      if (topRaw && topRaw.trim()) {
        const topResolved = path.resolve(topRaw.trim());
        const subPrefix = path.relative(topResolved, rootResolved).replace(/\\/g, '/');
        if (!subPrefix.startsWith('..')) {
          detectedGitRepo = true;
          const info = scanSingleGitRepo(rootResolved, '', path.basename(rootResolved) || 'repo', subPrefix);
          if (info && info.files.length > 0) repos.push(info);
        }
      }
    }
  }
  let totalChanged = 0;
  for (const r of repos) totalChanged += r.files.length;
  return {
    ok: true,
    isGitRepo: detectedGitRepo,
    repos,
    totalChanged,
  };
}

async function getWorkspaceGitChangesAsync(rootDir, forceRefresh) {
  const rootResolved = path.resolve(rootDir);
  if (!fs.existsSync(rootResolved)) {
    const err = new Error('工作区目录不存在');
    err.statusCode = 404;
    throw err;
  }
  const now = Date.now();
  const cached = gitStatusCache.get(rootResolved);
  if (!forceRefresh && cached && (now - cached.ts) < GIT_STATUS_CACHE_MS) {
    return cached.data;
  }
  const repos = [];
  const rootHasGit = fs.existsSync(path.join(rootResolved, '.git'));
  let detectedGitRepo = rootHasGit;
  if (rootHasGit) {
    const info = await scanSingleGitRepoAsync(rootResolved, '', path.basename(rootResolved) || 'repo', '');
    if (info) repos.push(info);
  } else {
    let entries = [];
    try { entries = fs.readdirSync(rootResolved, { withFileTypes: true }); } catch (e) {}
    const targets = [];
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const name = ent.name;
      if (name.startsWith('.') || DEFAULT_IGNORED_DIRS.has(name.toLowerCase())) continue;
      const childDir = path.join(rootResolved, name);
      if (fs.existsSync(path.join(childDir, '.git'))) {
        targets.push({ childDir, name });
      }
    }
    if (targets.length > 0) {
      detectedGitRepo = true;
      const results = await Promise.all(targets.map((t) => scanSingleGitRepoAsync(t.childDir, t.name, t.name, '')));
      for (const info of results) {
        if (info && info.files.length > 0) repos.push(info);
      }
    } else {
      const topRaw = await runGitSafeAsync(rootResolved, ['rev-parse', '--show-toplevel']);
      if (topRaw && topRaw.trim()) {
        const topResolved = path.resolve(topRaw.trim());
        const subPrefix = path.relative(topResolved, rootResolved).replace(/\\/g, '/');
        if (!subPrefix.startsWith('..')) {
          detectedGitRepo = true;
          const info = await scanSingleGitRepoAsync(rootResolved, '', path.basename(rootResolved) || 'repo', subPrefix);
          if (info && info.files.length > 0) repos.push(info);
        }
      }
    }
  }
  let totalChanged = 0;
  for (const r of repos) totalChanged += r.files.length;
  const out = {
    ok: true,
    isGitRepo: detectedGitRepo,
    repos,
    totalChanged,
  };
  gitStatusCache.set(rootResolved, { ts: Date.now(), data: out });
  return out;
}

function buildSynthesizedFileOrDirDiff(fileTarget) {
  if (!fs.existsSync(fileTarget.full)) return { diff: '', synthesized: false, isDir: false };
  const st = fs.statSync(fileTarget.full);
  if (st.isDirectory()) {
    let items = [];
    try { items = fs.readdirSync(fileTarget.full).slice(0, 80); } catch (e) {}
    const body = items.length
      ? items.map((nm) => '+ [新增目录项] ' + nm).join('\n')
      : '+ (空目录)';
    return {
      diff: '--- /dev/null\n+++ b/' + fileTarget.rel + '/\n@@ -0,0 +1,' + Math.max(1, items.length) + ' @@\n' + body,
      synthesized: true,
      isDir: true,
    };
  }
  const fd = fs.openSync(fileTarget.full, 'r');
  const cap = Math.min(st.size, 128 * 1024);
  const buf = Buffer.alloc(cap);
  const n = fs.readSync(fd, buf, 0, cap, 0);
  fs.closeSync(fd);
  const slice = trimIncompleteUtf8Tail(buf.subarray(0, n));
  if (isBinaryBuffer(slice)) {
    return { diff: 'Binary file (新增或已修改的二进制文件)', synthesized: true, isDir: false };
  }
  const lines = slice.toString('utf8').replace(/\r\n/g, '\n').split('\n');
  return {
    diff: '--- /dev/null\n+++ b/' + fileTarget.rel + '\n@@ -0,0 +1,' + lines.length + ' @@\n' + lines.map((l) => '+' + l).join('\n'),
    synthesized: true,
    isDir: false,
  };
}

function finalizeGitDiffPayload(repoTarget, fileTarget, diffText, synthesized, isDir) {
  let outDiff = String(diffText || '');
  let truncated = false;
  if (Buffer.byteLength(outDiff, 'utf8') > MAX_GIT_DIFF_BYTES) {
    outDiff = trimIncompleteUtf8Tail(Buffer.from(outDiff, 'utf8').subarray(0, MAX_GIT_DIFF_BYTES)).toString('utf8');
    truncated = true;
  }
  return {
    ok: true,
    relPath: fileTarget.rel,
    repoRel: repoTarget.rel,
    fullRelPath: repoTarget.rel ? (repoTarget.rel + '/' + fileTarget.rel) : fileTarget.rel,
    isDir: Boolean(isDir),
    diff: outDiff,
    synthesized: Boolean(synthesized),
    truncated,
  };
}

function resolveGitDiffTargets(rootDir, relPath, repoRel) {
  let effRepoRel = String(repoRel || '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  let effRelPath = String(relPath || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
  const rootResolved = path.resolve(rootDir);
  if (!effRepoRel && effRelPath && !fs.existsSync(path.join(rootResolved, '.git'))) {
    const slash = effRelPath.indexOf('/');
    if (slash > 0) {
      const seg0 = effRelPath.slice(0, slash);
      const rest = effRelPath.slice(slash + 1);
      if (rest && fs.existsSync(path.join(rootResolved, seg0, '.git'))) {
        effRepoRel = seg0;
        effRelPath = rest;
      }
    }
  }
  const repoTarget = resolveSafePath(rootDir, effRepoRel);
  const fileTarget = resolveSafePath(repoTarget.full, effRelPath);
  if (!fileTarget.rel) {
    const err = new Error('缺少文件路径');
    err.statusCode = 400;
    throw err;
  }
  return { repoTarget, fileTarget };
}

function getWorkspaceGitFileDiff(rootDir, relPath, repoRel) {
  const { repoTarget, fileTarget } = resolveGitDiffTargets(rootDir, relPath, repoRel);
  let diffText = runGitSafe(repoTarget.full, ['diff', 'HEAD', '--', fileTarget.rel]);
  if (diffText === null) {
    diffText = runGitSafe(repoTarget.full, ['diff', '--cached', '--', fileTarget.rel]) ||
      runGitSafe(repoTarget.full, ['diff', '--', fileTarget.rel]) || '';
  }
  let synthesized = false;
  let isDir = false;
  if (!diffText.trim()) {
    const syn = buildSynthesizedFileOrDirDiff(fileTarget);
    diffText = syn.diff;
    synthesized = syn.synthesized;
    isDir = syn.isDir;
  }
  return finalizeGitDiffPayload(repoTarget, fileTarget, diffText, synthesized, isDir);
}

async function getWorkspaceGitFileDiffAsync(rootDir, relPath, repoRel) {
  const { repoTarget, fileTarget } = resolveGitDiffTargets(rootDir, relPath, repoRel);
  let diffText = await runGitSafeAsync(repoTarget.full, ['diff', 'HEAD', '--', fileTarget.rel]);
  if (diffText === null) {
    const cached = await runGitSafeAsync(repoTarget.full, ['diff', '--cached', '--', fileTarget.rel]);
    diffText = (cached && cached.trim()) ? cached : (await runGitSafeAsync(repoTarget.full, ['diff', '--', fileTarget.rel]) || '');
  }
  let synthesized = false;
  let isDir = false;
  if (!diffText.trim()) {
    const syn = buildSynthesizedFileOrDirDiff(fileTarget);
    diffText = syn.diff;
    synthesized = syn.synthesized;
    isDir = syn.isDir;
  }
  return finalizeGitDiffPayload(repoTarget, fileTarget, diffText, synthesized, isDir);
}

const fileSearchCache = new Map();
const FILE_SEARCH_CACHE_TTL_MS = 5000;

function collectWorkspaceFileIndex(rootResolved, maxDepth, maxNodes) {
  const now = Date.now();
  const cached = fileSearchCache.get(rootResolved);
  if (cached && (now - cached.ts) < FILE_SEARCH_CACHE_TTL_MS) {
    return cached.entries;
  }
  const entries = [];
  const queue = [{ dir: rootResolved, rel: '', depth: 0 }];
  let scanned = 0;
  while (queue.length > 0 && scanned < maxNodes) {
    const cur = queue.shift();
    let dirents = [];
    try {
      dirents = fs.readdirSync(cur.dir, { withFileTypes: true });
    } catch (e) {
      continue;
    }
    for (let i = 0; i < dirents.length && scanned < maxNodes; i++) {
      const ent = dirents[i];
      const name = ent.name;
      if (!name) continue;
      const low = name.toLowerCase();
      if (DEFAULT_IGNORED_DIRS.has(low)) continue;
      if (name.startsWith('.') && name !== '.gitignore' && name !== '.env.example') continue;
      const isDir = ent.isDirectory();
      const isFile = ent.isFile();
      if (!isDir && !isFile) continue;
      const relPath = cur.rel ? (cur.rel + '/' + name) : name;
      scanned++;
      entries.push({
        relPath,
        name,
        nameLow: low,
        relLow: relPath.toLowerCase(),
        isDir,
        ext: isDir ? '' : path.extname(name).toLowerCase(),
        depth: cur.depth,
      });
      if (isDir && cur.depth + 1 < maxDepth) {
        queue.push({ dir: path.join(cur.dir, name), rel: relPath, depth: cur.depth + 1 });
      }
    }
  }
  fileSearchCache.set(rootResolved, { ts: now, entries });
  return entries;
}

function searchWorkspaceFiles(rootDir, query, opts) {
  const rootResolved = path.resolve(rootDir);
  if (!fs.existsSync(rootResolved) || !fs.statSync(rootResolved).isDirectory()) {
    const err = new Error('工作区目录不存在');
    err.statusCode = 404;
    throw err;
  }
  const o = opts || {};
  const limit = Math.min(50, Math.max(1, parseInt(o.limit, 10) || 20));
  const maxDepth = Math.min(8, Math.max(1, parseInt(o.maxDepth, 10) || 6));
  const maxNodes = Math.min(5000, Math.max(200, parseInt(o.maxNodes, 10) || 2500));
  const q = String(query || '').trim().replace(/\\/g, '/').toLowerCase();
  const entries = collectWorkspaceFileIndex(rootResolved, maxDepth, maxNodes);

  const scored = [];
  for (let i = 0; i < entries.length; i++) {
    const item = entries[i];
    let score = 0;
    if (!q) {
      // 无关键词时优先展示浅层文件与一级目录
      score = (item.isDir ? 20 : 10) + item.depth * 100;
    } else if (item.nameLow === q) {
      score = 10 + item.depth;
    } else if (item.nameLow.startsWith(q)) {
      score = 30 + item.depth;
    } else if (item.nameLow.indexOf(q) >= 0) {
      score = 60 + item.depth;
    } else if (item.relLow.indexOf(q) >= 0) {
      score = 100 + item.depth;
    } else {
      continue;
    }
    scored.push({ item, score });
  }
  scored.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    if (a.item.isDir !== b.item.isDir) return a.item.isDir ? 1 : -1;
    return a.item.relPath.localeCompare(b.item.relPath);
  });
  const matches = scored.slice(0, limit).map(({ item }) => ({
    relPath: item.relPath,
    name: item.name,
    isDir: item.isDir,
    ext: item.ext,
  }));
  return {
    ok: true,
    query: String(query || '').trim(),
    totalIndexed: entries.length,
    matches,
  };
}

module.exports = {
  MAX_EDIT_BYTES,
  PREVIEW_BYTES,
  IMAGE_MIMES,
  VIDEO_MIMES,
  AUDIO_MIMES,
  PDF_MIMES,
  getPreviewMimeByExt,
  resolveSafePath,
  browseHostDirectories,
  listTree,
  searchWorkspaceFiles,
  readWorkspaceFile,
  writeWorkspaceFile,
  createWorkspaceEntry,
  renameWorkspaceEntry,
  trashWorkspaceEntry,
  getWorkspaceGitChanges,
  getWorkspaceGitChangesAsync,
  getWorkspaceGitFileDiff,
  getWorkspaceGitFileDiffAsync,
};
