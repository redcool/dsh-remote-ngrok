'use strict';

const fs = require('fs');
const path = require('path');
const atomicStore = require('./atomic-file-store');

const VALID_STATUSES = new Set(['PENDING', 'DISPATCHED', 'DONE', 'REJECTED']);
const STATUS_ORDER = { PENDING: 0, DISPATCHED: 1, DONE: 2, REJECTED: 3 };
const SAFE_ROLE_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SAFE_PROJECT_RE = /^[A-Za-z0-9_-]{1,64}$/;

function resolveStudioRootFromCoreInbox(coreInboxDir) {
  const base = String(coreInboxDir || '').trim();
  if (!base) return '';
  const norm = path.resolve(base);
  const parent = path.dirname(norm);
  return /^simplefilebrain/i.test(path.basename(parent)) ? path.dirname(parent) : parent;
}

function resolveInboxDirForProject(coreInboxDir, projectName) {
  const base = String(coreInboxDir || '').trim();
  const prj = String(projectName || '').trim();
  if (!prj || prj.toLowerCase() === 'core') return base;
  if (!SAFE_PROJECT_RE.test(prj)) {
    throw new Error('非法子项目名（仅允许字母/数字/下划线/短横线）：' + prj);
  }
  if (!base) return '';
  const studioRoot = resolveStudioRootFromCoreInbox(base);
  const embeddedInbox = path.join(studioRoot, prj, 'SimpleFileBrain', 'Agent_Inbox');
  if (fs.existsSync(embeddedInbox)) return embeddedInbox;
  const legacyInbox = path.join(studioRoot, 'SimpleFileBrain_' + prj, 'Agent_Inbox');
  if (fs.existsSync(legacyInbox)) return legacyInbox;
  return embeddedInbox;
}

function resolveBrainRelPathForProject(coreInboxDir, projectName) {
  const prj = String(projectName || '').trim();
  if (!prj || prj.toLowerCase() === 'core') return 'SimpleFileBrain';
  if (!SAFE_PROJECT_RE.test(prj)) return prj + '/SimpleFileBrain';
  const base = String(coreInboxDir || '').trim();
  if (base) {
    const studioRoot = resolveStudioRootFromCoreInbox(base);
    const embeddedInbox = path.join(studioRoot, prj, 'SimpleFileBrain', 'Agent_Inbox');
    if (fs.existsSync(embeddedInbox)) return prj + '/SimpleFileBrain';
    const legacyInbox = path.join(studioRoot, 'SimpleFileBrain_' + prj, 'Agent_Inbox');
    if (fs.existsSync(legacyInbox)) return 'SimpleFileBrain_' + prj;
  }
  return prj + '/SimpleFileBrain';
}
const TICKET_HEADER_RE = /^###\s+\[(PENDING|DISPATCHED|DONE|REJECTED)\]\s+([A-Za-z0-9_-]+)\s*\|\s*(.+?)\s*$/;
const FIELD_RE = /^-\s+\*\*([a-zA-Z0-9_-]+)\*\*\s*:\s*(.*)$/;

function formatLocalTimestamp(ms) {
  const d = new Date(ms || Date.now());
  const pad = (x) => (x < 10 ? '0' + x : '' + x);
  return (
    d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
    ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
  );
}

function formatDateCompact(ms) {
  const d = new Date(ms || Date.now());
  const pad = (x) => (x < 10 ? '0' + x : '' + x);
  return '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate());
}

function parseTicketScore(rawVal) {
  const s = String(rawVal || '').trim();
  if (!s) return null;
  // 排除模板占位说明如 `（发起人验收后打分 [0-100]，量化是否达预期）`
  if (/\d+\s*[-~～]\s*\d+/.test(s)) return null;
  const cleaned = s.replace(/^[`\[\(]+/, '').trim();
  const m = /^(\d{1,3})(?:\s*\/\s*100|\s*分)?(?:[`\]\)]*|\s|$|[（(])/.exec(cleaned);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  return n;
}

function parseInboxMarkdown(mdText, inboxRole, filePath) {
  const lines = String(mdText || '').replace(/\r\n/g, '\n').split('\n');
  const tickets = [];
  let cur = null;
  let lastField = '';

  function flush() {
    if (!cur) return;
    if (!cur.to) cur.to = inboxRole || '';
    tickets.push(cur);
    cur = null;
    lastField = '';
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const hm = TICKET_HEADER_RE.exec(line.trim());
    if (hm) {
      flush();
      cur = {
        status: hm[1],
        id: hm[2],
        title: hm[3].trim(),
        from: '',
        to: inboxRole || '',
        priority: 'P2',
        created: '',
        ref: '',
        detail: '',
        acceptance: '',
        completed_at: '',
        score: null,
        reply: '',
        pm_status: '',
        review_swot: '',
        write_domain: '',
        inboxRole: inboxRole || '',
        file: filePath || '',
        headerLineIndex: i,
      };
      continue;
    }
    if (!cur) continue;
    if (/^##\s+/.test(line.trim())) {
      flush();
      continue;
    }
    const fm = FIELD_RE.exec(line.trim());
    if (fm) {
      const key = fm[1].toLowerCase();
      const val = fm[2].trim();
      lastField = key;
      if (key === 'score') {
        cur.score = parseTicketScore(val);
      } else if (key in cur) {
        cur[key] = val;
      }
      continue;
    }
    if (
      lastField &&
      (lastField === 'detail' || lastField === 'acceptance' || lastField === 'reply' || lastField === 'review_swot') &&
      line.trim()
    ) {
      cur[lastField] = cur[lastField] ? (cur[lastField] + '\n' + line.trim()) : line.trim();
    }
  }
  flush();
  return tickets;
}

function listAllTickets(inboxDir) {
  if (!inboxDir || !fs.existsSync(inboxDir)) {
    return { tickets: [], counts: { PENDING: 0, DISPATCHED: 0, DONE: 0, REJECTED: 0 }, roles: [] };
  }
  const entries = fs.readdirSync(inboxDir);
  const tickets = [];
  const seenIds = new Set();
  const roles = [];
  const roleSet = new Set();
  const counts = { PENDING: 0, DISPATCHED: 0, DONE: 0, REJECTED: 0 };

  for (const name of entries) {
    const m = /^inbox-([A-Za-z0-9_-]+)\.md$/.exec(name);
    if (!m) continue;
    const role = m[1];
    if (!roleSet.has(role)) {
      roleSet.add(role);
      roles.push(role);
    }
    const full = path.join(inboxDir, name);
    try {
      const text = fs.readFileSync(full, 'utf8');
      const list = parseInboxMarkdown(text, role, full);
      for (const t of list) {
        tickets.push(t);
        if (t.id) seenIds.add(t.id);
        if (t.status in counts) counts[t.status]++;
      }
    } catch (e) {}
  }

  // 决策 #31：自动兼容读取独立原子回执目录 <inboxDir>/receipts/*.md（零破坏旧 inbox-*.md 流程）
  const receiptsDir = path.join(inboxDir, 'receipts');
  if (fs.existsSync(receiptsDir)) {
    try {
      const rEntries = fs.readdirSync(receiptsDir).sort();
      for (const rName of rEntries) {
        if (!/\.md$/i.test(rName) || rName.startsWith('.')) continue;
        const rFull = path.join(receiptsDir, rName);
        try {
          if (!fs.statSync(rFull).isFile()) continue;
          const text = fs.readFileSync(rFull, 'utf8');
          const list = parseInboxMarkdown(text, '', rFull);
          for (const t of list) {
            if (t.id && seenIds.has(t.id)) continue;
            const targetRole = String(t.to || t.inboxRole || '').trim();
            if (targetRole) {
              t.to = targetRole;
              t.inboxRole = targetRole;
              if (!roleSet.has(targetRole)) {
                roleSet.add(targetRole);
                roles.push(targetRole);
              }
            }
            t.isReceiptFile = true;
            tickets.push(t);
            if (t.id) seenIds.add(t.id);
            if (t.status in counts) counts[t.status]++;
          }
        } catch (e) {}
      }
    } catch (e) {}
  }

  tickets.sort((a, b) => {
    const sa = STATUS_ORDER[a.status] ?? 9;
    const sb = STATUS_ORDER[b.status] ?? 9;
    if (sa !== sb) return sa - sb;
    return String(b.created || b.id).localeCompare(String(a.created || a.id));
  });

  return { tickets, counts, roles };
}

function nextTicketId(inboxDir) {
  const today = formatDateCompact(Date.now());
  const prefix = 'T-' + today + '-';
  const all = listAllTickets(inboxDir).tickets;
  let maxSeq = 0;
  for (const t of all) {
    if (t.id.startsWith(prefix)) {
      const n = parseInt(t.id.slice(prefix.length), 10);
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    }
  }
  const seq = String(maxSeq + 1).padStart(3, '0');
  return prefix + seq;
}

function createTicket(inboxDir, params) {
  if (!inboxDir) throw new Error('未配置 inbox_dir（工单总线目录）');
  const to = String((params && params.to) || '').trim();
  if (!SAFE_ROLE_RE.test(to)) throw new Error('无效的接收角色 ID：' + to);
  const from = String((params && params.from) || 'Human').trim().replace(/[\r\n]/g, ' ').slice(0, 40);
  const title = String((params && params.title) || '').trim().replace(/[\r\n]/g, ' ').slice(0, 120);
  if (!title) throw new Error('工单标题不能为空');
  const priority = /^(P0|P1|P2|P3)$/i.test(String(params.priority || '').trim())
    ? String(params.priority).trim().toUpperCase()
    : 'P1';
  const ref = String((params && params.ref) || '').trim().replace(/[\r\n]/g, ' ');
  const detail = String((params && params.detail) || '').trim().replace(/\r\n/g, '\n');
  const acceptance = String((params && params.acceptance) || '完成改动并更新同步状态文档与工单回执').trim().replace(/\r\n/g, '\n');

  const filePath = path.join(inboxDir, 'inbox-' + to + '.md');
  const id = nextTicketId(inboxDir);
  const created = formatLocalTimestamp(Date.now());
  const block = [
    '### [PENDING] ' + id + ' | ' + title,
    '- **from**: ' + from,
    '- **to**: ' + to,
    '- **priority**: ' + priority,
    '- **created**: ' + created,
    '- **ref**: ' + (ref || '（无）'),
    '- **detail**: ' + (detail || title),
    '- **acceptance**: ' + acceptance,
    '- **reply**: （待接收方完成后填写回执）',
  ].join('\n') + '\n';

  atomicStore.atomicUpdateFileSync(filePath, (existing, exists) => {
    const base = exists && existing
      ? existing
      : '# 收件箱 — ' + to + '\n\n> 协议说明：见 `./README.md`\n';
    const prefix = base.length === 0 ? '' : (base.endsWith('\n\n') ? '' : (base.endsWith('\n') ? '\n' : '\n\n'));
    return base + prefix + block;
  });

  return {
    id,
    status: 'PENDING',
    title,
    from,
    to,
    priority,
    created,
    ref: ref || '（无）',
    detail: detail || title,
    acceptance,
    reply: '（待接收方完成后填写回执）',
    inboxRole: to,
    file: filePath,
  };
}

function updateTicketStatus(inboxDir, ticketId, opts) {
  if (!inboxDir) throw new Error('未配置 inbox_dir');
  const newStatus = opts && opts.status ? String(opts.status).toUpperCase() : '';
  if (newStatus && !VALID_STATUSES.has(newStatus)) {
    throw new Error('无效工单状态：' + newStatus);
  }
  const all = listAllTickets(inboxDir).tickets;
  const target = all.find((t) => t.id === ticketId);
  if (!target) throw new Error('未找到工单：' + ticketId);

  const raw = fs.readFileSync(target.file, 'utf8');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.replace(/\r\n/g, '\n').split('\n');

  let headerIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const hm = TICKET_HEADER_RE.exec(lines[i].trim());
    if (hm && hm[2] === ticketId) {
      headerIdx = i;
      if (newStatus) {
        lines[i] = '### [' + newStatus + '] ' + hm[2] + ' | ' + hm[3].trim();
      }
      break;
    }
  }
  if (headerIdx < 0) throw new Error('工单头定位失败：' + ticketId);

  function upsertTicketField(fieldName, formattedValue, appendMode) {
    let fieldIdx = -1;
    let endIdx = lines.length;
    const fieldLineRe = new RegExp('^-\\s+\\*\\*' + fieldName + '\\*\\*\\s*:', 'i');
    for (let i = headerIdx + 1; i < lines.length; i++) {
      if (TICKET_HEADER_RE.test(lines[i].trim()) || /^##\s+/.test(lines[i].trim())) {
        endIdx = i;
        break;
      }
      if (fieldLineRe.test(lines[i].trim())) {
        fieldIdx = i;
      }
    }
    if (fieldIdx >= 0) {
      if (appendMode) {
        const curVal = lines[fieldIdx].replace(fieldLineRe, '').trim();
        const cleaned = curVal.includes('待接收方完成后填写回执') ? '' : curVal;
        lines[fieldIdx] = '- **' + fieldName + '**: ' + (cleaned ? (cleaned + ' ; ' + formattedValue) : formattedValue);
      } else {
        lines[fieldIdx] = '- **' + fieldName + '**: ' + formattedValue;
      }
    } else {
      lines.splice(endIdx, 0, '- **' + fieldName + '**: ' + formattedValue);
    }
  }

  const completedAt = opts && typeof opts.completed_at === 'string' ? opts.completed_at.trim() : '';
  if (completedAt) {
    upsertTicketField('completed_at', completedAt, false);
  }
  if (opts && opts.score !== undefined && opts.score !== null && opts.score !== '') {
    const parsedScore = parseTicketScore(opts.score);
    if (parsedScore === null) {
      throw new Error('无效评分 score（需为 0-100 整数）：' + opts.score);
    }
    upsertTicketField('score', String(parsedScore), false);
  }
  const replyNote = opts && typeof opts.reply === 'string' ? opts.reply.trim() : '';
  if (replyNote) {
    const stamped = '[' + formatLocalTimestamp(Date.now()) + '] ' + replyNote;
    upsertTicketField('reply', stamped, true);
  }
  const reviewSwot = opts && typeof opts.review_swot === 'string' ? opts.review_swot.trim() : '';
  if (reviewSwot) {
    upsertTicketField('review_swot', reviewSwot.replace(/\r?\n/g, ' '), false);
  }

  atomicStore.atomicWriteFileSync(target.file, lines.join(eol), { encoding: 'utf8' });
  const refreshed = listAllTickets(inboxDir).tickets.find((t) => t.id === ticketId);
  return refreshed || Object.assign({}, target, { status: newStatus || target.status });
}

function buildDispatchPrompt(ticket, inboxFileDisplay, brainFolderName) {
  const brainDir = String(brainFolderName || 'SimpleFileBrain').trim() || 'SimpleFileBrain';
  return [
    '【跨 Agent 工单派发】你收到一条已批准执行的协作工单，请立即处理：',
    '- **工单编号**：`' + ticket.id + '`',
    '- **标题**：' + ticket.title,
    '- **发起方**：' + (ticket.from || 'PM'),
    '- **优先级**：' + (ticket.priority || 'P1'),
    ticket.ref ? ('- **关联文件/模块**：' + ticket.ref) : '',
    '- **任务详情**：' + ticket.detail,
    '- **验收标准**：' + (ticket.acceptance || '按项目工程纪律验收通过'),
    '',
    '完成后请务必执行收尾闭环：',
    '1. 将 `' + inboxFileDisplay + '` 中本工单 `' + ticket.id + '` 的标题状态从 `[DISPATCHED]` 改为 `[DONE]`，并在 `reply` 字段写明结果摘要与验证情况。',
    '2. 同步更新本项目的 `' + brainDir + '/Human_AI_Sync_Info/Agent同步状态-*.md`。',
  ].filter(Boolean).join('\n');
}

module.exports = {
  parseInboxMarkdown,
  listAllTickets,
  createTicket,
  updateTicketStatus,
  buildDispatchPrompt,
  resolveStudioRootFromCoreInbox,
  resolveInboxDirForProject,
  resolveBrainRelPathForProject,
  SAFE_PROJECT_RE,
};
