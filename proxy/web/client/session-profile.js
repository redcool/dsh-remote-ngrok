(function(global) {
  'use strict';

  function createSessionProfileController(deps) {
    var state = deps.state;
    var api = deps.api;
    var elChat = deps.elChat;
    var elChatStream = deps.elChatStream;
    var isNearBottom = deps.isNearBottom;

  // ===== 逐会话独立配置文件管理（前端独立 key + 后端 proxy/session-profiles/<key>.json 双层同步） =====
  var LEGACY_SCROLL_POS_STORAGE_KEY = 'ag_chat_scroll_pos_v1';
  var SESSION_PROFILE_KEY_PREFIX = 'ag_sess_profile_v1:';
  var SCROLL_POS_TTL_MS = 30 * 24 * 3600 * 1000;
  var scrollPosSaveTimer = null;
  var profileSyncTimers = {};
  var profileSyncPending = {};

  function sanitizeProfileKeyClient(rawKey) {
    return String(rawKey || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '').slice(0, 96);
  }

  function resolveSessionProfileKey(sid, sessObj) {
    var convId = '';
    if (sessObj && sessObj.conversationId) {
      convId = sessObj.conversationId;
    } else if (state.activeSession && state.activeSession.id === sid && state.activeSession.conversationId) {
      convId = state.activeSession.conversationId;
    } else if (state.sessionCache && state.sessionCache[sid] && state.sessionCache[sid].snap && state.sessionCache[sid].snap.conversationId) {
      convId = state.sessionCache[sid].snap.conversationId;
    } else if (Array.isArray(state.sessions)) {
      for (var i = 0; i < state.sessions.length; i++) {
        if (state.sessions[i] && state.sessions[i].id === sid && state.sessions[i].conversationId) {
          convId = state.sessions[i].conversationId;
          break;
        }
      }
    }
    return sanitizeProfileKeyClient(convId) || sanitizeProfileKeyClient(sid);
  }

  function readRawProfileKey(safeKey) {
    if (!safeKey) return null;
    try {
      var raw = localStorage.getItem(SESSION_PROFILE_KEY_PREFIX + safeKey);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object') ? parsed : null;
    } catch (e) {
      return null;
    }
  }

  function writeRawProfileKey(safeKey, prof) {
    if (!safeKey || !prof) return;
    try {
      localStorage.setItem(SESSION_PROFILE_KEY_PREFIX + safeKey, JSON.stringify(prof));
    } catch (e) {}
  }

  function loadLegacyScrollPosForSid(sid) {
    if (!sid) return null;
    try {
      var raw = localStorage.getItem(LEGACY_SCROLL_POS_STORAGE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;
      var rec = parsed[sid];
      return (rec && typeof rec === 'object') ? rec : null;
    } catch (e) {
      return null;
    }
  }

  function loadSessionProfile(sid, sessObj) {
    if (!sid) return null;
    var primaryKey = resolveSessionProfileKey(sid, sessObj);
    var sidKey = sanitizeProfileKeyClient(sid);
    var prof = readRawProfileKey(primaryKey);
    if (!prof && sidKey && sidKey !== primaryKey) {
      prof = readRawProfileKey(sidKey);
    }
    if (!prof) {
      var legacyScroll = loadLegacyScrollPosForSid(sid);
      var legacyDraft = '';
      try { legacyDraft = localStorage.getItem('ag_draft_' + sid) || ''; } catch (e) {}
      if (legacyScroll || legacyDraft) {
        prof = {
          version: 1,
          sessionKey: primaryKey || sidKey,
          updatedAt: Date.now(),
          scroll: legacyScroll ? {
            mid: legacyScroll.mid || '',
            idx: typeof legacyScroll.idx === 'number' ? legacyScroll.idx : -1,
            relTop: typeof legacyScroll.relTop === 'number' ? legacyScroll.relTop : 0,
            atBottom: Boolean(legacyScroll.atBottom),
            savedAt: Number(legacyScroll.savedAt) || Date.now()
          } : null,
          draft: legacyDraft,
          ui: {}
        };
        if (primaryKey) writeRawProfileKey(primaryKey, prof);
      }
    }
    if (!prof) {
      prof = {
        version: 1,
        sessionKey: primaryKey || sidKey,
        updatedAt: 0,
        scroll: null,
        draft: '',
        ui: {}
      };
    }
    if (!prof.ui || typeof prof.ui !== 'object') prof.ui = {};
    return prof;
  }

  function mergeServerSessionProfile(sid, serverProf, sessObj) {
    if (!sid || !serverProf || typeof serverProf !== 'object') return loadSessionProfile(sid, sessObj);
    var primaryKey = resolveSessionProfileKey(sid, sessObj);
    var localProf = loadSessionProfile(sid, sessObj);
    var merged = {
      version: 1,
      sessionKey: primaryKey || serverProf.sessionKey || localProf.sessionKey || sid,
      updatedAt: Math.max(Number(localProf.updatedAt) || 0, Number(serverProf.updatedAt) || 0),
      scroll: localProf.scroll || null,
      draft: localProf.draft || '',
      ui: Object.assign({}, serverProf.ui || {}, localProf.ui || {})
    };
    var locScrollTs = (localProf.scroll && Number(localProf.scroll.savedAt)) || 0;
    var srvScrollTs = (serverProf.scroll && Number(serverProf.scroll.savedAt)) || 0;
    if (serverProf.scroll && srvScrollTs > locScrollTs) {
      merged.scroll = serverProf.scroll;
    }
    if (!merged.draft && typeof serverProf.draft === 'string' && serverProf.draft) {
      if ((Number(serverProf.updatedAt) || 0) >= (Number(localProf.updatedAt) || 0)) {
        merged.draft = serverProf.draft;
      }
    }
    if (primaryKey) writeRawProfileKey(primaryKey, merged);
    return merged;
  }

  function flushSessionProfileSync(sid, useKeepalive) {
    if (!sid) return;
    if (profileSyncTimers[sid]) {
      clearTimeout(profileSyncTimers[sid]);
      delete profileSyncTimers[sid];
    }
    var patch = profileSyncPending[sid];
    if (!patch) return;
    delete profileSyncPending[sid];
    var url = '/ag/api/sessions/' + encodeURIComponent(sid) + '/profile';
    var bodyStr = JSON.stringify(patch);
    try {
      fetch(url, {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: bodyStr,
        keepalive: Boolean(useKeepalive)
      }).catch(function() {});
    } catch (e) {}
  }

  function updateSessionProfile(sid, patch, opts) {
    if (!sid || !patch || typeof patch !== 'object') return null;
    var o = opts || {};
    var sessObj = o.sessObj || (state.activeSession && state.activeSession.id === sid ? state.activeSession : null);
    var primaryKey = resolveSessionProfileKey(sid, sessObj);
    var cur = loadSessionProfile(sid, sessObj);
    var next = {
      version: 1,
      sessionKey: primaryKey || cur.sessionKey || sid,
      updatedAt: Date.now(),
      scroll: cur.scroll || null,
      draft: typeof cur.draft === 'string' ? cur.draft : '',
      ui: Object.assign({}, cur.ui || {})
    };
    if (Object.prototype.hasOwnProperty.call(patch, 'scroll')) {
      next.scroll = patch.scroll;
    }
    if (typeof patch.draft === 'string') {
      next.draft = patch.draft;
    }
    if (patch.ui && typeof patch.ui === 'object') {
      next.ui = Object.assign({}, next.ui, patch.ui);
    }
    if (primaryKey) writeRawProfileKey(primaryKey, next);

    if (!o.localOnly) {
      var prevPending = profileSyncPending[sid] || {};
      var mergedPatch = Object.assign({}, prevPending, patch);
      if (prevPending.ui || patch.ui) {
        mergedPatch.ui = Object.assign({}, prevPending.ui || {}, patch.ui || {});
      }
      profileSyncPending[sid] = mergedPatch;
      if (o.syncNow) {
        flushSessionProfileSync(sid, Boolean(o.keepalive));
      } else {
        if (profileSyncTimers[sid]) clearTimeout(profileSyncTimers[sid]);
        profileSyncTimers[sid] = setTimeout(function() {
          flushSessionProfileSync(sid, false);
        }, 420);
      }
    }
    return next;
  }

  function cancelPendingScrollPosSave() {
    if (scrollPosSaveTimer) {
      clearTimeout(scrollPosSaveTimer);
      scrollPosSaveTimer = null;
    }
  }

  function captureReadingAnchor() {
    if (!elChat || !elChatStream) return null;
    var atBottom = isNearBottom();
    var nodes = elChatStream.querySelectorAll('.msg[data-mid]');
    if (!nodes.length) return null;
    var chatRect = elChat.getBoundingClientRect();
    var bestNode = null;
    for (var i = 0; i < nodes.length; i++) {
      var r = nodes[i].getBoundingClientRect();
      if (r.bottom > chatRect.top + 4 && r.top < chatRect.bottom) {
        bestNode = nodes[i];
        break;
      }
    }
    if (!bestNode) bestNode = nodes[0];
    var mid = bestNode ? (bestNode.getAttribute('data-mid') || '') : '';
    var rawIdx = bestNode ? parseInt(bestNode.getAttribute('data-idx'), 10) : -1;
    var relTop = bestNode ? (bestNode.getBoundingClientRect().top - chatRect.top) : 0;
    return {
      mid: mid,
      idx: isNaN(rawIdx) ? -1 : rawIdx,
      relTop: Math.round(relTop * 10) / 10,
      atBottom: atBottom,
      savedAt: Date.now()
    };
  }

  function saveSessionScrollPos(sid, forceAtBottom, syncNow, useKeepalive) {
    if (!sid || state.activeId !== sid || state.renderedSessionId !== sid) return;
    if (state.switchingLock || state.win.loading) return;
    if (!state.activeSession || state.activeSession.id !== sid) return;
    if (!state.activeSession.messages || !state.activeSession.messages.length) return;
    var anchor = captureReadingAnchor();
    if (!anchor) return;
    if (forceAtBottom) anchor.atBottom = true;
    updateSessionProfile(sid, { scroll: anchor }, {
      sessObj: state.activeSession,
      syncNow: Boolean(syncNow),
      keepalive: Boolean(useKeepalive)
    });
  }

  function loadSessionScrollPos(sid, sessObj) {
    if (!sid) return null;
    var prof = loadSessionProfile(sid, sessObj);
    var rec = prof && prof.scroll;
    if (!rec || typeof rec !== 'object') return null;
    if (rec.savedAt && (Date.now() - Number(rec.savedAt)) > SCROLL_POS_TTL_MS) return null;
    return rec;
  }

  function scheduleSaveSessionScrollPos() {
    if (!state.activeId || state.switchingLock || state.win.loading) return;
    if (state.renderedSessionId !== state.activeId) return;
    if (Date.now() < state.suppressScrollSaveUntil) return;
    cancelPendingScrollPosSave();
    var sid = state.activeId;
    scrollPosSaveTimer = setTimeout(function() {
      scrollPosSaveTimer = null;
      if (state.activeId === sid && state.renderedSessionId === sid && !state.switchingLock && !state.win.loading) {
        saveSessionScrollPos(sid, false, false, false);
      }
    }, 180);
  }


    return {
      sanitizeProfileKeyClient: sanitizeProfileKeyClient,
      resolveSessionProfileKey: resolveSessionProfileKey,
      loadSessionProfile: loadSessionProfile,
      mergeServerSessionProfile: mergeServerSessionProfile,
      flushSessionProfileSync: flushSessionProfileSync,
      updateSessionProfile: updateSessionProfile,
      cancelPendingScrollPosSave: cancelPendingScrollPosSave,
      captureReadingAnchor: captureReadingAnchor,
      saveSessionScrollPos: saveSessionScrollPos,
      loadSessionScrollPos: loadSessionScrollPos,
      scheduleSaveSessionScrollPos: scheduleSaveSessionScrollPos
    };
  }

  global.AgSessionProfile = { create: createSessionProfileController };
})(window);
