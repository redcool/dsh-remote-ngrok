#!/usr/bin/env node
'use strict';
/**
 * notify-role.mjs — 标准化波浪协作通知脚本（写 .md → 唤醒目标 Agent 读 .md，支持 12 角色与 AG/DSH）。
 *
 * v0.0.4.2 增强：
 * - 自动检测桌面端（source: "app"）会话是否已同步进 antigravity-cli，未同步时自动只读导入 .db（不触碰桌面原库）；
 * - 自动附带 config.json 中配置的 --add-dir（如 openGamePrj / F:\Assets），确保跨仓读取零阻碍；
 * - --dry-run 完整输出 needsDesktopImport 与 --add-dir 参数，不做任何磁盘写入。
 *
 * 用法：
 *   node proxy/notify-role.mjs --map
 *   node proxy/notify-role.mjs --to PM --ticket T-20261205-028 [--md SimpleFileBrain/Agent_Inbox/inbox-PM.md] [--async] [--dry-run]
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { createAntigravityAdapter, buildCleanAgyEnv } = require('./antigravity.js');

function parseArgs(argv) {
  const out = { map: false, to: '', ticket: '', md: '', prompt: '', asyncMode: false, dryRun: false, mode: 'bypass' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--map') out.map = true;
    else if (a === '--to' && argv[i + 1]) out.to = argv[++i].trim();
    else if (a === '--ticket' && argv[i + 1]) out.ticket = argv[++i].trim();
    else if (a === '--md' && argv[i + 1]) out.md = argv[++i].trim();
    else if (a === '--prompt' && argv[i + 1]) out.prompt = argv[++i].trim();
    else if (a === '--mode' && argv[i + 1]) out.mode = argv[++i].trim();
    else if (a === '--async') out.asyncMode = true;
    else if (a === '--dry-run') out.dryRun = true;
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const adapter = createAntigravityAdapter({
    disablePersistence: true,
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
  });

  try {
    let mapJson = '';
    await adapter.handleRequest(
      { url: '/ag/api/roles/map', method: 'GET' },
      { writeHead() {}, end(s) { mapJson += s || ''; } }
    );
    const { roles } = JSON.parse(mapJson);

    if (args.map) {
      process.stdout.write(JSON.stringify({ total: roles.length, roles }, null, 2) + '\n');
      return;
    }

    if (!args.to) {
      throw new Error('用法：node proxy/notify-role.mjs --map | --to <RoleId> [--ticket <id>] [--md <path>] [--async] [--dry-run]');
    }

    const role = roles.find((r) => r.roleId.toLowerCase() === args.to.toLowerCase());
    if (!role) {
      throw new Error('未知角色 ID：' + args.to + '（可用：' + roles.map((r) => r.roleId).join(', ') + '）');
    }

    const targetMd = args.md || ('SimpleFileBrain/Agent_Inbox/inbox-' + role.roleId + '.md');
    const ticketHint = args.ticket ? ('（重点工单：' + args.ticket + '）') : '';
    const wakePrompt = args.prompt ||
      ('【波浪协作唤醒】请你立刻阅读 `' + targetMd + '`' + ticketHint + '，按其中最新 [DISPATCHED] 工单优先级顺序开工；完成后更新你的 Human_AI_Sync_Info 同步档案、回写收件箱为 [DONE] 并通知 inbox-PM.md。');

    if (role.platform === 'dsh') {
      process.stdout.write(JSON.stringify({
        status: 'dsh-manual-required',
        roleId: role.roleId,
        platform: 'dsh',
        targetMd,
        wakePrompt,
      }, null, 2) + '\n');
      return;
    }

    if (!role.conversationId) {
      process.stdout.write(JSON.stringify({
        status: 'manual-required',
        roleId: role.roleId,
        reason: '未发现该角色的已有桌面或 CLI 会话 ID',
        targetMd,
        wakePrompt,
      }, null, 2) + '\n');
      return;
    }

    // 若桌面/CLI ConversationService 可达，检查目标会话是否正在执行以防并发写冲突
    const lsAddr = process.env.ANTIGRAVITY_LS_ADDRESS || '';
    const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN || '';
    if (lsAddr && csrf) {
      try {
        const resp = await fetch('http://' + lsAddr + '/product.v1.ConversationService/GetConversation', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Connect-Protocol-Version': '1',
            'x-antigravity-csrf-token': csrf,
          },
          body: JSON.stringify({ conversationId: role.conversationId }),
        });
        if (resp.ok) {
          const info = await resp.json();
          if (info && info.state && info.state.runState === 'RUN_STATE_RUNNING') {
            process.stdout.write(JSON.stringify({
              status: 'skipped-busy',
              roleId: role.roleId,
              conversationId: role.conversationId,
              reason: '目标会话处于 RUN_STATE_RUNNING，自动跳过避免并发冲突',
            }, null, 2) + '\n');
            return;
          }
        }
      } catch (e) {}
    }

    const cliDbPath = path.join(adapter._internal.cliDataDir, 'conversations', role.conversationId + '.db');
    const desktopDbPath = path.join(adapter._internal.desktopDataDir, 'conversations', role.conversationId + '.db');
    const needsDesktopImport = !fs.existsSync(cliDbPath) && fs.existsSync(desktopDbPath);

    const cwd = role.cwd && fs.existsSync(role.cwd) ? role.cwd : process.cwd();
    const cwdNorm = path.resolve(cwd).toLowerCase();
    const extraDirs = adapter._internal.getExtraDirs ? adapter._internal.getExtraDirs() : [];

    const agyArgs = ['--resume', role.conversationId];
    if (args.mode === 'bypass') agyArgs.push('--dangerously-skip-permissions');
    else agyArgs.push('--mode', args.mode || 'auto');
    for (const d of extraDirs) {
      if (!d) continue;
      const resolved = path.resolve(String(d));
      if (resolved.toLowerCase() === cwdNorm) continue;
      agyArgs.push('--add-dir', resolved);
    }
    agyArgs.push('-p', wakePrompt);

    if (args.dryRun) {
      process.stdout.write(JSON.stringify({
        status: 'planned-notify',
        roleId: role.roleId,
        conversationId: role.conversationId,
        source: role.source,
        needsDesktopImport,
        cwd,
        targetMd,
        command: 'agy',
        args: agyArgs,
      }, null, 2) + '\n');
      return;
    }

    let desktopImported = false;
    if (needsDesktopImport) {
      const imp = adapter._internal.importDesktopConversationToCli(role.conversationId, false);
      desktopImported = Boolean(imp && imp.imported);
    }

    const cleanEnv = buildCleanAgyEnv(process.env);
    if (args.asyncMode) {
      const child = spawn('agy', agyArgs, { cwd, env: cleanEnv, detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
      process.stdout.write(JSON.stringify({
        status: 'notified-async',
        roleId: role.roleId,
        conversationId: role.conversationId,
        desktopImported,
        pid: child.pid,
        targetMd,
      }, null, 2) + '\n');
      return;
    }

    await new Promise((res, rej) => {
      const child = spawn('agy', agyArgs, { cwd, env: cleanEnv, stdio: 'inherit', windowsHide: true });
      child.on('error', rej);
      child.on('exit', (code) => (code === 0 ? res() : rej(new Error('agy exited ' + code))));
    });
    process.stdout.write(JSON.stringify({
      status: 'notified-completed',
      roleId: role.roleId,
      conversationId: role.conversationId,
      desktopImported,
      targetMd,
    }, null, 2) + '\n');
  } finally {
    adapter.shutdown();
  }
}

main().catch((err) => {
  process.stderr.write('[notify-role] ' + err.message + '\n');
  process.exitCode = 1;
});
