'use strict';

/**
 * atomic-file-store.js — 零依赖跨平台原子文件写引擎（决策 #31）
 *
 * 核心原则：并行读，串行写 + `.tmp` 原子替换（兼容 Windows NTFS 瞬时读占用重试）
 * - 按目标路径分桶的串行写队列（Per-Path Serialized Write Queue）：同路径串行，不同路径并行；
 * - 写入先落同目录临时文件 `<target>.<pid>.<seq>.tmp`，再原子 rename 覆盖目标文件；
 * - Windows 上遇到瞬时读占用（EPERM / EBUSY / EACCES）自动最多 6 次短退避重试（15ms~50ms）；
 * - 异常时仅清理本次自身创建的 `.tmp` 文件，绝不破坏原文件。
 */

const fs = require('fs');
const path = require('path');

const RETRYABLE_WIN_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const DEFAULT_RETRY_DELAYS_MS = [15, 20, 30, 40, 50, 50]; // 最多 6 次退避重试（15ms~50ms）

const pathQueues = new Map();
let tmpSeq = 0;

function normalizePathKey(filePath) {
  const abs = path.resolve(String(filePath || ''));
  return process.platform === 'win32' ? abs.toLowerCase() : abs;
}

function makeTempPath(targetPath) {
  tmpSeq = (tmpSeq + 1) % 1000000000;
  return targetPath + '.' + process.pid + '.' + tmpSeq + '.tmp';
}

function sleepSync(ms) {
  const delay = Math.max(1, Number(ms) || 15);
  try {
    const sab = new SharedArrayBuffer(4);
    Atomics.wait(new Int32Array(sab), 0, 0, delay);
    return;
  } catch (e) {}
  const end = Date.now() + delay;
  while (Date.now() < end) {
    // fallback only when SharedArrayBuffer is unavailable
  }
}

function sleepAsync(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(1, Number(ms) || 15)));
}

function isRetryableRenameError(err) {
  return Boolean(err && err.code && RETRYABLE_WIN_CODES.has(String(err.code).toUpperCase()));
}

function cleanupOwnTmpSync(tmpPath, fsImpl) {
  try {
    if (tmpPath && fsImpl.existsSync(tmpPath)) {
      fsImpl.unlinkSync(tmpPath);
    }
  } catch (e) {}
}

async function cleanupOwnTmpAsync(tmpPath, fsPromisesImpl) {
  try {
    if (tmpPath) await fsPromisesImpl.unlink(tmpPath);
  } catch (e) {}
}

function enqueuePathWrite(filePath, taskFn) {
  const key = normalizePathKey(filePath);
  const prev = pathQueues.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(() => taskFn());
  const tracked = next.catch(() => {}).finally(() => {
    if (pathQueues.get(key) === tracked) {
      pathQueues.delete(key);
    }
  });
  pathQueues.set(key, tracked);
  return next;
}

/**
 * 同步原子写入：先写同目录 .tmp 再 renameSync 替换，Windows EPERM/EBUSY/EACCES 自动退避重试最多 6 次。
 */
function atomicWriteFileSync(filePath, content, opts) {
  const o = opts || {};
  const targetPath = path.resolve(String(filePath));
  const fsImpl = o.fsImpl || fs;
  const delays = Array.isArray(o.retryDelaysMs) && o.retryDelaysMs.length ? o.retryDelaysMs : DEFAULT_RETRY_DELAYS_MS;
  const maxRetries = o.maxRetries != null ? Math.max(0, Number(o.maxRetries)) : delays.length;
  const encoding = o.encoding !== undefined ? o.encoding : (Buffer.isBuffer(content) ? undefined : 'utf8');

  fsImpl.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = makeTempPath(targetPath);
  try {
    if (Buffer.isBuffer(content)) {
      fsImpl.writeFileSync(tmpPath, content);
    } else {
      fsImpl.writeFileSync(tmpPath, String(content), encoding || 'utf8');
    }

    let attempt = 0;
    while (true) {
      try {
        fsImpl.renameSync(tmpPath, targetPath);
        return targetPath;
      } catch (err) {
        if (!isRetryableRenameError(err) || attempt >= maxRetries) {
          throw err;
        }
        const waitMs = delays[Math.min(attempt, delays.length - 1)] || 15;
        attempt++;
        sleepSync(waitMs);
      }
    }
  } catch (err) {
    cleanupOwnTmpSync(tmpPath, fsImpl);
    throw err;
  }
}

/**
 * 异步无队列内核：写同目录 .tmp + rename 替换（含 Windows EPERM/EBUSY/EACCES 最多 6 次退避重试）。
 */
async function atomicWriteFileInner(targetPath, content, opts) {
  const o = opts || {};
  const fsPromisesImpl = o.fsPromisesImpl || fs.promises;
  const delays = Array.isArray(o.retryDelaysMs) && o.retryDelaysMs.length ? o.retryDelaysMs : DEFAULT_RETRY_DELAYS_MS;
  const maxRetries = o.maxRetries != null ? Math.max(0, Number(o.maxRetries)) : delays.length;
  const encoding = o.encoding !== undefined ? o.encoding : (Buffer.isBuffer(content) ? undefined : 'utf8');

  await fsPromisesImpl.mkdir(path.dirname(targetPath), { recursive: true });
  const tmpPath = makeTempPath(targetPath);
  try {
    if (Buffer.isBuffer(content)) {
      await fsPromisesImpl.writeFile(tmpPath, content);
    } else {
      await fsPromisesImpl.writeFile(tmpPath, String(content), encoding || 'utf8');
    }

    let attempt = 0;
    while (true) {
      try {
        await fsPromisesImpl.rename(tmpPath, targetPath);
        return targetPath;
      } catch (err) {
        if (!isRetryableRenameError(err) || attempt >= maxRetries) {
          throw err;
        }
        const waitMs = delays[Math.min(attempt, delays.length - 1)] || 15;
        attempt++;
        await sleepAsync(waitMs);
      }
    }
  } catch (err) {
    await cleanupOwnTmpAsync(tmpPath, fsPromisesImpl);
    throw err;
  }
}

/**
 * 异步串行队列原子写入：同一文件路径严格串行、不同路径可并行。
 */
function atomicWriteFile(filePath, content, opts) {
  const targetPath = path.resolve(String(filePath));
  return enqueuePathWrite(targetPath, () => atomicWriteFileInner(targetPath, content, opts));
}

/**
 * 异步串行队列「读 → 改 → .tmp 原子替换」：根治多线程/多请求并发写同一共享文件丢更新问题。
 * updaterFn(currentText, exists) 返回新字符串/Buffer（返回 undefined 表示跳过写入）。
 */
function atomicUpdateFile(filePath, updaterFn, opts) {
  const o = opts || {};
  const targetPath = path.resolve(String(filePath));
  const fsPromisesImpl = o.fsPromisesImpl || fs.promises;
  const encoding = o.encoding !== undefined ? o.encoding : 'utf8';

  return enqueuePathWrite(targetPath, async () => {
    let current = '';
    let exists = false;
    try {
      current = await fsPromisesImpl.readFile(targetPath, encoding);
      exists = true;
    } catch (err) {
      if (!err || err.code !== 'ENOENT') throw err;
    }
    const nextVal = await updaterFn(current, exists);
    if (nextVal === undefined) {
      return { written: false, path: targetPath, content: current };
    }
    await atomicWriteFileInner(targetPath, nextVal, o);
    return { written: true, path: targetPath, content: nextVal };
  });
}

/**
 * 同步版「读 → 改 → .tmp 原子替换」，适用于同步总线/日志更新路径。
 */
function atomicUpdateFileSync(filePath, updaterFn, opts) {
  const o = opts || {};
  const targetPath = path.resolve(String(filePath));
  const fsImpl = o.fsImpl || fs;
  const encoding = o.encoding !== undefined ? o.encoding : 'utf8';

  let current = '';
  let exists = false;
  try {
    current = fsImpl.readFileSync(targetPath, encoding);
    exists = true;
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }
  const nextVal = updaterFn(current, exists);
  if (nextVal === undefined) {
    return { written: false, path: targetPath, content: current };
  }
  atomicWriteFileSync(targetPath, nextVal, o);
  return { written: true, path: targetPath, content: nextVal };
}

function atomicAppendFileSync(filePath, chunk, opts) {
  const add = String(chunk || '');
  return atomicUpdateFileSync(filePath, (cur) => cur + add, opts);
}

function atomicAppendFile(filePath, chunk, opts) {
  const add = String(chunk || '');
  return atomicUpdateFile(filePath, (cur) => cur + add, opts);
}

function getPendingQueueCount() {
  return pathQueues.size;
}

module.exports = {
  RETRYABLE_WIN_CODES,
  DEFAULT_RETRY_DELAYS_MS,
  normalizePathKey,
  enqueuePathWrite,
  atomicWriteFileSync,
  atomicWriteFile,
  atomicUpdateFile,
  atomicUpdateFileSync,
  atomicAppendFileSync,
  atomicAppendFile,
  getPendingQueueCount,
};
