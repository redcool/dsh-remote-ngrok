(function(global) {
  'use strict';

  function escHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatMsgTime(ts) {
    if (!ts) return '';
    var d = new Date(Number(ts));
    if (isNaN(d.getTime())) return '';
    var pad = function(n) { return n < 10 ? ('0' + n) : String(n); };
    return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }


  // 轻量级安全 Markdown 渲染器（兼容 iOS 16.4，无 lookbehind，带代码块复制按钮）
  function renderMd(src) {
    var text = String(src || '').replace(/\r\n/g, '\n');
    if (!text) return '';
    var parts = text.split('```');
    var out = '';
    for (var i = 0; i < parts.length; i++) {
      if (i % 2 === 1) {
        var block = parts[i];
        var nl = block.indexOf('\n');
        var code = nl >= 0 ? block.slice(nl + 1) : block;
        out += '<div class="code-wrap"><button class="code-copy" type="button">复制</button><pre><code>' + escHtml(code) + '</code></pre></div>';
      } else {
        out += renderInlineBlock(parts[i]);
      }
    }
    return out;
  }

  function formatInline(line) {
    var s = escHtml(line);
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\[([^\]]+)\]\((file:\/\/\/?[^)]+)\)/g, function(_, label, rawUrl) {
      var lineNum = 0;
      var lm = /#L(\d+)(?:-L?\d+)?$/i.exec(rawUrl);
      if (lm) lineNum = parseInt(lm[1], 10) || 0;
      var cleanUrl = rawUrl.replace(/#.*$/, '');
      return '<a class="md-file-link" href="#" data-open-file="' + cleanUrl + '" data-open-line="' + lineNum + '" title="在右侧文件栏打开">' + label + '</a>';
    });
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    return s;
  }

  function splitTableCells(rowLine) {
    var t = String(rowLine || '').trim();
    if (t.charAt(0) === '|') t = t.slice(1);
    if (t.charAt(t.length - 1) === '|') t = t.slice(0, -1);
    var parts = t.split('|');
    var out = [];
    for (var i = 0; i < parts.length; i++) out.push(parts[i].trim());
    return out;
  }

  function isTableSepLine(line) {
    var t = String(line || '').trim();
    if (!t || t.indexOf('-') < 0 || t.indexOf('|') < 0) return false;
    return /^\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(t);
  }

  function renderInlineBlock(chunk) {
    var lines = chunk.split('\n');
    var html = '';
    var listType = ''; // '' | 'ul' | 'ol'
    var inQuote = false;
    function closeList() {
      if (listType) { html += '</' + listType + '>'; listType = ''; }
    }
    function closeQuote() {
      if (inQuote) { html += '</blockquote>'; inQuote = false; }
    }
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var trimmed = line.trim();
      if (!trimmed) {
        closeList();
        closeQuote();
        continue;
      }
      // GFM 表格检测：当前行含 | 且下一行是分隔符 | --- | --- |
      if (trimmed.indexOf('|') >= 0 && i + 1 < lines.length && isTableSepLine(lines[i + 1])) {
        closeList();
        closeQuote();
        var headers = splitTableCells(trimmed);
        html += '<div class="md-table-wrap"><table class="md-table"><thead><tr>';
        for (var hi = 0; hi < headers.length; hi++) html += '<th>' + formatInline(headers[hi]) + '</th>';
        html += '</tr></thead><tbody>';
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].trim().indexOf('|') >= 0) {
          var cells = splitTableCells(lines[i].trim());
          html += '<tr>';
          var colCount = Math.max(headers.length, cells.length);
          for (var ci = 0; ci < colCount; ci++) html += '<td>' + formatInline(cells[ci] || '') + '</td>';
          html += '</tr>';
          i++;
        }
        html += '</tbody></table></div>';
        i -= 1;
        continue;
      }
      if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
        closeList();
        closeQuote();
        html += '<hr class="md-hr">';
        continue;
      }
      var qm = /^>\s?(.*)$/.exec(trimmed);
      if (qm) {
        closeList();
        if (!inQuote) { html += '<blockquote>'; inQuote = true; }
        html += '<p>' + formatInline(qm[1]) + '</p>';
        continue;
      }
      closeQuote();
      var hm = /^(#{1,4})\s+(.+)$/.exec(trimmed);
      if (hm) {
        closeList();
        var lvl = Math.min(3, hm[1].length);
        html += '<h' + lvl + '>' + formatInline(hm[2]) + '</h' + lvl + '>';
        continue;
      }
      var ulm = /^[-*+]\s+(.+)$/.exec(trimmed);
      if (ulm) {
        if (listType !== 'ul') { closeList(); html += '<ul>'; listType = 'ul'; }
        html += '<li>' + formatInline(ulm[1]) + '</li>';
        continue;
      }
      var olm = /^\d+\.\s+(.+)$/.exec(trimmed);
      if (olm) {
        if (listType !== 'ol') { closeList(); html += '<ol>'; listType = 'ol'; }
        html += '<li>' + formatInline(olm[1]) + '</li>';
        continue;
      }
      closeList();
      html += '<p>' + formatInline(line) + '</p>';
    }
    closeList();
    closeQuote();
    return html;
  }


  function formatApproxTokens(tok) {
    var n = Number(tok) || 0;
    if (n >= 10000) return (n / 1000).toFixed(0) + 'k tok';
    if (n >= 1000) return (n / 1000).toFixed(1) + 'k tok';
    return n + ' tok';
  }

  function formatDurationSec(sec) {
    var n = Number(sec);
    if (!isFinite(n) || n <= 0) return '';
    if (n < 60) return n.toFixed(1) + 's';
    var total = Math.round(n);
    var hrs = Math.floor(total / 3600);
    var mins = Math.floor((total % 3600) / 60);
    var rem = total % 60;
    if (hrs > 0) return hrs + 'h ' + (mins < 10 ? '0' : '') + mins + 'm';
    return mins + 'm ' + (rem < 10 ? '0' : '') + rem + 's';
  }

  function formatCompactTokens(n) {
    var v = Number(n) || 0;
    if (v >= 1000000) return (v / 1000000).toFixed(1) + 'M';
    if (v >= 1000) return (v / 1000).toFixed(1) + 'k';
    return String(Math.round(v));
  }

  function extractClientStepProgress(tools, toolSummary) {
    if (toolSummary && toolSummary.stepProgress && Array.isArray(toolSummary.stepProgress.steps) && toolSummary.stepProgress.steps.length) {
      return toolSummary.stepProgress;
    }
    if (!tools || !tools.length) return null;
    for (var i = tools.length - 1; i >= 0; i--) {
      var t = tools[i];
      if (!t) continue;
      var nm = String(t.name || '').toLowerCase();
      if (nm !== 'update_steps' && nm.indexOf(':update_steps') < 0) continue;
      var argsObj = t.parameters || t.args;
      if (typeof argsObj === 'string') {
        try { argsObj = JSON.parse(argsObj); } catch (e) { argsObj = null; }
      }
      var rawSteps = argsObj && Array.isArray(argsObj.steps) ? argsObj.steps : null;
      if (!rawSteps || !rawSteps.length) continue;
      var steps = [];
      var done = 0;
      var curTitle = '';
      for (var k = 0; k < Math.min(12, rawSteps.length); k++) {
        var st = rawSteps[k];
        if (!st) continue;
        var stVal = String(st.status || 'pending');
        var ttl = String(st.title || '').trim().slice(0, 60);
        if (!ttl) continue;
        if (stVal === 'done' || stVal === 'skipped') done += 1;
        if (stVal === 'in_progress' && !curTitle) curTitle = ttl;
        steps.push({ title: ttl, status: stVal });
      }
      if (steps.length) return { done: done, total: steps.length, currentTitle: curTitle, steps: steps };
    }
    return null;
  }

  function extractMarkdownChecklistProgress(text) {
    if (!text) return null;
    var lines = String(text).replace(/\r\n/g, '\n').split('\n');
    var steps = [];
    var done = 0;
    var curTitle = '';
    for (var i = 0; i < lines.length; i++) {
      var m = /^\s*[-*]\s+\[([ xX])\]\s+(.+)$/.exec(lines[i]);
      if (!m) continue;
      var isDone = m[1] === 'x' || m[1] === 'X';
      var ttl = m[2].trim().slice(0, 60);
      if (isDone) done += 1;
      else if (!curTitle) curTitle = ttl;
      steps.push({ title: ttl, status: isDone ? 'done' : 'pending' });
      if (steps.length >= 12) break;
    }
    if (steps.length < 2) return null;
    return { done: done, total: steps.length, currentTitle: curTitle, steps: steps };
  }

  function renderStepProgressHtml(prog, isRunning) {
    if (!prog || !prog.steps || !prog.steps.length) return '';
    var pct = prog.total > 0 ? Math.round((prog.done / prog.total) * 100) : 0;
    var lead = prog.currentTitle
      ? ('阶段进度：' + prog.currentTitle)
      : (prog.done >= prog.total ? '全部阶段已完成' : '任务阶段进度');
    var rowsHtml = '';
    for (var i = 0; i < prog.steps.length; i++) {
      var st = prog.steps[i];
      var icon = st.status === 'done' ? '✓' : (st.status === 'in_progress' ? '●' : (st.status === 'failed' ? '✕' : (st.status === 'skipped' ? '–' : '○')));
      rowsHtml += '<div class="step-row ' + escHtml(st.status) + '"><span>' + icon + '</span><span>' + escHtml(st.title) + '</span></div>';
    }
    var cardCls = isRunning ? 'step-progress-card open' : 'step-progress-card';
    return '<div class="' + cardCls + '" data-step-card="1">' +
      '<div class="step-progress-head" data-toggle-steps="1">' +
        '<span class="step-progress-title">📋 ' + escHtml(lead) + '</span>' +
        '<span class="step-progress-count">' + prog.done + '/' + prog.total + ' (' + pct + '%) ▾</span>' +
      '</div>' +
      '<div class="step-progress-track"><div class="step-progress-fill" style="width:' + pct + '%"></div></div>' +
      '<div class="step-progress-list">' + rowsHtml + '</div>' +
    '</div>';
  }

  function summarizeToolsClient(tools, toolSummary) {
    var stepProgress = extractClientStepProgress(tools, toolSummary);
    if (toolSummary && typeof toolSummary.count === 'number') {
      return {
        count: toolSummary.count,
        runningName: String(toolSummary.runningName || ''),
        permBlocked: Boolean(toolSummary.permBlocked),
        stepProgress: stepProgress
      };
    }
    if (!tools || !tools.length) return { count: 0, runningName: '', permBlocked: false, stepProgress: stepProgress };
    var runningName = '';
    var permBlocked = false;
    for (var j = 0; j < tools.length; j++) {
      var t = tools[j];
      if (!t) continue;
      var st = String(t.state || '').toUpperCase();
      if (st && st !== 'DONE' && st !== 'INTERRUPTED' && st !== 'CANCELED' && !t.error) {
        runningName = t.name || '';
      }
      if (!permBlocked && t.error) {
        var errStr = typeof t.error === 'string' ? t.error : JSON.stringify(t.error);
        if (errStr && errStr.indexOf('permission check failed') >= 0) permBlocked = true;
      }
    }
    return { count: tools.length, runningName: runningName, permBlocked: permBlocked, stepProgress: stepProgress };
  }


  function extractFirstMeaningfulLine(rawText) {
    var lines = String(rawText || '').replace(/\r/g, '').split('\n');
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i].trim().replace(/^[#>*`\-\s]+/, '').replace(/\*\*/g, '').replace(/`/g, '').trim();
      if (ln) return ln;
    }
    return '';
  }

  function extractTicketSummaryLine(rawText) {
    var text = String(rawText || '').replace(/\r/g, '');
    var idMatch = /(?:工单编号|工单号)\*{0,2}[：:\s]*`?([A-Za-z0-9_-]+)`?/.exec(text);
    var titleMatch = /(?:^|\n)\s*[-*•]?\s*\*{0,2}标题\*{0,2}[：:\s]+([^\n]+)/.exec(text);
    var ticketId = idMatch ? idMatch[1].trim() : '';
    var titleText = titleMatch ? titleMatch[1].replace(/\*\*/g, '').replace(/`/g, '').trim() : '';
    if (ticketId && titleText) return '📋 ' + ticketId + ' · ' + titleText;
    if (titleText) return '📋 ' + titleText;
    if (ticketId) {
      var firstLn = extractFirstMeaningfulLine(text);
      return '📋 ' + ticketId + (firstLn ? (' · ' + firstLn) : '');
    }
    var fallback = extractFirstMeaningfulLine(text);
    return fallback ? ('📋 ' + fallback) : '📋 工单派发消息';
  }

  function analyzeMessageFoldMeta(m, isLiveRunning) {
    var text = String((m && m.text) || '');
    var errText = String((m && m.error) || '');
    var normalized = text.replace(/\r/g, '');
    var lineCount = normalized ? normalized.split('\n').length : 0;
    var charCount = normalized.length;
    if (m && m.role === 'user') {
      var head = normalized.slice(0, 180);
      var isTicketLike = Boolean(
        /^\s*【(?:跨\s*Agent\s*工单派发|有界自治|按身份找回记忆|自动续跑|系统通知|项目级|验收|波浪式)/.test(head) ||
        (/工单编号|工单号/.test(head) && /标题/.test(normalized.slice(0, 400)))
      );
      if (isTicketLike) {
        var canFoldTicket = lineCount >= 2 || charCount > 60;
        return {
          isTicketLike: true,
          foldable: true,
          defaultFolded: canFoldTicket,
          summaryLine: extractTicketSummaryLine(normalized)
        };
      }
      return {
        isTicketLike: false,
        foldable: true,
        defaultFolded: false,
        summaryLine: extractFirstMeaningfulLine(normalized) || normalized.slice(0, 80) || '用户消息'
      };
    }
    if (m && m.role === 'system') {
      return {
        isTicketLike: false,
        foldable: Boolean(text || errText),
        defaultFolded: false,
        summaryLine: extractFirstMeaningfulLine(normalized) || normalized.slice(0, 80) || '系统提示'
      };
    }
    if (m && m.role === 'assistant') {
      if (isLiveRunning) {
        return { isTicketLike: false, foldable: false, defaultFolded: false, summaryLine: '' };
      }
      var toolCount = (m.toolSummary && m.toolSummary.count)
        ? m.toolSummary.count
        : (Array.isArray(m.tools) ? m.tools.length : 0);
      var summary = '';
      if (normalized) {
        summary = extractFirstMeaningfulLine(normalized) || normalized.slice(0, 80);
      } else if (errText) {
        summary = '⚠️ ' + (extractFirstMeaningfulLine(errText) || errText.replace(/\s+/g, ' ').slice(0, 80));
      } else if (toolCount > 0) {
        summary = '🔧 已调用 ' + toolCount + ' 个工具';
      } else {
        summary = '（' + String(m.status || '空回复') + '）';
      }
      return {
        isTicketLike: false,
        foldable: true,
        defaultFolded: false,
        summaryLine: summary
      };
    }
    return { isTicketLike: false, foldable: false, defaultFolded: false, summaryLine: '' };
  }


  global.AgMarkdownUtils = {
    escHtml: escHtml,
    formatMsgTime: formatMsgTime,
    renderMd: renderMd,
    formatInline: formatInline,
    splitTableCells: splitTableCells,
    isTableSepLine: isTableSepLine,
    renderInlineBlock: renderInlineBlock,
    formatApproxTokens: formatApproxTokens,
    formatDurationSec: formatDurationSec,
    formatCompactTokens: formatCompactTokens,
    extractClientStepProgress: extractClientStepProgress,
    extractMarkdownChecklistProgress: extractMarkdownChecklistProgress,
    renderStepProgressHtml: renderStepProgressHtml,
    summarizeToolsClient: summarizeToolsClient,
    extractFirstMeaningfulLine: extractFirstMeaningfulLine,
    extractTicketSummaryLine: extractTicketSummaryLine,
    analyzeMessageFoldMeta: analyzeMessageFoldMeta
  };
})(window);
