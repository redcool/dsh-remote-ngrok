'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const atomicStore = require('./atomic-file-store');

const DEFAULT_POLL_MS = 10 * 60 * 1000;
const AUTO_AFTER_MINUTE_OF_DAY = 5; // 每日 00:05 之后触发前一日归档

function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}

function formatYmd(msOrDate) {
  const d = msOrDate instanceof Date ? msOrDate : new Date(msOrDate || Date.now());
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function getYesterdayYmd(msOrDate) {
  const d = msOrDate instanceof Date ? new Date(msOrDate.getTime()) : new Date(msOrDate || Date.now());
  d.setDate(d.getDate() - 1);
  return formatYmd(d);
}

function getWeekParts(msOrDate) {
  const d = msOrDate instanceof Date ? msOrDate : new Date(msOrDate || Date.now());
  const year = String(d.getFullYear());
  const month = pad2(d.getMonth() + 1);
  const weekNum = Math.ceil(d.getDate() / 7);
  const weekFolder = 'W' + weekNum;
  const weekKey = year + '-' + month + '_' + weekFolder;
  return { year, month, weekNum, weekFolder, weekKey };
}

function resolveStudioDirFromInbox(inboxDir) {
  const raw = String(inboxDir || '').trim();
  if (!raw) return '';
  const norm = path.resolve(raw);
  const base = path.basename(norm).toLowerCase();
  const parent = path.dirname(norm);
  const parentBase = path.basename(parent).toLowerCase();
  if (base === 'agent_inbox' && parentBase === 'simplefilebrain') {
    return path.dirname(parent);
  }
  if (base === 'simplefilebrain') {
    return parent;
  }
  return parent;
}

const IGNORED_STUDIO_SUBDIRS = new Set([
  '.git',
  '.trash',
  'node_modules',
  'tmp',
  'simplefilebrain',
  'sharedassets',
  'ftagentskills',
  'ftcommontools',
  'ftengine',
  'forma',
  'feitudocsprj',
  'vendor',
  'dist',
  'dist-web',
]);

function isDirectorySafe(dirPath) {
  try {
    return Boolean(dirPath && fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory());
  } catch (e) {
    return false;
  }
}

function discoverStudioBrains(studioDir) {
  const dir = String(studioDir || '').trim();
  if (!dir || !isDirectorySafe(dir)) return [];
  const out = [];
  const coreDir = path.join(dir, 'SimpleFileBrain');
  if (
    isDirectorySafe(coreDir) &&
    (isDirectorySafe(path.join(coreDir, 'Agent_Inbox')) || isDirectorySafe(path.join(coreDir, 'Human_AI_Sync_Info')))
  ) {
    out.push({
      name: 'SimpleFileBrain',
      relativeBrainPath: 'SimpleFileBrain',
      project: '',
      dir: coreDir,
      isCore: true,
      isEmbedded: false,
    });
  }
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const subs = [];
    const seenProjects = new Set();

    // 决策 #25：优先扫描一层项目内嵌大脑 <studioRoot>/<Project>/SimpleFileBrain/（需含 Agent_Inbox/，跳过非项目与隐藏目录，不深扫 vendor/）
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const name = ent.name;
      if (!name || name.startsWith('.')) continue;
      const low = name.toLowerCase();
      if (IGNORED_STUDIO_SUBDIRS.has(low)) continue;
      if (/^SimpleFileBrain_/i.test(name)) continue;
      if (!/^[A-Za-z0-9_-]+$/.test(name)) continue;
      const embeddedDir = path.join(dir, name, 'SimpleFileBrain');
      if (!isDirectorySafe(embeddedDir) || !isDirectorySafe(path.join(embeddedDir, 'Agent_Inbox'))) continue;
      const rel = name + '/SimpleFileBrain';
      seenProjects.add(low);
      subs.push({
        name: rel,
        relativeBrainPath: rel,
        project: name,
        dir: embeddedDir,
        isCore: false,
        isEmbedded: true,
      });
    }

    // 向后兼容：若旧工作区仍存在外置 SimpleFileBrain_<Project>/ 且同名项目内嵌大脑不存在，兼容读取避免重复
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const m = /^SimpleFileBrain_([A-Za-z0-9_-]+)$/.exec(ent.name);
      if (!m) continue;
      const prj = m[1];
      if (seenProjects.has(prj.toLowerCase())) continue;
      seenProjects.add(prj.toLowerCase());
      subs.push({
        name: ent.name,
        relativeBrainPath: ent.name,
        project: prj,
        dir: path.join(dir, ent.name),
        isCore: false,
        isEmbedded: false,
      });
    }

    subs.sort((a, b) => a.project.localeCompare(b.project));
    for (const s of subs) out.push(s);
  } catch (e) {}
  return out;
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function findLatestArchivedHash(archiveRoot, agentFolder, prefixName) {
  let bestDate = '';
  let bestHash = '';
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const ent of ents) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.name.startsWith(prefixName + '_') && ent.name.endsWith('.md')) {
        const dm = /(\d{4}-\d{2}-\d{2})\.md$/.exec(ent.name);
        const dt = dm ? dm[1] : '';
        if (dt && dt > bestDate && path.basename(path.dirname(full)) === agentFolder) {
          try {
            bestHash = sha256Buffer(fs.readFileSync(full));
            bestDate = dt;
          } catch (e) {}
        }
      }
    }
  }
  walk(archiveRoot);
  return bestHash;
}

function archiveSubprojectBrain(brain, opts) {
  const o = opts || {};
  const dateStr = String(o.date || formatYmd(Date.now()));
  const mDate = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  const year = mDate ? mDate[1] : String(new Date().getFullYear());
  const month = mDate ? mDate[2] : pad2(new Date().getMonth() + 1);
  const weekFolder = 'W' + Math.ceil((mDate ? Number(mDate[3]) : new Date().getDate()) / 7);
  const archiveRoot = path.join(brain.dir, 'MemoryArchive');
  const weekDir = path.join(archiveRoot, year, month, weekFolder);
  const written = [];
  let skippedExisting = 0;
  let skippedUnchanged = 0;

  function archiveOne(srcFile, agentFolder, prefixName) {
    if (!fs.existsSync(srcFile)) return;
    const destDir = path.join(weekDir, 'agents', agentFolder);
    const destFile = path.join(destDir, prefixName + '_' + dateStr + '.md');
    const rel = 'agents/' + agentFolder + '/' + prefixName + '_' + dateStr + '.md';
    if (fs.existsSync(destFile)) {
      skippedExisting++;
      return;
    }
    const buf = fs.readFileSync(srcFile);
    if (!o.full) {
      const prevHash = findLatestArchivedHash(archiveRoot, agentFolder, prefixName);
      if (prevHash && prevHash === sha256Buffer(buf)) {
        skippedUnchanged++;
        return;
      }
    }
    if (!o.dryRun) {
      atomicStore.atomicWriteFileSync(destFile, buf);
    }
    written.push(rel);
  }

  // 1. Agent_Inbox/board.md
  archiveOne(path.join(brain.dir, 'Agent_Inbox', 'board.md'), '_Shared', '_Shared_board');

  // 2. Human_AI_Sync_Info/Agent同步状态-*.md
  const syncRoot = path.join(brain.dir, 'Human_AI_Sync_Info');
  if (fs.existsSync(syncRoot)) {
    try {
      for (const ent of fs.readdirSync(syncRoot, { withFileTypes: true })) {
        if (!ent.isFile() || !ent.name.endsWith('.md')) continue;
        const mRole = /^Agent同步状态-(.+)\.md$/i.exec(ent.name);
        const roleTag = mRole ? mRole[1].replace(/[\\/:*?"<>|\s]+/g, '_') : ent.name.replace(/\.md$/i, '');
        archiveOne(path.join(syncRoot, ent.name), roleTag, roleTag);
      }
    } catch (e) {}

    // 3. Human_AI_Sync_Info/agents/<RoleId>/*.md（只增不覆写）
    const agentsDir = path.join(syncRoot, 'agents');
    if (fs.existsSync(agentsDir)) {
      try {
        for (const roleEnt of fs.readdirSync(agentsDir, { withFileTypes: true })) {
          if (!roleEnt.isDirectory()) continue;
          const rDir = path.join(agentsDir, roleEnt.name);
          for (const fEnt of fs.readdirSync(rDir, { withFileTypes: true })) {
            if (!fEnt.isFile() || !fEnt.name.endsWith('.md')) continue;
            const destDir = path.join(weekDir, 'agents', roleEnt.name);
            const destFile = path.join(destDir, fEnt.name);
            if (fs.existsSync(destFile)) {
              skippedExisting++;
              continue;
            }
            if (!o.dryRun) {
              atomicStore.atomicWriteFileSync(destFile, fs.readFileSync(path.join(rDir, fEnt.name)));
            }
            written.push('agents/' + roleEnt.name + '/' + fEnt.name);
          }
        }
      } catch (e) {}
    }

    // 4. Human_AI_Sync_Info/meetings/*.md
    const meetDir = path.join(syncRoot, 'meetings');
    if (fs.existsSync(meetDir)) {
      try {
        for (const fEnt of fs.readdirSync(meetDir, { withFileTypes: true })) {
          if (!fEnt.isFile() || !fEnt.name.endsWith('.md')) continue;
          const destDir = path.join(weekDir, 'meetings');
          const destFile = path.join(destDir, fEnt.name);
          if (fs.existsSync(destFile)) {
            skippedExisting++;
            continue;
          }
          if (!o.dryRun) {
            atomicStore.atomicWriteFileSync(destFile, fs.readFileSync(path.join(meetDir, fEnt.name)));
          }
          written.push('meetings/' + fEnt.name);
        }
      } catch (e) {}
    }
  }

  // 5. ProjectManager/FlowLogs/流程日志-*.md（零物理删除，按日期与内容哈希增量同步至 flow_logs/）
  const flowLogsDir = path.join(brain.dir, 'ProjectManager', 'FlowLogs');
  if (fs.existsSync(flowLogsDir)) {
    try {
      const targetFlowName = (!o.full && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)) ? ('流程日志-' + dateStr + '.md') : '';
      for (const fEnt of fs.readdirSync(flowLogsDir, { withFileTypes: true })) {
        if (!fEnt.isFile() || !fEnt.name.endsWith('.md') || !fEnt.name.startsWith('流程日志-')) continue;
        if (targetFlowName && fEnt.name !== targetFlowName) continue;
        const srcFile = path.join(flowLogsDir, fEnt.name);
        const destFile = path.join(weekDir, 'flow_logs', fEnt.name);
        const buf = fs.readFileSync(srcFile);
        if (fs.existsSync(destFile)) {
          try {
            if (sha256Buffer(fs.readFileSync(destFile)) === sha256Buffer(buf)) {
              skippedUnchanged++;
              continue;
            }
          } catch (e) {}
        }
        if (!o.dryRun) {
          atomicStore.atomicWriteFileSync(destFile, buf);
        }
        written.push('flow_logs/' + fEnt.name);
      }
    } catch (e) {}
  }

  if (written.length > 0 && !o.dryRun) {
    fs.mkdirSync(path.join(weekDir, 'weekly_summary'), { recursive: true });
    const manifestFile = path.join(weekDir, 'MANIFEST.md');
    const line = '- `' + dateStr + '`：归档 ' + written.length + ' 份（跳过已存在 ' + skippedExisting + ' / 无变更 ' + skippedUnchanged + '）\n';
    atomicStore.atomicUpdateFileSync(manifestFile, (cur, exists) => {
      if (!exists || !cur) {
        return '# ' + brain.name + ' 周归档索引（' + year + '-' + month + ' ' + weekFolder + '）\n\n' + line;
      }
      return cur + line;
    });
  }

  return {
    brain: brain.relativeBrainPath || brain.name,
    relativeBrainPath: brain.relativeBrainPath || brain.name,
    isEmbedded: Boolean(brain.isEmbedded),
    project: brain.project,
    writtenCount: written.length,
    skippedExisting,
    skippedUnchanged,
    writtenFiles: written,
  };
}

function buildWeeklySummaryPrompt(weekKey, studioDir) {
  const wk = String(weekKey || getWeekParts(Date.now()).weekKey);
  const m = /^(\d{4})-(\d{2})_(W\d+)$/.exec(wk);
  const relDir = m
    ? ('SimpleFileBrain/MemoryArchive/' + m[1] + '/' + m[2] + '/' + m[3] + '/weekly_summary/')
    : 'SimpleFileBrain/MemoryArchive/<YYYY>/<MM>/<Wx>/weekly_summary/';
  return [
    '【每周记忆摘要提醒 · ' + wk + '】',
    '请 PM（或授权 PM_Ops）按《三层文件记忆与 5Why/SWOT 决策方法论规范》整理本周逐角色与工作室级周摘要：',
    '1. 查阅本周 `SimpleFileBrain/MemoryArchive/` 下已自动归档的各 Agent 日记忆与工单记录；',
    '2. 汇总产出写入 `' + relDir + '_StudioSummary_' + wk + '.md`（及重点角色 `<AgentId>_' + wk + '.md`）；',
    '3. 聚焦关键里程碑、5Why 根因沉淀、遗留风险与下周优先级（纯文件落盘，零物理删除）。',
    studioDir ? ('工作区根目录：`' + studioDir + '`') : '',
  ].filter(Boolean).join('\n');
}

function createMemoryArchiver(opts) {
  const o = opts || {};
  const getInboxDir = typeof o.getInboxDir === 'function' ? o.getInboxDir : () => '';
  const nowFn = typeof o.nowFn === 'function' ? o.nowFn : () => Date.now();
  const log = typeof o.log === 'function' ? o.log : () => {};
  const rootDir = o.rootDir || path.resolve(__dirname, '..');
  const stateFile = o.stateFile || path.join(rootDir, 'tmp', 'memory-archive-state.json');
  const execFileFn = typeof o.execFileFn === 'function' ? o.execFileFn : execFile;
  const pollMs = o.pollMs != null ? Number(o.pollMs) : DEFAULT_POLL_MS;
  const disablePersistence = Boolean(o.disablePersistence && !o.stateFile);
  const flowLogger = o.flowLogger || null;
  const onFlowEvent = typeof o.onFlowEvent === 'function' ? o.onFlowEvent : null;

  function emitArchiveFlowEvent(action, summary) {
    const payload = { ts: nowFn(), scope: '归档', action, summary, project: '' };
    try {
      if (onFlowEvent) onFlowEvent(payload);
      else if (flowLogger && typeof flowLogger.appendEvent === 'function') {
        flowLogger.appendEvent(payload).catch(() => {});
      }
    } catch (e) {}
  }

  function archiveCoreFlowLogs(studioDir, dateStr, dryRun, full) {
    const srcDir = path.join(studioDir, 'SimpleFileBrain', 'ProjectManager', 'FlowLogs');
    if (!fs.existsSync(srcDir)) return 0;
    const mDate = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
    const year = mDate ? mDate[1] : String(new Date().getFullYear());
    const month = mDate ? mDate[2] : pad2(new Date().getMonth() + 1);
    const weekFolder = 'W' + Math.ceil((mDate ? Number(mDate[3]) : new Date().getDate()) / 7);
    const destDir = path.join(studioDir, 'SimpleFileBrain', 'MemoryArchive', year, month, weekFolder, 'flow_logs');
    const targetFlowName = (!full && mDate) ? ('流程日志-' + dateStr + '.md') : '';
    let count = 0;
    try {
      for (const fEnt of fs.readdirSync(srcDir, { withFileTypes: true })) {
        if (!fEnt.isFile() || !fEnt.name.endsWith('.md') || !fEnt.name.startsWith('流程日志-')) continue;
        if (targetFlowName && fEnt.name !== targetFlowName) continue;
        const buf = fs.readFileSync(path.join(srcDir, fEnt.name));
        const destFile = path.join(destDir, fEnt.name);
        if (fs.existsSync(destFile)) {
          try {
            if (sha256Buffer(fs.readFileSync(destFile)) === sha256Buffer(buf)) continue;
          } catch (e) {}
        }
        if (!dryRun) {
          atomicStore.atomicWriteFileSync(destFile, buf);
        }
        count++;
      }
    } catch (e) {}
    return count;
  }

  let running = false;
  let state = {
    lastArchivedDate: '',
    lastRunAt: 0,
    lastReason: '',
    lastMode: '',
    lastOk: null,
    lastSummary: '',
    lastError: '',
    lastWeeklyRemindedKey: '',
    lastWeeklyRemindedAt: 0,
    totalRuns: 0,
  };

  function loadState() {
    if (disablePersistence) return;
    try {
      if (!fs.existsSync(stateFile)) return;
      const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        state = Object.assign({}, state, parsed);
      }
    } catch (e) {
      log('[mem-archive] loadState error: ' + e.message);
    }
  }

  function persistState() {
    if (disablePersistence) return;
    try {
      atomicStore.atomicWriteFileSync(stateFile, JSON.stringify(state, null, 2), { encoding: 'utf8' });
    } catch (e) {
      log('[mem-archive] persistState error: ' + e.message);
    }
  }

  function resolvePaths() {
    const studioDir = String(o.studioDir || resolveStudioDirFromInbox(getInboxDir()) || '').trim();
    const scriptPath = String(
      o.archiveScriptPath ||
        (studioDir
          ? path.join(studioDir, 'FTAgentSkills', 'ft-multi-agent-game-studio', 'scripts', 'archive-daily-memory.mjs')
          : '')
    ).trim();
    const scriptExists = Boolean(scriptPath && fs.existsSync(scriptPath));
    return { studioDir, scriptPath, scriptExists };
  }

  function getWeeklyStatus(ms) {
    const now = ms || nowFn();
    const parts = getWeekParts(now);
    const { studioDir } = resolvePaths();
    let hasSummary = false;
    let summaryFiles = [];
    if (studioDir) {
      const sumDir = path.join(
        studioDir,
        'SimpleFileBrain',
        'MemoryArchive',
        parts.year,
        parts.month,
        parts.weekFolder,
        'weekly_summary'
      );
      try {
        if (fs.existsSync(sumDir)) {
          summaryFiles = fs
            .readdirSync(sumDir)
            .filter((name) => name.toLowerCase().endsWith('.md'));
          hasSummary = summaryFiles.length > 0;
        }
      } catch (e) {}
    }
    const remindedThisWeek = state.lastWeeklyRemindedKey === parts.weekKey;
    return {
      weekKey: parts.weekKey,
      year: parts.year,
      month: parts.month,
      weekFolder: parts.weekFolder,
      hasSummary,
      summaryFiles,
      remindedThisWeek,
      due: !hasSummary && !remindedThisWeek,
    };
  }

  function summarizeOutput(stdout) {
    const lines = String(stdout || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (!lines.length) return '执行完成（无新增改动）';
    return lines.slice(-3).join(' | ').slice(0, 260);
  }

  function runArchive(params) {
    const p = params || {};
    const { studioDir, scriptPath, scriptExists } = resolvePaths();
    if (!studioDir) {
      return Promise.reject(new Error('未配置工作室目录（请检查 inbox_dir 配置）'));
    }
    if (!scriptExists) {
      return Promise.reject(new Error('归档脚本不存在：' + scriptPath));
    }
    if (running) {
      return Promise.reject(new Error('日级记忆归档正在执行中，请稍候'));
    }

    const now = nowFn();
    const mode = p.mode === 'yesterday' ? 'yesterday' : (p.date ? 'date' : 'today');
    const targetDate = mode === 'yesterday'
      ? getYesterdayYmd(now)
      : (p.date ? String(p.date).trim() : formatYmd(now));
    const args = [scriptPath, '--target', studioDir];
    if (mode === 'yesterday') args.push('--yesterday');
    else args.push('--date', targetDate);
    if (p.dryRun) args.push('--dry-run');
    if (p.full) args.push('--full');

    running = true;
    const reason = String(p.reason || 'manual');
    log('[mem-archive] running (' + reason + '): node ' + args.join(' '));

    return new Promise((resolve, reject) => {
      execFileFn(
        process.execPath,
        args,
        { cwd: studioDir, timeout: 60000, windowsHide: true },
        (err, stdout, stderr) => {
          running = false;
          const outStr = String(stdout || '');
          const errStr = String(stderr || '');
          state.lastRunAt = nowFn();
          state.lastReason = reason;
          state.lastMode = mode;
          state.totalRuns = (Number(state.totalRuns) || 0) + 1;
          if (err) {
            state.lastOk = false;
            state.lastError = (errStr.trim() || err.message || '执行失败').slice(0, 400);
            persistState();
            log('[mem-archive] failed: ' + state.lastError);
            emitArchiveFlowEvent('失败', targetDate + ' 归档失败（' + reason + '）：' + state.lastError);
            reject(new Error(state.lastError));
            return;
          }
          // 同步归档中台 ProjectManager/FlowLogs/流程日志-*.md（零物理删除）
          const coreFlowArchived = archiveCoreFlowLogs(studioDir, targetDate, Boolean(p.dryRun), Boolean(p.full));
          // 联邦扩展：同步幂等归档全部子项目独立大脑 SimpleFileBrain_<ProjectName>（含 FlowLogs/，零 Token、零物理删除）
          const allBrains = discoverStudioBrains(studioDir);
          const subBrains = allBrains.filter((b) => !b.isCore);
          const subResults = [];
          let subWrittenTotal = 0;
          for (const sb of subBrains) {
            try {
              const sr = archiveSubprojectBrain(sb, { date: targetDate, dryRun: Boolean(p.dryRun), full: Boolean(p.full) });
              subResults.push(sr);
              subWrittenTotal += sr.writtenCount;
            } catch (subErr) {
              subResults.push({ brain: sb.name, project: sb.project, error: subErr.message, writtenCount: 0 });
            }
          }
          state.lastOk = true;
          state.lastError = '';
          const coreSummary = summarizeOutput(outStr);
          const flowNote = coreFlowArchived > 0 ? (' | 中台流程日志 ' + coreFlowArchived + ' 份') : '';
          state.lastSummary = (subBrains.length > 0
            ? (coreSummary + ' | 联邦子大脑 ' + subBrains.length + ' 个（新增 ' + subWrittenTotal + ' 份）')
            : coreSummary) + flowNote;
          if (!p.dryRun && mode === 'yesterday') {
            state.lastArchivedDate = targetDate;
          } else if (!p.dryRun && !state.lastArchivedDate) {
            state.lastArchivedDate = targetDate;
          }
          persistState();
          log('[mem-archive] ok (' + targetDate + '): ' + state.lastSummary);
          emitArchiveFlowEvent('完成', targetDate + ' 归档完成（' + reason + '）：' + state.lastSummary);
          resolve({
            ok: true,
            mode,
            date: targetDate,
            dryRun: Boolean(p.dryRun),
            reason,
            summary: state.lastSummary,
            coreFlowArchived,
            brainsCount: allBrains.length,
            subprojectBrains: subResults,
            stdout: outStr.slice(0, 4000),
            state: Object.assign({}, state),
          });
        }
      );
    });
  }

  function checkAndRunDailyAutoArchive(reason) {
    if (running) return Promise.resolve({ skipped: true, reason: 'already-running' });
    const { studioDir, scriptExists } = resolvePaths();
    if (!studioDir || !scriptExists) {
      return Promise.resolve({ skipped: true, reason: 'script-missing' });
    }
    const now = nowFn();
    const d = new Date(now);
    const minuteOfDay = d.getHours() * 60 + d.getMinutes();
    if (minuteOfDay < AUTO_AFTER_MINUTE_OF_DAY) {
      return Promise.resolve({ skipped: true, reason: 'before-00-05' });
    }
    const yesterday = getYesterdayYmd(now);
    if (state.lastArchivedDate === yesterday) {
      return Promise.resolve({ skipped: true, reason: 'already-archived', date: yesterday });
    }
    return runArchive({ mode: 'yesterday', reason: reason || 'daily-auto' }).catch((e) => ({
      ok: false,
      error: e.message,
    }));
  }

  function onAutoDriverStop(info) {
    const status = String((info && info.status) || '');
    const effMode = String((info && info.effectiveMode) || '');
    if (effMode !== 'night' && status !== 'GOAL_SATISFIED') {
      return Promise.resolve({ skipped: true, reason: 'not-night-or-goal' });
    }
    const { studioDir, scriptExists } = resolvePaths();
    if (!studioDir || !scriptExists) {
      return Promise.resolve({ skipped: true, reason: 'script-missing' });
    }
    const yesterday = getYesterdayYmd(nowFn());
    const mode = state.lastArchivedDate !== yesterday ? 'yesterday' : 'today';
    return runArchive({ mode, reason: 'auto-driver-stop:' + (status || effMode) }).catch((e) => ({
      ok: false,
      error: e.message,
    }));
  }

  function markWeeklyReminded(weekKey) {
    const wk = String(weekKey || getWeekParts(nowFn()).weekKey);
    state.lastWeeklyRemindedKey = wk;
    state.lastWeeklyRemindedAt = nowFn();
    persistState();
    return Object.assign({}, state);
  }

  function getStatus() {
    const { studioDir, scriptPath, scriptExists } = resolvePaths();
    const brains = discoverStudioBrains(studioDir);
    return {
      ok: true,
      studioDir,
      scriptPath,
      scriptExists,
      running,
      brains: brains.map((b) => ({ name: b.name, project: b.project, isCore: b.isCore })),
      state: Object.assign({}, state),
      weekly: getWeeklyStatus(nowFn()),
    };
  }

  loadState();

  let timer = null;
  if (!o.disableTimer) {
    timer = setInterval(() => {
      checkAndRunDailyAutoArchive('daily-timer');
    }, pollMs);
    if (typeof timer.unref === 'function') timer.unref();
  }

  let startupTimer = null;
  if (!o.disableTimer && !o.disableStartupCheck) {
    startupTimer = setTimeout(() => {
      checkAndRunDailyAutoArchive('startup-catchup');
    }, o.startupDelayMs != null ? Number(o.startupDelayMs) : 8000);
    if (typeof startupTimer.unref === 'function') startupTimer.unref();
  }

  function shutdown() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (startupTimer) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
  }

  return {
    getStatus,
    getWeeklyStatus,
    runArchive,
    checkAndRunDailyAutoArchive,
    onAutoDriverStop,
    markWeeklyReminded,
    shutdown,
  };
}

module.exports = {
  createMemoryArchiver,
  resolveStudioDirFromInbox,
  discoverStudioBrains,
  archiveSubprojectBrain,
  formatYmd,
  getYesterdayYmd,
  getWeekParts,
  buildWeeklySummaryPrompt,
};
