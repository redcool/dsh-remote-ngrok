#!/usr/bin/env node
'use strict';
/**
 * auto-driver-cli.mjs — PM / 脚本无鉴权绕过风险的文件指令总线 CLI（零依赖 Node 18+）。
 *
 * 通过 SimpleFileBrain/Agent_Inbox/auto-driver-command.json 与常驻 dsh-remote (3200) 通信，
 * /hub 与 /ag 实时同步展示进度与一键急停。
 *
 * 用法：
 *   node proxy/auto-driver-cli.mjs status [--inbox <dir>]
 *   node proxy/auto-driver-cli.mjs start --mission "..." [--initiator PM|PM_Ops|HUMAN] [--review-role PM_Ops|PM] [--mode auto|day|night]
 *                                        [--model <modelId>] [--effort <low|medium|high|xhigh>] [--role-models R1=m1,R2=m2]
 *                                        [--priority ALL|P0_ONLY|P0_P1] [--tickets T-1,T-2] [--roles R1,R2]
 *                                        [--max-total 8] [--max-retry 2] [--max-conc 1] [--enqueue] [--wait 8]
 *   node proxy/auto-driver-cli.mjs list-queue [--project <prj|core>] [--wait 8]
 *   node proxy/auto-driver-cli.mjs cancel-queued --queue-id <q_...|*> [--project <prj|core>] [--wait 8]
 *   node proxy/auto-driver-cli.mjs add --run <runId> --tickets T-3,T-4 [--roles QA] [--wait 8]
 *   node proxy/auto-driver-cli.mjs signal --run <runId> --status GOAL_SATISFIED|REDLINE_STOP [--summary "..."] [--wait 8]
 *   node proxy/auto-driver-cli.mjs stop [--reason "..."] [--wait 8]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const atomicStore = require('./atomic-file-store');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DEFAULT_CONFIG_FILE = path.join(ROOT_DIR, 'config.json');
const DEFAULT_LOG_FILE = path.join(ROOT_DIR, 'tmp', 'auto-driver-log.jsonl');

function parseArgs(argv) {
  const cmd = String(argv[0] || 'status').trim().toLowerCase();
  const opts = {
    cmd,
    inbox: process.env.AUTO_DRIVER_INBOX_DIR || '',
    project: process.env.AUTO_DRIVER_PROJECT || '',
    initiator: 'PM',
    reviewRole: '',
    mission: '',
    model: '',
    effort: '',
    roleModels: '',
    mode: 'auto',
    priority: 'ALL',
    tickets: '',
    roles: '',
    maxTotal: '',
    maxRetry: '',
    maxConc: '',
    runId: '',
    status: '',
    summary: '',
    reason: '',
    queueId: '',
    enqueue: false,
    waitSec: 8,
  };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--enqueue' || a === '--enqueue-if-busy') opts.enqueue = true;
    else if (a === '--inbox' && argv[i + 1]) opts.inbox = argv[++i].trim();
    else if ((a === '--project' || a === '--scope') && argv[i + 1]) {
      const val = argv[++i].trim();
      opts.project = val.toLowerCase() === 'core' ? '' : val;
    }
    else if (a === '--initiator' && argv[i + 1]) opts.initiator = argv[++i].trim();
    else if ((a === '--review-role' || a === '--review-role-id') && argv[i + 1]) opts.reviewRole = argv[++i].trim();
    else if (a === '--mission' && argv[i + 1]) opts.mission = argv[++i].trim();
    else if ((a === '--model' || a === '--target-model') && argv[i + 1]) opts.model = argv[++i].trim();
    else if ((a === '--effort' || a === '--target-effort') && argv[i + 1]) opts.effort = argv[++i].trim();
    else if (a === '--role-models' && argv[i + 1]) opts.roleModels = argv[++i].trim();
    else if (a === '--mode' && argv[i + 1]) opts.mode = argv[++i].trim();
    else if ((a === '--priority' || a === '--priority-filter') && argv[i + 1]) opts.priority = argv[++i].trim();
    else if ((a === '--tickets' || a === '--ticket-ids') && argv[i + 1]) opts.tickets = argv[++i].trim();
    else if (a === '--roles' && argv[i + 1]) opts.roles = argv[++i].trim();
    else if (a === '--max-total' && argv[i + 1]) opts.maxTotal = argv[++i].trim();
    else if (a === '--max-retry' && argv[i + 1]) opts.maxRetry = argv[++i].trim();
    else if (a === '--max-conc' && argv[i + 1]) opts.maxConc = argv[++i].trim();
    else if ((a === '--run' || a === '--run-id') && argv[i + 1]) opts.runId = argv[++i].trim();
    else if (a === '--status' && argv[i + 1]) opts.status = argv[++i].trim();
    else if (a === '--summary' && argv[i + 1]) opts.summary = argv[++i].trim();
    else if (a === '--reason' && argv[i + 1]) opts.reason = argv[++i].trim();
    else if ((a === '--queue-id' || a === '--queue' || a === '--id') && argv[i + 1]) opts.queueId = argv[++i].trim();
    else if (a === '--wait' && argv[i + 1]) opts.waitSec = Number(argv[++i]);
    else if (!a.startsWith('--') && !opts.queueId && (cmd === 'cancel-queued' || cmd === 'cancel-queue')) {
      opts.queueId = a.trim();
    }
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
    throw new Error('未能定位 inbox_dir，请通过 --inbox <目录> 指定或在 config.json 配置 antigravity.inbox_dir');
  }
  const prj = String(projectName || '').trim();
  if (!prj || prj.toLowerCase() === 'core') return coreInbox;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(prj)) {
    throw new Error('非法 --project 名称（仅允许字母/数字/下划线/短横线）：' + prj);
  }
  const parent = path.dirname(coreInbox);
  const studioRoot = /^simplefilebrain/i.test(path.basename(parent)) ? path.dirname(parent) : parent;
  const embeddedInbox = path.join(studioRoot, prj, 'SimpleFileBrain', 'Agent_Inbox');
  if (fs.existsSync(embeddedInbox)) return embeddedInbox;
  const legacyInbox = path.join(studioRoot, 'SimpleFileBrain_' + prj, 'Agent_Inbox');
  if (fs.existsSync(legacyInbox)) return legacyInbox;
  return embeddedInbox;
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (e) {
    return null;
  }
}

function readRecentLogs(logFile, limit) {
  try {
    if (!fs.existsSync(logFile)) return [];
    const raw = fs.readFileSync(logFile, 'utf8').trim();
    if (!raw) return [];
    return raw.split(/\r?\n/).slice(-limit).map((l) => {
      try { return JSON.parse(l); } catch (e) { return null; }
    }).filter(Boolean).reverse();
  } catch (e) {
    return [];
  }
}

function splitCsv(s) {
  return String(s || '').split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function sendCommandAndWait(inboxDir, payload, waitSec) {
  const cmdFile = path.join(inboxDir, 'auto-driver-command.json');
  const stateFile = path.join(inboxDir, 'auto-driver-state.json');
  const cmdId = 'cmd_' + Date.now() + '_' + crypto.randomBytes(3).toString('hex');
  const fullCmd = Object.assign({ cmdId, createdAt: Date.now() }, payload);
  await atomicStore.atomicWriteFile(cmdFile, JSON.stringify(fullCmd, null, 2), { encoding: 'utf8' });

  const maxMs = Math.max(0, Number.isFinite(waitSec) ? waitSec : 8) * 1000;
  const deadline = Date.now() + maxMs;
  while (Date.now() <= deadline) {
    const cur = readJsonSafe(cmdFile);
    if (cur && cur.cmdId === cmdId && cur.consumedAt) {
      return {
        consumed: true,
        cmdId,
        command: cur,
        state: readJsonSafe(stateFile),
      };
    }
    if (Date.now() >= deadline) break;
    await sleep(300);
  }
  return {
    consumed: false,
    cmdId,
    warning: '等待 ' + Math.round(maxMs / 1000) + 's 内未见 dsh-remote 消费该指令，请确认 3200 服务正在运行（已落盘 auto-driver-command.json，服务就绪后会自动消费）',
    commandFile: cmdFile,
    state: readJsonSafe(stateFile),
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const projectName = String(opts.project || '').trim();
  const inboxDir = resolveInboxDir(opts.inbox, projectName);
  const stateFile = path.join(inboxDir, 'auto-driver-state.json');
  const cmdFile = path.join(inboxDir, 'auto-driver-command.json');
  const slotLogFile = projectName
    ? path.join(ROOT_DIR, 'tmp', 'auto-driver-log-' + projectName + '.jsonl')
    : DEFAULT_LOG_FILE;

  if (opts.cmd === 'status') {
    const st = readJsonSafe(stateFile);
    const lastCmd = readJsonSafe(cmdFile);
    const recentLogs = readRecentLogs(slotLogFile, 10);
    process.stdout.write(JSON.stringify({
      ok: true,
      slotId: projectName || 'core',
      project: projectName,
      inboxDir,
      stateFile,
      state: st,
      lastCommand: lastCmd,
      recentLogs,
    }, null, 2) + '\n');
    return;
  }

  if (opts.cmd === 'start' || opts.cmd === 'enqueue' || opts.cmd === 'enqueue-start') {
    const rawInit = String(opts.initiator || (projectName ? ('PM_Ops_' + projectName) : 'PM')).trim();
    const upInit = rawInit.toUpperCase();
    const normalizedInit = upInit === 'HUMAN'
      ? 'HUMAN'
      : (upInit === 'PM_OPS' ? (projectName ? ('PM_Ops_' + projectName) : 'PM_Ops') : (upInit === 'PM' ? 'PM' : rawInit));
    const useEnqueue = Boolean(opts.enqueue || opts.cmd === 'enqueue' || opts.cmd === 'enqueue-start');
    const payload = {
      action: useEnqueue ? 'ENQUEUE_START' : 'START',
      project: projectName,
      initiator: normalizedInit,
      mission: opts.mission,
      mode: opts.mode || 'auto',
      priorityFilter: opts.priority || 'ALL',
      ticketIds: splitCsv(opts.tickets),
      roles: splitCsv(opts.roles),
    };
    if (opts.reviewRole) payload.reviewRoleId = opts.reviewRole;
    else if (projectName) payload.reviewRoleId = 'PM_Ops_' + projectName;
    if (opts.model) payload.model = opts.model;
    if (opts.effort) payload.effort = opts.effort;
    if (opts.roleModels) payload.roleModels = opts.roleModels;
    if (opts.maxTotal) payload.maxTotalDispatches = Number(opts.maxTotal);
    if (opts.maxRetry) payload.maxRetriesPerTicket = Number(opts.maxRetry);
    if (opts.maxConc) payload.maxConcurrency = Number(opts.maxConc);
    const res = await sendCommandAndWait(inboxDir, payload, opts.waitSec);
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
    if (res.consumed && res.command && res.command.result && res.command.result.ok === false) {
      process.exitCode = 1;
    }
    return;
  }

  if (opts.cmd === 'list-queue' || opts.cmd === 'queue') {
    const res = await sendCommandAndWait(inboxDir, { action: 'LIST_QUEUE' }, opts.waitSec);
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
    if (res.consumed && res.command && res.command.result && res.command.result.ok === false) {
      process.exitCode = 1;
    }
    return;
  }

  if (opts.cmd === 'cancel-queued' || opts.cmd === 'cancel-queue') {
    if (!opts.queueId) throw new Error('缺少 --queue-id <queueId|*>');
    const res = await sendCommandAndWait(inboxDir, { action: 'CANCEL_QUEUED', queueId: opts.queueId }, opts.waitSec);
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
    if (res.consumed && res.command && res.command.result && res.command.result.ok === false) {
      process.exitCode = 1;
    }
    return;
  }

  if (opts.cmd === 'add' || opts.cmd === 'add-tickets') {
    const curState = readJsonSafe(stateFile);
    const runId = opts.runId || (curState && curState.runId) || '';
    if (!runId) throw new Error('缺少 --run <runId>（且当前 state 文件无活跃 runId）');
    const ticketIds = splitCsv(opts.tickets);
    const roles = splitCsv(opts.roles);
    if (!ticketIds.length && !roles.length) throw new Error('请通过 --tickets T-1,T-2 或 --roles RoleA 指定要追加的作用域');
    const res = await sendCommandAndWait(inboxDir, {
      action: 'ADD_TICKETS',
      runId,
      ticketIds,
      roles,
    }, opts.waitSec);
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
    if (res.consumed && res.command && res.command.result && res.command.result.ok === false) {
      process.exitCode = 1;
    }
    return;
  }

  if (opts.cmd === 'signal') {
    const curState = readJsonSafe(stateFile);
    const runId = opts.runId || (curState && curState.runId) || '';
    if (!runId) throw new Error('缺少 --run <runId>');
    const status = String(opts.status || 'GOAL_SATISFIED').trim().toUpperCase();
    const res = await sendCommandAndWait(inboxDir, {
      action: 'SIGNAL',
      runId,
      status,
      summary: opts.summary,
    }, opts.waitSec);
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
    if (res.consumed && res.command && res.command.result && res.command.result.ok === false) {
      process.exitCode = 1;
    }
    return;
  }

  if (opts.cmd === 'stop') {
    const res = await sendCommandAndWait(inboxDir, {
      action: 'STOP',
      reason: opts.reason || 'CLI 触发一键急停',
    }, opts.waitSec);
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
    return;
  }

  throw new Error('未知子命令：' + opts.cmd + '（支持：status | start [--enqueue] | list-queue | cancel-queued | add | signal | stop）');
}

main().catch((err) => {
  process.stderr.write('[auto-driver-cli] ' + err.message + '\n');
  process.exitCode = 1;
});
