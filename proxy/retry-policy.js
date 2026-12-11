'use strict';

const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_DELAYS_MS = [15000, 30000, 60000];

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

function buildRetryResumePrompt(opts) {
  const o = opts || {};
  const attempt = Number(o.retryAttempt) || 1;
  const maxRetries = Number(o.maxRetries) || DEFAULT_MAX_RETRIES;
  const cls = o.classification || { label: '执行异常', detail: '上一轮意外中断', code: 'PROCESS_INTERRUPTED' };
  const ticketPart = o.ticketId ? ('（工单 `' + o.ticketId + '`）') : '';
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
  extractQuotaResetHint,
  classifyFailureReason,
  evaluateRetryDecision,
  buildRetryResumePrompt,
};
