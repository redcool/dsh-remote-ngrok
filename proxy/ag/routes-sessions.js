'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const atomicStore = require('../atomic-file-store');
const { ALLOWED_EFFORTS, UPLOAD_IMAGE_EXT_BY_MIME, MAX_UPLOAD_IMAGE_BYTES, readJsonBody, sendJson, formatLocalTime } = require('./http-utils');
const { DEFAULT_WINDOW_LIMIT, sliceSessionMessages, searchSessionMessages, buildSessionOutline } = require('./transcript-utils');

async function handleSessionRoutes(req, res, u, p, ctx) {
  const {
    ALLOWED_MODES,
    MAX_PENDING_QUEUE,
    ROOT_DIR,
    UUID_RE,
    appendMessage,
    broadcast,
    broadcastQueue,
    buildDesktopResumePrompt,
    buildHandoffMarkdown,
    cancelPendingAutoRetry,
    compactMessageForWire,
    dshWebClient,
    ensureDshSsePoller,
    ensureLatestHistoryLoaded,
    formatSyncDocDisplayPath,
    getSyncFileForSession,
    harnessRegistry,
    hydrateSessionFromTranscript,
    importDesktopConversationToCli,
    interruptAndSendContent,
    log,
    persistSessions,
    readSessionProfile,
    releaseProcess,
    resolveEffectiveSessionModel,
    saveRoleDefaultModel,
    schedulePendingQueueDrain,
    sendUserMessage,
    serializePendingQueue,
    serializeSession,
    serializeSessionSummary,
    serializeSessionWindow,
    sessions,
    setConversationHidden,
    shouldUseDshWebRpc,
    stopDshSsePoller,
    switchSessionHarness,
    syncDshSessionFromWebRpc,
    writeSessionProfile,
  } = ctx;

  const m = /^\/ag\/api\/sessions\/([a-zA-Z0-9_-]+)(?:\/(events|message|messages|queue|search|outline|profile|cancel|interrupt-send|upload-image|release|settings|harness|dsh-permission|sync-desktop|sync-doc|handoff)(?:\/([a-zA-Z0-9_-]+)(?:\/(interrupt|send))?)?)?$/.exec(p);
  if (m) {
    const sid = m[1];
    const action = m[2] || '';
    const subId = m[3] || '';
    const subAction = m[4] || '';
    const s = sessions.get(sid);
    if (!s) {
      sendJson(res, 404, { error: '会话不存在或已删除' });
      return true;
    }

    if (!action && req.method === 'GET') {
      res.__tag = 'ag-api';
      ensureLatestHistoryLoaded(s);
      if (s.engine === 'dsh' && !s.proc) {
        await syncDshSessionFromWebRpc(s, { broadcast: false });
      }
      const rawLimit = u.searchParams.get('limit');
      const compactTools = u.searchParams.get('compactTools') === '1' || u.searchParams.get('compactTools') === 'true';
      const withOutline = u.searchParams.get('withOutline') === '1' || u.searchParams.get('withOutline') === 'true';
      const sessionObj = rawLimit
        ? serializeSessionWindow(s, rawLimit, { compactTools })
        : serializeSession(s, { compactTools });
      const payload = { session: sessionObj, profile: readSessionProfile(s) };
      if (withOutline) payload.outline = buildSessionOutline(s.messages);
      sendJson(res, 200, payload);
      return true;
    }

    if (action === 'profile' && req.method === 'GET') {
      res.__tag = 'ag-api';
      sendJson(res, 200, { ok: true, sessionId: s.id, profile: readSessionProfile(s) });
      return true;
    }

    if (action === 'profile' && (req.method === 'PATCH' || req.method === 'PUT' || req.method === 'POST')) {
      res.__tag = 'ag-api';
      const body = await readJsonBody(req);
      const profile = writeSessionProfile(s, body && typeof body === 'object' ? body : {});
      sendJson(res, 200, { ok: true, sessionId: s.id, profile });
      return true;
    }

    if (action === 'messages' && req.method === 'GET') {
      res.__tag = 'ag-api';
      ensureLatestHistoryLoaded(s);
      const compactTools = u.searchParams.get('compactTools') === '1' || u.searchParams.get('compactTools') === 'true';
      const sliced = sliceSessionMessages(s.messages, {
        before: u.searchParams.get('before'),
        after: u.searchParams.get('after'),
        around: u.searchParams.get('around'),
        limit: u.searchParams.get('limit') || DEFAULT_WINDOW_LIMIT,
      });
      if (compactTools) sliced.messages = sliced.messages.map(compactMessageForWire);
      sendJson(res, 200, Object.assign({ ok: true, sessionId: s.id }, sliced));
      return true;
    }

    if (action === 'search' && req.method === 'GET') {
      res.__tag = 'ag-api';
      ensureLatestHistoryLoaded(s);
      const q = u.searchParams.get('q') || '';
      const includeTools = u.searchParams.get('includeTools') === '1' || u.searchParams.get('includeTools') === 'true';
      const limit = u.searchParams.get('limit') || 150;
      const result = searchSessionMessages(s.messages, q, { includeTools, limit });
      sendJson(res, 200, Object.assign({ ok: true, sessionId: s.id }, result));
      return true;
    }

    if (action === 'outline' && req.method === 'GET') {
      res.__tag = 'ag-api';
      ensureLatestHistoryLoaded(s);
      const outline = buildSessionOutline(s.messages);
      sendJson(res, 200, Object.assign({ ok: true, sessionId: s.id }, outline));
      return true;
    }

    if (!action && req.method === 'DELETE') {
      res.__tag = 'ag-api';
      const shouldHide = u.searchParams.get('hide') === '1' || u.searchParams.get('hide') === 'true';
      const convIdToHide = shouldHide && s.conversationId ? s.conversationId : '';
      s._userCanceled = true;
      stopDshSsePoller(s.id);
      cancelPendingAutoRetry(s, true);
      releaseProcess(s, false);
      for (const client of s.sseClients) {
        try { client.end(); } catch (e) {}
      }
      s.sseClients.clear();
      sessions.delete(sid);
      if (convIdToHide) {
        setConversationHidden(convIdToHide, true);
      }
      persistSessions();
      sendJson(res, 200, { ok: true, hidden: Boolean(convIdToHide) });
      return true;
    }

    if (action === 'events' && req.method === 'GET') {
      res.__tag = 'ag-sse';
      if (req.socket && typeof req.socket.setTimeout === 'function') req.socket.setTimeout(0);
      if (typeof res.setTimeout === 'function') res.setTimeout(0);
      const skipSnapshot = u.searchParams.get('skipSnapshot') === '1' || u.searchParams.get('skipSnapshot') === 'true';
      const compactTools = u.searchParams.get('compactTools') === '1' || u.searchParams.get('compactTools') === 'true';
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write('retry: 3000\n\n');
      if (!skipSnapshot) {
        ensureLatestHistoryLoaded(s);
        if (s.engine === 'dsh' && !s.proc) {
          await syncDshSessionFromWebRpc(s, { broadcast: false });
        }
        const rawLimit = u.searchParams.get('limit');
        const snapPayload = u.searchParams.get('full') === '1'
          ? serializeSession(s, { compactTools })
          : serializeSessionWindow(s, rawLimit || DEFAULT_WINDOW_LIMIT, { compactTools });
        res.write('event: snapshot\ndata: ' + JSON.stringify(snapPayload) + '\n\n');
      }
      s.sseClients.add(res);
      if (s.engine === 'dsh') {
        ensureDshSsePoller(s);
        if (skipSnapshot && !s.proc) {
          syncDshSessionFromWebRpc(s, { broadcast: true }).catch(() => {});
        }
      }
      req.on('close', () => {
        s.sseClients.delete(res);
        if (s.sseClients.size === 0) stopDshSsePoller(s.id);
      });
      return true;
    }

    if (action === 'message' && req.method === 'POST') {
      res.__tag = 'ag-api';
      const body = await readJsonBody(req);
      const msg = sendUserMessage(s, body && body.content);
      sendJson(res, 200, { ok: true, message: msg, assistantMessage: s.currentAssistantMsg, session: serializeSessionSummary(s) });
      return true;
    }

    if (action === 'queue') {
      res.__tag = 'ag-api';
      if (!Array.isArray(s.pendingQueue)) s.pendingQueue = [];
      if (!subId && req.method === 'GET') {
        sendJson(res, 200, { ok: true, pendingQueue: serializePendingQueue(s), queuePaused: Boolean(s._queuePaused), session: serializeSessionSummary(s) });
        return true;
      }
      if (!subId && req.method === 'POST') {
        const body = await readJsonBody(req);
        const content = String((body && body.content) || '').trim();
        if (!content) {
          sendJson(res, 400, { error: '消息不能为空' });
          return true;
        }
        if (body && body.sendIfIdle && s.status !== 'running' && s.pendingQueue.length === 0) {
          const msg = sendUserMessage(s, content);
          sendJson(res, 200, { ok: true, queued: false, message: msg, assistantMessage: s.currentAssistantMsg, pendingQueue: serializePendingQueue(s), queuePaused: false, session: serializeSessionSummary(s) });
          return true;
        }
        if (s.pendingQueue.length >= MAX_PENDING_QUEUE) {
          sendJson(res, 400, { error: '待接收队列已满（最多 ' + MAX_PENDING_QUEUE + ' 条）' });
          return true;
        }
        const now = Date.now();
        const item = {
          id: 'q_' + crypto.randomBytes(6).toString('hex'),
          content,
          createdAt: now,
          updatedAt: now,
          editing: false,
        };
        s.pendingQueue.push(item);
        if (s.status === 'running') s._queuePaused = false;
        persistSessions();
        broadcastQueue(s);
        sendJson(res, 200, { ok: true, queued: true, item, pendingQueue: serializePendingQueue(s), queuePaused: Boolean(s._queuePaused), session: serializeSessionSummary(s) });
        return true;
      }
      if (subId && !subAction && (req.method === 'PATCH' || req.method === 'PUT')) {
        const body = await readJsonBody(req);
        const item = s.pendingQueue.find((it) => it && it.id === subId);
        if (!item) {
          sendJson(res, 409, { error: '该待发请求已被 Agent 读取执行或已删除', consumed: true, pendingQueue: serializePendingQueue(s) });
          return true;
        }
        if (body && body.content !== undefined) {
          const nextContent = String(body.content || '').trim();
          if (!nextContent) {
            sendJson(res, 400, { error: '修改内容不能为空' });
            return true;
          }
          item.content = nextContent;
          item.updatedAt = Date.now();
        }
        if (body && typeof body.editing === 'boolean') {
          item.editing = body.editing;
        }
        persistSessions();
        broadcastQueue(s);
        if (body && body.editing === false && s._queueDrainPending && s.status === 'idle' && !s._queuePaused) {
          schedulePendingQueueDrain(s);
        }
        sendJson(res, 200, { ok: true, item: Object.assign({}, item), pendingQueue: serializePendingQueue(s), queuePaused: Boolean(s._queuePaused), session: serializeSessionSummary(s) });
        return true;
      }
      if (subId && !subAction && req.method === 'DELETE') {
        const idx = s.pendingQueue.findIndex((it) => it && it.id === subId);
        if (idx < 0) {
          sendJson(res, 409, { error: '该待发请求已被 Agent 读取执行或已删除', consumed: true, pendingQueue: serializePendingQueue(s) });
          return true;
        }
        s.pendingQueue.splice(idx, 1);
        if (s.pendingQueue.length === 0) {
          s._queuePaused = false;
          s._queueDrainPending = false;
        }
        persistSessions();
        broadcastQueue(s);
        if (s._queueDrainPending && s.status === 'idle' && !s._queuePaused && s.pendingQueue.length > 0) {
          schedulePendingQueueDrain(s);
        }
        sendJson(res, 200, { ok: true, deletedId: subId, pendingQueue: serializePendingQueue(s), queuePaused: Boolean(s._queuePaused), session: serializeSessionSummary(s) });
        return true;
      }
      if (subId && (subAction === 'interrupt' || subAction === 'send') && req.method === 'POST') {
        const idx = s.pendingQueue.findIndex((it) => it && it.id === subId);
        if (idx < 0) {
          sendJson(res, 409, { error: '该待发请求已被 Agent 读取执行或已删除', consumed: true, pendingQueue: serializePendingQueue(s) });
          return true;
        }
        const [item] = s.pendingQueue.splice(idx, 1);
        s._queuePaused = false;
        s._queueDrainPending = false;
        persistSessions();
        broadcastQueue(s);
        const result = await interruptAndSendContent(s, item.content);
        sendJson(res, 200, { ok: true, interrupted: result.interrupted, itemId: subId, message: result.message, assistantMessage: result.assistantMessage, pendingQueue: serializePendingQueue(s), queuePaused: false, session: serializeSessionSummary(s) });
        return true;
      }
      sendJson(res, 405, { error: '不支持的请求方法' });
      return true;
    }

    if (action === 'cancel' && req.method === 'POST') {
      res.__tag = 'ag-api';
      s._userCanceled = true;
      s._queueDrainPending = false;
      if (Array.isArray(s.pendingQueue) && s.pendingQueue.length > 0) {
        s._queuePaused = true;
      }
      const canceledRetry = cancelPendingAutoRetry(s, true);
      releaseProcess(s, true);
      if (s.engine === 'dsh' && !s.proc && s.conversationId && shouldUseDshWebRpc()) {
        dshWebClient.cancelSession(s.conversationId).catch(() => {});
      }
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
      let retryCancelNotice = null;
      if (canceledRetry) {
        retryCancelNotice = {
          id: 'm_' + crypto.randomBytes(6).toString('hex'),
          role: 'system',
          text: '⏹ 已手动取消待执行的自动重试。',
          ts: Date.now(),
        };
        appendMessage(s, retryCancelNotice);
      }
      broadcast(s, 'status', { status: 'idle', processActive: false, canceled: true, assistantMessage: canceledMsg, message: retryCancelNotice, session: serializeSessionSummary(s) });
      if (Array.isArray(s.pendingQueue) && s.pendingQueue.length > 0) {
        broadcastQueue(s);
      }
      persistSessions();
      sendJson(res, 200, { ok: true, canceledRetry, assistantMessage: canceledMsg, session: serializeSessionSummary(s) });
      return true;
    }

    if (action === 'interrupt-send' && req.method === 'POST') {
      res.__tag = 'ag-api';
      const body = await readJsonBody(req);
      const content = String((body && body.content) || '').trim();
      if (!content) {
        sendJson(res, 400, { error: '插话内容不能为空' });
        return true;
      }
      const result = await interruptAndSendContent(s, content);
      sendJson(res, 200, { ok: true, interrupted: result.interrupted, message: result.message, assistantMessage: result.assistantMessage, session: serializeSessionSummary(s) });
      return true;
    }

    if (action === 'upload-image' && req.method === 'POST') {
      res.__tag = 'ag-api';
      const body = await readJsonBody(req, 15 * 1024 * 1024);
      let rawB64 = String((body && (body.dataBase64 || body.dataUrl)) || '').trim();
      let mimeType = String((body && body.mimeType) || '').trim().toLowerCase();
      const dataUrlMatch = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(rawB64);
      if (dataUrlMatch) {
        mimeType = mimeType || dataUrlMatch[1].toLowerCase();
        rawB64 = dataUrlMatch[2];
      }
      const ext = UPLOAD_IMAGE_EXT_BY_MIME[mimeType];
      if (!ext) {
        sendJson(res, 400, { error: '仅支持 PNG / JPG / WebP / GIF 图片格式' });
        return true;
      }
      const buf = Buffer.from(rawB64, 'base64');
      if (!buf.length || buf.length > MAX_UPLOAD_IMAGE_BYTES) {
        sendJson(res, 400, { error: '图片为空或超过 10MB 限制' });
        return true;
      }
      const baseRoot = s.cwd && fs.existsSync(s.cwd) ? s.cwd : ROOT_DIR;
      const uploadDir = path.join(baseRoot, 'tmp', 'web-uploads');
      fs.mkdirSync(uploadDir, { recursive: true });
      const now = new Date();
      const pad = (n) => (n < 10 ? '0' + n : String(n));
      const stamp = '' + now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) + '_' + pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds());
      const fileName = 'img_' + stamp + '_' + crypto.randomBytes(3).toString('hex') + ext;
      const absPath = path.join(uploadDir, fileName);
      fs.writeFileSync(absPath, buf);
      const relPath = 'tmp/web-uploads/' + fileName;
      const rawUrl = '/ag/api/sessions/' + encodeURIComponent(s.id) + '/files/raw?root=0&path=' + encodeURIComponent(relPath);
      sendJson(res, 200, {
        ok: true,
        name: String((body && body.name) || fileName).slice(0, 80),
        fileName,
        absPath,
        relPath,
        rawUrl,
        size: buf.length,
      });
      return true;
    }

    if (action === 'release' && req.method === 'POST') {
      res.__tag = 'ag-api';
      await releaseProcess(s, false);
      broadcast(s, 'status', { status: s.status, processActive: false, released: true, session: serializeSessionSummary(s) });
      sendJson(res, 200, { ok: true, session: serializeSessionSummary(s) });
      return true;
    }

    if (action === 'sync-desktop' && req.method === 'POST') {
      res.__tag = 'ag-api';
      if (s.status === 'running') {
        sendJson(res, 409, { error: '当前回合执行中，完成后再同步桌面端进度' });
        return true;
      }
      if (!s.conversationId || !UUID_RE.test(s.conversationId)) {
        sendJson(res, 400, { error: '当前会话尚未关联桌面端会话 ID' });
        return true;
      }
      await releaseProcess(s, false);
      importDesktopConversationToCli(s.conversationId, true);
      hydrateSessionFromTranscript(s, 'app-only');
      s.updatedAt = Date.now();
      persistSessions();
      broadcast(s, 'snapshot', serializeSessionWindow(s, DEFAULT_WINDOW_LIMIT));
      sendJson(res, 200, { ok: true, session: serializeSessionWindow(s, DEFAULT_WINDOW_LIMIT) });
      return true;
    }

    if (action === 'sync-doc' && req.method === 'GET') {
      res.__tag = 'ag-api';
      const syncFile = getSyncFileForSession(s);
      if (!syncFile) {
        sendJson(res, 200, { exists: false, path: '', name: '', content: '', desktopPrompt: '' });
        return true;
      }
      let exists = false;
      let content = '';
      let updatedAt = '';
      try {
        if (fs.existsSync(syncFile)) {
          exists = true;
          const st = fs.statSync(syncFile);
          updatedAt = formatLocalTime(st.mtimeMs);
          content = fs.readFileSync(syncFile, 'utf8');
        }
      } catch (e) {
        throw new Error('读取同步文档失败：' + e.message);
      }
      sendJson(res, 200, {
        exists,
        path: syncFile,
        name: path.basename(syncFile),
        displayPath: formatSyncDocDisplayPath(syncFile),
        updatedAt,
        content,
        desktopPrompt: buildDesktopResumePrompt(syncFile),
      });
      return true;
    }

    if (action === 'handoff' && req.method === 'POST') {
      res.__tag = 'ag-api';
      const body = await readJsonBody(req);
      const syncFile = getSyncFileForSession(s);
      if (!syncFile) {
        sendJson(res, 400, { error: '当前项目未在 config.json 配置 sync_file（记忆同步文档）' });
        return true;
      }
      const hMode = body && body.mode === 'agent' ? 'agent' : 'quick';
      const note = body && typeof body.note === 'string' ? body.note.trim() : '';
      const desktopPrompt = buildDesktopResumePrompt(syncFile);

      if (hMode === 'quick') {
        const block = buildHandoffMarkdown(s, note);
        atomicStore.atomicUpdateFileSync(syncFile, (existing) => {
          let prefix = '';
          if (existing && existing.length > 0) {
            prefix = existing.endsWith('\n\n') ? '' : (existing.endsWith('\n') ? '\n' : '\n\n');
          }
          return (existing || '') + prefix + block;
        });
        const sysMsg = {
          id: 'm_' + crypto.randomBytes(6).toString('hex'),
          role: 'system',
          text: '已将近期对话交接摘要直写到文件记忆：' + path.basename(syncFile),
          ts: Date.now(),
        };
        appendMessage(s, sysMsg);
        broadcast(s, 'status', { status: s.status, processActive: s.processActive, message: sysMsg, session: serializeSessionSummary(s) });
        persistSessions();
        sendJson(res, 200, {
          ok: true,
          mode: 'quick',
          syncFile,
          name: path.basename(syncFile),
          appendedChars: block.length,
          desktopPrompt,
        });
        return true;
      }

      // agent 模式：让当前 Agent 按文档原格式整理并写回记忆同步文件
      const agentPrompt = [
        '请执行「文件记忆交接」任务，把本会话中最新完成的进展、结论、文件改动、git 提交与下一步建议整理后，更新写入项目同步状态文档：',
        '`' + syncFile + '`',
        '',
        '要求：',
        '1. 先读取该文档现有内容，严格保留原有历史章节与排版风格，在合适位置补充/更新最新进度（不要覆盖或删除旧里程碑）。',
        note ? ('2. 人类补充备注：' + note) : '2. 重点提炼本轮远程对话中新增的事实、决策与待办。',
        '3. 写完后简短回复更新了哪些要点，便于桌面端 Antigravity 接手。',
      ].join('\n');
      const msg = sendUserMessage(s, agentPrompt);
      sendJson(res, 200, {
        ok: true,
        mode: 'agent',
        syncFile,
        name: path.basename(syncFile),
        message: msg,
        desktopPrompt,
        session: serializeSessionSummary(s),
      });
      return true;
    }

    if (action === 'dsh-permission' && req.method === 'POST') {
      res.__tag = 'ag-api';
      const body = await readJsonBody(req);
      if (s.engine !== 'dsh') {
        sendJson(res, 400, { error: '当前会话不是 DSH 引擎会话' });
        return true;
      }
      const reqMode = String((body && (body.mode || body.preset)) || 'bypass').trim();
      const preset = dshWebClient.mapAgModeToDshPermissionPreset(reqMode);
      if (!preset) {
        sendJson(res, 400, { error: '不支持的权限档位：' + reqMode });
        return true;
      }
      const agMode = preset === 'danger-full-access' ? 'bypass' : (preset === 'read-only' ? 'plan' : 'auto');
      s.mode = agMode;
      let applied = false;
      if (s.conversationId && shouldUseDshWebRpc() && typeof dshWebClient.setPermissionPreset === 'function') {
        await dshWebClient.setPermissionPreset(s.conversationId, preset);
        applied = true;
      }
      writeSessionProfile(s, { ui: { model: s.model, effort: s.effort, mode: s.mode } });
      persistSessions();
      broadcast(s, 'status', { status: s.status, processActive: s.processActive, session: serializeSessionSummary(s) });
      sendJson(res, 200, { ok: true, applied, preset, mode: s.mode, session: serializeSessionSummary(s) });
      return true;
    }

    if (action === 'harness' && req.method === 'POST') {
      res.__tag = 'ag-api';
      const body = await readJsonBody(req);
      const switched = switchSessionHarness(s, body && body.engine);
      sendJson(res, 200, Object.assign({ ok: true }, switched));
      return true;
    }

    if (action === 'settings' && req.method === 'POST') {
      res.__tag = 'ag-api';
      const body = await readJsonBody(req);
      const isRunning = s.status === 'running';
      const prevModelInfo = resolveEffectiveSessionModel(s);
      let harnessSwitched = null;
      if (typeof body.engine === 'string' && body.engine.trim()) {
        const normEng = harnessRegistry.normalizeHarnessId(body.engine, '');
        if (normEng && normEng !== (s.engine || 'agy')) {
          if (isRunning) {
            sendJson(res, 409, { error: '当前回合执行中，请等待完成或停止后再切换后端 Harness' });
            return true;
          }
          harnessSwitched = switchSessionHarness(s, normEng);
        }
      }
      let needRestart = false;
      if (typeof body.model === 'string' && body.model.trim() !== s.model) {
        s.model = body.model.trim();
        needRestart = true;
      }
      if (typeof body.mode === 'string' && ALLOWED_MODES.has(body.mode) && body.mode !== s.mode) {
        s.mode = body.mode;
        needRestart = true;
      }
      if (typeof body.effort === 'string' && ALLOWED_EFFORTS.has(body.effort.trim()) && body.effort.trim() !== s.effort) {
        s.effort = body.effort.trim();
        needRestart = true;
      }
      if (typeof body.title === 'string' && body.title.trim()) {
        s.title = body.title.trim().slice(0, 60);
      }

      let roleDefaultSaved = false;
      let roleDefaultResult = null;
      if (body && body.saveAsRoleDefault === true && s.projectId) {
        const modelToPersist = typeof body.model === 'string'
          ? body.model.trim()
          : (resolveEffectiveSessionModel(s).effectiveModel || '');
        const effortToPersist = typeof body.effort === 'string' ? body.effort.trim() : undefined;
        roleDefaultResult = saveRoleDefaultModel(s.projectId, modelToPersist, effortToPersist);
        roleDefaultSaved = true;
      }

      const nextModelInfo = resolveEffectiveSessionModel(s);
      if (
        prevModelInfo.effectiveModel !== nextModelInfo.effectiveModel ||
        prevModelInfo.effectiveEffort !== nextModelInfo.effectiveEffort
      ) {
        needRestart = true;
      }
      const deferredUntilNextTurn = Boolean(isRunning && needRestart);
      if (needRestart) {
        if (isRunning) {
          // 当前回合执行中：绝不打断正在运行的子进程，标记待下回合自动按新模型/模式重建
          s._pendingProcessRestart = true;
        } else if (s.processActive) {
          s._pendingProcessRestart = false;
          await releaseProcess(s, false);
        }
      }
      if (!isRunning && s.engine === 'dsh' && s.conversationId && shouldUseDshWebRpc()) {
        if (nextModelInfo.effectiveModel && typeof dshWebClient.selectModel === 'function') {
          dshWebClient.selectModel(s.conversationId, nextModelInfo.effectiveModel, nextModelInfo.effectiveEffort || '').catch((err) => {
            log('[dsh-web] settings selectModel non-fatal error [' + s.id + ']: ' + (err && err.message));
          });
        }
        if (typeof body.mode === 'string' && ALLOWED_MODES.has(body.mode) && typeof dshWebClient.setPermissionPreset === 'function') {
          dshWebClient.setPermissionPreset(s.conversationId, s.mode).catch((err) => {
            log('[dsh-web] settings setPermissionPreset non-fatal error [' + s.id + ']: ' + (err && err.message));
          });
        }
      }
      writeSessionProfile(s, { ui: { model: s.model, effort: s.effort, mode: s.mode } });
      persistSessions();
      const summary = serializeSessionSummary(s);
      broadcast(s, 'status', { status: s.status, processActive: s.processActive, session: summary });
      sendJson(res, 200, {
        ok: true,
        deferredUntilNextTurn,
        switchedHarness: Boolean(harnessSwitched && harnessSwitched.changed),
        message: harnessSwitched ? harnessSwitched.message : null,
        effectiveModel: nextModelInfo.effectiveModel,
        modelSource: nextModelInfo.modelSource,
        effectiveEffort: nextModelInfo.effectiveEffort,
        roleDefaultModel: nextModelInfo.roleDefaultModel,
        roleDefaultSaved,
        roleDefault: roleDefaultResult,
        session: summary,
      });
      return true;
    }
  }

  return false;
}

module.exports = { handleSessionRoutes };
