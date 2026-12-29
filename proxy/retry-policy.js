'use strict';

const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_DELAYS_MS = [15000, 30000, 60000];
const DEFAULT_INTERRUPTED_TOOL_MAX_RETRIES = 3;
const DEFAULT_INTERRUPTED_TOOL_DELAYS_MS = [5000, 10000, 15000];
const TRUNCATED_STOP_REASONS = new Set(['max_tokens', 'length', 'incomplete', 'max_output_tokens']);

function cleanErrorDetail(rawText) {
  const s = String(rawText || '').replace(/\s+/g, ' ').trim();
  return s.length > 180 ? (s.slice(0, 180) + '…') : s;
}

function extractQuotaResetHint(rawText) {
  const s = String(rawText || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const m = /(?:resets?\s+in|refresh(?:es)?\s+in|retry\s+after)\s+([0-9a-zA-Z\s:,.-]{1,42}?)(?=[.;)\]]|$)/i.exec(s);
  if (m) return m[0].trim();
  return '';
}

/**
 * 归类 Agent 执行失败的根因码，区分「不可自愈硬错误（不重试）」与「可恢复瞬态错误（允许递增退避重试）」。
 */
function classifyFailureReason(errorText, opts) {
  const o = opts || {};
  const detail = cleanErrorDetail(errorText);
  const low = detail.toLowerCase();

  if (o.canceled === true || /\b(canceled|cancelled|aborted by user|user_canceled)\b/i.test(low)) {
    return {
      code: 'USER_CANCELED',
      label: '用户主动取消',
      retryable: false,
      detail: detail || '用户主动取消执行',
    };
  }

  if (o.code === 'TURN_INTERRUPTED_MID_TOOLS' || (o.interruptedToolTurn && o.interruptedToolTurn.interrupted)) {
    const info = o.interruptedToolTurn || o;
    return {
      code: 'TURN_INTERRUPTED_MID_TOOLS',
      label: '工具调用半途静默断尾',
      retryable: true,
      toolCount: Number(info.toolCount) || 0,
      lastToolName: String(info.lastToolName || ''),
      unclosedCount: Number(info.unclosedCount) || 0,
      unclosedToolNames: Array.isArray(info.unclosedToolNames) ? info.unclosedToolNames.slice() : [],
      stopReason: String(info.stopReason || ''),
      reason: String(info.reason || ''),
      detail: detail || String(info.detail || '工具调用未闭合或调用后空回复静默断尾'),
    };
  }

  const isQuotaExhausted =
    /(?:individual\s+quota\s+reached|quota\s+exceeded|insufficient_quota|quota_exhausted|quota\s+reached|quota\s+limit\s+reached|weekly\s+limit\s+reached|five.?hour\s+limit|5.?hour\s+limit|out\s+of\s+quota)/i.test(low) ||
    (/resource_exhausted/i.test(low) && /(?:quota|\b429\b|resets?\s+in|limit|exhausted)/i.test(low)) ||
    (/\b429\b/.test(low) && /(?:quota|resource_exhausted|resets?\s+in)/i.test(low));

  if (isQuotaExhausted) {
    const resetHint = extractQuotaResetHint(errorText);
    return {
      code: 'QUOTA_EXHAUSTED',
      label: '模型额度已耗尽 (429)',
      retryable: false,
      quotaExhausted: true,
      resetHint,
      detail: detail || '模型账号额度已耗尽 (429 RESOURCE_EXHAUSTED)',
    };
  }

  if (/(?:\b401\b|\b403\b|unauthori|forbidden|invalid api key|api key.*invalid|not logged in|login required|authentication failed|credit balance|billing|payment required)/i.test(low)) {
    return {
      code: 'AUTH_OR_QUOTA',
      label: '认证失败或额度不足',
      retryable: false,
      detail: detail || '账号认证失效或额度不足',
    };
  }

  if (/(?:项目目录不存在|未找到工作区|invalid workspace|spawn\s+\S+\s+enoent|enoent.*agy|not recognized as an internal or external command|command not found)/i.test(low)) {
    return {
      code: 'CONFIG_ERROR',
      label: '环境或目录配置错误',
      retryable: false,
      detail: detail || '运行环境或目标目录无效',
    };
  }

  if (/(?:enotfound|econnreset|econnrefused|eai_again|etimedout|ehostunreach|enetunreach|socket hang up|network error|network is unreachable|fetch failed|tls|ssl|timed out|timeout|connection reset|connection refused|dns|offline|proxy error)/i.test(low)) {
    return {
      code: 'NETWORK_ERROR',
      label: '网络连接异常或超时',
      retryable: true,
      detail: detail || '网络连接中断或请求超时',
    };
  }

  if (/(?:\b429\b|rate.?limit|too many requests|resource_exhausted|overloaded|capacity|try again later|temporarily overloaded)/i.test(low)) {
    return {
      code: 'RATE_LIMIT',
      label: '接口限流或服务过载',
      retryable: true,
      detail: detail || '上游模型接口限流或暂时过载',
    };
  }

  if (/(?:\b50[0234]\b|internal server error|bad gateway|service unavailable|gateway timeout|upstream error)/i.test(low)) {
    return {
      code: 'UPSTREAM_5XX',
      label: '上游服务临时异常 (5xx)',
      retryable: true,
      detail: detail || '服务端返回临时 5xx 错误',
    };
  }

  if (o.incomplete === true && !detail) {
    return {
      code: 'TASK_INCOMPLETE',
      label: '会话结束但任务未完成',
      retryable: true,
      detail: '会话退出时工单仍处于 DISPATCHED',
    };
  }

  return {
    code: 'PROCESS_INTERRUPTED',
    label: '执行进程意外中断',
    retryable: true,
    detail: detail || (o.exitCode != null ? ('进程非正常退出 (code=' + o.exitCode + ')') : '回合未正常收口'),
  };
}

/**
 * 基于历史失败记录与本次归类结果，决定是否安排下一次递增退避重试，或因不可重试 / 达到上限 / 3 次同因而放弃。
 */
function evaluateRetryDecision(prevFailures, classification, policy) {
  const p = policy || {};
  const maxRetries = Math.max(0, Number.isFinite(Number(p.maxRetries)) ? Math.floor(Number(p.maxRetries)) : DEFAULT_MAX_RETRIES);
  const delaysMs = Array.isArray(p.delaysMs) && p.delaysMs.length > 0 ? p.delaysMs : DEFAULT_RETRY_DELAYS_MS;
  const now = typeof p.now === 'number' ? p.now : Date.now();

  const history = Array.isArray(prevFailures) ? prevFailures.slice() : [];
  const entry = {
    code: classification.code,
    label: classification.label,
    detail: classification.detail,
    ts: now,
  };
  history.push(entry);

  if (!classification.retryable) {
    const isQuota = classification.code === 'QUOTA_EXHAUSTED' || Boolean(classification.quotaExhausted);
    const resetPart = classification.resetHint ? ('（' + classification.resetHint + '）') : '';
    return {
      shouldRetry: false,
      giveUpKind: isQuota ? 'QUOTA_EXHAUSTED' : 'NON_RETRYABLE',
      retryAttempt: 0,
      maxRetries,
      delayMs: 0,
      sameReasonCount: 1,
      allSameReason: false,
      classification,
      history,
      summary: isQuota
        ? ('检测到模型额度已耗尽（' + classification.label + resetPart + '：' + classification.detail + '），已第 1 次立即熔断秒停（0 无效重试），请在 Web AG 左下角切换账号或等待重置后一键续跑。')
        : ('检测到不可自动恢复的错误（' + classification.label + '：' + classification.detail + '），已停止重试，请人工处理后继续。'),
    };
  }

  // 计算本次失败码在历史记录中的出现次数与尾部连续次数
  let sameReasonCount = 0;
  for (let i = 0; i < history.length; i++) {
    if (history[i] && history[i].code === classification.code) sameReasonCount++;
  }
  const allSameReason = history.length >= 2 && sameReasonCount === history.length;

  // failureCount = 1 表示首次任务失败 -> 准备第 1 次重试；
  // failureCount = maxRetries + 1 表示第 maxRetries 次重试也失败了 -> 彻底放弃！
  const failureCount = history.length;
  if (failureCount > maxRetries) {
    const giveUpKind = (maxRetries > 0 && sameReasonCount >= maxRetries)
      ? 'SAME_REASON_EXHAUSTED'
      : 'MAX_RETRIES_EXHAUSTED';
    const summary = giveUpKind === 'SAME_REASON_EXHAUSTED'
      ? ('已自动重试 ' + maxRetries + ' 次，均因同一原因失败（' + classification.label + '：' + classification.detail + '），已放弃重试，请排查网络或环境后手动继续。')
      : ('已自动重试 ' + maxRetries + ' 次仍未恢复（最近原因：' + classification.label + '：' + classification.detail + '），已放弃重试，请人工核查后继续。');
    return {
      shouldRetry: false,
      giveUpKind,
      retryAttempt: maxRetries,
      maxRetries,
      delayMs: 0,
      sameReasonCount,
      allSameReason,
      classification,
      history,
      summary,
    };
  }

  const retryAttempt = failureCount; // 1..maxRetries
  const delayIdx = Math.min(retryAttempt - 1, delaysMs.length - 1);
  const delayMs = Math.max(0, Number(delaysMs[delayIdx]) || 0);

  return {
    shouldRetry: true,
    giveUpKind: '',
    retryAttempt,
    maxRetries,
    delayMs,
    sameReasonCount,
    allSameReason,
    classification,
    history,
    summary: '检测到「' + classification.label + '」（' + classification.detail + '），将在 ' + Math.round(delayMs / 1000) + ' 秒后自动执行第 ' + retryAttempt + '/' + maxRetries + ' 次断点续跑。',
  };
}

/**
 * 检测「工具调用半途静默断尾」：
 * - 判据 A：已调用 >=1 次工具，但最终回复文本为空；
 * - 判据 B：存在仍停留在 ACTIVE/PENDING 未闭合的工具；
 * - 判据 C：原始 result 含明确截断标记（stop_reason/finish_reason 为 max_tokens/length/incomplete）。
 * 护栏：严格排除用户主动取消、纯斜杠指令、以及 429 额度耗尽/认证/配置硬错误。
 */
function detectInterruptedToolTurn(msg, rawResult, opts) {
  const o = opts || {};
  if (o.userCanceled === true) {
    return { interrupted: false, skippedReason: 'user_canceled' };
  }
  const lastUserText = String(o.lastUserText || '').trim();
  const tools = Array.isArray(msg && msg.tools) ? msg.tools : [];
  if (lastUserText && /^\/[a-z0-9_-]+(?:\s|$)/i.test(lastUserText) && tools.length === 0) {
    return { interrupted: false, skippedReason: 'slash_command' };
  }

  const errText = String((msg && msg.error) || (rawResult && rawResult.error) || '').trim();
  if (errText) {
    const cls = classifyFailureReason(errText, { canceled: Boolean(o.userCanceled) });
    if (!cls.retryable) {
      return { interrupted: false, skippedReason: cls.code };
    }
  }

  const rawRes = (rawResult && typeof rawResult === 'object') ? rawResult : {};
  const textTrimmed = String((msg && msg.text) || rawRes.response || '').trim();
  const unclosedTools = tools.filter((t) => {
    if (!t || typeof t !== 'object') return false;
    const st = String(t.state || '').toUpperCase();
    return st === 'ACTIVE' || st === 'PENDING';
  });
  const rawStopReason = String(
    rawRes.stop_reason || rawRes.finish_reason || rawRes.stopReason || rawRes.finishReason || ''
  ).trim().toLowerCase();
  const isTruncatedStop = Boolean(rawStopReason && TRUNCATED_STOP_REASONS.has(rawStopReason));

  let reason = '';
  if (unclosedTools.length > 0) {
    reason = 'unclosed_tools';
  } else if (isTruncatedStop) {
    reason = 'truncated_stop_reason';
  } else if (tools.length > 0 && !textTrimmed) {
    reason = 'empty_reply_after_tools';
  }

  if (!reason) {
    return { interrupted: false };
  }

  const toolCount = tools.length;
  const lastTool = toolCount > 0 ? tools[toolCount - 1] : null;
  const lastToolName = lastTool && lastTool.name ? String(lastTool.name) : '';
  const unclosedToolNames = unclosedTools.map((t) => String((t && t.name) || 'unknown'));
  let detail = '';
  if (reason === 'unclosed_tools') {
    detail = '已调用 ' + toolCount + ' 次工具，但仍有 ' + unclosedTools.length + ' 个工具停留在未闭合状态（' + unclosedToolNames.join(', ') + '）';
  } else if (reason === 'truncated_stop_reason') {
    detail = '输出触发截断标记 stop_reason=' + rawStopReason + (toolCount > 0 ? ('（已调用 ' + toolCount + ' 次工具，最后工具：' + (lastToolName || 'unknown') + '）') : '');
  } else {
    detail = '已调用 ' + toolCount + ' 次工具（最后工具：' + (lastToolName || 'unknown') + '），但回合静默结束且无任何最终文字答复';
  }

  return {
    interrupted: true,
    code: 'TURN_INTERRUPTED_MID_TOOLS',
    reason,
    toolCount,
    lastToolName,
    unclosedCount: unclosedTools.length,
    unclosedToolNames,
    stopReason: rawStopReason,
    detail,
  };
}

function buildRetryResumePrompt(opts) {
  const o = opts || {};
  const attempt = Number(o.retryAttempt) || 1;
  const maxRetries = Number(o.maxRetries) || DEFAULT_MAX_RETRIES;
  const cls = o.classification || { label: '执行异常', detail: '上一轮意外中断', code: 'PROCESS_INTERRUPTED' };
  const ticketPart = o.ticketId ? ('（工单 `' + o.ticketId + '`）') : '';
  if (cls.code === 'TURN_INTERRUPTED_MID_TOOLS') {
    const toolCount = Number(cls.toolCount) || 0;
    const lastToolPart = cls.lastToolName ? ('，最后工具：`' + cls.lastToolName + '`') : '';
    const stopPart = cls.stopReason ? ('，截断标记：`' + cls.stopReason + '`') : '';
    const unclosedPart = (Array.isArray(cls.unclosedToolNames) && cls.unclosedToolNames.length > 0)
      ? ('，未闭合工具：`' + cls.unclosedToolNames.join('`, `') + '`')
      : '';
    return [
      '【工具半途静默断尾 · 自动断点续接（第 ' + attempt + '/' + maxRetries + ' 次）】' + ticketPart,
      '- **断尾诊断**：上一回合在调用 ' + toolCount + ' 次工具后意外中断/未输出最终答复' + lastToolPart + unclosedPart + stopPart + '（' + cls.detail + '）。',
      '- **续接要求**：请先快速核对工作区已落盘的文件与已完成进度，**绝不重复执行已完成的步骤**，直接从断点继续完成剩余收尾工作并输出清晰完整的最终结论！',
    ].join('\n');
  }
  const streakNote = (o.sameReasonCount && o.sameReasonCount >= 2)
    ? ('\n- **注意**：同类异常已连续出现 ' + o.sameReasonCount + ' 次（`' + cls.code + '`），请优先规避触发该异常的操作路径，不要重复卡死。')
    : '';
  return [
    '【自动断点续跑 · 第 ' + attempt + '/' + maxRetries + ' 次重试】' + ticketPart,
    '- **上轮失败原因分析**：' + cls.label + '（`' + cls.code + '`）— ' + cls.detail + streakNote,
    '- **续跑要求**：请先快速检查当前工作区已改动的文件与已完成进度，**直接从断点继续完成未竟任务**，不要推翻已完成的正确工作；若遇无法自动恢复的阻塞请明确汇报原因。',
  ].join('\n');
}

module.exports = {
  DEFAULT_MAX_RETRIES,
  DEFAULT_RETRY_DELAYS_MS,
  DEFAULT_INTERRUPTED_TOOL_MAX_RETRIES,
  DEFAULT_INTERRUPTED_TOOL_DELAYS_MS,
  extractQuotaResetHint,
  classifyFailureReason,
  detectInterruptedToolTurn,
  evaluateRetryDecision,
  buildRetryResumePrompt,
};
