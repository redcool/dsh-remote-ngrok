'use strict';

/**
 * OpenAI Codex CLI Headless 引擎适配器（供 Web AG / 工单总线 / auto-driver 统一驱动 Codex 会话开工）
 *
 * 原则：
 * - 不在 Web AG 里覆写 Codex 默认模型；默认沿用用户 ~/.codex/config.toml 中配置的模型与 Provider。
 * - 使用官方 `codex exec --json` / `codex exec resume --json <SESSION_ID> -` 协议，经 stdin (`-`)
 *   传入任意长度工单指令，并将 JSONL 事件流实时映射为 antigravity.js 标准 init / step_update / result 事件。
 * - Windows 下除 PATH 与 CODEX_BIN 外，自动探测 Microsoft Store 版 OpenAI.Codex 内置的 codex.exe（进程内缓存）。
 */

const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const winHiddenSpawn = require('./win-hidden-spawn');

const CODEX_SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let cachedAppxCodexExe = undefined;

function resolveCodexHome(opts) {
  const o = opts || {};
  const explicit = String(o.codexHome || process.env.CODEX_HOME || '').trim();
  if (explicit) return path.resolve(explicit);
  return path.join(os.homedir(), '.codex');
}

function findCodexInPath(envPath) {
  const rawPath = String(envPath || process.env.PATH || process.env.Path || '');
  const dirs = rawPath.split(path.delimiter).map((s) => s.trim()).filter(Boolean);
  const names = process.platform === 'win32'
    ? ['codex.exe', 'codex.cmd', 'codex.ps1', 'codex']
    : ['codex'];
  for (const dir of dirs) {
    for (const nm of names) {
      const full = path.join(dir, nm);
      try {
        if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
      } catch (e) {}
    }
  }
  return '';
}

function findCodexInWindowsAppx(opts) {
  if (process.platform !== 'win32') return '';
  const o = opts || {};
  if (o.disableAppxProbe) return '';
  if (cachedAppxCodexExe !== undefined) return cachedAppxCodexExe;
  try {
    const psArgs = ['-NoProfile', '-Command', '(Get-AppxPackage OpenAI.Codex | Sort-Object Version -Descending | Select-Object -First 1).InstallLocation'];
    const launch = winHiddenSpawn.wrapHiddenDesktopCommand('powershell.exe', psArgs, o);
    const loc = cp.execFileSync(
      launch.command,
      launch.args,
      { encoding: 'utf8', timeout: 5000, windowsHide: true }
    ).trim();
    if (loc) {
      const candidate = path.join(loc, 'app', 'resources', 'codex.exe');
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        cachedAppxCodexExe = candidate;
        return cachedAppxCodexExe;
      }
    }
  } catch (e) {}
  cachedAppxCodexExe = '';
  return '';
}

function resolveCodexLaunchSpec(opts) {
  const o = opts || {};
  const explicit = String(o.codexBin || process.env.CODEX_BIN || '').trim();
  if (explicit) {
    if (explicit.toLowerCase().endsWith('.js') || explicit.toLowerCase().endsWith('.mjs')) {
      return { command: process.execPath, prefixArgs: [explicit], resolvedPath: explicit };
    }
    return { command: explicit, prefixArgs: [], resolvedPath: explicit };
  }
  const foundPath = findCodexInPath(o.envPath);
  if (foundPath) {
    return { command: foundPath, prefixArgs: [], resolvedPath: foundPath };
  }
  const appxExe = findCodexInWindowsAppx(o);
  if (appxExe) {
    return { command: appxExe, prefixArgs: [], resolvedPath: appxExe };
  }
  return null;
}

function buildCodexExecArgs(opts) {
  const o = opts || {};
  const sid = String(o.sessionId || '').trim();
  const isResume = Boolean(sid && CODEX_SESSION_ID_RE.test(sid));
  const perm = String(o.permissionMode || '').trim().toLowerCase();
  const mode = String(o.mode || '').trim().toLowerCase();
  const isBypass = perm === 'bypass' || perm === 'danger-full-access';

  if (isResume) {
    const args = ['exec', 'resume', '--json', '--skip-git-repo-check'];
    if (isBypass) {
      args.push('--dangerously-bypass-approvals-and-sandbox');
    } else {
      args.push('-c', 'approval_policy="never"');
    }
    const model = String(o.model || '').trim();
    if (model) {
      args.push('-m', model);
    }
    const effort = String(o.effort || '').trim().toLowerCase();
    if (effort && /^(minimal|low|medium|high|xhigh)$/.test(effort)) {
      args.push('-c', 'model_reasoning_effort="' + effort + '"');
    }
    args.push(sid, '-');
    return args;
  }

  const args = ['exec', '--json', '--skip-git-repo-check'];
  if (isBypass) {
    args.push('--dangerously-bypass-approvals-and-sandbox');
  } else {
    const sandbox = mode === 'plan' ? 'read-only' : (perm === 'read-only' ? 'read-only' : 'workspace-write');
    args.push('--sandbox', sandbox, '-c', 'approval_policy="never"');
  }
  if (o.cwd) {
    args.push('-C', path.resolve(String(o.cwd)));
  }
  if (Array.isArray(o.addDirs)) {
    const cwdNorm = o.cwd ? path.resolve(String(o.cwd)).toLowerCase() : '';
    const seen = new Set();
    for (const d of o.addDirs) {
      if (!d) continue;
      const resolved = path.resolve(String(d));
      const low = resolved.toLowerCase();
      if (low === cwdNorm || seen.has(low)) continue;
      seen.add(low);
      args.push('--add-dir', resolved);
    }
  }
  const model = String(o.model || '').trim();
  if (model) {
    args.push('-m', model);
  }
  const effort = String(o.effort || '').trim().toLowerCase();
  if (effort && /^(minimal|low|medium|high|xhigh)$/.test(effort)) {
    args.push('-c', 'model_reasoning_effort="' + effort + '"');
  }
  // 使用 `-` 从 stdin 读入任务文本，避免 Windows 命令行长度与转义限制
  args.push('-');
  return args;
}

function createCodexTurnMapperState() {
  return {
    sessionId: '',
    nextStepIndex: 1,
    itemIdToStep: new Map(),
    emittedTextChunks: 0,
    lastEmittedText: '',
    usage: {
      input_tokens: 0,
      output_tokens: 0,
      cache_read_tokens: 0,
      total_tokens: 0,
    },
    hasUsage: false,
    finished: false,
  };
}

function describeCodexToolItem(item) {
  const it = item && typeof item === 'object' ? item : {};
  const kind = String(it.type || 'tool');
  if (kind === 'command_execution') {
    return {
      name: 'shell',
      parameters: { command: it.command || '' },
      output: typeof it.aggregated_output === 'string' ? it.aggregated_output : '',
      isError: it.status === 'failed' || (typeof it.exit_code === 'number' && it.exit_code !== 0),
      errorMsg: typeof it.exit_code === 'number' && it.exit_code !== 0
        ? ('exit_code=' + it.exit_code + (it.aggregated_output ? ': ' + String(it.aggregated_output).slice(-300) : ''))
        : (it.status === 'failed' ? 'command failed' : null),
    };
  }
  if (kind === 'mcp_tool_call') {
    const toolName = (it.server ? (it.server + ':') : '') + (it.tool || 'mcp_tool');
    const errText = it.error ? (typeof it.error === 'string' ? it.error : (it.error.message || JSON.stringify(it.error))) : null;
    const outText = it.result !== undefined && it.result !== null
      ? (typeof it.result === 'string' ? it.result : JSON.stringify(it.result).slice(0, 1200))
      : '';
    return {
      name: toolName,
      parameters: it.arguments !== undefined ? it.arguments : null,
      output: outText,
      isError: it.status === 'failed' || Boolean(errText),
      errorMsg: errText,
    };
  }
  if (kind === 'file_change') {
    const changes = Array.isArray(it.changes) ? it.changes : [];
    const summary = changes.map((c) => (c.kind || 'edit') + ' ' + (c.path || '')).join('\n');
    return {
      name: 'file_change',
      parameters: { changes: changes.map((c) => c.path || '') },
      output: summary,
      isError: it.status === 'failed',
      errorMsg: it.status === 'failed' ? 'file change failed' : null,
    };
  }
  if (kind === 'web_search') {
    return {
      name: 'web_search',
      parameters: { query: it.query || '' },
      output: '',
      isError: false,
      errorMsg: null,
    };
  }
  return {
    name: kind,
    parameters: null,
    output: typeof it.text === 'string' ? it.text : '',
    isError: it.status === 'failed',
    errorMsg: it.status === 'failed' ? (kind + ' failed') : null,
  };
}

function mapCodexEventToAgEvents(ev, state) {
  if (!ev || typeof ev !== 'object') return [];
  const st = state || createCodexTurnMapperState();
  const out = [];
  const t = String(ev.type || '');

  if (t === 'thread.started') {
    if (typeof ev.thread_id === 'string' && ev.thread_id.trim()) {
      st.sessionId = ev.thread_id.trim();
    }
    out.push({
      event: 'init',
      conversation_id: st.sessionId,
      init: {
        cwd: '',
        permission_mode: 'workspace-write',
        model: 'codex-default',
        tools: [],
      },
    });
    return out;
  }

  if (t === 'item.started' && ev.item && typeof ev.item === 'object') {
    const item = ev.item;
    if (item.type === 'agent_message' || item.type === 'reasoning') return out;
    const itemId = String(item.id || ('item_' + st.nextStepIndex));
    const stepIdx = st.itemIdToStep.has(itemId) ? st.itemIdToStep.get(itemId) : st.nextStepIndex++;
    st.itemIdToStep.set(itemId, stepIdx);
    const desc = describeCodexToolItem(item);
    out.push({
      event: 'step_update',
      step_update: {
        conversation_id: st.sessionId,
        step_index: stepIdx,
        step_type: 'tool',
        tool_name: desc.name,
        state: 'ACTIVE',
        tool_info: {
          name: desc.name,
          parameters: desc.parameters,
          output: '',
          error: null,
        },
      },
    });
    return out;
  }

  if (t === 'item.completed' && ev.item && typeof ev.item === 'object') {
    const item = ev.item;
    if (item.type === 'reasoning') return out;
    if (item.type === 'agent_message') {
      const txt = typeof item.text === 'string' ? item.text : '';
      if (txt) {
        const prefix = st.emittedTextChunks > 0 ? '\n\n' : '';
        st.emittedTextChunks++;
        st.lastEmittedText = txt;
        out.push({
          event: 'step_update',
          step_update: {
            conversation_id: st.sessionId,
            step_index: st.nextStepIndex++,
            step_type: 'agent_response',
            state: 'ACTIVE',
            text_delta: prefix + txt,
          },
        });
      }
      return out;
    }
    const itemId = String(item.id || ('item_' + st.nextStepIndex));
    const stepIdx = st.itemIdToStep.has(itemId) ? st.itemIdToStep.get(itemId) : st.nextStepIndex++;
    st.itemIdToStep.set(itemId, stepIdx);
    const desc = describeCodexToolItem(item);
    out.push({
      event: 'step_update',
      step_update: {
        conversation_id: st.sessionId,
        step_index: stepIdx,
        step_type: 'tool',
        tool_name: desc.name,
        state: desc.isError ? 'ERROR' : 'DONE',
        tool_info: {
          name: desc.name,
          parameters: desc.parameters,
          output: desc.output,
          error: desc.isError ? (desc.errorMsg || 'tool error') : null,
        },
      },
    });
    return out;
  }

  if (t === 'turn.completed') {
    st.finished = true;
    if (ev.usage && typeof ev.usage === 'object') {
      const inT = Number(ev.usage.input_tokens) || 0;
      const outT = Number(ev.usage.output_tokens) || 0;
      const cacheT = Number(ev.usage.cached_input_tokens) || 0;
      const totT = inT + outT;
      if (inT || outT || cacheT) {
        st.usage.input_tokens += inT;
        st.usage.output_tokens += outT;
        st.usage.cache_read_tokens += cacheT;
        st.usage.total_tokens += totT;
        st.hasUsage = true;
      }
    }
    out.push({
      event: 'result',
      result: {
        conversation_id: st.sessionId,
        status: 'SUCCESS',
        response: st.lastEmittedText || '',
        error: '',
        usage: st.hasUsage ? Object.assign({}, st.usage) : null,
      },
    });
    return out;
  }

  if (t === 'turn.failed' || t === 'error') {
    st.finished = true;
    const msg = (ev.error && ev.error.message)
      ? String(ev.error.message)
      : (typeof ev.message === 'string' ? ev.message : 'Codex 执行失败');
    out.push({
      event: 'result',
      result: {
        conversation_id: st.sessionId,
        status: 'ERROR',
        response: '',
        error: msg,
        usage: st.hasUsage ? Object.assign({}, st.usage) : null,
      },
    });
    return out;
  }

  return out;
}

module.exports = {
  CODEX_SESSION_ID_RE,
  resolveCodexHome,
  resolveCodexLaunchSpec,
  buildCodexExecArgs,
  createCodexTurnMapperState,
  mapCodexEventToAgEvents,
};
