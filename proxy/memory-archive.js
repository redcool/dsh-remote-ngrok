'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const atomicStore = require('./atomic-file-store');
const winHiddenSpawn = require('./win-hidden-spawn');

const DEFAULT_POLL_MS = 10 * 60 * 1000;
const AUTO_AFTER_MINUTE_OF_DAY = 5; // 每日 00:05 之后触发前一日归档
const DEFAULT_COMPACT_RETENTION_HOURS = 48;
const DEFAULT_COMPACT_KEEP_RECENT_DONE = 20;
const DEFAULT_COMPACT_KEEP_RECENT_BOARD_ROWS = 15;
const INBOX_ARCHIVE_FOOTER_PREFIX = '> 📦 历史 `[DONE]` 归档：';
const BOARD_ARCHIVE_FOOTER_PREFIX = '> 📦 历史 `[DONE]` 工单行已滚存至';

function escapeRegExp(s) {
  return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseFlexibleLocalDateMs(rawText) {
  const s = String(rawText || '').trim();
  if (!s) return NaN;
  const m = /(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
  if (!m) return NaN;
  const dt = new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    m[4] ? Number(m[4]) : 0,
    m[5] ? Number(m[5]) : 0,
    m[6] ? Number(m[6]) : 0
  );
  return Number.isNaN(dt.getTime()) ? NaN : dt.getTime();
}

function parseDateFromTicketIdMs(ticketId) {
  const m = /(?:^|[-_])(20\d{2})(\d{2})(\d{2})(?:[-_]|$)/.exec(String(ticketId || ''));
  if (!m) return NaN;
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0);
  return Number.isNaN(dt.getTime()) ? NaN : dt.getTime();
}

function getYearMonthParts(ms) {
  const d = new Date(Number.isFinite(ms) ? ms : Date.now());
  return {
    year: String(d.getFullYear()),
    month: pad2(d.getMonth() + 1),
  };
}

/**
 * 决策 #49：单份活跃收件箱（inbox-<Role>.md）48h 零删除滚存瘦身。
 * - 绝对保留全部非 [DONE] 条目（PENDING/DISPATCHED/IN_PROGRESS/BLOCKED/REVIEWING/REJECTED）；
 * - [DONE] 条目保留「最近 retentionHours 小时内完成 OR 最新前 keepRecentDone 条」；
 * - 超出阈值的老 [DONE] 条目先按工单 ID 幂等追加至 MemoryArchive/YYYY/MM/inbox-<Role>-archive.md，
 *   确认落盘后再原子重写活跃收件箱（零物理删除、防撕裂）。
 */
function compactInboxFile(inboxFilePath, brainDir, options) {
  const opts = options || {};
  const nowMs = opts.nowMs != null ? Number(opts.nowMs) : Date.now();
  const retentionHours = opts.retentionHours != null ? Math.max(0, Number(opts.retentionHours)) : DEFAULT_COMPACT_RETENTION_HOURS;
  const keepRecentDone = opts.keepRecentDone != null ? Math.max(0, Number(opts.keepRecentDone)) : DEFAULT_COMPACT_KEEP_RECENT_DONE;
  const dryRun = Boolean(opts.dryRun);

  if (!inboxFilePath || !fs.existsSync(inboxFilePath)) {
    return { file: inboxFilePath, archivedCount: 0, keptCount: 0, totalEntries: 0, archiveFiles: [] };
  }
  const raw = fs.readFileSync(inboxFilePath, 'utf8');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const normalized = raw.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');

  const headerRe = /^###\s+\[([^\]]+)\]\s+([A-Za-z0-9_-]+)\s*\|\s*(.*)$/;
  const entryStarts = [];
  for (let i = 0; i < lines.length; i++) {
    const m = headerRe.exec(lines[i].trim());
    if (m) {
      entryStarts.push({
        lineIndex: i,
        status: String(m[1] || '').trim().toUpperCase(),
        id: String(m[2] || '').trim(),
      });
    }
  }
  if (entryStarts.length === 0) {
    return { file: inboxFilePath, archivedCount: 0, keptCount: 0, totalEntries: 0, archiveFiles: [] };
  }

  const preamble = lines.slice(0, entryStarts[0].lineIndex).join('\n').replace(/\n+$/, '');
  const entries = [];
  for (let idx = 0; idx < entryStarts.length; idx++) {
    const start = entryStarts[idx].lineIndex;
    const end = idx + 1 < entryStarts.length ? entryStarts[idx + 1].lineIndex : lines.length;
    const blockLines = lines.slice(start, end);
    // 剔除此前滚存追加的末尾归档跳转提示行，避免重复嵌套
    while (blockLines.length > 0) {
      const tail = blockLines[blockLines.length - 1].trim();
      if (!tail || tail.startsWith(INBOX_ARCHIVE_FOOTER_PREFIX)) {
        blockLines.pop();
      } else {
        break;
      }
    }
    const blockText = blockLines.join('\n').trimEnd();
    const compMatch = /^-\s+\*\*completed_at\*\*\s*:\s*(.+)$/m.exec(blockText);
    const createdMatch = /^-\s+\*\*created\*\*\s*:\s*(.+)$/m.exec(blockText);
    let tsMs = parseFlexibleLocalDateMs(compMatch ? compMatch[1] : '');
    if (!Number.isFinite(tsMs)) tsMs = parseFlexibleLocalDateMs(createdMatch ? createdMatch[1] : '');
    if (!Number.isFinite(tsMs)) tsMs = parseDateFromTicketIdMs(entryStarts[idx].id);

    entries.push({
      index: idx,
      status: entryStarts[idx].status,
      id: entryStarts[idx].id,
      blockText,
      tsMs,
    });
  }

  const doneEntries = entries.filter((e) => e.status === 'DONE');
  const sortedDoneNewestFirst = doneEntries.slice().sort((a, b) => {
    const ta = Number.isFinite(a.tsMs) ? a.tsMs : -1;
    const tb = Number.isFinite(b.tsMs) ? b.tsMs : -1;
    if (tb !== ta) return tb - ta;
    return b.index - a.index;
  });
  const keepRecentSet = new Set(sortedDoneNewestFirst.slice(0, keepRecentDone).map((e) => e.index));
  const retentionMs = retentionHours * 3600 * 1000;

  const keptEntries = [];
  const toArchiveEntries = [];
  for (const entry of entries) {
    if (entry.status !== 'DONE') {
      keptEntries.push(entry);
      continue;
    }
    const withinRetention = Number.isFinite(entry.tsMs) && (nowMs - entry.tsMs) <= retentionMs;
    if (withinRetention || keepRecentSet.has(entry.index)) {
      keptEntries.push(entry);
    } else {
      toArchiveEntries.push(entry);
    }
  }

  if (toArchiveEntries.length === 0) {
    return {
      file: inboxFilePath,
      archivedCount: 0,
      keptCount: keptEntries.length,
      totalEntries: entries.length,
      archiveFiles: [],
    };
  }

  const baseName = path.basename(inboxFilePath, '.md'); // e.g. inbox-PM_Ops
  const buckets = new Map();
  for (const entry of toArchiveEntries) {
    const ym = getYearMonthParts(Number.isFinite(entry.tsMs) ? entry.tsMs : nowMs);
    const key = ym.year + '/' + ym.month;
    if (!buckets.has(key)) buckets.set(key, { year: ym.year, month: ym.month, items: [] });
    buckets.get(key).items.push(entry);
  }

  const archiveFiles = [];
  const latestYm = Array.from(buckets.values()).sort((a, b) => (b.year + b.month).localeCompare(a.year + a.month))[0];

  if (!dryRun) {
    // 第一步：先将待迁移条目按工单 ID 幂等追加至 MemoryArchive/YYYY/MM/<inbox>-archive.md
    for (const bucket of buckets.values()) {
      const archiveFile = path.join(brainDir, 'MemoryArchive', bucket.year, bucket.month, baseName + '-archive.md');
      archiveFiles.push(archiveFile);
      atomicStore.atomicUpdateFileSync(archiveFile, (existing, exists) => {
        const cur = exists && existing
          ? existing.replace(/\r\n/g, '\n')
          : ('# 历史收件箱归档 — ' + baseName + '（' + bucket.year + '-' + bucket.month + '）\n\n> 由 `dsh-remote` 48h 零删除滚存归档（按工单 ID 幂等去重）。\n');
        const additions = [];
        for (const item of bucket.items) {
          const dupRe = new RegExp('^###\\s+\\[[^\\]]+\\]\\s+' + escapeRegExp(item.id) + '\\s*\\|', 'm');
          if (dupRe.test(cur)) continue;
          additions.push(item.blockText);
        }
        if (additions.length === 0) return undefined;
        const prefix = cur.endsWith('\n\n') ? '' : (cur.endsWith('\n') ? '\n' : '\n\n');
        return cur + prefix + additions.join('\n\n') + '\n';
      });
    }

    // 第二步：归档落盘成功后，再原子重写活跃收件箱
    const footerRel = '../MemoryArchive/' + latestYm.year + '/' + latestYm.month + '/' + baseName + '-archive.md';
    const footerLine = INBOX_ARCHIVE_FOOTER_PREFIX + '超出 48h 且超过近 ' + keepRecentDone + ' 条的老旧 `[DONE]` 条目已零删除滚存至 `' + footerRel + '`。';
    const rebuiltParts = [];
    if (preamble) rebuiltParts.push(preamble);
    for (const item of keptEntries) rebuiltParts.push(item.blockText);
    rebuiltParts.push(footerLine);
    const rebuilt = rebuiltParts.join('\n\n') + '\n';
    const outContent = eol === '\r\n' ? rebuilt.replace(/\n/g, '\r\n') : rebuilt;
    atomicStore.atomicWriteFileSync(inboxFilePath, outContent, { encoding: 'utf8' });
  } else {
    for (const bucket of buckets.values()) {
      archiveFiles.push(path.join(brainDir, 'MemoryArchive', bucket.year, bucket.month, baseName + '-archive.md'));
    }
  }

  return {
    file: inboxFilePath,
    archivedCount: toArchiveEntries.length,
    keptCount: keptEntries.length,
    totalEntries: entries.length,
    archiveFiles,
  };
}

/**
 * 决策 #49：总控板（board.md）历史 [DONE] 行零删除滚存瘦身。
 * - 完整保留顶部摘要、架构图、部门表、依赖表、人类决策记录与工单表表头；
 * - 仅对含「工单号 + 状态」列的工单追踪表，保留全部非 [DONE] 行 + 最近 keepRecentBoardRows 条 [DONE] 行；
 * - 更早的 [DONE] 行按工单 ID 幂等滚存至 MemoryArchive/YYYY/MM/board-archive-YYYY-MM.md，并在表末加 1 行跳转提示。
 */
function compactBoardFile(boardFilePath, brainDir, options) {
  const opts = options || {};
  const nowMs = opts.nowMs != null ? Number(opts.nowMs) : Date.now();
  const keepRecentBoardRows = opts.keepRecentBoardRows != null
    ? Math.max(0, Number(opts.keepRecentBoardRows))
    : DEFAULT_COMPACT_KEEP_RECENT_BOARD_ROWS;
  const dryRun = Boolean(opts.dryRun);

  if (!boardFilePath || !fs.existsSync(boardFilePath)) {
    return { file: boardFilePath, archivedCount: 0, keptCount: 0, archiveFiles: [] };
  }
  const raw = fs.readFileSync(boardFilePath, 'utf8');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.replace(/\r\n/g, '\n').split('\n');

  // 查找工单追踪表表头：包含「工单号」与「状态」且紧跟分隔行 | --- |
  let tableHeaderIdx = -1;
  for (let i = 0; i < lines.length - 1; i++) {
    const ln = lines[i].trim();
    const nextLn = lines[i + 1].trim();
    if (
      ln.startsWith('|') &&
      ln.includes('工单号') &&
      ln.includes('状态') &&
      /^\|[\s:|-]+\|$/.test(nextLn)
    ) {
      tableHeaderIdx = i;
      break;
    }
  }
  if (tableHeaderIdx < 0) {
    return { file: boardFilePath, archivedCount: 0, keptCount: 0, archiveFiles: [] };
  }

  const headerLine = lines[tableHeaderIdx];
  const sepLine = lines[tableHeaderIdx + 1];
  const dataStartIdx = tableHeaderIdx + 2;
  let dataEndIdx = dataStartIdx;
  while (dataEndIdx < lines.length && lines[dataEndIdx].trim().startsWith('|')) {
    dataEndIdx++;
  }

  const rowRecords = [];
  for (let i = dataStartIdx; i < dataEndIdx; i++) {
    const rowText = lines[i];
    const cells = rowText.split('|').slice(1, -1).map((c) => c.trim());
    const idRaw = (cells[0] || '').replace(/`/g, '').trim();
    const statusRaw = cells[1] || '';
    const isDone = /\[DONE\]/i.test(statusRaw);
    rowRecords.push({
      index: i - dataStartIdx,
      id: idRaw,
      isDone,
      rowText,
      tsMs: parseDateFromTicketIdMs(idRaw),
    });
  }

  const doneRows = rowRecords.filter((r) => r.isDone);
  if (doneRows.length <= keepRecentBoardRows) {
    return { file: boardFilePath, archivedCount: 0, keptCount: rowRecords.length, archiveFiles: [] };
  }

  const keepDoneIndices = new Set(doneRows.slice(-keepRecentBoardRows).map((r) => r.index));
  const keptRows = [];
  const archivedRows = [];
  for (const r of rowRecords) {
    if (!r.isDone || keepDoneIndices.has(r.index)) {
      keptRows.push(r);
    } else {
      archivedRows.push(r);
    }
  }

  const buckets = new Map();
  for (const row of archivedRows) {
    const ym = getYearMonthParts(Number.isFinite(row.tsMs) ? row.tsMs : nowMs);
    const key = ym.year + '/' + ym.month;
    if (!buckets.has(key)) buckets.set(key, { year: ym.year, month: ym.month, items: [] });
    buckets.get(key).items.push(row);
  }

  const archiveFiles = [];
  const latestYm = Array.from(buckets.values()).sort((a, b) => (b.year + b.month).localeCompare(a.year + a.month))[0];

  if (!dryRun) {
    // 第一步：先按工单 ID 幂等滚存至 MemoryArchive/YYYY/MM/board-archive-YYYY-MM.md
    for (const bucket of buckets.values()) {
      const archiveFile = path.join(
        brainDir,
        'MemoryArchive',
        bucket.year,
        bucket.month,
        'board-archive-' + bucket.year + '-' + bucket.month + '.md'
      );
      archiveFiles.push(archiveFile);
      atomicStore.atomicUpdateFileSync(archiveFile, (existing, exists) => {
        const cur = exists && existing
          ? existing.replace(/\r\n/g, '\n')
          : (
            '# 总控板历史工单归档（' + bucket.year + '-' + bucket.month + '）\n\n' +
            '> 由 `dsh-remote` 零删除滚存归档（按工单号幂等去重）。\n\n' +
            headerLine + '\n' + sepLine + '\n'
          );
        const additions = [];
        for (const item of bucket.items) {
          if (item.id) {
            const dupRe = new RegExp('^\\|\\s*`?' + escapeRegExp(item.id) + '`?\\s*\\|', 'm');
            if (dupRe.test(cur)) continue;
          } else if (cur.includes(item.rowText)) {
            continue;
          }
          additions.push(item.rowText);
        }
        if (additions.length === 0) return undefined;
        const prefix = cur.endsWith('\n') ? '' : '\n';
        return cur + prefix + additions.join('\n') + '\n';
      });
    }

    // 第二步：归档落盘成功后原子重写 board.md（保留全部表前/表后结构，表末插入/刷新 1 行跳转提示）
    const beforeLines = lines.slice(0, dataStartIdx);
    const afterLines = lines.slice(dataEndIdx);
    // 清理表后紧邻的旧跳转提示行避免重复
    let trimPos = 0;
    while (trimPos < afterLines.length && afterLines[trimPos].trim() === '') trimPos++;
    if (trimPos < afterLines.length && afterLines[trimPos].trim().startsWith(BOARD_ARCHIVE_FOOTER_PREFIX)) {
      afterLines.splice(trimPos, 1);
      if (trimPos < afterLines.length && afterLines[trimPos].trim() === '') {
        afterLines.splice(trimPos, 1);
      }
    }
    const relArch = '../MemoryArchive/' + latestYm.year + '/' + latestYm.month + '/board-archive-' + latestYm.year + '-' + latestYm.month + '.md';
    const pointerLine = BOARD_ARCHIVE_FOOTER_PREFIX + ' `' + relArch + '`（零物理删除，保留全部未完单与最近 ' + keepRecentBoardRows + ' 条 `[DONE]`）。';

    const newLines = beforeLines
      .concat(keptRows.map((r) => r.rowText))
      .concat(['', pointerLine])
      .concat(afterLines);
    const rebuilt = newLines.join('\n');
    const outContent = eol === '\r\n' ? rebuilt.replace(/\n/g, '\r\n') : rebuilt;
    atomicStore.atomicWriteFileSync(boardFilePath, outContent, { encoding: 'utf8' });
  } else {
    for (const bucket of buckets.values()) {
      archiveFiles.push(path.join(
        brainDir,
        'MemoryArchive',
        bucket.year,
        bucket.month,
        'board-archive-' + bucket.year + '-' + bucket.month + '.md'
      ));
    }
  }

  return {
    file: boardFilePath,
    archivedCount: archivedRows.length,
    keptCount: keptRows.length,
    archiveFiles,
  };
}

/**
 * 遍历全工作室（中台 SimpleFileBrain + 全部子项目大脑）执行收件箱与总控板 48h 零删除滚存瘦身。
 * 自动跳过 archive_legacy/ 等子目录。
 */
function compactInboxesAndBoards(studioDir, options) {
  const opts = options || {};
  const brains = discoverStudioBrains(studioDir);
  let totalArchivedInboxes = 0;
  let totalArchivedBoardRows = 0;
  const details = [];

  for (const brain of brains) {
    const inboxRoot = path.join(brain.dir, 'Agent_Inbox');
    if (!fs.existsSync(inboxRoot)) continue;
    try {
      const entries = fs.readdirSync(inboxRoot, { withFileTypes: true });
      for (const ent of entries) {
        // 仅处理顶层 inbox-*.md 文件，自动忽略 archive_legacy/、receipts/ 等子目录
        if (!ent.isFile()) continue;
        if (!/^inbox-.+\.md$/i.test(ent.name)) continue;
        const fullPath = path.join(inboxRoot, ent.name);
        try {
          const r = compactInboxFile(fullPath, brain.dir, opts);
          if (r.archivedCount > 0) {
            totalArchivedInboxes += r.archivedCount;
            details.push({ kind: 'inbox', brain: brain.name, file: ent.name, archivedCount: r.archivedCount });
          }
        } catch (e) {}
      }
    } catch (e) {}

    const boardFile = path.join(inboxRoot, 'board.md');
    if (fs.existsSync(boardFile)) {
      try {
        const br = compactBoardFile(boardFile, brain.dir, opts);
        if (br.archivedCount > 0) {
          totalArchivedBoardRows += br.archivedCount;
          details.push({ kind: 'board', brain: brain.name, file: 'board.md', archivedCount: br.archivedCount });
        }
      } catch (e) {}
    }
  }

  return {
    totalArchived: totalArchivedInboxes + totalArchivedBoardRows,
    totalArchivedInboxes,
    totalArchivedBoardRows,
    brainsChecked: brains.length,
    details,
  };
}

/**
 * 解析 archive-daily-memory.mjs 标准输出（支持 JSON 结构或普通文本），杜绝原始 JSON 碎片拼入 FlowLogs。
 */
function parseCoreArchiveMetrics(stdout) {
  const raw = String(stdout || '').trim();
  if (!raw) return { parsed: false, coreNewCount: 0, fallbackText: '无新增改动' };
  const firstBrace = raw.indexOf('{');
  const lastBrace = raw.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const obj = JSON.parse(raw.slice(firstBrace, lastBrace + 1));
      if (obj && typeof obj === 'object') {
        const writtenCount = Number(obj.writtenCount) || 0;
        const writtenTicketsCount = Number(obj.writtenTicketsCount) || 0;
        const writtenMeetingsCount = Number(obj.writtenMeetingsCount) || 0;
        const tempMaterializedTicketsCount = Number(obj.tempMaterializedTicketsCount) || 0;
        const coreNewCount = writtenCount + writtenTicketsCount + writtenMeetingsCount + tempMaterializedTicketsCount;
        return {
          parsed: true,
          coreNewCount,
          writtenCount,
          writtenTicketsCount,
          writtenMeetingsCount,
          tempMaterializedTicketsCount,
          status: String(obj.status || ''),
        };
      }
    } catch (e) {}
  }
  const cleanLines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^[{}\[\],"]/.test(l));
  return {
    parsed: false,
    coreNewCount: 0,
    fallbackText: cleanLines.length ? cleanLines[cleanLines.length - 1].slice(0, 80) : '完成',
  };
}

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

const DERIVED_MEMORY_DIRS = new Set(['daily_summary', 'weekly_summary']);

function isDerivedMemoryArtifactName(fileName) {
  const base = path.basename(String(fileName || ''));
  if (!base) return false;
  if (base === '_ACTIVE_MEMORY_VIEW.md') return true;
  if (/^MONTHLY-SUMMARY(?:_[\d-]+)?\.md$/i.test(base)) return true;
  if (/^日摘要_\d{4}-\d{2}-\d{2}\.md$/i.test(base)) return true;
  if (/^_StudioSummary_\d{4}-\d{2}_W\d+\.md$/i.test(base)) return true;
  if (/^.+_摘要_\d{4}-\d{2}-\d{2}\.md$/i.test(base)) return true;
  return false;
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
        if (DERIVED_MEMORY_DIRS.has(ent.name)) continue;
        walk(full);
      } else if (ent.name.startsWith(prefixName + '_') && ent.name.endsWith('.md')) {
        if (isDerivedMemoryArtifactName(ent.name)) continue;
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
        if (!ent.isFile() || !ent.name.endsWith('.md') || isDerivedMemoryArtifactName(ent.name)) continue;
        const mRole = /^Agent同步状态-(.+)\.md$/i.exec(ent.name);
        const roleTag = mRole ? mRole[1].replace(/[\\/:*?"<>|\s]+/g, '_') : ent.name.replace(/\.md$/i, '');
        archiveOne(path.join(syncRoot, ent.name), roleTag, roleTag);
      }
    } catch (e) {}

    // 3. Human_AI_Sync_Info/agents/<RoleId>/*.md（只增不覆写，严防派生摘要入档）
    const agentsDir = path.join(syncRoot, 'agents');
    if (fs.existsSync(agentsDir)) {
      try {
        for (const roleEnt of fs.readdirSync(agentsDir, { withFileTypes: true })) {
          if (!roleEnt.isDirectory() || DERIVED_MEMORY_DIRS.has(roleEnt.name)) continue;
          const rDir = path.join(agentsDir, roleEnt.name);
          for (const fEnt of fs.readdirSync(rDir, { withFileTypes: true })) {
            if (!fEnt.isFile() || !fEnt.name.endsWith('.md') || isDerivedMemoryArtifactName(fEnt.name)) continue;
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
          if (!fEnt.isFile() || !fEnt.name.endsWith('.md') || isDerivedMemoryArtifactName(fEnt.name)) continue;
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
  const wrapCommandFn = typeof o.wrapCommandFn === 'function'
    ? o.wrapCommandFn
    : (typeof o.execFileFn === 'function'
      ? null
      : (cmd, args) => winHiddenSpawn.wrapHiddenDesktopCommand(cmd, args));
  const pollMs = o.pollMs != null ? Number(o.pollMs) : DEFAULT_POLL_MS;
  const disablePersistence = Boolean(o.disablePersistence && !o.stateFile);
  const flowLogger = o.flowLogger || null;
  const onFlowEvent = typeof o.onFlowEvent === 'function' ? o.onFlowEvent : null;
  const disableCompactionDefault = Boolean(o.disableCompaction);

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
    lastViewRefreshAt: 0,
    lastViewOk: null,
    lastViewSummary: '',
    lastViewError: '',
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
    const summarizeScriptPath = String(
      o.summarizeScriptPath ||
        (studioDir
          ? path.join(studioDir, 'FTAgentSkills', 'ft-multi-agent-game-studio', 'scripts', 'summarize-memory.mjs')
          : '')
    ).trim();
    const summarizeScriptExists = Boolean(summarizeScriptPath && fs.existsSync(summarizeScriptPath));
    return { studioDir, scriptPath, scriptExists, summarizeScriptPath, summarizeScriptExists };
  }

  function refreshMemoryView(params) {
    const p = params || {};
    const { studioDir, summarizeScriptPath, summarizeScriptExists } = resolvePaths();
    if (!studioDir) {
      return Promise.reject(new Error('未配置工作室目录（请检查 inbox_dir 配置）'));
    }
    if (!summarizeScriptExists) {
      return Promise.reject(new Error('摘要脚本不存在：' + summarizeScriptPath));
    }
    const scope = String(p.scope || 'all').trim().toLowerCase();
    if (!/^(daily|weekly|monthly|view|all)$/.test(scope)) {
      return Promise.reject(new Error('非法 scope 参数：' + scope));
    }
    const dateStr = p.date ? String(p.date).trim() : formatYmd(nowFn());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return Promise.reject(new Error('非法 date 参数，应为 YYYY-MM-DD'));
    }
    const weekStr = p.week ? String(p.week).trim() : '';
    if (weekStr && !/^\d{4}-\d{2}_W[1-5]$/.test(weekStr)) {
      return Promise.reject(new Error('非法 week 参数，应为 YYYY-MM_Wx'));
    }
    const monthStr = p.month ? String(p.month).trim() : '';
    if (monthStr && !/^\d{4}-\d{2}$/.test(monthStr)) {
      return Promise.reject(new Error('非法 month 参数，应为 YYYY-MM'));
    }
    const projectStr = p.project ? String(p.project).trim() : 'all';
    if (projectStr && !/^[A-Za-z0-9_-]+$/.test(projectStr)) {
      return Promise.reject(new Error('非法 project 参数'));
    }

    const args = [summarizeScriptPath, '--target', studioDir, '--scope', scope, '--date', dateStr, '--project', projectStr, '--json'];
    if (weekStr) args.push('--week', weekStr);
    if (monthStr) args.push('--month', monthStr);
    if (p.dryRun) args.push('--dry-run');
    const reason = String(p.reason || 'manual-refresh');

    return new Promise((resolve, reject) => {
      const launch = wrapCommandFn
        ? wrapCommandFn(process.execPath, args)
        : { command: process.execPath, args };
      execFileFn(
        launch.command,
        launch.args,
        { cwd: studioDir, timeout: 60000, windowsHide: true },
        (err, stdout, stderr) => {
          const outStr = String(stdout || '').trim();
          const errStr = String(stderr || '').trim();
          state.lastViewRefreshAt = nowFn();
          if (err) {
            state.lastViewOk = false;
            state.lastViewError = (errStr || err.message || '摘要刷新失败').slice(0, 400);
            persistState();
            log('[mem-archive] refreshMemoryView failed: ' + state.lastViewError);
            reject(new Error(state.lastViewError));
            return;
          }
          let parsed = null;
          try {
            const fb = outStr.indexOf('{');
            const lb = outStr.lastIndexOf('}');
            if (fb >= 0 && lb > fb) parsed = JSON.parse(outStr.slice(fb, lb + 1));
          } catch (e) {}
          const brainsCount = parsed ? Number(parsed.brainsCount) || 0 : 0;
          const totalWritten = parsed ? Number(parsed.totalWritten) || 0 : 0;
          const totalRaw = parsed ? Number(parsed.totalRawRecords) || 0 : 0;
          const summaryText =
            'scope=' + scope + ' · ' + brainsCount + ' 脑 · 原档 ' + totalRaw + ' 份 · 刷新摘要 ' + totalWritten + ' 份';
          state.lastViewOk = true;
          state.lastViewError = '';
          state.lastViewSummary = summaryText;
          persistState();
          if (!p.dryRun && !p.silentFlowLog) {
            emitArchiveFlowEvent('摘要', dateStr + ' 记忆视图刷新（' + reason + '）：' + summaryText);
          }
          resolve({
            ok: true,
            scope,
            date: dateStr,
            week: weekStr || null,
            month: monthStr || null,
            project: projectStr,
            dryRun: Boolean(p.dryRun),
            reason,
            summary: summaryText,
            report: parsed,
            state: Object.assign({}, state),
          });
        }
      );
    });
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
      const launch = wrapCommandFn
        ? wrapCommandFn(process.execPath, args)
        : { command: process.execPath, args };
      execFileFn(
        launch.command,
        launch.args,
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
          // 决策 #49：收件箱与总控板 48h 零删除滚存瘦身（默认开启，支持 disableCompaction / noCompact 关闭）
          const skipCompact = Boolean(disableCompactionDefault || p.disableCompaction || p.noCompact);
          let compactResult = { totalArchived: 0, totalArchivedInboxes: 0, totalArchivedBoardRows: 0, brainsChecked: 0, details: [] };
          if (!skipCompact) {
            try {
              compactResult = compactInboxesAndBoards(studioDir, {
                nowMs: nowFn(),
                retentionHours: p.retentionHours != null ? p.retentionHours : o.retentionHours,
                keepRecentDone: p.keepRecentDone != null ? p.keepRecentDone : o.keepRecentDone,
                keepRecentBoardRows: p.keepRecentBoardRows != null ? p.keepRecentBoardRows : o.keepRecentBoardRows,
                dryRun: Boolean(p.dryRun),
              });
            } catch (cmpErr) {
              log('[mem-archive] compaction non-fatal error: ' + (cmpErr && cmpErr.message));
            }
          }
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
          const coreMetrics = parseCoreArchiveMetrics(outStr);
          const summarySegments = [
            '中台新增 ' + coreMetrics.coreNewCount + ' 份',
            '收件箱/看板滚存瘦身 ' + compactResult.totalArchived + ' 条',
          ];
          if (subBrains.length > 0) {
            summarySegments.push('联邦 ' + subBrains.length + ' 脑新增 ' + subWrittenTotal + ' 份');
          }
          summarySegments.push('流程日志 ' + coreFlowArchived + ' 份');
          state.lastSummary = summarySegments.join(' · ');
          if (!p.dryRun && mode === 'yesterday') {
            state.lastArchivedDate = targetDate;
          } else if (!p.dryRun && !state.lastArchivedDate) {
            state.lastArchivedDate = targetDate;
          }
          persistState();
          log('[mem-archive] ok (' + targetDate + '): ' + state.lastSummary);
          emitArchiveFlowEvent('完成', targetDate + ' 归档完成（' + reason + '）：' + state.lastSummary);

          // 决策 #52（v0.0.6.5）：归档完成后自动链式触发 summarize-memory.mjs --scope all 刷新日/周/月摘要与 _ACTIVE_MEMORY_VIEW.md（异常静默降级不阻塞主流程）
          const finalize = (summarizeResult) => {
            resolve({
              ok: true,
              mode,
              date: targetDate,
              dryRun: Boolean(p.dryRun),
              reason,
              summary: state.lastSummary,
              coreFlowArchived,
              compaction: compactResult,
              brainsCount: allBrains.length,
              subprojectBrains: subResults,
              summarize: summarizeResult,
              stdout: outStr.slice(0, 4000),
              state: Object.assign({}, state),
            });
          };

          const shouldSummarize = !p.skipSummarize && !o.disableAutoSummarize && resolvePaths().summarizeScriptExists;
          if (!shouldSummarize) {
            finalize({ skipped: true, reason: p.skipSummarize || o.disableAutoSummarize ? 'disabled' : 'script-missing' });
            return;
          }
          refreshMemoryView({
            scope: 'all',
            date: targetDate,
            project: 'all',
            dryRun: Boolean(p.dryRun),
            reason: 'archive-chain:' + reason,
            silentFlowLog: true,
          })
            .then((sumRes) => {
              finalize({
                ok: true,
                summary: sumRes.summary,
                totalWritten: sumRes.report ? sumRes.report.totalWritten : 0,
                brainsCount: sumRes.report ? sumRes.report.brainsCount : 0,
              });
            })
            .catch((sumErr) => {
              log('[mem-archive] auto-summarize non-fatal error: ' + (sumErr && sumErr.message));
              finalize({ ok: false, error: (sumErr && sumErr.message) || 'summarize failed' });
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
    const { studioDir, scriptPath, scriptExists, summarizeScriptPath, summarizeScriptExists } = resolvePaths();
    const brains = discoverStudioBrains(studioDir);
    return {
      ok: true,
      studioDir,
      scriptPath,
      scriptExists,
      summarizeScriptPath,
      summarizeScriptExists,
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
    refreshMemoryView,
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
  isDerivedMemoryArtifactName,
  compactInboxFile,
  compactBoardFile,
  compactInboxesAndBoards,
  parseCoreArchiveMetrics,
  formatYmd,
  getYesterdayYmd,
  getWeekParts,
  buildWeeklySummaryPrompt,
};
