'use strict';

const fs = require('fs');
const path = require('path');
const atomicStore = require('../atomic-file-store');
const {
  sanitizeSessionProfileKey,
  normalizeSessionProfile,
  mergeSessionProfilePatch,
} = require('./http-utils');
const { sanitizePersistedMessages } = require('./transcript-utils');

function createPersistenceManager(ctx) {
  const {
    opts,
    sessionsFile,
    readStateFile,
    sessionProfilesDir,
    sessionProfileCache,
    sessions,
    MAX_SESSIONS,
    MAX_PERSISTED_MESSAGES,
    MAX_MESSAGES_PER_SESSION,
    ALLOWED_MODES,
    getLog,
    getHarnessRegistry,
    getIsDshRole,
    getIsSessionInternalGhost,
    getReadCliMetadataCache,
    getNormalizePendingQueue,
    getSerializeSession,
  } = ctx;
  let persistTimer = null;
  let persistDirty = false;
  let persistInFlight = false;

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
            getLog()('[ag] writeSessionProfile error (' + primaryKey + '): ' + (err && err.message ? err.message : String(err)));
          });
        } catch (e) {
          getLog()('[ag] writeSessionProfile mkdir/write error: ' + e.message);
        }
      }
    }
    return next;
  }

  function buildPersistedSessionsJson() {
    const list = Array.from(sessions.values())
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_SESSIONS)
      .map((s) => {
        const obj = getSerializeSession()(s);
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
      getLog()('[ag] persistSessions serialize error: ' + e.message);
      return;
    }
    atomicStore.atomicWriteFile(sessionsFile, payload, { encoding: 'utf8' })
      .catch((e) => {
        getLog()('[ag] persistSessions error: ' + (e && e.message));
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
        getLog()('[ag] persistSessions error: ' + e.message);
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
        getLog()('[ag] persistReadState error: ' + (e && e.message));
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
        getLog()('[ag] persistReadState sync error: ' + e.message);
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
      getLog()('[ag] loadReadState error: ' + e.message);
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
      const metaMap = getReadCliMetadataCache()();
      let skippedInternal = 0;
      for (const item of arr) {
        if (!item || !item.id || !item.cwd) continue;
        if (getIsSessionInternalGhost()(item, metaMap)) {
          skippedInternal++;
          continue;
        }
        const s = {
          id: String(item.id),
          projectId: String(item.projectId || ''),
          projectName: String(item.projectName || item.projectId || ''),
          cwd: String(item.cwd),
          conversationId: String(item.conversationId || ''),
          engine: getHarnessRegistry().normalizeHarnessId(item.engine, getIsDshRole()(item.projectId, null) ? 'dsh' : 'agy'),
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
          pendingQueue: getNormalizePendingQueue()(item.pendingQueue),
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
        getLog()('[ag] purged ' + skippedInternal + ' internal/orphan ghost sessions on startup');
        persistSessions(true);
      }
      getLog()('[ag] restored ' + sessions.size + ' adapter sessions');
    } catch (e) {
      getLog()('[ag] loadPersistedSessions error: ' + e.message);
    }
  }


  return {
    getSessionProfileKey,
    getSessionProfileFilePath,
    readSessionProfileFromDisk,
    readSessionProfile,
    writeSessionProfile,
    buildPersistedSessionsJson,
    persistSessions,
    persistReadState,
    loadReadState,
    getReadStatePayload,
    acknowledgeConversationRead,
    loadPersistedSessions,
  };
}

module.exports = { createPersistenceManager };
