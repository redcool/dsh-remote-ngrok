'use strict';

const fs = require('fs');
const path = require('path');
const bus = require('../bus');
const autoDriverMod = require('../auto-driver');
const memoryArchiveMod = require('../memory-archive');
const winHiddenSpawn = require('../win-hidden-spawn');
const codexHeadless = require('../codex-headless');
const codexQuotaMod = require('../harnesses/codex-quota');
const { readJsonBody, negotiateEncoding, sendCompressed, sendJson } = require('./http-utils');

async function handleSystemRoutes(req, res, u, p, ctx) {
  const {
    AG_WEB_ASSETS,
    agyAccount,
    autoDriver,
    buildWorkspacesList,
    canLaunchDsh,
    discoverFederatedStudios,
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
    getInboxDir,
    getPendingReloadState,
    getProjects,
    getProjectsForSlot,
    getReadStatePayload,
    getRestartRecoverySummary,
    getStallWatchdogSummary,
    harnessRegistry,
    idleInboxWatcher,
    listAllDriverSlots,
    listCliDiskConversations,
    listDesktopConversations,
    listRolesModelBindings,
    loadConfig,
    log,
    memoryArchiver,
    opts,
    readUiBundle,
    readWebAssetBundle,
    refreshDshLiveStatusMap,
    resolveAgyBin,
    resolveFederatedRoleEntry,
    resolveOrCreateRoleSession,
    resolveVirtualDshRoleProject,
    saveRoleDefaultModel,
    sendUserMessage,
    serializeSessionSummary,
    sessions,
    setDefaultHarness,
    spawnMissingRoleSessions,
  } = ctx;

  if ((p === '/ag' || p === '/ag/') && req.method === 'GET') {
    res.__tag = 'ag-ui';
    const bundle = readUiBundle();
    const inm = req && req.headers && req.headers['if-none-match'] ? String(req.headers['if-none-match']).trim() : '';
    if (bundle.etag && inm && inm === bundle.etag) {
      res.writeHead(304, {
        'ETag': bundle.etag,
        'Cache-Control': 'no-cache',
        'Vary': 'Accept-Encoding',
      });
      res.end();
      return true;
    }
    const enc = negotiateEncoding(req);
    const baseHeaders = {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Vary': 'Accept-Encoding',
    };
    if (bundle.etag) baseHeaders['ETag'] = bundle.etag;
    if (enc === 'br' && bundle.brBuf) {
      baseHeaders['Content-Encoding'] = 'br';
      baseHeaders['Content-Length'] = String(bundle.brBuf.length);
      res.writeHead(200, baseHeaders);
      res.end(bundle.brBuf);
      return true;
    }
    if (enc === 'gzip' && bundle.gzipBuf) {
      baseHeaders['Content-Encoding'] = 'gzip';
      baseHeaders['Content-Length'] = String(bundle.gzipBuf.length);
      res.writeHead(200, baseHeaders);
      res.end(bundle.gzipBuf);
      return true;
    }
    res.writeHead(200, baseHeaders);
    res.end(bundle.html);
    return true;
  }

  if (p.startsWith('/ag/assets/') && req.method === 'GET') {
    res.__tag = 'ag-asset';
    const assetBundle = readWebAssetBundle(p);
    if (!assetBundle) {
      sendJson(res, 404, { error: '静态资源缺失：' + p });
      return true;
    }
    const inm = req && req.headers && req.headers['if-none-match'] ? String(req.headers['if-none-match']).trim() : '';
    if (assetBundle.etag && inm && inm === assetBundle.etag) {
      res.writeHead(304, {
        'ETag': assetBundle.etag,
        'Cache-Control': 'no-cache',
        'Vary': 'Accept-Encoding',
      });
      res.end();
      return true;
    }
    const enc = negotiateEncoding(req);
    const headers = {
      'Content-Type': assetBundle.contentType,
      'Cache-Control': 'no-cache',
      'Vary': 'Accept-Encoding',
    };
    if (assetBundle.etag) headers['ETag'] = assetBundle.etag;
    if (enc === 'br' && assetBundle.brBuf) {
      headers['Content-Encoding'] = 'br';
      headers['Content-Length'] = String(assetBundle.brBuf.length);
      res.writeHead(200, headers);
      res.end(assetBundle.brBuf);
      return true;
    }
    if (enc === 'gzip' && assetBundle.gzipBuf) {
      headers['Content-Encoding'] = 'gzip';
      headers['Content-Length'] = String(assetBundle.gzipBuf.length);
      res.writeHead(200, headers);
      res.end(assetBundle.gzipBuf);
      return true;
    }
    headers['Content-Length'] = String(assetBundle.rawBuf.length);
    res.writeHead(200, headers);
    res.end(assetBundle.rawBuf);
    return true;
  }

  if (p === '/ag/manifest.webmanifest' && req.method === 'GET') {
    res.__tag = 'ag-pwa';
    res.writeHead(200, {
      'Content-Type': 'application/manifest+json; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    });
    res.end(JSON.stringify({
      name: 'Antigravity 远程工作台',
      short_name: 'AG 工作台',
      start_url: '/ag',
      scope: '/',
      display: 'standalone',
      background_color: '#0f1219',
      theme_color: '#151a26',
      icons: [
        { src: '/ag/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' },
      ],
    }));
    return true;
  }

  if (p === '/ag/icon.svg' && req.method === 'GET') {
    res.__tag = 'ag-pwa';
    res.writeHead(200, {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=86400',
    });
    res.end(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">' +
      '<rect width="128" height="128" rx="28" fill="#151a26"/>' +
      '<rect x="8" y="8" width="112" height="112" rx="22" fill="none" stroke="#3563eb" stroke-width="4"/>' +
      '<path d="M64 26 L98 98 H82 L75 82 H53 L46 98 H30 Z M64 52 L57 69 H71 Z" fill="#7aa2ff"/>' +
      '</svg>'
    );
    return true;
  }

  if (p === '/ag/api/status' && req.method === 'GET') {
    res.__tag = 'ag-api';
    const includeDesktop = u.searchParams.get('includeDesktop') !== '0' && u.searchParams.get('includeDesktop') !== 'false';
    const bin = resolveAgyBin();
    const version = await getAgyVersion();
    const harnesses = await harnessRegistry.probeAll(false);
    const cfg = loadConfig();
    const busSummary = bus.listAllTickets(getInboxDir());
    const wsBundle = buildWorkspacesList();
    const anyHarnessAvailable = Boolean(version) || harnesses.some((h) => h && h.available);
    sendJson(res, 200, {
      ok: anyHarnessAvailable,
      agyBin: bin,
      agyVersion: version || null,
      defaultHarness: getDefaultHarness(),
      harnesses,
      experimentMode,
      experimentLabel,
      hiddenWorkerDesktop: winHiddenSpawn.getHiddenDesktopStatus(opts, cfg),
      defaultModel: cfg.default_model || '',
      defaultMode: cfg.default_mode || 'bypass',
      inboxDir: getInboxDir(),
      busCounts: busSummary.counts,
      autoDriver: autoDriver.getStatus().state,
      pendingReload: getPendingReloadState(),
      extraDirs: getExtraDirs(),
      projects: getProjects(),
      workspaces: wsBundle.workspaces,
      defaultWorkspaceId: wsBundle.defaultWorkspaceId,
      studios: includeDesktop ? discoverFederatedStudios() : discoverFederatedStudios([]),
      readState: getReadStatePayload(),
      activeProcesses: Array.from(sessions.values()).filter((s) => s.processActive).length,
      sessionCount: sessions.size,
    });
    return true;
  }

  if (p === '/ag/api/harnesses' && req.method === 'GET') {
    res.__tag = 'ag-api';
    const force = u.searchParams.get('refresh') === '1';
    const harnesses = await harnessRegistry.probeAll(force);
    sendJson(res, 200, {
      ok: true,
      defaultHarness: getDefaultHarness(),
      harnesses,
      experimentMode,
      experimentLabel,
    });
    return true;
  }

  if (p === '/ag/api/harnesses/default' && req.method === 'POST') {
    res.__tag = 'ag-api';
    const body = await readJsonBody(req);
    const nextDefault = setDefaultHarness(body && body.engine);
    const harnesses = await harnessRegistry.probeAll(false);
    sendJson(res, 200, {
      ok: true,
      defaultHarness: nextDefault,
      harnesses,
      experimentMode,
      experimentLabel,
    });
    return true;
  }

  if (p === '/ag/api/harnesses/projects' && req.method === 'GET') {
    res.__tag = 'ag-api';
    const force = u.searchParams.get('refresh') === '1';
    await refreshDshLiveStatusMap(force);
    const groups = getExternalHarnessGroups(force);
    sendJson(res, 200, { ok: true, harnessGroups: groups });
    return true;
  }

  // 有界自治驱动器 & 夜班托管 API（支持中台 core + ?project=<Prj> / body.project 独立并行槽位）
  if (p === '/ag/api/auto-driver/slots' && req.method === 'GET') {
    res.__tag = 'ag-api';
    sendJson(res, 200, { ok: true, slots: listAllDriverSlots() });
    return true;
  }
  if (p === '/ag/api/auto-driver/status' && req.method === 'GET') {
    res.__tag = 'ag-api';
    const prj = u.searchParams.get('project') || '';
    const slotStatus = getDriverSlot(prj).getStatus();
    const summary = typeof getRestartRecoverySummary === 'function' ? getRestartRecoverySummary() : null;
    const stallSummary = typeof getStallWatchdogSummary === 'function' ? getStallWatchdogSummary() : null;
    sendJson(res, 200, Object.assign({}, slotStatus, {
      restartRecovery: Object.assign({}, slotStatus.restartRecovery || {}, summary ? { summary } : {}),
      stallWatchdog: Object.assign({}, slotStatus.stallWatchdog || {}, stallSummary ? { summary: stallSummary } : {}),
    }));
    return true;
  }
  if (p === '/ag/api/auto-driver/start' && req.method === 'POST') {
    res.__tag = 'ag-api';
    const body = await readJsonBody(req);
    const prj = (body && body.project) || u.searchParams.get('project') || '';
    sendJson(res, 200, getDriverSlot(prj).start(body || {}));
    return true;
  }
  if (p === '/ag/api/auto-driver/stop' && req.method === 'POST') {
    res.__tag = 'ag-api';
    const body = await readJsonBody(req);
    const prj = (body && body.project) || u.searchParams.get('project') || '';
    sendJson(res, 200, getDriverSlot(prj).emergencyStop(body && body.reason));
    return true;
  }
  if (p === '/ag/api/auto-driver/signal' && req.method === 'POST') {
    res.__tag = 'ag-api';
    const body = await readJsonBody(req);
    const prj = (body && body.project) || u.searchParams.get('project') || '';
    sendJson(res, 200, getDriverSlot(prj).applySignal(body || {}));
    return true;
  }
  if (p === '/ag/api/auto-driver/add-tickets' && req.method === 'POST') {
    res.__tag = 'ag-api';
    const body = await readJsonBody(req);
    const prj = (body && body.project) || u.searchParams.get('project') || '';
    sendJson(res, 200, getDriverSlot(prj).addTicketsToScope(body || {}));
    return true;
  }
  if (p === '/ag/api/auto-driver/tick' && req.method === 'POST') {
    res.__tag = 'ag-api';
    const body = await readJsonBody(req);
    const prj = (body && body.project) || u.searchParams.get('project') || '';
    const slot = getDriverSlot(prj);
    slot.tick();
    sendJson(res, 200, slot.getStatus());
    return true;
  }
  if (p === '/ag/api/auto-driver/night-log' && req.method === 'POST') {
    res.__tag = 'ag-api';
    const body = await readJsonBody(req);
    const prj = (body && body.project) || u.searchParams.get('project') || '';
    const nightFile = autoDriverMod.resolveNightLogFile(bus.resolveInboxDirForProject(getInboxDir(), prj));
    const written = autoDriverMod.appendNightDecisionRecord(nightFile, body || {});
    sendJson(res, 200, { ok: true, project: prj, nightLogFile: written });
    return true;
  }

  // 零 Token 日级长期记忆自动归档 & 周摘要提醒 API（T-20261205-027）
  if (p === '/ag/api/memory/status' && req.method === 'GET') {
    res.__tag = 'ag-api';
    sendJson(res, 200, memoryArchiver.getStatus());
    return true;
  }
  if (p === '/ag/api/memory/archive' && req.method === 'POST') {
    res.__tag = 'ag-api';
    const body = await readJsonBody(req);
    const result = await memoryArchiver.runArchive({
      mode: (body && body.mode) || 'today',
      date: body && body.date,
      dryRun: Boolean(body && body.dryRun),
      full: Boolean(body && body.full),
      noCompact: Boolean(body && (body.noCompact || body.disableCompaction)),
      reason: 'hub-manual',
    });
    sendJson(res, 200, result);
    return true;
  }
  if (p === '/ag/api/memory/refresh-view' && req.method === 'POST') {
    res.__tag = 'ag-api';
    const body = (await readJsonBody(req)) || {};
    const scope = body.scope ? String(body.scope).trim().toLowerCase() : 'all';
    const date = body.date ? String(body.date).trim() : '';
    const week = body.week ? String(body.week).trim() : '';
    const month = body.month ? String(body.month).trim() : '';
    const project = body.project ? String(body.project).trim() : 'all';
    if (!/^(daily|weekly|monthly|view|all)$/.test(scope)) {
      sendJson(res, 400, { ok: false, error: 'INVALID_SCOPE', message: 'scope 必须为 daily|weekly|monthly|view|all' });
      return true;
    }
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      sendJson(res, 400, { ok: false, error: 'INVALID_DATE', message: 'date 格式必须为 YYYY-MM-DD' });
      return true;
    }
    if (week && !/^\d{4}-\d{2}_W[1-5]$/.test(week)) {
      sendJson(res, 400, { ok: false, error: 'INVALID_WEEK', message: 'week 格式必须为 YYYY-MM_Wx' });
      return true;
    }
    if (month && !/^\d{4}-\d{2}$/.test(month)) {
      sendJson(res, 400, { ok: false, error: 'INVALID_MONTH', message: 'month 格式必须为 YYYY-MM' });
      return true;
    }
    if (project && !/^[A-Za-z0-9_-]+$/.test(project)) {
      sendJson(res, 400, { ok: false, error: 'INVALID_PROJECT', message: 'project 参数包含非法字符' });
      return true;
    }
    try {
      const result = await memoryArchiver.refreshMemoryView({
        scope,
        date: date || undefined,
        week: week || undefined,
        month: month || undefined,
        project,
        dryRun: Boolean(body.dryRun),
        reason: 'api-refresh-view',
      });
      sendJson(res, 200, result);
    } catch (err) {
      sendJson(res, 500, { ok: false, error: 'REFRESH_VIEW_FAILED', message: (err && err.message) || '刷新失败' });
    }
    return true;
  }
  if (p === '/ag/api/memory/remind-weekly' && req.method === 'POST') {
    res.__tag = 'ag-api';
    const body = await readJsonBody(req);
    const targetRole = (body && body.roleId) || 'PM';
    const st = memoryArchiver.getStatus();
    const weekKey = st.weekly.weekKey;
    const prompt = memoryArchiveMod.buildWeeklySummaryPrompt(weekKey, st.studioDir);
    let deliveredVia = 'inbox-ticket';
    let sessionId = '';
    let ticketId = '';
    try {
      const { targetSession } = resolveOrCreateRoleSession(targetRole);
      if (targetSession && targetSession.status !== 'running') {
        sendUserMessage(targetSession, prompt);
        deliveredVia = 'session';
        sessionId = targetSession.id;
      }
    } catch (e) {}
    if (deliveredVia !== 'session') {
      const inboxDir = getInboxDir();
      if (inboxDir && fs.existsSync(inboxDir)) {
        const tk = bus.createTicket(inboxDir, {
          from: 'Hub',
          to: targetRole,
          priority: 'P2',
          title: '[周摘要提醒] 请生成本周（' + weekKey + '）逐角色长期记忆摘要',
          ref: 'SimpleFileBrain/MemoryArchive/',
          detail: prompt,
          acceptance: '写入 weekly_summary/_StudioSummary_' + weekKey + '.md 并回执。',
        });
        ticketId = tk && tk.id ? tk.id : '';
      }
    }
    const nextState = memoryArchiver.markWeeklyReminded(weekKey);
    sendJson(res, 200, {
      ok: true,
      weekKey,
      targetRole,
      deliveredVia,
      sessionId,
      ticketId,
      state: nextState,
    });
    return true;
  }

  // 全员角色 -> 会话映射表 & 波浪式唤醒接口（供 notify-role.mjs / 上游 Agent 写完 .md 后调用）
  if (p === '/ag/api/roles/map' && req.method === 'GET') {
    res.__tag = 'ag-api';
    const desktopConvs = listDesktopConversations();
    const cliConvs = listCliDiskConversations();
    const projects = getProjects().filter((x) => x.id.toLowerCase() !== 'opengameprj');
    const map = projects.map((proj) => {
      let activeSess = null;
      for (const s of sessions.values()) {
        if (s.projectId === proj.id && (!activeSess || s.updatedAt > activeSess.updatedAt)) activeSess = s;
      }
      const matched = findBestConversationForProject(proj.id, desktopConvs, cliConvs);
      return {
        roleId: proj.id,
        name: proj.name,
        platform: 'antigravity',
        cwd: proj.cwd,
        syncFile: proj.syncFile || '',
        defaultModel: proj.defaultModel || '',
        defaultEffort: proj.defaultEffort || '',
        inboxFile: getInboxDir() ? path.join(getInboxDir(), 'inbox-' + proj.id + '.md') : '',
        conversationId: (activeSess && activeSess.conversationId) || (matched && matched.id) || proj.defaultConversationId || '',
        source: (matched && matched.source) || (activeSess && activeSess.originSource) || 'cli',
        sessionId: activeSess ? activeSess.id : '',
        busy: Boolean(activeSess && activeSess.status === 'running'),
      };
    });
    if (!map.some((r) => r.roleId === 'FeiTuCart')) {
      map.push({
        roleId: 'FeiTuCart',
        name: '废土狂飙 (DSH)',
        platform: 'dsh',
        cwd: '',
        syncFile: '',
        inboxFile: getInboxDir() ? path.join(getInboxDir(), 'inbox-FeiTuCart.md') : '',
        conversationId: '',
        source: 'dsh',
        sessionId: '',
        busy: false,
      });
    }
    sendJson(res, 200, { roles: map, total: map.length });
    return true;
  }

  if (p === '/ag/api/roles/models' && req.method === 'GET') {
    res.__tag = 'ag-api';
    const bindings = listRolesModelBindings();
    sendJson(res, 200, Object.assign({ ok: true }, bindings));
    return true;
  }

  if (p === '/ag/api/roles/models' && req.method === 'POST') {
    res.__tag = 'ag-api';
    const body = await readJsonBody(req);
    const roleId = String((body && body.roleId) || '').trim();
    const model = body && typeof body.model === 'string' ? body.model : '';
    const effort = body && typeof body.effort === 'string' ? body.effort : undefined;
    const saved = saveRoleDefaultModel(roleId, model, effort);
    const bindings = listRolesModelBindings();
    sendJson(res, 200, Object.assign({ ok: true }, saved, { roles: bindings.roles, globalDefaultModel: bindings.defaultModel }));
    return true;
  }

  if (p === '/ag/api/roles/wake' && req.method === 'POST') {
    res.__tag = 'ag-api';
    const body = await readJsonBody(req);
    const result = idleInboxWatcher.wakeRole(body || {});
    sendJson(res, result.ok === false && result.status === 'invalid-role' ? 400 : 200, result);
    return true;
  }

  if (p === '/ag/api/idle-watcher/status' && req.method === 'GET') {
    res.__tag = 'ag-api';
    sendJson(res, 200, { ok: true, watcher: idleInboxWatcher.getStatus() });
    return true;
  }

  if (p === '/ag/api/flow-log/today' && req.method === 'GET') {
    res.__tag = 'ag-api';
    const reqDate = u.searchParams.get('date') || '';
    const reqProject = u.searchParams.get('project') || '';
    const logData = flowLogger.readFlowLog({ date: reqDate, project: reqProject });
    sendJson(res, logData.ok ? 200 : (logData.statusCode || 400), logData);
    return true;
  }

  if (p === '/ag/api/account/status' && req.method === 'GET') {
    res.__tag = 'ag-api';
    const forceRefresh = u.searchParams.get('refresh') === '1' || u.searchParams.get('refresh') === 'true';
    const accStatus = await agyAccount.getStatus({ refresh: forceRefresh });
    const codexHome = codexHeadless.resolveCodexHome(opts);
    const codexQuota = codexQuotaMod.readCodexQuotaStatus(codexHome);
    sendJson(res, 200, Object.assign({}, accStatus, { codex: codexQuota }));
    return true;
  }

  if (p === '/ag/api/account/login/start' && req.method === 'POST') {
    res.__tag = 'ag-api';
    const startRes = await agyAccount.startLogin();
    sendJson(res, startRes.ok ? 200 : (startRes.statusCode || 500), startRes);
    return true;
  }

  if (p === '/ag/api/account/login/code' && req.method === 'POST') {
    res.__tag = 'ag-api';
    const body = await readJsonBody(req);
    const codeRes = await agyAccount.submitLoginCode(body || {});
    sendJson(res, codeRes.ok ? 200 : (codeRes.statusCode || 400), codeRes);
    return true;
  }

  if (p === '/ag/api/account/login/cancel' && req.method === 'POST') {
    res.__tag = 'ag-api';
    const cancelRes = agyAccount.cancelLogin();
    sendJson(res, 200, cancelRes);
    return true;
  }

  if (p === '/ag/api/account/logout' && req.method === 'POST') {
    res.__tag = 'ag-api';
    const logoutRes = await agyAccount.logout();
    sendJson(res, logoutRes.ok ? 200 : (logoutRes.statusCode || 500), logoutRes);
    return true;
  }

  if (p === '/ag/api/roles/spawn-missing' && (req.method === 'GET' || req.method === 'POST')) {
    res.__tag = 'ag-api';
    const body = req.method === 'POST' ? (await readJsonBody(req)) : {};
    const projectParam = req.method === 'GET'
      ? (u.searchParams.get('project') || '')
      : String((body && body.project) || '');
    const platformParam = req.method === 'GET'
      ? (u.searchParams.get('platform') || 'all')
      : String((body && body.platform) || 'all');
    const dryRun = req.method === 'GET'
      ? true
      : Boolean(body && body.dryRun);
    const result = await spawnMissingRoleSessions({
      project: projectParam,
      platform: platformParam,
      dryRun,
    });
    sendJson(res, 200, result);
    return true;
  }

  const roleNotifyMatch = /^\/ag\/api\/roles\/([A-Za-z0-9_-]+)\/notify$/.exec(p);
  if (roleNotifyMatch && req.method === 'POST') {
    res.__tag = 'ag-api';
    const roleId = roleNotifyMatch[1];
    const body = await readJsonBody(req);
    const targetMd = String((body && body.targetMd) || ('SimpleFileBrain/Agent_Inbox/inbox-' + roleId + '.md')).trim();
    const ticketHint = body && body.ticketId ? ('（重点工单：' + String(body.ticketId).trim() + '）') : '';
    const wakePrompt = String((body && body.prompt) || '').trim() ||
      ('【波浪协作唤醒】请你立刻阅读 `' + targetMd + '`' + ticketHint + '，按其中最新 [DISPATCHED] 工单优先级顺序开工；完成后更新你的 Human_AI_Sync_Info 同步档案、回写收件箱为 [DONE] 并通知 inbox-PM.md。');

    if (roleId === 'FeiTuCart') {
      const cartProj = getProjects().find((x) => x.id === 'FeiTuCart') || resolveFederatedRoleEntry('FeiTuCart') || resolveVirtualDshRoleProject('FeiTuCart');
      if (!cartProj || !canLaunchDsh()) {
        sendJson(res, 200, {
          ok: true,
          status: 'dsh-manual-required',
          platform: 'dsh',
          roleId,
          targetMd,
          wakePrompt,
        });
        return true;
      }
    }

    const { targetProj, targetSession } = resolveOrCreateRoleSession(roleId);
    const targetPlatform = targetSession.engine === 'codex' ? 'codex' : (targetSession.engine === 'dsh' ? 'dsh' : 'antigravity');
    if (targetSession.status === 'running') {
      sendJson(res, 200, {
        ok: true,
        status: 'skipped-busy',
        platform: targetPlatform,
        engine: targetSession.engine || 'agy',
        roleId,
        name: targetProj.name,
        sessionId: targetSession.id,
        conversationId: targetSession.conversationId || '',
        reason: '目标角色正在执行中，已跳过重复唤醒以防并发冲突',
      });
      return true;
    }

    sendUserMessage(targetSession, wakePrompt);
    sendJson(res, 200, {
      ok: true,
      status: 'notified',
      platform: targetPlatform,
      engine: targetSession.engine || 'agy',
      roleId,
      name: targetProj.name,
      sessionId: targetSession.id,
      conversationId: targetSession.conversationId || '',
      targetMd,
    });
    return true;
  }

  // 跨 Agent 文件消息总线 API（支持 ?project=<Prj> / body.project 读写子项目独立总线）
  if (p === '/ag/api/bus/tickets' && req.method === 'GET') {
    res.__tag = 'ag-api';
    const prj = u.searchParams.get('project') || '';
    const inboxDir = bus.resolveInboxDirForProject(getInboxDir(), prj);
    const data = bus.listAllTickets(inboxDir);
    sendJson(res, 200, {
      project: prj,
      inboxDir,
      tickets: data.tickets,
      counts: data.counts,
      roles: data.roles,
      roleMeta: prj ? getProjectsForSlot(prj).filter((x) => x.project === prj).map((x) => ({ id: x.id, name: x.name, platform: x.platform || 'antigravity' })) : getBusRoleMeta(),
    });
    return true;
  }

  if (p === '/ag/api/bus/tickets' && req.method === 'POST') {
    res.__tag = 'ag-api';
    const body = await readJsonBody(req);
    const prj = (body && body.project) || u.searchParams.get('project') || '';
    const ticket = bus.createTicket(bus.resolveInboxDirForProject(getInboxDir(), prj), body || {});
    sendJson(res, 201, { ok: true, project: prj, ticket });
    return true;
  }

  const busMatch = /^\/ag\/api\/bus\/tickets\/([A-Za-z0-9_-]+)\/(dispatch|status)$/.exec(p);
  if (busMatch && req.method === 'POST') {
    res.__tag = 'ag-api';
    const ticketId = busMatch[1];
    const busAction = busMatch[2];
    const body = await readJsonBody(req);
    const prj = (body && body.project) || u.searchParams.get('project') || '';
    const inboxDir = bus.resolveInboxDirForProject(getInboxDir(), prj);

    if (busAction === 'status') {
      const updated = bus.updateTicketStatus(inboxDir, ticketId, {
        status: body && body.status,
        reply: body && body.reply,
      });
      sendJson(res, 200, { ok: true, ticket: updated });
      return true;
    }

    // dispatch：批准并派发给目标角色执行
    const all = bus.listAllTickets(inboxDir).tickets;
    const ticket = all.find((t) => t.id === ticketId);
    if (!ticket) {
      sendJson(res, 404, { error: '未找到工单：' + ticketId });
      return true;
    }
    const targetRole = ticket.to || ticket.inboxRole;
    const inboxDisplay = formatSyncDocDisplayPath(ticket.file);
    const dispatchPrompt = bus.buildDispatchPrompt(ticket, inboxDisplay);

    if (targetRole === 'FeiTuCart') {
      const cartProj = getProjects().find((x) => x.id === 'FeiTuCart') || resolveFederatedRoleEntry('FeiTuCart') || resolveVirtualDshRoleProject('FeiTuCart');
      if (!cartProj || !canLaunchDsh()) {
        const updated = bus.updateTicketStatus(inboxDir, ticketId, {
          status: 'DISPATCHED',
          reply: '已批准派发（DSH 项目，请在 / 页面发送指令执行）',
        });
        sendJson(res, 200, {
          ok: true,
          platform: 'dsh',
          ticket: updated,
          dispatchPrompt,
        });
        return true;
      }
    }

    let targetProj, targetSession;
    try {
      const resolved = resolveOrCreateRoleSession(targetRole);
      targetProj = resolved.targetProj;
      targetSession = resolved.targetSession;
    } catch (e) {
      sendJson(res, 400, { error: e.message });
      return true;
    }
    if (targetSession.status === 'running') {
      sendJson(res, 409, { error: '目标角色 ' + targetProj.name + ' 当前正在执行任务，请等待完成后再派发' });
      return true;
    }

    const updated = bus.updateTicketStatus(inboxDir, ticketId, {
      status: 'DISPATCHED',
      reply: '已通过远程总线派发给 ' + targetProj.name + ' 执行',
    });
    sendUserMessage(targetSession, dispatchPrompt);
    sendJson(res, 200, {
      ok: true,
      platform: targetSession.engine === 'codex' ? 'codex' : (targetSession.engine === 'dsh' ? 'dsh' : 'antigravity'),
      engine: targetSession.engine || 'agy',
      ticket: updated,
      targetSessionId: targetSession.id,
      targetSession: serializeSessionSummary(targetSession),
    });
    return true;
  }

  return false;
}

module.exports = { handleSystemRoutes };
