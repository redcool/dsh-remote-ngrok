'use strict';

const fs = require('fs');
const path = require('path');

const MAX_EDIT_BYTES = 1024 * 1024; // 1 MB
const PREVIEW_BYTES = 64 * 1024;    // 64 KB preview for oversized text files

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
};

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

  if (st.size > MAX_EDIT_BYTES) {
    const fd = fs.openSync(target.full, 'r');
    const buf = Buffer.alloc(Math.min(st.size, PREVIEW_BYTES));
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const slice = buf.subarray(0, n);
    if (isBinaryBuffer(slice)) {
      return Object.assign(base, { kind: 'binary', editable: false });
    }
    return Object.assign(base, {
      kind: 'too_large',
      editable: false,
      content: slice.toString('utf8'),
      previewBytes: n,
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

module.exports = {
  IMAGE_MIMES,
  resolveSafePath,
  browseHostDirectories,
  listTree,
  readWorkspaceFile,
  writeWorkspaceFile,
  createWorkspaceEntry,
  renameWorkspaceEntry,
  trashWorkspaceEntry,
};
