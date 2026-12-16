'use strict';

/**
 * DSH Headless 引擎适配器（供 Web AG / 工单总线 / auto-driver 统一驱动 DSH 会话开工）
 *
 * 原则：
 * - 不在 Web AG 里覆写 DSH 模型；自动附带 <DSH_HOME>/profiles/web/cordis.patch.yml，
 *   100% 沿用用户在 DSH 界面中配置好的默认模型与 Provider。
 * - 使用官方 `dsh --profile headless --json` 协议，经 stdin (`-`) 传入任意长度工单指令，
 *   并将 NDJSON 输出实时映射为 antigravity.js 标准的 init / step_update / result 事件。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const DSH_SESSION_ID_RE = /^session-[a-zA-Z0-9_-]{6,80}$/;

function resolveDshHome(opts) {
  const o = opts || {};
  const explicit = String(o.dshHome || process.env.DSH_HOME || '').trim();
  if (explicit) return path.resolve(explicit);
  return path.join(os.homedir(), '.dsh');
}

function resolveDshWebPatchFile(opts) {
  const o = opts || {};
  if (o.webPatchFile) {
    const p = path.resolve(String(o.webPatchFile));
    return fs.existsSync(p) ? p : '';
  }
  const dshHome = resolveDshHome(o);
  const candidate = path.join(dshHome, 'profiles', 'web', 'cordis.patch.yml');
  return fs.existsSync(candidate) ? candidate : '';
}

function resolveNodeBinJsFromWrapper(wrapperPath) {
  if (!wrapperPath) return '';
  try {
    const dir = path.dirname(path.resolve(wrapperPath));
    const direct = path.resolve(dir, '..', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
    if (fs.existsSync(direct)) return direct;
  } catch (e) {}
  return '';
}

function findDshInPath(envPath) {
  const rawPath = String(envPath || process.env.PATH || process.env.Path || '');
  const dirs = rawPath.split(path.delimiter).map((s) => s.trim()).filter(Boolean);
  const names = process.platform === 'win32'
    ? ['dsh.cmd', 'dsh.ps1', 'dsh.exe', 'dsh']
    : ['dsh'];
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

function resolveDshLaunchSpec(opts) {
  const o = opts || {};
  const explicit = String(o.dshBin || process.env.DSH_BIN || '').trim();
  if (explicit) {
    if (explicit.toLowerCase().endsWith('.js')) {
      return { command: process.execPath, prefixArgs: [explicit], resolvedPath: explicit };
    }
    const binJs = resolveNodeBinJsFromWrapper(explicit);
    if (binJs) {
      return { command: process.execPath, prefixArgs: [binJs], resolvedPath: binJs };
    }
    return { command: explicit, prefixArgs: [], resolvedPath: explicit };
  }
  const found = findDshInPath(o.envPath);
  if (!found) return null;
  const binJs = resolveNodeBinJsFromWrapper(found);
  if (binJs) {
    return { command: process.execPath, prefixArgs: [binJs], resolvedPath: binJs };
  }
  return { command: found, prefixArgs: [], resolvedPath: found };
}

function buildDshHeadlessArgs(opts) {
  const o = opts || {};
  const args = ['--profile', 'headless'];
  if (o.webPatchFile) {
    args.push('--patch', String(o.webPatchFile));
  }
  args.push('--json');
  const approval = o.approvalPolicy === 'ask' ? 'ask' : 'never';
  args.push('--approval-policy', approval);
  const perm = String(o.permissionMode || 'workspace-write').trim();
  if (perm) {
    args.push('--permission-mode', perm);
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
  const sid = String(o.sessionId || '').trim();
  if (sid && DSH_SESSION_ID_RE.test(sid)) {
    args.push('--session-id', sid);
  }
  // 使用 `-` 从 stdin 读入任务文本，规避 Windows 命令行长度与引号转义问题
  args.push('-');
  return args;
}

function createDshTurnMapperState() {
  return {
    sessionId: '',
    nextStepIndex: 1,
    callIdToStep: new Map(),
    callIdToName: new Map(),
    callIdToInput: new Map(),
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

function mapDshEventToAgEvents(ev, state) {
  if (!ev || typeof ev !== 'object') return [];
  const st = state || createDshTurnMapperState();
  const out = [];
  const t = String(ev.type || '');

  if (t === 'session') {
    if (typeof ev.sessionId === 'string' && ev.sessionId.trim()) {
      st.sessionId = ev.sessionId.trim();
    }
    out.push({
      event: 'init',
      conversation_id: st.sessionId,
      init: {
        cwd: ev.cwd || '',
        permission_mode: 'workspace-write',
        model: 'dsh-default',
        tools: [],
      },
    });
    return out;
  }

  if (t === 'text') {
    const txt = typeof ev.text === 'string' ? ev.text : '';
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

  if (t === 'tool_call') {
    const callId = String(ev.callId || ('call_' + st.nextStepIndex));
    const stepIdx = st.nextStepIndex++;
    const toolName = String(ev.tool || 'tool');
    st.callIdToStep.set(callId, stepIdx);
    st.callIdToName.set(callId, toolName);
    st.callIdToInput.set(callId, ev.input !== undefined ? ev.input : null);
    out.push({
      event: 'step_update',
      step_update: {
        conversation_id: st.sessionId,
        step_index: stepIdx,
        step_type: 'tool',
        tool_name: toolName,
        state: 'ACTIVE',
        tool_info: {
          name: toolName,
          parameters: ev.input !== undefined ? ev.input : null,
          output: '',
          error: null,
        },
      },
    });
    return out;
  }

  if (t === 'tool_result') {
    const callId = String(ev.callId || '');
    const stepIdx = st.callIdToStep.has(callId) ? st.callIdToStep.get(callId) : st.nextStepIndex++;
    const toolName = st.callIdToName.get(callId) || 'tool';
    const params = st.callIdToInput.has(callId) ? st.callIdToInput.get(callId) : null;
    const isErr = ev.status === 'error' || Boolean(ev.error);
    out.push({
      event: 'step_update',
      step_update: {
        conversation_id: st.sessionId,
        step_index: stepIdx,
        step_type: 'tool',
        tool_name: toolName,
        state: isErr ? 'ERROR' : 'DONE',
        tool_info: {
          name: toolName,
          parameters: params,
          output: typeof ev.result === 'string' ? ev.result : '',
          error: isErr ? (ev.error || ev.result || 'tool error') : null,
        },
      },
    });
    return out;
  }

  if (t === 'status' && ev.phase === 'step_end' && ev.usage && typeof ev.usage === 'object') {
    const inT = Number(ev.usage.inputTokens) || 0;
    const outT = Number(ev.usage.outputTokens) || 0;
    const cacheT = Number(ev.usage.cacheReadTokens) || 0;
    const totT = Number(ev.usage.totalTokens) || (inT + outT);
    if (inT || outT || cacheT || totT) {
      st.usage.input_tokens += inT;
      st.usage.output_tokens += outT;
      st.usage.cache_read_tokens += cacheT;
      st.usage.total_tokens += (totT || (inT + outT));
      st.hasUsage = true;
    }
    return out;
  }

  if (t === 'final') {
    st.finished = true;
    if (typeof ev.sessionId === 'string' && ev.sessionId.trim()) {
      st.sessionId = ev.sessionId.trim();
    }
    const reason = ev.reason ? String(ev.reason) : '';
    const isError = /^(?:error|failed|aborted)$/i.test(reason);
    const finalText = typeof ev.text === 'string' ? ev.text : '';
    out.push({
      event: 'result',
      result: {
        conversation_id: st.sessionId,
        status: isError ? 'ERROR' : 'SUCCESS',
        response: finalText,
        error: isError ? (reason || 'DSH 执行失败') : '',
        usage: st.hasUsage ? Object.assign({}, st.usage) : null,
      },
    });
    return out;
  }

  return out;
}

module.exports = {
  DSH_SESSION_ID_RE,
  resolveDshHome,
  resolveDshWebPatchFile,
  resolveDshLaunchSpec,
  buildDshHeadlessArgs,
  createDshTurnMapperState,
  mapDshEventToAgEvents,
};
