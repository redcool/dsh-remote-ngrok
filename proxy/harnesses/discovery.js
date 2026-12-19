'use strict';

/**
 * 外部 Harness 已有项目群只读发现器（DSH / Codex）
 *
 * 设计原则：
 * 1. 严格只读扫描本机 DSH（<dshHome>/storages/workspace.json + sessions）与
 *    Codex（<codexHome>/.codex-global-state.json + session_index.jsonl + sessions/*.jsonl），
 *    绝不修改对方配置文件，也不污染 Web AG 自己的 config.json 工作区清单。
 * 2. 输出与 Web AG 工作室/工作区兼容的「项目群 -> 项目 -> 会话」三层树结构，
 *    让用户在侧边栏默认折叠查看、按需展开并直接续聊任意历史会话。
 * 3. 提供 Codex Rollout JSONL 历史消息只读回放（loadCodexSessionHistory），
 *    点击 Codex 历史线程时立即可在 Web AG 中看到过往对话内容。
 */

const fs = require('fs');
const path = require('path');
const dshHeadless = require('../dsh-headless');
const codexHeadless = require('../codex-headless');

function normCwdKey(p) {
  if (!p) return '';
  try {
    return path.resolve(String(p)).replace(/[\\/]+$/, '').toLowerCase();
  } catch (e) {
    return String(p).trim().toLowerCase();
  }
}

function safeDirExists(p) {
  if (!p) return false;
  try {
    return fs.existsSync(p) && fs.statSync(p).isDirectory();
  } catch (e) {
    return false;
  }
}

/**
 * 只读发现 DSH 全部已有工作区及其非归档会话。
 */
function discoverDshProjectGroup(opts, liveStatusMap) {
  const o = opts || {};
  const dshHome = dshHeadless.resolveDshHome(o);
  const wsFile = dshHome ? path.join(dshHome, 'storages', 'workspace.json') : '';
  const liveMap = liveStatusMap instanceof Map ? liveStatusMap : new Map();

  let workspacesObj = {};
  const archivedSet = new Set();
  if (wsFile && fs.existsSync(wsFile)) {
    try {
      const raw = JSON.parse(fs.readFileSync(wsFile, 'utf8'));
      if (raw && raw.tables && raw.tables.workspaces && typeof raw.tables.workspaces === 'object') {
        workspacesObj = raw.tables.workspaces;
      }
      if (raw && raw.global && Array.isArray(raw.global.archivedSessionIds)) {
        for (const aid of raw.global.archivedSessionIds) {
          if (aid) archivedSet.add(String(aid));
        }
      }
    } catch (e) {}
  }

  const diskSessions = (!o.disableDshDiskScan && dshHome) ? dshHeadless.listDshDiskSessions(o) : [];
  const diskById = new Map();
  for (const ds of diskSessions) {
    if (ds && ds.id) diskById.set(String(ds.id), ds);
  }

  const projects = [];
  const seenWsCwd = new Set();
  for (const wsId of Object.keys(workspacesObj)) {
    const ws = workspacesObj[wsId];
    if (!ws || typeof ws !== 'object') continue;
    const cwd = String(ws.cwd || ws.directory || ws.path || '').trim();
    if (!cwd) continue;
    const cwdKey = normCwdKey(cwd);
    seenWsCwd.add(cwdKey);
    const rawSids = Array.isArray(ws.sessionIds) ? ws.sessionIds : [];
    const sessList = [];
    let latestTs = 0;
    for (const sidRaw of rawSids) {
      const sid = String(sidRaw || '').trim();
      if (!sid || archivedSet.has(sid)) continue;
      const disk = diskById.get(sid);
      const live = liveMap.get(sid);
      const updatedAt = Math.max(
        Number(live && live.updatedAt) || 0,
        Number(disk && disk.modifiedMs) || 0
      );
      if (updatedAt > latestTs) latestTs = updatedAt;
      const title = String((live && live.title) || (disk && disk.title) || sid.slice(0, 18)).trim();
      sessList.push({
        id: sid,
        conversationId: sid,
        engine: 'dsh',
        title,
        cwd: (disk && disk.cwd) || cwd,
        updatedAt,
        running: Boolean(live && live.running),
        blank: Boolean(live && live.blank),
      });
    }
    sessList.sort((a, b) => (b.running ? 1 : 0) - (a.running ? 1 : 0) || (b.updatedAt - a.updatedAt));
    const displayName = String(ws.name || '').trim() || path.basename(cwd) || wsId;
    projects.push({
      id: 'dsh_ws:' + wsId,
      workspaceId: wsId,
      name: displayName,
      cwd,
      engine: 'dsh',
      exists: safeDirExists(cwd),
      sessionCount: sessList.length,
      latestUpdatedAt: latestTs,
      runningCount: sessList.filter((x) => x.running).length,
      sessions: sessList,
    });
  }

  projects.sort((a, b) =>
    (b.runningCount - a.runningCount) ||
    (b.latestUpdatedAt - a.latestUpdatedAt) ||
    (b.sessionCount - a.sessionCount) ||
    a.name.localeCompare(b.name)
  );

  const totalSessions = projects.reduce((acc, p) => acc + p.sessionCount, 0);
  return {
    id: 'dsh',
    engine: 'dsh',
    icon: '🌊',
    name: 'DSH 已有项目群',
    projectCount: projects.length,
    sessionCount: totalSessions,
    projects,
  };
}

function walkCodexRolloutFiles(sessionsRoot, maxFiles) {
  const limit = Math.max(10, Number(maxFiles) || 120);
  const found = [];
  if (!sessionsRoot || !fs.existsSync(sessionsRoot)) return found;
  const walk = (dir, depth) => {
    if (depth > 5) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile() && ent.name.endsWith('.jsonl')) {
        try {
          const st = fs.statSync(full);
          found.push({ filePath: full, mtimeMs: st.mtimeMs, size: st.size });
        } catch (e) {}
      }
    }
  };
  walk(sessionsRoot, 0);
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found.slice(0, limit);
}

function isCodexSystemInjectedUserText(text) {
  const t = String(text || '').trim();
  if (!t) return true;
  if (t.startsWith('# AGENTS.md instructions')) return true;
  if (t.startsWith('<environment_context>')) return true;
  if (t.startsWith('<permissions instructions>')) return true;
  if (t.startsWith('<collaboration_mode>')) return true;
  if (t.startsWith('<skills_instructions>')) return true;
  return false;
}

function extractCodexContentText(content) {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const b of content) {
    if (!b || typeof b !== 'object') continue;
    if ((b.type === 'input_text' || b.type === 'output_text' || b.type === 'text') && typeof b.text === 'string') {
      parts.push(b.text);
    }
  }
  return parts.join('\n').trim();
}

const codexRolloutMetaCache = new Map(); // filePath -> { mtimeMs, size, meta }

function parseCodexRolloutMeta(filePath, mtimeMs, size) {
  const cached = codexRolloutMetaCache.get(filePath);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) {
    return cached.meta;
  }
  const meta = { id: '', cwd: '', title: '', updatedAt: mtimeMs || 0, filePath };
  try {
    // 仅读前 128 KB 即可覆盖 session_meta + turn_context + 首条用户消息
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(Math.min(size || 0, 128 * 1024));
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const lines = buf.slice(0, n).toString('utf8').split(/\r?\n/);
    for (const line of lines) {
      if (!line.trim()) continue;
      let o;
      try { o = JSON.parse(line); } catch (e) { continue; }
      if (!o || typeof o !== 'object') continue;
      if (o.type === 'session_meta' && o.payload) {
        if (!meta.id) meta.id = String(o.payload.id || o.payload.session_id || '').trim();
        if (!meta.cwd && o.payload.cwd) meta.cwd = String(o.payload.cwd).trim();
      } else if (o.type === 'turn_context' && o.payload && !meta.cwd && o.payload.cwd) {
        meta.cwd = String(o.payload.cwd).trim();
      } else if (o.type === 'event_msg' && o.payload && o.payload.type === 'user_message' && !meta.title) {
        const txt = String(o.payload.message || '').trim();
        if (txt && !isCodexSystemInjectedUserText(txt)) {
          meta.title = txt.replace(/\s+/g, ' ').slice(0, 48);
        }
      } else if (o.type === 'response_item' && o.payload && o.payload.type === 'message' && o.payload.role === 'user' && !meta.title) {
        const txt = extractCodexContentText(o.payload.content);
        if (txt && !isCodexSystemInjectedUserText(txt)) {
          meta.title = txt.replace(/\s+/g, ' ').slice(0, 48);
        }
      }
      if (meta.id && meta.cwd && meta.title) break;
    }
  } catch (e) {}
  if (!meta.id) {
    const fnMatch = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(path.basename(filePath));
    if (fnMatch) meta.id = fnMatch[1];
  }
  codexRolloutMetaCache.set(filePath, { mtimeMs, size, meta });
  return meta;
}

/**
 * 只读发现 Codex 本地已有项目（.codex-global-state.json + session_index.jsonl + sessions/*.jsonl）。
 */
function discoverCodexProjectGroup(opts) {
  const o = opts || {};
  const codexHome = codexHeadless.resolveCodexHome(o);
  const projectsByKey = new Map();

  // 1. 解析 session_index.jsonl（线程命名与更新时间）
  const indexById = new Map();
  const indexFile = codexHome ? path.join(codexHome, 'session_index.jsonl') : '';
  if (indexFile && fs.existsSync(indexFile)) {
    try {
      const lines = fs.readFileSync(indexFile, 'utf8').split(/\r?\n/);
      for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        try {
          const obj = JSON.parse(line);
          if (obj && obj.id) {
            const ts = obj.updated_at ? Date.parse(obj.updated_at) : 0;
            indexById.set(String(obj.id), {
              id: String(obj.id),
              title: String(obj.thread_name || '').trim(),
              updatedAt: Number.isFinite(ts) ? ts : 0,
            });
          }
        } catch (e) {}
      }
    } catch (e) {}
  }

  // 2. 解析 .codex-global-state.json（local-projects 与线程归属）
  const localProjects = {};
  const threadProjectAssign = {};
  const threadRoots = {};
  const threadHints = {};
  const globalStateFile = codexHome ? path.join(codexHome, '.codex-global-state.json') : '';
  if (globalStateFile && fs.existsSync(globalStateFile)) {
    try {
      const gs = JSON.parse(fs.readFileSync(globalStateFile, 'utf8'));
      if (gs && gs['local-projects'] && typeof gs['local-projects'] === 'object') {
        Object.assign(localProjects, gs['local-projects']);
      }
      if (gs && gs['thread-project-assignments'] && typeof gs['thread-project-assignments'] === 'object') {
        Object.assign(threadProjectAssign, gs['thread-project-assignments']);
      }
      if (gs && gs['thread-writable-roots'] && typeof gs['thread-writable-roots'] === 'object') {
        Object.assign(threadRoots, gs['thread-writable-roots']);
      }
      if (gs && gs['thread-workspace-root-hints'] && typeof gs['thread-workspace-root-hints'] === 'object') {
        Object.assign(threadHints, gs['thread-workspace-root-hints']);
      }
    } catch (e) {}
  }

  const projectByCodexId = new Map();
  for (const pid of Object.keys(localProjects)) {
    const lp = localProjects[pid];
    if (!lp || typeof lp !== 'object') continue;
    const roots = Array.isArray(lp.rootPaths) ? lp.rootPaths.filter(Boolean).map(String) : [];
    const primaryCwd = roots[0] || '';
    if (!primaryCwd) continue;
    const key = 'proj:' + pid;
    const entry = {
      id: 'codex_proj:' + pid,
      name: String(lp.name || path.basename(primaryCwd) || pid).trim(),
      cwd: primaryCwd,
      rootPaths: roots,
      engine: 'codex',
      exists: safeDirExists(primaryCwd),
      latestUpdatedAt: Number(lp.updatedAt) || 0,
      sessions: [],
      _seenIds: new Set(),
    };
    projectsByKey.set(key, entry);
    projectByCodexId.set(pid, entry);
    for (const rp of roots) {
      const nk = normCwdKey(rp);
      if (nk && !projectsByKey.has('cwd:' + nk)) {
        projectsByKey.set('cwd:' + nk, entry);
      }
    }
  }

  // 3. 扫描 rollout JSONL 合并真实线程
  const rollouts = (!o.disableCodexDiskScan && codexHome)
    ? walkCodexRolloutFiles(path.join(codexHome, 'sessions'), 120)
    : [];
  const allThreads = new Map();
  for (const rf of rollouts) {
    const meta = parseCodexRolloutMeta(rf.filePath, rf.mtimeMs, rf.size);
    if (!meta || !meta.id) continue;
    allThreads.set(meta.id, meta);
  }
  for (const [tid, idxInfo] of indexById.entries()) {
    if (!allThreads.has(tid)) {
      allThreads.set(tid, { id: tid, cwd: '', title: idxInfo.title, updatedAt: idxInfo.updatedAt, filePath: '' });
    }
  }

  for (const [tid, tMeta] of allThreads.entries()) {
    const idxInfo = indexById.get(tid);
    const title = String((idxInfo && idxInfo.title) || tMeta.title || ('Codex ' + tid.slice(0, 8))).trim();
    const updatedAt = Math.max(Number(idxInfo && idxInfo.updatedAt) || 0, Number(tMeta.updatedAt) || 0);
    const assign = threadProjectAssign[tid];
    let targetProj = (assign && assign.projectId) ? projectByCodexId.get(String(assign.projectId)) : null;

    let cwd = tMeta.cwd || '';
    if (!cwd && Array.isArray(threadRoots[tid]) && threadRoots[tid][0]) {
      cwd = String(threadRoots[tid][0]);
    }
    if (!cwd && threadHints[tid]) {
      cwd = String(threadHints[tid]);
    }
    if (!targetProj && cwd) {
      targetProj = projectsByKey.get('cwd:' + normCwdKey(cwd)) || null;
    }
    if (!targetProj) {
      const effectiveCwd = cwd || (codexHome || process.cwd());
      const cwdKey = 'cwd:' + normCwdKey(effectiveCwd);
      targetProj = projectsByKey.get(cwdKey) || null;
      if (!targetProj) {
        targetProj = {
          id: 'codex_cwd:' + normCwdKey(effectiveCwd).replace(/[^a-z0-9_-]+/g, '_').slice(-36),
          name: path.basename(effectiveCwd) || 'Codex 会话',
          cwd: effectiveCwd,
          rootPaths: [effectiveCwd],
          engine: 'codex',
          exists: safeDirExists(effectiveCwd),
          latestUpdatedAt: updatedAt,
          sessions: [],
          _seenIds: new Set(),
        };
        projectsByKey.set(cwdKey, targetProj);
      }
    }
    if (!targetProj._seenIds.has(tid)) {
      targetProj._seenIds.add(tid);
      if (updatedAt > targetProj.latestUpdatedAt) targetProj.latestUpdatedAt = updatedAt;
      targetProj.sessions.push({
        id: tid,
        conversationId: tid,
        engine: 'codex',
        title,
        cwd: cwd || targetProj.cwd,
        updatedAt,
        running: false,
      });
    }
  }

  // 去重（同一 project 可能同时挂在 proj: 和 cwd: 键下）
  const uniqueProjects = [];
  const emitted = new Set();
  for (const proj of projectsByKey.values()) {
    if (emitted.has(proj)) continue;
    emitted.add(proj);
    proj.sessions.sort((a, b) => b.updatedAt - a.updatedAt);
    uniqueProjects.push({
      id: proj.id,
      name: proj.name,
      cwd: proj.cwd,
      engine: 'codex',
      exists: proj.exists,
      sessionCount: proj.sessions.length,
      latestUpdatedAt: proj.latestUpdatedAt,
      runningCount: 0,
      sessions: proj.sessions,
    });
  }

  uniqueProjects.sort((a, b) => (b.latestUpdatedAt - a.latestUpdatedAt) || (b.sessionCount - a.sessionCount));
  const totalSessions = uniqueProjects.reduce((acc, p) => acc + p.sessionCount, 0);
  return {
    id: 'codex',
    engine: 'codex',
    icon: '⚡',
    name: 'Codex 已有项目群',
    projectCount: uniqueProjects.length,
    sessionCount: totalSessions,
    projects: uniqueProjects,
  };
}

/**
 * 只读回放某个 Codex Rollout JSONL 的历史对话消息（供点击 Codex 历史会话时即时展示）。
 */
function loadCodexSessionHistory(opts, threadId, maxMessages) {
  const tid = String(threadId || '').trim();
  if (!tid || !codexHeadless.CODEX_SESSION_ID_RE.test(tid)) return [];
  const codexHome = codexHeadless.resolveCodexHome(opts || {});
  if (!codexHome) return [];
  const rollouts = walkCodexRolloutFiles(path.join(codexHome, 'sessions'), 200);
  const target = rollouts.find((rf) => rf.filePath.toLowerCase().includes(tid.toLowerCase()));
  if (!target) return [];

  const limit = Math.max(10, Math.min(200, Number(maxMessages) || 60));
  const messages = [];
  try {
    const raw = fs.readFileSync(target.filePath, 'utf8');
    const lines = raw.split(/\r?\n/);
    let seq = 0;
    for (const line of lines) {
      if (!line.trim()) continue;
      let o;
      try { o = JSON.parse(line); } catch (e) { continue; }
      if (!o || typeof o !== 'object') continue;
      const ts = o.timestamp ? (Date.parse(o.timestamp) || Date.now()) : Date.now();
      if (o.type === 'event_msg' && o.payload) {
        if (o.payload.type === 'user_message') {
          const txt = String(o.payload.message || '').trim();
          if (txt && !isCodexSystemInjectedUserText(txt)) {
            messages.push({ id: 'codex_u_' + (++seq), role: 'user', text: txt, ts, originSource: 'codex' });
          }
        } else if (o.payload.type === 'agent_message') {
          const txt = String(o.payload.message || '').trim();
          if (txt) {
            messages.push({
              id: 'codex_a_' + (++seq),
              role: 'assistant',
              text: txt,
              tools: [],
              subagents: [],
              status: 'DONE',
              error: '',
              ts,
              originSource: 'codex',
            });
          }
        }
      } else if (o.type === 'response_item' && o.payload && o.payload.type === 'message') {
        const role = o.payload.role;
        if (role !== 'user' && role !== 'assistant') continue;
        const txt = extractCodexContentText(o.payload.content);
        if (!txt) continue;
        if (role === 'user' && isCodexSystemInjectedUserText(txt)) continue;
        // 避免与相邻的 event_msg(user_message / agent_message) 重复
        const prev = messages[messages.length - 1];
        if (prev && prev.role === role && prev.text === txt) continue;
        if (role === 'user') {
          messages.push({ id: 'codex_u_' + (++seq), role: 'user', text: txt, ts, originSource: 'codex' });
        } else {
          messages.push({
            id: 'codex_a_' + (++seq),
            role: 'assistant',
            text: txt,
            tools: [],
            subagents: [],
            status: 'DONE',
            error: '',
            ts,
            originSource: 'codex',
          });
        }
      }
    }
  } catch (e) {}
  return messages.length > limit ? messages.slice(-limit) : messages;
}

function discoverExternalHarnessGroups(opts, liveDshStatusMap) {
  const groups = [];
  const dshGroup = discoverDshProjectGroup(opts, liveDshStatusMap);
  if (dshGroup && dshGroup.projectCount > 0) groups.push(dshGroup);
  const codexGroup = discoverCodexProjectGroup(opts);
  if (codexGroup && codexGroup.projectCount > 0) groups.push(codexGroup);
  return groups;
}

module.exports = {
  discoverDshProjectGroup,
  discoverCodexProjectGroup,
  discoverExternalHarnessGroups,
  loadCodexSessionHistory,
};
