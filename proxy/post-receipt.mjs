#!/usr/bin/env node
'use strict';
/**
 * post-receipt.mjs — 零依赖原子回执投递 CLI（决策 #31）
 *
 * 底层走 atomic-file-store.js（串行写队列 + .tmp 原子替换 + Windows NTFS 退避重试），
 * 防止多 Agent 并发完工时抢写共享 inbox-PM_Ops*.md 导致覆盖或半写损坏。
 *
 * 用法：
 *   node proxy/post-receipt.mjs --inbox <Agent_Inbox目录> --id R-20261208-009 --from ToolsDev --to PM_Ops \
 *     --priority P0 --title "完工验收申请" --detail "详报摘要" [--ticket-file "..."] [--ref "..."] \
 *     [--mode inbox|receipt] [--project <Prj>] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const atomicStore = require('./atomic-file-store');
const bus = require('./bus');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DEFAULT_CONFIG_FILE = path.join(ROOT_DIR, 'config.json');
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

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

function parseArgs(argv) {
  const opts = {
    inbox: process.env.AUTO_DRIVER_INBOX_DIR || '',
    project: process.env.AUTO_DRIVER_PROJECT || '',
    id: '',
    from: '',
    to: '',
    priority: 'P1',
    status: 'PENDING',
    title: '',
    ticketFile: '',
    ref: '',
    detail: '',
    reply: '',
    mode: 'inbox', // 'inbox' | 'receipt'
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--inbox' && argv[i + 1]) opts.inbox = argv[++i].trim();
    else if ((a === '--project' || a === '--scope') && argv[i + 1]) {
      const val = argv[++i].trim();
      opts.project = val.toLowerCase() === 'core' ? '' : val;
    }
    else if (a === '--id' && argv[i + 1]) opts.id = argv[++i].trim();
    else if (a === '--from' && argv[i + 1]) opts.from = argv[++i].trim();
    else if (a === '--to' && argv[i + 1]) opts.to = argv[++i].trim();
    else if (a === '--priority' && argv[i + 1]) opts.priority = argv[++i].trim().toUpperCase();
    else if (a === '--status' && argv[i + 1]) opts.status = argv[++i].trim().toUpperCase();
    else if (a === '--title' && argv[i + 1]) opts.title = argv[++i].trim();
    else if ((a === '--ticket-file' || a === '--ticket') && argv[i + 1]) opts.ticketFile = argv[++i].trim();
    else if (a === '--ref' && argv[i + 1]) opts.ref = argv[++i].trim();
    else if (a === '--detail' && argv[i + 1]) opts.detail = argv[++i].trim();
    else if (a === '--reply' && argv[i + 1]) opts.reply = argv[++i].trim();
    else if (a === '--mode' && argv[i + 1]) opts.mode = argv[++i].trim().toLowerCase();
  }
  return opts;
}

function resolveInboxDir(explicitDir, projectName) {
  let coreInbox = '';
  if (explicitDir) {
    coreInbox = path.resolve(explicitDir);
  } else {
    try {
      if (fs.existsSync(DEFAULT_CONFIG_FILE)) {
        const cfg = JSON.parse(fs.readFileSync(DEFAULT_CONFIG_FILE, 'utf8'));
        const d = cfg && cfg.antigravity && cfg.antigravity.inbox_dir;
        if (d) coreInbox = path.resolve(String(d));
      }
    } catch (e) {}
  }
  if (!coreInbox) {
    throw new Error('未能定位 Agent_Inbox 目录，请通过 --inbox <目录> 指定或在 config.json 配置 antigravity.inbox_dir');
  }
  return bus.resolveInboxDirForProject(coreInbox, projectName);
}

function generateReceiptId(inboxDir) {
  const prefix = 'R-' + formatDateCompact(Date.now()) + '-';
  const all = bus.listAllTickets(inboxDir).tickets || [];
  let maxSeq = 0;
  for (const t of all) {
    if (t.id && t.id.startsWith(prefix)) {
      const n = parseInt(t.id.slice(prefix.length), 10);
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    }
  }
  return prefix + String(maxSeq + 1).padStart(3, '0');
}

function buildReceiptBlock(params) {
  const lines = [
    '### [' + params.status + '] ' + params.id + ' | ' + params.title,
    '- **from**: ' + params.from,
    '- **to**: ' + params.to,
    '- **priority**: ' + params.priority,
    '- **created**: ' + params.created,
  ];
  if (params.ticketFile) lines.push('- **ticket_file**: `' + params.ticketFile + '`');
  if (params.ref) lines.push('- **ref**: ' + params.ref);
  lines.push('- **detail**: ' + params.detail);
  lines.push('- **reply**: ' + params.reply);
  return lines.join('\n') + '\n';
}

export async function postReceipt(rawOpts) {
  const opts = rawOpts || {};
  const projectName = String(opts.project || '').trim();
  const inboxDir = resolveInboxDir(opts.inbox, projectName);
  const to = String(opts.to || (projectName ? ('PM_Ops_' + projectName) : 'PM_Ops')).trim();
  if (!SAFE_ID_RE.test(to)) throw new Error('无效的接收角色 --to：' + to);
  const from = String(opts.from || 'Agent').trim().replace(/[\r\n]/g, ' ').slice(0, 64);
  const title = String(opts.title || '').trim().replace(/[\r\n]/g, ' ').slice(0, 180);
  if (!title) throw new Error('缺少必填参数 --title');
  const priority = /^(P0|P1|P2|P3)$/i.test(String(opts.priority || ''))
    ? String(opts.priority).toUpperCase()
    : 'P1';
  const status = /^(PENDING|DISPATCHED|DONE|REJECTED)$/i.test(String(opts.status || ''))
    ? String(opts.status).toUpperCase()
    : 'PENDING';
  const id = String(opts.id || '').trim() || generateReceiptId(inboxDir);
  if (!SAFE_ID_RE.test(id)) throw new Error('无效的回执编号 --id：' + id);
  const mode = opts.mode === 'receipt' ? 'receipt' : 'inbox';
  const created = formatLocalTimestamp(Date.now());
  const detail = String(opts.detail || title).trim().replace(/\r\n/g, '\n');
  const reply = String(opts.reply || ('（待 ' + to + ' 复测评分并单口提交）')).trim().replace(/[\r\n]/g, ' ');
  const block = buildReceiptBlock({
    status,
    id,
    title,
    from,
    to,
    priority,
    created,
    ticketFile: String(opts.ticketFile || '').trim(),
    ref: String(opts.ref || '').trim(),
    detail,
    reply,
  });

  if (mode === 'receipt') {
    const receiptsDir = path.join(inboxDir, 'receipts');
    const filePath = path.join(receiptsDir, id + '.md');
    const content = '# 原子验收回执 — ' + id + '\n\n' + block;
    await atomicStore.atomicWriteFile(filePath, content, { encoding: 'utf8' });
    return { ok: true, mode, id, to, from, file: filePath, alreadyExists: false };
  }

  const inboxFile = path.join(inboxDir, 'inbox-' + to + '.md');
  let alreadyExists = false;
  await atomicStore.atomicUpdateFile(inboxFile, (existing, exists) => {
    const cur = exists && existing ? existing : ('# 收件箱 — ' + to + '\n\n> 协议说明：见 `./README.md`\n');
    const dupRe = new RegExp('^###\\s+\\[(?:PENDING|DISPATCHED|DONE|REJECTED)\\]\\s+' + id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\|', 'm');
    if (dupRe.test(cur)) {
      alreadyExists = true;
      return undefined;
    }
    const eol = cur.includes('\r\n') ? '\r\n' : '\n';
    const normalizedBlock = eol === '\r\n' ? block.replace(/\n/g, '\r\n') : block;
    const prefix = cur.length === 0 ? '' : (cur.endsWith(eol + eol) ? '' : (cur.endsWith(eol) ? eol : (eol + eol)));
    return cur + prefix + normalizedBlock;
  });

  return { ok: true, mode, id, to, from, file: inboxFile, alreadyExists };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write([
      '用法: node proxy/post-receipt.mjs --inbox <Agent_Inbox目录> --from <角色> --to <PM_Ops> --title "<标题>" --detail "<摘要>" [选项]',
      '选项:',
      '  --id <R-YYYYMMDD-NNN>   指定回执编号（默认自动递增生成）',
      '  --project <Prj>         按项目定位内嵌 <Prj>/SimpleFileBrain/Agent_Inbox',
      '  --priority P0|P1|P2|P3  优先级（默认 P1）',
      '  --ticket-file <path>    关联工单文件相对路径',
      '  --ref <paths>           关联交付文件列表',
      '  --mode inbox|receipt    inbox=原子追加至 inbox-<to>.md（默认）；receipt=独立写入 receipts/<id>.md',
      '  --json                  以 JSON 格式输出',
    ].join('\n') + '\n');
    return;
  }
  const res = await postReceipt(opts);
  if (opts.json) {
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
  } else {
    process.stdout.write('[post-receipt] ' + (res.alreadyExists ? '已存在跳过: ' : '原子投递成功: ') + res.id + ' -> ' + res.file + '\n');
  }
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  main().catch((err) => {
    process.stderr.write('[post-receipt] ERROR: ' + (err && err.message ? err.message : String(err)) + '\n');
    process.exit(1);
  });
}
