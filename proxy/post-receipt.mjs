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
 *     [--mode inbox|receipt] [--project <Prj>] [--wake|--no-wake] [--json]
 *
 * v0.0.6.0（决策 #43）：落盘成功后默认向本机 127.0.0.1:<proxyPort>/ag/api/roles/wake 发送轻量空闲唤醒
 * （仅对 P0/P1 且 PENDING/DISPATCHED 且非 N-* 触发，短超时 <=2500ms，失败/BUSY/离线绝不影响落盘成功）；
 * 可通过 --no-wake 或环境变量 DSH_NO_WAKE=1 关闭唤醒。
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const atomicStore = require('./atomic-file-store');
const bus = require('./bus');
const flowLoggerMod = require('./flow-logger');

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
    noWake: process.env.DSH_NO_WAKE === '1',
    wakeUrl: '',
    wakeTimeoutMs: 2000,
    configFile: DEFAULT_CONFIG_FILE,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--wake') opts.noWake = false;
    else if (a === '--no-wake') opts.noWake = true;
    else if (a === '--wake-url' && argv[i + 1]) opts.wakeUrl = argv[++i].trim();
    else if (a === '--wake-timeout' && argv[i + 1]) opts.wakeTimeoutMs = Number(argv[++i]) || 2000;
    else if (a === '--config' && argv[i + 1]) opts.configFile = path.resolve(argv[++i].trim());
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
  if (projectName) {
    const parent1 = path.dirname(coreInbox);
    const parent2 = path.dirname(parent1);
    const alreadySubEmbedded = path.basename(parent1).toLowerCase() === 'simplefilebrain' &&
      path.basename(parent2).toLowerCase() === projectName.toLowerCase();
    const alreadySubLegacy = path.basename(parent1).toLowerCase() === ('simplefilebrain_' + projectName).toLowerCase();
    if (alreadySubEmbedded || alreadySubLegacy) {
      return coreInbox;
    }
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

function readProxyWakeConfig(configFile) {
  let port = Number(process.env.DSH_PROXY_PORT || 3200);
  let user = process.env.DSH_PROXY_USER || 'dsh';
  let password = process.env.DSH_PROXY_PASSWORD || '';
  const cfgPath = configFile || DEFAULT_CONFIG_FILE;
  try {
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (cfg && Number(cfg.proxy_port) > 0) port = Number(cfg.proxy_port);
      if (cfg && cfg.proxy_user) user = String(cfg.proxy_user);
      if (!password && cfg && cfg.proxy_password) password = String(cfg.proxy_password);
    }
  } catch (e) {}
  return { port: Number.isFinite(port) && port > 0 ? port : 3200, user, password };
}

function shouldTriggerLightweightWake({ noWake, alreadyExists, status, priority, id }) {
  if (noWake || process.env.DSH_NO_WAKE === '1') {
    return { trigger: false, reason: 'disabled-by-flag-or-env' };
  }
  if (alreadyExists) {
    return { trigger: false, reason: 'receipt-already-exists' };
  }
  if (status !== 'PENDING' && status !== 'DISPATCHED') {
    return { trigger: false, reason: 'status:' + status };
  }
  if (priority !== 'P0' && priority !== 'P1') {
    return { trigger: false, reason: 'priority:' + priority };
  }
  if (/^N-/i.test(String(id || ''))) {
    return { trigger: false, reason: 'notice-prefix' };
  }
  return { trigger: true, reason: 'eligible' };
}

async function sendLightweightWake(params) {
  const check = shouldTriggerLightweightWake(params);
  if (!check.trigger) {
    return { attempted: false, status: 'skipped', reason: check.reason };
  }
  const proxyCfg = readProxyWakeConfig(params.configFile);
  const wakeUrl = params.wakeUrl || ('http://127.0.0.1:' + proxyCfg.port + '/ag/api/roles/wake');
  const timeoutMs = Math.max(200, Math.min(2500, Number(params.wakeTimeoutMs) || 2000));
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  if (proxyCfg.password) {
    headers.Authorization = 'Basic ' + Buffer.from(proxyCfg.user + ':' + proxyCfg.password, 'utf8').toString('base64');
  }
  const body = JSON.stringify({
    roleId: params.to,
    ticketId: params.id,
    project: params.projectName || '',
    title: params.title,
    priority: params.priority,
    status: params.status,
    from: params.from,
    inboxFile: params.inboxFile,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => {
    try { controller.abort(); } catch (e) {}
  }, timeoutMs);
  if (timer && typeof timer.unref === 'function') timer.unref();

  try {
    const resp = await fetch(wakeUrl, {
      method: 'POST',
      headers,
      body,
      signal: controller.signal,
    });
    let data = null;
    try { data = await resp.json(); } catch (e) {}
    if (!resp.ok) {
      return {
        attempted: true,
        status: resp.status === 401 ? 'unauthorized' : 'http-error',
        httpStatus: resp.status,
        reason: (data && (data.reason || data.error)) || ('HTTP ' + resp.status),
      };
    }
    return {
      attempted: true,
      status: (data && data.status) || 'woken',
      reason: (data && data.reason) || 'ok',
      sessionId: (data && data.sessionId) || '',
    };
  } catch (err) {
    const isAbort = Boolean(err && (err.name === 'AbortError' || err.name === 'TimeoutError'));
    const code = (err && err.cause && err.cause.code) || (err && err.code) || '';
    const isOffline = code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'EHOSTUNREACH';
    return {
      attempted: true,
      status: isAbort ? 'timeout' : (isOffline ? 'offline' : 'error'),
      reason: isAbort
        ? ('唤醒请求超时（>' + timeoutMs + 'ms），回执已安全落盘')
        : (isOffline ? '本机代理未运行（ECONNREFUSED），回执已安全落盘' : ((err && err.message) || String(err))),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function recordReceiptFlowLog(params) {
  const p = params || {};
  if (p.alreadyExists || process.env.DSH_NO_FLOW_LOG === '1') {
    return { skipped: true };
  }
  try {
    const resolved = flowLoggerMod.resolveStudioAndProjectFromInbox(p.inboxDir, p.projectName);
    if (!resolved || !resolved.studioDir) return { skipped: true };
    const logger = flowLoggerMod.createFlowLogger({ studioDir: resolved.studioDir });
    const scope = resolved.project || '中台';
    const summary = p.from + ' -> ' + p.to + ' [' + p.priority + '] ' + p.id + ' ' + p.title;
    return await logger.appendEvent({
      scope,
      action: '回执',
      summary,
      project: resolved.project || '',
    });
  } catch (err) {
    return { skipped: true, error: (err && err.message) || String(err) };
  }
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
    await recordReceiptFlowLog({
      inboxDir,
      projectName,
      alreadyExists: false,
      from,
      to,
      priority,
      id,
      title,
    });
    const wakeResult = await sendLightweightWake({
      noWake: Boolean(opts.noWake),
      alreadyExists: false,
      status,
      priority,
      id,
      to,
      from,
      title,
      projectName,
      inboxFile: filePath,
      wakeUrl: opts.wakeUrl,
      wakeTimeoutMs: opts.wakeTimeoutMs,
      configFile: opts.configFile,
    });
    return { ok: true, mode, id, to, from, file: filePath, alreadyExists: false, wakeResult };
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

  await recordReceiptFlowLog({
    inboxDir,
    projectName,
    alreadyExists,
    from,
    to,
    priority,
    id,
    title,
  });

  const wakeResult = await sendLightweightWake({
    noWake: Boolean(opts.noWake),
    alreadyExists,
    status,
    priority,
    id,
    to,
    from,
    title,
    projectName,
    inboxFile,
    wakeUrl: opts.wakeUrl,
    wakeTimeoutMs: opts.wakeTimeoutMs,
    configFile: opts.configFile,
  });

  return { ok: true, mode, id, to, from, file: inboxFile, alreadyExists, wakeResult };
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
      '  --wake / --no-wake      落盘后默认向本机代理发送轻量空闲唤醒；--no-wake 或 DSH_NO_WAKE=1 关闭',
      '  --wake-url <url>        覆盖唤醒接口地址（默认 http://127.0.0.1:<proxy_port>/ag/api/roles/wake）',
      '  --json                  以 JSON 格式输出',
    ].join('\n') + '\n');
    return;
  }
  const res = await postReceipt(opts);
  if (opts.json) {
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
  } else {
    const wakeTxt = res.wakeResult ? (' | wake=' + res.wakeResult.status) : '';
    process.stdout.write('[post-receipt] ' + (res.alreadyExists ? '已存在跳过: ' : '原子投递成功: ') + res.id + ' -> ' + res.file + wakeTxt + '\n');
  }
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  main().catch((err) => {
    process.stderr.write('[post-receipt] ERROR: ' + (err && err.message ? err.message : String(err)) + '\n');
    process.exit(1);
  });
}
