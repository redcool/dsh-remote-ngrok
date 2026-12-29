'use strict';

const fs = require('fs');
const path = require('path');
const bus = require('../bus');
const memoryArchiveMod = require('../memory-archive');
const dshHeadless = require('../dsh-headless');
const atomicStore = require('../atomic-file-store');
const { matchProjectForText } = require('./transcript-utils');

function createFederatedStudiosService(ctx) {
  const {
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
    getDshLiveStatusMap,
    getProjectDriverSlots,
  } = ctx;

  function parseBrainRolesMarkdown(readmePath) {
    if (!readmePath || !fs.existsSync(readmePath)) return [];
    try {
      const md = fs.readFileSync(readmePath, 'utf8');
      const roles = [];
      for (const line of md.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('|')) continue;
        const cells = trimmed.split('|').slice(1, -1).map((c) => c.trim());
        if (cells.length < 4) continue;
        if (cells[0].startsWith('---') || /Role ID|角色 ID/i.test(cells[0])) continue;
        const roleId = cells[0].replace(/`/g, '').trim();
        if (!roleId || !/^[A-Za-z0-9_-]{1,64}$/.test(roleId)) continue;
        const label = cells[1].trim() || roleId;
        const platform = cells.length >= 5 ? cells[2].trim() : 'Antigravity';
        const inboxFile = (cells.length >= 5 ? cells[3] : cells[2]).replace(/`/g, '').trim();
        const syncFile = (cells.length >= 5 ? cells[4] : cells[3]).replace(/`/g, '').trim();
        const shortPart = label.includes('·') ? label.split('·').slice(-1)[0].trim() : label;
        roles.push({ id: roleId, label, shortLabel: shortPart || label, platform, inboxFile, syncFile });
      }
      return roles;
    } catch (e) {
      return [];
    }
  }

  function parseBrainLabel(brainDir, fallbackName) {
    for (const rel of [path.join('Agent_Inbox', 'README.md'), 'Readme.md']) {
      const fp = path.join(brainDir, rel);
      try {
        if (!fs.existsSync(fp)) continue;
        const head = fs.readFileSync(fp, 'utf8').slice(0, 600);
        const m = /「([^」\r\n]{1,40})」/.exec(head);
        if (m && m[1].trim()) return m[1].trim();
      } catch (e) {}
    }
    return fallbackName;
  }

  function getPrimaryStudioRoot() {
    const fromInbox = memoryArchiveMod.resolveStudioDirFromInbox(getInboxDir());
    if (fromInbox && fs.existsSync(fromInbox)) return fromInbox;
    const wsList = buildWorkspacesList().workspaces;
    if (wsList.length && wsList[0].cwd) return wsList[0].cwd;
    return ROOT_DIR;
  }

  function resolveSkillScript(studioDir, scriptName) {
    const candidates = [];
    if (studioDir) candidates.push(path.join(studioDir, 'FTAgentSkills', 'ft-multi-agent-game-studio', 'scripts', scriptName));
    const primaryRoot = getPrimaryStudioRoot();
    if (primaryRoot && primaryRoot !== studioDir) {
      candidates.push(path.join(primaryRoot, 'FTAgentSkills', 'ft-multi-agent-game-studio', 'scripts', scriptName));
    }
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return candidates[0] || '';
  }

  function execNodeScript(scriptPath, args, cwd, timeoutMs) {
    return new Promise((resolve, reject) => {
      if (!scriptPath || !fs.existsSync(scriptPath)) {
        reject(new Error('未找到脚本文件：' + (scriptPath || '(空)')));
        return;
      }
      const launch = wrapWorkerCommand(process.execPath, [scriptPath].concat(args || []));
      execFileFn(
        launch.command,
        launch.args,
        { cwd: cwd || path.dirname(scriptPath), timeout: timeoutMs || 60000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
        (err, stdout, stderr) => {
          const out = String(stdout || '').trim();
          const errText = String(stderr || '').trim();
          if (err) {
            reject(new Error(errText || err.message || '脚本执行失败'));
            return;
          }
          let json = null;
          try { json = out ? JSON.parse(out) : null; } catch (e) {}
          resolve({ stdout: out, stderr: errText, json });
        }
      );
    });
  }

  function getFederatedRolesForStudioDir(studioDir) {
    if (!studioDir || !fs.existsSync(studioDir)) return [];
    const brains = memoryArchiveMod.discoverStudioBrains(studioDir).filter((b) => !b.isCore);
    const out = [];
    for (const b of brains) {
      const roles = parseBrainRolesMarkdown(path.join(b.dir, 'Agent_Inbox', 'README.md'));
      const projDir = path.join(studioDir, b.project);
      const roleCwd = fs.existsSync(projDir) && fs.statSync(projDir).isDirectory() ? projDir : studioDir;
      for (const r of roles) {
        out.push({
          id: r.id,
          name: r.label,
          shortLabel: r.shortLabel,
          project: b.project,
          brainName: b.name,
          platform: r.platform,
          aliases: ['_' + r.id + '_', '_' + r.label + '_', 'ft-role:' + r.id],
          cwd: roleCwd,
          exists: fs.existsSync(roleCwd),
          syncFile: r.syncFile ? path.join(b.dir, 'Human_AI_Sync_Info', r.syncFile) : '',
          inboxFile: r.inboxFile ? path.join(b.dir, 'Agent_Inbox', r.inboxFile) : '',
        });
      }
    }
    return out;
  }

  function resolveFederatedRoleEntry(roleId) {
    const clean = String(roleId || '').trim();
    if (!clean) return null;
    const wsList = buildWorkspacesList().workspaces;
    for (const ws of wsList) {
      const list = getFederatedRolesForStudioDir(ws.cwd);
      const hit = list.find((r) => r.id === clean);
      if (hit) return hit;
    }
    return null;
  }

  function matchConversationForRoleId(roleId, roleLabel, desktopConvs, cliConvs, legacyProjectId) {
    const roleTag = 'ft-role:' + String(roleId || '').toLowerCase();
    const idToken = '_' + String(roleId || '').toLowerCase() + '_';
    const labelToken = roleLabel ? ('_' + String(roleLabel).toLowerCase() + '_') : '';
    const checkList = (list) => {
      for (const c of (list || [])) {
        if (!c) continue;
        const tags = Array.isArray(c.tags) ? c.tags.map((t) => String(t).toLowerCase()) : [];
        if (tags.includes(roleTag)) return c;
        const titleLow = String(c.title || '').toLowerCase();
        if (titleLow.includes(idToken) || (labelToken && titleLow.includes(labelToken))) return c;
      }
      return null;
    };
    const direct = checkList(cliConvs) || checkList(desktopConvs);
    if (direct) return direct;
    if (legacyProjectId) {
      return findBestConversationForProject(legacyProjectId, desktopConvs, cliConvs);
    }
    return null;
  }

  function buildMemoryRecoveryPrompt(role, brainName, projectName, projectLabel) {
    const rid = String((role && role.id) || '').trim();
    const label = String((role && role.label) || rid).trim();
    const brain = String(brainName || 'SimpleFileBrain').trim() || 'SimpleFileBrain';
    const syncRel = brain + '/Human_AI_Sync_Info/' + ((role && role.syncFile) || ('Agent同步状态-' + label + '.md'));
    const inboxRel = brain + '/Agent_Inbox/' + ((role && role.inboxFile) || ('inbox-' + rid + '.md'));
    const agentsRel = brain + '/Human_AI_Sync_Info/agents/' + rid + '/';
    const activeViewRel = brain + '/MemoryArchive/_ACTIVE_MEMORY_VIEW.md';
    if (projectName) {
      return '【按身份找回记忆】你好！你是子项目「' + (projectLabel || projectName) + '（' + projectName + '）」专职「' + label + '」（角色 ID：' + rid + '）。' +
        '请立即按顺序重读：1) 中台 SimpleFileBrain/docsRules/（Agent工作纪律.md 含中台PM单口网关纪律）；' +
        '2) 本项目大脑 ' + brain + '/Readme.md、' + brain + '/Agent_Inbox/README.md 与 ' + brain + '/Agent_Inbox/board.md；' +
        '3) 你的同步档案 ' + syncRel + '、收件箱 ' + inboxRel + ' 及工单目录 ' + agentsRel + '；' +
        '4) 优先阅读只读滑动记忆视图 ' + activeViewRel + '（含 [PINNED] 永不遗忘项、近 2 日详版与周/月摘要索引，按需下钻冷库）。' +
        '读完后请简述你当前状态与待办事项，无缝接续工作！';
    }
    return '【按身份找回记忆】你好！你是本工作室专职「' + label + '」（角色 ID：' + rid + '）。' +
      '请立即按顺序重读：1) SimpleFileBrain/Readme.txt 与 SimpleFileBrain/docsRules/（Agent工作纪律.md、Agent代码工程纪律.md）；' +
      '2) 全局路由 SimpleFileBrain/Agent_Inbox/README.md、看板 SimpleFileBrain/Agent_Inbox/board.md 与你的同步档案 ' + syncRel + '；' +
      '3) 你的收件箱 ' + inboxRel + ' 及工单目录 ' + agentsRel + '；' +
      '4) 优先阅读只读滑动记忆视图 SimpleFileBrain/MemoryArchive/_ACTIVE_MEMORY_VIEW.md（含 [PINNED] 永不遗忘项、近 2 日详版与周/月摘要索引，按需下钻冷库）。' +
      '读完后请简述你当前状态与待办事项，无缝接续工作！';
  }

  function discoverFederatedStudios(preloadedDesktopConvs, preloadedCliConvs) {
    const wsBundle = buildWorkspacesList();
    const desktopConvs = preloadedDesktopConvs || listDesktopConversations();
    const cliConvs = preloadedCliConvs || listCliDiskConversations();
    const dshDiskSessions = (!opts.disableDshDiskScan && (opts.dshHome || !opts.disablePersistence))
      ? dshHeadless.listDshDiskSessions(opts)
      : [];
    const studios = [];

    for (const ws of wsBundle.workspaces) {
      const brains = memoryArchiveMod.discoverStudioBrains(ws.cwd);
      const coreBrain = brains.find((b) => b.isCore) || null;
      const coreRolesRaw = coreBrain ? parseBrainRolesMarkdown(path.join(coreBrain.dir, 'Agent_Inbox', 'README.md')) : [];
      const coreRoles = coreRolesRaw.map((r) => {
        let activeSess = null;
        for (const s of sessions.values()) {
          if (s.projectId === r.id) {
            if (!activeSess || s.updatedAt > activeSess.updatedAt) activeSess = s;
          }
        }
        const coreIsCodex = Boolean((activeSess && activeSess.engine === 'codex') || isCodexRole(r.id, r));
        const coreIsDsh = !coreIsCodex && Boolean((activeSess && activeSess.engine === 'dsh') || isDshRole(r.id, r));
        const matchedDsh = coreIsDsh ? dshHeadless.matchDshSessionForRole(r.id, r.label, dshDiskSessions, '') : null;
        const matchedConv = coreIsDsh ? null : matchConversationForRoleId(r.id, r.label, desktopConvs, cliConvs, r.id);
        if (activeSess && matchedDsh && matchedDsh.exactRoleMatch && !activeSess.proc && activeSess.conversationId !== matchedDsh.id) {
          activeSess.conversationId = matchedDsh.id;
          if (matchedDsh.cwd && fs.existsSync(matchedDsh.cwd)) activeSess.cwd = matchedDsh.cwd;
          activeSess.title = matchedDsh.title || activeSess.title;
          activeSess._dshHistoryFingerprint = '';
          activeSess._dshSyncedCursor = -1;
          activeSess._dshLoadedConvId = '';
          ensureLatestHistoryLoaded(activeSess);
        }
        const coreSummary = activeSess ? serializeSessionSummary(activeSess) : null;
        const coreConvId = (activeSess && activeSess.conversationId) || (matchedDsh && matchedDsh.id) || (matchedConv && matchedConv.id) || '';
        const coreLiveDsh = coreIsDsh && coreConvId ? getDshLiveStatusMap().get(coreConvId) : null;
        const coreRunning = Boolean((activeSess && activeSess.status === 'running') || (coreLiveDsh && coreLiveDsh.running));
        return {
          id: r.id,
          label: r.label,
          shortLabel: r.shortLabel,
          platform: coreIsCodex ? 'Codex' : (coreIsDsh ? 'DSH' : r.platform),
          engine: coreIsCodex ? 'codex' : (coreIsDsh ? 'dsh' : 'agy'),
          inboxFile: r.inboxFile,
          syncFile: r.syncFile,
          brainName: 'SimpleFileBrain',
          cwd: (activeSess && activeSess.cwd) || (matchedDsh && matchedDsh.cwd) || ws.cwd,
          sessionId: activeSess ? activeSess.id : '',
          conversationId: coreConvId,
          source: (activeSess && activeSess.originSource) || (matchedDsh ? 'dsh' : ((matchedConv && matchedConv.source) || 'cli')),
          title: (activeSess && activeSess.title) || (matchedDsh && matchedDsh.title) || (matchedConv && matchedConv.title) || ('_' + r.id + '_ ' + r.label),
          isRunning: coreRunning,
          hasSession: Boolean(activeSess || (matchedDsh && matchedDsh.id) || (matchedConv && matchedConv.id)),
          hasError: Boolean(coreSummary && !coreRunning && coreSummary.hasError),
          lastTurnStatus: coreSummary ? (coreSummary.lastTurnStatus || '') : '',
          lastTurnError: coreSummary ? (coreSummary.lastTurnError || '') : '',
          lastTurnTs: coreSummary ? (coreSummary.lastTurnTs || 0) : 0,
          lastActivityTs: Math.max(
            coreSummary ? (coreSummary.lastActivityTs || 0) : 0,
            (coreLiveDsh && Number(coreLiveDsh.updatedAt)) || 0,
            (matchedDsh && Number(matchedDsh.modifiedMs)) || 0,
            (matchedConv && Number(matchedConv.modifiedMs)) || 0
          ),
          updatedAt: activeSess ? (activeSess.updatedAt || 0) : Math.max((matchedDsh && Number(matchedDsh.modifiedMs)) || 0, (matchedConv && Number(matchedConv.modifiedMs)) || 0),
          messageCount: activeSess && Array.isArray(activeSess.messages) ? activeSess.messages.length : 0,
          recoveryPrompt: buildMemoryRecoveryPrompt(r, 'SimpleFileBrain', '', ''),
        };
      });
      const subBrains = brains.filter((b) => !b.isCore);
      const subprojects = [];

      for (const sb of subBrains) {
        const relBrain = sb.relativeBrainPath || sb.name;
        const isEmbedded = Boolean(sb.isEmbedded);
        const label = parseBrainLabel(sb.dir, sb.project);
        const readmePath = path.join(sb.dir, 'Agent_Inbox', 'README.md');
        const roles = parseBrainRolesMarkdown(readmePath);
        const projDir = path.join(ws.cwd, sb.project);
        const projDirExists = fs.existsSync(projDir) && fs.statSync(projDir).isDirectory();
        const hasNestedGit = Boolean(isEmbedded && fs.existsSync(path.join(sb.dir, '.git')));
        const hasGit = isEmbedded
          ? Boolean(projDirExists && fs.existsSync(path.join(projDir, '.git')))
          : fs.existsSync(path.join(sb.dir, '.git'));
        const subInboxDir = path.join(sb.dir, 'Agent_Inbox');
        const busSummary = bus.listAllTickets(subInboxDir);

        let slotState = null;
        const liveSlot = getProjectDriverSlots().get(sb.project) || null;
        if (liveSlot) {
          slotState = liveSlot.getStatus().state;
        } else {
          try {
            const sf = path.join(subInboxDir, 'auto-driver-state.json');
            if (fs.existsSync(sf)) {
              const diskState = JSON.parse(fs.readFileSync(sf, 'utf8'));
              // 服务重启后内存无活跃槽位时，自动将磁盘残留的 RUNNING 修正为 PAUSED_BY_RESTART（不再冒充 STOPPED_BY_HUMAN），避免项目长期误报「工作中」
              if (diskState && diskState.status === 'RUNNING') {
                diskState.status = 'PAUSED_BY_RESTART';
                diskState.stoppedAt = Date.now();
                diskState.lastRestartPausedAt = diskState.stoppedAt;
                diskState.updatedAt = diskState.stoppedAt;
                diskState.restartRecoveryPending = true;
                diskState.stopReason = '服务重启中断运行中槽位，已标为 PAUSED_BY_RESTART 等待稳态自愈续跑或 PM 接管';
                diskState.activeDispatches = [];
                try {
                  atomicStore.atomicWriteFileSync(sf, JSON.stringify(diskState, null, 2), { encoding: 'utf8' });
                } catch (writeErr) {
                  // 忽略磁盘只读/并发写冲突，仍返回内存态修正结果
                }
              }
              slotState = diskState;
            }
          } catch (e) {}
        }

        let runningCount = 0;
        let activeCount = 0;
        const roleNodes = roles.map((r) => {
          const isDevLegacy = r.id === ('Dev_' + sb.project);
          let activeSess = null;
          for (const s of sessions.values()) {
            if (s.projectId === r.id || (isDevLegacy && s.projectId === sb.project)) {
              if (!activeSess || s.updatedAt > activeSess.updatedAt) activeSess = s;
            }
          }
          const roleIsCodex = Boolean((activeSess && activeSess.engine === 'codex') || isCodexRole(r.id, r));
          const roleIsDsh = !roleIsCodex && Boolean((activeSess && activeSess.engine === 'dsh') || isDshRole(r.id, r));
          const matchedDsh = roleIsDsh ? dshHeadless.matchDshSessionForRole(r.id, r.label, dshDiskSessions, isDevLegacy ? sb.project : '') : null;
          const matchedConv = roleIsDsh ? null : matchConversationForRoleId(r.id, r.label, desktopConvs, cliConvs, isDevLegacy ? sb.project : '');
          if (activeSess && matchedDsh && matchedDsh.exactRoleMatch && !activeSess.proc && activeSess.conversationId !== matchedDsh.id) {
            activeSess.conversationId = matchedDsh.id;
            if (matchedDsh.cwd && fs.existsSync(matchedDsh.cwd)) activeSess.cwd = matchedDsh.cwd;
            activeSess.title = matchedDsh.title || activeSess.title;
            activeSess._dshHistoryFingerprint = '';
            activeSess._dshSyncedCursor = -1;
            activeSess._dshLoadedConvId = '';
            ensureLatestHistoryLoaded(activeSess);
          }
          const sessSummary = activeSess ? serializeSessionSummary(activeSess) : null;
          const roleConvId = (activeSess && activeSess.conversationId) || (matchedDsh && matchedDsh.id) || (matchedConv && matchedConv.id) || '';
          const roleLiveDsh = roleIsDsh && roleConvId ? getDshLiveStatusMap().get(roleConvId) : null;
          const isRunning = Boolean((activeSess && activeSess.status === 'running') || (roleLiveDsh && roleLiveDsh.running));
          const hasSession = Boolean(activeSess || (matchedDsh && matchedDsh.id) || (matchedConv && matchedConv.id));
          if (isRunning) runningCount++;
          if (activeSess) activeCount++;
          return {
            id: r.id,
            label: r.label,
            shortLabel: r.shortLabel,
            platform: roleIsCodex ? 'Codex' : (roleIsDsh ? 'DSH' : r.platform),
            engine: roleIsCodex ? 'codex' : (roleIsDsh ? 'dsh' : 'agy'),
            inboxFile: r.inboxFile,
            syncFile: r.syncFile,
            brainName: relBrain,
            relativeBrainPath: relBrain,
            isEmbedded,
            cwd: (activeSess && activeSess.cwd) || (matchedDsh && matchedDsh.cwd) || (projDirExists ? projDir : ws.cwd),
            sessionId: activeSess ? activeSess.id : '',
            conversationId: roleConvId,
            source: (activeSess && activeSess.originSource) || (matchedDsh ? 'dsh' : ((matchedConv && matchedConv.source) || 'cli')),
            title: (activeSess && activeSess.title) || (matchedDsh && matchedDsh.title) || (matchedConv && matchedConv.title) || ('_' + r.id + '_ ' + r.label),
            isRunning,
            hasSession,
            hasError: Boolean(sessSummary && !isRunning && sessSummary.hasError),
            lastTurnStatus: sessSummary ? (sessSummary.lastTurnStatus || '') : '',
            lastTurnError: sessSummary ? (sessSummary.lastTurnError || '') : '',
            lastTurnTs: sessSummary ? (sessSummary.lastTurnTs || 0) : 0,
            lastActivityTs: Math.max(
              sessSummary ? (sessSummary.lastActivityTs || 0) : 0,
              (roleLiveDsh && Number(roleLiveDsh.updatedAt)) || 0,
              (matchedDsh && Number(matchedDsh.modifiedMs)) || 0,
              (matchedConv && Number(matchedConv.modifiedMs)) || 0
            ),
            updatedAt: Math.max(
              activeSess ? (activeSess.updatedAt || 0) : 0,
              (roleLiveDsh && Number(roleLiveDsh.updatedAt)) || 0,
              (matchedDsh && Number(matchedDsh.modifiedMs)) || 0,
              (matchedConv && Number(matchedConv.modifiedMs)) || 0
            ),
            messageCount: activeSess && Array.isArray(activeSess.messages) ? activeSess.messages.length : 0,
            recoveryPrompt: buildMemoryRecoveryPrompt(r, relBrain, sb.project, label),
          };
        });

        const slotRunning = Boolean(liveSlot && slotState && slotState.status === 'RUNNING');
        const openTickets = ((busSummary.counts && busSummary.counts.PENDING) || 0) + ((busSummary.counts && busSummary.counts.DISPATCHED) || 0);
        const moState = runningCount > 0
          ? 'running'
          : ((activeCount > 0 || openTickets > 0 || slotRunning) ? 'active' : 'dormant');

        subprojects.push({
          id: sb.project,
          name: sb.project,
          label,
          studioId: ws.id,
          brainName: relBrain,
          relativeBrainPath: relBrain,
          brainDir: sb.dir,
          isEmbedded,
          projectDir: projDir,
          projectDirExists: projDirExists,
          hasGit,
          hasNestedGit,
          state: moState,
          runningCount,
          activeCount,
          openTickets,
          busCounts: busSummary.counts,
          slotStatus: slotState ? slotState.status : 'IDLE',
          slotRunId: slotState ? (slotState.runId || '') : '',
          roles: roleNodes,
        });
      }

      studios.push({
        id: ws.id,
        name: ws.name,
        cwd: ws.cwd,
        exists: ws.exists,
        isDefault: ws.isDefault,
        isStudioRoot: ws.isStudioRoot,
        hasCoreBrain: Boolean(coreBrain),
        coreBrainDir: coreBrain ? coreBrain.dir : '',
        coreRoleCount: coreRoles.length,
        coreRoles,
        subprojects,
      });
    }
    return studios;
  }


  return {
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
  };
}

module.exports = { createFederatedStudiosService };
