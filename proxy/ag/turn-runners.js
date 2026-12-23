'use strict';

const fs = require('fs');
const crypto = require('crypto');
const dshHeadless = require('../dsh-headless');
const codexHeadless = require('../codex-headless');
const harnessesMod = require('../harnesses');
const { buildCleanAgyEnv } = require('./http-utils');

function createTurnRunners(ctx) {
  const {
    opts,
    log,
    dshSpawnFn,
    dshWebClient,
    codexSpawnFn,
    openAiCompatClient,
    harnessRegistry,
    wrapWorkerCommand,
    shouldUseDshWebRpc,
    getExtraDirs,
    getSyncFileForSession,
    handleStreamEvent,
    appendMessage,
    broadcast,
    serializeSessionSummary,
    persistSessions,
    releaseProcess,
    ensureDshSsePoller,
    stopDshSsePoller,
    schedulePendingQueueDrain,
  } = ctx;

  function spawnDshTurn(s, prompt, placeholderMsg) {
    // 接管已有 DSH 会话时，确保启动 cwd 与该会话原记录的 cwd 一致
    let runCwd = s.cwd;
    const diskList = (!opts.disableDshDiskScan && (opts.dshHome || !opts.disablePersistence))
      ? dshHeadless.listDshDiskSessions(opts)
      : [];
    if (s.conversationId && dshHeadless.DSH_SESSION_ID_RE.test(s.conversationId)) {
      const hit = diskList.find((x) => x && x.id === s.conversationId);
      if (hit && hit.cwd && fs.existsSync(hit.cwd)) {
        runCwd = hit.cwd;
        s.cwd = hit.cwd;
      }
    }

    // 优先走本机 dsh web (127.0.0.1:3080) 原生 RPC：
    // 1) 直接支持 standard preset 会话（如用户在 DSH 中建好的 Dev_FeiTuCart），绕开 headless assertAdoptable 拒绝；
    // 2) 缺失席位经 workspace/create + session/create + session/rename 创建，用户在 DSH Web 侧边栏立即可见全部会话。
    if (shouldUseDshWebRpc()) {
      let targetSid = (s.conversationId && dshHeadless.DSH_SESSION_ID_RE.test(s.conversationId))
        ? s.conversationId
        : '';
      if (targetSid) {
        const wsSet = (!opts.disableDshDiskScan && (opts.dshHome || !opts.disablePersistence))
          ? dshHeadless.loadDshWorkspaceSessionIdSet(opts)
          : null;
        if (wsSet && wsSet.size > 0 && !wsSet.has(targetSid)) {
          log('[dsh-web] session ' + targetSid + ' is not attached to any DSH workspace (headless orphan); creating visible DSH Web session');
          targetSid = '';
        }
      }
      const desiredTitle = (s.projectId && /^[A-Za-z0-9_-]{2,64}$/.test(s.projectId))
        ? s.projectId
        : (s.title || '');
      let rpcFinished = false;
      const handle = dshWebClient.startDshWebTurn({
        sessionId: targetSid,
        cwd: runCwd,
        title: desiredTitle,
        prompt,
        permissionMode: s.mode || 'bypass',
        model: (s.model && s.model !== 'dsh-default' && s.model !== 'dsh-web') ? s.model : '',
        reasoningEffort: s.effort || '',
        mode: 'queue',
        onInputRequired: (info) => {
          const isWait = Boolean(info && info.active);
          s._dshWaitingApproval = isWait
            ? {
                active: true,
                sessionId: (info && info.sessionId) || s.conversationId || '',
                pendingKinds: Array.isArray(info && info.pendingKinds) ? info.pendingKinds : ['approval'],
                ts: Date.now(),
              }
            : null;
          broadcast(s, 'input_required', {
            active: isWait,
            dshWaitingApproval: s._dshWaitingApproval,
            session: serializeSessionSummary(s),
          });
          broadcast(s, 'status', {
            status: s.status,
            processActive: s.processActive,
            session: serializeSessionSummary(s),
          });
        },
        onAgEvent: (agEv) => {
          if (agEv && agEv.event === 'result') {
            rpcFinished = true;
            s._dshWaitingApproval = null;
          }
          handleStreamEvent(s, agEv);
        },
        log,
      });
      s.proc = handle;
      s.processActive = true;
      handle.on('close', (code, signal) => {
        log('[dsh-web] turn close [' + s.id + '] code=' + code + ' signal=' + signal);
        if (s.proc === handle) {
          s.proc = null;
          s.processActive = false;
        }
        if (!rpcFinished) {
          rpcFinished = true;
          if (s._userCanceled) {
            placeholderMsg.status = 'CANCELED';
            s.currentAssistantMsg = null;
            s.status = 'idle';
            broadcast(s, 'status', { status: 'idle', processActive: false, canceled: true, assistantMessage: placeholderMsg, session: serializeSessionSummary(s) });
            persistSessions();
          } else {
            handleStreamEvent(s, {
              event: 'result',
              result: {
                conversation_id: s.conversationId || targetSid || '',
                status: code === 0 ? 'SUCCESS' : 'ERROR',
                response: placeholderMsg.text || '',
                error: code === 0 ? '' : 'DSH Web 会话驱动异常中断',
              },
            });
          }
        }
      });
      return handle;
    }

    const launch = opts.dshSpawnFn
      ? { command: opts.dshBin || 'dsh', prefixArgs: [], resolvedPath: opts.dshBin || 'dsh' }
      : dshHeadless.resolveDshLaunchSpec(opts);
    if (!launch) {
      throw new Error('本机未找到 dsh 可执行文件，无法唤醒 DSH 会话');
    }
    const webPatchFile = dshHeadless.resolveDshHeadlessPatchFile(opts);
    const extraDirs = getExtraDirs().slice();
    if (s.cwd && extraDirs.indexOf(s.cwd) < 0) extraDirs.push(s.cwd);
    const headlessArgs = dshHeadless.buildDshHeadlessArgs({
      sessionId: s.conversationId || '',
      permissionMode: s.mode === 'plan' ? 'read-only' : 'workspace-write',
      approvalPolicy: 'never',
      addDirs: extraDirs,
      cwd: runCwd,
      webPatchFile,
    });
    const fullArgs = launch.prefixArgs.concat(headlessArgs);
    const wrappedDsh = wrapWorkerCommand(launch.command, fullArgs);
    log('[dsh-turn] spawn ' + launch.command + ' ' + fullArgs.join(' ') + ' cwd=' + runCwd + (wrappedDsh.wrapped ? (' [hidden-desktop=' + wrappedDsh.desktopName + ']') : ''));
    const proc = dshSpawnFn(wrappedDsh.command, wrappedDsh.args, {
      cwd: runCwd,
      env: buildCleanAgyEnv(process.env),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const mapperState = dshHeadless.createDshTurnMapperState();
    s.proc = proc;
    s.processActive = true;
    s.stdoutBuf = '';

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      s.stdoutBuf += chunk;
      let nl;
      while ((nl = s.stdoutBuf.indexOf('\n')) >= 0) {
        const line = s.stdoutBuf.slice(0, nl).trim();
        s.stdoutBuf = s.stdoutBuf.slice(nl + 1);
        if (!line) continue;
        let ev;
        try {
          ev = JSON.parse(line);
        } catch (e) {
          log('[dsh-turn] non-json stdout [' + s.id + ']: ' + line.slice(0, 160));
          continue;
        }
        const mapped = dshHeadless.mapDshEventToAgEvents(ev, mapperState);
        for (const agEv of mapped) {
          handleStreamEvent(s, agEv);
        }
      }
    });

    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => {
      const txt = String(chunk || '').trim();
      if (!txt) return;
      // 过滤 dsh headless 正常输出到 stderr 的 reasoning 头部，仅在异常诊断中保留真实错误尾段
      if (!/^dsh:\s*reasoning:/i.test(txt)) {
        s._lastStderr = ((s._lastStderr || '') + '\n' + txt).trim().slice(-1200);
      }
    });

    proc.on('error', (err) => {
      log('[dsh-turn] spawn error [' + s.id + ']: ' + err.message);
      if (s.proc === proc) {
        s.proc = null;
        s.processActive = false;
      }
      if (!mapperState.finished) {
        mapperState.finished = true;
        handleStreamEvent(s, {
          event: 'result',
          result: {
            conversation_id: mapperState.sessionId || s.conversationId || '',
            status: 'ERROR',
            response: '',
            error: '启动 dsh headless 失败：' + err.message,
          },
        });
      }
    });

    proc.on('close', (code, signal) => {
      log('[dsh-turn] exit [' + s.id + '] code=' + code + ' signal=' + signal);
      if (s.stdoutBuf && s.stdoutBuf.trim()) {
        const tail = s.stdoutBuf.trim();
        s.stdoutBuf = '';
        try {
          const ev = JSON.parse(tail);
          const mapped = dshHeadless.mapDshEventToAgEvents(ev, mapperState);
          for (const agEv of mapped) handleStreamEvent(s, agEv);
        } catch (e) {}
      }
      if (s.proc === proc) {
        s.proc = null;
        s.processActive = false;
      }
      if (!mapperState.finished) {
        mapperState.finished = true;
        if (s._userCanceled) {
          placeholderMsg.status = 'CANCELED';
          s.currentAssistantMsg = null;
          s.status = 'idle';
          broadcast(s, 'status', { status: 'idle', processActive: false, canceled: true, assistantMessage: placeholderMsg, session: serializeSessionSummary(s) });
          persistSessions();
        } else if (code === 0) {
          handleStreamEvent(s, {
            event: 'result',
            result: {
              conversation_id: mapperState.sessionId || s.conversationId || '',
              status: 'SUCCESS',
              response: placeholderMsg.text || '',
              error: '',
              usage: mapperState.hasUsage ? Object.assign({}, mapperState.usage) : null,
            },
          });
        } else {
          handleStreamEvent(s, {
            event: 'result',
            result: {
              conversation_id: mapperState.sessionId || s.conversationId || '',
              status: 'ERROR',
              response: '',
              error: s._lastStderr || ('dsh headless 异常退出（code=' + code + ', signal=' + signal + '）'),
            },
          });
        }
      }
    });

    try {
      proc.stdin.end(prompt);
    } catch (writeErr) {
      placeholderMsg.status = 'ERROR';
      placeholderMsg.error = '写入 dsh 标准输入失败：' + (writeErr && writeErr.message ? writeErr.message : String(writeErr));
      s.currentAssistantMsg = null;
      s.status = 'error';
      s.proc = null;
      s.processActive = false;
      broadcast(s, 'status', {
        status: s.status,
        processActive: false,
        assistantMessage: placeholderMsg,
        session: serializeSessionSummary(s),
      });
      persistSessions();
      throw writeErr;
    }
    return proc;
  }

  function spawnCodexTurn(s, prompt, placeholderMsg) {
    const launch = opts.codexSpawnFn
      ? { command: opts.codexBin || 'codex', prefixArgs: [], resolvedPath: opts.codexBin || 'codex' }
      : codexHeadless.resolveCodexLaunchSpec(opts);
    if (!launch) {
      throw new Error('本机未找到 codex 可执行文件，无法唤醒 Codex 会话（请安装 Codex CLI/桌面版或设置 CODEX_BIN）');
    }
    const execArgs = codexHeadless.buildCodexExecArgs({
      sessionId: s.conversationId || '',
      mode: s.mode || 'auto',
      permissionMode: s.permissionMode || (s.mode === 'bypass' ? 'bypass' : 'workspace-write'),
      model: (s.model && s.model !== 'codex-default') ? s.model : '',
      effort: s.effort || '',
      addDirs: getExtraDirs(),
      cwd: s.cwd,
    });
    const fullArgs = launch.prefixArgs.concat(execArgs);
    const wrappedCodex = wrapWorkerCommand(launch.command, fullArgs);
    log('[codex-turn] spawn ' + launch.command + ' ' + fullArgs.join(' ') + ' cwd=' + s.cwd + (wrappedCodex.wrapped ? (' [hidden-desktop=' + wrappedCodex.desktopName + ']') : ''));
    const proc = codexSpawnFn(wrappedCodex.command, wrappedCodex.args, {
      cwd: s.cwd,
      env: buildCleanAgyEnv(process.env),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const mapperState = codexHeadless.createCodexTurnMapperState();
    s.proc = proc;
    s.processActive = true;
    s.stdoutBuf = '';

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      s.stdoutBuf += chunk;
      let nl;
      while ((nl = s.stdoutBuf.indexOf('\n')) >= 0) {
        const line = s.stdoutBuf.slice(0, nl).trim();
        s.stdoutBuf = s.stdoutBuf.slice(nl + 1);
        if (!line) continue;
        let ev;
        try {
          ev = JSON.parse(line);
        } catch (e) {
          log('[codex-turn] non-json stdout [' + s.id + ']: ' + line.slice(0, 160));
          continue;
        }
        const mapped = codexHeadless.mapCodexEventToAgEvents(ev, mapperState);
        for (const agEv of mapped) {
          handleStreamEvent(s, agEv);
        }
      }
    });

    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => {
      const txt = String(chunk || '').trim();
      if (!txt) return;
      s._lastStderr = ((s._lastStderr || '') + '\n' + txt).trim().slice(-1200);
    });

    proc.on('error', (err) => {
      log('[codex-turn] spawn error [' + s.id + ']: ' + err.message);
      if (s.proc === proc) {
        s.proc = null;
        s.processActive = false;
      }
      if (!mapperState.finished) {
        mapperState.finished = true;
        handleStreamEvent(s, {
          event: 'result',
          result: {
            conversation_id: mapperState.sessionId || s.conversationId || '',
            status: 'ERROR',
            response: '',
            error: '启动 codex headless 失败：' + err.message,
          },
        });
      }
    });

    proc.on('close', (code, signal) => {
      log('[codex-turn] exit [' + s.id + '] code=' + code + ' signal=' + signal);
      if (s.stdoutBuf && s.stdoutBuf.trim()) {
        const tail = s.stdoutBuf.trim();
        s.stdoutBuf = '';
        try {
          const ev = JSON.parse(tail);
          const mapped = codexHeadless.mapCodexEventToAgEvents(ev, mapperState);
          for (const agEv of mapped) handleStreamEvent(s, agEv);
        } catch (e) {}
      }
      if (s.proc === proc) {
        s.proc = null;
        s.processActive = false;
      }
      if (!mapperState.finished) {
        mapperState.finished = true;
        if (s._userCanceled) {
          placeholderMsg.status = 'CANCELED';
          s.currentAssistantMsg = null;
          s.status = 'idle';
          broadcast(s, 'status', { status: 'idle', processActive: false, canceled: true, assistantMessage: placeholderMsg, session: serializeSessionSummary(s) });
          persistSessions();
        } else if (code === 0) {
          handleStreamEvent(s, {
            event: 'result',
            result: {
              conversation_id: mapperState.sessionId || s.conversationId || '',
              status: 'SUCCESS',
              response: placeholderMsg.text || mapperState.lastEmittedText || '',
              error: '',
              usage: mapperState.hasUsage ? Object.assign({}, mapperState.usage) : null,
            },
          });
        } else {
          handleStreamEvent(s, {
            event: 'result',
            result: {
              conversation_id: mapperState.sessionId || s.conversationId || '',
              status: 'ERROR',
              response: '',
              error: s._lastStderr || ('codex headless 异常退出（code=' + code + ', signal=' + signal + '）'),
            },
          });
        }
      }
    });

    try {
      proc.stdin.end(prompt);
    } catch (writeErr) {
      placeholderMsg.status = 'ERROR';
      placeholderMsg.error = '写入 codex 标准输入失败：' + (writeErr && writeErr.message ? writeErr.message : String(writeErr));
      s.currentAssistantMsg = null;
      s.status = 'error';
      s.proc = null;
      s.processActive = false;
      broadcast(s, 'status', {
        status: s.status,
        processActive: false,
        assistantMessage: placeholderMsg,
        session: serializeSessionSummary(s),
      });
      persistSessions();
      throw writeErr;
    }
    return proc;
  }


  function spawnOpenAiCompatTurn(s, prompt, placeholderMsg) {
    const handle = openAiCompatClient.startTurn({
      session: s,
      conversationId: s.conversationId || ('oai_' + s.id),
      prompt,
      model: s.model || '',
      effort: s.effort || '',
      onAgEvent: (agEv) => handleStreamEvent(s, agEv),
    });
    s.proc = handle;
    s.processActive = true;
    handle.on('close', () => {
      if (s.proc === handle) {
        s.proc = null;
        s.processActive = false;
      }
      if (s.status === 'running') {
        s.status = s._userCanceled ? 'idle' : 'error';
        if (placeholderMsg && placeholderMsg.status === 'RUNNING') {
          placeholderMsg.status = s._userCanceled ? 'CANCELED' : 'ERROR';
          if (!s._userCanceled && !placeholderMsg.error) {
            placeholderMsg.error = 'OpenAI-Compatible 请求异常中断';
          }
        }
        s.currentAssistantMsg = null;
        broadcast(s, 'status', {
          status: s.status,
          processActive: false,
          assistantMessage: placeholderMsg,
          session: serializeSessionSummary(s),
        });
        persistSessions();
        schedulePendingQueueDrain(s);
      }
    });
    return handle;
  }

  function spawnPluginHarnessTurn(driver, s, prompt, placeholderMsg) {
    if (!driver || typeof driver.startTurn !== 'function') {
      throw new Error('插件 Harness 驱动缺少 startTurn 实现：' + (driver && driver.id));
    }
    const handle = driver.startTurn({
      session: s,
      conversationId: s.conversationId || (driver.id + '_' + s.id),
      prompt,
      model: s.model || '',
      effort: s.effort || '',
      mode: s.mode || 'bypass',
      cwd: s.cwd,
      onAgEvent: (agEv) => handleStreamEvent(s, agEv),
    });
    s.proc = handle || null;
    s.processActive = Boolean(handle);
    if (handle && typeof handle.on === 'function') {
      handle.on('close', () => {
        if (s.proc === handle) {
          s.proc = null;
          s.processActive = false;
        }
        if (s.status === 'running') {
          s.status = s._userCanceled ? 'idle' : 'error';
          if (placeholderMsg && placeholderMsg.status === 'RUNNING') {
            placeholderMsg.status = s._userCanceled ? 'CANCELED' : 'ERROR';
          }
          s.currentAssistantMsg = null;
          broadcast(s, 'status', {
            status: s.status,
            processActive: false,
            assistantMessage: placeholderMsg,
            session: serializeSessionSummary(s),
          });
          persistSessions();
          schedulePendingQueueDrain(s);
        }
      });
    }
    return handle;
  }

  function switchSessionHarness(s, targetEngineRaw) {
    const nextEngine = harnessRegistry.normalizeHarnessId(targetEngineRaw, '');
    if (!nextEngine) {
      const err = new Error('不支持的 Harness 引擎：' + String(targetEngineRaw || '(空)'));
      err.statusCode = 400;
      throw err;
    }
    if (s.status === 'running') {
      const err = new Error('当前回合执行中，请等待完成或先点击停止后再切换后端引擎');
      err.statusCode = 409;
      throw err;
    }
    const prevEngine = harnessRegistry.normalizeHarnessId(s.engine, 'agy');
    if (nextEngine === prevEngine) {
      return { changed: false, message: null, session: serializeSessionSummary(s) };
    }
    if (!s.harnessThreads || typeof s.harnessThreads !== 'object') s.harnessThreads = {};
    if (s.conversationId) {
      s.harnessThreads[prevEngine] = String(s.conversationId);
    }
    releaseProcess(s, false);
    if (prevEngine === 'dsh') {
      stopDshSsePoller(s.id);
    }
    s.engine = nextEngine;
    s.conversationId = String(s.harnessThreads[nextEngine] || '');
    s.model = '';
    s.effort = '';
    s.permissionMode = '';
    s.updatedAt = Date.now();
    s.lastActivityAt = s.updatedAt;

    const hasHistory = Array.isArray(s.messages) && s.messages.some((m) => m && (m.role === 'user' || m.role === 'assistant'));
    const syncFile = getSyncFileForSession(s);
    const handoffSummary = hasHistory
      ? harnessRegistry.buildHandoffSummary(s, prevEngine, nextEngine, { syncFile })
      : '';
    s._pendingHandoff = handoffSummary
      ? { fromEngine: prevEngine, toEngine: nextEngine, summary: handoffSummary }
      : null;

    const prevDef = harnessRegistry.getHarnessDef(prevEngine);
    const nextDef = harnessRegistry.getHarnessDef(nextEngine);
    const resumedThread = Boolean(s.conversationId);
    const noticeMsg = {
      id: 'm_' + crypto.randomBytes(6).toString('hex'),
      role: 'system',
      text: '🔄 已切换后端 Harness：' + prevDef.icon + ' ' + prevDef.shortLabel + ' → ' + nextDef.icon + ' ' + nextDef.shortLabel
        + (resumedThread
          ? '（已恢复该引擎原线程 ' + s.conversationId.slice(0, 8) + '…' + (handoffSummary ? '，下轮将附带跨引擎变更摘要' : '') + '）'
          : (handoffSummary ? '（下轮对话将自动携带近期上下文交接摘要，时间线保持连续）' : '（新引擎线程就绪）')),
      ts: Date.now(),
    };
    appendMessage(s, noticeMsg);
    if (nextEngine === 'dsh' && s.sseClients && s.sseClients.size > 0) {
      ensureDshSsePoller(s);
    }
    persistSessions();
    broadcast(s, 'status', {
      status: s.status,
      processActive: s.processActive,
      message: noticeMsg,
      session: serializeSessionSummary(s),
    });
    return { changed: true, message: noticeMsg, session: serializeSessionSummary(s) };
  }


  return {
    spawnDshTurn,
    spawnCodexTurn,
    spawnOpenAiCompatTurn,
    spawnPluginHarnessTurn,
    switchSessionHarness,
  };
}

module.exports = { createTurnRunners };
