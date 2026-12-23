'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const zlib = require('zlib');
const { spawn, execFile, execFileSync } = require('child_process');
const { URL } = require('url');
const bus = require('./bus');
const fsExplorer = require('./fs-explorer');
const autoDriverMod = require('./auto-driver');
const memoryArchiveMod = require('./memory-archive');
const htmlTemplates = require('./templates/html-templates');
const retryPolicy = require('./retry-policy');
const atomicStore = require('./atomic-file-store');
const dshHeadless = require('./dsh-headless');
const dshWebClientMod = require('./dsh-web-client');
const codexHeadless = require('./codex-headless');
const idleWatcherMod = require('./idle-inbox-watcher');
const flowLoggerMod = require('./flow-logger');
const agyAccountMod = require('./agy-account');
const harnessesMod = require('./harnesses');
const harnessDiscoveryMod = require('./harnesses/discovery');
const openAiCompatMod = require('./harnesses/openai-compat');
const winHiddenSpawn = require('./win-hidden-spawn');
const ttsMod = require('./tts');

const ROOT_DIR = path.resolve(__dirname, '..');
const CONFIG_FILE = path.join(ROOT_DIR, 'config.json');
const SESSIONS_FILE = path.join(__dirname, 'ag_sessions.json');
const READ_STATE_FILE = path.join(__dirname, 'ag_read_state.json');
const SESSION_PROFILES_DIR = path.join(__dirname, 'session-profiles');
const UI_FILE = path.join(__dirname, 'antigravity.html');
const WEB_ASSETS_DIR = path.join(__dirname, 'web');
const AG_WEB_ASSETS = Object.freeze({
  '/ag/assets/antigravity.css': { file: 'antigravity.css', contentType: 'text/css; charset=utf-8' },
  '/ag/assets/client/markdown-utils.js': { file: path.join('client', 'markdown-utils.js'), contentType: 'application/javascript; charset=utf-8' },
  '/ag/assets/client/file-tts.js': { file: path.join('client', 'file-tts.js'), contentType: 'application/javascript; charset=utf-8' },
  '/ag/assets/client/lightbox.js': { file: path.join('client', 'lightbox.js'), contentType: 'application/javascript; charset=utf-8' },
  '/ag/assets/client/account-ui.js': { file: path.join('client', 'account-ui.js'), contentType: 'application/javascript; charset=utf-8' },
  '/ag/assets/antigravity-client.js': { file: 'antigravity-client.js', contentType: 'application/javascript; charset=utf-8' },
  '/ag/assets/hub-client.js': { file: 'hub-client.js', contentType: 'application/javascript; charset=utf-8' },
});

const MAX_TOOL_OUTPUT_CHARS = 8000;
const MAX_MESSAGES_PER_SESSION = 600;
const MAX_PERSISTED_MESSAGES = 200;
const DEFAULT_HISTORY_LIMIT = 400;
const DEFAULT_WINDOW_LIMIT = 30;
const MAX_SESSIONS = 40;
const IDLE_CLOSE_NO_CLIENT_MS = 15 * 60 * 1000;
const IDLE_CLOSE_WITH_CLIENT_MS = 45 * 60 * 1000;
const MODEL_CACHE_TTL_MS = 5 * 60 * 1000;
const SSE_HEARTBEAT_MS = 15 * 1000;

const ALLOWED_MODES = new Set(['auto', 'accept-edits', 'plan', 'bypass']);
const ALLOWED_EFFORTS = new Set(['', 'low', 'medium', 'high', 'xhigh', 'max']);
const DESKTOP_ONLY_UI_TOOLS = new Set(['update_focus', 'update_steps']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const {
  UPLOAD_IMAGE_EXT_BY_MIME,
  MAX_UPLOAD_IMAGE_BYTES,
  COMPRESS_MIN_BYTES,
  truncateStr,
  safeJsonClone,
  formatBytes,
  formatLocalTime,
  readJsonBody,
  negotiateEncoding,
  sendCompressed,
  sendJson,
  sanitizeSessionProfileKey,
  normalizeSessionScrollAnchor,
  normalizeSessionProfile,
  mergeSessionProfilePatch,
  buildCleanAgyEnv,
  buildAgyArgs,
} = require('./ag/http-utils');
const {
  TRUNCATED_PLACEHOLDER_RE,
  parseModelsOutput,
  parseConversationsOutput,
  parsePbtxtTitle,
  parsePbtxtTags,
  extractUserPromptText,
  extractLinesByIndexFromFile,
  lookupFullTranscriptLine,
  collectTruncatedContentLineIndices,
  parseTranscriptJsonl,
  textMatchesKey,
  matchProjectForText,
  sliceSessionMessages,
  buildSearchSnippet,
  countOccurrences,
  searchSessionMessages,
  cleanOutlineSnippet,
  computeSessionContextStats,
  buildSessionOutline,
  formatDurationLabel,
  formatTokenLabel,
  resolveTurnDurationSeconds,
  computeTurnUsage,
  buildSlashCommandReply,
  sanitizePersistedMessages,
} = require('./ag/transcript-utils');
const { createAgHttpHandler } = require('./ag/http-routes');
const { createFederatedStudiosService } = require('./ag/federated-studios');
const { createDriverSlotsManager } = require('./ag/driver-slots');

function createAntigravityAdapter(options) {
  const opts = options || {};
  const configFile = opts.configFile || opts.configPath || CONFIG_FILE;
  const sessionsFile = opts.sessionsFile || SESSIONS_FILE;
  const readStateFile = opts.readStateFile || (opts.sessionsFile ? path.join(path.dirname(opts.sessionsFile), 'ag_read_state.json') : READ_STATE_FILE);
  const sessionProfilesDir = opts.sessionProfilesDir || (opts.sessionsFile ? path.join(path.dirname(opts.sessionsFile), 'session-profiles') : SESSION_PROFILES_DIR);
  const sessionProfileCache = new Map();

  function getSessionProfileKey(s) {
    if (!s || typeof s !== 'object') return '';
    return sanitizeSessionProfileKey(s.conversationId) || sanitizeSessionProfileKey(s.id);
  }

  function getSessionProfileFilePath(safeKey) {
    const k = sanitizeSessionProfileKey(safeKey);
    if (!k) return '';
    return path.join(sessionProfilesDir, k + '.json');
  }

  function readSessionProfileFromDisk(safeKey) {
    const fp = getSessionProfileFilePath(safeKey);
    if (!fp) return null;
    try {
      if (!fs.existsSync(fp)) return null;
      const raw = fs.readFileSync(fp, 'utf8');
      const parsed = JSON.parse(raw);
      return normalizeSessionProfile(parsed, safeKey);
    } catch (e) {
      return null;
    }
  }

  function readSessionProfile(s) {
    const primaryKey = getSessionProfileKey(s);
    if (!primaryKey) return normalizeSessionProfile(null, '');
    if (sessionProfileCache.has(primaryKey)) {
      return sessionProfileCache.get(primaryKey);
    }
    let loaded = opts.disablePersistence ? null : readSessionProfileFromDisk(primaryKey);
    // 若会话刚绑定 conversationId，尝试兼容读取旧 sessionId 下的配置
    if (!loaded && !opts.disablePersistence && s && s.id) {
      const fallbackKey = sanitizeSessionProfileKey(s.id);
      if (fallbackKey && fallbackKey !== primaryKey) {
        const oldProf = readSessionProfileFromDisk(fallbackKey);
        if (oldProf) {
          loaded = normalizeSessionProfile(oldProf, primaryKey);
        }
      }
    }
    const prof = loaded || normalizeSessionProfile(null, primaryKey);
    sessionProfileCache.set(primaryKey, prof);
    return prof;
  }

  function writeSessionProfile(s, patch) {
    const primaryKey = getSessionProfileKey(s);
    if (!primaryKey) return normalizeSessionProfile(null, '');
    const existing = readSessionProfile(s);
    const next = mergeSessionProfilePatch(existing, patch, primaryKey);
    sessionProfileCache.set(primaryKey, next);
    if (!opts.disablePersistence) {
      const fp = getSessionProfileFilePath(primaryKey);
      if (fp) {
        try {
          if (!fs.existsSync(sessionProfilesDir)) fs.mkdirSync(sessionProfilesDir, { recursive: true });
          atomicStore.atomicWriteFile(fp, JSON.stringify(next, null, 2), { encoding: 'utf8' }).catch((err) => {
            log('[ag] writeSessionProfile error (' + primaryKey + '): ' + (err && err.message ? err.message : String(err)));
          });
        } catch (e) {
          log('[ag] writeSessionProfile mkdir/write error: ' + e.message);
        }
      }
    }
    return next;
  }
  const uiFile = opts.uiFile || UI_FILE;
  const desktopDataDir = opts.desktopDataDir || path.join(os.homedir(), '.gemini', 'antigravity');
  const cliDataDir = opts.cliDataDir || path.join(os.homedir(), '.gemini', 'antigravity-cli');
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const spawnFn = opts.spawnFn || spawn;
  const dshSpawnFn = opts.dshSpawnFn || spawnFn;
  const dshWebClient = opts.dshWebClient || dshWebClientMod.createDshWebClient({
    dshTarget: opts.dshTarget,
    dshToken: opts.dshToken,
    dshTokenFile: opts.dshTokenFile,
    dshTokenProvider: opts.dshTokenProvider,
    fetchFn: opts.dshFetchFn,
    waitSliceMs: opts.dshWaitSliceMs,
    log,
  });
  const dshLiveStatusMap = new Map(); // dshSessionId -> { running, updatedAt, cursor, title, blank }
  const dshSsePollers = new Map(); // adapterSessionId -> intervalHandle
  let dshLiveStatusFetchedAt = 0;
  let dshLiveStatusInFlight = null;
  const dshLiveStatusTtlMs = Math.max(300, Number(opts.dshLiveStatusTtlMs) || 1500);
  const dshSsePollIntervalMs = Math.max(400, Number(opts.dshSsePollIntervalMs) || 2000);
  const codexSpawnFn = opts.codexSpawnFn || spawnFn;
  const execFileFn = opts.execFileFn || execFile;

  function isCodexRole(roleId, projObj) {
    if (projObj && (projObj.engine === 'agy' || projObj.engine === 'dsh')) return false;
    if (projObj && (projObj.engine === 'codex' || String(projObj.platform || '').trim().toLowerCase() === 'codex')) return true;
    return false;
  }

  function isDshRole(roleId, projObj) {
    if (projObj && (projObj.engine === 'agy' || projObj.engine === 'codex')) return false;
    if (projObj && (projObj.engine === 'dsh' || String(projObj.platform || '').trim().toLowerCase() === 'dsh')) return true;
    const rid = String(roleId || '').trim();
    if (!rid) return false;
    return /^(?:FeiTuCart|(?:PM_Ops|Dev|Designer|Art|QA)_FeiTuCart)$/i.test(rid);
  }

  function canLaunchCodex() {
    return Boolean(opts.codexSpawnFn || codexHeadless.resolveCodexLaunchSpec(opts));
  }

  function resolveVirtualDshRoleProject(roleId) {
    const rid = String(roleId || '').trim();
    if (!/^FeiTuCart$/i.test(rid)) return null;
    const candidates = [];
    const cfg = loadConfig();
    if (Array.isArray(cfg.workspaces)) {
      for (const w of cfg.workspaces) {
        if (w && w.cwd) candidates.push(w.cwd);
      }
    }
    if (cfg && cfg.default_cwd) candidates.push(cfg.default_cwd);
    const inboxDir = getInboxDir();
    if (inboxDir) {
      candidates.push(path.dirname(path.dirname(inboxDir)));
    }
    for (const root of candidates) {
      if (!root) continue;
      const cartDir = path.join(root, 'FeiTuCart');
      try {
        if (fs.existsSync(cartDir) && fs.statSync(cartDir).isDirectory()) {
          return {
            id: 'FeiTuCart',
            name: '废土狂飙 (DSH)',
            cwd: cartDir,
            engine: 'dsh',
            platform: 'dsh',
          };
        }
      } catch (e) {}
    }
    return null;
  }

  function shouldUseDshWebRpc() {
    if (opts.disableDshWebRpc) return false;
    if (opts.dshWebClient) return true;
    if (opts.dshSpawnFn) return false;
    return Boolean(dshWebClient && dshWebClient.readToken());
  }

  function canLaunchDsh() {
    return Boolean(shouldUseDshWebRpc() || opts.dshSpawnFn || dshHeadless.resolveDshLaunchSpec(opts));
  }

  const experimentMode = Boolean(opts.experimentMode);
  const experimentLabel = String(opts.experimentLabel || (experimentMode ? 'Multi-Harness 实验服' : '')).trim();
  const harnessPrefsFile = opts.harnessPrefsFile || (opts.sessionsFile ? path.join(path.dirname(opts.sessionsFile), 'harness_prefs.json') : '');
  let cachedDefaultHarness = '';

  function getDefaultHarness() {
    if (cachedDefaultHarness) return cachedDefaultHarness;
    if (opts.defaultHarness) {
      return harnessesMod.normalizeHarnessId(opts.defaultHarness, 'agy');
    }
    if (harnessPrefsFile && !opts.disablePersistence) {
      try {
        if (fs.existsSync(harnessPrefsFile)) {
          const parsed = JSON.parse(fs.readFileSync(harnessPrefsFile, 'utf8'));
          if (parsed && parsed.defaultHarness) {
            return harnessesMod.normalizeHarnessId(parsed.defaultHarness, 'agy');
          }
        }
      } catch (e) {}
    }
    const cfg = loadConfig();
    if (cfg && cfg.default_harness) {
      return harnessesMod.normalizeHarnessId(cfg.default_harness, 'agy');
    }
    return 'agy';
  }

  function setDefaultHarness(engineRaw) {
    const next = harnessRegistry ? harnessRegistry.normalizeHarnessId(engineRaw, '') : harnessesMod.normalizeHarnessId(engineRaw, '');
    if (!next) {
      const err = new Error('不支持的 Harness 引擎：' + String(engineRaw || '(空)'));
      err.statusCode = 400;
      throw err;
    }
    cachedDefaultHarness = next;
    if (!opts.disablePersistence) {
      if (harnessPrefsFile) {
        try {
          const dir = path.dirname(harnessPrefsFile);
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
          atomicStore.atomicWriteFileSync(harnessPrefsFile, JSON.stringify({ defaultHarness: next, updatedAt: Date.now() }, null, 2), { encoding: 'utf8' });
        } catch (e) {
          log('[ag] write harnessPrefsFile error: ' + e.message);
        }
      } else {
        try {
          mutateAntigravityConfig((agCfg) => {
            agCfg.default_harness = next;
          });
        } catch (e) {
          log('[ag] persist default_harness to config error: ' + e.message);
        }
      }
    }
    return next;
  }

  let cachedDshModelCatalog = null;
  let cachedDshModelCatalogAt = 0;
  async function getDshModelCatalog(force) {
    if (!shouldUseDshWebRpc() || !dshWebClient || typeof dshWebClient.getModelCatalog !== 'function') {
      return null;
    }
    const now = Date.now();
    if (!force && cachedDshModelCatalog && (now - cachedDshModelCatalogAt) < 60000) {
      return cachedDshModelCatalog;
    }
    try {
      const cat = await dshWebClient.getModelCatalog();
      cachedDshModelCatalog = cat;
      cachedDshModelCatalogAt = now;
      return cat;
    } catch (e) {
      return cachedDshModelCatalog;
    }
  }

  const openAiCompatClient = opts.openAiCompatClient || openAiCompatMod.createOpenAiCompatClient({
    getConfig: () => loadConfig(),
    fetchFn: opts.openAiFetchFn,
    env: opts.openAiEnv,
  });

  const harnessRegistry = harnessesMod.createHarnessRegistry({
    getAgyVersion: () => getAgyVersion(),
    resolveAgyBin: () => resolveAgyBin(),
    hasCustomAgySpawn: Boolean(opts.spawnFn),
    getDefaultAgyModel: () => String((loadConfig().default_model) || ''),
    listAgyModels: (force) => listModels(force),
    shouldUseDshWebRpc,
    canLaunchDsh,
    getDshModelCatalog,
    dshTarget: opts.dshTarget || 'http://127.0.0.1:3080',
    canLaunchCodex,
    resolveCodexHome: () => codexHeadless.resolveCodexHome(opts),
    resolveCodexSpec: () => codexHeadless.resolveCodexLaunchSpec(opts),
    getOpenAiCompatProviders: () => openAiCompatClient.getProviders(),
    listOpenAiCompatModels: (force) => openAiCompatClient.listModels(force),
    customDrivers: opts.customHarnessDrivers,
  });

  let cachedHarnessGroups = null;
  let cachedHarnessGroupsAt = 0;
  function getExternalHarnessGroups(force) {
    if (opts.disableExternalHarnessDiscovery) return [];
    const now = Date.now();
    if (!force && cachedHarnessGroups && (now - cachedHarnessGroupsAt) < 5000) {
      return cachedHarnessGroups;
    }
    try {
      cachedHarnessGroups = harnessDiscoveryMod.discoverExternalHarnessGroups(opts, dshLiveStatusMap);
      cachedHarnessGroupsAt = now;
    } catch (e) {
      log('[ag] discoverExternalHarnessGroups error: ' + (e && e.message));
      if (!cachedHarnessGroups) cachedHarnessGroups = [];
    }
    return cachedHarnessGroups;
  }

  function syncSessionHarnessThread(s) {
    if (!s || typeof s !== 'object') return;
    if (!s.harnessThreads || typeof s.harnessThreads !== 'object') s.harnessThreads = {};
    if (s.engine && s.engine !== 'agy') {
      const eng = harnessRegistry.normalizeHarnessId(s.engine, 'agy');
      if (s.conversationId) s.harnessThreads[eng] = String(s.conversationId);
      return;
    }
    const eng = harnessRegistry.normalizeHarnessId(s.engine, 'agy');
    if (s.conversationId) {
      s.harnessThreads[eng] = String(s.conversationId);
    }
  }
  let cachedHostDesktopName = null;
  function detectWindowsDesktopName() {
    if (process.platform !== 'win32') return 'Default';
    if (cachedHostDesktopName !== null) return cachedHostDesktopName;
    try {
      const psCmd = "Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;using System.Text;public class DskChk{[DllImport(\"user32.dll\")]public static extern IntPtr GetThreadDesktop(uint t);[DllImport(\"kernel32.dll\")]public static extern uint GetCurrentThreadId();[DllImport(\"user32.dll\",CharSet=CharSet.Unicode)]public static extern bool GetUserObjectInformation(IntPtr h,int i,StringBuilder b,int l,out int n);}';$b=New-Object System.Text.StringBuilder 128;$n=0;[void][DskChk]::GetUserObjectInformation([DskChk]::GetThreadDesktop([DskChk]::GetCurrentThreadId()),2,$b,128,[ref]$n);$b.ToString()";
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], {
        encoding: 'utf8',
        timeout: 2500,
        windowsHide: true,
      }).trim();
      cachedHostDesktopName = out || 'Default';
    } catch (e) {
      cachedHostDesktopName = 'Default';
    }
    return cachedHostDesktopName;
  }

  const openDirFn = typeof opts.openDirFn === 'function' ? opts.openDirFn : (dirPath) => {
    const resolved = path.resolve(String(dirPath));
    if (process.platform === 'win32') {
      const desktopName = detectWindowsDesktopName();
      if (desktopName && desktopName.toLowerCase() !== 'default') {
        const startBat = path.join(ROOT_DIR, 'start_remote_all.bat');
        const err = new Error('当前 3200 服务运行在隔离桌面（' + desktopName + '），Windows 无法向主桌面弹窗。请在电脑桌面双击 ' + startBat + ' 重启一次即可恢复！');
        err.statusCode = 409;
        throw err;
      }
      const child = spawnFn('explorer.exe', [resolved], { detached: true, stdio: 'ignore', windowsHide: false });
      if (child && typeof child.unref === 'function') child.unref();
      return true;
    }
    const bin = process.platform === 'darwin' ? 'open' : 'xdg-open';
    const child = spawnFn(bin, [resolved], { detached: true, stdio: 'ignore', windowsHide: false });
    if (child && typeof child.unref === 'function') child.unref();
    return true;
  };

  const sessions = new Map();
  let cachedConfig = null;
  let cachedConfigMtime = -1;
  let cachedModels = null;
  let cachedModelsAt = 0;
  let cachedVersion = null;
  let cachedUiHtml = null;
  let cachedUiMtime = -1;
  let cachedUiBundle = null;
  let cachedCliConvList = null;
  let cachedCliConvListAt = 0;
  let cachedCliConvListInflight = null;
  const CLI_LIST_CACHE_TTL_MS = opts.cliListCacheTtlMs != null ? Number(opts.cliListCacheTtlMs) : 20000;
  let persistTimer = null;
  let persistInFlight = false;
  let persistDirty = false;
  const disableAutoRetry = Boolean(opts.disableAutoRetry);
  const autoRetryMaxRetries = opts.autoRetryMaxRetries != null ? Number(opts.autoRetryMaxRetries) : retryPolicy.DEFAULT_MAX_RETRIES;
  const autoRetryDelaysMs = Array.isArray(opts.autoRetryDelaysMs) && opts.autoRetryDelaysMs.length
    ? opts.autoRetryDelaysMs
    : retryPolicy.DEFAULT_RETRY_DELAYS_MS;

  function isSessionManagedByAutoDriver(sid) {
    if (!sid) return false;
    try {
      const checkSlot = (drv) => {
        if (!drv || typeof drv.getStatus !== 'function') return false;
        const st = drv.getStatus().state;
        if (!st || st.status !== 'RUNNING' || !Array.isArray(st.activeDispatches)) return false;
        return st.activeDispatches.some((d) => d && d.sessionId === sid);
      };
      if (typeof autoDriver !== 'undefined' && checkSlot(autoDriver)) return true;
      if (typeof projectDriverSlots !== 'undefined') {
        for (const drv of projectDriverSlots.values()) {
          if (checkSlot(drv)) return true;
        }
      }
    } catch (e) {}
    return false;
  }

  function ensureRetryState(s) {
    if (!s._retryState) {
      s._retryState = { failures: [], timer: null, nextRetryAt: 0, pendingAttempt: 0 };
    }
    return s._retryState;
  }

  function cancelPendingAutoRetry(s, resetFailures) {
    if (!s || !s._retryState) return false;
    const hadTimer = Boolean(s._retryState.timer);
    if (s._retryState.timer) {
      clearTimeout(s._retryState.timer);
      s._retryState.timer = null;
    }
    s._retryState.nextRetryAt = 0;
    s._retryState.pendingAttempt = 0;
    if (resetFailures) {
      s._retryState.failures = [];
    }
    return hadTimer;
  }

  function maybeScheduleDirectAutoRetry(s, rawErrorText, ctx) {
    if (!s || disableAutoRetry || autoRetryMaxRetries <= 0) return null;
    if (!s._hasUserTurn || s._userCanceled) return null;
    if (isSessionManagedByAutoDriver(s.id)) return null;
    const rs = ensureRetryState(s);
    if (rs.timer) return null;
    const cls = retryPolicy.classifyFailureReason(rawErrorText || s._lastStderr || '', ctx || {});
    const decision = retryPolicy.evaluateRetryDecision(rs.failures, cls, {
      maxRetries: autoRetryMaxRetries,
      delaysMs: autoRetryDelaysMs,
    });
    rs.failures = decision.history;

    if (!decision.shouldRetry) {
      if (decision.giveUpKind === 'SAME_REASON_EXHAUSTED' || decision.giveUpKind === 'MAX_RETRIES_EXHAUSTED' || decision.giveUpKind === 'NON_RETRYABLE') {
        if (decision.giveUpKind !== 'NON_RETRYABLE' || rs.failures.length > 1) {
          const stopMsg = {
            id: 'm_' + crypto.randomBytes(6).toString('hex'),
            role: 'system',
            text: '🛑 ' + decision.summary,
            ts: Date.now(),
          };
          appendMessage(s, stopMsg);
          broadcast(s, 'status', {
            status: s.status,
            processActive: false,
            autoRetry: { pending: false, exhausted: true, giveUpKind: decision.giveUpKind, reasonCode: cls.code },
            message: stopMsg,
            session: serializeSessionSummary(s),
          });
          persistSessions();
        }
      }
      cancelPendingAutoRetry(s, true);
      return decision;
    }

    rs.pendingAttempt = decision.retryAttempt;
    rs.nextRetryAt = Date.now() + decision.delayMs;
    const delaySec = Math.max(1, Math.round(decision.delayMs / 1000));
    const noticeMsg = {
      id: 'm_' + crypto.randomBytes(6).toString('hex'),
      role: 'system',
      text: '⏳ ' + decision.summary + '（等待 ' + delaySec + 's · 点击「停止」或发新消息可取消）',
      ts: Date.now(),
    };
    appendMessage(s, noticeMsg);
    broadcast(s, 'status', {
      status: s.status,
      processActive: false,
      autoRetry: {
        pending: true,
        attempt: decision.retryAttempt,
        maxRetries: decision.maxRetries,
        delayMs: decision.delayMs,
        nextRetryAt: rs.nextRetryAt,
        reasonCode: cls.code,
        reasonLabel: cls.label,
      },
      message: noticeMsg,
      session: serializeSessionSummary(s),
    });
    persistSessions();

    rs.timer = setTimeout(() => {
      rs.timer = null;
      rs.nextRetryAt = 0;
      if (!sessions.has(s.id) || s.status === 'running' || s._userCanceled || isSessionManagedByAutoDriver(s.id)) {
        return;
      }
      const resumePrompt = retryPolicy.buildRetryResumePrompt({
        retryAttempt: decision.retryAttempt,
        maxRetries: decision.maxRetries,
        classification: decision.classification,
        sameReasonCount: decision.sameReasonCount,
      });
      try {
        log('[ag] auto-retry #' + decision.retryAttempt + '/' + decision.maxRetries + ' [' + s.id + '] reason=' + cls.code);
        sendUserMessage(s, resumePrompt, { isAutoRetry: true });
      } catch (retryErr) {
        log('[ag] auto-retry dispatch error [' + s.id + ']: ' + (retryErr && retryErr.message));
      }
    }, decision.delayMs);
    if (rs.timer && typeof rs.timer.unref === 'function') rs.timer.unref();
    return decision;
  }

  function loadConfig() {
    try {
      const st = fs.statSync(configFile);
      if (cachedConfig && st.mtimeMs === cachedConfigMtime) return cachedConfig;
      const raw = fs.readFileSync(configFile, 'utf8');
      const parsed = JSON.parse(raw);
      cachedConfig = (parsed && parsed.antigravity) || {};
      cachedConfigMtime = st.mtimeMs;
      return cachedConfig;
    } catch (e) {
      return cachedConfig || {};
    }
  }

  function mutateAntigravityConfig(mutator) {
    let full = {};
    try {
      if (fs.existsSync(configFile)) {
        full = JSON.parse(fs.readFileSync(configFile, 'utf8')) || {};
      }
    } catch (e) {
      throw new Error('读取 config.json 失败：' + e.message);
    }
    if (!full.antigravity || typeof full.antigravity !== 'object') full.antigravity = {};
    if (!Array.isArray(full.antigravity.projects)) full.antigravity.projects = [];
    const result = mutator(full.antigravity);
    atomicStore.atomicWriteFileSync(configFile, JSON.stringify(full, null, 4), { encoding: 'utf8' });
    cachedConfig = full.antigravity;
    cachedConfigMtime = -1;
    return result;
  }

  function addWorkspaceProject(params) {
    const rawCwd = String((params && params.cwd) || '').trim();
    if (!rawCwd) throw new Error('工作区目录路径不能为空');
    const resolvedCwd = path.resolve(rawCwd);
    const createIfMissing = Boolean(params && params.createIfMissing);
    if (!fs.existsSync(resolvedCwd)) {
      if (createIfMissing) {
        fs.mkdirSync(resolvedCwd, { recursive: true });
      } else {
        throw new Error('目录不存在（可勾选“不存在时自动创建”）：' + resolvedCwd);
      }
    } else if (!fs.statSync(resolvedCwd).isDirectory()) {
      throw new Error('指定路径不是目录：' + resolvedCwd);
    }

    const baseName = path.basename(resolvedCwd) || 'workspace';
    const rawId = String((params && params.id) || '').trim() || baseName;
    const id = rawId.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || ('ws_' + crypto.randomBytes(3).toString('hex'));
    const name = String((params && params.name) || '').trim() || baseName;
    const syncFile = String((params && params.syncFile) || '').trim();
    const aliases = Array.isArray(params && params.aliases)
      ? params.aliases.map((x) => String(x || '').trim()).filter(Boolean)
      : [];

    const entry = { id, name, cwd: resolvedCwd };
    if (aliases.length) entry.aliases = aliases;
    if (syncFile) entry.sync_file = path.resolve(syncFile);

    mutateAntigravityConfig((ag) => {
      if (ag.projects.some((p) => p && String(p.id).toLowerCase() === id.toLowerCase())) {
        const err = new Error('工作区 ID 已存在：' + id);
        err.statusCode = 409;
        throw err;
      }
      // 插入到 openGamePrj 根目录之前，便于快速访问
      const rootIdx = ag.projects.findIndex((p) => p && String(p.id).toLowerCase() === 'opengameprj');
      if (rootIdx >= 0) ag.projects.splice(rootIdx, 0, entry);
      else ag.projects.push(entry);
      if (Array.isArray(ag.workspaces) && ag.workspaces.length > 0) {
        const cwdKey = normalizeCwdKey(resolvedCwd);
        const dupWs = ag.workspaces.some((w) => w && (String(w.id).toLowerCase() === id.toLowerCase() || normalizeCwdKey(w.cwd) === cwdKey));
        if (!dupWs) {
          ag.workspaces.push({ id, name, cwd: resolvedCwd });
        }
      }
    });
    log('[ag] added workspace project: ' + id + ' -> ' + resolvedCwd);
    return getProjects().find((p) => p.id === id) || entry;
  }

  function removeWorkspaceProject(id) {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw new Error('工作区 ID 不能为空');
    let removed = false;
    mutateAntigravityConfig((ag) => {
      const before = ag.projects.length;
      ag.projects = ag.projects.filter((p) => !p || p.id !== cleanId);
      removed = ag.projects.length < before;
    });
    if (!removed) {
      const err = new Error('未找到工作区：' + cleanId);
      err.statusCode = 404;
      throw err;
    }
    log('[ag] removed workspace project: ' + cleanId);
    return true;
  }

  function normalizeCwdKey(dirPath) {
    if (!dirPath) return '';
    const resolved = path.resolve(String(dirPath)).replace(/[\\/]+$/, '');
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }

  function extractWorkspaceCwdFromUris(uris) {
    if (!Array.isArray(uris) || !uris.length) return '';
    for (const raw of uris) {
      let s = String(raw || '').trim();
      if (!s) continue;
      if (/^file:\/\//i.test(s)) {
        try { s = decodeURIComponent(s); } catch (e) {}
        s = s.replace(/^file:\/\/\//i, '').replace(/^file:\/\//i, '');
        if (/^\/[A-Za-z]:/.test(s)) s = s.slice(1);
      }
      if (s) {
        try { return path.resolve(s); } catch (e) { return s; }
      }
    }
    return '';
  }

  function isGhostOrUntitledTitle(rawTitle) {
    const t = String(rawTitle || '').trim();
    if (!t) return true;
    if (t === '(未命名)' || t === '(untitled)' || t.toLowerCase() === 'untitled') return true;
    if (/^Run\s+(powershell|bash|shell|cmd)?\s*command\s*:/i.test(t)) return true;
    return false;
  }

  function isOrphanConversationWithoutDb(convId) {
    const cid = String(convId || '').trim();
    if (!cid || !UUID_RE.test(cid)) return false;
    return !getDbMtimeMs(cliDataDir, cid) && !getDbMtimeMs(desktopDataDir, cid);
  }

  function isSessionInternalGhost(s, metaMap) {
    if (!s) return true;
    if (s.engine && s.engine !== 'agy') return false;
    if (s.status === 'running') return false;
    const cid = String(s.conversationId || '');
    if (cid && metaMap && metaMap[cid]) {
      const me = metaMap[cid];
      if (me.is_internal === true || (me.summary && me.summary.Internal === true)) return true;
    }
    if (cid && isOrphanConversationWithoutDb(cid)) return true;
    if (isGhostOrUntitledTitle(s.title)) return true;
    return false;
  }

  function buildWorkspacesList() {
    const cfg = loadConfig();
    const projects = getProjects();
    const workspaces = [];

    if (Array.isArray(cfg.workspaces) && cfg.workspaces.length > 0) {
      const seenWs = new Set();
      for (const raw of cfg.workspaces) {
        if (!raw || !raw.cwd) continue;
        const resolved = path.resolve(String(raw.cwd));
        const key = normalizeCwdKey(resolved);
        if (!key || seenWs.has(key)) continue;
        seenWs.add(key);
        let exists = false;
        try { exists = fs.existsSync(resolved) && fs.statSync(resolved).isDirectory(); } catch (e) {}
        const dirName = path.basename(resolved) || resolved;
        const wsId = String(raw.id || dirName).trim();
        const wsName = String(raw.name || dirName).trim();
        const exactProj = projects.find((p) => p && normalizeCwdKey(p.cwd) === key && p.id.toLowerCase() === wsId.toLowerCase())
          || projects.find((p) => p && normalizeCwdKey(p.cwd) === key);
        workspaces.push({
          id: wsId,
          name: wsName,
          cwd: resolved,
          cwdKey: key,
          exists,
          defaultProjectId: exactProj ? exactProj.id : wsId,
          roleIds: [],
          isStudioRoot: wsId.toLowerCase() === 'opengameprj',
          isDefault: false,
        });
      }
      // 将全部 projects 角色路由按最长目录前缀归口到最匹配的真实工作区
      for (const p of projects) {
        if (!p || !p.cwd) continue;
        const pKey = normalizeCwdKey(p.cwd);
        let best = null;
        let bestLen = -1;
        for (const ws of workspaces) {
          if (pKey === ws.cwdKey || pKey.startsWith(ws.cwdKey + path.sep)) {
            if (ws.cwdKey.length > bestLen) {
              best = ws;
              bestLen = ws.cwdKey.length;
            }
          }
        }
        if (best && !best.roleIds.includes(p.id)) {
          best.roleIds.push(p.id);
        }
      }
    } else {
      const byKey = new Map();
      const orderedKeys = [];
      for (const p of projects) {
        if (!p || !p.cwd) continue;
        const key = normalizeCwdKey(p.cwd);
        if (!key) continue;
        let grp = byKey.get(key);
        if (!grp) {
          grp = { key, cwd: path.resolve(p.cwd), exists: Boolean(p.exists), entries: [] };
          byKey.set(key, grp);
          orderedKeys.push(key);
        }
        if (p.exists) grp.exists = true;
        grp.entries.push(p);
      }
      for (const key of orderedKeys) {
        const grp = byKey.get(key);
        const rootEntry = grp.entries.find((e) => e.id.toLowerCase() === 'opengameprj');
        const dirName = path.basename(grp.cwd) || grp.cwd;
        let wsId = '';
        let wsName = '';
        let defaultProjectId = '';
        if (rootEntry) {
          wsId = rootEntry.id;
          wsName = dirName || rootEntry.name;
          defaultProjectId = rootEntry.id;
        } else if (grp.entries.length === 1) {
          const only = grp.entries[0];
          wsId = only.id;
          wsName = only.name && only.name !== only.id ? (only.id + ' · ' + only.name) : (only.name || dirName);
          defaultProjectId = only.id;
        } else {
          const primary = grp.entries.find((e) => e.id.toLowerCase() === dirName.toLowerCase()) || grp.entries[0];
          wsId = primary.id;
          wsName = dirName || primary.name;
          defaultProjectId = primary.id;
        }
        workspaces.push({
          id: wsId,
          name: wsName,
          cwd: grp.cwd,
          cwdKey: key,
          exists: grp.exists,
          defaultProjectId,
          roleIds: grp.entries.map((e) => e.id),
          isStudioRoot: Boolean(rootEntry),
          isDefault: false,
        });
      }
    }

    // openGamePrj（工作室根目录）始终优先排在首位，作为开箱即用的第 1 个默认工作区
    workspaces.sort((a, b) => {
      if (a.isStudioRoot && !b.isStudioRoot) return -1;
      if (!a.isStudioRoot && b.isStudioRoot) return 1;
      return 0;
    });

    const configuredDefault = String(cfg.default_workspace_id || '').trim();
    let defaultWorkspaceId = '';
    if (configuredDefault && workspaces.some((w) => w.id === configuredDefault)) {
      defaultWorkspaceId = configuredDefault;
    } else if (workspaces.length > 0) {
      defaultWorkspaceId = workspaces[0].id;
    }
    for (const w of workspaces) {
      w.isDefault = Boolean(defaultWorkspaceId && w.id === defaultWorkspaceId);
    }

    return { workspaces, defaultWorkspaceId };
  }

  function setDefaultWorkspace(wsId) {
    const cleanId = String(wsId || '').trim();
    const { workspaces } = buildWorkspacesList();
    const found = workspaces.find((w) => w.id === cleanId);
    if (!found) {
      const err = new Error('未找到目标工作区：' + cleanId);
      err.statusCode = 404;
      throw err;
    }
    mutateAntigravityConfig((ag) => {
      ag.default_workspace_id = found.id;
    });
    log('[ag] set default workspace: ' + found.id);
    return buildWorkspacesList();
  }

  function removeWorkspaceById(wsId) {
    const cleanId = String(wsId || '').trim();
    const { workspaces } = buildWorkspacesList();
    const found = workspaces.find((w) => w.id === cleanId);
    if (!found) {
      const err = new Error('未找到工作区：' + cleanId);
      err.statusCode = 404;
      throw err;
    }
    if (found.isStudioRoot) {
      const err = new Error('主工作区 ' + found.id + ' 受保护，不可移除');
      err.statusCode = 400;
      throw err;
    }
    mutateAntigravityConfig((ag) => {
      if (Array.isArray(ag.workspaces) && ag.workspaces.length > 0) {
        ag.workspaces = ag.workspaces.filter((w) => !w || (String(w.id) !== found.id && normalizeCwdKey(w.cwd) !== found.cwdKey));
        ag.projects = ag.projects.filter((p) => !p || String(p.id) !== found.id);
      } else {
        ag.projects = ag.projects.filter((p) => !p || normalizeCwdKey(p.cwd) !== found.cwdKey);
      }
      if (ag.default_workspace_id === found.id) {
        delete ag.default_workspace_id;
      }
    });
    log('[ag] removed workspace: ' + found.id + ' (' + found.cwd + ')');
    return buildWorkspacesList();
  }

  function getHiddenConversationSet() {
    const cfg = loadConfig();
    const list = Array.isArray(cfg.hidden_conversations) ? cfg.hidden_conversations : [];
    return new Set(list.map((x) => String(x || '').trim()).filter(Boolean));
  }

  function setConversationHidden(convId, hidden) {
    const cleanId = String(convId || '').trim();
    if (!cleanId) {
      const err = new Error('会话 ID 不能为空');
      err.statusCode = 400;
      throw err;
    }
    const hideFlag = hidden !== false;
    let nextList = [];
    mutateAntigravityConfig((ag) => {
      const cur = Array.isArray(ag.hidden_conversations) ? ag.hidden_conversations.map((x) => String(x || '').trim()).filter(Boolean) : [];
      const set = new Set(cur);
      if (hideFlag) set.add(cleanId);
      else set.delete(cleanId);
      nextList = Array.from(set);
      ag.hidden_conversations = nextList;
    });
    log('[ag] ' + (hideFlag ? 'hidden' : 'unhidden') + ' conversation: ' + cleanId);
    return { conversationId: cleanId, hidden: hideFlag, hiddenConversations: nextList };
  }

  function getSessionFileRoots(s) {
    const roots = [];
    const seen = new Set();
    const pushRoot = (label, dirPath) => {
      if (!dirPath) return;
      const resolved = path.resolve(dirPath);
      const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
      if (seen.has(key)) return;
      try {
        if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) return;
      } catch (e) {
        return;
      }
      seen.add(key);
      roots.push({ index: roots.length, label, path: resolved });
    };
    pushRoot((s.projectName || path.basename(s.cwd)) + '（当前工作区）', s.cwd);
    for (const d of getExtraDirs()) {
      pushRoot(path.basename(d) || d, d);
    }
    return roots;
  }

  function resolveSessionFileRoot(s, rootParam) {
    const roots = getSessionFileRoots(s);
    const idx = Number(rootParam) || 0;
    const picked = roots[idx] || roots[0];
    if (!picked) {
      const err = new Error('当前会话无可用工作区目录');
      err.statusCode = 404;
      throw err;
    }
    return picked;
  }

  function getExtraDirs() {
    const cfg = loadConfig();
    const dirs = Array.isArray(cfg.extra_dirs) ? cfg.extra_dirs : [];
    const out = [];
    for (const d of dirs) {
      if (!d) continue;
      try {
        if (fs.existsSync(d) && fs.statSync(d).isDirectory()) out.push(String(d));
      } catch (e) {}
    }
    return out;
  }

  function resolveAgyBin() {
    const cfg = loadConfig();
    const candidates = [];
    if (process.env.AGY_BIN) candidates.push(process.env.AGY_BIN.trim());
    if (cfg.agy_bin) candidates.push(String(cfg.agy_bin).trim());
    if (process.platform === 'win32') {
      const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
      candidates.push(path.join(localAppData, 'agy', 'bin', 'agy.exe'));
    } else {
      candidates.push(path.join(os.homedir(), '.local', 'bin', 'agy'));
    }
    for (const c of candidates) {
      if (!c) continue;
      try {
        if (fs.existsSync(c)) return c;
      } catch (e) {}
    }
    return process.platform === 'win32' ? 'agy.exe' : 'agy';
  }

  function getProjects() {
    const cfg = loadConfig();
    const list = Array.isArray(cfg.projects) ? cfg.projects : [];
    return list
      .filter((p) => p && p.id && p.cwd)
      .map((p) => {
        let exists = false;
        try {
          exists = fs.existsSync(p.cwd) && fs.statSync(p.cwd).isDirectory();
        } catch (e) {}
        return {
          id: String(p.id),
          name: String(p.name || p.id),
          aliases: Array.isArray(p.aliases) ? p.aliases.map(String) : [],
          cwd: String(p.cwd),
          syncFile: p.sync_file ? String(p.sync_file) : '',
          defaultConversationId: p.default_conversation_id ? String(p.default_conversation_id) : '',
          exists,
        };
      });
  }

  function wrapWorkerCommand(command, args) {
    return winHiddenSpawn.wrapHiddenDesktopCommand(command, args, opts, loadConfig());
  }

  function execAgy(args, timeoutMs) {
    const bin = resolveAgyBin();
    const wrapped = wrapWorkerCommand(bin, args);
    return new Promise((resolve, reject) => {
      execFileFn(
        wrapped.command,
        wrapped.args,
        {
          timeout: timeoutMs || 12000,
          windowsHide: true,
          env: buildCleanAgyEnv(process.env),
          maxBuffer: 2 * 1024 * 1024,
        },
        (err, stdout, stderr) => {
          if (err) {
            err.stdout = stdout;
            err.stderr = stderr;
            return reject(err);
          }
          resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
        }
      );
    });
  }

  async function getAgyVersion() {
    if (cachedVersion) return cachedVersion;
    try {
      const r = await execAgy(['--version'], 6000);
      cachedVersion = (r.stdout || r.stderr || '').trim().split(/\r?\n/)[0] || 'unknown';
      return cachedVersion;
    } catch (e) {
      return '';
    }
  }

  async function listModels(force) {
    if (!force && cachedModels && Date.now() - cachedModelsAt < MODEL_CACHE_TTL_MS) {
      return cachedModels;
    }
    try {
      const r = await execAgy(['models'], 10000);
      cachedModels = parseModelsOutput(r.stdout);
      cachedModelsAt = Date.now();
      return cachedModels;
    } catch (e) {
      log('[ag] agy models failed: ' + (e && e.message));
      return cachedModels || [];
    }
  }

  function getDbMtimeMs(baseDir, convId) {
    let latest = 0;
    for (const suffix of ['.db', '.db-wal']) {
      const p = path.join(baseDir, 'conversations', convId + suffix);
      try {
        const st = fs.statSync(p);
        if (st.mtimeMs > latest) latest = st.mtimeMs;
      } catch (e) {}
    }
    return latest;
  }

  function getTranscriptMtimeMs(baseDir, convId) {
    if (!convId || !UUID_RE.test(convId)) return 0;
    try {
      const tp = getTranscriptPaths(baseDir, convId);
      if (tp && tp.compact && fs.existsSync(tp.compact)) {
        return fs.statSync(tp.compact).mtimeMs || 0;
      }
    } catch (e) {}
    return 0;
  }

  function getDbTotalSize(baseDir, convId) {
    let total = 0;
    for (const suffix of ['.db', '.db-wal', '.db-shm']) {
      const p = path.join(baseDir, 'conversations', convId + suffix);
      try {
        total += fs.statSync(p).size;
      } catch (e) {}
    }
    return total;
  }

  function getTranscriptPaths(baseDir, convId) {
    const dir = path.join(baseDir, 'brain', convId, '.system_generated', 'logs');
    return {
      compact: path.join(dir, 'transcript.jsonl'),
      full: path.join(dir, 'transcript_full.jsonl'),
    };
  }

  function readFirstPromptPreview(baseDir, convId) {
    const tp = getTranscriptPaths(baseDir, convId);
    try {
      if (!fs.existsSync(tp.compact)) return '';
      const fd = fs.openSync(tp.compact, 'r');
      const buf = Buffer.alloc(16384);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      const chunk = buf.slice(0, n).toString('utf8');
      const lines = chunk.split(/\r?\n/);
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const obj = JSON.parse(line);
          if (obj.type === 'USER_INPUT' && obj.source === 'USER_EXPLICIT') {
            return extractUserPromptText(obj.content).replace(/\s+/g, ' ').slice(0, 140);
          }
        } catch (e) {}
      }
    } catch (e) {}
    return '';
  }

  const transcriptParseCache = new Map();
  const TRANSCRIPT_CACHE_MAX = 12;

  function readSingleTranscript(tp, limit) {
    try {
      const lim = limit || DEFAULT_HISTORY_LIMIT;
      const cSt = fs.statSync(tp.compact);
      let fKey = '0:0';
      const hasFull = fs.existsSync(tp.full);
      if (hasFull) {
        try {
          const fSt = fs.statSync(tp.full);
          fKey = Math.floor(fSt.mtimeMs) + ':' + fSt.size;
        } catch (e) {}
      }
      const cacheKey = tp.compact + '|' + Math.floor(cSt.mtimeMs) + ':' + cSt.size + '|' + fKey + '|' + lim;
      if (transcriptParseCache.has(cacheKey)) {
        const hit = transcriptParseCache.get(cacheKey);
        return {
          messages: hit.messages.map((m) => Object.assign({}, m)),
          totalMessages: hit.totalMessages,
          truncatedCount: hit.truncatedCount,
        };
      }
      const compactText = fs.readFileSync(tp.compact, 'utf8');
      let fullLinesMap = null;
      if (hasFull && (compactText.includes('"truncated_fields"') || compactText.includes('<truncated '))) {
        const neededIndices = collectTruncatedContentLineIndices(compactText);
        if (neededIndices.size > 0) {
          fullLinesMap = extractLinesByIndexFromFile(tp.full, neededIndices);
        }
      }
      const parsed = parseTranscriptJsonl(compactText, fullLinesMap, lim);
      if (transcriptParseCache.size >= TRANSCRIPT_CACHE_MAX) {
        transcriptParseCache.delete(transcriptParseCache.keys().next().value);
      }
      transcriptParseCache.set(cacheKey, parsed);
      return {
        messages: parsed.messages.map((m) => Object.assign({}, m)),
        totalMessages: parsed.totalMessages,
        truncatedCount: parsed.truncatedCount,
      };
    } catch (e) {
      return { messages: [], totalMessages: 0, truncatedCount: 0 };
    }
  }

  function loadTranscriptMessages(convId, preferredSource, limit) {
    if (!UUID_RE.test(convId)) return { messages: [], totalMessages: 0, truncatedCount: 0, source: '' };
    const maxMsgs = limit || DEFAULT_HISTORY_LIMIT;
    const cliTp = getTranscriptPaths(cliDataDir, convId);
    const appTp = getTranscriptPaths(desktopDataDir, convId);
    const cliExists = fs.existsSync(cliTp.compact);
    const appExists = fs.existsSync(appTp.compact);

    if (preferredSource === 'app-only') {
      if (!appExists) return { messages: [], totalMessages: 0, truncatedCount: 0, source: '' };
      const parsed = readSingleTranscript(appTp, maxMsgs);
      parsed.source = 'app';
      return parsed;
    }

    if (preferredSource === 'cli-only') {
      if (!cliExists) return { messages: [], totalMessages: 0, truncatedCount: 0, source: '' };
      const parsed = readSingleTranscript(cliTp, maxMsgs);
      parsed.source = 'cli';
      return parsed;
    }

    // 默认合并桌面端与 CLI/移动端两份 transcript，并严格按时间戳 ts 升序排列（允许两端穿插对话）
    if (appExists && cliExists) {
      const appParsed = readSingleTranscript(appTp, 500);
      const cliParsed = readSingleTranscript(cliTp, 500);
      const seen = new Set();
      const merged = [];
      let seq = 0;
      const pushUnique = (list, originTag, originOrder) => {
        for (const m of list) {
          const sig = m.role + '|' + Math.floor((m.ts || 0) / 1000) + '|' + String(m.text || '').slice(0, 80);
          if (seen.has(sig)) continue;
          seen.add(sig);
          merged.push(Object.assign({}, m, {
            id: originTag + '_' + m.id,
            origin: originTag,
            _originOrder: originOrder,
            _seq: seq++,
          }));
        }
      };
      pushUnique(appParsed.messages, 'app', 0);
      pushUnique(cliParsed.messages, 'cli', 1);

      merged.sort((a, b) => {
        const ta = Number(a.ts) || 0;
        const tb = Number(b.ts) || 0;
        if (ta !== tb) return ta - tb;
        if (a._originOrder !== b._originOrder) return a._originOrder - b._originOrder;
        const sa = Number(a.stepIndex) || 0;
        const sb = Number(b.stepIndex) || 0;
        if (sa !== sb) return sa - sb;
        return a._seq - b._seq;
      });

      const cleaned = merged.map((m) => {
        const copy = Object.assign({}, m);
        delete copy._originOrder;
        delete copy._seq;
        return copy;
      });

      const totalMessages = cleaned.length;
      const sliced = totalMessages > maxMsgs ? cleaned.slice(totalMessages - maxMsgs) : cleaned;
      return {
        messages: sliced,
        totalMessages,
        truncatedCount: Math.max(0, totalMessages - sliced.length),
        source: 'merged',
      };
    }

    if (cliExists) {
      const parsed = readSingleTranscript(cliTp, maxMsgs);
      parsed.messages = parsed.messages.map((m) => Object.assign({}, m, { origin: 'cli' }));
      parsed.source = 'cli';
      return parsed;
    }
    if (appExists) {
      const parsed = readSingleTranscript(appTp, maxMsgs);
      parsed.messages = parsed.messages.map((m) => Object.assign({}, m, { origin: 'app' }));
      parsed.source = 'app';
      return parsed;
    }
    return { messages: [], totalMessages: 0, truncatedCount: 0, source: '' };
  }

  function listDesktopConversations(listOpts) {
    const includeInternal = Boolean(listOpts && listOpts.includeInternal);
    const convDir = path.join(desktopDataDir, 'conversations');
    if (!fs.existsSync(convDir)) return [];
    const projects = getProjects();
    const metaMap = readCliMetadataCache();
    const out = [];
    let entries = [];
    try {
      entries = fs.readdirSync(convDir);
    } catch (e) {
      return [];
    }

    for (const name of entries) {
      if (!name.endsWith('.db')) continue;
      const convId = name.slice(0, -3);
      if (!UUID_RE.test(convId)) continue;
      const metaEntry = metaMap[convId] || null;
      const metaSummary = (metaEntry && metaEntry.summary) || {};
      const tp = getTranscriptPaths(desktopDataDir, convId);
      const hasTranscript = fs.existsSync(tp.compact);
      const annFile = path.join(desktopDataDir, 'annotations', convId + '.pbtxt');
      const hasAnnFile = fs.existsSync(annFile);
      let title = '';
      let tags = [];
      try {
        if (hasAnnFile) {
          const annRaw = fs.readFileSync(annFile, 'utf8');
          title = parsePbtxtTitle(annRaw);
          tags = parsePbtxtTags(annRaw);
        }
      } catch (e) {}
      const preview = hasTranscript ? readFirstPromptPreview(desktopDataDir, convId) : '';
      // 跳过无标题且无用户记录的内部/空会话
      if (!title && !preview) continue;
      const resolvedTitle = title || preview.slice(0, 48) || '(未命名)';
      const isInternal = Boolean(
        (metaEntry && metaEntry.is_internal === true) ||
        metaSummary.Internal === true ||
        (!hasAnnFile && isGhostOrUntitledTitle(resolvedTitle))
      );
      if (!includeInternal && isInternal) continue;
      title = resolvedTitle;

      const appMtimeMs = getDbMtimeMs(desktopDataDir, convId);
      const cliMtimeMs = getDbMtimeMs(cliDataDir, convId);
      const importedToCli = cliMtimeMs > 0;
      const desktopNewer = importedToCli && appMtimeMs > cliMtimeMs + 2000;
      const matchedProj = matchProjectForText(title, preview, projects, tags);
      const wsUriCwd = extractWorkspaceCwdFromUris(metaSummary.WorkspaceURIs);
      const totalSize = getDbTotalSize(desktopDataDir, convId);

      out.push({
        id: convId,
        source: 'app',
        title,
        preview,
        tags,
        projectId: matchedProj ? matchedProj.id : '',
        projectName: matchedProj ? matchedProj.name : '',
        cwd: wsUriCwd || (matchedProj ? matchedProj.cwd : ''),
        isInternal,
        size: formatBytes(totalSize),
        modified: formatLocalTime(appMtimeMs || Date.now()),
        modifiedMs: appMtimeMs,
        importedToCli,
        desktopNewer,
        hasTranscript,
      });
    }

    out.sort((a, b) => b.modifiedMs - a.modifiedMs);
    return out;
  }

  function readCliMetadataCache() {
    const cachePath = path.join(cliDataDir, 'cache', 'conversation_metadata.json');
    try {
      if (!fs.existsSync(cachePath)) return {};
      const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      return (parsed && parsed.conversations && typeof parsed.conversations === 'object')
        ? parsed.conversations
        : {};
    } catch (e) {
      return {};
    }
  }

  // 直接扫描 C:\Users\<user>\.gemini\antigravity-cli 下全部顶层会话（conversations + brain + annotations + metadata cache）
  // 零子进程开销，确保 ConversationService / spawn-studio-sessions.mjs 新建的 _QA_ 等会话立即可被 /hub 与 /ag 发现
  function listCliDiskConversations(listOpts) {
    const includeInternal = Boolean(listOpts && listOpts.includeInternal);
    const projects = getProjects();
    const metaMap = readCliMetadataCache();
    const idSet = new Set();

    const scanDir = (dirPath, suffix) => {
      try {
        if (!fs.existsSync(dirPath)) return;
        for (const name of fs.readdirSync(dirPath)) {
          const cid = suffix ? (name.endsWith(suffix) ? name.slice(0, -suffix.length) : '') : name;
          if (cid && UUID_RE.test(cid)) idSet.add(cid);
        }
      } catch (e) {}
    };
    scanDir(path.join(cliDataDir, 'conversations'), '.db');
    scanDir(path.join(cliDataDir, 'annotations'), '.pbtxt');
    scanDir(path.join(cliDataDir, 'brain'), '');
    for (const cid of Object.keys(metaMap)) {
      if (UUID_RE.test(cid)) idSet.add(cid);
    }

    const out = [];
    for (const convId of idSet) {
      const metaEntry = metaMap[convId] || null;
      const summary = (metaEntry && metaEntry.summary) || {};
      const flaggedInternal = Boolean((metaEntry && metaEntry.is_internal === true) || summary.Internal === true);
      if (!includeInternal && flaggedInternal) continue;

      const cliDbMt = getDbMtimeMs(cliDataDir, convId);
      const appDbMt = getDbMtimeMs(desktopDataDir, convId);
      const tp = getTranscriptPaths(cliDataDir, convId);
      const hasTranscript = fs.existsSync(tp.compact);

      // 如果既没有 CLI db 也没有 CLI transcript 且 cache 标记来源是 desktop app，则它属于纯桌面会话，避免在 CLI 列表重复
      if (!cliDbMt && !hasTranscript && summary.AppDataDir === 'antigravity') continue;

      let title = '';
      let hasExplicitTitle = false;
      let hasAnnFile = false;
      let tags = [];
      for (const base of [cliDataDir, desktopDataDir]) {
        const annFile = path.join(base, 'annotations', convId + '.pbtxt');
        try {
          if (fs.existsSync(annFile)) {
            hasAnnFile = true;
            const annRaw = fs.readFileSync(annFile, 'utf8');
            if (!title) {
              title = parsePbtxtTitle(annRaw);
              if (title) hasExplicitTitle = true;
            }
            const parsedTags = parsePbtxtTags(annRaw);
            for (const t of parsedTags) if (!tags.includes(t)) tags.push(t);
          }
        } catch (e) {}
      }
      // 无任何 .db 且无 .pbtxt 的孤儿 brain/ 日志目录（如早期已删测试会话残影），默认跳过
      if (!includeInternal && !cliDbMt && !appDbMt && !hasAnnFile) continue;
      if (!title && typeof summary.Title === 'string' && summary.Title.trim()) {
        title = summary.Title.trim();
        hasExplicitTitle = true;
      }
      if (Array.isArray(summary.Tags)) {
        for (const t of summary.Tags) if (t && !tags.includes(String(t))) tags.push(String(t));
      }

      let preview = '';
      if (typeof summary.Preview === 'string' && summary.Preview.trim()) {
        preview = summary.Preview.replace(/\s+/g, ' ').trim().slice(0, 140);
      } else if (hasTranscript) {
        preview = readFirstPromptPreview(cliDataDir, convId);
      }

      if (!title && !preview && !includeInternal) continue;
      if (!title) title = preview.slice(0, 48) || '(未命名)';
      const isInternal = flaggedInternal || (!hasExplicitTitle && isGhostOrUntitledTitle(title));
      if (!includeInternal && isInternal) continue;

      let modifiedMs = cliDbMt;
      if (!modifiedMs && hasTranscript) {
        try { modifiedMs = fs.statSync(tp.compact).mtimeMs; } catch (e) {}
      }
      if (!modifiedMs && metaEntry && metaEntry.last_modified_time) {
        modifiedMs = Date.parse(metaEntry.last_modified_time) || 0;
      }
      if (!modifiedMs && summary.UpdatedAt) {
        modifiedMs = Date.parse(summary.UpdatedAt) || 0;
      }

      const matchedProj = matchProjectForText(title, preview, projects, tags);
      const wsUriCwd = extractWorkspaceCwdFromUris(summary.WorkspaceURIs);
      const totalSize = getDbTotalSize(cliDataDir, convId);

      out.push({
        id: convId,
        source: 'cli',
        status: 'idle',
        title,
        preview,
        tags,
        projectId: matchedProj ? matchedProj.id : '',
        projectName: matchedProj ? matchedProj.name : '',
        cwd: wsUriCwd || (matchedProj ? matchedProj.cwd : ''),
        isInternal,
        size: formatBytes(totalSize),
        modified: formatLocalTime(modifiedMs || Date.now()),
        modifiedMs: modifiedMs || 0,
        hasTranscript,
        hasDesktopOrigin: appDbMt > 0,
        desktopNewer: appDbMt > 0 && appDbMt > cliDbMt + 2000,
      });
    }

    out.sort((a, b) => b.modifiedMs - a.modifiedMs);
    return out;
  }

  async function listCliConversations(listOpts) {
    const includeInternal = Boolean(listOpts && listOpts.includeInternal);
    const projects = getProjects();
    const metaMap = readCliMetadataCache();
    const diskList = listCliDiskConversations({ includeInternal });
    const byId = new Map();
    for (const item of diskList) byId.set(item.id, item);

    try {
      let cliRows = null;
      if (CLI_LIST_CACHE_TTL_MS > 0 && cachedCliConvList && Date.now() - cachedCliConvListAt < CLI_LIST_CACHE_TTL_MS) {
        cliRows = cachedCliConvList;
      } else {
        if (!cachedCliConvListInflight) {
          cachedCliConvListInflight = execAgy(['conversations', 'list', '--limit', '50'], 10000)
            .then((r) => {
              const parsed = parseConversationsOutput(r.stdout);
              cachedCliConvList = parsed;
              cachedCliConvListAt = Date.now();
              return parsed;
            })
            .finally(() => {
              cachedCliConvListInflight = null;
            });
        }
        cliRows = await cachedCliConvListInflight;
      }
      for (const c of cliRows) {
        const metaEntry = metaMap[c.id] || null;
        const metaSummary = (metaEntry && metaEntry.summary) || {};
        const flaggedInternal = Boolean((metaEntry && metaEntry.is_internal === true) || metaSummary.Internal === true);
        if (!includeInternal && flaggedInternal) continue;
        const existing = byId.get(c.id);
        if (existing) {
          if (c.status) existing.status = c.status;
          if ((!existing.title || existing.title === '(未命名)') && c.title && c.title !== '(untitled)' && c.title !== '(未命名)') {
            existing.title = c.title;
          }
          continue;
        }
        const tp = getTranscriptPaths(cliDataDir, c.id);
        const hasTranscript = fs.existsSync(tp.compact);
        const preview = hasTranscript ? readFirstPromptPreview(cliDataDir, c.id) : '';
        const cleanTitle = (c.title && c.title !== '(untitled)') ? c.title : (preview.slice(0, 48) || '(未命名)');
        const isInternal = flaggedInternal || isGhostOrUntitledTitle(cleanTitle);
        if (!includeInternal && isInternal) continue;
        const matchedProj = matchProjectForText(cleanTitle, preview, projects, []);
        const wsUriCwd = extractWorkspaceCwdFromUris(metaSummary.WorkspaceURIs);
        const appMtimeMs = getDbMtimeMs(desktopDataDir, c.id);
        const cliMtimeMs = getDbMtimeMs(cliDataDir, c.id);
        if (!includeInternal && !cliMtimeMs && !appMtimeMs) continue;
        byId.set(c.id, Object.assign({}, c, {
          source: 'cli',
          title: cleanTitle,
          preview,
          tags: [],
          projectId: matchedProj ? matchedProj.id : '',
          projectName: matchedProj ? matchedProj.name : '',
          cwd: wsUriCwd || (matchedProj ? matchedProj.cwd : ''),
          isInternal,
          modifiedMs: cliMtimeMs || Date.parse(c.modified) || 0,
          hasTranscript,
          hasDesktopOrigin: appMtimeMs > 0,
          desktopNewer: appMtimeMs > 0 && appMtimeMs > cliMtimeMs + 2000,
        }));
      }
    } catch (e) {
      log('[ag] agy conversations list fallback to disk scan: ' + (e && e.message));
    }

    return Array.from(byId.values()).sort((a, b) => (b.modifiedMs || 0) - (a.modifiedMs || 0));
  }

  function findBestConversationForProject(projectId, desktopConvs, cliConvs) {
    if (!projectId) return null;
    const candidates = [];
    for (const c of (desktopConvs || [])) {
      if (c && c.projectId === projectId) candidates.push(c);
    }
    for (const c of (cliConvs || [])) {
      if (c && c.projectId === projectId) {
        if (!candidates.some((x) => x.id === c.id)) candidates.push(c);
      }
    }
    if (!candidates.length) return null;
    // 优先带 ft-role 标签或显式命名，其次按修改时间最新
    candidates.sort((a, b) => {
      const aTagged = Array.isArray(a.tags) && a.tags.some((t) => String(t).toLowerCase() === ('ft-role:' + projectId.toLowerCase())) ? 1 : 0;
      const bTagged = Array.isArray(b.tags) && b.tags.some((t) => String(t).toLowerCase() === ('ft-role:' + projectId.toLowerCase())) ? 1 : 0;
      if (aTagged !== bTagged) return bTagged - aTagged;
      return (b.modifiedMs || 0) - (a.modifiedMs || 0);
    });
    return candidates[0];
  }

  // 只读复制桌面端会话 .db 到 CLI 数据目录（与官方 /resume Import 一致，绝不修改桌面端原文件）
  function importDesktopConversationToCli(convId, forceSync) {
    if (!UUID_RE.test(convId)) {
      throw new Error('无效的会话 ID');
    }
    const srcDb = path.join(desktopDataDir, 'conversations', convId + '.db');
    if (!fs.existsSync(srcDb)) {
      throw new Error('未在桌面端找到会话数据库：' + convId);
    }
    const cliConvDir = path.join(cliDataDir, 'conversations');
    fs.mkdirSync(cliConvDir, { recursive: true });
    const dstDb = path.join(cliConvDir, convId + '.db');
    if (fs.existsSync(dstDb) && !forceSync) {
      return { imported: false, alreadyExists: true };
    }
    // 清理目标旧 WAL/SHM，避免与新复制的 .db 帧不匹配
    for (const suffix of ['-wal', '-shm']) {
      try {
        if (fs.existsSync(dstDb + suffix)) fs.unlinkSync(dstDb + suffix);
      } catch (e) {}
    }
    fs.copyFileSync(srcDb, dstDb);
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(srcDb + suffix)) {
        fs.copyFileSync(srcDb + suffix, dstDb + suffix);
      }
    }
    log('[ag] imported desktop conversation ' + convId + ' to CLI store (forceSync=' + Boolean(forceSync) + ')');
    return { imported: true, alreadyExists: false };
  }

  function getTranscriptFingerprint(convId) {
    if (!convId || !UUID_RE.test(convId)) return '';
    const cliTp = getTranscriptPaths(cliDataDir, convId);
    const appTp = getTranscriptPaths(desktopDataDir, convId);
    const parts = [];
    for (const fp of [cliTp.compact, cliTp.full, appTp.compact, appTp.full]) {
      try {
        const st = fs.statSync(fp);
        parts.push(Math.floor(st.mtimeMs) + ':' + st.size);
      } catch (e) {
        parts.push('0:0');
      }
    }
    return parts.join('|');
  }

  function hydrateSessionFromTranscript(s, preferredSource, preloaded) {
    if (!s.conversationId || !UUID_RE.test(s.conversationId)) return false;
    const loaded = preloaded || loadTranscriptMessages(s.conversationId, preferredSource, DEFAULT_HISTORY_LIMIT);
    if (!loaded.messages.length) return false;
    const msgs = [];
    if (loaded.truncatedCount > 0) {
      msgs.push({
        id: 'hist_trunc_' + Date.now(),
        role: 'system',
        text: '已加载最近 ' + loaded.messages.length + ' 条历史消息（更早 ' + loaded.truncatedCount + ' 条已折叠，模型完整上下文不受影响）',
        ts: loaded.messages[0].ts || Date.now(),
        fromHistory: true,
      });
    }
    for (const m of loaded.messages) msgs.push(m);
    msgs.push({
      id: 'hist_div_' + Date.now(),
      role: 'system',
      text: (loaded.source === 'app'
        ? '以上为 Antigravity 桌面端历史记录'
        : loaded.source === 'merged'
          ? '以上为桌面端 + 远程/CLI 完整合并历史记录'
          : '以上为历史会话记录') + ' · 可直接在下方继续对话',
      ts: Date.now(),
      fromHistory: true,
    });
    s.messages = msgs.slice(-MAX_MESSAGES_PER_SESSION);
    s.historyLoaded = true;
    if (!preferredSource || preferredSource === 'merged') {
      s._transcriptFingerprint = getTranscriptFingerprint(s.conversationId);
    }
    return true;
  }

  function refreshDshLiveStatusMap(force) {
    if (opts.disableDshLiveSync || !shouldUseDshWebRpc()) return Promise.resolve(dshLiveStatusMap);
    const now = Date.now();
    if (!force && dshLiveStatusFetchedAt && (now - dshLiveStatusFetchedAt) < dshLiveStatusTtlMs) {
      return Promise.resolve(dshLiveStatusMap);
    }
    if (dshLiveStatusInFlight) return dshLiveStatusInFlight;
    dshLiveStatusInFlight = (async () => {
      try {
        const items = await dshWebClient.listSessions();
        const tsNow = Date.now();
        dshLiveStatusMap.clear();
        for (const item of items) {
          if (!item || !item.sessionId) continue;
          const vals = item.projections && item.projections.values ? item.projections.values : {};
          dshLiveStatusMap.set(item.sessionId, {
            running: Boolean(item.running),
            updatedAt: Number(item.updatedAt) || 0,
            cursor: (item.projections && typeof item.projections.asOfSeq === 'number') ? item.projections.asOfSeq : -1,
            title: typeof vals.title === 'string' ? vals.title : '',
            blank: Boolean(item.blank),
          });
        }
        // 将外部 DSH Web 的实时运行态同步到内存中无本地驱动句柄的 DSH 会话，确保左侧边栏与会话列表立即可见
        for (const s of sessions.values()) {
          if (!s || s.engine !== 'dsh' || s.proc || !s.conversationId) continue;
          const live = dshLiveStatusMap.get(s.conversationId);
          if (!live) continue;
          if (live.running && s.status !== 'running') {
            s.status = 'running';
          } else if (!live.running && s.status === 'running') {
            s.status = 'idle';
            s.currentAssistantMsg = null;
          }
          if (live.updatedAt && live.updatedAt > (s.lastActivityAt || 0)) {
            s.lastActivityAt = live.updatedAt;
          }
        }
        dshLiveStatusFetchedAt = tsNow;
      } catch (e) {
        // DSH Web 暂不可达时静默降级，不阻塞 /ag/api/conversations
      } finally {
        dshLiveStatusInFlight = null;
      }
      return dshLiveStatusMap;
    })();
    return dshLiveStatusInFlight;
  }

  function syncDshSessionFromWebRpc(s, syncOpts) {
    const so = syncOpts || {};
    if (opts.disableDshLiveSync || !shouldUseDshWebRpc()) return Promise.resolve(false);
    if (!s || s.engine !== 'dsh' || s.proc || !s.conversationId || !dshHeadless.DSH_SESSION_ID_RE.test(s.conversationId)) {
      return Promise.resolve(false);
    }
    if (s._dshSyncPromise) return s._dshSyncPromise;
    s._dshSyncPromise = (async () => {
      try {
        const st = await dshWebClient.getSessionState(s.conversationId);
        if (!st || typeof st !== 'object') return false;
        // 等待期间若 Web AG 自己启动了该会话驱动，让位给本端事件流避免覆盖
        if (s.proc) return false;
        const cursor = typeof st.cursor === 'number' ? st.cursor : -1;
        const running = Boolean(st.running);
        const pendingInput = Array.isArray(st.pendingInput) ? st.pendingInput : [];
        const pendingKey = pendingInput.join(',');
        const wasRunning = s.status === 'running';
        const convChanged = s._dshLoadedConvId !== s.conversationId;
        const cursorChanged = s._dshSyncedCursor !== cursor;
        const statusChanged = running !== wasRunning;
        const pendingChanged = (s._dshPendingKey || '') !== pendingKey;
        const needFetch = Boolean(so.force || convChanged || cursorChanged || statusChanged || pendingChanged || !Array.isArray(s.messages) || s.messages.length === 0);
        if (!needFetch) return false;

        const page = await dshWebClient.getSessionEvents(s.conversationId, DEFAULT_HISTORY_LIMIT);
        if (s.proc) return false;
        const records = Array.isArray(page && page.records) ? page.records : [];
        const syncedMsgs = dshWebClientMod.convertDshEventsToAgMessages(records, {
          running,
          pendingInput,
          maxMessages: DEFAULT_HISTORY_LIMIT,
        });
        const nextStatus = running ? 'running' : 'idle';
        const lastMsg = syncedMsgs.length ? syncedMsgs[syncedMsgs.length - 1] : null;
        s.messages = syncedMsgs;
        s.status = nextStatus;
        s.currentAssistantMsg = (running && lastMsg && lastMsg.role === 'assistant') ? lastMsg : null;
        s._dshSyncedCursor = cursor;
        s._dshLoadedConvId = s.conversationId;
        s._dshPendingKey = pendingKey;
        s._dshHistoryFingerprint = dshHeadless.getDshSessionFingerprint(opts, s.conversationId) || s._dshHistoryFingerprint || '';
        s.historyLoaded = true;
        const newestTs = lastMsg && Number(lastMsg.ts) ? Number(lastMsg.ts) : Date.now();
        s.lastActivityAt = Math.max(s.lastActivityAt || 0, newestTs, running ? Date.now() : 0);
        s.updatedAt = Math.max(s.updatedAt || 0, s.lastActivityAt);
        dshLiveStatusMap.set(s.conversationId, {
          running,
          updatedAt: s.lastActivityAt,
          cursor,
          title: s.title || '',
          blank: syncedMsgs.length === 0,
        });
        persistSessions();
        if (so.broadcast && s.sseClients && s.sseClients.size > 0) {
          const snap = serializeSessionWindow(s, DEFAULT_WINDOW_LIMIT, { compactTools: true });
          broadcast(s, 'snapshot', snap);
          broadcast(s, 'status', {
            status: s.status,
            processActive: false,
            assistantMessage: s.currentAssistantMsg,
            session: serializeSessionSummary(s),
          });
        }
        return true;
      } catch (e) {
        return false;
      } finally {
        s._dshSyncPromise = null;
      }
    })();
    return s._dshSyncPromise;
  }

  function stopDshSsePoller(sOrId) {
    const sid = typeof sOrId === 'string' ? sOrId : (sOrId && sOrId.id);
    if (!sid) return;
    const timer = dshSsePollers.get(sid);
    if (timer) {
      clearInterval(timer);
      dshSsePollers.delete(sid);
    }
  }

  function ensureDshSsePoller(s) {
    if (opts.disableDshLiveSync || !shouldUseDshWebRpc()) return;
    if (!s || s.engine !== 'dsh' || !s.id) return;
    if (dshSsePollers.has(s.id)) return;
    const timer = setInterval(() => {
      if (!sessions.has(s.id) || !s.sseClients || s.sseClients.size === 0) {
        stopDshSsePoller(s.id);
        return;
      }
      if (!s.proc) {
        syncDshSessionFromWebRpc(s, { broadcast: true }).catch(() => {});
      }
    }, dshSsePollIntervalMs);
    if (typeof timer.unref === 'function') timer.unref();
    dshSsePollers.set(s.id, timer);
  }

  function ensureLatestHistoryLoaded(s) {
    if (!s || !s.conversationId) return false;
    if (s.engine === 'dsh' && dshHeadless.DSH_SESSION_ID_RE.test(s.conversationId)) {
      if (s.proc) return false;
      const fp = dshHeadless.getDshSessionFingerprint(opts, s.conversationId);
      const convChanged = s._dshLoadedConvId && s._dshLoadedConvId !== s.conversationId;
      if (!convChanged && fp && s._dshHistoryFingerprint === fp && Array.isArray(s.messages) && s.messages.length > 0) {
        return false;
      }
      const rich = dshHeadless.loadDshSessionHistoryRich(opts, s.conversationId, DEFAULT_HISTORY_LIMIT);
      if (rich.messages.length > 0 || convChanged) {
        s.messages = rich.messages;
        s._dshHistoryFingerprint = rich.fingerprint || fp;
        s._dshLoadedConvId = s.conversationId;
        s.historyLoaded = true;
        if (rich.modifiedMs) {
          s.lastActivityAt = Math.max(s.lastActivityAt || 0, rich.modifiedMs);
          s.updatedAt = Math.max(s.updatedAt || 0, rich.modifiedMs);
        }
        persistSessions();
        return true;
      }
      return false;
    }
    if (!UUID_RE.test(s.conversationId) || s.status === 'running') return false;
    const memMsgsPre = (s.messages || []).filter((m) => m && m.role !== 'system');
    const memTruncCount = memMsgsPre.filter((m) => typeof m.text === 'string' && TRUNCATED_PLACEHOLDER_RE.test(m.text)).length;
    const fp = getTranscriptFingerprint(s.conversationId);
    if (fp && s._transcriptFingerprint === fp && Array.isArray(s.messages) && s.messages.length > 0 && (memTruncCount === 0 || s._truncHealCheckedFp === fp)) {
      return false;
    }
    const loaded = loadTranscriptMessages(s.conversationId, 'merged', DEFAULT_HISTORY_LIMIT);
    s._transcriptFingerprint = fp;
    s._truncHealCheckedFp = fp;
    const diskMsgs = loaded.messages.filter((m) => m.role !== 'system');
    const memMsgs = memMsgsPre;
    const diskTruncCount = diskMsgs.filter((m) => typeof m.text === 'string' && TRUNCATED_PLACEHOLDER_RE.test(m.text)).length;
    // 若磁盘消息更多，或内存消息尚未按时间有序排列（旧版拼接顺序），或存在旧版 16MB 截断残留可由 full 恢复，自动重新水合
    let outOfOrder = false;
    for (let i = 1; i < memMsgs.length; i++) {
      if ((Number(memMsgs[i].ts) || 0) + 1000 < (Number(memMsgs[i - 1].ts) || 0)) {
        outOfOrder = true;
        break;
      }
    }
    const canHealTruncated = memTruncCount > 0 && diskMsgs.length > 0 && diskTruncCount < memTruncCount;
    if (diskMsgs.length > memMsgs.length || (outOfOrder && diskMsgs.length >= memMsgs.length) || canHealTruncated) {
      hydrateSessionFromTranscript(s, 'merged', loaded);
      persistSessions();
      return true;
    }
    return false;
  }

  function buildPersistedSessionsJson() {
    const list = Array.from(sessions.values())
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_SESSIONS)
      .map((s) => {
        const obj = serializeSession(s);
        if (Array.isArray(obj.messages) && obj.messages.length > MAX_PERSISTED_MESSAGES) {
          obj.messages = obj.messages.slice(-MAX_PERSISTED_MESSAGES);
        }
        return obj;
      });
    return JSON.stringify(list);
  }

  function flushPersistAsync() {
    if (opts.disablePersistence || persistInFlight) return;
    persistInFlight = true;
    persistDirty = false;
    let payload = '';
    try {
      payload = buildPersistedSessionsJson();
    } catch (e) {
      persistInFlight = false;
      log('[ag] persistSessions serialize error: ' + e.message);
      return;
    }
    atomicStore.atomicWriteFile(sessionsFile, payload, { encoding: 'utf8' })
      .catch((e) => {
        log('[ag] persistSessions error: ' + (e && e.message));
      })
      .finally(() => {
        persistInFlight = false;
        if (persistDirty) {
          persistDirty = false;
          flushPersistAsync();
        }
      });
  }

  function persistSessions(immediate) {
    if (opts.disablePersistence) return;
    if (immediate) {
      if (persistTimer) {
        clearTimeout(persistTimer);
        persistTimer = null;
      }
      persistDirty = false;
      try {
        atomicStore.atomicWriteFileSync(sessionsFile, buildPersistedSessionsJson(), { encoding: 'utf8' });
      } catch (e) {
        log('[ag] persistSessions error: ' + e.message);
      }
      return;
    }
    persistDirty = true;
    if (persistTimer) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      flushPersistAsync();
    }, 250);
    if (persistTimer && typeof persistTimer.unref === 'function') persistTimer.unref();
  }

  const MAX_READ_STATE_KEYS = 500;
  let readState = {
    version: 1,
    baselineTs: Number(opts.initialReadBaselineTs) > 0 ? Number(opts.initialReadBaselineTs) : Date.now(),
    readAckTs: {},
    warnAckTs: {},
  };
  let readStateTimer = null;
  let readStateDirty = false;
  let readStateInFlight = false;

  function pruneAckMap(mapObj) {
    const entries = Object.entries(mapObj || {}).filter((e) => e[0] && Number(e[1]) > 0);
    if (entries.length <= MAX_READ_STATE_KEYS) return Object.fromEntries(entries.map((e) => [e[0], Number(e[1])]));
    entries.sort((a, b) => Number(b[1]) - Number(a[1]));
    return Object.fromEntries(entries.slice(0, MAX_READ_STATE_KEYS).map((e) => [e[0], Number(e[1])]));
  }

  function buildReadStateJson() {
    return JSON.stringify({
      version: 1,
      baselineTs: Number(readState.baselineTs) || Date.now(),
      readAckTs: pruneAckMap(readState.readAckTs),
      warnAckTs: pruneAckMap(readState.warnAckTs),
    });
  }

  function flushReadStateAsync() {
    if (opts.disablePersistence || readStateInFlight) return;
    readStateInFlight = true;
    readStateDirty = false;
    let payload = '';
    try {
      payload = buildReadStateJson();
    } catch (e) {
      readStateInFlight = false;
      return;
    }
    atomicStore.atomicWriteFile(readStateFile, payload, { encoding: 'utf8' })
      .catch((e) => {
        log('[ag] persistReadState error: ' + (e && e.message));
      })
      .finally(() => {
        readStateInFlight = false;
        if (readStateDirty) {
          readStateDirty = false;
          flushReadStateAsync();
        }
      });
  }

  function persistReadState(immediate) {
    if (opts.disablePersistence) return;
    if (immediate) {
      if (readStateTimer) {
        clearTimeout(readStateTimer);
        readStateTimer = null;
      }
      readStateDirty = false;
      try {
        atomicStore.atomicWriteFileSync(readStateFile, buildReadStateJson(), { encoding: 'utf8' });
      } catch (e) {
        log('[ag] persistReadState sync error: ' + e.message);
      }
      return;
    }
    readStateDirty = true;
    if (readStateTimer) return;
    readStateTimer = setTimeout(() => {
      readStateTimer = null;
      flushReadStateAsync();
    }, 250);
    if (readStateTimer && typeof readStateTimer.unref === 'function') readStateTimer.unref();
  }

  function loadReadState() {
    if (opts.disablePersistence) return;
    try {
      if (fs.existsSync(readStateFile)) {
        const parsed = JSON.parse(fs.readFileSync(readStateFile, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          readState = {
            version: 1,
            baselineTs: Number(parsed.baselineTs) > 0 ? Number(parsed.baselineTs) : Date.now(),
            readAckTs: parsed.readAckTs && typeof parsed.readAckTs === 'object' ? pruneAckMap(parsed.readAckTs) : {},
            warnAckTs: parsed.warnAckTs && typeof parsed.warnAckTs === 'object' ? pruneAckMap(parsed.warnAckTs) : {},
          };
          return;
        }
      }
      // 首次启用已读水位时将当前时刻固化为基线，避免把历史旧会话全部瞬间点亮成绿点
      readState.baselineTs = Number(opts.initialReadBaselineTs) > 0 ? Number(opts.initialReadBaselineTs) : Date.now();
      persistReadState(true);
    } catch (e) {
      log('[ag] loadReadState error: ' + e.message);
    }
  }

  function getReadStatePayload() {
    return {
      baselineTs: Number(readState.baselineTs) || 0,
      readAckTs: Object.assign({}, readState.readAckTs),
      warnAckTs: Object.assign({}, readState.warnAckTs),
    };
  }

  function acknowledgeConversationRead(keysInput, tsInput, ackWarn) {
    const rawKeys = Array.isArray(keysInput) ? keysInput : (keysInput ? [keysInput] : []);
    const cleanKeys = [];
    for (const rawKey of rawKeys) {
      const k = String(rawKey || '').trim();
      if (k && k.length <= 160 && !cleanKeys.includes(k)) cleanKeys.push(k);
    }
    if (cleanKeys.length === 0) return getReadStatePayload();
    const ackTs = Number(tsInput) > 0 ? Math.floor(Number(tsInput)) : Date.now();
    const shouldAckWarn = ackWarn !== false;
    let changed = false;
    for (const k of cleanKeys) {
      const prevRead = Number(readState.readAckTs[k]) || 0;
      if (ackTs > prevRead) {
        readState.readAckTs[k] = ackTs;
        changed = true;
      }
      if (shouldAckWarn) {
        const prevWarn = Number(readState.warnAckTs[k]) || 0;
        if (ackTs > prevWarn) {
          readState.warnAckTs[k] = ackTs;
          changed = true;
        }
      }
    }
    if (changed) {
      readState.readAckTs = pruneAckMap(readState.readAckTs);
      readState.warnAckTs = pruneAckMap(readState.warnAckTs);
      persistReadState(false);
    }
    return getReadStatePayload();
  }

  function loadPersistedSessions() {
    if (opts.disablePersistence) return;
    try {
      if (!fs.existsSync(sessionsFile)) return;
      const raw = fs.readFileSync(sessionsFile, 'utf8');
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return;
      const metaMap = readCliMetadataCache();
      let skippedInternal = 0;
      for (const item of arr) {
        if (!item || !item.id || !item.cwd) continue;
        if (isSessionInternalGhost(item, metaMap)) {
          skippedInternal++;
          continue;
        }
        const s = {
          id: String(item.id),
          projectId: String(item.projectId || ''),
          projectName: String(item.projectName || item.projectId || ''),
          cwd: String(item.cwd),
          conversationId: String(item.conversationId || ''),
          engine: harnessRegistry.normalizeHarnessId(item.engine, isDshRole(item.projectId, null) ? 'dsh' : 'agy'),
          harnessThreads: (item.harnessThreads && typeof item.harnessThreads === 'object') ? Object.assign({}, item.harnessThreads) : {},
          originSource: String(item.originSource || 'cli'),
          title: String(item.title || '新对话'),
          model: String(item.model || ''),
          effort: String(item.effort || ''),
          mode: ALLOWED_MODES.has(item.mode) ? item.mode : 'auto',
          status: 'idle',
          processActive: false,
          createdAt: Number(item.createdAt) || Date.now(),
          updatedAt: Number(item.updatedAt) || Date.now(),
          lastActivityAt: Number(item.updatedAt) || Date.now(),
          lastCompletedTurnTs: Number(item.lastCompletedTurnTs) || 0,
          usage: item.usage || null,
          numTurns: Number(item.numTurns) || 0,
          permissionMode: item.permissionMode || '',
          historyLoaded: Boolean(item.historyLoaded) || (Array.isArray(item.messages) && item.messages.some((m) => m && m.role !== 'system')),
          cliEnvHintSent: Boolean(item.cliEnvHintSent),
          messages: sanitizePersistedMessages(Array.isArray(item.messages) ? item.messages.slice(-MAX_MESSAGES_PER_SESSION) : []),
          pendingQueue: normalizePendingQueue(item.pendingQueue),
          _queuePaused: Array.isArray(item.pendingQueue) && item.pendingQueue.length > 0,
          _queueDrainPending: false,
          sseClients: new Set(),
          proc: null,
          stdoutBuf: '',
          currentAssistantMsg: null,
        };
        sessions.set(s.id, s);
      }
      if (skippedInternal > 0) {
        log('[ag] purged ' + skippedInternal + ' internal/orphan ghost sessions on startup');
        persistSessions(true);
      }
      log('[ag] restored ' + sessions.size + ' adapter sessions');
    } catch (e) {
      log('[ag] loadPersistedSessions error: ' + e.message);
    }
  }

  function getSyncFileForSession(s) {
    const projects = getProjects();
    const proj = projects.find((p) => p.id === s.projectId) || projects.find((p) => p.cwd === s.cwd);
    return proj && proj.syncFile ? proj.syncFile : '';
  }

  function formatSyncDocDisplayPath(syncFile) {
    if (!syncFile) return '';
    const norm = String(syncFile).replace(/\\/g, '/');
    const idx = norm.indexOf('SimpleFileBrain/');
    return idx >= 0 ? norm.slice(idx) : path.basename(syncFile);
  }

  function buildDesktopResumePrompt(syncFile) {
    const rel = formatSyncDocDisplayPath(syncFile);
    return '请先读取 `' + rel + '` 末尾最新的「移动端远程交接记录」，对齐手机端刚完成的进展、改动与结论后再继续工作。';
  }

  function buildHandoffMarkdown(s, note) {
    const nowStr = formatLocalTime(Date.now());
    const recentWeb = s.messages.filter((m) => !m.fromHistory && (m.role === 'user' || m.role === 'assistant'));
    const picks = (recentWeb.length > 0 ? recentWeb : s.messages.filter((m) => m.role === 'user' || m.role === 'assistant')).slice(-10);
    const lines = [
      '## 移动端远程交接记录（' + nowStr + '）',
      '',
      '- **来源会话**：' + (s.title || s.projectName) + (s.conversationId ? ('（`conversation_id`: `' + s.conversationId.slice(0, 8) + '`）') : ''),
    ];
    if (note && String(note).trim()) {
      lines.push('- **交接备注**：' + String(note).trim());
    }
    if (picks.length === 0) {
      lines.push('- **对话要点**：（当前会话暂无可摘录对话，仅记录交接标记）');
    } else {
      lines.push('- **近期对话摘录**：');
      for (const m of picks) {
        const who = m.role === 'user' ? '人类指令' : 'Agent 回复';
        const snippet = String(m.text || '').replace(/\r\n/g, '\n').trim();
        if (!snippet) continue;
        const compact = snippet.length > 800 ? (snippet.slice(0, 800) + '…') : snippet;
        const indented = compact.split('\n').map((l, i) => (i === 0 ? l : '    ' + l)).join('\n');
        lines.push('  - **' + who + '**：' + indented);
      }
    }
    return lines.join('\n') + '\n';
  }

  function serializeSessionSummary(s) {
    let hasDesktopOrigin = false;
    let desktopNewer = false;
    if (s.conversationId && UUID_RE.test(s.conversationId)) {
      const appMt = getDbMtimeMs(desktopDataDir, s.conversationId);
      const cliMt = getDbMtimeMs(cliDataDir, s.conversationId);
      hasDesktopOrigin = appMt > 0;
      desktopNewer = hasDesktopOrigin && appMt > cliMt + 2000;
    }
    const syncFile = getSyncFileForSession(s);
    let lastAssistant = null;
    if (Array.isArray(s.messages)) {
      for (let i = s.messages.length - 1; i >= 0; i--) {
        if (s.messages[i] && s.messages[i].role === 'assistant') {
          lastAssistant = s.messages[i];
          break;
        }
      }
    }
    const lastTurnStatus = lastAssistant ? String(lastAssistant.status || '') : '';
    const lastTurnError = (lastAssistant && lastAssistant.error) ? String(lastAssistant.error).slice(0, 140) : '';
    const lastTurnTs = lastAssistant
      ? Math.max(Number(lastAssistant.completedTs) || 0, Number(lastAssistant.ts) || 0)
      : 0;
    const cliTranscriptMt = (s.conversationId && UUID_RE.test(s.conversationId))
      ? getTranscriptMtimeMs(cliDataDir, s.conversationId)
      : 0;
    const lastActivityTs = Math.max(lastTurnTs, cliTranscriptMt, Number(s.lastCompletedTurnTs) || 0);
    const hasError = Boolean(
      s.status !== 'running' &&
      (s.status === 'error' ||
        Boolean(lastTurnError) ||
        lastTurnStatus === 'ERROR' ||
        lastTurnStatus === 'INTERRUPTED' ||
        lastTurnStatus === 'CANCELED')
    );
    return {
      id: s.id,
      projectId: s.projectId,
      projectName: s.projectName,
      cwd: s.cwd,
      syncFile,
      syncFileName: syncFile ? path.basename(syncFile) : '',
      conversationId: s.conversationId,
      engine: s.engine || 'agy',
      harnessThreads: (s.harnessThreads && typeof s.harnessThreads === 'object') ? Object.assign({}, s.harnessThreads) : {},
      originSource: s.originSource || 'cli',
      hasDesktopOrigin,
      desktopNewer,
      title: s.title,
      model: s.model,
      effort: s.effort,
      mode: s.mode,
      permissionMode: s.permissionMode,
      status: s.status,
      hasError,
      lastTurnStatus,
      lastTurnError,
      lastTurnTs,
      lastCompletedTurnTs: Number(s.lastCompletedTurnTs) || 0,
      lastActivityTs,
      processActive: s.processActive,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      usage: s.usage,
      numTurns: s.numTurns,
      messageCount: s.messages.length,
      pendingQueueCount: Array.isArray(s.pendingQueue) ? s.pendingQueue.length : 0,
      queuePaused: Boolean(s._queuePaused),
      dshWaitingApproval: s._dshWaitingApproval && s._dshWaitingApproval.active ? Object.assign({}, s._dshWaitingApproval) : null,
    };
  }

  function extractStepProgressFromTools(tools) {
    if (!Array.isArray(tools) || !tools.length) return null;
    for (let i = tools.length - 1; i >= 0; i--) {
      const t = tools[i];
      if (!t || typeof t !== 'object') continue;
      const name = String(t.name || '').toLowerCase();
      if (name !== 'update_steps' && !name.endsWith(':update_steps')) continue;
      let argsObj = t.parameters !== undefined && t.parameters !== null ? t.parameters : t.args;
      if (typeof argsObj === 'string') {
        try { argsObj = JSON.parse(argsObj); } catch (e) { argsObj = null; }
      }
      const stepsRaw = argsObj && Array.isArray(argsObj.steps) ? argsObj.steps : null;
      if (!stepsRaw || !stepsRaw.length) continue;
      const steps = [];
      let done = 0;
      let currentTitle = '';
      for (let k = 0; k < Math.min(12, stepsRaw.length); k++) {
        const st = stepsRaw[k];
        if (!st || typeof st !== 'object') continue;
        const status = String(st.status || 'pending');
        const title = String(st.title || '').trim().slice(0, 60);
        if (!title) continue;
        if (status === 'done' || status === 'skipped') done += 1;
        if (status === 'in_progress' && !currentTitle) currentTitle = title;
        steps.push({ title, status });
      }
      if (!steps.length) continue;
      return { done, total: steps.length, currentTitle, steps };
    }
    return null;
  }

  function summarizeToolsForWire(tools) {
    if (!Array.isArray(tools) || tools.length === 0) return null;
    let runningName = '';
    let permBlocked = false;
    for (let i = 0; i < tools.length; i++) {
      const t = tools[i];
      if (!t || typeof t !== 'object') continue;
      const st = String(t.state || '').toUpperCase();
      if (st && st !== 'DONE' && st !== 'INTERRUPTED' && st !== 'CANCELED' && !t.error) {
        runningName = String(t.name || '');
      }
      if (!permBlocked && t.error) {
        const errText = typeof t.error === 'string' ? t.error : JSON.stringify(t.error);
        if (errText && errText.indexOf('permission check failed') >= 0) permBlocked = true;
      }
    }
    const stepProgress = extractStepProgressFromTools(tools);
    const out = {
      count: tools.length,
      runningName,
      permBlocked,
    };
    if (stepProgress) out.stepProgress = stepProgress;
    return out;
  }

  function compactMessageForWire(m) {
    if (!m || typeof m !== 'object' || m.role !== 'assistant') return m;
    const summary = m.toolSummary || summarizeToolsForWire(m.tools);
    const out = Object.assign({}, m, { tools: [] });
    if (summary) out.toolSummary = summary;
    return out;
  }

  const MAX_PENDING_QUEUE = 20;

  function normalizePendingQueue(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    const now = Date.now();
    for (let i = 0; i < raw.length && out.length < MAX_PENDING_QUEUE; i++) {
      const it = raw[i];
      if (!it || typeof it !== 'object') continue;
      const content = String(it.content || '').trim();
      if (!content) continue;
      out.push({
        id: String(it.id || ('q_' + crypto.randomBytes(6).toString('hex'))),
        content,
        createdAt: Number(it.createdAt) || now,
        updatedAt: Number(it.updatedAt) || Number(it.createdAt) || now,
        editing: false,
      });
    }
    return out;
  }

  function serializePendingQueue(s) {
    if (!s || !Array.isArray(s.pendingQueue)) return [];
    return s.pendingQueue.map((it) => ({
      id: it.id,
      content: it.content,
      createdAt: it.createdAt,
      updatedAt: it.updatedAt,
      editing: Boolean(it.editing),
    }));
  }

  function broadcastQueue(s) {
    broadcast(s, 'queue', {
      pendingQueue: serializePendingQueue(s),
      queuePaused: Boolean(s._queuePaused),
      session: serializeSessionSummary(s),
    });
  }

  function maybeDrainPendingQueue(s) {
    if (!s || !sessions.has(s.id)) return false;
    if (s.status !== 'idle') return false;
    if (!Array.isArray(s.pendingQueue) || s.pendingQueue.length === 0) {
      s._queueDrainPending = false;
      return false;
    }
    if (s._queuePaused) return false;
    const head = s.pendingQueue[0];
    if (!head) return false;
    if (head.editing) {
      // 用户正在修改队首请求：挂起等待编辑解锁后再派发，防止抢跑
      s._queueDrainPending = true;
      broadcastQueue(s);
      return false;
    }
    s.pendingQueue.shift();
    s._queueDrainPending = false;
    s._queuePaused = false;
    broadcastQueue(s);
    try {
      sendUserMessage(s, head.content);
      return true;
    } catch (err) {
      log('[ag] drain pendingQueue failed [' + s.id + ']: ' + (err && err.message));
      s.pendingQueue.unshift(head);
      s._queuePaused = true;
      persistSessions();
      broadcastQueue(s);
      return false;
    }
  }

  function schedulePendingQueueDrain(s) {
    if (!s || s._queueDrainScheduled) return;
    s._queueDrainScheduled = true;
    const timer = setTimeout(() => {
      s._queueDrainScheduled = false;
      maybeDrainPendingQueue(s);
    }, 20);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  async function interruptAndSendContent(s, content) {
    const clean = String(content || '').trim();
    if (!clean) throw new Error('插话内容不能为空');
    s._userCanceled = true;
    s._queueDrainPending = false;
    s._queuePaused = false;
    cancelPendingAutoRetry(s, true);
    const wasRunning = s.status === 'running' || Boolean(s.proc);
    if (wasRunning) {
      await releaseProcess(s, true);
      s.status = 'idle';
      let canceledMsg = null;
      if (s.currentAssistantMsg) {
        canceledMsg = s.currentAssistantMsg;
        canceledMsg.status = 'CANCELED';
        if (Array.isArray(canceledMsg.tools) && canceledMsg.tools.length) {
          canceledMsg.tools = canceledMsg.tools.map((t) => {
            if (!t || typeof t !== 'object') return t;
            const st = String(t.state || '').toUpperCase();
            if (!t.error && st && st !== 'DONE' && st !== 'INTERRUPTED' && st !== 'CANCELED') {
              return Object.assign({}, t, { state: 'CANCELED' });
            }
            return t;
          });
        }
        s.currentAssistantMsg = null;
      }
      broadcast(s, 'status', { status: 'idle', processActive: false, canceled: true, interrupted: true, assistantMessage: canceledMsg, session: serializeSessionSummary(s) });
      // 留出短暂窗口让刚退出的 agy 子进程释放 SQLite 会话锁
      await new Promise((r) => setTimeout(r, opts.interruptSettleMs != null ? opts.interruptSettleMs : 150));
    }
    const msg = sendUserMessage(s, clean);
    return { interrupted: wasRunning, message: msg, assistantMessage: s.currentAssistantMsg };
  }

  function serializeSession(s, serOpts) {
    const compactTools = Boolean(serOpts && serOpts.compactTools);
    return Object.assign(serializeSessionSummary(s), {
      historyLoaded: Boolean(s.historyLoaded),
      cliEnvHintSent: Boolean(s.cliEnvHintSent),
      contextStats: computeSessionContextStats(s.messages),
      messages: compactTools ? s.messages.map(compactMessageForWire) : s.messages,
      pendingQueue: serializePendingQueue(s),
      totalMessages: s.messages.length,
      windowStart: 0,
      windowEnd: s.messages.length,
      hasMoreBefore: false,
      hasMoreAfter: false,
    });
  }

  function serializeSessionWindow(s, windowLimit, serOpts) {
    const compactTools = Boolean(serOpts && serOpts.compactTools);
    const sliced = sliceSessionMessages(s.messages, { limit: windowLimit || DEFAULT_WINDOW_LIMIT });
    return Object.assign(serializeSessionSummary(s), {
      historyLoaded: Boolean(s.historyLoaded),
      cliEnvHintSent: Boolean(s.cliEnvHintSent),
      contextStats: computeSessionContextStats(s.messages),
      messages: compactTools ? sliced.messages.map(compactMessageForWire) : sliced.messages,
      pendingQueue: serializePendingQueue(s),
      totalMessages: sliced.totalMessages,
      windowStart: sliced.windowStart,
      windowEnd: sliced.windowEnd,
      hasMoreBefore: sliced.hasMoreBefore,
      hasMoreAfter: sliced.hasMoreAfter,
    });
  }

  function broadcast(s, eventName, payload) {
    if (!s.sseClients.size) return;
    const frame = 'event: ' + eventName + '\ndata: ' + JSON.stringify(payload) + '\n\n';
    for (const client of s.sseClients) {
      try {
        client.write(frame);
      } catch (e) {
        s.sseClients.delete(client);
      }
    }
  }

  function appendMessage(s, msg) {
    s.messages.push(msg);
    if (msg && msg.role !== 'system') s.historyLoaded = true;
    if (s.messages.length > MAX_MESSAGES_PER_SESSION) {
      s.messages.splice(0, s.messages.length - MAX_MESSAGES_PER_SESSION);
    }
    s.updatedAt = Date.now();
    s.lastActivityAt = s.updatedAt;
  }

  function ensureAssistantMessage(s) {
    if (s.currentAssistantMsg) return s.currentAssistantMsg;
    const msg = {
      id: 'm_' + crypto.randomBytes(6).toString('hex'),
      role: 'assistant',
      text: '',
      tools: [],
      subagents: [],
      status: 'RUNNING',
      error: '',
      durationSeconds: 0,
      usage: null,
      ts: Date.now(),
    };
    appendMessage(s, msg);
    s.currentAssistantMsg = msg;
    return msg;
  }

  function readTranscriptTurnUsageSince(convId, sinceTs) {
    if (!convId || !UUID_RE.test(convId)) return null;
    const tp = getTranscriptPaths(cliDataDir, convId);
    try {
      if (!fs.existsSync(tp.compact)) return null;
      const st = fs.statSync(tp.compact);
      if (!st.size) return null;
      const chunkLen = Math.min(st.size, 65536);
      const startPos = Math.max(0, st.size - chunkLen);
      const fd = fs.openSync(tp.compact, 'r');
      const buf = Buffer.alloc(chunkLen);
      const n = fs.readSync(fd, buf, 0, chunkLen, startPos);
      fs.closeSync(fd);
      let text = buf.slice(0, n).toString('utf8');
      if (startPos > 0) {
        const nl = text.indexOf('\n');
        text = nl >= 0 ? text.slice(nl + 1) : '';
      }
      const lines = text.split(/\r?\n/);
      const parsed = [];
      for (let i = 0; i < lines.length; i++) {
        const raw = lines[i].trim();
        if (!raw) continue;
        try {
          parsed.push(JSON.parse(raw));
        } catch (e) {}
      }
      if (!parsed.length) return null;
      const threshold = Number(sinceTs) > 0 ? (Number(sinceTs) - 5000) : 0;
      let startIdx = -1;
      for (let i = parsed.length - 1; i >= 0; i--) {
        const obj = parsed[i];
        if (!obj || obj.type !== 'USER_INPUT') continue;
        const ts = obj.created_at ? Date.parse(obj.created_at) : 0;
        if (!threshold || (Number.isFinite(ts) && ts >= threshold)) {
          startIdx = i + 1;
          break;
        }
      }
      let sumIn = 0;
      let sumOut = 0;
      let sumCache = 0;
      let hit = false;
      for (let i = startIdx >= 0 ? startIdx : 0; i < parsed.length; i++) {
        const obj = parsed[i];
        if (!obj || (obj.type !== 'PLANNER_RESPONSE' && obj.type !== 'CHECKPOINT')) continue;
        if (startIdx < 0 && threshold) {
          const ts = obj.created_at ? Date.parse(obj.created_at) : 0;
          if (!Number.isFinite(ts) || ts < threshold) continue;
        }
        const inT = Number(obj.input_tokens) || 0;
        const outT = Number(obj.output_tokens) || 0;
        const cacheT = Number(obj.cache_read_tokens) || 0;
        if (inT || outT || cacheT) {
          sumIn += inT;
          sumOut += outT;
          sumCache += cacheT;
          hit = true;
        }
      }
      if (!hit) return null;
      return {
        input_tokens: sumIn,
        output_tokens: sumOut,
        cache_read_tokens: sumCache,
        total_tokens: sumIn + sumOut,
      };
    } catch (e) {
      return null;
    }
  }

  function handleStreamEvent(s, ev) {
    if (!ev || typeof ev !== 'object') return;
    s.lastActivityAt = Date.now();
    s.updatedAt = s.lastActivityAt;

    if (ev.event === 'init') {
      if (ev.conversation_id) {
        s.conversationId = String(ev.conversation_id);
        syncSessionHarnessThread(s);
      }
      const info = ev.init || {};
      if (info.permission_mode) s.permissionMode = String(info.permission_mode);
      if (info.model && !s.model && info.model !== 'codex-default' && info.model !== 'dsh-default' && info.model !== 'dsh-web') s.model = String(info.model);
      broadcast(s, 'init', {
        conversationId: s.conversationId,
        cwd: info.cwd || s.cwd,
        model: info.model || s.model,
        permissionMode: s.permissionMode,
        toolsCount: Array.isArray(info.tools) ? info.tools.length : 0,
      });
      persistSessions();
      return;
    }

    if (ev.event === 'step_update') {
      const su = ev.step_update || {};
      if (su.conversation_id && !s.conversationId) {
        s.conversationId = String(su.conversation_id);
        syncSessionHarnessThread(s);
      }
      if (su.step_type === 'user_input') {
        return;
      }
      const msg = ensureAssistantMessage(s);

      if (su.step_type === 'agent_response') {
        const delta = typeof su.text_delta === 'string' ? su.text_delta : '';
        if (delta) {
          msg.text += delta;
        }
        if (su.usage) {
          s._turnStepUsage = su.usage;
          msg.usage = computeTurnUsage(su.usage, s._turnBaseUsage, null, null);
        }
        if (typeof su.duration_seconds === 'number') {
          msg.durationSeconds = resolveTurnDurationSeconds(su.duration_seconds, s._turnStartTs || msg.ts, Date.now());
        }
        broadcast(s, 'delta', {
          messageId: msg.id,
          stepIndex: su.step_index,
          state: su.state || 'ACTIVE',
          textDelta: delta,
          durationSeconds: msg.durationSeconds,
          usage: msg.usage || null,
        });
        return;
      }

      if (su.step_type === 'tool') {
        const ti = su.tool_info || {};
        const toolName = su.tool_name || ti.name || 'tool';
        // 桌面 GUI 专属状态工具（如 update_focus / update_steps）在 agy CLI 中不存在；
        // 续接桌面历史会话时若模型偶发误调，静默忽略，避免在手机端显示干扰性报错卡片。
        if (DESKTOP_ONLY_UI_TOOLS.has(toolName)) {
          log('[ag] ignored desktop-only UI tool call [' + s.id + ']: ' + toolName);
          return;
        }
        const toolEntry = {
          stepIndex: su.step_index,
          name: toolName,
          state: su.state || 'ACTIVE',
          parameters: ti.parameters ? safeJsonClone(ti.parameters, 2000) : null,
          output: ti.output !== undefined ? truncateStr(String(ti.output), MAX_TOOL_OUTPUT_CHARS) : '',
          error: ti.error ? safeJsonClone(ti.error, 1000) : null,
          durationSeconds: typeof su.duration_seconds === 'number' ? su.duration_seconds : null,
        };
        const idx = msg.tools.findIndex((t) => t.stepIndex === toolEntry.stepIndex);
        if (idx >= 0) msg.tools[idx] = toolEntry;
        else msg.tools.push(toolEntry);
        broadcast(s, 'tool', { messageId: msg.id, tool: toolEntry });
        return;
      }

      if (su.subagent_info) {
        const sub = {
          stepIndex: su.step_index,
          state: su.state || 'ACTIVE',
          subagents: Array.isArray(su.subagent_info.subagents) ? su.subagent_info.subagents : [],
        };
        const idx = msg.subagents.findIndex((x) => x.stepIndex === sub.stepIndex);
        if (idx >= 0) msg.subagents[idx] = sub;
        else msg.subagents.push(sub);
        broadcast(s, 'subagent', { messageId: msg.id, subagent: sub });
        return;
      }

      broadcast(s, 'step', {
        messageId: msg.id,
        stepIndex: su.step_index,
        stepType: su.step_type || '',
        state: su.state || '',
      });
      return;
    }

    if (ev.event === 'result') {
      const r = ev.result || {};
      if (r.conversation_id) {
        s.conversationId = String(r.conversation_id);
        syncSessionHarnessThread(s);
      }
      const msg = ensureAssistantMessage(s);
      if (!msg.text && typeof r.response === 'string' && r.response) {
        msg.text = r.response;
      }
      msg.status = r.status || 'SUCCESS';
      msg.error = r.error ? String(r.error) : '';
      const completedNow = Date.now();
      msg.completedTs = completedNow;
      s.lastCompletedTurnTs = completedNow;
      const turnStartTs = s._turnStartTs || msg.ts || completedNow;
      msg.durationSeconds = resolveTurnDurationSeconds(r.duration_seconds, turnStartTs, completedNow);
      const transcriptTurnUsage = s.conversationId ? readTranscriptTurnUsageSince(s.conversationId, turnStartTs) : null;
      const resolvedUsage = computeTurnUsage(r.usage, s._turnBaseUsage, s._turnStepUsage, transcriptTurnUsage);
      if (resolvedUsage) {
        msg.usage = resolvedUsage;
      }
      if (r.usage) {
        s.usage = r.usage;
      }
      if (!String(msg.text || '').trim() && msg.status !== 'ERROR' && (!Array.isArray(msg.tools) || msg.tools.length === 0)) {
        let lastUserText = s._turnLastUserText || '';
        if (!lastUserText && Array.isArray(s.messages)) {
          for (let i = s.messages.length - 1; i >= 0; i--) {
            if (s.messages[i] && s.messages[i].role === 'user') {
              lastUserText = s.messages[i].text || '';
              break;
            }
          }
        }
        const synthReply = buildSlashCommandReply(lastUserText, msg.durationSeconds, msg.usage, msg.status);
        if (synthReply) msg.text = synthReply;
      }
      if (msg.status !== 'ERROR' && String(msg.text || '').trim() && s.mode === 'plan') {
        msg.planMode = true;
      }
      s._turnStartTs = 0;
      s._turnBaseUsage = null;
      s._turnLastUserText = '';
      s._turnStepUsage = null;
      if (typeof r.num_turns === 'number') s.numTurns = r.num_turns;
      s.currentAssistantMsg = null;
      s.status = msg.status === 'ERROR' ? 'error' : 'idle';
      broadcast(s, 'result', {
        message: msg,
        session: serializeSessionSummary(s),
      });
      persistSessions();
      if (msg.status === 'ERROR') {
        s._queueDrainPending = false;
        if (Array.isArray(s.pendingQueue) && s.pendingQueue.length > 0) {
          s._queuePaused = true;
          broadcastQueue(s);
        }
        maybeScheduleDirectAutoRetry(s, msg.error || s._lastStderr, { exitCode: null });
      } else {
        cancelPendingAutoRetry(s, true);
        s._queuePaused = false;
        if (Array.isArray(s.pendingQueue) && s.pendingQueue.length > 0) {
          schedulePendingQueueDrain(s);
        }
      }
    }
  }

  function ensureProcess(s) {
    if (s.proc && !s.proc.killed && s.processActive) return s.proc;
    // 如果会话来自桌面端且 CLI 目录尚无副本，启动前自动只读导入
    if (s.conversationId && UUID_RE.test(s.conversationId)) {
      const cliDb = path.join(cliDataDir, 'conversations', s.conversationId + '.db');
      const appDb = path.join(desktopDataDir, 'conversations', s.conversationId + '.db');
      if (!fs.existsSync(cliDb) && fs.existsSync(appDb)) {
        importDesktopConversationToCli(s.conversationId, false);
      }
    }
    const bin = resolveAgyBin();
    const args = buildAgyArgs({
      conversationId: s.conversationId,
      model: s.model,
      effort: s.effort,
      mode: s.mode,
      cwd: s.cwd,
      extraDirs: getExtraDirs(),
    });
    const wrapped = wrapWorkerCommand(bin, args);
    log('[ag] spawn ' + bin + ' ' + args.join(' ') + ' cwd=' + s.cwd + (wrapped.wrapped ? (' [hidden-desktop=' + wrapped.desktopName + ']') : ''));
    const proc = spawnFn(wrapped.command, wrapped.args, {
      cwd: s.cwd,
      env: buildCleanAgyEnv(process.env),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    s.proc = proc;
    s.processActive = true;
    s.stdoutBuf = '';

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      s.stdoutBuf += chunk;
      let nl;
      while ((nl = s.stdoutBuf.indexOf('\n')) >= 0) {
        const line = s.stdoutBuf.slice(0, nl).trim();
        s.stdoutBuf = s.stdoutBuf.slice(nl + 1);
        if (!line) continue;
        try {
          const parsed = JSON.parse(line);
          handleStreamEvent(s, parsed);
        } catch (e) {
          log('[ag] non-json stdout [' + s.id + ']: ' + line.slice(0, 200));
        }
      }
    });

    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => {
      const text = String(chunk || '').trim();
      if (!text) return;
      s._lastStderr = truncateStr((s._lastStderr ? (s._lastStderr + '\n') : '') + text, 1000);
      log('[ag] stderr [' + s.id + ']: ' + text.slice(0, 300));
      broadcast(s, 'stderr', { text: truncateStr(text, 1500), ts: Date.now() });
    });

    proc.on('error', (err) => {
      log('[ag] spawn error [' + s.id + ']: ' + err.message);
      s.processActive = false;
      s.proc = null;
      s.status = 'error';
      const sysMsg = {
        id: 'm_' + crypto.randomBytes(6).toString('hex'),
        role: 'system',
        text: '启动 agy 失败：' + err.message,
        ts: Date.now(),
      };
      appendMessage(s, sysMsg);
      s.currentAssistantMsg = null;
      broadcast(s, 'status', { status: s.status, processActive: false, error: err.message, message: sysMsg });
      persistSessions();
      maybeScheduleDirectAutoRetry(s, err && err.message, { exitCode: -1 });
    });

    proc.on('close', (code, signal) => {
      log('[ag] proc closed [' + s.id + '] code=' + code + ' signal=' + signal);
      if (s.stdoutBuf.trim()) {
        try {
          handleStreamEvent(s, JSON.parse(s.stdoutBuf.trim()));
        } catch (e) {}
        s.stdoutBuf = '';
      }
      s.processActive = false;
      if (s.proc === proc) s.proc = null;
      const wasRunning = s.status === 'running';
      let closedAssistantMsg = null;
      if (wasRunning) {
        if (s.currentAssistantMsg) {
          closedAssistantMsg = s.currentAssistantMsg;
          closedAssistantMsg.status = code === 0 ? 'DONE' : 'INTERRUPTED';
          if (Array.isArray(closedAssistantMsg.tools) && closedAssistantMsg.tools.length) {
            closedAssistantMsg.tools = closedAssistantMsg.tools.map((t) => {
              if (!t || typeof t !== 'object') return t;
              const st = String(t.state || '').toUpperCase();
              if (!t.error && st && st !== 'DONE' && st !== 'INTERRUPTED' && st !== 'CANCELED') {
                return Object.assign({}, t, { state: code === 0 ? 'DONE' : 'INTERRUPTED' });
              }
              return t;
            });
          }
          if (code && code !== 0 && !closedAssistantMsg.error) {
            closedAssistantMsg.error = s._lastStderr
              ? ('进程退出（code=' + code + '）：' + truncateStr(s._lastStderr, 240))
              : ('进程退出（code=' + code + (signal ? ', signal=' + signal : '') + '）');
          }
          s.currentAssistantMsg = null;
        }
        s.status = code === 0 ? 'idle' : 'error';
      }
      broadcast(s, 'status', {
        status: s.status,
        processActive: false,
        exitCode: code,
        signal: signal || null,
        assistantMessage: closedAssistantMsg,
        session: serializeSessionSummary(s),
      });
      persistSessions();
      if (wasRunning && code && code !== 0 && !s._userCanceled) {
        maybeScheduleDirectAutoRetry(s, (closedAssistantMsg && closedAssistantMsg.error) || s._lastStderr || ('进程退出 code=' + code), { exitCode: code });
      }
    });

    broadcast(s, 'status', {
      status: s.status,
      processActive: true,
      session: serializeSessionSummary(s),
    });
    return proc;
  }

  function releaseProcess(s, forceKill) {
    if (!s.proc) {
      s.processActive = false;
      return Promise.resolve();
    }
    const p = s.proc;
    return new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      p.once('close', finish);
      try {
        if (forceKill) {
          p.kill();
          setTimeout(finish, 2500).unref();
        } else {
          if (p.stdin && !p.stdin.destroyed) p.stdin.end();
          setTimeout(() => {
            try {
              if (s.proc === p && !p.killed) p.kill();
            } catch (e) {}
            finish();
          }, 4000).unref();
        }
      } catch (e) {
        finish();
      }
    });
  }

  const {
    parseBrainRolesMarkdown,
    parseBrainLabel,
    getPrimaryStudioRoot,
    resolveSkillScript,
    execNodeScript,
    getFederatedRolesForStudioDir,
    resolveFederatedRoleEntry,
    matchConversationForRoleId,
    buildMemoryRecoveryPrompt,
    discoverFederatedStudios,
  } = createFederatedStudiosService({
    opts,
    ROOT_DIR,
    sessions,
    execFileFn,
    wrapWorkerCommand,
    getInboxDir,
    buildWorkspacesList,
    listDesktopConversations,
    listCliDiskConversations,
    findBestConversationForProject,
    ensureLatestHistoryLoaded,
    serializeSessionSummary,
    isCodexRole,
    isDshRole,
    getDshLiveStatusMap: () => dshLiveStatusMap,
    getProjectDriverSlots: () => projectDriverSlots,
  });

  function spawnDshTurn(s, prompt, placeholderMsg) {
    // 接管已有 DSH 会话时，确保启动 cwd 与该会话原记录的 cwd 一致
    let runCwd = s.cwd;
    const diskList = (!opts.disableDshDiskScan && (opts.dshHome || !opts.disablePersistence))
      ? dshHeadless.listDshDiskSessions(opts)
      : [];
    if (s.conversationId && dshHeadless.DSH_SESSION_ID_RE.test(s.conversationId)) {
      const hit = diskList.find((x) => x && x.id === s.conversationId);
      if (hit && hit.cwd && fs.existsSync(hit.cwd)) {
        runCwd = hit.cwd;
        s.cwd = hit.cwd;
      }
    }

    // 优先走本机 dsh web (127.0.0.1:3080) 原生 RPC：
    // 1) 直接支持 standard preset 会话（如用户在 DSH 中建好的 Dev_FeiTuCart），绕开 headless assertAdoptable 拒绝；
    // 2) 缺失席位经 workspace/create + session/create + session/rename 创建，用户在 DSH Web 侧边栏立即可见全部会话。
    if (shouldUseDshWebRpc()) {
      let targetSid = (s.conversationId && dshHeadless.DSH_SESSION_ID_RE.test(s.conversationId))
        ? s.conversationId
        : '';
      if (targetSid) {
        const wsSet = (!opts.disableDshDiskScan && (opts.dshHome || !opts.disablePersistence))
          ? dshHeadless.loadDshWorkspaceSessionIdSet(opts)
          : null;
        if (wsSet && wsSet.size > 0 && !wsSet.has(targetSid)) {
          log('[dsh-web] session ' + targetSid + ' is not attached to any DSH workspace (headless orphan); creating visible DSH Web session');
          targetSid = '';
        }
      }
      const desiredTitle = (s.projectId && /^[A-Za-z0-9_-]{2,64}$/.test(s.projectId))
        ? s.projectId
        : (s.title || '');
      let rpcFinished = false;
      const handle = dshWebClient.startDshWebTurn({
        sessionId: targetSid,
        cwd: runCwd,
        title: desiredTitle,
        prompt,
        permissionMode: s.mode || 'bypass',
        model: (s.model && s.model !== 'dsh-default' && s.model !== 'dsh-web') ? s.model : '',
        reasoningEffort: s.effort || '',
        mode: 'queue',
        onInputRequired: (info) => {
          const isWait = Boolean(info && info.active);
          s._dshWaitingApproval = isWait
            ? {
                active: true,
                sessionId: (info && info.sessionId) || s.conversationId || '',
                pendingKinds: Array.isArray(info && info.pendingKinds) ? info.pendingKinds : ['approval'],
                ts: Date.now(),
              }
            : null;
          broadcast(s, 'input_required', {
            active: isWait,
            dshWaitingApproval: s._dshWaitingApproval,
            session: serializeSessionSummary(s),
          });
          broadcast(s, 'status', {
            status: s.status,
            processActive: s.processActive,
            session: serializeSessionSummary(s),
          });
        },
        onAgEvent: (agEv) => {
          if (agEv && agEv.event === 'result') {
            rpcFinished = true;
            s._dshWaitingApproval = null;
          }
          handleStreamEvent(s, agEv);
        },
        log,
      });
      s.proc = handle;
      s.processActive = true;
      handle.on('close', (code, signal) => {
        log('[dsh-web] turn close [' + s.id + '] code=' + code + ' signal=' + signal);
        if (s.proc === handle) {
          s.proc = null;
          s.processActive = false;
        }
        if (!rpcFinished) {
          rpcFinished = true;
          if (s._userCanceled) {
            placeholderMsg.status = 'CANCELED';
            s.currentAssistantMsg = null;
            s.status = 'idle';
            broadcast(s, 'status', { status: 'idle', processActive: false, canceled: true, assistantMessage: placeholderMsg, session: serializeSessionSummary(s) });
            persistSessions();
          } else {
            handleStreamEvent(s, {
              event: 'result',
              result: {
                conversation_id: s.conversationId || targetSid || '',
                status: code === 0 ? 'SUCCESS' : 'ERROR',
                response: placeholderMsg.text || '',
                error: code === 0 ? '' : 'DSH Web 会话驱动异常中断',
              },
            });
          }
        }
      });
      return handle;
    }

    const launch = opts.dshSpawnFn
      ? { command: opts.dshBin || 'dsh', prefixArgs: [], resolvedPath: opts.dshBin || 'dsh' }
      : dshHeadless.resolveDshLaunchSpec(opts);
    if (!launch) {
      throw new Error('本机未找到 dsh 可执行文件，无法唤醒 DSH 会话');
    }
    const webPatchFile = dshHeadless.resolveDshHeadlessPatchFile(opts);
    const extraDirs = getExtraDirs().slice();
    if (s.cwd && extraDirs.indexOf(s.cwd) < 0) extraDirs.push(s.cwd);
    const headlessArgs = dshHeadless.buildDshHeadlessArgs({
      sessionId: s.conversationId || '',
      permissionMode: s.mode === 'plan' ? 'read-only' : 'workspace-write',
      approvalPolicy: 'never',
      addDirs: extraDirs,
      cwd: runCwd,
      webPatchFile,
    });
    const fullArgs = launch.prefixArgs.concat(headlessArgs);
    const wrappedDsh = wrapWorkerCommand(launch.command, fullArgs);
    log('[dsh-turn] spawn ' + launch.command + ' ' + fullArgs.join(' ') + ' cwd=' + runCwd + (wrappedDsh.wrapped ? (' [hidden-desktop=' + wrappedDsh.desktopName + ']') : ''));
    const proc = dshSpawnFn(wrappedDsh.command, wrappedDsh.args, {
      cwd: runCwd,
      env: buildCleanAgyEnv(process.env),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const mapperState = dshHeadless.createDshTurnMapperState();
    s.proc = proc;
    s.processActive = true;
    s.stdoutBuf = '';

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      s.stdoutBuf += chunk;
      let nl;
      while ((nl = s.stdoutBuf.indexOf('\n')) >= 0) {
        const line = s.stdoutBuf.slice(0, nl).trim();
        s.stdoutBuf = s.stdoutBuf.slice(nl + 1);
        if (!line) continue;
        let ev;
        try {
          ev = JSON.parse(line);
        } catch (e) {
          log('[dsh-turn] non-json stdout [' + s.id + ']: ' + line.slice(0, 160));
          continue;
        }
        const mapped = dshHeadless.mapDshEventToAgEvents(ev, mapperState);
        for (const agEv of mapped) {
          handleStreamEvent(s, agEv);
        }
      }
    });

    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => {
      const txt = String(chunk || '').trim();
      if (!txt) return;
      // 过滤 dsh headless 正常输出到 stderr 的 reasoning 头部，仅在异常诊断中保留真实错误尾段
      if (!/^dsh:\s*reasoning:/i.test(txt)) {
        s._lastStderr = ((s._lastStderr || '') + '\n' + txt).trim().slice(-1200);
      }
    });

    proc.on('error', (err) => {
      log('[dsh-turn] spawn error [' + s.id + ']: ' + err.message);
      if (s.proc === proc) {
        s.proc = null;
        s.processActive = false;
      }
      if (!mapperState.finished) {
        mapperState.finished = true;
        handleStreamEvent(s, {
          event: 'result',
          result: {
            conversation_id: mapperState.sessionId || s.conversationId || '',
            status: 'ERROR',
            response: '',
            error: '启动 dsh headless 失败：' + err.message,
          },
        });
      }
    });

    proc.on('close', (code, signal) => {
      log('[dsh-turn] exit [' + s.id + '] code=' + code + ' signal=' + signal);
      if (s.stdoutBuf && s.stdoutBuf.trim()) {
        const tail = s.stdoutBuf.trim();
        s.stdoutBuf = '';
        try {
          const ev = JSON.parse(tail);
          const mapped = dshHeadless.mapDshEventToAgEvents(ev, mapperState);
          for (const agEv of mapped) handleStreamEvent(s, agEv);
        } catch (e) {}
      }
      if (s.proc === proc) {
        s.proc = null;
        s.processActive = false;
      }
      if (!mapperState.finished) {
        mapperState.finished = true;
        if (s._userCanceled) {
          placeholderMsg.status = 'CANCELED';
          s.currentAssistantMsg = null;
          s.status = 'idle';
          broadcast(s, 'status', { status: 'idle', processActive: false, canceled: true, assistantMessage: placeholderMsg, session: serializeSessionSummary(s) });
          persistSessions();
        } else if (code === 0) {
          handleStreamEvent(s, {
            event: 'result',
            result: {
              conversation_id: mapperState.sessionId || s.conversationId || '',
              status: 'SUCCESS',
              response: placeholderMsg.text || '',
              error: '',
              usage: mapperState.hasUsage ? Object.assign({}, mapperState.usage) : null,
            },
          });
        } else {
          handleStreamEvent(s, {
            event: 'result',
            result: {
              conversation_id: mapperState.sessionId || s.conversationId || '',
              status: 'ERROR',
              response: '',
              error: s._lastStderr || ('dsh headless 异常退出（code=' + code + ', signal=' + signal + '）'),
            },
          });
        }
      }
    });

    try {
      proc.stdin.end(prompt);
    } catch (writeErr) {
      placeholderMsg.status = 'ERROR';
      placeholderMsg.error = '写入 dsh 标准输入失败：' + (writeErr && writeErr.message ? writeErr.message : String(writeErr));
      s.currentAssistantMsg = null;
      s.status = 'error';
      s.proc = null;
      s.processActive = false;
      broadcast(s, 'status', {
        status: s.status,
        processActive: false,
        assistantMessage: placeholderMsg,
        session: serializeSessionSummary(s),
      });
      persistSessions();
      throw writeErr;
    }
    return proc;
  }

  function spawnCodexTurn(s, prompt, placeholderMsg) {
    const launch = opts.codexSpawnFn
      ? { command: opts.codexBin || 'codex', prefixArgs: [], resolvedPath: opts.codexBin || 'codex' }
      : codexHeadless.resolveCodexLaunchSpec(opts);
    if (!launch) {
      throw new Error('本机未找到 codex 可执行文件，无法唤醒 Codex 会话（请安装 Codex CLI/桌面版或设置 CODEX_BIN）');
    }
    const execArgs = codexHeadless.buildCodexExecArgs({
      sessionId: s.conversationId || '',
      mode: s.mode || 'auto',
      permissionMode: s.permissionMode || (s.mode === 'bypass' ? 'bypass' : 'workspace-write'),
      model: (s.model && s.model !== 'codex-default') ? s.model : '',
      effort: s.effort || '',
      addDirs: getExtraDirs(),
      cwd: s.cwd,
    });
    const fullArgs = launch.prefixArgs.concat(execArgs);
    const wrappedCodex = wrapWorkerCommand(launch.command, fullArgs);
    log('[codex-turn] spawn ' + launch.command + ' ' + fullArgs.join(' ') + ' cwd=' + s.cwd + (wrappedCodex.wrapped ? (' [hidden-desktop=' + wrappedCodex.desktopName + ']') : ''));
    const proc = codexSpawnFn(wrappedCodex.command, wrappedCodex.args, {
      cwd: s.cwd,
      env: buildCleanAgyEnv(process.env),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const mapperState = codexHeadless.createCodexTurnMapperState();
    s.proc = proc;
    s.processActive = true;
    s.stdoutBuf = '';

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      s.stdoutBuf += chunk;
      let nl;
      while ((nl = s.stdoutBuf.indexOf('\n')) >= 0) {
        const line = s.stdoutBuf.slice(0, nl).trim();
        s.stdoutBuf = s.stdoutBuf.slice(nl + 1);
        if (!line) continue;
        let ev;
        try {
          ev = JSON.parse(line);
        } catch (e) {
          log('[codex-turn] non-json stdout [' + s.id + ']: ' + line.slice(0, 160));
          continue;
        }
        const mapped = codexHeadless.mapCodexEventToAgEvents(ev, mapperState);
        for (const agEv of mapped) {
          handleStreamEvent(s, agEv);
        }
      }
    });

    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => {
      const txt = String(chunk || '').trim();
      if (!txt) return;
      s._lastStderr = ((s._lastStderr || '') + '\n' + txt).trim().slice(-1200);
    });

    proc.on('error', (err) => {
      log('[codex-turn] spawn error [' + s.id + ']: ' + err.message);
      if (s.proc === proc) {
        s.proc = null;
        s.processActive = false;
      }
      if (!mapperState.finished) {
        mapperState.finished = true;
        handleStreamEvent(s, {
          event: 'result',
          result: {
            conversation_id: mapperState.sessionId || s.conversationId || '',
            status: 'ERROR',
            response: '',
            error: '启动 codex headless 失败：' + err.message,
          },
        });
      }
    });

    proc.on('close', (code, signal) => {
      log('[codex-turn] exit [' + s.id + '] code=' + code + ' signal=' + signal);
      if (s.stdoutBuf && s.stdoutBuf.trim()) {
        const tail = s.stdoutBuf.trim();
        s.stdoutBuf = '';
        try {
          const ev = JSON.parse(tail);
          const mapped = codexHeadless.mapCodexEventToAgEvents(ev, mapperState);
          for (const agEv of mapped) handleStreamEvent(s, agEv);
        } catch (e) {}
      }
      if (s.proc === proc) {
        s.proc = null;
        s.processActive = false;
      }
      if (!mapperState.finished) {
        mapperState.finished = true;
        if (s._userCanceled) {
          placeholderMsg.status = 'CANCELED';
          s.currentAssistantMsg = null;
          s.status = 'idle';
          broadcast(s, 'status', { status: 'idle', processActive: false, canceled: true, assistantMessage: placeholderMsg, session: serializeSessionSummary(s) });
          persistSessions();
        } else if (code === 0) {
          handleStreamEvent(s, {
            event: 'result',
            result: {
              conversation_id: mapperState.sessionId || s.conversationId || '',
              status: 'SUCCESS',
              response: placeholderMsg.text || mapperState.lastEmittedText || '',
              error: '',
              usage: mapperState.hasUsage ? Object.assign({}, mapperState.usage) : null,
            },
          });
        } else {
          handleStreamEvent(s, {
            event: 'result',
            result: {
              conversation_id: mapperState.sessionId || s.conversationId || '',
              status: 'ERROR',
              response: '',
              error: s._lastStderr || ('codex headless 异常退出（code=' + code + ', signal=' + signal + '）'),
            },
          });
        }
      }
    });

    try {
      proc.stdin.end(prompt);
    } catch (writeErr) {
      placeholderMsg.status = 'ERROR';
      placeholderMsg.error = '写入 codex 标准输入失败：' + (writeErr && writeErr.message ? writeErr.message : String(writeErr));
      s.currentAssistantMsg = null;
      s.status = 'error';
      s.proc = null;
      s.processActive = false;
      broadcast(s, 'status', {
        status: s.status,
        processActive: false,
        assistantMessage: placeholderMsg,
        session: serializeSessionSummary(s),
      });
      persistSessions();
      throw writeErr;
    }
    return proc;
  }

  function createSession(params) {
    const cfg = loadConfig();
    const projects = getProjects();
    let proj = null;
    if (params.projectId) {
      proj = projects.find((p) => p.id === params.projectId) || resolveFederatedRoleEntry(params.projectId) || resolveVirtualDshRoleProject(params.projectId) || null;
    }

    const conversationId = typeof params.conversationId === 'string' ? params.conversationId.trim() : '';
    const source = params.source === 'app' || params.source === 'cli' ? params.source : '';
    const syncFromDesktop = Boolean(params.syncFromDesktop);

    let title = typeof params.title === 'string' ? params.title.trim() : '';
    let convTags = [];
    if (conversationId && UUID_RE.test(conversationId)) {
      for (const base of [cliDataDir, desktopDataDir]) {
        const annFile = path.join(base, 'annotations', conversationId + '.pbtxt');
        try {
          if (fs.existsSync(annFile)) {
            const rawAnn = fs.readFileSync(annFile, 'utf8');
            if (!title) title = parsePbtxtTitle(rawAnn);
            convTags = convTags.concat(parsePbtxtTags(rawAnn));
          }
        } catch (e) {}
      }
      if (!title) {
        const metaEntry = readCliMetadataCache()[conversationId];
        if (metaEntry && metaEntry.summary && metaEntry.summary.Title) {
          title = String(metaEntry.summary.Title).trim();
        }
      }
    }

    if (!proj && conversationId && UUID_RE.test(conversationId)) {
      const preview = readFirstPromptPreview(source === 'cli' ? cliDataDir : desktopDataDir, conversationId)
        || readFirstPromptPreview(cliDataDir, conversationId);
      proj = matchProjectForText(title, preview, projects, convTags);
    }
    if (!proj && projects.length > 0 && !params.cwd) {
      proj = projects[0];
    }

    const cwd = proj ? proj.cwd : String(params.cwd || '').trim();
    if (!cwd || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
      throw new Error('项目目录不存在：' + (cwd || '(空)'));
    }

    const mode = ALLOWED_MODES.has(params.mode) ? params.mode : (ALLOWED_MODES.has(cfg.default_mode) ? cfg.default_mode : 'auto');
    const model = typeof params.model === 'string' ? params.model.trim() : String(cfg.default_model || '').trim();
    const effort = typeof params.effort === 'string' && ALLOWED_EFFORTS.has(params.effort.trim()) ? params.effort.trim() : '';

    // 如果是桌面端历史会话，确保已只读导入到 CLI store（首次自动导入；若指定 syncFromDesktop 则强制同步最新）
    const hasDesktopDb = conversationId && UUID_RE.test(conversationId) &&
      fs.existsSync(path.join(desktopDataDir, 'conversations', conversationId + '.db'));
    const hasCliDb = conversationId && UUID_RE.test(conversationId) &&
      fs.existsSync(path.join(cliDataDir, 'conversations', conversationId + '.db'));

    if (conversationId && hasDesktopDb && (!hasCliDb || syncFromDesktop)) {
      importDesktopConversationToCli(conversationId, syncFromDesktop);
    }

    // 复用同一 conversationId 的已有远程会话
    if (conversationId) {
      for (const existing of sessions.values()) {
        if (existing.conversationId === conversationId) {
          if (model) existing.model = model;
          if (mode) existing.mode = mode;
          if (effort) existing.effort = effort;
          if (title && (!existing.title || existing.title === existing.projectName)) existing.title = title;
          if (syncFromDesktop) {
            hydrateSessionFromTranscript(existing, 'app-only');
          } else {
            // 绝不用旧的桌面端快照覆盖已有的远程/CLI 对话；仅当磁盘合并记录更完整时自动补全
            ensureLatestHistoryLoaded(existing);
          }
          existing.updatedAt = Date.now();
          persistSessions();
          return existing;
        }
      }
    }

    const resolvedTitle = title || (proj ? proj.name : path.basename(cwd));
    const roleHint = params.projectId || (proj && proj.id);
    const explicitEngine = harnessRegistry.normalizeHarnessId(params.engine, '');
    const resolvedEngine = explicitEngine
      || (isCodexRole(roleHint, proj)
        ? 'codex'
        : (isDshRole(roleHint, proj) ? 'dsh' : getDefaultHarness()));
    const initThreads = {};
    if (conversationId) initThreads[resolvedEngine] = conversationId;
    const s = {
      id: 'ag_' + crypto.randomBytes(6).toString('hex'),
      projectId: proj ? proj.id : '',
      projectName: proj ? proj.name : path.basename(cwd),
      cwd,
      conversationId,
      engine: resolvedEngine,
      harnessThreads: initThreads,
      _pendingHandoff: null,
      originSource: resolvedEngine !== 'agy' ? resolvedEngine : (source || (hasDesktopDb ? 'app' : 'cli')),
      title: resolvedTitle,
      model,
      effort,
      mode,
      permissionMode: '',
      status: 'idle',
      processActive: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      lastActivityAt: Date.now(),
      usage: null,
      numTurns: 0,
      historyLoaded: false,
      cliEnvHintSent: false,
      messages: [],
      pendingQueue: [],
      _queuePaused: false,
      _queueDrainPending: false,
      sseClients: new Set(),
      proc: null,
      stdoutBuf: '',
      currentAssistantMsg: null,
    };

    if (conversationId) {
      if (resolvedEngine === 'dsh' && dshHeadless.DSH_SESSION_ID_RE.test(conversationId)) {
        const dshList = (!opts.disableDshDiskScan && (opts.dshHome || !opts.disablePersistence))
          ? dshHeadless.listDshDiskSessions(opts)
          : [];
        const dshHit = dshList.find((x) => x && x.id === conversationId);
        if (dshHit && dshHit.cwd && fs.existsSync(dshHit.cwd)) {
          s.cwd = dshHit.cwd;
        }
        const dshMsgs = dshHeadless.loadDshSessionHistory(opts, conversationId, 60);
        if (dshMsgs.length) {
          s.messages = dshMsgs;
          s.historyLoaded = true;
        } else {
          appendMessage(s, {
            id: 'm_' + crypto.randomBytes(6).toString('hex'),
            role: 'system',
            text: '已挂载 DSH 会话 ' + conversationId.slice(0, 16) + '…（发送消息将直接续接该 DSH 会话）',
            ts: Date.now(),
          });
        }
      } else if (resolvedEngine === 'codex' && codexHeadless.CODEX_SESSION_ID_RE.test(conversationId)) {
        const codexMsgs = harnessDiscoveryMod.loadCodexSessionHistory(opts, conversationId, 60);
        if (codexMsgs.length) {
          s.messages = codexMsgs;
          s.historyLoaded = true;
        } else {
          appendMessage(s, {
            id: 'm_' + crypto.randomBytes(6).toString('hex'),
            role: 'system',
            text: '已挂载 Codex 会话 ' + conversationId.slice(0, 12) + '…（发送消息将直接续接该 Codex 线程）',
            ts: Date.now(),
          });
        }
      } else {
        const hydrated = hydrateSessionFromTranscript(s, syncFromDesktop ? 'app-only' : 'merged');
        if (!hydrated) {
          appendMessage(s, {
            id: 'm_' + crypto.randomBytes(6).toString('hex'),
            role: 'system',
            text: '已挂载历史会话 ' + conversationId.slice(0, 8) + '…（发送消息将续接原上下文）',
            ts: Date.now(),
          });
        }
      }
    }

    sessions.set(s.id, s);
    persistSessions();
    return s;
  }

  function spawnOpenAiCompatTurn(s, prompt, placeholderMsg) {
    const handle = openAiCompatClient.startTurn({
      session: s,
      conversationId: s.conversationId || ('oai_' + s.id),
      prompt,
      model: s.model || '',
      effort: s.effort || '',
      onAgEvent: (agEv) => handleStreamEvent(s, agEv),
    });
    s.proc = handle;
    s.processActive = true;
    handle.on('close', () => {
      if (s.proc === handle) {
        s.proc = null;
        s.processActive = false;
      }
      if (s.status === 'running') {
        s.status = s._userCanceled ? 'idle' : 'error';
        if (placeholderMsg && placeholderMsg.status === 'RUNNING') {
          placeholderMsg.status = s._userCanceled ? 'CANCELED' : 'ERROR';
          if (!s._userCanceled && !placeholderMsg.error) {
            placeholderMsg.error = 'OpenAI-Compatible 请求异常中断';
          }
        }
        s.currentAssistantMsg = null;
        broadcast(s, 'status', {
          status: s.status,
          processActive: false,
          assistantMessage: placeholderMsg,
          session: serializeSessionSummary(s),
        });
        persistSessions();
        schedulePendingQueueDrain(s);
      }
    });
    return handle;
  }

  function spawnPluginHarnessTurn(driver, s, prompt, placeholderMsg) {
    if (!driver || typeof driver.startTurn !== 'function') {
      throw new Error('插件 Harness 驱动缺少 startTurn 实现：' + (driver && driver.id));
    }
    const handle = driver.startTurn({
      session: s,
      conversationId: s.conversationId || (driver.id + '_' + s.id),
      prompt,
      model: s.model || '',
      effort: s.effort || '',
      mode: s.mode || 'bypass',
      cwd: s.cwd,
      onAgEvent: (agEv) => handleStreamEvent(s, agEv),
    });
    s.proc = handle || null;
    s.processActive = Boolean(handle);
    if (handle && typeof handle.on === 'function') {
      handle.on('close', () => {
        if (s.proc === handle) {
          s.proc = null;
          s.processActive = false;
        }
        if (s.status === 'running') {
          s.status = s._userCanceled ? 'idle' : 'error';
          if (placeholderMsg && placeholderMsg.status === 'RUNNING') {
            placeholderMsg.status = s._userCanceled ? 'CANCELED' : 'ERROR';
          }
          s.currentAssistantMsg = null;
          broadcast(s, 'status', {
            status: s.status,
            processActive: false,
            assistantMessage: placeholderMsg,
            session: serializeSessionSummary(s),
          });
          persistSessions();
          schedulePendingQueueDrain(s);
        }
      });
    }
    return handle;
  }

  function switchSessionHarness(s, targetEngineRaw) {
    const nextEngine = harnessRegistry.normalizeHarnessId(targetEngineRaw, '');
    if (!nextEngine) {
      const err = new Error('不支持的 Harness 引擎：' + String(targetEngineRaw || '(空)'));
      err.statusCode = 400;
      throw err;
    }
    if (s.status === 'running') {
      const err = new Error('当前回合执行中，请等待完成或先点击停止后再切换后端引擎');
      err.statusCode = 409;
      throw err;
    }
    const prevEngine = harnessRegistry.normalizeHarnessId(s.engine, 'agy');
    if (nextEngine === prevEngine) {
      return { changed: false, message: null, session: serializeSessionSummary(s) };
    }
    if (!s.harnessThreads || typeof s.harnessThreads !== 'object') s.harnessThreads = {};
    if (s.conversationId) {
      s.harnessThreads[prevEngine] = String(s.conversationId);
    }
    releaseProcess(s, false);
    if (prevEngine === 'dsh') {
      stopDshSsePoller(s.id);
    }
    s.engine = nextEngine;
    s.conversationId = String(s.harnessThreads[nextEngine] || '');
    s.model = '';
    s.effort = '';
    s.permissionMode = '';
    s.updatedAt = Date.now();
    s.lastActivityAt = s.updatedAt;

    const hasHistory = Array.isArray(s.messages) && s.messages.some((m) => m && (m.role === 'user' || m.role === 'assistant'));
    const syncFile = getSyncFileForSession(s);
    const handoffSummary = hasHistory
      ? harnessRegistry.buildHandoffSummary(s, prevEngine, nextEngine, { syncFile })
      : '';
    s._pendingHandoff = handoffSummary
      ? { fromEngine: prevEngine, toEngine: nextEngine, summary: handoffSummary }
      : null;

    const prevDef = harnessRegistry.getHarnessDef(prevEngine);
    const nextDef = harnessRegistry.getHarnessDef(nextEngine);
    const resumedThread = Boolean(s.conversationId);
    const noticeMsg = {
      id: 'm_' + crypto.randomBytes(6).toString('hex'),
      role: 'system',
      text: '🔄 已切换后端 Harness：' + prevDef.icon + ' ' + prevDef.shortLabel + ' → ' + nextDef.icon + ' ' + nextDef.shortLabel
        + (resumedThread
          ? '（已恢复该引擎原线程 ' + s.conversationId.slice(0, 8) + '…' + (handoffSummary ? '，下轮将附带跨引擎变更摘要' : '') + '）'
          : (handoffSummary ? '（下轮对话将自动携带近期上下文交接摘要，时间线保持连续）' : '（新引擎线程就绪）')),
      ts: Date.now(),
    };
    appendMessage(s, noticeMsg);
    if (nextEngine === 'dsh' && s.sseClients && s.sseClients.size > 0) {
      ensureDshSsePoller(s);
    }
    persistSessions();
    broadcast(s, 'status', {
      status: s.status,
      processActive: s.processActive,
      message: noticeMsg,
      session: serializeSessionSummary(s),
    });
    return { changed: true, message: noticeMsg, session: serializeSessionSummary(s) };
  }

  function sendUserMessage(s, text, sendOpts) {
    const prompt = String(text || '').trim();
    if (!prompt) throw new Error('消息不能为空');
    if (s.status === 'running') {
      throw new Error('当前回合仍在执行中，请等待完成或先点击停止');
    }
    const isAutoRetry = Boolean(sendOpts && sendOpts.isAutoRetry);
    if (!isAutoRetry) {
      cancelPendingAutoRetry(s, true);
    }
    s._userCanceled = false;
    s._lastStderr = '';
    s._hasUserTurn = true;
    const isDsh = s.engine === 'dsh';
    const isCodex = s.engine === 'codex';
    const isOpenAiCompat = s.engine === 'openai-compat';
    const pluginDriver = (!isDsh && !isCodex && !isOpenAiCompat) ? harnessRegistry.getDriver(s.engine) : null;
    const proc = (isDsh || isCodex || isOpenAiCompat || pluginDriver) ? null : ensureProcess(s);
    const userMsg = {
      id: 'm_' + crypto.randomBytes(6).toString('hex'),
      role: 'user',
      text: prompt,
      ts: Date.now(),
    };
    if (s.messages.filter((m) => m.role === 'user').length === 0 && (!s.title || s.title === s.projectName)) {
      s.title = prompt.replace(/\s+/g, ' ').slice(0, 36);
    }
    appendMessage(s, userMsg);
    s.status = 'running';
    s.currentAssistantMsg = null;
    // 立即预创建 RUNNING 助手占位气泡，消除冷启动期间无状态空白等待
    const placeholderMsg = ensureAssistantMessage(s);
    s._turnStartTs = placeholderMsg.ts;
    s._turnBaseUsage = s.usage ? Object.assign({}, s.usage) : null;
    s._turnLastUserText = prompt;
    s._turnStepUsage = null;

    broadcast(s, 'user', {
      message: userMsg,
      assistantMessage: placeholderMsg,
      session: serializeSessionSummary(s),
    });
    let wirePrompt = prompt;
    if (s._pendingHandoff && s._pendingHandoff.summary) {
      wirePrompt = s._pendingHandoff.summary + '\n\n' + wirePrompt;
      s._pendingHandoff = null;
    }
    if (isDsh) {
      spawnDshTurn(s, wirePrompt, placeholderMsg);
      persistSessions();
      return userMsg;
    }
    if (isCodex) {
      spawnCodexTurn(s, wirePrompt, placeholderMsg);
      persistSessions();
      return userMsg;
    }
    if (isOpenAiCompat) {
      spawnOpenAiCompatTurn(s, wirePrompt, placeholderMsg);
      persistSessions();
      return userMsg;
    }
    if (pluginDriver) {
      spawnPluginHarnessTurn(pluginDriver, s, wirePrompt, placeholderMsg);
      persistSessions();
      return userMsg;
    }
    // 首次在 agy CLI 中续接桌面端导入会话时，附加一行无感环境提示，避免模型惯性调用桌面专属工具 update_focus / update_steps
    if (s.originSource === 'app' && !s.cliEnvHintSent) {
      s.cliEnvHintSent = true;
      wirePrompt = '[环境说明：当前运行在 agy CLI 远程环境，不含桌面端 UI 工具 update_focus / update_steps，请勿调用这两个工具，直接使用现有工具作答。]\n\n' + wirePrompt;
    }
    const payload = JSON.stringify({ event: 'user', message: { content: wirePrompt } }) + '\n';
    try {
      proc.stdin.write(payload);
    } catch (writeErr) {
      placeholderMsg.status = 'ERROR';
      placeholderMsg.error = '写入 agy 标准输入失败：' + (writeErr && writeErr.message ? writeErr.message : String(writeErr));
      s.currentAssistantMsg = null;
      s.status = 'error';
      broadcast(s, 'status', {
        status: s.status,
        processActive: false,
        assistantMessage: placeholderMsg,
        session: serializeSessionSummary(s),
      });
      persistSessions();
      throw writeErr;
    }
    persistSessions();
    return userMsg;
  }

  const webAssetCache = new Map();

  function getWebAssetVersionStamp() {
    let stamp = 0;
    for (const k of Object.keys(AG_WEB_ASSETS)) {
      try {
        const st = fs.statSync(path.join(WEB_ASSETS_DIR, AG_WEB_ASSETS[k].file));
        stamp = Math.max(stamp, Math.floor(st.mtimeMs));
      } catch (e) {}
    }
    return stamp > 0 ? stamp.toString(36) : '0';
  }

  function readWebAssetBundle(assetPath) {
    const spec = AG_WEB_ASSETS[assetPath];
    if (!spec) return null;
    const fullPath = path.join(WEB_ASSETS_DIR, spec.file);
    try {
      const st = fs.statSync(fullPath);
      const cached = webAssetCache.get(fullPath);
      if (cached && cached.mtimeMs === st.mtimeMs) return cached;
      const rawBuf = fs.readFileSync(fullPath);
      const etag = 'W/"' + Math.floor(st.mtimeMs).toString(36) + '-' + rawBuf.length.toString(36) + '"';
      const brBuf = typeof zlib.brotliCompressSync === 'function'
        ? zlib.brotliCompressSync(rawBuf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 } })
        : null;
      const gzipBuf = typeof zlib.gzipSync === 'function'
        ? zlib.gzipSync(rawBuf, { level: 6 })
        : null;
      const bundle = { mtimeMs: st.mtimeMs, contentType: spec.contentType, rawBuf, brBuf, gzipBuf, etag };
      webAssetCache.set(fullPath, bundle);
      return bundle;
    } catch (e) {
      return null;
    }
  }

  function readUiBundle() {
    try {
      const st = fs.statSync(uiFile);
      const assetVer = getWebAssetVersionStamp();
      const cacheKey = Math.floor(st.mtimeMs) + ':' + assetVer;
      if (cachedUiBundle && cacheKey === cachedUiMtime) return cachedUiBundle;
      const rawHtml = fs.readFileSync(uiFile, 'utf8');
      const html = rawHtml.replace(/__AG_ASSET_VER__/g, assetVer);
      const rawBuf = Buffer.from(html, 'utf8');
      const etag = 'W/"' + Math.floor(st.mtimeMs).toString(36) + '-' + assetVer + '-' + rawBuf.length.toString(36) + '"';
      const brBuf = typeof zlib.brotliCompressSync === 'function'
        ? zlib.brotliCompressSync(rawBuf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 } })
        : null;
      const gzipBuf = typeof zlib.gzipSync === 'function'
        ? zlib.gzipSync(rawBuf, { level: 6 })
        : null;
      cachedUiHtml = html;
      cachedUiMtime = cacheKey;
      cachedUiBundle = { html, rawBuf, brBuf, gzipBuf, etag };
      return cachedUiBundle;
    } catch (e) {
      const fallback = htmlTemplates.renderMissingUiFallback();
      return { html: fallback, rawBuf: Buffer.from(fallback, 'utf8'), brBuf: null, gzipBuf: null, etag: '' };
    }
  }

  function readUiHtml() {
    return readUiBundle().html;
  }

  function getInboxDir() {
    const cfg = loadConfig();
    if (opts.inboxDir) return opts.inboxDir;
    return cfg && cfg.inbox_dir ? String(cfg.inbox_dir).trim() : '';
  }

  function getBusRoleMeta() {
    const projects = getProjects();
    const list = projects
      .filter((p) => p.id.toLowerCase() !== 'opengameprj')
      .map((p) => ({ id: p.id, name: p.name, platform: 'antigravity' }));
    if (!list.some((r) => r.id === 'FeiTuCart')) {
      list.push({ id: 'FeiTuCart', name: '废土狂飙 (DSH)', platform: 'dsh' });
    }
    return list;
  }

  function resolveOrCreateRoleSession(roleId) {
    const projects = getProjects();
    let targetProj = projects.find((x) => x.id === roleId) || resolveFederatedRoleEntry(roleId) || resolveVirtualDshRoleProject(roleId);
    if (!targetProj) {
      throw new Error('目标角色未在 config.json 或联邦大脑中配置：' + roleId);
    }
    const useCodex = isCodexRole(roleId, targetProj);
    const useDsh = !useCodex && isDshRole(roleId, targetProj);
    let targetSession = null;
    for (const s of sessions.values()) {
      if (s.projectId === roleId) {
        if (!targetSession || s.updatedAt > targetSession.updatedAt) targetSession = s;
      }
    }
    const matchedDsh = useDsh
      ? dshHeadless.matchDshSessionForRole(
          roleId,
          targetProj.name,
          (!opts.disableDshDiskScan && (opts.dshHome || !opts.disablePersistence)) ? dshHeadless.listDshDiskSessions(opts) : [],
          /^Dev_(.+)$/i.test(roleId) ? roleId.slice(4) : ''
        )
      : null;
    if (targetSession && useCodex && targetSession.engine !== 'codex') {
      targetSession.engine = 'codex';
    } else if (targetSession && useDsh) {
      if (targetSession.engine !== 'dsh') targetSession.engine = 'dsh';
      if (matchedDsh && matchedDsh.exactRoleMatch && !targetSession.proc && targetSession.conversationId !== matchedDsh.id) {
        targetSession.conversationId = matchedDsh.id;
        if (matchedDsh.cwd && fs.existsSync(matchedDsh.cwd)) targetSession.cwd = matchedDsh.cwd;
        targetSession.title = matchedDsh.title || targetSession.title;
        targetSession._dshHistoryFingerprint = '';
        targetSession._dshSyncedCursor = -1;
        targetSession._dshLoadedConvId = '';
        ensureLatestHistoryLoaded(targetSession);
        persistSessions();
      }
    }
    if (!targetSession) {
      if (useCodex) {
        targetSession = createSession({
          projectId: roleId,
          cwd: targetProj.cwd,
          conversationId: targetProj.defaultConversationId || '',
          engine: 'codex',
          source: 'codex',
          title: '_' + roleId + '_ ' + targetProj.name,
        });
      } else if (useDsh) {
        targetSession = createSession({
          projectId: roleId,
          cwd: (matchedDsh && matchedDsh.cwd && fs.existsSync(matchedDsh.cwd)) ? matchedDsh.cwd : targetProj.cwd,
          conversationId: (matchedDsh && matchedDsh.id) || targetProj.defaultConversationId || '',
          engine: 'dsh',
          source: 'dsh',
          title: (matchedDsh && matchedDsh.title) || ('_' + roleId + '_ ' + targetProj.name),
        });
      } else {
        const desktopConvs = listDesktopConversations();
        const cliConvs = listCliDiskConversations();
        const matchedConv = findBestConversationForProject(roleId, desktopConvs, cliConvs)
          || matchConversationForRoleId(roleId, targetProj.name, desktopConvs, cliConvs, '');
        targetSession = createSession({
          projectId: roleId,
          cwd: targetProj.cwd,
          conversationId: matchedConv ? matchedConv.id : (targetProj.defaultConversationId || ''),
          source: matchedConv ? matchedConv.source : 'cli',
          title: matchedConv ? matchedConv.title : ('_' + roleId + '_ ' + targetProj.name),
        });
      }
    }
    return { targetProj, targetSession };
  }

  function hasMappedRoleSession(roleId) {
    const projects = getProjects();
    const proj = projects.find((x) => x.id === roleId) || resolveFederatedRoleEntry(roleId);
    if (!proj) return false;
    for (const s of sessions.values()) {
      if (s.projectId === roleId) return true;
    }
    if (proj.defaultConversationId) return true;
    const desktopConvs = listDesktopConversations();
    const cliConvs = listCliDiskConversations();
    const matched = findBestConversationForProject(roleId, desktopConvs, cliConvs)
      || matchConversationForRoleId(roleId, proj.name, desktopConvs, cliConvs, '');
    if (matched && matched.id) return true;
    if (isCodexRole(roleId, proj)) return canLaunchCodex();
    // 联邦子项目 5 席支持按需懒激活（即使尚未预建历史会话也可由槽位直接唤醒）
    return Boolean(proj.brainName);
  }

  function matchLiveDshSessionForRole(liveItems, roleId, roleLabel, roleCwd) {
    if (!Array.isArray(liveItems) || !liveItems.length) return null;
    const idLow = String(roleId || '').toLowerCase();
    const labelLow = String(roleLabel || '').toLowerCase();
    const taggedId = '_' + idLow + '_';
    const taggedLabel = '_' + labelLow + '_';
    const escapedId = idLow.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const boundaryRe = new RegExp('(^|[^a-z0-9])' + escapedId + '([^a-z0-9]|$)', 'i');
    const normPath = (p) => {
      if (!p) return '';
      const r = path.resolve(String(p)).replace(/[\\/]+$/, '');
      return process.platform === 'win32' ? r.toLowerCase() : r;
    };
    const targetCwdKey = normPath(roleCwd);
    for (const item of liveItems) {
      if (!item || item.archived) continue;
      const sid = String(item.sessionId || item.id || '').trim();
      if (!sid) continue;
      const projVals = (item.projections && item.projections.values) || {};
      const title = String(item.title || projVals.title || '').trim();
      const titleLow = title.toLowerCase();
      const itemCwd = item.workspacePath || item.cwd || projVals.workingDirectory || (item.workspace && item.workspace.path) || '';
      const sameWs = !targetCwdKey || !itemCwd || normPath(itemCwd) === targetCwdKey;
      if (titleLow && (titleLow.includes(taggedId) || boundaryRe.test(title))) {
        return { sessionId: sid, title, workspaceId: item.workspaceId || '', cwd: itemCwd || roleCwd };
      }
      if (sameWs && titleLow && (titleLow === labelLow || titleLow.includes(taggedLabel))) {
        return { sessionId: sid, title, workspaceId: item.workspaceId || '', cwd: itemCwd || roleCwd };
      }
    }
    return null;
  }

  async function spawnMissingRoleSessions(params) {
    const p = params || {};
    const projectFilter = String(p.project || '').trim();
    const platformFilter = String(p.platform || 'all').trim().toLowerCase();
    const dryRun = Boolean(p.dryRun);
    const studios = discoverFederatedStudios();

    const candidates = [];
    const seenRoleIds = new Set();
    for (const st of studios) {
      if (!projectFilter || projectFilter === 'core') {
        for (const r of (st.coreRoles || [])) {
          if (!r || !r.id || seenRoleIds.has(r.id)) continue;
          seenRoleIds.add(r.id);
          candidates.push({
            scope: 'core',
            project: 'core',
            id: r.id,
            label: r.label || r.id,
            engine: r.engine || 'agy',
            platform: r.platform || 'Antigravity',
            cwd: r.cwd || st.cwd,
            hasSession: Boolean(r.hasSession),
            sessionId: r.sessionId || '',
            conversationId: r.conversationId || '',
            title: r.title || ('_' + r.id + '_ ' + (r.label || r.id)),
          });
        }
      }
      for (const sp of (st.subprojects || [])) {
        if (projectFilter && projectFilter !== 'all' && projectFilter !== sp.project) continue;
        for (const r of (sp.roles || [])) {
          if (!r || !r.id || seenRoleIds.has(r.id)) continue;
          seenRoleIds.add(r.id);
          candidates.push({
            scope: 'subproject',
            project: sp.project,
            id: r.id,
            label: r.label || r.id,
            engine: r.engine || 'agy',
            platform: r.platform || 'Antigravity',
            cwd: r.cwd || sp.cwd || st.cwd,
            hasSession: Boolean(r.hasSession),
            sessionId: r.sessionId || '',
            conversationId: r.conversationId || '',
            title: r.title || ('_' + r.id + '_ ' + (r.label || r.id)),
          });
        }
      }
    }

    const filtered = candidates.filter((c) => {
      if (platformFilter === 'dsh') return c.engine === 'dsh' || /dsh/i.test(c.platform);
      if (platformFilter === 'agy' || platformFilter === 'antigravity') return c.engine === 'agy';
      if (platformFilter === 'codex') return c.engine === 'codex';
      return true;
    });

    let dshWebAvailable = false;
    let liveDshSessions = [];
    const hasDshTarget = filtered.some((c) => c.engine === 'dsh' || /dsh/i.test(c.platform));
    if (hasDshTarget && shouldUseDshWebRpc() && dshWebClient) {
      try {
        dshWebAvailable = await dshWebClient.isAvailable(true);
        if (dshWebAvailable && typeof dshWebClient.listSessions === 'function') {
          liveDshSessions = await dshWebClient.listSessions();
        }
      } catch (dshErr) {
        log('[roles/spawn-missing] dsh web probe failed: ' + (dshErr && dshErr.message));
        dshWebAvailable = false;
      }
    }

    const items = [];
    let existingCount = 0;
    let missingCount = 0;
    let createdCount = 0;
    let failedCount = 0;

    for (const c of filtered) {
      const isDsh = c.engine === 'dsh' || /dsh/i.test(c.platform);
      const liveDsh = isDsh ? matchLiveDshSessionForRole(liveDshSessions, c.id, c.label, c.cwd) : null;
      const alreadyExists = Boolean(c.hasSession || (liveDsh && liveDsh.sessionId));
      if (alreadyExists) {
        existingCount++;
        items.push({
          roleId: c.id,
          label: c.label,
          project: c.project,
          engine: c.engine,
          platform: c.platform,
          status: 'already-exists',
          sessionId: c.sessionId || '',
          conversationId: c.conversationId || (liveDsh ? liveDsh.sessionId : ''),
          title: (liveDsh && liveDsh.title) || c.title,
        });
        continue;
      }

      missingCount++;
      const desiredTitle = '_' + c.id + '_ ' + c.label;
      if (dryRun) {
        items.push({
          roleId: c.id,
          label: c.label,
          project: c.project,
          engine: c.engine,
          platform: c.platform,
          status: isDsh && !dshWebAvailable ? 'planned-dsh-offline' : 'planned-create-idle',
          title: desiredTitle,
          cwd: c.cwd,
        });
        continue;
      }

      if (isDsh) {
        if (!dshWebAvailable || !dshWebClient) {
          failedCount++;
          items.push({
            roleId: c.id,
            label: c.label,
            project: c.project,
            engine: 'dsh',
            platform: c.platform,
            status: 'dsh-offline',
            error: '本机 dsh web (3080) 未就绪或缺少令牌，请先启动 dsh web 或改用 spawn-dsh-sessions.mjs',
          });
          continue;
        }
        try {
          const created = await dshWebClient.createVisibleSession({ cwd: c.cwd, title: desiredTitle });
          const sess = createSession({
            projectId: c.id,
            cwd: created.cwd || c.cwd,
            conversationId: created.sessionId,
            engine: 'dsh',
            source: 'dsh',
            title: created.title || desiredTitle,
          });
          liveDshSessions.push({ sessionId: created.sessionId, title: created.title || desiredTitle, workspacePath: created.cwd || c.cwd });
          createdCount++;
          items.push({
            roleId: c.id,
            label: c.label,
            project: c.project,
            engine: 'dsh',
            platform: c.platform,
            status: 'created-idle',
            sessionId: sess.id,
            conversationId: created.sessionId,
            title: created.title || desiredTitle,
          });
        } catch (err) {
          failedCount++;
          items.push({
            roleId: c.id,
            label: c.label,
            project: c.project,
            engine: 'dsh',
            platform: c.platform,
            status: 'error',
            error: err && err.message ? err.message : 'DSH 建壳失败',
          });
        }
        continue;
      }

      try {
        const { targetSession } = resolveOrCreateRoleSession(c.id);
        createdCount++;
        items.push({
          roleId: c.id,
          label: c.label,
          project: c.project,
          engine: targetSession.engine || c.engine,
          platform: c.platform,
          status: 'created-idle',
          sessionId: targetSession.id,
          conversationId: targetSession.conversationId || '',
          title: targetSession.title || desiredTitle,
        });
      } catch (err) {
        failedCount++;
        items.push({
          roleId: c.id,
          label: c.label,
          project: c.project,
          engine: c.engine,
          platform: c.platform,
          status: 'error',
          error: err && err.message ? err.message : 'AG 建壳失败',
        });
      }
    }

    return {
      ok: true,
      dryRun,
      project: projectFilter || 'all',
      platform: platformFilter,
      dshWebAvailable,
      totalScanned: filtered.length,
      existingCount,
      missingCount,
      createdCount,
      failedCount,
      items,
    };
  }

  const flowLogger = flowLoggerMod.createFlowLogger({
    getStudioDir: () => opts.flowLogStudioDir || getPrimaryStudioRoot(),
    nowFn: opts.nowFn,
    disableFlowLog: opts.disableFlowLog != null
      ? Boolean(opts.disableFlowLog)
      : Boolean(opts.disablePersistence && !opts.flowLogStudioDir),
    log,
  });

  const ttsService = opts.ttsService || ttsMod.createTtsService({
    pythonBin: opts.ttsPythonBin,
    spawnFn: opts.ttsSpawnFn,
    execFileSyncFn: opts.ttsExecFileSyncFn,
    wrapCommandFn: (cmd, args) => wrapWorkerCommand(cmd, args),
    log,
  });

  const agyAccount = agyAccountMod.createAgyAccountService({
    agyBin: resolveAgyBin(),
    execFileFn: opts.accountExecFileFn || opts.execFileFn || ((cmd, args, options, cb) => {
      const w = wrapWorkerCommand(cmd, args);
      return execFile(w.command, w.args, options, cb);
    }),
    spawnFn: opts.accountSpawnFn || opts.spawnFn || ((cmd, args, options) => {
      const w = wrapWorkerCommand(cmd, args);
      return spawn(w.command, w.args, options);
    }),
    buildEnvFn: buildCleanAgyEnv,
    nowFn: opts.nowFn,
    cacheTtlMs: opts.accountCacheTtlMs,
    cmdTimeoutMs: opts.accountCmdTimeoutMs,
    loginUrlWaitMs: opts.accountLoginUrlWaitMs,
    loginCodeWaitMs: opts.accountLoginCodeWaitMs,
    loginTimeoutMs: opts.accountLoginTimeoutMs,
    log,
  });

  const memoryArchiver = memoryArchiveMod.createMemoryArchiver({
    getInboxDir,
    studioDir: opts.memoryStudioDir,
    archiveScriptPath: opts.memoryArchiveScriptPath,
    summarizeScriptPath: opts.memorySummarizeScriptPath,
    stateFile: opts.memoryArchiveStateFile,
    execFileFn: opts.memoryArchiveExecFileFn,
    wrapCommandFn: opts.memoryArchiveExecFileFn ? null : ((cmd, args) => wrapWorkerCommand(cmd, args)),
    nowFn: opts.nowFn,
    log,
    flowLogger,
    rootDir: opts.rootDir || ROOT_DIR,
    disablePersistence: Boolean(opts.disablePersistence),
    disableTimer: Boolean(opts.disableMemoryArchiveTimer || opts.disableAutoDriverTimer),
    disableStartupCheck: Boolean(opts.disableMemoryArchiveStartupCheck || opts.disableAutoDriverTimer),
  });

  const {
    projectDriverSlots,
    upwardWakeTimers,
    autoDriver,
    subprojectCmdTimer,
    buildUpwardWakePrompt,
    handleSubprojectDriverStop,
    buildCoreStopWakePrompt,
    handleCoreDriverStop,
    getProjectsForSlot,
    createSlotDriverInstance,
    getDriverSlot,
    pollSubprojectCommandFiles,
    listAllDriverSlots,
  } = createDriverSlotsManager({
    opts,
    ROOT_DIR,
    sessions,
    log,
    flowLogger,
    memoryArchiver,
    getInboxDir,
    getProjects,
    getPrimaryStudioRoot,
    getFederatedRolesForStudioDir,
    parseBrainLabel,
    canLaunchDsh,
    resolveVirtualDshRoleProject,
    hasMappedRoleSession,
    resolveOrCreateRoleSession,
    sendUserMessage,
    releaseProcess,
    broadcast,
    serializeSessionSummary,
    persistSessions,
    writeSessionProfile,
    getIdleInboxWatcher: () => idleInboxWatcher,
  });

  function renderHubHtml() {
    const projects = getProjects();
    const desktopConvs = listDesktopConversations();
    const cliConvs = listCliDiskConversations();
    const busState = bus.listAllTickets(getInboxDir());
    const pendingCount = (busState.counts && busState.counts.PENDING) || 0;
    const dispatchedCount = (busState.counts && busState.counts.DISPATCHED) || 0;
    const roleMeta = getBusRoleMeta();
    const busCard = getInboxDir()
      ? htmlTemplates.renderHubBusCard({ roleCount: roleMeta.length, pendingCount, dispatchedCount })
      : '';
    const cards = projects
      .map((project) => htmlTemplates.renderHubProjectCard({
        project,
        matched: findBestConversationForProject(project.id, desktopConvs, cliConvs),
      }))
      .join('');
    return htmlTemplates.renderTemplate('hub.html', {
      ROLE_COUNT: String(roleMeta.length),
      BUS_CARD: busCard,
      PROJECT_CARDS: cards,
      ASSET_VER: getWebAssetVersionStamp(),
    });
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const heartbeatTimer = setInterval(() => {
    const now = Date.now();
    for (const s of sessions.values()) {
      for (const client of s.sseClients) {
        try {
          client.write(': ping\n\n');
        } catch (e) {
          s.sseClients.delete(client);
        }
      }
      if (s.processActive && s.status !== 'running') {
        const idleMs = now - s.lastActivityAt;
        const limit = s.sseClients.size > 0 ? IDLE_CLOSE_WITH_CLIENT_MS : IDLE_CLOSE_NO_CLIENT_MS;
        if (idleMs > limit) {
          log('[ag] auto-releasing idle process [' + s.id + '] after ' + Math.round(idleMs / 1000) + 's');
          releaseProcess(s, false);
        }
      }
    }
  }, SSE_HEARTBEAT_MS);
  if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();

  loadPersistedSessions();
  loadReadState();

  function isRoleSessionBusy(roleId) {
    const cleanRole = String(roleId || '').trim().toLowerCase();
    if (!cleanRole) return false;
    for (const s of sessions.values()) {
      if (!s || s.status !== 'running') continue;
      if (String(s.projectId || '').trim().toLowerCase() === cleanRole) return true;
    }
    return false;
  }

  function listSubprojectInboxesForWatcher() {
    const studioRoot = getPrimaryStudioRoot();
    if (!studioRoot) return [];
    const brains = memoryArchiveMod.discoverStudioBrains(studioRoot) || [];
    const out = [];
    for (const b of brains) {
      if (!b || b.isCore || !b.project || !b.dir) continue;
      const roleId = 'PM_Ops_' + b.project;
      const relBrain = b.relativeBrainPath || b.name || (b.project + '/SimpleFileBrain');
      out.push({
        project: b.project,
        roleId,
        inboxDir: path.join(b.dir, 'Agent_Inbox'),
        displayPath: relBrain + '/Agent_Inbox/inbox-' + roleId + '.md',
      });
    }
    return out;
  }

  function getDriverSlotStateForWatcher(projectName) {
    const prj = String(projectName || '').trim();
    const slot = prj ? projectDriverSlots.get(prj) : autoDriver;
    if (!slot) return { running: false, reviewRoleId: '' };
    const st = slot.getStatus && slot.getStatus().state;
    return {
      running: Boolean(st && st.status === 'RUNNING'),
      reviewRoleId: (st && st.reviewRoleId) || (prj ? ('PM_Ops_' + prj) : 'PM_Ops'),
    };
  }

  const idleWatcherDisableTimer = opts.disableIdleInboxWatcher != null
    ? Boolean(opts.disableIdleInboxWatcher)
    : Boolean(opts.disableAutoDriverTimer && !opts.idleWatcherIntervalMs);
  const idleWatcherStateFile = opts.idleWatcherStateFile || (
    opts.sessionsFile
      ? path.join(path.dirname(opts.sessionsFile), 'idle-inbox-watcher-state.json')
      : path.join(ROOT_DIR, 'tmp', 'idle-inbox-watcher-state.json')
  );
  const idleInboxWatcher = idleWatcherMod.createIdleInboxWatcher({
    stateFile: idleWatcherStateFile,
    disablePersistence: Boolean(opts.disablePersistence) && !opts.idleWatcherStateFile,
    disableTimer: idleWatcherDisableTimer,
    intervalMs: opts.idleWatcherIntervalMs,
    wakeExistingProposalsOnColdStart: opts.wakeExistingProposalsOnColdStart,
    nowFn: opts.nowFn,
    log,
    flowLogger,
    getCoreInboxDir: getInboxDir,
    listSubprojectInboxes: listSubprojectInboxesForWatcher,
    getDriverSlotState: getDriverSlotStateForWatcher,
    hasRoleSession: hasMappedRoleSession,
    isRoleBusy: isRoleSessionBusy,
    dispatchWake: ({ roleId, prompt }) => {
      try {
        if (isRoleSessionBusy(roleId)) {
          return { ok: false, status: 'skipped-busy', reason: '目标角色会话正在执行中' };
        }
        const { targetSession } = resolveOrCreateRoleSession(roleId);
        if (!targetSession) return { ok: false, status: 'unmapped', reason: '未找到目标角色会话' };
        if (targetSession.status === 'running') {
          return { ok: false, status: 'skipped-busy', reason: '目标角色会话正在执行中' };
        }
        sendUserMessage(targetSession, prompt);
        return { ok: true, status: 'woken', sessionId: targetSession.id };
      } catch (e) {
        return { ok: false, status: 'dispatch-failed', reason: (e && e.message) || String(e) };
      }
    },
  });
  idleInboxWatcher.start();

  // 优雅空闲重载：监听 tmp/reload-proxy.flag，等待全部活跃会话与全部 auto-driver 槽位自然闲置后再落盘退出，由 watchdog 拉起新进程
  // 若有任意 Agent 或 auto-driver 在忙，默认每 60 秒（1 分钟）复查一次，绝不超时强杀（仅当显式写入 force: true 时才强制重载）
  const adapterStartedAt = Date.now();
  const reloadFlagFile = opts.reloadFlagFile || path.join(ROOT_DIR, 'tmp', 'reload-proxy.flag');
  const reloadWatcherEnabled = !opts.disableReloadWatcher && (!opts.disablePersistence || Boolean(opts.reloadFlagFile));
  const reloadPollMs = opts.reloadPollMs != null ? Number(opts.reloadPollMs) : 1500;
  const reloadBusyRetryMs = opts.reloadBusyRetryMs != null
    ? Number(opts.reloadBusyRetryMs)
    : (opts.reloadPollMs != null ? Number(opts.reloadPollMs) : 60000);
  const reloadSettleMs = opts.reloadSettleMs != null ? Number(opts.reloadSettleMs) : 1200;
  const reloadExitFn = typeof opts.exitFn === 'function' ? opts.exitFn : (code) => process.exit(code);
  let reloadFirstSeenAt = 0;
  let reloadNextCheckAt = 0;
  let reloadRetryCount = 0;
  let reloadTriggered = false;
  let reloadSettleTimer = null;
  let pendingReloadState = { pending: false };

  function getReloadBusyInfo() {
    const runningSessionIds = [];
    for (const s of sessions.values()) {
      if (s && s.status === 'running') {
        runningSessionIds.push(s.id);
      }
    }
    const activeDriverSlots = [];
    try {
      const coreSt = autoDriver && typeof autoDriver.getStatus === 'function' ? autoDriver.getStatus() : null;
      if (coreSt && coreSt.state && coreSt.state.status === 'RUNNING') {
        activeDriverSlots.push('core');
      }
      for (const [prjKey, drv] of projectDriverSlots.entries()) {
        const st = drv && typeof drv.getStatus === 'function' ? drv.getStatus() : null;
        if (st && st.state && st.state.status === 'RUNNING') {
          activeDriverSlots.push(prjKey);
        }
      }
    } catch (e) {}
    return {
      busy: runningSessionIds.length > 0 || activeDriverSlots.length > 0,
      busyCount: runningSessionIds.length,
      runningSessionIds,
      activeDriverSlots,
    };
  }

  function getPendingReloadState() {
    return Object.assign({}, pendingReloadState);
  }

  function checkGracefulReloadFlag() {
    if (!reloadWatcherEnabled || reloadTriggered) return;
    try {
      if (!fs.existsSync(reloadFlagFile)) {
        reloadFirstSeenAt = 0;
        reloadNextCheckAt = 0;
        reloadRetryCount = 0;
        pendingReloadState = { pending: false };
        return;
      }
      const raw = fs.readFileSync(reloadFlagFile, 'utf8').trim();
      let parsed = null;
      let reqAt = 0;
      if (raw) {
        try {
          const obj = JSON.parse(raw);
          if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
            parsed = obj;
          }
        } catch (e) {
          // 兼容纯文本 reload-proxy.flag，回退取文件 mtimeMs 防漏重载
          parsed = null;
        }
      }
      if (parsed) {
        if (parsed.consumedAt) {
          pendingReloadState = { pending: false };
          return;
        }
        reqAt = Number(parsed.requestedAt) || 0;
        if (!reqAt) {
          reqAt = Number(fs.statSync(reloadFlagFile).mtimeMs) || 0;
          parsed = Object.assign({}, parsed, { requestedAt: reqAt });
        }
      } else {
        // 纯文本或空文件：以文件最后修改时间 mtimeMs 作为请求时间，消费后会规范回写为带 consumedAt 的 JSON 避免死循环
        reqAt = Number(fs.statSync(reloadFlagFile).mtimeMs) || 0;
        parsed = { requestedAt: reqAt, reason: raw || 'plain-text/empty reload flag' };
      }
      if (reqAt < adapterStartedAt - 5000) return;

      const now = Date.now();
      const forceNow = Boolean(parsed && parsed.force === true);
      if (!reloadFirstSeenAt) {
        reloadFirstSeenAt = now;
        reloadNextCheckAt = 0;
        reloadRetryCount = 0;
      }
      if (!forceNow && reloadNextCheckAt > now) {
        return;
      }

      const busyInfo = getReloadBusyInfo();
      if (busyInfo.busy && !forceNow) {
        reloadRetryCount += 1;
        reloadNextCheckAt = now + reloadBusyRetryMs;
        pendingReloadState = {
          pending: true,
          reason: String((parsed && parsed.reason) || ''),
          requestedAt: reqAt,
          firstSeenAt: reloadFirstSeenAt,
          retryCount: reloadRetryCount,
          retryIntervalMs: reloadBusyRetryMs,
          nextCheckAt: reloadNextCheckAt,
          busyCount: busyInfo.busyCount,
          activeDriverSlots: busyInfo.activeDriverSlots.slice(),
        };
        log(
          '[ag] reload deferred (check #' + reloadRetryCount + '): ' +
          'busySessions=' + busyInfo.busyCount +
          ', activeDrivers=[' + busyInfo.activeDriverSlots.join(',') + ']' +
          '; next check in ' + Math.round(reloadBusyRetryMs / 1000) + 's'
        );
        return;
      }

      reloadTriggered = true;
      pendingReloadState = { pending: false };
      const finalizeReload = () => {
        if (!forceNow) {
          const recheck = getReloadBusyInfo();
          if (recheck.busy) {
            reloadTriggered = false;
            reloadRetryCount += 1;
            reloadNextCheckAt = Date.now() + reloadBusyRetryMs;
            pendingReloadState = {
              pending: true,
              reason: String((parsed && parsed.reason) || ''),
              requestedAt: reqAt,
              firstSeenAt: reloadFirstSeenAt,
              retryCount: reloadRetryCount,
              retryIntervalMs: reloadBusyRetryMs,
              nextCheckAt: reloadNextCheckAt,
              busyCount: recheck.busyCount,
              activeDriverSlots: recheck.activeDriverSlots.slice(),
            };
            log('[ag] reload aborted during settle window: agent became busy again, next check in ' + Math.round(reloadBusyRetryMs / 1000) + 's');
            return;
          }
        }
        try {
          const consumedPayload = Object.assign({}, parsed, {
            consumedAt: Date.now(),
            forcedByTimeout: false,
            forcedByFlag: Boolean(forceNow && busyInfo.busy),
            deferredChecks: reloadRetryCount,
          });
          atomicStore.atomicWriteFileSync(reloadFlagFile, JSON.stringify(consumedPayload, null, 2), { encoding: 'utf8' });
        } catch (e) {}
        persistSessions(true);
        persistReadState(true);
        flowLogger.appendEventSync({
          scope: '系统',
          action: '重载',
          summary: '消费 reload-proxy.flag，执行优雅空闲重载（deferredChecks=' + reloadRetryCount + '，forced=' + Boolean(forceNow && busyInfo.busy) + '，reason=' + String((parsed && parsed.reason) || '-') + '）',
        });
        log('[ag] graceful idle-exit reload executing (deferredChecks=' + reloadRetryCount + ', forced=' + Boolean(forceNow && busyInfo.busy) + ')');
        reloadExitFn(0);
      };
      if (reloadSettleMs > 0) {
        reloadSettleTimer = setTimeout(finalizeReload, reloadSettleMs);
        if (typeof reloadSettleTimer.unref === 'function') reloadSettleTimer.unref();
      } else {
        finalizeReload();
      }
    } catch (e) {}
  }

  const reloadTimer = reloadWatcherEnabled ? setInterval(checkGracefulReloadFlag, reloadPollMs) : null;
  if (reloadTimer && typeof reloadTimer.unref === 'function') reloadTimer.unref();

  const handleRequest = createAgHttpHandler({
    AG_WEB_ASSETS,
    ALLOWED_MODES,
    MAX_PENDING_QUEUE,
    ROOT_DIR,
    UUID_RE,
    acknowledgeConversationRead,
    addWorkspaceProject,
    agyAccount,
    appendMessage,
    autoDriver,
    broadcast,
    broadcastQueue,
    buildDesktopResumePrompt,
    buildHandoffMarkdown,
    buildWorkspacesList,
    canLaunchDsh,
    cancelPendingAutoRetry,
    compactMessageForWire,
    createSession,
    discoverFederatedStudios,
    dshWebClient,
    ensureDshSsePoller,
    ensureLatestHistoryLoaded,
    execNodeScript,
    experimentLabel,
    experimentMode,
    findBestConversationForProject,
    flowLogger,
    formatSyncDocDisplayPath,
    getAgyVersion,
    getBusRoleMeta,
    getDefaultHarness,
    getDriverSlot,
    getExternalHarnessGroups,
    getExtraDirs,
    getHiddenConversationSet,
    getInboxDir,
    getPendingReloadState,
    getProjects,
    getProjectsForSlot,
    getReadStatePayload,
    getSessionFileRoots,
    getSyncFileForSession,
    harnessRegistry,
    hydrateSessionFromTranscript,
    idleInboxWatcher,
    importDesktopConversationToCli,
    interruptAndSendContent,
    isSessionInternalGhost,
    listAllDriverSlots,
    listCliConversations,
    listCliDiskConversations,
    listDesktopConversations,
    loadConfig,
    loadTranscriptMessages,
    log,
    memoryArchiver,
    mutateAntigravityConfig,
    normalizeCwdKey,
    openDirFn,
    opts,
    persistSessions,
    readCliMetadataCache,
    readSessionProfile,
    readUiBundle,
    readWebAssetBundle,
    refreshDshLiveStatusMap,
    releaseProcess,
    removeWorkspaceById,
    removeWorkspaceProject,
    renderHubHtml,
    resolveAgyBin,
    resolveFederatedRoleEntry,
    resolveOrCreateRoleSession,
    resolveSessionFileRoot,
    resolveSkillScript,
    resolveVirtualDshRoleProject,
    schedulePendingQueueDrain,
    sendUserMessage,
    serializePendingQueue,
    serializeSession,
    serializeSessionSummary,
    serializeSessionWindow,
    sessions,
    setConversationHidden,
    setDefaultHarness,
    setDefaultWorkspace,
    shouldUseDshWebRpc,
    spawnMissingRoleSessions,
    stopDshSsePoller,
    switchSessionHarness,
    syncDshSessionFromWebRpc,
    ttsService,
    writeSessionProfile,
  });

  function shutdown() {
    agyAccount.shutdown();
    idleInboxWatcher.shutdown();
    autoDriver.shutdown();
    for (const t of upwardWakeTimers) {
      clearTimeout(t);
    }
    upwardWakeTimers.clear();
    for (const slot of projectDriverSlots.values()) {
      try { slot.shutdown(); } catch (e) {}
    }
    projectDriverSlots.clear();
    if (subprojectCmdTimer) clearInterval(subprojectCmdTimer);
    memoryArchiver.shutdown();
    clearInterval(heartbeatTimer);
    if (reloadTimer) clearInterval(reloadTimer);
    if (reloadSettleTimer) clearTimeout(reloadSettleTimer);
    for (const timer of dshSsePollers.values()) {
      clearInterval(timer);
    }
    dshSsePollers.clear();
    for (const s of sessions.values()) {
      cancelPendingAutoRetry(s, true);
      releaseProcess(s, false);
    }
    persistSessions(true);
    persistReadState(true);
  }

  return {
    handleRequest,
    shutdown,
    _internal: {
      sessions,
      autoDriver,
      getDriverSlot,
      listAllDriverSlots,
      discoverFederatedStudios,
      idleInboxWatcher,
      flowLogger,
      agyAccount,
      handleCoreDriverStop,
      handleSubprojectDriverStop,
      readSessionProfile,
      writeSessionProfile,
      getSessionProfileKey,
      sessionProfilesDir,
      getReadStatePayload,
      getPendingReloadState,
      getReloadBusyInfo,
      checkGracefulReloadFlag,
      acknowledgeConversationRead,
      memoryArchiver,
      cliDataDir,
      desktopDataDir,
      getExtraDirs,
      handleStreamEvent,
      createSession,
      sendUserMessage,
      listDesktopConversations,
      listCliDiskConversations,
      findBestConversationForProject,
      importDesktopConversationToCli,
      loadTranscriptMessages,
      buildAgyArgs,
      buildHandoffMarkdown,
      buildDesktopResumePrompt,
      parseModelsOutput,
      parseConversationsOutput,
      harnessRegistry,
      openAiCompatClient,
    },
  };
}

module.exports = {
  createAntigravityAdapter,
  parseModelsOutput,
  parseConversationsOutput,
  parsePbtxtTitle,
  parsePbtxtTags,
  extractUserPromptText,
  parseTranscriptJsonl,
  extractLinesByIndexFromFile,
  collectTruncatedContentLineIndices,
  matchProjectForText,
  sliceSessionMessages,
  searchSessionMessages,
  buildSessionOutline,
  sanitizePersistedMessages,
  formatDurationLabel,
  formatTokenLabel,
  resolveTurnDurationSeconds,
  computeTurnUsage,
  buildSlashCommandReply,
  sanitizeSessionProfileKey,
  normalizeSessionScrollAnchor,
  normalizeSessionProfile,
  mergeSessionProfilePatch,
  buildAgyArgs,
  buildCleanAgyEnv,
};
