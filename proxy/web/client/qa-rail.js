(function(global) {
  'use strict';

  function createQaRailController(deps) {
    var state = deps.state;
    var api = deps.api;
    var showToast = deps.showToast;
    var formatMsgTime = deps.formatMsgTime;
    var isAtWindowTail = deps.isAtWindowTail;
    var findMsgElementById = deps.findMsgElementById;
    var renderChat = deps.renderChat;
    var syncWindowMetaFromPayload = deps.syncWindowMetaFromPayload;
    var updateHeader = deps.updateHeader;
    var updateJumpBtn = deps.updateJumpBtn;
    var elChat = deps.elChat;
    var elChatStage = deps.elChatStage;
    var elChatStream = deps.elChatStream;
    var elQaRail = deps.elQaRail;
    var elQaPreviewCard = deps.elQaPreviewCard;
    var elQaPreviewMeta = deps.elQaPreviewMeta;
    var elQaPreviewQ = deps.elQaPreviewQ;
    var elQaPreviewA = deps.elQaPreviewA;
    var elQaPreviewHint = deps.elQaPreviewHint;

  function hideQaPreview() {
    state.outline.hoverIdx = -1;
    if (elQaPreviewCard) {
      elQaPreviewCard.className = 'qa-preview';
      elQaPreviewCard.setAttribute('aria-hidden', 'true');
    }
    if (elQaRail) {
      var prev = elQaRail.querySelectorAll('.qa-tick-hit.hover');
      for (var i = 0; i < prev.length; i++) {
        prev[i].className = prev[i].className.replace(/\s*\bhover\b/g, '');
      }
    }
  }

  function clearQaOutline() {
    state.outline.turns = [];
    state.outline.railSlots = [];
    state.outline.turnByMsgId = {};
    state.outline.totalTurns = 0;
    state.outline.activeIdx = -1;
    hideQaPreview();
    if (elQaRail) {
      elQaRail.innerHTML = '';
      elQaRail.className = 'qa-rail';
    }
  }

  function scrollTickIntoRailView(railEl, tickEl) {
    if (!railEl || !tickEl) return;
    if (railEl.scrollHeight <= railEl.clientHeight + 2) return;
    var top = tickEl.offsetTop;
    var h = tickEl.offsetHeight || 10;
    var viewTop = railEl.scrollTop;
    var viewBottom = viewTop + railEl.clientHeight;
    var pad = 20;
    if (top < viewTop + pad || (top + h) > viewBottom - pad) {
      railEl.scrollTop = Math.max(0, Math.round(top - railEl.clientHeight / 2 + h / 2));
    }
  }

  function buildQaRailSlots(turns) {
    var list = turns || [];
    var slots = [];
    if (!list.length) return slots;
    var stageH = (elChatStage && elChatStage.clientHeight) ? elChatStage.clientHeight : (window.innerHeight - 160);
    var availH = Math.max(200, stageH - 28);
    var maxSlots = Math.max(20, Math.floor(availH / 6.5));
    if (list.length <= maxSlots) {
      for (var i = 0; i < list.length; i++) {
        slots.push({ turnStart: i, turnEnd: i, jumpTurn: i });
      }
      return slots;
    }
    for (var s = 0; s < maxSlots; s++) {
      var ts = Math.floor((s * list.length) / maxSlots);
      var te = Math.max(ts, Math.floor(((s + 1) * list.length) / maxSlots) - 1);
      var jt = (s === maxSlots - 1) ? (list.length - 1) : ts;
      slots.push({ turnStart: ts, turnEnd: te, jumpTurn: jt });
    }
    return slots;
  }

  function resolveTurnToSlotIdx(turnIdx) {
    var slots = state.outline.railSlots || [];
    if (!slots.length) return -1;
    for (var i = 0; i < slots.length; i++) {
      if (turnIdx >= slots[i].turnStart && turnIdx <= slots[i].turnEnd) return i;
    }
    return turnIdx <= 0 ? 0 : (slots.length - 1);
  }

  function applyActiveQaTickDom(slotIdx) {
    state.outline.activeIdx = slotIdx;
    if (!elQaRail) return;
    var ticks = elQaRail.querySelectorAll('.qa-tick-hit');
    for (var k = 0; k < ticks.length; k++) {
      var isAct = k === slotIdx;
      var c = ticks[k].className.replace(/\s*\bactive\b/g, '');
      ticks[k].className = isAct ? (c + ' active') : c;
    }
  }

  function renderQaRail() {
    if (!elQaRail) return;
    var turns = state.outline.turns || [];
    if (!turns.length || !state.activeSession) {
      clearQaOutline();
      return;
    }
    var slots = buildQaRailSlots(turns);
    state.outline.railSlots = slots;
    var dense = slots.length > 44;
    var html = '';
    for (var i = 0; i < slots.length; i++) {
      var sl = slots[i];
      var cls = 'qa-tick-hit' + (i === state.outline.activeIdx ? ' active' : '');
      var label = sl.turnEnd > sl.turnStart
        ? ('第 ' + (sl.turnStart + 1) + '-' + (sl.turnEnd + 1) + ' 轮问答')
        : ('第 ' + (sl.turnStart + 1) + ' 轮问答');
      html += '<div class="' + cls + '" data-qa-idx="' + i + '" role="button" aria-label="' + label + '"><span class="qa-tick-bar"></span></div>';
    }
    elQaRail.innerHTML = html;
    elQaRail.className = dense ? 'qa-rail show dense' : 'qa-rail show';
    updateActiveQaTick(true);
  }

  function updateActiveQaTick(forceDom) {
    if (!elQaRail || !state.outline.turns || !state.outline.turns.length) return;
    var turns = state.outline.turns;
    var nodes = elChatStream.querySelectorAll('.msg[data-idx]');
    if (!nodes.length) return;
    var activeTurn = 0;
    var distBottom = elChat.scrollHeight - elChat.scrollTop - elChat.clientHeight;
    if (elChat.scrollTop <= 8 && state.win.windowStart === 0) {
      activeTurn = 0;
    } else if (distBottom <= 8 && isAtWindowTail()) {
      activeTurn = turns.length - 1;
    } else {
      var chatRect = elChat.getBoundingClientRect();
      var anchorTop = chatRect.top + Math.min(130, Math.max(44, chatRect.height * 0.28));
      var visibleEl = null;
      for (var i = 0; i < nodes.length; i++) {
        var r = nodes[i].getBoundingClientRect();
        if (r.top <= anchorTop && r.bottom > anchorTop) {
          visibleEl = nodes[i];
          break;
        }
        if (r.top <= anchorTop) {
          visibleEl = nodes[i];
        } else if (!visibleEl && r.bottom > chatRect.top) {
          visibleEl = nodes[i];
          break;
        }
      }
      if (!visibleEl) visibleEl = nodes[nodes.length - 1];
      var mid = visibleEl ? (visibleEl.getAttribute('data-mid') || '') : '';
      var byId = state.outline.turnByMsgId || {};
      if (mid && typeof byId[mid] === 'number') {
        activeTurn = byId[mid];
      } else {
        var visibleIdx = visibleEl ? parseInt(visibleEl.getAttribute('data-idx'), 10) : -1;
        if (!isNaN(visibleIdx) && visibleIdx >= 0) {
          for (var ti = 0; ti < turns.length; ti++) {
            if (turns[ti].msgIndex <= visibleIdx) activeTurn = ti;
            else break;
          }
        }
      }
    }
    var activeSlot = resolveTurnToSlotIdx(activeTurn);
    if (!forceDom && activeSlot === state.outline.activeIdx) return;
    applyActiveQaTickDom(activeSlot);
  }

  function showQaPreview(slotIdx, isTouch) {
    if (!elQaRail || !elQaPreviewCard || !elChatStage) return;
    var turns = state.outline.turns || [];
    var slots = state.outline.railSlots || [];
    if (slotIdx < 0 || slotIdx >= slots.length) return;
    var sl = slots[slotIdx];
    var item = turns[sl.jumpTurn];
    if (!item) return;
    state.outline.hoverIdx = slotIdx;

    var ticks = elQaRail.querySelectorAll('.qa-tick-hit');
    var targetTick = null;
    for (var i = 0; i < ticks.length; i++) {
      var isH = i === slotIdx;
      var c = ticks[i].className.replace(/\s*\bhover\b/g, '');
      ticks[i].className = isH ? (c + ' hover') : c;
      if (isH) targetTick = ticks[i];
    }

    var timeStr = formatMsgTime(item.ts);
    var rangeLabel = sl.turnEnd > sl.turnStart
      ? ('#' + (sl.turnStart + 1) + '-' + (sl.turnEnd + 1) + ' / ' + turns.length)
      : ('#' + item.turn + ' / ' + turns.length);
    elQaPreviewMeta.textContent = rangeLabel + (timeStr ? (' · ' + timeStr) : '');
    elQaPreviewHint.textContent = isTouch ? '松手跳转' : '点击跳转';
    elQaPreviewQ.textContent = item.q || '（空白提问）';
    elQaPreviewA.textContent = item.a || '（等待回复或无文本摘要）';
    elQaPreviewA.style.display = item.a ? '' : 'none';

    var stageRect = elChatStage.getBoundingClientRect();
    var centerY = stageRect.height / 2;
    if (targetTick) {
      var tr = targetTick.getBoundingClientRect();
      centerY = (tr.top + tr.height / 2) - stageRect.top;
    }
    var minPad = 68;
    var clampedY = Math.max(minPad, Math.min(Math.max(minPad, stageRect.height - minPad), centerY));
    elQaPreviewCard.style.top = Math.round(clampedY) + 'px';
    elQaPreviewCard.className = 'qa-preview show';
    elQaPreviewCard.setAttribute('aria-hidden', 'false');
  }

  function flashQaTargetMessage(mid, instant) {
    var el = findMsgElementById(mid);
    if (!el) return;
    state.win.lastSlideAt = Date.now() + 450;
    if (typeof el.scrollIntoView === 'function') {
      try {
        el.scrollIntoView({ behavior: instant ? 'auto' : 'smooth', block: 'start' });
      } catch (e) {
        el.scrollIntoView(true);
      }
    }
    var prev = elChatStream.querySelectorAll('.msg.search-focus');
    for (var i = 0; i < prev.length; i++) {
      prev[i].className = prev[i].className.replace(/\s*\bsearch-focus\b/g, '');
    }
    if (el.className.indexOf('search-focus') < 0) {
      el.className += ' search-focus';
    }
    if (state.outline.focusTimer) clearTimeout(state.outline.focusTimer);
    state.outline.focusTimer = setTimeout(function() {
      state.outline.focusTimer = null;
      if (el && el.className) {
        el.className = el.className.replace(/\s*\bsearch-focus\b/g, '');
      }
    }, 1800);
    updateJumpBtn();
    updateActiveQaTick();
  }

  function jumpToQaTurn(slotIdx) {
    var turns = state.outline.turns || [];
    var slots = state.outline.railSlots || [];
    if (slotIdx < 0 || slotIdx >= slots.length || !state.activeId || !state.activeSession) return;
    var sl = slots[slotIdx];
    var item = turns[sl.jumpTurn];
    if (!item) return;
    hideQaPreview();
    applyActiveQaTickDom(slotIdx);

    if (findMsgElementById(item.msgId)) {
      flashQaTargetMessage(item.msgId, false);
      return;
    }

    state.win.loading = true;
    state.win.lastSlideAt = Date.now() + 600;
    api('GET', '/ag/api/sessions/' + encodeURIComponent(state.activeId) + '/messages?around=' + item.msgIndex + '&limit=' + state.win.windowSize + '&compactTools=1')
      .then(function(d) {
        state.win.loading = false;
        if (!state.activeSession || !d || !Array.isArray(d.messages)) return;
        state.activeSession.messages = d.messages;
        syncWindowMetaFromPayload(d);
        state.win.lastSlideAt = Date.now() + 600;
        renderChat(false);
        flashQaTargetMessage(item.msgId, true);
      })
      .catch(function(err) {
        state.win.loading = false;
        showToast('跳转失败：' + err.message);
      });
  }

  function applyOutlineData(d) {
    var turns = (d && Array.isArray(d.turns)) ? d.turns : [];
    state.outline.turns = turns;
    state.outline.totalTurns = (d && typeof d.totalTurns === 'number') ? d.totalTurns : turns.length;
    var byId = {};
    for (var i = 0; i < turns.length; i++) {
      if (turns[i].msgId) byId[turns[i].msgId] = i;
      if (turns[i].answerMsgId) byId[turns[i].answerMsgId] = i;
    }
    state.outline.turnByMsgId = byId;
    // 200 条上限滚动淘汰旧消息后，实时校正前端窗口偏移与 DOM data-idx，彻底消除索引漂移
    if (d && typeof d.totalMessages === 'number' && d.totalMessages > 0 && state.activeSession && isAtWindowTail() && state.win.totalMessages !== d.totalMessages) {
      var curLen = Array.isArray(state.activeSession.messages) ? state.activeSession.messages.length : 0;
      state.win.totalMessages = d.totalMessages;
      state.win.windowEnd = d.totalMessages;
      state.win.windowStart = Math.max(0, d.totalMessages - curLen);
      var domMsgs = elChatStream ? elChatStream.querySelectorAll('.msg[data-idx]') : [];
      if (domMsgs.length === curLen) {
        for (var di = 0; di < domMsgs.length; di++) {
          domMsgs[di].setAttribute('data-idx', String(state.win.windowStart + di));
        }
      }
    }
    if (d && d.contextStats && state.activeSession) {
      state.activeSession.contextStats = d.contextStats;
      updateHeader();
    }
    state.outline.activeIdx = -1;
    renderQaRail();
  }

  function loadSessionOutline(sid) {
    var targetSid = sid || state.activeId;
    if (!targetSid) {
      clearQaOutline();
      return;
    }
    var seq = ++state.outline.reqSeq;
    api('GET', '/ag/api/sessions/' + encodeURIComponent(targetSid) + '/outline')
      .then(function(d) {
        if (seq !== state.outline.reqSeq || targetSid !== state.activeId) return;
        applyOutlineData(d);
        if (state.sessionCache[targetSid]) state.sessionCache[targetSid].outline = d;
      })
      .catch(function() {});
  }

  function resolveQaIndexFromClientY(clientY) {
    if (!elQaRail || !state.outline.turns || !state.outline.turns.length) return -1;
    var ticks = elQaRail.querySelectorAll('.qa-tick-hit');
    if (!ticks.length) return -1;
    var bestIdx = 0;
    var bestDist = 1e9;
    for (var i = 0; i < ticks.length; i++) {
      var r = ticks[i].getBoundingClientRect();
      var mid = (r.top + r.bottom) / 2;
      var dist = Math.abs(clientY - mid);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    return bestIdx;
  }


    return {
      hideQaPreview: hideQaPreview,
      clearQaOutline: clearQaOutline,
      scrollTickIntoRailView: scrollTickIntoRailView,
      renderQaRail: renderQaRail,
      updateActiveQaTick: updateActiveQaTick,
      showQaPreview: showQaPreview,
      jumpToQaTurn: jumpToQaTurn,
      applyOutlineData: applyOutlineData,
      loadSessionOutline: loadSessionOutline,
      resolveQaIndexFromClientY: resolveQaIndexFromClientY
    };
  }

  global.AgQaRail = { create: createQaRailController };
})(window);
