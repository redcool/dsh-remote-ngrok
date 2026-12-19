'use strict';

/**
 * Windows 隐形桌面子进程包装器（防止 agy.exe / codex.exe / dsh 等 CLI 的孙进程在主桌面闪黑 CMD 窗）
 *
 * 原理：
 * - dsh-proxy 本体留在交互主桌面 WinSta0\Default（「打开目录」等桌面功能不受影响）；
 * - AI CLI Worker 经同目录编译好的 win-hidden-exec.exe 投放到不可见桌面 FT_HiddenWorkers；
 * - 所有 stdin/stdout/stderr 管道 100% 透明继承，且绑定 KILL_ON_JOB_CLOSE Job 对象防僵尸进程。
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_HIDDEN_DESKTOP = 'FT_HiddenWorkers';
const DEFAULT_LAUNCHER_EXE = path.join(__dirname, 'win-hidden-exec.exe');
const SAFE_DESKTOP_RE = /^[A-Za-z0-9_.-]{1,48}$/;

function resolveLauncherPath(opts) {
  if (process.platform !== 'win32') return '';
  const o = opts || {};
  const explicit = String(o.hiddenLauncherPath || process.env.DSH_PROXY_HIDDEN_LAUNCHER || '').trim();
  const candidate = explicit ? path.resolve(explicit) : DEFAULT_LAUNCHER_EXE;
  try {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  } catch (e) {}
  return '';
}

function resolveDesktopName(opts, cfg) {
  const o = opts || {};
  const raw = String(
    o.hiddenDesktopName ||
    process.env.DSH_PROXY_HIDDEN_DESKTOP_NAME ||
    (cfg && cfg.hidden_worker_desktop_name) ||
    DEFAULT_HIDDEN_DESKTOP
  ).trim();
  return SAFE_DESKTOP_RE.test(raw) ? raw : DEFAULT_HIDDEN_DESKTOP;
}

function isHiddenDesktopEnabled(opts, cfg) {
  if (process.platform !== 'win32') return false;
  const o = opts || {};
  if (typeof o.hiddenWorkerDesktop === 'boolean') return o.hiddenWorkerDesktop;
  // 单测注入了 mock spawn/execFile 且未显式开启时，保持直接透传，不改变既有单测断言
  if (o.spawnFn || o.execFileFn || o.codexSpawnFn || o.dshSpawnFn) return false;
  const envVal = String(process.env.DSH_PROXY_HIDDEN_DESKTOP || '').trim().toLowerCase();
  if (envVal === '1' || envVal === 'true' || envVal === 'yes') return true;
  if (envVal === '0' || envVal === 'false' || envVal === 'no') return false;
  if (cfg && typeof cfg.hidden_worker_desktop === 'boolean') {
    return cfg.hidden_worker_desktop;
  }
  return Boolean(resolveLauncherPath(o));
}

function getHiddenDesktopStatus(opts, cfg) {
  const launcherPath = resolveLauncherPath(opts);
  const requested = isHiddenDesktopEnabled(opts, cfg);
  const desktopName = resolveDesktopName(opts, cfg);
  return {
    enabled: Boolean(requested && launcherPath),
    requested,
    launcherReady: Boolean(launcherPath),
    launcherPath: launcherPath || '',
    desktopName,
  };
}

function wrapHiddenDesktopCommand(command, args, opts, cfg) {
  const arr = Array.isArray(args) ? args.slice() : [];
  const status = getHiddenDesktopStatus(opts, cfg);
  if (!status.enabled || !command) {
    return {
      command,
      args: arr,
      wrapped: false,
      desktopName: '',
    };
  }
  return {
    command: status.launcherPath,
    args: [status.desktopName, String(command)].concat(arr),
    wrapped: true,
    desktopName: status.desktopName,
  };
}

module.exports = {
  DEFAULT_HIDDEN_DESKTOP,
  DEFAULT_LAUNCHER_EXE,
  resolveLauncherPath,
  resolveDesktopName,
  isHiddenDesktopEnabled,
  getHiddenDesktopStatus,
  wrapHiddenDesktopCommand,
};
