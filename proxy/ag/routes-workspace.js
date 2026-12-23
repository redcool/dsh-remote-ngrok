'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bus = require('../bus');
const fsExplorer = require('../fs-explorer');
const { readJsonBody, sendJson } = require('./http-utils');
const { DEFAULT_HISTORY_LIMIT, buildSessionOutline } = require('./transcript-utils');

async function handleWorkspaceRoutes(req, res, u, p, ctx) {
  const {
    acknowledgeConversationRead,
    addWorkspaceProject,
    buildWorkspacesList,
    createSession,
    discoverFederatedStudios,
    execNodeScript,
    getExternalHarnessGroups,
    getHiddenConversationSet,
    getPendingReloadState,
    getProjects,
    getReadStatePayload,
    getSessionFileRoots,
    harnessRegistry,
    isSessionInternalGhost,
    listCliConversations,
    listDesktopConversations,
    loadTranscriptMessages,
    log,
    mutateAntigravityConfig,
    normalizeCwdKey,
    openDirFn,
    readCliMetadataCache,
    refreshDshLiveStatusMap,
    removeWorkspaceById,
    removeWorkspaceProject,
    resolveSessionFileRoot,
    resolveSkillScript,
    sendUserMessage,
    serializeSession,
    serializeSessionSummary,
    serializeSessionWindow,
    sessions,
    setConversationHidden,
    setDefaultWorkspace,
    ttsService,
  } = ctx;

  if (p === '/ag/api/projects' && req.method === 'GET') {
    res.__tag = 'ag-api';
    const wsBundle = buildWorkspacesList();
    sendJson(res, 200, { projects: getProjects(), workspaces: wsBundle.workspaces, defaultWorkspaceId: wsBundle.defaultWorkspaceId });
    return true;
  }

  if (p === '/ag/api/projects' && req.method === 'POST') {
    res.__tag = 'ag-api';
    const body = await readJsonBody(req);
    const project = addWorkspaceProject(body || {});
    const wsBundle = buildWorkspacesList();
    sendJson(res, 201, { ok: true, project, projects: getProjects(), workspaces: wsBundle.workspaces, defaultWorkspaceId: wsBundle.defaultWorkspaceId });
    return true;
  }

  const projDelMatch = /^\/ag\/api\/projects\/([A-Za-z0-9_-]+)$/.exec(p);
  if (projDelMatch && req.method === 'DELETE') {
    res.__tag = 'ag-api';
    removeWorkspaceProject(projDelMatch[1]);
    const wsBundle = buildWorkspacesList();
    sendJson(res, 200, { ok: true, projects: getProjects(), workspaces: wsBundle.workspaces, defaultWorkspaceId: wsBundle.defaultWorkspaceId });
    return true;
  }

  // FT 联邦工作室与项目发现/刷新/创建 API（决策 #22/#23/#25/#27 项目内嵌大脑升级）
  if ((p === '/ag/api/studios' && req.method === 'GET') || (p === '/ag/api/studios/refresh' && (req.method === 'POST' || req.method === 'GET'))) {
    res.__tag = 'ag-api';
    const wsBundle = buildWorkspacesList();
    sendJson(res, 200, {
      ok: true,
      studios: discoverFederatedStudios(),
      workspaces: wsBundle.workspaces,
      defaultWorkspaceId: wsBundle.defaultWorkspaceId,
    });
    return true;
  }

  // 极简导入已有工作室目录（决策 #23 KISS 定案：脚本先造好工作室，Web 版 AG 只做极简导入与按目录树展示）
  if (p === '/ag/api/studios/import' && req.method === 'POST') {
    res.__tag = 'ag-api';
    const body = await readJsonBody(req);
    const rawCwd = String((body && (body.cwd || body.path || body.dir)) || '').trim();
    if (!rawCwd) {
      sendJson(res, 400, { error: '请输入已有工作室根目录路径' });
      return true;
    }
    const resolvedCwd = path.resolve(rawCwd);
    if (!fs.existsSync(resolvedCwd) || !fs.statSync(resolvedCwd).isDirectory()) {
      sendJson(res, 400, { error: '工作室目录不存在：' + resolvedCwd });
      return true;
    }
    const coreBrainDir = path.join(resolvedCwd, 'SimpleFileBrain');
    if (!fs.existsSync(coreBrainDir) || !fs.statSync(coreBrainDir).isDirectory()) {
      sendJson(res, 400, { error: '该目录下未找到中台大脑 SimpleFileBrain/，请先通过脚本初始化后再导入：' + resolvedCwd });
      return true;
    }
    const cwdKey = normalizeCwdKey(resolvedCwd);
    const existingWs = buildWorkspacesList().workspaces.find((w) => normalizeCwdKey(w.cwd) === cwdKey);
    let alreadyImported = Boolean(existingWs);
    let studioId = existingWs ? existingWs.id : '';
    if (!existingWs) {
      const baseName = path.basename(resolvedCwd) || 'Studio';
      const customName = String((body && body.name) || baseName).trim() || baseName;
      const rawId = String((body && body.id) || baseName).trim() || baseName;
      const cleanId = rawId.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || ('studio_' + crypto.randomBytes(3).toString('hex'));
      mutateAntigravityConfig((ag) => {
        if (!Array.isArray(ag.workspaces)) ag.workspaces = [];
        const existsInCfg = ag.workspaces.some((w) => w && normalizeCwdKey(w.cwd) === cwdKey);
        if (!existsInCfg) {
          let finalId = cleanId;
          if (ag.workspaces.some((w) => w && String(w.id).toLowerCase() === finalId.toLowerCase())) {
            finalId = cleanId + '_' + crypto.randomBytes(2).toString('hex');
          }
          ag.workspaces.push({ id: finalId, name: customName, cwd: resolvedCwd });
          studioId = finalId;
        }
        if (!ag.projects.some((pr) => pr && String(pr.id).toLowerCase() === (studioId || cleanId).toLowerCase())) {
          ag.projects.push({ id: studioId || cleanId, name: customName, cwd: resolvedCwd });
        }
      });
      log('[ag] imported existing studio: ' + (studioId || cleanId) + ' -> ' + resolvedCwd);
    }
    const wsBundle = buildWorkspacesList();
    const studios = discoverFederatedStudios();
    const importedStudio = studios.find((st) => normalizeCwdKey(st.cwd) === cwdKey) || null;
    sendJson(res, alreadyImported ? 200 : 201, {
      ok: true,
      alreadyImported,
      studio: importedStudio,
      projects: getProjects(),
      workspaces: wsBundle.workspaces,
      defaultWorkspaceId: wsBundle.defaultWorkspaceId,
      studios,
    });
    return true;
  }

  if (p === '/ag/api/studios' && req.method === 'POST') {
    res.__tag = 'ag-api';
    const body = await readJsonBody(req);
    const rawCwd = String((body && body.cwd) || '').trim();
    if (!rawCwd) {
      sendJson(res, 400, { error: '工作室目录路径不能为空' });
      return true;
    }
    const resolvedCwd = path.resolve(rawCwd);
    const studioName = String((body && body.name) || path.basename(resolvedCwd) || 'NewStudio').trim();
    const project = addWorkspaceProject({
      cwd: resolvedCwd,
      name: studioName,
      id: body && body.id,
      syncFile: body && body.syncFile,
      createIfMissing: body && body.createIfMissing !== false,
    });
    let bootstrapResult = null;
    if (body && body.initBrain) {
      const scriptPath = resolveSkillScript(resolvedCwd, 'bootstrap-studio.mjs');
      const bArgs = ['--target', resolvedCwd, '--studio', studioName, '--skip-clone'];
      if (Array.isArray(body.games) && body.games.length) {
        const safeGames = body.games.map((g) => String(g || '').trim()).filter((g) => bus.SAFE_PROJECT_RE.test(g));
        if (safeGames.length) bArgs.push('--games', safeGames.join(','));
      }
      bootstrapResult = await execNodeScript(scriptPath, bArgs, resolvedCwd, 90000);
    }
    const wsBundle = buildWorkspacesList();
    sendJson(res, 201, {
      ok: true,
      studio: project,
      projects: getProjects(),
      workspaces: wsBundle.workspaces,
      defaultWorkspaceId: wsBundle.defaultWorkspaceId,
      studios: discoverFederatedStudios(),
      bootstrapResult,
    });
    return true;
  }

  const subprojCreateMatch = /^\/ag\/api\/studios\/([A-Za-z0-9_-]+)\/subprojects$/.exec(p);
  if (subprojCreateMatch && req.method === 'POST') {
    res.__tag = 'ag-api';
    const studioId = subprojCreateMatch[1];
    const wsObj = buildWorkspacesList().workspaces.find((w) => w.id === studioId);
    if (!wsObj || !wsObj.cwd) {
      sendJson(res, 404, { error: '未找到目标工作室：' + studioId });
      return true;
    }
    const body = await readJsonBody(req);
    const projectName = String((body && (body.project || body.name || body.id)) || '').trim();
    if (!projectName || !/^[A-Za-z0-9_-]+$/.test(projectName)) {
      sendJson(res, 400, { error: '子项目名仅允许字母/数字/下划线/短横线（/^[A-Za-z0-9_-]+$/）：' + projectName });
      return true;
    }
    const label = String((body && body.label) || projectName).trim();
    const port = String((body && body.port) || '').trim();
    const spawnSessions = Boolean(body && body.spawnSessions);

    // 决策 #25：项目内嵌大脑 <studioRoot>/<Project>/SimpleFileBrain/，严禁传 --init-git 嵌套子仓库
    const createScript = resolveSkillScript(wsObj.cwd, 'create-project-brain.mjs');
    const cArgs = ['--target', wsObj.cwd, '--project', projectName, '--label', label];
    if (port && /^\d{2,5}$/.test(port)) cArgs.push('--port', port);
    const brainResult = await execNodeScript(createScript, cArgs, wsObj.cwd, 60000);

    let spawnResult = null;
    if (spawnSessions) {
      const spawnScript = resolveSkillScript(wsObj.cwd, 'spawn-studio-sessions.mjs');
      spawnResult = await execNodeScript(spawnScript, ['--target', wsObj.cwd, '--project', projectName], wsObj.cwd, 60000);
    }

    const relativeBrainPath = projectName + '/SimpleFileBrain';
    const brainDir = path.join(wsObj.cwd, projectName, 'SimpleFileBrain');
    sendJson(res, 201, {
      ok: true,
      studioId: wsObj.id,
      project: projectName,
      label,
      brainName: relativeBrainPath,
      relativeBrainPath,
      brainDir,
      isEmbedded: true,
      brainResult: brainResult.json || brainResult.stdout,
      spawnResult: spawnResult ? (spawnResult.json || spawnResult.stdout) : null,
      studios: discoverFederatedStudios(),
    });
    return true;
  }

  if (p === '/ag/api/workspaces' && req.method === 'GET') {
    res.__tag = 'ag-api';
    sendJson(res, 200, Object.assign({ ok: true }, buildWorkspacesList()));
    return true;
  }

  if (p === '/ag/api/workspaces/default' && req.method === 'POST') {
    res.__tag = 'ag-api';
    const body = await readJsonBody(req);
    const wsBundle = setDefaultWorkspace(body && body.workspaceId);
    sendJson(res, 200, Object.assign({ ok: true }, wsBundle));
    return true;
  }

  const wsOpenDirMatch = /^\/ag\/api\/workspaces\/([A-Za-z0-9_-]+)\/open-dir$/.exec(p);
  if (wsOpenDirMatch && req.method === 'POST') {
    res.__tag = 'ag-api';
    const wsObj = buildWorkspacesList().workspaces.find((w) => w.id === wsOpenDirMatch[1]);
    if (!wsObj || !wsObj.cwd) {
      sendJson(res, 404, { error: '未找到工作区：' + wsOpenDirMatch[1] });
      return true;
    }
    if (!fs.existsSync(wsObj.cwd) || !fs.statSync(wsObj.cwd).isDirectory()) {
      sendJson(res, 404, { error: '工作区目录不存在：' + wsObj.cwd });
      return true;
    }
    openDirFn(wsObj.cwd);
    log('[ag] opened workspace folder in host OS file manager: ' + wsObj.cwd);
    sendJson(res, 200, { ok: true, id: wsObj.id, name: wsObj.name, cwd: wsObj.cwd });
    return true;
  }

  const wsDelMatch = /^\/ag\/api\/workspaces\/([A-Za-z0-9_-]+)$/.exec(p);
  if (wsDelMatch && req.method === 'DELETE') {
    res.__tag = 'ag-api';
    const wsBundle = removeWorkspaceById(wsDelMatch[1]);
    sendJson(res, 200, Object.assign({ ok: true, projects: getProjects() }, wsBundle));
    return true;
  }

  if (p === '/ag/api/fs/browse' && req.method === 'GET') {
    res.__tag = 'ag-api';
    const dirPath = u.searchParams.get('path') || '';
    sendJson(res, 200, fsExplorer.browseHostDirectories(dirPath));
    return true;
  }

  if (p === '/ag/api/models' && req.method === 'GET') {
    res.__tag = 'ag-api';
    const force = u.searchParams.get('refresh') === '1';
    const eng = harnessRegistry.normalizeHarnessId(u.searchParams.get('engine'), 'agy');
    const bundle = await harnessRegistry.listModelsForHarness(eng, force);
    sendJson(res, 200, bundle);
    return true;
  }

  if (p === '/ag/api/tts/voices' && req.method === 'GET') {
    res.__tag = 'ag-api';
    sendJson(res, 200, ttsService.getStatus());
    return true;
  }

  if (p === '/ag/api/tts/speak' && req.method === 'POST') {
    res.__tag = 'ag-tts';
    const body = await readJsonBody(req, 128 * 1024);
    const result = await ttsService.synthesize({
      text: body && body.text,
      voice: body && body.voice,
      rate: body && body.rate,
      cleanMarkdown: body ? body.cleanMarkdown !== false : true,
    });
    res.writeHead(200, {
      'Content-Type': result.contentType || 'audio/mpeg',
      'Content-Length': String(result.audio.length),
      'Cache-Control': 'private, max-age=300',
      'X-TTS-Cached': result.cached ? '1' : '0',
      'X-TTS-Voice': result.voice || '',
    });
    res.end(result.audio);
    return true;
  }

  if (p === '/ag/api/conversations/hide' && req.method === 'POST') {
    res.__tag = 'ag-api';
    const body = await readJsonBody(req);
    const result = setConversationHidden(body && body.conversationId, body && body.hidden);
    sendJson(res, 200, Object.assign({ ok: true }, result));
    return true;
  }

  if (p === '/ag/api/conversations/ack' && req.method === 'POST') {
    res.__tag = 'ag-api';
    const body = await readJsonBody(req);
    const keys = (body && Array.isArray(body.keys)) ? body.keys : (body && body.key ? [body.key] : []);
    const nextReadState = acknowledgeConversationRead(keys, body && body.ts, body && body.ackWarn);
    sendJson(res, 200, { ok: true, readState: nextReadState });
    return true;
  }

  // 按需列出桌面 AG 历史会话（供 Web AG 手动导入按钮使用，平时默认不自动混入列表）
  if (p === '/ag/api/desktop-conversations' && req.method === 'GET') {
    res.__tag = 'ag-api';
    const includeInternal = u.searchParams.get('includeInternal') === '1' || u.searchParams.get('includeInternal') === 'true';
    const desktopConversations = listDesktopConversations({ includeInternal });
    const importedIds = new Set();
    for (const s of sessions.values()) {
      if (s && s.conversationId) importedIds.add(s.conversationId);
    }
    try {
      const cliList = await listCliConversations({ includeInternal: true });
      for (const cc of cliList) {
        if (cc && cc.id) importedIds.add(cc.id);
      }
    } catch (e) {}
    sendJson(res, 200, {
      ok: true,
      desktopConversations: desktopConversations.map((dc) => Object.assign({}, dc, {
        alreadyImported: importedIds.has(dc.id),
      })),
    });
    return true;
  }

  if (p === '/ag/api/conversations' && req.method === 'GET') {
    res.__tag = 'ag-api';
    await refreshDshLiveStatusMap(false);
    const includeInternal = u.searchParams.get('includeInternal') === '1' || u.searchParams.get('includeInternal') === 'true';
    const includeDesktop = u.searchParams.get('includeDesktop') !== '0' && u.searchParams.get('includeDesktop') !== 'false';
    const metaMap = readCliMetadataCache();
    const hiddenSet = getHiddenConversationSet();
    const markOrFilter = (list, getCid) => {
      const out = [];
      for (const item of list) {
        const cid = getCid(item);
        const isHidden = Boolean(cid && hiddenSet.has(cid));
        if (!includeInternal && isHidden) continue;
        out.push(isHidden ? Object.assign({}, item, { isHidden: true }) : item);
      }
      return out;
    };
    const cliConversations = markOrFilter(await listCliConversations({ includeInternal }), (c) => c.id);
    const desktopConversations = includeDesktop
      ? markOrFilter(listDesktopConversations({ includeInternal }), (c) => c.id)
      : [];
    const adapterSessions = markOrFilter(
      Array.from(sessions.values())
        .filter((s) => includeInternal || !isSessionInternalGhost(s, metaMap))
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map(serializeSessionSummary),
      (s) => s.conversationId || s.id
    );
    const wsBundle = buildWorkspacesList();
    const studios = discoverFederatedStudios(desktopConversations, cliConversations);
    const harnessGroups = getExternalHarnessGroups(false);
    sendJson(res, 200, {
      sessions: adapterSessions,
      desktopConversations,
      cliConversations,
      workspaces: wsBundle.workspaces,
      defaultWorkspaceId: wsBundle.defaultWorkspaceId,
      studios,
      harnessGroups,
      readState: getReadStatePayload(),
      pendingReload: getPendingReloadState(),
      includeInternal,
      includeDesktop,
      hiddenCount: hiddenSet.size,
      // 兼容旧字段名
      savedConversations: cliConversations,
    });
    return true;
  }

  // 只读预览任意历史会话内容：GET /ag/api/conversations/:convId/history
  const histMatch = /^\/ag\/api\/conversations\/([0-9a-f-]{36})\/history$/i.exec(p);
  if (histMatch && req.method === 'GET') {
    res.__tag = 'ag-api';
    const convId = histMatch[1];
    const source = u.searchParams.get('source') || undefined;
    const limit = Math.min(200, Math.max(10, Number(u.searchParams.get('limit')) || DEFAULT_HISTORY_LIMIT));
    const data = loadTranscriptMessages(convId, source, limit);
    sendJson(res, 200, data);
    return true;
  }

  if (p === '/ag/api/sessions' && req.method === 'GET') {
    res.__tag = 'ag-api';
    const list = Array.from(sessions.values())
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(serializeSessionSummary);
    sendJson(res, 200, { sessions: list });
    return true;
  }

  if (p === '/ag/api/sessions' && req.method === 'POST') {
    res.__tag = 'ag-api';
    const body = await readJsonBody(req);
    const s = createSession(body || {});
    if (body && typeof body.initialPrompt === 'string' && body.initialPrompt.trim()) {
      sendUserMessage(s, body.initialPrompt);
    }
    const compactTools = Boolean(body && body.compactTools);
    const winLim = body && body.windowLimit ? Number(body.windowLimit) : 0;
    const payload = {
      session: winLim > 0
        ? serializeSessionWindow(s, winLim, { compactTools })
        : serializeSession(s, { compactTools }),
    };
    if (body && body.withOutline) {
      payload.outline = buildSessionOutline(s.messages);
    }
    sendJson(res, 201, payload);
    return true;
  }

  // 会话/工作区文件树与读写接口：/ag/api/(sessions|workspaces)/:id/files/(roots|tree|search|content|raw|create|rename|trash|git-status|git-diff)
  const filesMatch = /^\/ag\/api\/(sessions|workspaces)\/([a-zA-Z0-9_-]+)\/files\/(roots|tree|search|content|raw|create|rename|trash|git-status|git-diff)$/.exec(p);
  if (filesMatch) {
    const scopeKind = filesMatch[1];
    const targetId = filesMatch[2];
    const fAction = filesMatch[3];
    let fsTarget = null;
    if (scopeKind === 'sessions') {
      fsTarget = sessions.get(targetId);
      if (!fsTarget) {
        sendJson(res, 404, { error: '会话不存在或已删除' });
        return true;
      }
    } else {
      const wsObj = buildWorkspacesList().workspaces.find((w) => w.id === targetId);
      if (!wsObj) {
        sendJson(res, 404, { error: '工作区不存在或已移除' });
        return true;
      }
      fsTarget = { cwd: wsObj.cwd, projectName: wsObj.name };
    }
    const s = fsTarget;
    const rawBase = '/ag/api/' + scopeKind + '/' + encodeURIComponent(targetId) + '/files/raw';

    if (fAction === 'roots' && req.method === 'GET') {
      res.__tag = 'ag-fs';
      sendJson(res, 200, { roots: getSessionFileRoots(s) });
      return true;
    }

    if (fAction === 'tree' && req.method === 'GET') {
      res.__tag = 'ag-fs';
      const rootObj = resolveSessionFileRoot(s, u.searchParams.get('root'));
      const relPath = u.searchParams.get('path') || '';
      const showHidden = u.searchParams.get('showHidden') === '1';
      const tree = fsExplorer.listTree(rootObj.path, relPath, { showHidden });
      sendJson(res, 200, Object.assign({ rootIndex: rootObj.index, rootLabel: rootObj.label }, tree));
      return true;
    }

    if (fAction === 'content' && req.method === 'GET') {
      res.__tag = 'ag-fs';
      const rootObj = resolveSessionFileRoot(s, u.searchParams.get('root'));
      const relPath = u.searchParams.get('path') || '';
      const fileInfo = fsExplorer.readWorkspaceFile(rootObj.path, relPath);
      fileInfo.rawUrl = rawBase + '?root=' + rootObj.index + '&path=' + encodeURIComponent(fileInfo.relPath) + '&t=' + Math.floor(fileInfo.mtimeMs);
      sendJson(res, 200, Object.assign({ rootIndex: rootObj.index }, fileInfo));
      return true;
    }

    if (fAction === 'raw' && (req.method === 'GET' || req.method === 'HEAD')) {
      res.__tag = 'ag-fs';
      const rootObj = resolveSessionFileRoot(s, u.searchParams.get('root'));
      const relPath = u.searchParams.get('path') || '';
      const target = fsExplorer.resolveSafePath(rootObj.path, relPath);
      if (!fs.existsSync(target.full)) {
        sendJson(res, 404, { error: '文件不存在' });
        return true;
      }
      const st = fs.statSync(target.full);
      if (st.isDirectory()) {
        sendJson(res, 404, { error: '文件不存在' });
        return true;
      }
      const ext = path.extname(target.full).toLowerCase();
      const mime = fsExplorer.getPreviewMimeByExt(ext);
      const totalSize = st.size;
      const isDownload = u.searchParams.get('download') === '1';
      const baseHeaders = {
        'Content-Type': mime,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
      };
      if (isDownload) {
        const fname = path.basename(target.full);
        baseHeaders['Content-Disposition'] = 'attachment; filename="' + fname.replace(/["\\\r\n]/g, '_') + '"; filename*=UTF-8\'\'' + encodeURIComponent(fname);
      }

      const sendRangeStreamOrBuf = (startPos, endPos) => {
        if (typeof res.on === 'function' && typeof res.write === 'function') {
          const stream = startPos !== null
            ? fs.createReadStream(target.full, { start: startPos, end: endPos })
            : fs.createReadStream(target.full);
          stream.on('error', () => { try { res.end(); } catch (e) {} });
          stream.pipe(res);
          return;
        }
        const fullBuf = fs.readFileSync(target.full);
        res.end(startPos !== null ? fullBuf.subarray(startPos, endPos + 1) : fullBuf);
      };

      const rangeHdr = String((req.headers && req.headers.range) || '').trim();
      if (rangeHdr && totalSize > 0) {
        const rm = /^bytes=(\d*)-(\d*)$/i.exec(rangeHdr);
        if (!rm || (!rm[1] && !rm[2])) {
          res.writeHead(416, Object.assign({}, baseHeaders, { 'Content-Range': 'bytes */' + totalSize }));
          res.end();
          return true;
        }
        let start = rm[1] ? parseInt(rm[1], 10) : Math.max(0, totalSize - parseInt(rm[2], 10));
        let end = rm[2] ? (rm[1] ? parseInt(rm[2], 10) : totalSize - 1) : (totalSize - 1);
        if (isNaN(start) || isNaN(end) || start < 0 || start >= totalSize || end < start) {
          res.writeHead(416, Object.assign({}, baseHeaders, { 'Content-Range': 'bytes */' + totalSize }));
          res.end();
          return true;
        }
        if (end >= totalSize) end = totalSize - 1;
        const chunkLen = end - start + 1;
        res.writeHead(206, Object.assign({}, baseHeaders, {
          'Content-Range': 'bytes ' + start + '-' + end + '/' + totalSize,
          'Content-Length': String(chunkLen),
        }));
        if (req.method === 'HEAD') {
          res.end();
          return true;
        }
        sendRangeStreamOrBuf(start, end);
        return true;
      }

      res.writeHead(200, Object.assign({}, baseHeaders, {
        'Content-Length': String(totalSize),
      }));
      if (req.method === 'HEAD' || totalSize === 0) {
        res.end();
        return true;
      }
      sendRangeStreamOrBuf(null, null);
      return true;
    }

    if (fAction === 'content' && (req.method === 'PUT' || req.method === 'POST')) {
      res.__tag = 'ag-fs';
      const body = await readJsonBody(req, 3 * 1024 * 1024);
      const rootObj = resolveSessionFileRoot(s, body && body.root);
      const out = fsExplorer.writeWorkspaceFile(
        rootObj.path,
        body && body.path,
        body && body.content,
        body && body.expectedMtimeMs,
        Boolean(body && body.force)
      );
      sendJson(res, 200, out);
      return true;
    }

    if (fAction === 'create' && req.method === 'POST') {
      res.__tag = 'ag-fs';
      const body = await readJsonBody(req);
      const rootObj = resolveSessionFileRoot(s, body && body.root);
      const out = fsExplorer.createWorkspaceEntry(rootObj.path, body && body.path, body && body.type);
      sendJson(res, 201, out);
      return true;
    }

    if (fAction === 'rename' && req.method === 'POST') {
      res.__tag = 'ag-fs';
      const body = await readJsonBody(req);
      const rootObj = resolveSessionFileRoot(s, body && body.root);
      const out = fsExplorer.renameWorkspaceEntry(rootObj.path, body && body.path, body && body.newName);
      sendJson(res, 200, out);
      return true;
    }

    if (fAction === 'trash' && req.method === 'POST') {
      res.__tag = 'ag-fs';
      const body = await readJsonBody(req);
      const rootObj = resolveSessionFileRoot(s, body && body.root);
      const out = fsExplorer.trashWorkspaceEntry(rootObj.path, body && body.path);
      sendJson(res, 200, out);
      return true;
    }

    if (fAction === 'git-status' && req.method === 'GET') {
      res.__tag = 'ag-fs';
      const rootObj = resolveSessionFileRoot(s, u.searchParams.get('root'));
      const forceRefresh = u.searchParams.get('refresh') === '1';
      const out = await fsExplorer.getWorkspaceGitChangesAsync(rootObj.path, forceRefresh);
      sendJson(res, 200, out);
      return true;
    }

    if (fAction === 'git-diff' && req.method === 'GET') {
      res.__tag = 'ag-fs';
      const rootObj = resolveSessionFileRoot(s, u.searchParams.get('root'));
      const relPath = u.searchParams.get('path') || '';
      const repoRel = u.searchParams.get('repo') || '';
      const out = await fsExplorer.getWorkspaceGitFileDiffAsync(rootObj.path, relPath, repoRel);
      sendJson(res, 200, out);
      return true;
    }

    if (fAction === 'search' && req.method === 'GET') {
      res.__tag = 'ag-fs';
      const rootObj = resolveSessionFileRoot(s, u.searchParams.get('root'));
      const q = u.searchParams.get('q') || '';
      const limit = u.searchParams.get('limit') || 20;
      const out = fsExplorer.searchWorkspaceFiles(rootObj.path, q, { limit });
      sendJson(res, 200, out);
      return true;
    }

    sendJson(res, 405, { error: '不支持的请求方法' });
    return true;
  }

  return false;
}

module.exports = { handleWorkspaceRoutes };
