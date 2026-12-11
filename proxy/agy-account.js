'use strict';
// agy-account.js — 官方 agy CLI 账号信息、实时额度与无浏览器 OAuth 登录服务（决策 #51 · dsh-remote v0.0.6.4 · 零第三方依赖）
// 职责：
//   1. 严格仅调用官方正规 agy CLI 子命令：
//      - agy login --status
//      - agy usage --json（默认 60s 内存缓存 + ?refresh=1 强制刷新）
//      - agy login --no-browser（输出 OAuth URL + stdin 提交授权码，单例防并发 + 5min 自动超时回收 + shutdown() 清理）
//      - agy logout
//   2. 严禁读取底层凭据文件，严禁在日志中输出真实邮箱、授权码或 OAuth Token。

const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

const DEFAULT_CACHE_TTL_MS = 60 * 1000;
const DEFAULT_CMD_TIMEOUT_MS = 15 * 1000;
const DEFAULT_LOGIN_URL_WAIT_MS = 12 * 1000;
const DEFAULT_LOGIN_CODE_WAIT_MS = 20 * 1000;
const DEFAULT_LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

const ANSI_ESCAPE_RE = /\x1b\[[0-9;]*[A-Za-z]/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

function stripAnsi(text) {
  return String(text || '').replace(ANSI_ESCAPE_RE, '');
}

function redactSensitiveText(text) {
  return stripAnsi(text)
    .replace(EMAIL_RE, '<redacted-email>')
    .replace(/(?:code|token|access_token|refresh_token)=[^\s&"']+/gi, '$1=<redacted>')
    .trim();
}

/**
 * 解析 `agy login --status` 输出。
 */
function parseLoginStatusOutput(stdout, stderr, exitCode) {
  const combined = stripAnsi((stdout || '') + '\n' + (stderr || '')).trim();
  const signedMatch = /signed\s+in\s+as\s+([^\s()]+)(?:\s*\(([^)]+)\))?/i.exec(combined);
  if (signedMatch) {
    const email = String(signedMatch[1] || '').replace(/[.,;]+$/, '').trim();
    const provider = String(signedMatch[2] || 'Google OAuth').trim();
    return {
      signedIn: true,
      email,
      provider,
      rawHint: 'signed-in',
    };
  }
  if (/not\s+signed\s+in|not\s+logged\s+in|no\s+account/i.test(combined) || Number(exitCode) !== 0) {
    return {
      signedIn: false,
      email: '',
      provider: '',
      rawHint: 'signed-out',
    };
  }
  return {
    signedIn: Number(exitCode) === 0,
    email: '',
    provider: '',
    rawHint: Number(exitCode) === 0 ? 'signed-in' : 'signed-out',
  };
}

function normalizeUsageBucket(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rawFraction = raw.remaining_fraction != null
    ? Number(raw.remaining_fraction)
    : (raw.remainingFraction != null ? Number(raw.remainingFraction) : NaN);
  const clampedFraction = Number.isFinite(rawFraction)
    ? Math.max(0, Math.min(1, rawFraction))
    : null;
  const percent = clampedFraction != null ? Math.round(clampedFraction * 100) : null;
  const id = String(raw.id || '').trim();
  const name = String(raw.name || '').trim();
  let win = String(raw.window || '').trim().toLowerCase();
  if (!win) {
    if (/weekly|week/i.test(id + ' ' + name)) win = 'weekly';
    else if (/5h|five.?hour|5.?hour/i.test(id + ' ' + name)) win = '5h';
  }
  const resetTime = String(raw.reset_time || raw.resetTime || '').trim();
  const description = String(raw.description || '').trim();
  return {
    id,
    name,
    window: win,
    remainingFraction: clampedFraction,
    percent,
    resetTime,
    description,
  };
}

/**
 * 解析 `agy usage --json` 输出，提取完整分组额度与 Gemini / Claude&GPT 快捷摘要。
 */
function parseUsageJsonOutput(stdout) {
  const clean = stripAnsi(stdout).trim();
  if (!clean) {
    return {
      available: false,
      error: 'usage 命令返回空输出',
      description: '',
      groups: [],
      gemini: { fiveHour: null, weekly: null },
      thirdParty: { fiveHour: null, weekly: null },
    };
  }

  let parsed = null;
  const firstBrace = clean.indexOf('{');
  const lastBrace = clean.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      parsed = JSON.parse(clean.slice(firstBrace, lastBrace + 1));
    } catch (e) {
      return {
        available: false,
        error: '解析 usage JSON 失败：' + e.message,
        description: '',
        groups: [],
        gemini: { fiveHour: null, weekly: null },
        thirdParty: { fiveHour: null, weekly: null },
      };
    }
  }
  if (!parsed || typeof parsed !== 'object') {
    return {
      available: false,
      error: 'usage 输出非合法 JSON 对象',
      description: '',
      groups: [],
      gemini: { fiveHour: null, weekly: null },
      thirdParty: { fiveHour: null, weekly: null },
    };
  }

  const dataNode = (parsed.command && parsed.command.data) || parsed.data || parsed;
  const rawGroups = Array.isArray(dataNode.groups) ? dataNode.groups : [];
  const groups = [];
  for (let i = 0; i < rawGroups.length; i++) {
    const g = rawGroups[i];
    if (!g || typeof g !== 'object') continue;
    const rawBuckets = Array.isArray(g.buckets) ? g.buckets : [];
    const buckets = [];
    for (let j = 0; j < rawBuckets.length; j++) {
      const nb = normalizeUsageBucket(rawBuckets[j]);
      if (nb) buckets.push(nb);
    }
    groups.push({
      name: String(g.name || ('Group ' + (i + 1))).trim(),
      description: String(g.description || '').trim(),
      buckets,
    });
  }

  function extractPair(matcher) {
    const grp = groups.find((g) => matcher.test(g.name));
    if (!grp) return { fiveHour: null, weekly: null };
    const fiveHour = grp.buckets.find((b) => b.window === '5h' || /5h|five.?hour/i.test(b.id + ' ' + b.name)) || null;
    const weekly = grp.buckets.find((b) => b.window === 'weekly' || /week/i.test(b.id + ' ' + b.name)) || null;
    return { fiveHour, weekly };
  }

  return {
    available: groups.length > 0,
    error: groups.length > 0 ? '' : '未返回模型额度分组数据',
    description: String(dataNode.description || '').trim(),
    groups,
    gemini: extractPair(/gemini/i),
    thirdParty: extractPair(/claude|gpt|3p/i),
  };
}

/**
 * 从 `agy login --no-browser` 输出中提取官方 OAuth 登录 URL。
 */
function extractOAuthUrlFromText(text) {
  const clean = stripAnsi(text);
  const googleMatch = /https:\/\/accounts\.google\.com\/[^\s"'<>)\]]+/i.exec(clean);
  if (googleMatch) return googleMatch[0].replace(/[.,;]+$/, '');
  const anyHttps = /https:\/\/[^\s"'<>)\]]+/i.exec(clean);
  if (anyHttps) return anyHttps[0].replace(/[.,;]+$/, '');
  return '';
}

function createAgyAccountService(options) {
  const opts = options || {};
  const agyBin = String(opts.agyBin || 'agy').trim() || 'agy';
  const execFileFn = typeof opts.execFileFn === 'function' ? opts.execFileFn : execFile;
  const spawnFn = typeof opts.spawnFn === 'function' ? opts.spawnFn : spawn;
  const buildEnvFn = typeof opts.buildEnvFn === 'function' ? opts.buildEnvFn : () => Object.assign({}, process.env);
  const nowFn = typeof opts.nowFn === 'function' ? opts.nowFn : () => Date.now();
  const cacheTtlMs = opts.cacheTtlMs != null ? Math.max(0, Number(opts.cacheTtlMs)) : DEFAULT_CACHE_TTL_MS;
  const cmdTimeoutMs = opts.cmdTimeoutMs != null ? Math.max(1000, Number(opts.cmdTimeoutMs)) : DEFAULT_CMD_TIMEOUT_MS;
  const loginUrlWaitMs = opts.loginUrlWaitMs != null ? Math.max(500, Number(opts.loginUrlWaitMs)) : DEFAULT_LOGIN_URL_WAIT_MS;
  const loginCodeWaitMs = opts.loginCodeWaitMs != null ? Math.max(1000, Number(opts.loginCodeWaitMs)) : DEFAULT_LOGIN_CODE_WAIT_MS;
  const loginTimeoutMs = opts.loginTimeoutMs != null ? Math.max(1000, Number(opts.loginTimeoutMs)) : DEFAULT_LOGIN_TIMEOUT_MS;
  const log = typeof opts.log === 'function' ? opts.log : () => {};

  let cachedPayload = null;
  let cachedAt = 0;
  let inflightStatusPromise = null;
  let activeLogin = null; // { id, proc, authUrl, startedAt, expiresAt, timeoutTimer, outputBuf, exited, exitCode }

  function runCliCommand(args, timeoutMs) {
    return new Promise((resolve) => {
      try {
        execFileFn(
          agyBin,
          args,
          {
            env: buildEnvFn(),
            timeout: timeoutMs || cmdTimeoutMs,
            windowsHide: true,
            maxBuffer: 4 * 1024 * 1024,
          },
          (err, stdout, stderr) => {
            const outStr = String(stdout || '');
            const errStr = String(stderr || '');
            if (!err) {
              resolve({ ok: true, exitCode: 0, stdout: outStr, stderr: errStr, errorMessage: '' });
              return;
            }
            const exitCode = typeof err.code === 'number' ? err.code : 1;
            const spawnCode = typeof err.code === 'string' ? err.code : '';
            resolve({
              ok: false,
              exitCode,
              spawnCode,
              killed: Boolean(err.killed),
              stdout: outStr,
              stderr: errStr,
              errorMessage: redactSensitiveText(errStr || err.message || 'CLI 执行失败'),
            });
          }
        );
      } catch (syncErr) {
        resolve({
          ok: false,
          exitCode: 1,
          spawnCode: syncErr && syncErr.code ? String(syncErr.code) : '',
          stdout: '',
          stderr: '',
          errorMessage: redactSensitiveText((syncErr && syncErr.message) || 'CLI 调用异常'),
        });
      }
    });
  }

  function clearCache() {
    cachedPayload = null;
    cachedAt = 0;
  }

  function cleanupActiveLogin(killProc) {
    if (!activeLogin) return false;
    const cur = activeLogin;
    activeLogin = null;
    if (cur.timeoutTimer) {
      clearTimeout(cur.timeoutTimer);
      cur.timeoutTimer = null;
    }
    if (killProc && cur.proc && !cur.exited) {
      try { cur.proc.kill(); } catch (e) {}
    }
    return true;
  }

  async function fetchFreshStatus() {
    const fetchedAt = nowFn();
    const statusRes = await runCliCommand(['login', '--status'], cmdTimeoutMs);
    if (statusRes.spawnCode === 'ENOENT') {
      const payload = {
        ok: true,
        signedIn: false,
        email: '',
        provider: '',
        cliAvailable: false,
        cliError: '未检测到 agy CLI 可执行文件',
        usageAvailable: false,
        usageError: 'agy CLI 不可用',
        description: '',
        groups: [],
        gemini: { fiveHour: null, weekly: null },
        thirdParty: { fiveHour: null, weekly: null },
        fetchedAt,
        cached: false,
        loginInProgress: Boolean(activeLogin && !activeLogin.exited),
      };
      cachedPayload = payload;
      cachedAt = fetchedAt;
      log('[agy-account] status check degraded: agy ENOENT');
      return payload;
    }

    const parsedStatus = parseLoginStatusOutput(statusRes.stdout, statusRes.stderr, statusRes.exitCode);
    let usage = {
      available: false,
      error: parsedStatus.signedIn ? '' : '尚未登录账号',
      description: '',
      groups: [],
      gemini: { fiveHour: null, weekly: null },
      thirdParty: { fiveHour: null, weekly: null },
    };

    if (parsedStatus.signedIn) {
      const usageRes = await runCliCommand(['usage', '--json'], cmdTimeoutMs);
      if (usageRes.ok || usageRes.stdout.trim().includes('{')) {
        usage = parseUsageJsonOutput(usageRes.stdout);
      } else {
        usage = {
          available: false,
          error: usageRes.killed
            ? '获取额度超时，请稍后点击刷新'
            : (usageRes.errorMessage || '获取额度失败'),
          description: '',
          groups: [],
          gemini: { fiveHour: null, weekly: null },
          thirdParty: { fiveHour: null, weekly: null },
        };
      }
    }

    const payload = {
      ok: true,
      signedIn: parsedStatus.signedIn,
      email: parsedStatus.email,
      provider: parsedStatus.provider,
      cliAvailable: true,
      cliError: '',
      usageAvailable: usage.available,
      usageError: usage.error,
      description: usage.description,
      groups: usage.groups,
      gemini: usage.gemini,
      thirdParty: usage.thirdParty,
      fetchedAt,
      cached: false,
      loginInProgress: Boolean(activeLogin && !activeLogin.exited),
    };
    cachedPayload = payload;
    cachedAt = fetchedAt;
    log('[agy-account] status refreshed: signedIn=' + payload.signedIn + ' usageAvailable=' + payload.usageAvailable);
    return payload;
  }

  async function getStatus(params) {
    const refresh = Boolean(params && params.refresh);
    const now = nowFn();
    if (!refresh && cachedPayload && cacheTtlMs > 0 && (now - cachedAt) < cacheTtlMs) {
      return Object.assign({}, cachedPayload, {
        cached: true,
        loginInProgress: Boolean(activeLogin && !activeLogin.exited),
      });
    }
    if (!refresh && inflightStatusPromise) {
      return inflightStatusPromise;
    }
    const p = fetchFreshStatus().finally(() => {
      if (inflightStatusPromise === p) inflightStatusPromise = null;
    });
    inflightStatusPromise = p;
    return p;
  }

  async function startLogin() {
    if (activeLogin && !activeLogin.exited) {
      return {
        ok: false,
        statusCode: 409,
        error: 'login_in_progress',
        message: '已有进行中的登录流程，请完成或先取消后再试',
        loginSessionId: activeLogin.id,
        authUrl: activeLogin.authUrl || '',
        expiresAt: activeLogin.expiresAt,
      };
    }
    cleanupActiveLogin(true);

    const loginSessionId = 'agy_login_' + crypto.randomBytes(6).toString('hex');
    const startedAt = nowFn();
    const expiresAt = startedAt + loginTimeoutMs;

    let proc;
    try {
      proc = spawnFn(agyBin, ['login', '--no-browser'], {
        env: buildEnvFn(),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (spawnErr) {
      return {
        ok: false,
        statusCode: 500,
        error: 'spawn_failed',
        message: '启动 agy login --no-browser 失败：' + redactSensitiveText(spawnErr && spawnErr.message),
      };
    }

    const session = {
      id: loginSessionId,
      proc,
      authUrl: '',
      startedAt,
      expiresAt,
      timeoutTimer: null,
      outputBuf: '',
      exited: false,
      exitCode: null,
      exitWaiters: [],
      urlWaiters: [],
    };
    activeLogin = session;

    function notifyUrlWaiters() {
      if (!session.authUrl) return;
      const list = session.urlWaiters.splice(0);
      for (const fn of list) fn(session.authUrl);
    }

    function notifyExitWaiters() {
      const list = session.exitWaiters.splice(0);
      for (const fn of list) fn({ exitCode: session.exitCode, output: session.outputBuf });
    }

    const onChunk = (chunk) => {
      session.outputBuf += String(chunk || '');
      if (session.outputBuf.length > 32768) {
        session.outputBuf = session.outputBuf.slice(-16384);
      }
      if (!session.authUrl) {
        const found = extractOAuthUrlFromText(session.outputBuf);
        if (found) {
          session.authUrl = found;
          notifyUrlWaiters();
        }
      }
    };

    if (proc.stdout) proc.stdout.on('data', onChunk);
    if (proc.stderr) proc.stderr.on('data', onChunk);

    proc.on('error', (err) => {
      session.outputBuf += '\n' + redactSensitiveText(err && err.message);
      session.exited = true;
      session.exitCode = 1;
      if (activeLogin === session) cleanupActiveLogin(false);
      notifyExitWaiters();
      const list = session.urlWaiters.splice(0);
      for (const fn of list) fn('');
    });

    proc.on('close', (code) => {
      session.exited = true;
      session.exitCode = code == null ? 1 : code;
      if (activeLogin === session) cleanupActiveLogin(false);
      notifyExitWaiters();
      const list = session.urlWaiters.splice(0);
      for (const fn of list) fn(session.authUrl || '');
    });

    session.timeoutTimer = setTimeout(() => {
      if (activeLogin === session) {
        log('[agy-account] login session timed out, terminating child');
        cleanupActiveLogin(true);
      }
    }, loginTimeoutMs);
    if (session.timeoutTimer && typeof session.timeoutTimer.unref === 'function') {
      session.timeoutTimer.unref();
    }

    const authUrl = await new Promise((resolve) => {
      if (session.authUrl) {
        resolve(session.authUrl);
        return;
      }
      if (session.exited) {
        resolve('');
        return;
      }
      const timer = setTimeout(() => resolve(session.authUrl || ''), loginUrlWaitMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
      session.urlWaiters.push((url) => {
        clearTimeout(timer);
        resolve(url || '');
      });
    });

    if (!authUrl) {
      const hint = redactSensitiveText(session.outputBuf).slice(0, 200);
      cleanupActiveLogin(true);
      return {
        ok: false,
        statusCode: 500,
        error: 'oauth_url_not_found',
        message: '未能从 agy login --no-browser 获取登录链接' + (hint ? ('：' + hint) : ''),
      };
    }

    log('[agy-account] started no-browser OAuth login session');
    return {
      ok: true,
      loginSessionId,
      authUrl,
      instructions: '1. 点击下方链接在新标签页完成 Google 账号授权；2. 复制页面返回的授权码粘贴到输入框；3. 点击提交完成登录。',
      expiresAt,
    };
  }

  async function submitLoginCode(params) {
    const p = params || {};
    const loginSessionId = String(p.loginSessionId || '').trim();
    const rawCode = typeof p.code === 'string' ? p.code : '';
    if (/[\r\n\0]/.test(rawCode)) {
      return {
        ok: false,
        statusCode: 400,
        error: 'invalid_code',
        message: '授权码包含非法换行或控制字符，请重新复制粘贴',
      };
    }
    const cleanCode = rawCode.trim();
    if (!cleanCode) {
      return {
        ok: false,
        statusCode: 400,
        error: 'empty_code',
        message: '请输入 Google 页面显示的授权码',
      };
    }

    if (!activeLogin || activeLogin.exited) {
      return {
        ok: false,
        statusCode: 404,
        error: 'no_active_login',
        message: '当前没有进行中的登录会话（可能已超时），请重新点击「登录 / 切换账号」',
      };
    }
    if (loginSessionId && activeLogin.id !== loginSessionId) {
      return {
        ok: false,
        statusCode: 409,
        error: 'login_session_mismatch',
        message: '登录会话编号不匹配，请重新发起登录',
      };
    }

    const session = activeLogin;
    try {
      if (!session.proc || !session.proc.stdin || session.proc.stdin.destroyed) {
        cleanupActiveLogin(true);
        return { ok: false, statusCode: 409, error: 'stdin_closed', message: '登录进程输入流已关闭，请重新发起登录' };
      }
      session.proc.stdin.write(cleanCode + '\n');
      if (typeof session.proc.stdin.end === 'function') {
        session.proc.stdin.end();
      }
    } catch (writeErr) {
      cleanupActiveLogin(true);
      return {
        ok: false,
        statusCode: 500,
        error: 'stdin_write_failed',
        message: '提交授权码失败：' + redactSensitiveText(writeErr && writeErr.message),
      };
    }

    const exitResult = await new Promise((resolve) => {
      if (session.exited) {
        resolve({ exitCode: session.exitCode, output: session.outputBuf, timedOut: false });
        return;
      }
      const timer = setTimeout(() => {
        cleanupActiveLogin(true);
        resolve({ exitCode: 1, output: session.outputBuf, timedOut: true });
      }, loginCodeWaitMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
      session.exitWaiters.push((info) => {
        clearTimeout(timer);
        resolve(Object.assign({}, info, { timedOut: false }));
      });
    });

    if (exitResult.timedOut) {
      return {
        ok: false,
        statusCode: 504,
        error: 'login_code_timeout',
        message: '等待 agy 校验授权码超时，请检查网络或重新登录',
      };
    }
    if (Number(exitResult.exitCode) !== 0) {
      const hint = redactSensitiveText(exitResult.output).slice(-220);
      return {
        ok: false,
        statusCode: 400,
        error: 'login_failed',
        message: '授权码校验失败，请重新发起登录' + (hint ? ('（' + hint + '）') : ''),
      };
    }

    clearCache();
    const freshStatus = await getStatus({ refresh: true });
    log('[agy-account] no-browser OAuth login succeeded');
    return {
      ok: true,
      status: freshStatus,
    };
  }

  function cancelLogin() {
    const canceled = cleanupActiveLogin(true);
    if (canceled) log('[agy-account] login session canceled');
    return { ok: true, canceled };
  }

  async function logout() {
    cleanupActiveLogin(true);
    const res = await runCliCommand(['logout'], cmdTimeoutMs);
    clearCache();
    if (!res.ok && res.spawnCode === 'ENOENT') {
      return { ok: false, statusCode: 500, error: 'cli_not_found', message: '未检测到 agy CLI 可执行文件' };
    }
    const freshStatus = await getStatus({ refresh: true });
    log('[agy-account] logout completed');
    return {
      ok: true,
      logoutExitCode: res.exitCode,
      status: freshStatus,
    };
  }

  function shutdown() {
    cleanupActiveLogin(true);
  }

  return {
    getStatus,
    startLogin,
    submitLoginCode,
    cancelLogin,
    logout,
    clearCache,
    shutdown,
    _internal: {
      hasActiveLogin: () => Boolean(activeLogin && !activeLogin.exited),
    },
  };
}

module.exports = {
  createAgyAccountService,
  parseLoginStatusOutput,
  parseUsageJsonOutput,
  extractOAuthUrlFromText,
  redactSensitiveText,
  DEFAULT_CACHE_TTL_MS,
  DEFAULT_LOGIN_TIMEOUT_MS,
};
