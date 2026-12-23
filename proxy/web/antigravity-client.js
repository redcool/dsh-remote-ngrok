(function(){
  var state = {
    status: null,
    projects: [],
    workspaces: [],
    defaultWorkspaceId: '',
    drawerTab: 'projects',
    quickScope: 'default',
    drawerCollapsed: false,
    showInternalConvs: false,
    openMenuWsId: '',
    wsExpanded: {},
    wsShowAll: {},
    models: [],
    modelsByEngine: {},
    harnesses: [],
    harnessGroups: [],
    extGroupExpanded: {},
    extProjExpanded: {},
    defaultHarness: 'agy',
    experimentMode: false,
    experimentLabel: '',
    sessions: [],
    desktopConversations: [],
    cliConversations: [],
    busTickets: [],
    busRoles: [],
    busFilter: 'OPEN',
    drawerQuery: '',
    activeId: null,
    activeSession: null,
    renderedSessionId: '',
    switchingLock: false,
    suppressScrollSaveUntil: 0,
    sessionCache: {},
    sessionCacheOrder: [],
    switchSeq: 0,
    es: null,
    sseConnected: false,
    wsBrowseCurrent: '',
    wsBrowseParent: '',
    wsNameTouched: false,
    wsIdTouched: false,
    files: {
      scopeType: 'session',
      scopeId: '',
      scopeLabel: '',
      loadedWorkspaceKey: '',
      roots: [],
      rootIndex: 0,
      showHidden: false,
      expanded: {},
      cache: {},
      selectedDir: '',
      openedFrom: 'tree',
      currentFile: null,
      editMode: false,
      mdPreview: false,
      readerMode: false,
      csvTableMode: true,
      readerFontSize: 15.5,
      dirty: false,
      highlightLine: 0,
      selectedParaIdx: -1,
      editingParaIdx: -1,
      paraBlocks: [],
      railTicks: [],
      railActiveIdx: -1,
      railHoverIdx: -1,
      railTouchActive: false,
      railFlashTimer: null,
      scrollSaveTimer: null,
      scrollProgressPct: 0,
      lastSavedScrollTop: 0,
      searchOpen: false,
      searchQuery: '',
      searchMatches: [],
      searchCurIdx: -1,
      searchTimer: null
    },
    attachments: [],
    queueEditId: '',
    queueExpanded: {},
    queueRenderSig: '',
    roleTracker: {},
    unreadRoles: {},
    unreadConvs: {},
    warnConvs: {},
    warnAckTs: {},
    readAckTs: {},
    readBaselineTs: 0,
    msgFoldOverrides: {},
    openMenuSessKey: '',
    sessMenuMap: {},
    nextAlertQueue: [],
    inputHistory: [],
    inputHistIdx: -1,
    inputHistStash: '',
    wsOrder: [],
    sessOrder: {},
    studios: [],
    subprojExpanded: {},
    coreCollapsed: {},
    roleRecoveryMap: {},
    roleRecoveryBySess: {},
    roleRecoveryByConv: {},
    importModalMode: 'studio',
    deltaFlush: {
      timer: null,
      msgId: '',
      globalIdx: -1
    },
    win: {
      windowSize: 30,
      maxRendered: 45,
      step: 15,
      windowStart: 0,
      windowEnd: 0,
      totalMessages: 0,
      loading: false,
      hasUnreadBelow: false,
      lastSlideAt: 0
    },
    search: {
      open: false,
      query: '',
      includeTools: false,
      matches: [],
      activeIdx: -1,
      focusMsgId: '',
      listOpen: false,
      timer: null,
      reqSeq: 0
    },
    outline: {
      turns: [],
      railSlots: [],
      turnByMsgId: {},
      totalTurns: 0,
      activeIdx: -1,
      hoverIdx: -1,
      reqSeq: 0,
      focusTimer: null,
      touchActive: false
    }
  };

  var elChatStage = document.getElementById('chatStage');
  var elChat = document.getElementById('chat');
  var elChatStream = document.getElementById('chatStream');
  var elQaRail = document.getElementById('qaRail');
  var elQaPreviewCard = document.getElementById('qaPreviewCard');
  var elQaPreviewMeta = document.getElementById('qaPreviewMeta');
  var elQaPreviewHint = document.getElementById('qaPreviewHint');
  var elQaPreviewQ = document.getElementById('qaPreviewQ');
  var elQaPreviewA = document.getElementById('qaPreviewA');
  var elBtnJumpBottom = document.getElementById('btnJumpBottom');
  var elInput = document.getElementById('input');
  var elBtnSend = document.getElementById('btnSend');
  var elBtnStopTurn = document.getElementById('btnStopTurn');
  var elPendingQueueBar = document.getElementById('pendingQueueBar');
  var elBtnUploadImg = document.getElementById('btnUploadImg');
  var elFileImgInput = document.getElementById('fileImgInput');
  var elComposerAttachBar = document.getElementById('composerAttachBar');
  var elHdrTitle = document.getElementById('hdrTitle');
  var elHdrSub = document.getElementById('hdrSub');
  var elHdrDot = document.getElementById('hdrDot');
  var elDrawer = document.getElementById('drawer');
  var elBtnCollapseDrawer = document.getElementById('btnCollapseDrawer');
  var elDrawerResizer = document.getElementById('drawerResizer');
  var elWsMenuPop = document.getElementById('wsMenuPop');
  var elDrawerSearch = document.getElementById('drawerSearch');
  var elMask = document.getElementById('mask');
  var elSettings = document.getElementById('settingsBar');
  var elRngChatWidth = document.getElementById('rngChatWidth');
  var elValChatWidth = document.getElementById('valChatWidth');
  var elBtnChatSearch = document.getElementById('btnChatSearch');
  var elBtnNextAlert = document.getElementById('btnNextAlert');
  var elChatSearchBar = document.getElementById('chatSearchBar');
  var elChatSearchInput = document.getElementById('chatSearchInput');
  var elChkSearchTools = document.getElementById('chkSearchTools');
  var elChatSearchCount = document.getElementById('chatSearchCount');
  var elBtnSearchPrev = document.getElementById('btnSearchPrev');
  var elBtnSearchNext = document.getElementById('btnSearchNext');
  var elBtnSearchList = document.getElementById('btnSearchList');
  var elBtnSearchClose = document.getElementById('btnSearchClose');
  var elChatSearchResults = document.getElementById('chatSearchResults');
  var elConnBanner = document.getElementById('connBanner');
  var elConnBannerText = document.getElementById('connBannerText');
  var elSyncBanner = document.getElementById('syncBanner');
  var elAdBanner = document.getElementById('adBanner');
  var elAdBannerText = document.getElementById('adBannerText');
  var elBtnAdBannerStop = document.getElementById('btnAdBannerStop');
  var elBtnAdBannerDismiss = document.getElementById('btnAdBannerDismiss');
  var connState = { offline: false, hideTimer: null, probeTimer: null, offlineTimer: null };
  var lastAdDismissKey = '';
  var elBtnSyncDesktop = document.getElementById('btnSyncDesktop');
  var elBtnHandoff = document.getElementById('btnHandoff');
  var elBtnFiles = document.getElementById('btnFiles');
  var elFilesMask = document.getElementById('filesMask');
  var elFilesModalTitle = document.getElementById('filesModalTitle');
  var elFilesResizer = document.getElementById('filesResizer');
  var elFilesRootSel = document.getElementById('filesRootSel');
  var elChkShowHidden = document.getElementById('chkShowHidden');
  var elFileTreeView = document.getElementById('fileTreeView');
  var elFileEditorView = document.getElementById('fileEditorView');
  var elFileCurPath = document.getElementById('fileCurPath');
  var elFileCurMeta = document.getElementById('fileCurMeta');
  var elFileStage = document.getElementById('fileStage');
  var elFileBody = document.getElementById('fileBody');
  var elFileRail = document.getElementById('fileRail');
  var elFilePreviewCard = document.getElementById('filePreviewCard');
  var elBtnFileSearch = document.getElementById('btnFileSearch');
  var elBtnFileTts = null;
  var elFileTtsBar = null;
  var elFileFontCtrl = document.getElementById('fileFontCtrl');
  var elFileFontVal = document.getElementById('fileFontVal');
  var elBtnFileFontDec = document.getElementById('btnFileFontDec');
  var elBtnFileFontInc = document.getElementById('btnFileFontInc');
  var elBtnFileMore = document.getElementById('btnFileMore');
  var elFileMorePop = document.getElementById('fileMorePop');
  var elBtnCloseFilesReading = document.getElementById('btnCloseFilesReading');
  var elBtnFileEditToggle = document.getElementById('btnFileEditToggle');
  var elBtnFileMdToggle = document.getElementById('btnFileMdToggle');
  var elBtnFileSave = document.getElementById('btnFileSave');
  var elFileSearchBar = null;
  var elFileSearchInput = null;
  var elFileSearchCount = null;
  var elBtnFileSearchPrev = null;
  var elBtnFileSearchNext = null;
  var elBtnFileSearchClose = null;
  var elImportStudioModalMask = document.getElementById('importStudioModalMask');
  var elImportBrowsePath = document.getElementById('importBrowsePath');
  var elImportDirList = document.getElementById('importDirList');
  var elImportStudioCwdInput = document.getElementById('importStudioCwdInput');
  var elBtnSubmitImportStudio = document.getElementById('btnSubmitImportStudio');
  var elBtnBus = document.getElementById('btnBus');
  var elBusBadge = document.getElementById('busBadge');
  var elBusMask = document.getElementById('busMask');
  var elBusForm = document.getElementById('busForm');
  var elBusTo = document.getElementById('busTo');
  var elBusPriority = document.getElementById('busPriority');
  var elBusTitle = document.getElementById('busTitle');
  var elBusDetail = document.getElementById('busDetail');
  var elBusTabs = document.getElementById('busTabs');
  var elBusTicketList = document.getElementById('busTicketList');
  var elHandoffMask = document.getElementById('handoffMask');
  var elHandoffFileInfo = document.getElementById('handoffFileInfo');
  var elHandoffNote = document.getElementById('handoffNote');
  var elHandoffPromptInput = document.getElementById('handoffPromptInput');
  var elHandoffDocPreview = document.getElementById('handoffDocPreview');
  var elSelModel = document.getElementById('selModel');
  var elSelMode = document.getElementById('selMode');
  var elBtnHarnessPicker = document.getElementById('btnHarnessPicker');
  var elBtnModelPicker = document.getElementById('btnModelPicker');
  var elBtnModeToggle = document.getElementById('btnModeToggle');
  var elTabProjects = document.getElementById('tabProjects');
  var elTabStudio = document.getElementById('tabStudio');
  var elTabQuick = document.getElementById('tabQuick');
  var elPaneProjects = document.getElementById('paneProjects');
  var elPaneStudio = document.getElementById('paneStudio');
  var elPaneQuick = document.getElementById('paneQuick');
  var elWsTree = document.getElementById('wsTree');
  var elStudioTree = document.getElementById('studioTree');
  var elBtnQuickDefault = document.getElementById('btnQuickDefault');
  var elBtnQuickAll = document.getElementById('btnQuickAll');
  var elRoleQuickList = document.getElementById('roleQuickList');
  var elCntRoles = document.getElementById('cntRoles');
  var elCntProj = document.getElementById('cntProj');
  var elCntStudios = document.getElementById('cntStudios');
  var elImportModalTitle = document.getElementById('importModalTitle');
  var elImportModalDesc = document.getElementById('importModalDesc');
  var elToast = document.getElementById('toast');
  var toastTimer = null;

  function showToast(msg, ms) {
    elToast.textContent = String(msg || '');
    elToast.className = 'toast show';
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function(){ elToast.className = 'toast'; }, ms || 2800);
  }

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

  function copyText(text, okMsg) {
    var val = String(text || '');
    if (!val) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(val).then(function() {
        showToast(okMsg || '已复制');
      }).catch(function() {
        fallbackCopy(val, okMsg);
      });
    } else {
      fallbackCopy(val, okMsg);
    }
  }

  function fallbackCopy(val, okMsg) {
    var ta = document.createElement('textarea');
    ta.value = val;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    try { document.execCommand('copy'); showToast(okMsg || '已复制'); } catch (e) { showToast('复制失败，请手动选中复制'); }
    document.body.removeChild(ta);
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

  function api(method, url, body) {
    var opts = {
      method: method,
      credentials: 'same-origin',
      headers: { 'ngrok-skip-browser-warning': '1' }
    };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return fetch(url, opts).then(function(r) {
      if (r.status === 401) {
        location.reload();
        throw new Error('需要重新登录');
      }
      var ct = (r.headers && r.headers.get && r.headers.get('content-type')) || '';
      if (ct && ct.indexOf('application/json') < 0 && ct.indexOf('+json') < 0) {
        throw new Error('网关返回非 JSON 响应（可能是 ngrok 拦截页或重连中）');
      }
      return r.json().then(function(data) {
        if (!r.ok) throw new Error((data && data.error) || ('HTTP ' + r.status));
        return data;
      });
    });
  }

  function openDrawer(open) {
    if (window.innerWidth >= 960) return;
    elDrawer.className = open ? 'drawer open' : 'drawer';
    elMask.className = open ? 'mask open' : 'mask';
    if (open) refreshLists();
  }

  function updateComposerButtons() {
    var s = state.activeSession;
    var isRunning = Boolean(s && s.status === 'running');
    if (isRunning) {
      elBtnSend.textContent = '排队';
      elBtnSend.className = 'btn primary send-btn';
      elBtnSend.title = '加入待接收列表（Agent 空闲后自动发送）';
      if (elBtnStopTurn) elBtnStopTurn.style.display = 'inline-flex';
    } else {
      elBtnSend.textContent = '发送';
      elBtnSend.className = 'btn primary send-btn';
      elBtnSend.title = '发送消息';
      if (elBtnStopTurn) elBtnStopTurn.style.display = 'none';
    }
    renderPendingQueue();
  }

  function renderPendingQueue(force) {
    if (!elPendingQueueBar) return;
    var s = state.activeSession;
    var q = (s && Array.isArray(s.pendingQueue)) ? s.pendingQueue : [];
    var isRunning = Boolean(s && s.status === 'running');
    var paused = Boolean(s && s.queuePaused);
    if (!q.length) {
      state.queueEditId = '';
      state.queueRenderSig = '';
      elPendingQueueBar.className = 'pending-queue-bar';
      elPendingQueueBar.innerHTML = '';
      return;
    }
    // 校验当前正在编辑的条目是否仍存在
    if (state.queueEditId) {
      var stillThere = false;
      for (var ci = 0; ci < q.length; ci++) {
        if (q[ci] && q[ci].id === state.queueEditId) { stillThere = true; break; }
      }
      if (!stillThere) state.queueEditId = '';
    }
    var sigParts = [s ? s.id : '', isRunning ? '1' : '0', paused ? '1' : '0', state.queueEditId];
    for (var si = 0; si < q.length; si++) {
      var qi = q[si];
      sigParts.push(qi.id + ':' + (qi.updatedAt || 0) + ':' + (qi.editing ? '1' : '0') + ':' + (state.queueExpanded[qi.id] ? '1' : '0'));
    }
    var nextSig = sigParts.join('|');
    if (!force && nextSig === state.queueRenderSig) return;
    state.queueRenderSig = nextSig;

    var headRight = (!isRunning && paused)
      ? '<span class="pq-paused-tag">⏸ 已暂停 · 可修改或点「立即发」</span>'
      : (isRunning ? '<span>空闲后自动按序发送</span>' : '<span>点右侧「立即发」开始执行</span>');
    var html = '<div class="pq-head"><strong>⏳ 待接收请求 (' + q.length + ')</strong>' + headRight + '</div><div class="pq-list">';
    for (var i = 0; i < q.length; i++) {
      var item = q[i];
      var isEditing = state.queueEditId === item.id;
      if (isEditing) {
        html += '<div class="pq-item editing" data-pq-id="' + escHtml(item.id) + '">'
          + '<textarea class="pq-edit-ta" data-pq-edit-ta="' + escHtml(item.id) + '">' + escHtml(item.content || '') + '</textarea>'
          + '<div class="pq-edit-bar"><span class="pq-edit-hint">🔒 编辑中，暂不会自动发送</span>'
          + '<div class="pq-acts">'
          + '<button class="pq-btn" type="button" data-pq-cancel="' + escHtml(item.id) + '">取消</button>'
          + '<button class="pq-btn send-now" type="button" data-pq-save="' + escHtml(item.id) + '">保存</button>'
          + '</div></div></div>';
      } else {
        var expanded = Boolean(state.queueExpanded[item.id]);
        var previewText = expanded ? String(item.content || '') : String(item.content || '').replace(/\s+/g, ' ');
        var actCls = isRunning ? 'pq-btn interrupt' : 'pq-btn send-now';
        var actLbl = isRunning ? '插话' : '立即发';
        var actTip = isRunning ? '停止当前回合并立即发送此请求' : '立即发送此请求';
        html += '<div class="pq-item" data-pq-id="' + escHtml(item.id) + '">'
          + '<span class="pq-idx">#' + (i + 1) + '</span>'
          + '<div class="pq-text' + (expanded ? ' expanded' : '') + '" data-pq-toggle="' + escHtml(item.id) + '" title="点击展开/收起全文">' + escHtml(previewText) + '</div>'
          + '<div class="pq-acts">'
          + '<button class="pq-btn" type="button" data-pq-edit="' + escHtml(item.id) + '" title="修改待发内容">修改</button>'
          + '<button class="' + actCls + '" type="button" data-pq-interrupt="' + escHtml(item.id) + '" title="' + actTip + '">' + actLbl + '</button>'
          + '<button class="pq-btn del" type="button" data-pq-del="' + escHtml(item.id) + '" title="移除该请求">✕</button>'
          + '</div></div>';
      }
    }
    html += '</div>';
    elPendingQueueBar.innerHTML = html;
    elPendingQueueBar.className = 'pending-queue-bar show';
  }

  function updateHeader() {
    var s = state.activeSession;
    if (!s) {
      elHdrTitle.textContent = 'Antigravity';
      var v = state.status && state.status.agyVersion ? ('agy ' + state.status.agyVersion) : '未选择会话';
      elHdrSub.textContent = v;
      elHdrDot.className = state.status && state.status.ok ? 'dot ok' : 'dot err';
      updateComposerButtons();
      elSyncBanner.className = 'sync-banner';
      elBtnSyncDesktop.style.display = 'none';
      elBtnHandoff.style.display = 'none';
      return;
    }
    elHdrTitle.textContent = s.title || s.projectName || 'Antigravity';
    var parts = [];
    if (s.projectName) parts.push(s.projectName);
    if (s.engine === 'dsh') parts.push('🌊 DSH');
    else if (s.engine === 'codex') parts.push('⚡ Codex');
    else parts.push('✦ AGY');
    if (s.status === 'running') parts.push('执行中...');
    else if (s.processActive) parts.push('常驻就绪');
    else parts.push('待机');
    if (s.conversationId) parts.push(s.conversationId.slice(0, 8));
    if (s.mode) parts.push(s.mode);
    if (s.contextStats && s.contextStats.approxTokens >= 1000) {
      parts.push('~' + formatApproxTokens(s.contextStats.approxTokens));
    }
    if (!state.sseConnected) parts.push('重连中');
    elHdrSub.textContent = parts.join(' · ');

    if (s.status === 'running') elHdrDot.className = 'dot run';
    else if (s.status === 'error') elHdrDot.className = 'dot err';
    else if (s.processActive) elHdrDot.className = 'dot ok';
    else elHdrDot.className = 'dot';

    updateComposerButtons();

    elSelModel.value = s.model || '';
    elSelMode.value = s.mode || 'bypass';
    if (typeof updateComposerMetaBar === 'function') updateComposerMetaBar();
    if (typeof renderDshApprovalBar === 'function') renderDshApprovalBar();
    elBtnSyncDesktop.style.display = s.hasDesktopOrigin ? 'inline-flex' : 'none';
    elBtnHandoff.style.display = s.syncFile ? 'inline-flex' : 'none';
    elSyncBanner.className = (s.hasDesktopOrigin && s.desktopNewer) ? 'sync-banner show' : 'sync-banner';
  }

  function isAtWindowTail() {
    return state.win.windowEnd >= state.win.totalMessages;
  }

  function isNearBottom() {
    return isAtWindowTail() && (elChat.scrollHeight - elChat.scrollTop - elChat.clientHeight < 140);
  }

  function updateJumpBtn() {
    var distBottom = elChat.scrollHeight - elChat.scrollTop - elChat.clientHeight;
    if (isAtWindowTail() && distBottom <= 80) {
      state.win.hasUnreadBelow = false;
    }
    var far = !isAtWindowTail() || distBottom > 260 || (Boolean(state.win.hasUnreadBelow) && distBottom > 80);
    elBtnJumpBottom.textContent = state.win.hasUnreadBelow ? '↓ 有新消息 · 回到底部' : '↓ 回到底部';
    elBtnJumpBottom.className = far ? 'btn sm primary jump-bottom show' : 'btn sm primary jump-bottom';
  }

  function scrollToBottom(force) {
    if (force || isNearBottom()) {
      elChat.scrollTop = elChat.scrollHeight;
      state.win.hasUnreadBelow = false;
    }
    updateJumpBtn();
  }

  function applyChatWidthPct(rawPct, persist) {
    var pct = parseInt(rawPct, 10);
    if (!pct || pct < 60) pct = 85;
    if (pct > 100) pct = 100;
    document.documentElement.style.setProperty('--chat-width', pct + '%');
    if (elRngChatWidth) elRngChatWidth.value = String(pct);
    if (elValChatWidth) elValChatWidth.textContent = pct + '%';
    if (persist) {
      try { localStorage.setItem('ag_chat_width_pct', String(pct)); } catch (e) {}
    }
  }

  function initChatWidthSetting() {
    var saved = '85';
    try { saved = localStorage.getItem('ag_chat_width_pct') || '85'; } catch (e) {}
    applyChatWidthPct(saved, false);
  }

  function renderToolHtml(t) {
    var st = String(t.state || '').toUpperCase();
    var cls = t.error ? 'err' : (st === 'DONE' ? 'done' : '');
    var label = t.error ? '失败' : (st === 'DONE' ? '完成' : '执行中');
    var dur = typeof t.durationSeconds === 'number' ? (' · ' + t.durationSeconds.toFixed(1) + 's') : '';
    var bodyParts = [];
    if (t.parameters) bodyParts.push('参数:\n' + JSON.stringify(t.parameters, null, 2));
    if (t.output) bodyParts.push('输出:\n' + t.output);
    var errStr = t.error ? JSON.stringify(t.error, null, 2) : '';
    if (errStr) bodyParts.push('错误:\n' + errStr);
    var permHint = '';
    if (errStr && errStr.indexOf('permission check failed') >= 0 && state.activeSession && state.activeSession.mode !== 'bypass') {
      permHint = '<div class="perm-fix"><span>非沙箱命令在当前权限模式被拦截</span><button class="btn sm warn" type="button" data-switch-bypass="1">切到 bypass 全放行</button></div>';
    }
    var detailCls = t.error ? 'tool is-err' : 'tool';
    return '<details class="' + detailCls + '"><summary><span class="tool-name">⚙ ' + escHtml(t.name) + '</span><span class="tool-state ' + cls + '">' + escHtml(label + dur) + '</span></summary><div class="tool-body">' + escHtml(bodyParts.join('\n\n') || '(历史工具调用记录)') + '</div></details>' + permHint;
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

  function renderToolsGroupHtml(tools, msgStatus, msgId, toolSummary, msgText) {
    var info = summarizeToolsClient(tools, toolSummary);
    var isRunning = msgStatus === 'RUNNING';
    var prog = info.stepProgress || extractMarkdownChecklistProgress(msgText);
    var stepHtml = renderStepProgressHtml(prog, isRunning);
    if (!info.count) return stepHtml;
    var barCls = isRunning ? 'tool-status-bar running' : 'tool-status-bar';
    var titleTxt = isRunning
      ? (info.runningName
          ? ('正在调用工具（已执行 ' + info.count + ' 次 · ' + info.runningName + '）')
          : ('正在调用工具（已执行 ' + info.count + ' 次）'))
      : ('已调用 ' + info.count + ' 次工具');
    var badgeHtml = isRunning
      ? '<span class="tg-badge run">执行中</span>'
      : '<span class="tg-badge">已完成</span>';
    var permHint = '';
    if (info.permBlocked && state.activeSession && state.activeSession.mode !== 'bypass') {
      permHint = '<div class="perm-fix"><span>非沙箱命令在当前权限模式被拦截</span><button class="btn sm warn" type="button" data-switch-bypass="1">切到 bypass 全放行</button></div>';
    }
    return stepHtml + '<div class="' + barCls + '"><span class="tg-left"><span class="tg-title">⚙ ' + escHtml(titleTxt) + '</span></span><span class="tg-badges">' + badgeHtml + '</span></div>' + permHint;
  }

  function renderMsgHead(m) {
    var timeStr = formatMsgTime(m.ts);
    var originHtml = '';
    if (m.origin === 'app') originHtml = '<span class="origin-pill app">桌面端</span>';
    else if (m.origin === 'cli') originHtml = '<span class="origin-pill cli">远程/CLI</span>';
    if (!timeStr && !originHtml) return '';
    return '<div class="msg-head">' + originHtml + (timeStr ? ('<span>' + escHtml(timeStr) + '</span>') : '') + '</div>';
  }

  function loadSavedMsgFoldOverrides() {
    try {
      var raw = localStorage.getItem('ag_msg_fold_overrides');
      if (!raw) return {};
      var parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function saveMsgFoldOverrides() {
    try {
      var keys = Object.keys(state.msgFoldOverrides || {});
      if (keys.length > 240) {
        var trimmed = {};
        for (var i = keys.length - 200; i < keys.length; i++) {
          trimmed[keys[i]] = state.msgFoldOverrides[keys[i]];
        }
        state.msgFoldOverrides = trimmed;
      }
      localStorage.setItem('ag_msg_fold_overrides', JSON.stringify(state.msgFoldOverrides || {}));
    } catch (e) {}
  }

  function getMsgFoldKey(mid) {
    return (state.activeId || '') + ':' + String(mid || '');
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

  function isMessageFolded(mid, foldMeta) {
    if (!foldMeta || !foldMeta.foldable) return false;
    var key = getMsgFoldKey(mid);
    if (Object.prototype.hasOwnProperty.call(state.msgFoldOverrides, key)) {
      return Boolean(state.msgFoldOverrides[key]);
    }
    return Boolean(foldMeta.defaultFolded);
  }

  function setMessageFolded(mid, folded, keepInView) {
    if (!mid) return;
    var key = getMsgFoldKey(mid);
    state.msgFoldOverrides[key] = Boolean(folded);
    saveMsgFoldOverrides();
    var m = findMsg(mid);
    var existing = findMsgElementById(mid);
    if (!m || !existing || !existing.parentNode) return;
    var idxAttr = parseInt(existing.getAttribute('data-idx'), 10);
    var globalIdx = isNaN(idxAttr) ? 0 : idxAttr;
    var wrap = document.createElement('div');
    wrap.innerHTML = renderSingleMsgHtml(m, globalIdx);
    var nextEl = wrap.firstElementChild;
    if (!nextEl) return;
    existing.parentNode.replaceChild(nextEl, existing);
    if (state.search.open && state.search.query) applySearchHighlights(nextEl);
    if (folded && keepInView && elChat) {
      var chatRect = elChat.getBoundingClientRect();
      var msgRect = nextEl.getBoundingClientRect();
      if (msgRect.top < chatRect.top + 8) {
        elChat.scrollTop += (msgRect.top - chatRect.top - 12);
      }
    }
  }

  function renderSingleMsgHtml(m, globalIdx) {
    var mid = m.id || ('idx_' + globalIdx);
    var midAttr = ' data-mid="' + escHtml(mid) + '" data-idx="' + globalIdx + '"';
    if (m.role === 'user') {
      var uFoldMeta = analyzeMessageFoldMeta(m, false);
      var uFolded = isMessageFolded(mid, uFoldMeta);
      var uCls = 'msg user' + (uFoldMeta.isTicketLike ? ' is-ticket' : '') + (uFolded ? ' msg-folded' : '');
      var uBodyHtml = uFolded
        ? ('<div class="msg-fold-summary" data-toggle-fold="' + escHtml(mid) + '" title="点击展开全文"><span class="msg-fold-text">' + escHtml(uFoldMeta.summaryLine) + '</span></div>')
        : ('<div class="msg-user-body">' + escHtml(m.text) + '</div>');
      var uBtns = [];
      if (m.text) uBtns.push('<button class="msg-act-btn" type="button" data-copy-msg="' + escHtml(mid) + '">复制</button>');
      if (uFoldMeta.foldable) uBtns.push('<button class="msg-act-btn" type="button" data-toggle-fold="' + escHtml(mid) + '">' + (uFolded ? '展开' : '折叠') + '</button>');
      var uFooterHtml = uBtns.length ? ('<div class="msg-footer"><span class="msg-actions">' + uBtns.join('') + '</span></div>') : '';
      return '<div class="' + uCls + '"' + midAttr + '>' + renderMsgHead(m) + '<div class="bubble">' + uBodyHtml + uFooterHtml + '</div></div>';
    }
    if (m.role === 'system') {
      var sFoldMeta = analyzeMessageFoldMeta(m, false);
      var sFolded = isMessageFolded(mid, sFoldMeta);
      var sCls = 'msg system' + (sFolded ? ' msg-folded' : '');
      var sBodyHtml = sFolded
        ? ('<div class="msg-fold-summary" data-toggle-fold="' + escHtml(mid) + '" title="点击展开全文"><span class="msg-fold-text">' + escHtml(sFoldMeta.summaryLine) + '</span></div>')
        : ('<div class="msg-system-body">' + escHtml(m.text) + '</div>');
      var sBtns = [];
      if (m.text) sBtns.push('<button class="msg-act-btn" type="button" data-copy-msg="' + escHtml(mid) + '">复制</button>');
      if (sFoldMeta.foldable) sBtns.push('<button class="msg-act-btn" type="button" data-toggle-fold="' + escHtml(mid) + '">' + (sFolded ? '展开' : '折叠') + '</button>');
      var sFooterHtml = sBtns.length ? ('<div class="msg-footer"><span class="msg-actions">' + sBtns.join('') + '</span></div>') : '';
      return '<div class="' + sCls + '"' + midAttr + '><div class="bubble">' + sBodyHtml + sFooterHtml + '</div></div>';
    }
    var isLiveRunning = m.status === 'RUNNING' && Boolean(state.activeSession && state.activeSession.status === 'running');
    var effectiveStatus = isLiveRunning ? 'RUNNING' : (m.status === 'RUNNING' ? 'INTERRUPTED' : m.status);
    var aFoldMeta = analyzeMessageFoldMeta(m, isLiveRunning);
    var aFolded = isMessageFolded(mid, aFoldMeta);
    var toolsHtml = aFolded ? '' : renderToolsGroupHtml(m.tools, effectiveStatus, mid, m.toolSummary, m.text);
    var hasTools = Boolean((m.toolSummary && m.toolSummary.count > 0) || (Array.isArray(m.tools) && m.tools.length > 0));
    var bodyHtml = '';
    if (aFolded) {
      bodyHtml = '<div class="msg-fold-summary" data-toggle-fold="' + escHtml(mid) + '" title="点击展开全文"><span class="msg-fold-text">' + escHtml(aFoldMeta.summaryLine) + '</span></div>';
    } else if (m.text) {
      bodyHtml = '<div class="md">' + renderMd(m.text) + '</div>';
    } else if (isLiveRunning) {
      var liveHint = hasTools ? '正在调用工具与整理回复...' : '正在启动并思考...';
      bodyHtml = '<div class="md thinking-line"><span class="thinking-dot"></span>' + liveHint + '</div>';
    } else if (effectiveStatus === 'INTERRUPTED' || effectiveStatus === 'CANCELED') {
      var stopHint = hasTools ? '（该回合在工具调用后已中断，未生成最终正文）' : '（上一回合已中断）';
      bodyHtml = '<div class="md" style="color:#7e8ca8;font-size:12.5px">' + stopHint + '</div>';
    } else if (!m.error && hasTools) {
      bodyHtml = '<div class="md" style="color:#7e8ca8;font-size:12.5px">（该回合仅完成工具调用，未生成最终正文）</div>';
    }
    var errHtml = (!aFolded && m.error) ? ('<div class="err-box">' + escHtml(m.error) + '</div>') : '';
    var metaItems = [];
    if (effectiveStatus && effectiveStatus !== 'SUCCESS' && effectiveStatus !== 'RUNNING' && effectiveStatus !== 'DONE') metaItems.push(effectiveStatus);
    if (typeof m.durationSeconds === 'number' && m.durationSeconds > 0) metaItems.push(formatDurationSec(m.durationSeconds));
    if (m.usage && m.usage.total_tokens) {
      var tokPrefix = m.usage.cumulative ? '累计 tokens ' : 'tokens ';
      metaItems.push(tokPrefix + formatCompactTokens(m.usage.total_tokens) + (m.usage.cache_read_tokens ? (' (cache ' + formatCompactTokens(m.usage.cache_read_tokens) + ')') : ''));
    }
    var aBtns = [];
    if (m.text || m.error) aBtns.push('<button class="msg-act-btn" type="button" data-copy-msg="' + escHtml(mid) + '">复制</button>');
    if (aFoldMeta.foldable) aBtns.push('<button class="msg-act-btn" type="button" data-toggle-fold="' + escHtml(mid) + '">' + (aFolded ? '展开' : '折叠') + '</button>');
    var actionsHtml = aBtns.length ? ('<span class="msg-actions">' + aBtns.join('') + '</span>') : '';
    var metaInner = (metaItems.length ? ('<span>' + escHtml(metaItems.join(' · ')) + '</span>') : '') + actionsHtml;
    var metaHtml = metaInner ? ('<div class="meta">' + metaInner + '</div>') : '';
    var planBarHtml = '';
    if (
      m.planMode &&
      !aFolded &&
      m.text &&
      effectiveStatus === 'SUCCESS' &&
      state.activeSession &&
      state.activeSession.status !== 'running'
    ) {
      var isPlanLatest = false;
      var sMsgs = state.activeSession.messages || [];
      for (var pi = sMsgs.length - 1; pi >= 0; pi--) {
        if (sMsgs[pi] && sMsgs[pi].role === 'assistant') {
          isPlanLatest = (sMsgs[pi].id === m.id);
          break;
        }
      }
      if (isPlanLatest || state.activeSession.mode === 'plan') {
        planBarHtml =
          '<div class="plan-approve-bar">' +
            '<span class="plan-approve-txt">📋 规划方案已就绪（当前为只读规划模式）</span>' +
            '<span class="plan-approve-acts">' +
              '<button class="btn sm primary" type="button" data-plan-approve="1">✅ 批准并切回执行</button>' +
            '</span>' +
          '</div>';
      }
    }
    var aCls = 'msg assistant' + (aFolded ? ' msg-folded' : '');
    return '<div class="' + aCls + '"' + midAttr + '>' + renderMsgHead(m) + '<div class="bubble">' + toolsHtml + bodyHtml + planBarHtml + errHtml + metaHtml + '</div></div>';
  }

  function findMsgElementById(mid) {
    if (!mid) return null;
    var nodes = elChatStream.querySelectorAll('.msg[data-mid]');
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].getAttribute('data-mid') === mid) return nodes[i];
    }
    return null;
  }

  function captureVisibleAnchor(preferBottom) {
    var nodes = elChatStream.querySelectorAll('.msg[data-mid]');
    if (!nodes.length) return null;
    var chatRect = elChat.getBoundingClientRect();
    if (preferBottom) {
      for (var i = nodes.length - 1; i >= 0; i--) {
        var r = nodes[i].getBoundingClientRect();
        if (r.top < chatRect.bottom && r.bottom > chatRect.top) {
          return { mid: nodes[i].getAttribute('data-mid'), prevTop: r.top };
        }
      }
      var last = nodes[nodes.length - 1];
      return { mid: last.getAttribute('data-mid'), prevTop: last.getBoundingClientRect().top };
    }
    for (var j = 0; j < nodes.length; j++) {
      var r2 = nodes[j].getBoundingClientRect();
      if (r2.bottom > chatRect.top && r2.top < chatRect.bottom) {
        return { mid: nodes[j].getAttribute('data-mid'), prevTop: r2.top };
      }
    }
    return { mid: nodes[0].getAttribute('data-mid'), prevTop: nodes[0].getBoundingClientRect().top };
  }

  function restoreAnchor(anchor) {
    if (!anchor) return false;
    state.suppressScrollSaveUntil = Date.now() + 260;
    if (anchor.mid) {
      var target = findMsgElementById(anchor.mid);
      if (target) {
        if (typeof anchor.relTop === 'number') {
          var chatRect = elChat.getBoundingClientRect();
          var curRelTop = target.getBoundingClientRect().top - chatRect.top;
          var deltaRel = curRelTop - anchor.relTop;
          if (Math.abs(deltaRel) > 0.5) {
            elChat.scrollTop += deltaRel;
          }
          return true;
        }
        if (typeof anchor.prevTop === 'number') {
          var delta = target.getBoundingClientRect().top - anchor.prevTop;
          if (Math.abs(delta) > 0.5) {
            elChat.scrollTop += delta;
          }
          return true;
        }
      }
    }
    if (typeof anchor.idx === 'number' && anchor.idx >= 0) {
      var nodes = elChatStream.querySelectorAll('.msg[data-idx]');
      var closest = null;
      var bestDiff = Infinity;
      for (var i = 0; i < nodes.length; i++) {
        var nIdx = parseInt(nodes[i].getAttribute('data-idx'), 10);
        if (isNaN(nIdx)) continue;
        var diff = Math.abs(nIdx - anchor.idx);
        if (diff < bestDiff) {
          bestDiff = diff;
          closest = nodes[i];
        }
      }
      if (closest && bestDiff <= 3) {
        var cRect = elChat.getBoundingClientRect();
        var tRel = closest.getBoundingClientRect().top - cRect.top;
        var wantRel = typeof anchor.relTop === 'number' ? anchor.relTop : 12;
        elChat.scrollTop += (tRel - wantRel);
        return true;
      }
    }
    if (anchor.allowScrollTopFallback && typeof anchor.scrollTop === 'number' && anchor.scrollTop >= 0) {
      elChat.scrollTop = anchor.scrollTop;
      return true;
    }
    return false;
  }

  // ===== 逐会话独立配置文件管理（前端独立 key + 后端 proxy/session-profiles/<key>.json 双层同步） =====
  var LEGACY_SCROLL_POS_STORAGE_KEY = 'ag_chat_scroll_pos_v1';
  var SESSION_PROFILE_KEY_PREFIX = 'ag_sess_profile_v1:';
  var SCROLL_POS_TTL_MS = 30 * 24 * 3600 * 1000;
  var scrollPosSaveTimer = null;
  var profileSyncTimers = {};
  var profileSyncPending = {};

  function sanitizeProfileKeyClient(rawKey) {
    return String(rawKey || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '').slice(0, 96);
  }

  function resolveSessionProfileKey(sid, sessObj) {
    var convId = '';
    if (sessObj && sessObj.conversationId) {
      convId = sessObj.conversationId;
    } else if (state.activeSession && state.activeSession.id === sid && state.activeSession.conversationId) {
      convId = state.activeSession.conversationId;
    } else if (state.sessionCache && state.sessionCache[sid] && state.sessionCache[sid].snap && state.sessionCache[sid].snap.conversationId) {
      convId = state.sessionCache[sid].snap.conversationId;
    } else if (Array.isArray(state.sessions)) {
      for (var i = 0; i < state.sessions.length; i++) {
        if (state.sessions[i] && state.sessions[i].id === sid && state.sessions[i].conversationId) {
          convId = state.sessions[i].conversationId;
          break;
        }
      }
    }
    return sanitizeProfileKeyClient(convId) || sanitizeProfileKeyClient(sid);
  }

  function readRawProfileKey(safeKey) {
    if (!safeKey) return null;
    try {
      var raw = localStorage.getItem(SESSION_PROFILE_KEY_PREFIX + safeKey);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object') ? parsed : null;
    } catch (e) {
      return null;
    }
  }

  function writeRawProfileKey(safeKey, prof) {
    if (!safeKey || !prof) return;
    try {
      localStorage.setItem(SESSION_PROFILE_KEY_PREFIX + safeKey, JSON.stringify(prof));
    } catch (e) {}
  }

  function loadLegacyScrollPosForSid(sid) {
    if (!sid) return null;
    try {
      var raw = localStorage.getItem(LEGACY_SCROLL_POS_STORAGE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return null;
      var rec = parsed[sid];
      return (rec && typeof rec === 'object') ? rec : null;
    } catch (e) {
      return null;
    }
  }

  function loadSessionProfile(sid, sessObj) {
    if (!sid) return null;
    var primaryKey = resolveSessionProfileKey(sid, sessObj);
    var sidKey = sanitizeProfileKeyClient(sid);
    var prof = readRawProfileKey(primaryKey);
    if (!prof && sidKey && sidKey !== primaryKey) {
      prof = readRawProfileKey(sidKey);
    }
    if (!prof) {
      var legacyScroll = loadLegacyScrollPosForSid(sid);
      var legacyDraft = '';
      try { legacyDraft = localStorage.getItem('ag_draft_' + sid) || ''; } catch (e) {}
      if (legacyScroll || legacyDraft) {
        prof = {
          version: 1,
          sessionKey: primaryKey || sidKey,
          updatedAt: Date.now(),
          scroll: legacyScroll ? {
            mid: legacyScroll.mid || '',
            idx: typeof legacyScroll.idx === 'number' ? legacyScroll.idx : -1,
            relTop: typeof legacyScroll.relTop === 'number' ? legacyScroll.relTop : 0,
            atBottom: Boolean(legacyScroll.atBottom),
            savedAt: Number(legacyScroll.savedAt) || Date.now()
          } : null,
          draft: legacyDraft,
          ui: {}
        };
        if (primaryKey) writeRawProfileKey(primaryKey, prof);
      }
    }
    if (!prof) {
      prof = {
        version: 1,
        sessionKey: primaryKey || sidKey,
        updatedAt: 0,
        scroll: null,
        draft: '',
        ui: {}
      };
    }
    if (!prof.ui || typeof prof.ui !== 'object') prof.ui = {};
    return prof;
  }

  function mergeServerSessionProfile(sid, serverProf, sessObj) {
    if (!sid || !serverProf || typeof serverProf !== 'object') return loadSessionProfile(sid, sessObj);
    var primaryKey = resolveSessionProfileKey(sid, sessObj);
    var localProf = loadSessionProfile(sid, sessObj);
    var merged = {
      version: 1,
      sessionKey: primaryKey || serverProf.sessionKey || localProf.sessionKey || sid,
      updatedAt: Math.max(Number(localProf.updatedAt) || 0, Number(serverProf.updatedAt) || 0),
      scroll: localProf.scroll || null,
      draft: localProf.draft || '',
      ui: Object.assign({}, serverProf.ui || {}, localProf.ui || {})
    };
    var locScrollTs = (localProf.scroll && Number(localProf.scroll.savedAt)) || 0;
    var srvScrollTs = (serverProf.scroll && Number(serverProf.scroll.savedAt)) || 0;
    if (serverProf.scroll && srvScrollTs > locScrollTs) {
      merged.scroll = serverProf.scroll;
    }
    if (!merged.draft && typeof serverProf.draft === 'string' && serverProf.draft) {
      if ((Number(serverProf.updatedAt) || 0) >= (Number(localProf.updatedAt) || 0)) {
        merged.draft = serverProf.draft;
      }
    }
    if (primaryKey) writeRawProfileKey(primaryKey, merged);
    return merged;
  }

  function flushSessionProfileSync(sid, useKeepalive) {
    if (!sid) return;
    if (profileSyncTimers[sid]) {
      clearTimeout(profileSyncTimers[sid]);
      delete profileSyncTimers[sid];
    }
    var patch = profileSyncPending[sid];
    if (!patch) return;
    delete profileSyncPending[sid];
    var url = '/ag/api/sessions/' + encodeURIComponent(sid) + '/profile';
    var bodyStr = JSON.stringify(patch);
    try {
      fetch(url, {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: bodyStr,
        keepalive: Boolean(useKeepalive)
      }).catch(function() {});
    } catch (e) {}
  }

  function updateSessionProfile(sid, patch, opts) {
    if (!sid || !patch || typeof patch !== 'object') return null;
    var o = opts || {};
    var sessObj = o.sessObj || (state.activeSession && state.activeSession.id === sid ? state.activeSession : null);
    var primaryKey = resolveSessionProfileKey(sid, sessObj);
    var cur = loadSessionProfile(sid, sessObj);
    var next = {
      version: 1,
      sessionKey: primaryKey || cur.sessionKey || sid,
      updatedAt: Date.now(),
      scroll: cur.scroll || null,
      draft: typeof cur.draft === 'string' ? cur.draft : '',
      ui: Object.assign({}, cur.ui || {})
    };
    if (Object.prototype.hasOwnProperty.call(patch, 'scroll')) {
      next.scroll = patch.scroll;
    }
    if (typeof patch.draft === 'string') {
      next.draft = patch.draft;
    }
    if (patch.ui && typeof patch.ui === 'object') {
      next.ui = Object.assign({}, next.ui, patch.ui);
    }
    if (primaryKey) writeRawProfileKey(primaryKey, next);

    if (!o.localOnly) {
      var prevPending = profileSyncPending[sid] || {};
      var mergedPatch = Object.assign({}, prevPending, patch);
      if (prevPending.ui || patch.ui) {
        mergedPatch.ui = Object.assign({}, prevPending.ui || {}, patch.ui || {});
      }
      profileSyncPending[sid] = mergedPatch;
      if (o.syncNow) {
        flushSessionProfileSync(sid, Boolean(o.keepalive));
      } else {
        if (profileSyncTimers[sid]) clearTimeout(profileSyncTimers[sid]);
        profileSyncTimers[sid] = setTimeout(function() {
          flushSessionProfileSync(sid, false);
        }, 420);
      }
    }
    return next;
  }

  function cancelPendingScrollPosSave() {
    if (scrollPosSaveTimer) {
      clearTimeout(scrollPosSaveTimer);
      scrollPosSaveTimer = null;
    }
  }

  function captureReadingAnchor() {
    if (!elChat || !elChatStream) return null;
    var atBottom = isNearBottom();
    var nodes = elChatStream.querySelectorAll('.msg[data-mid]');
    if (!nodes.length) return null;
    var chatRect = elChat.getBoundingClientRect();
    var bestNode = null;
    for (var i = 0; i < nodes.length; i++) {
      var r = nodes[i].getBoundingClientRect();
      if (r.bottom > chatRect.top + 4 && r.top < chatRect.bottom) {
        bestNode = nodes[i];
        break;
      }
    }
    if (!bestNode) bestNode = nodes[0];
    var mid = bestNode ? (bestNode.getAttribute('data-mid') || '') : '';
    var rawIdx = bestNode ? parseInt(bestNode.getAttribute('data-idx'), 10) : -1;
    var relTop = bestNode ? (bestNode.getBoundingClientRect().top - chatRect.top) : 0;
    return {
      mid: mid,
      idx: isNaN(rawIdx) ? -1 : rawIdx,
      relTop: Math.round(relTop * 10) / 10,
      atBottom: atBottom,
      savedAt: Date.now()
    };
  }

  function saveSessionScrollPos(sid, forceAtBottom, syncNow, useKeepalive) {
    if (!sid || state.activeId !== sid || state.renderedSessionId !== sid) return;
    if (state.switchingLock || state.win.loading) return;
    if (!state.activeSession || state.activeSession.id !== sid) return;
    if (!state.activeSession.messages || !state.activeSession.messages.length) return;
    var anchor = captureReadingAnchor();
    if (!anchor) return;
    if (forceAtBottom) anchor.atBottom = true;
    updateSessionProfile(sid, { scroll: anchor }, {
      sessObj: state.activeSession,
      syncNow: Boolean(syncNow),
      keepalive: Boolean(useKeepalive)
    });
  }

  function loadSessionScrollPos(sid, sessObj) {
    if (!sid) return null;
    var prof = loadSessionProfile(sid, sessObj);
    var rec = prof && prof.scroll;
    if (!rec || typeof rec !== 'object') return null;
    if (rec.savedAt && (Date.now() - Number(rec.savedAt)) > SCROLL_POS_TTL_MS) return null;
    return rec;
  }

  function scheduleSaveSessionScrollPos() {
    if (!state.activeId || state.switchingLock || state.win.loading) return;
    if (state.renderedSessionId !== state.activeId) return;
    if (Date.now() < state.suppressScrollSaveUntil) return;
    cancelPendingScrollPosSave();
    var sid = state.activeId;
    scrollPosSaveTimer = setTimeout(function() {
      scrollPosSaveTimer = null;
      if (state.activeId === sid && state.renderedSessionId === sid && !state.switchingLock && !state.win.loading) {
        saveSessionScrollPos(sid, false, false, false);
      }
    }, 180);
  }

  function clearSearchMarks(rootEl) {
    var scope = rootEl || elChatStream;
    var marks = scope.querySelectorAll('mark.hl');
    for (var i = 0; i < marks.length; i++) {
      var mk = marks[i];
      var parent = mk.parentNode;
      if (parent) {
        parent.replaceChild(document.createTextNode(mk.textContent || ''), mk);
        parent.normalize();
      }
    }
    var focused = scope.querySelectorAll('.msg.search-focus');
    for (var j = 0; j < focused.length; j++) {
      focused[j].className = focused[j].className.replace(/\s*\bsearch-focus\b/g, '');
    }
  }

  function highlightTextNodesInContainer(container, qLower, isCurrentMsg, includeTools) {
    if (!container || !qLower) return;
    var walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, null, false);
    var textNodes = [];
    var node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue || node.nodeValue.toLowerCase().indexOf(qLower) < 0) continue;
      var p = node.parentNode;
      var skip = false;
      while (p && p !== container) {
        var tag = p.tagName ? p.tagName.toLowerCase() : '';
        if (tag === 'button' || tag === 'mark' || tag === 'script' || tag === 'style') { skip = true; break; }
        if (!includeTools && p.className && String(p.className).indexOf('tools') >= 0) { skip = true; break; }
        p = p.parentNode;
      }
      if (!skip) textNodes.push(node);
    }
    var qLen = qLower.length;
    for (var i = 0; i < textNodes.length; i++) {
      var tn = textNodes[i];
      var val = tn.nodeValue;
      var low = val.toLowerCase();
      var frag = document.createDocumentFragment();
      var lastPos = 0;
      var hitPos;
      while ((hitPos = low.indexOf(qLower, lastPos)) >= 0) {
        if (hitPos > lastPos) frag.appendChild(document.createTextNode(val.slice(lastPos, hitPos)));
        var mk = document.createElement('mark');
        mk.className = isCurrentMsg ? 'hl current' : 'hl';
        mk.textContent = val.slice(hitPos, hitPos + qLen);
        frag.appendChild(mk);
        lastPos = hitPos + qLen;
      }
      if (lastPos < val.length) frag.appendChild(document.createTextNode(val.slice(lastPos)));
      if (tn.parentNode) tn.parentNode.replaceChild(frag, tn);
    }
  }

  function applySearchHighlights(singleMsgEl) {
    clearSearchMarks(singleMsgEl || elChatStream);
    if (!state.search.open || !state.search.query) return;
    var qLower = state.search.query.toLowerCase();
    var msgEls = singleMsgEl ? [singleMsgEl] : elChatStream.querySelectorAll('.msg[data-mid]');
    for (var i = 0; i < msgEls.length; i++) {
      var el = msgEls[i];
      var mid = el.getAttribute('data-mid');
      var isCur = Boolean(state.search.focusMsgId && mid === state.search.focusMsgId);
      if (isCur && el.className.indexOf('search-focus') < 0) {
        el.className += ' search-focus';
      }
      var bubble = el.querySelector('.bubble');
      if (bubble) {
        highlightTextNodesInContainer(bubble, qLower, isCur, state.search.includeTools);
        if (isCur && state.search.includeTools) {
          var toolGroup = bubble.querySelector('details.tools-group');
          var toolDetails = bubble.querySelectorAll('details.tool');
          var anyToolHit = false;
          for (var ti = 0; ti < toolDetails.length; ti++) {
            if (toolDetails[ti].querySelector('mark.hl')) {
              toolDetails[ti].open = true;
              anyToolHit = true;
            }
          }
          if (anyToolHit && toolGroup) toolGroup.open = true;
        }
      }
    }
  }

  function renderChat(forceScroll, anchorOpts) {
    var s = state.activeSession;
    if (!s) {
      state.renderedSessionId = '';
      elChatStream.innerHTML = '<div class="empty"><h2>Antigravity 远程工作台</h2><p>在左侧栏选择项目继续会话或新建对话；PC 与手机共享同一套实时会话。</p></div>';
      updateJumpBtn();
      return;
    }
    if (!s.messages || s.messages.length === 0) {
      state.renderedSessionId = s.id || state.activeId || '';
      elChatStream.innerHTML =
        '<div class="empty"><h2>' + escHtml(s.projectName) + '</h2>' +
        '<p>' + escHtml(s.cwd) + '</p>' +
        '<div class="chips">' +
        '<button class="chip" type="button" data-q="请简要汇报当前项目的目录结构、git 状态和最近改动。">项目状态 & git</button>' +
        '<button class="chip" type="button" data-q="检查当前工作区是否有未提交改动或编译问题，只读分析不要修改文件。">只读体检</button>' +
        '</div></div>';
      var chips = elChatStream.querySelectorAll('.chip');
      for (var ci = 0; ci < chips.length; ci++) {
        chips[ci].addEventListener('click', function(){
          elInput.value = this.getAttribute('data-q');
          sendCurrent();
        });
      }
      updateJumpBtn();
      return;
    }

    var near = isNearBottom();
    var html = '';
    if (state.win.windowStart > 0) {
      html += '<button class="win-sentinel" type="button" data-win-load="up">↑ 还有 ' + state.win.windowStart + ' 条更早历史（上滑自动载入 · 点击加载）</button>';
    }
    for (var i = 0; i < s.messages.length; i++) {
      html += renderSingleMsgHtml(s.messages[i], state.win.windowStart + i);
    }
    var remainingBelow = Math.max(0, state.win.totalMessages - state.win.windowEnd);
    if (remainingBelow > 0) {
      html += '<button class="win-sentinel" type="button" data-win-load="down">↓ 还有 ' + remainingBelow + ' 条更新消息（下滑自动载入 · 点击加载）</button>';
    }
    elChatStream.innerHTML = html;
    applySearchHighlights();
    state.suppressScrollSaveUntil = Date.now() + 260;
    if (anchorOpts) {
      var restored = restoreAnchor(anchorOpts);
      if (!restored && isAtWindowTail()) {
        scrollToBottom(true);
      }
      updateJumpBtn();
    } else if (isAtWindowTail()) {
      scrollToBottom(forceScroll || near);
    } else {
      updateJumpBtn();
    }
    state.renderedSessionId = s.id || state.activeId || '';
    updateActiveQaTick();
  }

  function updateSingleMessageDom(m, globalIdx, forceScroll) {
    if (!m || !m.id) {
      renderChat(forceScroll);
      return;
    }
    var near = isNearBottom();
    var existing = findMsgElementById(m.id);
    if (existing) {
      var prevGroup = existing.querySelector('details.tools-group');
      var prevGroupOpen = Boolean(prevGroup && prevGroup.open);
      var prevOpenTools = {};
      var oldTools = existing.querySelectorAll('details.tool');
      for (var oi = 0; oi < oldTools.length; oi++) {
        if (oldTools[oi].open) prevOpenTools[oi] = true;
      }
      var wrap = document.createElement('div');
      wrap.innerHTML = renderSingleMsgHtml(m, globalIdx);
      var nextEl = wrap.firstChild;
      if (nextEl && existing.parentNode) {
        if (prevGroupOpen) {
          var nextGroup = nextEl.querySelector('details.tools-group');
          if (nextGroup) nextGroup.open = true;
        }
        var nextTools = nextEl.querySelectorAll('details.tool');
        for (var ni = 0; ni < nextTools.length; ni++) {
          if (prevOpenTools[ni]) nextTools[ni].open = true;
        }
        existing.parentNode.replaceChild(nextEl, existing);
        if (state.search.open && state.search.query) applySearchHighlights(nextEl);
        scrollToBottom(forceScroll || near);
        return;
      }
    }
    renderChat(forceScroll);
  }

  function syncWindowMetaFromPayload(data) {
    var msgs = (data && Array.isArray(data.messages)) ? data.messages : [];
    var total = typeof data.totalMessages === 'number' ? data.totalMessages : msgs.length;
    var start = typeof data.windowStart === 'number' ? data.windowStart : Math.max(0, total - msgs.length);
    var end = typeof data.windowEnd === 'number' ? data.windowEnd : (start + msgs.length);
    state.win.totalMessages = total;
    state.win.windowStart = start;
    state.win.windowEnd = end;
    state.win.hasUnreadBelow = false;
  }

  function trimExcessTailForSliding() {
    var s = state.activeSession;
    if (!s || !s.messages) return;
    if (s.messages.length > state.win.maxRendered) {
      var excess = s.messages.length - state.win.maxRendered;
      s.messages.splice(s.messages.length - excess, excess);
      state.win.windowEnd -= excess;
    }
  }

  function trimExcessHeadForSliding() {
    var s = state.activeSession;
    if (!s || !s.messages) return;
    if (s.messages.length > state.win.maxRendered) {
      var excess = s.messages.length - state.win.maxRendered;
      s.messages.splice(0, excess);
      state.win.windowStart += excess;
    }
  }

  function slideWindowUp() {
    if (!state.activeId || !state.activeSession || state.win.loading || state.win.windowStart <= 0) return;
    state.win.loading = true;
    state.win.lastSlideAt = Date.now();
    var beforeIdx = state.win.windowStart;
    var anchor = captureVisibleAnchor(false);
    api('GET', '/ag/api/sessions/' + encodeURIComponent(state.activeId) + '/messages?before=' + beforeIdx + '&limit=' + state.win.step + '&compactTools=1')
      .then(function(d) {
        state.win.loading = false;
        if (!state.activeSession || !d || !Array.isArray(d.messages) || d.messages.length === 0) return;
        state.win.totalMessages = typeof d.totalMessages === 'number' ? d.totalMessages : state.win.totalMessages;
        state.activeSession.messages = d.messages.concat(state.activeSession.messages);
        state.win.windowStart = d.windowStart;
        trimExcessTailForSliding();
        renderChat(false, anchor);
      })
      .catch(function() { state.win.loading = false; });
  }

  function slideWindowDown() {
    if (!state.activeId || !state.activeSession || state.win.loading || state.win.windowEnd >= state.win.totalMessages) return;
    state.win.loading = true;
    state.win.lastSlideAt = Date.now();
    var afterIdx = state.win.windowEnd;
    var anchor = captureVisibleAnchor(true);
    api('GET', '/ag/api/sessions/' + encodeURIComponent(state.activeId) + '/messages?after=' + afterIdx + '&limit=' + state.win.step + '&compactTools=1')
      .then(function(d) {
        state.win.loading = false;
        if (!state.activeSession || !d || !Array.isArray(d.messages) || d.messages.length === 0) return;
        state.win.totalMessages = typeof d.totalMessages === 'number' ? d.totalMessages : state.win.totalMessages;
        state.activeSession.messages = state.activeSession.messages.concat(d.messages);
        state.win.windowEnd = d.windowEnd;
        if (state.win.windowEnd >= state.win.totalMessages) state.win.hasUnreadBelow = false;
        trimExcessHeadForSliding();
        renderChat(false, anchor);
      })
      .catch(function() { state.win.loading = false; });
  }

  function jumpToLatestTail() {
    if (!state.activeId || !state.activeSession) return;
    if (isAtWindowTail() && !state.win.hasUnreadBelow) {
      scrollToBottom(true);
      saveSessionScrollPos(state.activeId, true);
      return;
    }
    if (state.win.loading) return;
    state.win.loading = true;
    api('GET', '/ag/api/sessions/' + encodeURIComponent(state.activeId) + '/messages?limit=' + state.win.windowSize + '&compactTools=1')
      .then(function(d) {
        state.win.loading = false;
        if (!state.activeSession || !d || !Array.isArray(d.messages)) return;
        state.activeSession.messages = d.messages;
        syncWindowMetaFromPayload(d);
        renderChat(true);
        saveSessionScrollPos(state.activeId, true);
      })
      .catch(function() { state.win.loading = false; });
  }

  function onChatScroll() {
    if (state.switchingLock) return;
    updateJumpBtn();
    updateActiveQaTick();
    scheduleSaveSessionScrollPos();
    if (!state.activeSession || state.win.loading) return;
    var now = Date.now();
    if (now - state.win.lastSlideAt < 140) return;
    if (elChat.scrollTop < 200 && state.win.windowStart > 0) {
      slideWindowUp();
      return;
    }
    var distBottom = elChat.scrollHeight - elChat.scrollTop - elChat.clientHeight;
    if (distBottom < 200 && state.win.windowEnd < state.win.totalMessages) {
      slideWindowDown();
    }
  }

  function openChatSearch(open) {
    state.search.open = Boolean(open);
    elChatSearchBar.className = state.search.open ? 'chat-search-bar open' : 'chat-search-bar';
    if (state.search.open) {
      elChatSearchInput.focus();
      elChatSearchInput.select();
      if (state.search.query) runChatSearch();
    } else {
      state.search.focusMsgId = '';
      state.search.listOpen = false;
      elChatSearchResults.className = 'chat-search-results';
      clearSearchMarks(elChatStream);
    }
  }

  function renderSearchResultsList() {
    var list = state.search.matches || [];
    if (!state.search.query) {
      elChatSearchCount.textContent = '';
      elChatSearchResults.innerHTML = '';
      elChatSearchResults.className = 'chat-search-results';
      return;
    }
    if (!list.length) {
      elChatSearchCount.textContent = '0 / 0';
      elChatSearchResults.innerHTML = '<div class="search-hit" style="color:#7e8ea8;cursor:default">未找到包含该关键字的对话</div>';
      elChatSearchResults.className = state.search.listOpen ? 'chat-search-results open' : 'chat-search-results';
      return;
    }
    elChatSearchCount.textContent = (state.search.activeIdx >= 0 ? (state.search.activeIdx + 1) : 0) + ' / ' + list.length;
    var html = '';
    for (var i = list.length - 1; i >= 0; i--) {
      var item = list[i];
      var cls = i === state.search.activeIdx ? 'search-hit active' : 'search-hit';
      var roleTag = item.role === 'user' ? '你' : (item.role === 'system' ? '系统' : '助手');
      var extra = item.matchedInTool ? ' · 工具输出' : '';
      var timeStr = formatMsgTime(item.ts);
      html += '<div class="' + cls + '" data-hit-idx="' + i + '">' +
        '<div class="search-hit-meta"><span>#' + (i + 1) + ' ' + escHtml(roleTag + extra) + '</span><span>' + escHtml(timeStr) + '</span></div>' +
        '<div class="search-hit-snip">' + escHtml(item.snippet || '') + '</div></div>';
    }
    elChatSearchResults.innerHTML = html;
    elChatSearchResults.className = state.search.listOpen ? 'chat-search-results open' : 'chat-search-results';
  }

  function focusMessageInDom(mid) {
    var el = findMsgElementById(mid);
    if (!el) return;
    if (el.className && el.className.indexOf('msg-folded') >= 0) {
      setMessageFolded(mid, false, false);
      el = findMsgElementById(mid);
      if (!el) return;
    }
    applySearchHighlights();
    var firstMark = el.querySelector('mark.hl.current') || el;
    if (firstMark && typeof firstMark.scrollIntoView === 'function') {
      try {
        firstMark.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } catch (e) {
        firstMark.scrollIntoView(false);
      }
    }
    updateJumpBtn();
  }

  function jumpToSearchMatch(matchIdx) {
    var list = state.search.matches || [];
    if (!list.length || !state.activeId || !state.activeSession) return;
    var idx = ((matchIdx % list.length) + list.length) % list.length;
    var hit = list[idx];
    state.search.activeIdx = idx;
    state.search.focusMsgId = hit.id;
    renderSearchResultsList();

    if (hit.index >= state.win.windowStart && hit.index < state.win.windowEnd && findMsgElementById(hit.id)) {
      focusMessageInDom(hit.id);
      return;
    }

    state.win.loading = true;
    api('GET', '/ag/api/sessions/' + encodeURIComponent(state.activeId) + '/messages?around=' + hit.index + '&limit=' + state.win.windowSize + '&compactTools=1')
      .then(function(d) {
        state.win.loading = false;
        if (!state.activeSession || !d || !Array.isArray(d.messages)) return;
        state.activeSession.messages = d.messages;
        syncWindowMetaFromPayload(d);
        renderChat(false);
        focusMessageInDom(hit.id);
      })
      .catch(function(err) {
        state.win.loading = false;
        showToast('跳转失败：' + err.message);
      });
  }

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

  function runChatSearch() {
    var q = (elChatSearchInput.value || '').trim();
    state.search.query = q;
    state.search.includeTools = Boolean(elChkSearchTools && elChkSearchTools.checked);
    if (!q || !state.activeId) {
      state.search.matches = [];
      state.search.activeIdx = -1;
      state.search.focusMsgId = '';
      renderSearchResultsList();
      clearSearchMarks(elChatStream);
      return;
    }
    var seq = ++state.search.reqSeq;
    elChatSearchCount.textContent = '...';
    api('GET', '/ag/api/sessions/' + encodeURIComponent(state.activeId) + '/search?q=' + encodeURIComponent(q) + '&includeTools=' + (state.search.includeTools ? '1' : '0'))
      .then(function(d) {
        if (seq !== state.search.reqSeq) return;
        state.search.matches = (d && Array.isArray(d.matches)) ? d.matches : [];
        if (state.search.matches.length > 0) {
          jumpToSearchMatch(state.search.matches.length - 1);
        } else {
          state.search.activeIdx = -1;
          state.search.focusMsgId = '';
          renderSearchResultsList();
          clearSearchMarks(elChatStream);
        }
      })
      .catch(function(err) {
        if (seq !== state.search.reqSeq) return;
        elChatSearchCount.textContent = '错误';
        showToast('搜索失败：' + err.message);
      });
  }

  function updateAssistantTextOnly(m, globalIdx) {
    if (!m || !m.id) return false;
    var existing = findMsgElementById(m.id);
    if (!existing) return false;
    var mdEl = existing.querySelector('.md');
    if (!mdEl) return false;
    var near = isNearBottom();
    mdEl.className = 'md';
    mdEl.style.color = '';
    mdEl.style.fontSize = '';
    mdEl.innerHTML = renderMd(m.text || '');
    if (state.search.open && state.search.query) applySearchHighlights(existing);
    scrollToBottom(near);
    return true;
  }

  function flushPendingDelta() {
    if (state.deltaFlush.timer) {
      clearTimeout(state.deltaFlush.timer);
      state.deltaFlush.timer = null;
    }
    var mid = state.deltaFlush.msgId;
    var gIdx = state.deltaFlush.globalIdx;
    state.deltaFlush.msgId = '';
    state.deltaFlush.globalIdx = -1;
    if (!mid || !state.activeSession) return;
    var m = findMsg(mid);
    if (!m) return;
    if (!updateAssistantTextOnly(m, gIdx)) {
      updateSingleMessageDom(m, gIdx, false);
    }
  }

  function scheduleDeltaFlush(m, globalIdx) {
    if (!m || !m.id) return;
    state.deltaFlush.msgId = m.id;
    state.deltaFlush.globalIdx = globalIdx;
    if (state.deltaFlush.timer) return;
    state.deltaFlush.timer = setTimeout(function() {
      state.deltaFlush.timer = null;
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(flushPendingDelta);
      } else {
        flushPendingDelta();
      }
    }, 65);
  }

  function getDraftKey(sid) {
    return 'ag_draft_' + (sid || 'default');
  }

  function saveSessionDraft(sid) {
    if (!elInput || !sid) return;
    var val = elInput.value || '';
    updateSessionProfile(sid, { draft: val.trim() ? val : '' }, { syncNow: false });
    try { localStorage.removeItem(getDraftKey(sid)); } catch (e) {}
  }

  function restoreSessionDraft(sid) {
    if (!elInput) return;
    var prof = sid ? loadSessionProfile(sid) : null;
    var val = (prof && typeof prof.draft === 'string') ? prof.draft : '';
    elInput.value = val;
    autoResize();
    updateComposerButtons();
  }

  function clearSessionDraft(sid) {
    if (sid) updateSessionProfile(sid, { draft: '' }, { syncNow: false });
    try { localStorage.removeItem(getDraftKey(sid)); } catch (e) {}
  }

  function renderAttachmentsBar() {
    if (!elComposerAttachBar) return;
    var list = state.attachments || [];
    if (!list.length) {
      elComposerAttachBar.className = 'composer-attach-bar';
      elComposerAttachBar.innerHTML = '';
      return;
    }
    var html = '';
    for (var i = 0; i < list.length; i++) {
      var att = list[i];
      html += '<span class="attach-chip">' +
        (att.rawUrl ? ('<img class="attach-thumb" src="' + escHtml(att.rawUrl) + '" alt="">') : '') +
        '<span class="attach-name" title="' + escHtml(att.absPath || att.name) + '">' + escHtml(att.name || att.fileName) + '</span>' +
        '<button class="attach-rm" type="button" data-rm-attach="' + i + '" title="移除图片">✕</button>' +
      '</span>';
    }
    elComposerAttachBar.innerHTML = html;
    elComposerAttachBar.className = 'composer-attach-bar show';
  }

  function buildComposedPrompt(rawText) {
    var text = String(rawText || '').trim();
    var list = state.attachments || [];
    if (!list.length) return text;
    var lines = [];
    for (var i = 0; i < list.length; i++) {
      lines.push('[附图路径：`' + list[i].absPath + '`（请用 read_file 查看该图片）]');
    }
    if (text) lines.push('', text);
    else lines.push('', '请查看以上截图并协助分析。');
    return lines.join('\n');
  }

  function uploadImageFile(file) {
    if (!file || !state.activeId) {
      showToast('请先打开一个会话再上传图片');
      return;
    }
    if (!/^image\/(png|jpeg|jpg|webp|gif)$/i.test(file.type || '')) {
      showToast('仅支持 PNG / JPG / WebP / GIF 图片');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      showToast('图片超过 10MB 限制');
      return;
    }
    var reader = new FileReader();
    reader.onload = function() {
      showToast('正在上传图片...', 1600);
      api('POST', '/ag/api/sessions/' + encodeURIComponent(state.activeId) + '/upload-image', {
        name: file.name || ('screenshot.' + ((file.type || 'image/png').split('/')[1] || 'png')),
        mimeType: file.type || 'image/png',
        dataUrl: String(reader.result || '')
      }).then(function(d) {
        state.attachments.push(d);
        renderAttachmentsBar();
        updateComposerButtons();
        showToast('已附加图片：' + (d.name || d.fileName));
      }).catch(function(err) {
        showToast('上传图片失败：' + err.message, 3500);
      });
    };
    reader.readAsDataURL(file);
  }

  function findLatestConvForProject(projId) {
    var best = null;
    for (var i = 0; i < state.desktopConversations.length; i++) {
      var dc = state.desktopConversations[i];
      if (dc.projectId === projId) {
        if (!best || (dc.modifiedMs || 0) > (best.modifiedMs || 0)) best = dc;
      }
    }
    for (var j = 0; j < state.cliConversations.length; j++) {
      var cc = state.cliConversations[j];
      if (cc.projectId === projId) {
        if (!best || (cc.modifiedMs || 0) > (best.modifiedMs || 0)) best = cc;
      }
    }
    return best;
  }

  function matchesFilter(text) {
    var q = (state.drawerQuery || '').trim().toLowerCase();
    if (!q) return true;
    return String(text || '').toLowerCase().indexOf(q) >= 0;
  }

  function normCwdKey(p) {
    return String(p || '').replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
  }

  function loadDrawerPrefs() {
    try {
      var savedTab = localStorage.getItem('ag_drawer_tab');
      if (savedTab === 'projects' || savedTab === 'quick') state.drawerTab = savedTab;
      var savedScope = localStorage.getItem('ag_quick_scope');
      if (savedScope === 'default' || savedScope === 'all') state.quickScope = savedScope;
      state.drawerCollapsed = localStorage.getItem('ag_drawer_collapsed') === '1';
      state.msgFoldOverrides = loadSavedMsgFoldOverrides();
      var savedExp = localStorage.getItem('ag_ws_expanded');
      if (savedExp) {
        var parsed = JSON.parse(savedExp);
        if (parsed && typeof parsed === 'object') state.wsExpanded = parsed;
      }
      var savedAck = localStorage.getItem('ag_warn_ack_ts');
      if (savedAck) {
        var parsedAck = JSON.parse(savedAck);
        if (parsedAck && typeof parsedAck === 'object') state.warnAckTs = parsedAck;
      }
      var savedReadAck = localStorage.getItem('ag_read_ack_ts');
      if (savedReadAck) {
        var parsedReadAck = JSON.parse(savedReadAck);
        if (parsedReadAck && typeof parsedReadAck === 'object') state.readAckTs = parsedReadAck;
      }
      var savedBaseline = Number(localStorage.getItem('ag_read_baseline_ts') || '0');
      if (savedBaseline > 0) state.readBaselineTs = savedBaseline;
      var savedHist = localStorage.getItem('ag_input_history');
      if (savedHist) {
        var parsedHist = JSON.parse(savedHist);
        if (Array.isArray(parsedHist)) {
          state.inputHistory = parsedHist.filter(function(x) { return typeof x === 'string' && x.trim(); }).slice(-20);
        }
      }
      var savedWsOrder = localStorage.getItem('ag_ws_order');
      if (savedWsOrder) {
        var parsedWsO = JSON.parse(savedWsOrder);
        if (Array.isArray(parsedWsO)) state.wsOrder = parsedWsO.filter(function(x) { return typeof x === 'string' && x; });
      }
      var savedSessOrder = localStorage.getItem('ag_sess_order');
      if (savedSessOrder) {
        var parsedSessO = JSON.parse(savedSessOrder);
        if (parsedSessO && typeof parsedSessO === 'object') state.sessOrder = parsedSessO;
      }
      var savedSubExp = localStorage.getItem('ag_subproj_expanded');
      if (savedSubExp) {
        var parsedSubExp = JSON.parse(savedSubExp);
        if (parsedSubExp && typeof parsedSubExp === 'object') state.subprojExpanded = parsedSubExp;
      }
    } catch (e) {}
  }

  function saveSubprojExpanded() {
    try { localStorage.setItem('ag_subproj_expanded', JSON.stringify(state.subprojExpanded || {})); } catch (e) {}
  }

  function findStudioMeta(wsId) {
    var list = state.studios || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === wsId) return list[i];
    }
    return null;
  }

  function saveWsOrder() {
    try { localStorage.setItem('ag_ws_order', JSON.stringify(state.wsOrder || [])); } catch (e) {}
  }

  function saveSessOrder() {
    try { localStorage.setItem('ag_sess_order', JSON.stringify(state.sessOrder || {})); } catch (e) {}
  }

  function applyManualOrder(items, orderArr, getKey, initialSortFn) {
    if (!Array.isArray(items) || !items.length) return { ordered: [], order: Array.isArray(orderArr) ? orderArr.slice() : [], changed: false };
    var byKey = {};
    for (var i = 0; i < items.length; i++) {
      var k = getKey(items[i]);
      if (k) byKey[k] = items[i];
    }
    var saved = Array.isArray(orderArr) ? orderArr.slice() : [];
    var seen = {};
    var ordered = [];
    for (var si = 0; si < saved.length; si++) {
      var sk = saved[si];
      if (sk && byKey[sk] && !seen[sk]) {
        seen[sk] = true;
        ordered.push(byKey[sk]);
      }
    }
    var unseen = [];
    for (var ui = 0; ui < items.length; ui++) {
      var uk = getKey(items[ui]);
      if (uk && !seen[uk]) {
        seen[uk] = true;
        unseen.push(items[ui]);
      }
    }
    if (unseen.length > 1 && typeof initialSortFn === 'function') {
      unseen.sort(initialSortFn);
    }
    var changed = false;
    for (var ni = 0; ni < unseen.length; ni++) {
      ordered.push(unseen[ni]);
      var nk = getKey(unseen[ni]);
      if (nk && saved.indexOf(nk) < 0) {
        saved.push(nk);
        changed = true;
      }
    }
    return { ordered: ordered, order: saved, changed: changed };
  }

  function reorderListKeys(orderArr, dragKey, targetKey, placeAfter) {
    if (!dragKey || !targetKey || dragKey === targetKey) return orderArr;
    var arr = Array.isArray(orderArr) ? orderArr.slice() : [];
    var fromIdx = arr.indexOf(dragKey);
    if (fromIdx < 0) { arr.push(dragKey); fromIdx = arr.length - 1; }
    arr.splice(fromIdx, 1);
    var toIdx = arr.indexOf(targetKey);
    if (toIdx < 0) { arr.push(dragKey); return arr; }
    arr.splice(placeAfter ? (toIdx + 1) : toIdx, 0, dragKey);
    return arr;
  }

  function reorderWorkspace(dragWsId, targetWsId, placeAfter) {
    var list = getWorkspacesList();
    var keys = [];
    for (var i = 0; i < list.length; i++) keys.push(list[i].id);
    state.wsOrder = reorderListKeys(keys, dragWsId, targetWsId, placeAfter);
    saveWsOrder();
    renderDrawerLists();
  }

  function moveWorkspaceBy(wsId, dir) {
    var list = getWorkspacesList();
    var keys = [];
    for (var i = 0; i < list.length; i++) keys.push(list[i].id);
    var idx = keys.indexOf(wsId);
    if (idx < 0) return;
    if (dir === 'top') {
      if (idx === 0) return;
      keys.splice(idx, 1);
      keys.unshift(wsId);
    } else {
      var nextIdx = idx + (dir < 0 ? -1 : 1);
      if (nextIdx < 0 || nextIdx >= keys.length) return;
      keys.splice(idx, 1);
      keys.splice(nextIdx, 0, wsId);
    }
    state.wsOrder = keys;
    saveWsOrder();
    renderDrawerLists();
  }

  function reorderSession(wsId, dragKey, targetKey, placeAfter) {
    if (!wsId || !dragKey || !targetKey || dragKey === targetKey) return;
    var workspaces = getWorkspacesList();
    var wsMap = buildWorkspaceSessionMap(workspaces);
    var list = (wsMap[wsId] && wsMap[wsId].list) ? wsMap[wsId].list : [];
    var keys = [];
    for (var i = 0; i < list.length; i++) keys.push(list[i].convKey);
    state.sessOrder[wsId] = reorderListKeys(keys, dragKey, targetKey, placeAfter);
    saveSessOrder();
    renderDrawerLists();
  }

  function moveSessionBy(wsId, convKey, dir) {
    if (!wsId || !convKey) return;
    var workspaces = getWorkspacesList();
    var wsMap = buildWorkspaceSessionMap(workspaces);
    var list = (wsMap[wsId] && wsMap[wsId].list) ? wsMap[wsId].list : [];
    var keys = [];
    for (var i = 0; i < list.length; i++) keys.push(list[i].convKey);
    var idx = keys.indexOf(convKey);
    if (idx < 0) return;
    if (dir === 'top') {
      if (idx === 0) return;
      keys.splice(idx, 1);
      keys.unshift(convKey);
    } else {
      var nextIdx = idx + (dir < 0 ? -1 : 1);
      if (nextIdx < 0 || nextIdx >= keys.length) return;
      keys.splice(idx, 1);
      keys.splice(nextIdx, 0, convKey);
    }
    state.sessOrder[wsId] = keys;
    saveSessOrder();
    renderDrawerLists();
  }

  function pushInputHistory(rawText) {
    var clean = String(rawText || '').trim();
    if (!clean) return;
    var list = state.inputHistory || [];
    var filtered = [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] !== clean) filtered.push(list[i]);
    }
    filtered.push(clean);
    if (filtered.length > 20) filtered = filtered.slice(filtered.length - 20);
    state.inputHistory = filtered;
    state.inputHistIdx = -1;
    state.inputHistStash = '';
    try { localStorage.setItem('ag_input_history', JSON.stringify(filtered)); } catch (e) {}
  }

  function applyInputHistoryValue(text, caretToStart) {
    elInput.value = text;
    autoResize();
    updateComposerButtons();
    saveSessionDraft(state.activeId);
    try {
      var pos = caretToStart ? 0 : text.length;
      elInput.setSelectionRange(pos, pos);
    } catch (e) {}
  }

  function saveWarnAckTs() {
    try { localStorage.setItem('ag_warn_ack_ts', JSON.stringify(state.warnAckTs)); } catch (e) {}
  }

  function saveReadAckTs() {
    try {
      localStorage.setItem('ag_read_ack_ts', JSON.stringify(state.readAckTs));
      if (state.readBaselineTs > 0) localStorage.setItem('ag_read_baseline_ts', String(state.readBaselineTs));
    } catch (e) {}
  }

  function mergeServerReadState(rs) {
    if (!rs || typeof rs !== 'object') return;
    var changedRead = false;
    var changedWarn = false;
    var srvBase = Number(rs.baselineTs) || 0;
    if (srvBase > 0 && srvBase !== state.readBaselineTs) {
      state.readBaselineTs = srvBase;
      changedRead = true;
    }
    var srvRead = rs.readAckTs;
    if (srvRead && typeof srvRead === 'object') {
      var rKeys = Object.keys(srvRead);
      for (var i = 0; i < rKeys.length; i++) {
        var rk = rKeys[i];
        var rv = Number(srvRead[rk]) || 0;
        if (rv > (Number(state.readAckTs[rk]) || 0)) {
          state.readAckTs[rk] = rv;
          changedRead = true;
        }
      }
    }
    var srvWarn = rs.warnAckTs;
    if (srvWarn && typeof srvWarn === 'object') {
      var wKeys = Object.keys(srvWarn);
      for (var j = 0; j < wKeys.length; j++) {
        var wk = wKeys[j];
        var wv = Number(srvWarn[wk]) || 0;
        if (wv > (Number(state.warnAckTs[wk]) || 0)) {
          state.warnAckTs[wk] = wv;
          changedWarn = true;
        }
      }
    }
    if (!state.readBaselineTs) {
      state.readBaselineTs = Date.now();
      changedRead = true;
    }
    if (changedRead) saveReadAckTs();
    if (changedWarn) saveWarnAckTs();
  }

  function getEffectiveReadAckTs(convKey, altKeys) {
    var best = Number(state.readBaselineTs) || 0;
    var keys = [convKey];
    if (Array.isArray(altKeys)) {
      for (var i = 0; i < altKeys.length; i++) {
        if (altKeys[i]) keys.push(altKeys[i]);
      }
    }
    for (var j = 0; j < keys.length; j++) {
      var k = keys[j];
      if (!k) continue;
      var rv = Number(state.readAckTs[k]) || 0;
      var wv = Number(state.warnAckTs[k]) || 0;
      if (rv > best) best = rv;
      if (wv > best) best = wv;
    }
    return best;
  }

  function getEffectiveWarnAckTs(convKey, altKeys) {
    var best = 0;
    var keys = [convKey];
    if (Array.isArray(altKeys)) {
      for (var i = 0; i < altKeys.length; i++) {
        if (altKeys[i]) keys.push(altKeys[i]);
      }
    }
    for (var j = 0; j < keys.length; j++) {
      var k = keys[j];
      if (!k) continue;
      var wv = Number(state.warnAckTs[k]) || 0;
      if (wv > best) best = wv;
    }
    return best;
  }

  function pushAckToServer(keys, ackTs, ackWarn) {
    if (!Array.isArray(keys) || !keys.length) return;
    try {
      api('POST', '/ag/api/conversations/ack', {
        keys: keys,
        ts: ackTs,
        ackWarn: ackWarn !== false
      }).catch(function() {});
    } catch (e) {}
  }

  function acknowledgeSessionAlerts(sidOrConvKey, explicitActivityTs) {
    if (!sidOrConvKey) return;
    var now = Date.now();
    var targetConv = '';
    var targetRole = '';
    var targetActivityTs = Number(explicitActivityTs) || 0;
    var keys = [];
    function addKey(k) {
      if (k && keys.indexOf(k) < 0) keys.push(k);
    }
    for (var i = 0; i < state.sessions.length; i++) {
      var s = state.sessions[i];
      if (!s) continue;
      var ck = s.conversationId || ('sess:' + s.id);
      if (s.id === sidOrConvKey || ck === sidOrConvKey || s.conversationId === sidOrConvKey || ('sess:' + s.id) === sidOrConvKey) {
        targetConv = ck;
        targetRole = s.projectId || '';
        targetActivityTs = Math.max(targetActivityTs, Number(s.lastActivityTs) || 0, Number(s.lastTurnTs) || 0, Number(s.updatedAt) || 0);
        addKey(ck);
        addKey('sess:' + s.id);
        if (targetRole) addKey('role:' + targetRole);
        break;
      }
    }
    if (!targetConv && state.activeSession && (state.activeSession.id === sidOrConvKey || state.activeSession.conversationId === sidOrConvKey || ('sess:' + state.activeSession.id) === sidOrConvKey)) {
      targetConv = state.activeSession.conversationId || ('sess:' + state.activeSession.id);
      targetRole = state.activeSession.projectId || '';
      targetActivityTs = Math.max(targetActivityTs, Number(state.activeSession.lastActivityTs) || 0, Number(state.activeSession.lastTurnTs) || 0);
      addKey(targetConv);
      addKey('sess:' + state.activeSession.id);
      if (targetRole) addKey('role:' + targetRole);
    }
    var studios = Array.isArray(state.studios) ? state.studios : [];
    for (var si = 0; si < studios.length; si++) {
      var roleBuckets = [
        Array.isArray(studios[si].coreRoles) ? studios[si].coreRoles : []
      ];
      var sps = Array.isArray(studios[si].subprojects) ? studios[si].subprojects : [];
      for (var pi = 0; pi < sps.length; pi++) {
        roleBuckets.push(Array.isArray(sps[pi].roles) ? sps[pi].roles : []);
      }
      for (var bi = 0; bi < roleBuckets.length; bi++) {
        var rlist = roleBuckets[bi];
        for (var ri = 0; ri < rlist.length; ri++) {
          var rr = rlist[ri];
          if (!rr || !rr.id) continue;
          var rKey = rr.conversationId || (rr.sessionId ? ('sess:' + rr.sessionId) : ('role:' + rr.id));
          var rSessKey = rr.sessionId ? ('sess:' + rr.sessionId) : '';
          var rRoleKey = 'role:' + rr.id;
          if (
            rr.sessionId === sidOrConvKey ||
            rr.conversationId === sidOrConvKey ||
            rKey === sidOrConvKey ||
            rSessKey === sidOrConvKey ||
            rRoleKey === sidOrConvKey ||
            (targetConv && (rr.conversationId === targetConv || rKey === targetConv))
          ) {
            if (!targetConv) targetConv = rKey;
            if (!targetRole) targetRole = rr.id;
            targetActivityTs = Math.max(targetActivityTs, Number(rr.lastActivityTs) || 0, Number(rr.lastTurnTs) || 0, Number(rr.updatedAt) || 0);
            addKey(rKey);
            if (rSessKey) addKey(rSessKey);
            addKey(rRoleKey);
          }
        }
      }
    }
    if (!targetConv) targetConv = String(sidOrConvKey);
    addKey(targetConv);
    addKey(String(sidOrConvKey));
    var ackVal = Math.max(targetActivityTs, now);
    for (var ki = 0; ki < keys.length; ki++) {
      var ak = keys[ki];
      delete state.unreadConvs[ak];
      delete state.warnConvs[ak];
      state.readAckTs[ak] = Math.max(Number(state.readAckTs[ak]) || 0, ackVal);
      state.warnAckTs[ak] = Math.max(Number(state.warnAckTs[ak]) || 0, ackVal);
    }
    if (targetRole) delete state.unreadRoles[targetRole];
    saveReadAckTs();
    saveWarnAckTs();
    pushAckToServer(keys, ackVal, true);
  }

  function saveWsExpanded() {
    try { localStorage.setItem('ag_ws_expanded', JSON.stringify(state.wsExpanded)); } catch (e) {}
  }

  function setDrawerCollapsed(collapsed) {
    state.drawerCollapsed = Boolean(collapsed);
    try { localStorage.setItem('ag_drawer_collapsed', state.drawerCollapsed ? '1' : '0'); } catch (e) {}
    if (elDrawer) {
      var cls = elDrawer.className.replace(/\s*\bcollapsed\b/g, '');
      elDrawer.className = state.drawerCollapsed ? (cls + ' collapsed') : cls;
    }
    if (elBtnCollapseDrawer) {
      elBtnCollapseDrawer.textContent = state.drawerCollapsed ? '»' : '«';
      elBtnCollapseDrawer.title = state.drawerCollapsed ? '展开左侧工作区栏' : '折叠为精简身份栏';
    }
  }

  function setDrawerTab(tab) {
    state.drawerTab = (tab === 'quick' || tab === 'studio') ? tab : 'projects';
    try { localStorage.setItem('ag_drawer_tab', state.drawerTab); } catch (e) {}
    if (elTabProjects) elTabProjects.className = state.drawerTab === 'projects' ? 'drawer-tab active' : 'drawer-tab';
    if (elTabStudio) elTabStudio.className = state.drawerTab === 'studio' ? 'drawer-tab active' : 'drawer-tab';
    if (elTabQuick) elTabQuick.className = state.drawerTab === 'quick' ? 'drawer-tab active' : 'drawer-tab';
    if (elPaneProjects) elPaneProjects.className = state.drawerTab === 'projects' ? 'drawer-pane active' : 'drawer-pane';
    if (elPaneStudio) elPaneStudio.className = state.drawerTab === 'studio' ? 'drawer-pane active' : 'drawer-pane';
    if (elPaneQuick) elPaneQuick.className = state.drawerTab === 'quick' ? 'drawer-pane active' : 'drawer-pane';
  }

  function setQuickScope(scope) {
    state.quickScope = scope === 'all' ? 'all' : 'default';
    try { localStorage.setItem('ag_quick_scope', state.quickScope); } catch (e) {}
    renderDrawerLists();
  }

  function getWorkspacesList() {
    var baseList = null;
    if (state.workspaces && state.workspaces.length) {
      baseList = state.workspaces.slice();
    } else {
      // 兼容未返回 workspaces 的旧接口，按 projects.cwd 前端归并
      var byKey = {};
      var out = [];
      for (var i = 0; i < state.projects.length; i++) {
        var p = state.projects[i];
        if (!p || !p.cwd) continue;
        var k = normCwdKey(p.cwd);
        if (!byKey[k]) {
          byKey[k] = {
            id: p.id,
            name: p.name || p.id,
            cwd: p.cwd,
            cwdKey: k,
            exists: Boolean(p.exists),
            defaultProjectId: p.id,
            roleIds: [p.id],
            isStudioRoot: p.id.toLowerCase() === 'opengameprj',
            isDefault: false
          };
          out.push(byKey[k]);
        } else {
          byKey[k].roleIds.push(p.id);
          if (p.id.toLowerCase() === 'opengameprj') {
            byKey[k].id = p.id;
            byKey[k].name = 'openGamePrj';
            byKey[k].defaultProjectId = p.id;
            byKey[k].isStudioRoot = true;
          }
        }
      }
      if (out.length) {
        var defId = state.defaultWorkspaceId || out[0].id;
        for (var j = 0; j < out.length; j++) out[j].isDefault = out[j].id === defId;
      }
      baseList = out;
    }
    var applied = applyManualOrder(baseList, state.wsOrder, function(w) { return w.id; }, null);
    if (applied.changed) {
      state.wsOrder = applied.order;
      saveWsOrder();
    }
    return applied.ordered;
  }

  function syncActiveSessionIntoList() {
    var s = state.activeSession;
    if (!s || !s.id) return;
    var lastA = null;
    if (Array.isArray(s.messages)) {
      for (var mi = s.messages.length - 1; mi >= 0; mi--) {
        if (s.messages[mi] && s.messages[mi].role === 'assistant') {
          lastA = s.messages[mi];
          break;
        }
      }
    }
    var lastStatus = lastA ? String(lastA.status || '') : String(s.lastTurnStatus || '');
    var lastErr = (lastA && lastA.error) ? String(lastA.error).slice(0, 140) : String(s.lastTurnError || '');
    var lastTs = lastA
      ? Math.max(Number(lastA.completedTs) || 0, Number(lastA.ts) || 0)
      : (Number(s.lastTurnTs) || 0);
    var lastActTs = Math.max(lastTs, Number(s.lastActivityTs) || 0);
    var hasErr = Boolean(
      s.status !== 'running' &&
      (s.status === 'error' || Boolean(lastErr) || lastStatus === 'ERROR' || lastStatus === 'INTERRUPTED' || lastStatus === 'CANCELED')
    );
    var found = false;
    for (var i = 0; i < state.sessions.length; i++) {
      if (state.sessions[i] && state.sessions[i].id === s.id) {
        state.sessions[i].status = s.status;
        state.sessions[i].title = s.title || state.sessions[i].title;
        state.sessions[i].conversationId = s.conversationId || state.sessions[i].conversationId;
        state.sessions[i].processActive = Boolean(s.processActive);
        state.sessions[i].hasError = hasErr;
        state.sessions[i].lastTurnStatus = lastStatus;
        state.sessions[i].lastTurnError = lastErr;
        state.sessions[i].lastTurnTs = lastTs;
        state.sessions[i].lastActivityTs = Math.max(lastActTs, Number(state.sessions[i].lastActivityTs) || 0);
        state.sessions[i].updatedAt = Date.now();
        state.sessions[i].messageCount = state.win.totalMessages || (s.messages ? s.messages.length : state.sessions[i].messageCount);
        found = true;
        break;
      }
    }
    if (!found) {
      state.sessions.unshift({
        id: s.id,
        projectId: s.projectId || '',
        projectName: s.projectName || '',
        cwd: s.cwd || '',
        conversationId: s.conversationId || '',
        originSource: s.originSource || 'cli',
        title: s.title || s.projectName || '新对话',
        status: s.status,
        hasError: hasErr,
        lastTurnStatus: lastStatus,
        lastTurnError: lastErr,
        lastTurnTs: lastTs,
        lastActivityTs: lastActTs,
        processActive: Boolean(s.processActive),
        updatedAt: Date.now(),
        messageCount: state.win.totalMessages || (s.messages ? s.messages.length : 0)
      });
    }
    renderDrawerLists();
  }

  function updateDocumentTitle() {
    var runCnt = 0;
    var unreadList = [];
    var warnList = [];
    for (var i = 0; i < state.sessions.length; i++) {
      var s = state.sessions[i];
      if (!s) continue;
      var ck = s.conversationId || ('sess:' + s.id);
      if (s.status === 'running') runCnt++;
      else if (state.warnConvs[ck]) warnList.push(s);
      else if (state.unreadConvs[ck]) unreadList.push(s);
    }
    var warnCnt = warnList.length;
    var unreadCnt = unreadList.length;
    state.nextAlertQueue = warnList.concat(unreadList);
    if (elBtnNextAlert) {
      if (warnCnt + unreadCnt > 0) {
        var parts = [];
        if (warnCnt > 0) parts.push('🟡 ' + warnCnt);
        if (unreadCnt > 0) parts.push('🟢 ' + unreadCnt);
        elBtnNextAlert.textContent = parts.join(' · ');
        elBtnNextAlert.className = warnCnt > 0 ? 'btn sm alert-jump-pill has-warn' : 'btn sm alert-jump-pill';
        elBtnNextAlert.style.display = 'inline-flex';
        var firstTarget = state.nextAlertQueue[0];
        elBtnNextAlert.title = '一键跳至待看会话：' + (firstTarget ? (firstTarget.title || firstTarget.projectName || firstTarget.id) : '');
      } else {
        elBtnNextAlert.style.display = 'none';
      }
    }
    var base = (state.activeSession && state.activeSession.title) ? (state.activeSession.title + ' · AG') : 'Antigravity 远程工作台';
    if (runCnt > 0) document.title = '⏳(' + runCnt + ') ' + base;
    else if (warnCnt > 0) document.title = '🟡(' + warnCnt + ') ' + base;
    else if (unreadCnt > 0) document.title = '🟢(' + unreadCnt + ') ' + base;
    else document.title = base;
  }

  function jumpToNextAlertSession() {
    var q = state.nextAlertQueue || [];
    if (!q.length) return;
    var target = q[0];
    if (target.id === state.activeId && q.length > 1) target = q[1];
    if (!target || !target.id) return;
    acknowledgeSessionAlerts(target.id);
    if (target.id !== state.activeId) {
      connectSession(target.id);
    }
    renderDrawerLists();
  }

  function updateRoleActivityTracker() {
    var curRole = state.activeSession ? state.activeSession.projectId : '';
    var curConv = state.activeSession ? (state.activeSession.conversationId || ('sess:' + state.activeSession.id)) : '';
    if (curRole) delete state.unreadRoles[curRole];
    if (curConv) delete state.unreadConvs[curConv];
    var seenKeys = {};
    function trackOne(convKey, isRunning, hasErr, errReason, activityTs, msgCnt, isSelf, roleId, altKeys) {
      if (!convKey || seenKeys[convKey]) return;
      seenKeys[convKey] = true;
      var prev = state.roleTracker[convKey];
      var safeTs = Number(activityTs) || 0;
      if (isRunning) {
        delete state.unreadConvs[convKey];
        delete state.warnConvs[convKey];
      } else if (hasErr) {
        var ackTs = getEffectiveWarnAckTs(convKey, altKeys);
        if (safeTs > ackTs || (prev && prev.status === 'running')) {
          state.warnConvs[convKey] = errReason || '响应异常';
          delete state.unreadConvs[convKey];
        } else {
          delete state.warnConvs[convKey];
        }
      } else {
        delete state.warnConvs[convKey];
        if (isSelf) {
          delete state.unreadConvs[convKey];
          if (prev && ((prev.status === 'running' && !isRunning) || (msgCnt > prev.messageCount)) && !document.hidden) {
            acknowledgeSessionAlerts(convKey, safeTs);
          }
        } else {
          var readAck = getEffectiveReadAckTs(convKey, altKeys);
          var hasPersistedUnread = Boolean(safeTs > 0 && readAck > 0 && safeTs > readAck);
          var hasLiveTransition = Boolean(prev && ((prev.status === 'running' && !isRunning) || (msgCnt > prev.messageCount)));
          if (hasPersistedUnread || hasLiveTransition) {
            state.unreadConvs[convKey] = true;
            if (roleId) state.unreadRoles[roleId] = true;
          } else {
            delete state.unreadConvs[convKey];
          }
        }
      }
      state.roleTracker[convKey] = { status: isRunning ? 'running' : 'idle', messageCount: msgCnt || 0, hasError: Boolean(hasErr) };
    }
    for (var i = 0; i < state.sessions.length; i++) {
      var s = state.sessions[i];
      if (!s) continue;
      var convKey = s.conversationId || ('sess:' + s.id);
      var isSelf = s.id === state.activeId;
      var hasErr = Boolean(s.hasError || s.status === 'error');
      var errReason = s.lastTurnError || (s.lastTurnStatus === 'INTERRUPTED' ? '回合已中断' : (s.lastTurnStatus === 'CANCELED' ? '回合已停止' : (s.lastTurnStatus || '响应异常')));
      var actTs = Math.max(Number(s.lastActivityTs) || 0, Number(s.lastTurnTs) || 0);
      var altKeys = ['sess:' + s.id];
      if (s.projectId) altKeys.push('role:' + s.projectId);
      trackOne(convKey, s.status === 'running', hasErr, errReason, actTs, s.messageCount || 0, isSelf, s.projectId || '', altKeys);
    }
    // 统一追踪中台与所有子项目 Agent（与普通会话共用完全一致的 工作中/绿点完成/黄点出错 状态模型）
    var studios = Array.isArray(state.studios) ? state.studios : [];
    for (var si = 0; si < studios.length; si++) {
      var roleBuckets = [
        Array.isArray(studios[si].coreRoles) ? studios[si].coreRoles : []
      ];
      var sps = Array.isArray(studios[si].subprojects) ? studios[si].subprojects : [];
      for (var pi = 0; pi < sps.length; pi++) {
        roleBuckets.push(Array.isArray(sps[pi].roles) ? sps[pi].roles : []);
      }
      for (var bi = 0; bi < roleBuckets.length; bi++) {
        var rlist = roleBuckets[bi];
        for (var ri = 0; ri < rlist.length; ri++) {
          var rr = rlist[ri];
          if (!rr || !rr.id) continue;
          var rKey = rr.conversationId || (rr.sessionId ? ('sess:' + rr.sessionId) : ('role:' + rr.id));
          var rSessKey = rr.sessionId ? ('sess:' + rr.sessionId) : '';
          var rSelf = Boolean(
            (rr.sessionId && rr.sessionId === state.activeId) ||
            (rr.conversationId && state.activeSession && state.activeSession.conversationId === rr.conversationId) ||
            (state.activeSession && state.activeSession.projectId === rr.id)
          );
          var rErrReason = rr.lastTurnError || (rr.lastTurnStatus === 'INTERRUPTED' ? '回合已中断' : (rr.lastTurnStatus === 'CANCELED' ? '回合已停止' : (rr.lastTurnStatus || '响应异常')));
          var rActTs = Math.max(Number(rr.lastActivityTs) || 0, Number(rr.lastTurnTs) || 0);
          var rAltKeys = ['role:' + rr.id];
          if (rSessKey) rAltKeys.push(rSessKey);
          trackOne(rKey, Boolean(rr.isRunning), Boolean(rr.hasError), rErrReason, rActTs, rr.messageCount || 0, rSelf, rr.id, rAltKeys);
          if (rSessKey && rSessKey !== rKey) {
            trackOne(rSessKey, Boolean(rr.isRunning), Boolean(rr.hasError), rErrReason, rActTs, rr.messageCount || 0, rSelf, rr.id, [rKey, 'role:' + rr.id]);
          }
        }
      }
    }
    // 追踪尚未载入 adapter 内存但已在磁盘完工的 CLI/桌面会话（覆盖夜班后台独立跑完的会话）
    var diskLists = [state.cliConversations || [], state.desktopConversations || []];
    for (var di = 0; di < diskLists.length; di++) {
      var dlist = diskLists[di];
      for (var dj = 0; dj < dlist.length; dj++) {
        var dc = dlist[dj];
        if (!dc || !dc.id) continue;
        var dSelf = Boolean(state.activeSession && state.activeSession.conversationId === dc.id);
        trackOne(dc.id, false, false, '', Number(dc.modifiedMs) || 0, 0, dSelf, dc.projectId || '', dc.projectId ? ['role:' + dc.projectId] : []);
      }
    }
    updateDocumentTitle();
  }

  function buildWorkspaceSessionMap(workspaces) {
    var wsByKey = {};
    var wsByRole = {};
    var map = {};
    for (var i = 0; i < workspaces.length; i++) {
      var ws = workspaces[i];
      wsByKey[normCwdKey(ws.cwd)] = ws.id;
      map[ws.id] = { list: [], byConvKey: {} };
      var rids = ws.roleIds || [ws.id];
      for (var r = 0; r < rids.length; r++) {
        wsByRole[rids[r]] = ws.id;
      }
    }
    var fallbackWsId = workspaces.length ? workspaces[0].id : '';

    function resolveWsId(cwd, projectId) {
      if (cwd) {
        var k = normCwdKey(cwd);
        if (wsByKey[k]) return wsByKey[k];
        var bestId = '';
        var bestLen = -1;
        for (var wi = 0; wi < workspaces.length; wi++) {
          var wk = normCwdKey(workspaces[wi].cwd);
          if (wk && (k === wk || k.indexOf(wk + '/') === 0)) {
            if (wk.length > bestLen) {
              bestId = workspaces[wi].id;
              bestLen = wk.length;
            }
          }
        }
        if (bestId) return bestId;
      }
      if (projectId && wsByRole[projectId]) return wsByRole[projectId];
      return fallbackWsId;
    }

    function upsert(wsId, item) {
      if (!wsId || !map[wsId]) return;
      var bucket = map[wsId];
      var existing = bucket.byConvKey[item.convKey];
      if (!existing) {
        bucket.byConvKey[item.convKey] = item;
        bucket.list.push(item);
      } else {
        if (!existing.sessionId && item.sessionId) existing.sessionId = item.sessionId;
        if (!existing.conversationId && item.conversationId) existing.conversationId = item.conversationId;
        if (!existing.projectId && item.projectId) existing.projectId = item.projectId;
        if (!existing.projectName && item.projectName) existing.projectName = item.projectName;
        // 仅在尚无适配器会话时允许次级列表设置 isRunning；已挂载会话以 state.sessions 实时状态为唯一真源
        if (!existing.sessionId && item.isRunning) existing.isRunning = true;
        if (item.hasError) { existing.hasError = true; existing.errorReason = item.errorReason || existing.errorReason; }
        if (item.isHidden) existing.isHidden = true;
        if (item.processActive) existing.processActive = true;
        if (item.desktopNewer) existing.desktopNewer = true;
        if (item.hasDesktopOrigin) existing.hasDesktopOrigin = true;
        if ((item.sortTs || 0) > (existing.sortTs || 0)) existing.sortTs = item.sortTs;
        if (!existing.preview && item.preview) existing.preview = item.preview;
        if (!existing.modified && item.modified) existing.modified = item.modified;
      }
    }

    // 1. 远程活跃会话（最高优先）
    for (var si = 0; si < state.sessions.length; si++) {
      var s = state.sessions[si];
      if (!s) continue;
      var wsId = resolveWsId(s.cwd, s.projectId);
      var ck = s.conversationId || ('sess:' + s.id);
      upsert(wsId, {
        convKey: ck,
        wsId: wsId,
        sessionId: s.id,
        conversationId: s.conversationId || '',
        source: s.originSource || 'cli',
        projectId: s.projectId || '',
        projectName: s.projectName || '',
        title: s.title || s.projectName || '新对话',
        preview: '',
        modified: formatMsgTime(s.updatedAt),
        sortTs: Number(s.updatedAt) || 0,
        isRunning: s.status === 'running',
        hasError: Boolean(s.hasError || s.status === 'error'),
        errorReason: s.lastTurnError || s.lastTurnStatus || '',
        isHidden: Boolean(s.isHidden),
        processActive: Boolean(s.processActive),
        desktopNewer: Boolean(s.desktopNewer),
        hasDesktopOrigin: Boolean(s.hasDesktopOrigin)
      });
    }

    // 2. CLI 本地历史会话
    for (var ci = 0; ci < state.cliConversations.length; ci++) {
      var cc = state.cliConversations[ci];
      if (!cc || !cc.id) continue;
      var cWsId = resolveWsId(cc.cwd, cc.projectId);
      upsert(cWsId, {
        convKey: cc.id,
        wsId: cWsId,
        sessionId: '',
        conversationId: cc.id,
        source: 'cli',
        projectId: cc.projectId || '',
        projectName: cc.projectName || '',
        title: cc.title || cc.projectName || '(未命名)',
        preview: cc.preview || '',
        modified: cc.modified || '',
        sortTs: Number(cc.modifiedMs) || 0,
        // agy conversations list 的 status=active 仅代表常驻进程保活，不代表当前回合在推理执行
        isRunning: false,
        hasError: false,
        errorReason: '',
        isHidden: Boolean(cc.isHidden),
        processActive: false,
        desktopNewer: Boolean(cc.desktopNewer),
        hasDesktopOrigin: Boolean(cc.hasDesktopOrigin)
      });
    }

    // 3. 桌面端历史会话
    for (var di = 0; di < state.desktopConversations.length; di++) {
      var dc = state.desktopConversations[di];
      if (!dc || !dc.id) continue;
      var dWsId = resolveWsId(dc.cwd, dc.projectId);
      upsert(dWsId, {
        convKey: dc.id,
        wsId: dWsId,
        sessionId: '',
        conversationId: dc.id,
        source: 'app',
        projectId: dc.projectId || '',
        projectName: dc.projectName || '',
        title: dc.title || dc.projectName || '(未命名)',
        preview: dc.preview || '',
        modified: dc.modified || '',
        sortTs: Number(dc.modifiedMs) || 0,
        isRunning: false,
        hasError: false,
        errorReason: '',
        isHidden: Boolean(dc.isHidden),
        processActive: false,
        desktopNewer: Boolean(dc.desktopNewer),
        hasDesktopOrigin: true
      });
    }

    var orderChanged = false;
    for (var mKey in map) {
      if (!map.hasOwnProperty(mKey)) continue;
      // 固定手动顺序：绝不随执行中/新消息自动跳动；首次发现的条目按初始顺序冻结落盘
      var resOrder = applyManualOrder(
        map[mKey].list,
        state.sessOrder[mKey],
        function(it) { return it.convKey; },
        function(a, b) { return (b.sortTs || 0) - (a.sortTs || 0); }
      );
      map[mKey].list = resOrder.ordered;
      if (resOrder.changed) {
        state.sessOrder[mKey] = resOrder.order;
        orderChanged = true;
      }
    }
    if (orderChanged) saveSessOrder();
    return map;
  }

  function renderSessionRowHtml(item, showWsTag) {
    var isActive = Boolean(
      (item.sessionId && item.sessionId === state.activeId) ||
      (item.conversationId && state.activeSession && state.activeSession.conversationId === item.conversationId)
    );
    var warnReason = state.warnConvs[item.convKey] || '';
    var hasWarn = Boolean(!item.isRunning && warnReason);
    var hasUnread = Boolean(!item.isRunning && !hasWarn && !isActive && state.unreadConvs[item.convKey]);
    var dotCls = item.isRunning ? 'dot run' : (hasWarn ? 'dot warn' : (hasUnread ? 'dot unread' : 'dot'));
    var statusTip = item.isRunning ? '执行中...' : (hasWarn ? ('异常/未达：' + warnReason) : (hasUnread ? '响应完成 · 未读' : ''));
    var openAttr = item.sessionId
      ? ('data-open-sess="' + escHtml(item.sessionId) + '"')
      : (item.source === 'app'
          ? ('data-open-desktop="' + escHtml(item.conversationId) + '" data-proj="' + escHtml(item.projectId || '') + '" data-title="' + escHtml(item.title) + '"')
          : ('data-open-cli="' + escHtml(item.conversationId) + '" data-proj="' + escHtml(item.projectId || '') + '" data-title="' + escHtml(item.title) + '"'));

    var badgeHtml = '';
    if (item.isRunning) {
      badgeHtml = '<span class="role-badge-run"><span class="run-word">执行中</span><span class="run-dots"></span></span>';
    } else if (item.isHidden) {
      badgeHtml = '<span class="tag">已隐藏</span>';
    } else if (item.desktopNewer) {
      badgeHtml = '<span class="tag busy" title="桌面端有更新进度">更新</span>';
    } else if (showWsTag && item.wsName) {
      badgeHtml = '<span class="tag">' + escHtml(item.wsName) + '</span>';
    }

    var menuKey = item.convKey || item.sessionId || item.conversationId || '';
    var hasMenuActs = Boolean(menuKey && (item.sessionId || item.conversationId));
    var acts = '';
    if (hasMenuActs) {
      state.sessMenuMap[menuKey] = item;
      acts = '<button class="ws-icon-btn ws-sess-more-btn" type="button" data-sess-menu="' + escHtml(menuKey) + '" title="更多操作">⋮</button>';
    }
    var isMenuOpen = Boolean(menuKey && state.openMenuSessKey === menuKey);

    var fullTip = item.title + (statusTip ? (' · ' + statusTip) : '') + (item.modified ? (' · ' + item.modified) : '');
    return '<div class="ws-sess-row ' + (isActive ? 'active ' : '') + (isMenuOpen ? 'menu-open' : '') + '" draggable="true" data-drag-sess="' + escHtml(menuKey) + '" data-drag-ws-scope="' + escHtml(item.wsId || '') + '" data-sess-row-key="' + escHtml(menuKey) + '" ' + openAttr + ' title="' + escHtml(fullTip) + '">' +
      '<span class="ws-sess-left"><span class="' + dotCls + '"></span><span class="ws-sess-title">' + escHtml(item.title) + '</span></span>' +
      '<span class="ws-sess-right">' + badgeHtml + (acts ? ('<span class="ws-sess-acts">' + acts + '</span>') : '') + '</span>' +
    '</div>';
  }

  function rebuildRoleRecoveryIndex() {
    state.roleRecoveryMap = {};
    state.roleRecoveryBySess = {};
    state.roleRecoveryByConv = {};
    var studios = Array.isArray(state.studios) ? state.studios : [];
    function indexRole(r, fallbackCwd) {
      if (!r || !r.id) return;
      var rec = {
        id: r.id,
        label: r.label || r.shortLabel || r.id,
        shortLabel: r.shortLabel || r.label || r.id,
        title: r.title || r.label || r.id,
        brainName: r.relativeBrainPath || r.brainName || 'SimpleFileBrain',
        relativeBrainPath: r.relativeBrainPath || r.brainName || 'SimpleFileBrain',
        isEmbedded: Boolean(r.isEmbedded),
        recoveryPrompt: r.recoveryPrompt || '',
        cwd: r.cwd || fallbackCwd || '',
        platform: r.platform || 'Antigravity',
        engine: r.engine || (/codex/i.test(r.platform || '') ? 'codex' : (/dsh/i.test(r.platform || '') ? 'dsh' : 'agy')),
        sessionId: r.sessionId || '',
        conversationId: r.conversationId || '',
        source: r.source || 'cli'
      };
      state.roleRecoveryMap[rec.id] = rec;
      if (rec.sessionId) state.roleRecoveryBySess[rec.sessionId] = rec;
      if (rec.conversationId) state.roleRecoveryByConv[rec.conversationId] = rec;
    }
    for (var si = 0; si < studios.length; si++) {
      var st = studios[si];
      var cores = Array.isArray(st.coreRoles) ? st.coreRoles : [];
      for (var ci = 0; ci < cores.length; ci++) indexRole(cores[ci], st.cwd);
      var sps = Array.isArray(st.subprojects) ? st.subprojects : [];
      for (var pi = 0; pi < sps.length; pi++) {
        var spRoles = Array.isArray(sps[pi].roles) ? sps[pi].roles : [];
        for (var ri = 0; ri < spRoles.length; ri++) indexRole(spRoles[ri], st.cwd);
      }
    }
  }

  function renderDrawerLists() {
    updateRoleActivityTracker();
    state.sessMenuMap = {};
    rebuildRoleRecoveryIndex();
    var workspaces = getWorkspacesList();
    var wsMap = buildWorkspaceSessionMap(workspaces);
    var defaultWs = null;
    for (var wi = 0; wi < workspaces.length; wi++) {
      if (workspaces[wi].isDefault) { defaultWs = workspaces[wi]; break; }
    }
    if (!defaultWs && workspaces.length) defaultWs = workspaces[0];
    var hasQuery = Boolean((state.drawerQuery || '').trim());
    var activeWsId = '';
    if (state.activeSession) {
      var actKey = normCwdKey(state.activeSession.cwd);
      for (var aw = 0; aw < workspaces.length; aw++) {
        if (normCwdKey(workspaces[aw].cwd) === actKey) { activeWsId = workspaces[aw].id; break; }
      }
    }

    // 1. 📁 项目视图（标准 AG 模式：纯粹的 工作区 -> 扁平会话，不混入工作室子项目流程）
    var COLLAPSE_LIMIT = 15;
    if (elWsTree) {
      var projHtml = '';
      var visibleWsCnt = 0;
      for (var i = 0; i < workspaces.length; i++) {
        var ws = workspaces[i];
        var rawItems = (wsMap[ws.id] && wsMap[ws.id].list) ? wsMap[ws.id].list : [];
        var wsMatched = matchesFilter(ws.name + ' ' + ws.id + ' ' + ws.cwd);
        var filteredItems = [];
        for (var j = 0; j < rawItems.length; j++) {
          var it = rawItems[j];
          if (wsMatched || matchesFilter(it.title + ' ' + (it.projectName || '') + ' ' + (it.preview || ''))) {
            filteredItems.push(it);
          }
        }
        if (hasQuery && !wsMatched && filteredItems.length === 0) continue;
        visibleWsCnt++;

        var isExpanded = hasQuery
          ? true
          : (state.wsExpanded.hasOwnProperty(ws.id)
              ? Boolean(state.wsExpanded[ws.id])
              : (i === 0 || ws.isDefault || ws.id === activeWsId));
        var showAll = hasQuery || Boolean(state.wsShowAll[ws.id]);
        var visibleCount = showAll ? filteredItems.length : Math.min(filteredItems.length, COLLAPSE_LIMIT);

        var sessHtml = '';
        if (isExpanded) {
          sessHtml += '<div class="ws-sessions">';
          if (filteredItems.length === 0) {
            sessHtml += '<div class="item-sub" style="padding:4px 6px">暂无会话，点右侧 + 新建</div>';
          } else {
            for (var k = 0; k < visibleCount; k++) {
              sessHtml += renderSessionRowHtml(filteredItems[k], false);
            }
            if (!hasQuery && filteredItems.length > COLLAPSE_LIMIT) {
              var remain = filteredItems.length - COLLAPSE_LIMIT;
              sessHtml += '<button class="ws-more-btn" type="button" data-ws-more="' + escHtml(ws.id) + '">' +
                (showAll ? '▴ 收起历史会话' : ('▾ 展开其余 ' + remain + ' 条会话')) + '</button>';
            }
          }
          sessHtml += '</div>';
        }

        projHtml +=
          '<div class="ws-node" data-ws-id="' + escHtml(ws.id) + '">' +
            '<div class="ws-node-head ' + (ws.isDefault ? 'is-default' : '') + '" draggable="true" data-drag-ws="' + escHtml(ws.id) + '" data-ws-toggle="' + escHtml(ws.id) + '" title="' + escHtml(ws.cwd) + '（可拖动调整顺序）">' +
              '<span class="ws-node-left">' +
                '<span class="ws-caret">' + (isExpanded ? '▾' : '▸') + '</span>' +
                '<span>📁</span>' +
                '<span class="ws-node-name">' + escHtml(ws.name) + '</span>' +
                (ws.isDefault ? '<span class="ws-default-pill">默认</span>' : '') +
                '<span class="ws-node-cnt">(' + filteredItems.length + ')</span>' +
              '</span>' +
              '<span class="ws-node-acts">' +
                '<button class="ws-icon-btn" type="button" data-ws-menu="' + escHtml(ws.id) + '" title="更多操作">⋯</button>' +
                '<button class="ws-icon-btn" type="button" data-ws-new-sess="' + escHtml(ws.id) + '" data-ws-proj="' + escHtml(ws.defaultProjectId || ws.id) + '" title="在此工作区新建会话">＋</button>' +
              '</span>' +
            '</div>' +
            sessHtml +
          '</div>';
      }
      if (elCntProj) elCntProj.textContent = String(visibleWsCnt);
      var extHtml = '';
      var hGroups = Array.isArray(state.harnessGroups) ? state.harnessGroups : [];
      if (hGroups.length > 0) {
        var grpBlocks = '';
        for (var hgi = 0; hgi < hGroups.length; hgi++) {
          var hg = hGroups[hgi];
          if (!hg || !Array.isArray(hg.projects) || !hg.projects.length) continue;
          var grpMatches = matchesFilter((hg.name || '') + ' ' + (hg.engine || ''));
          var matchedProjs = [];
          for (var hpi = 0; hpi < hg.projects.length; hpi++) {
            var hp = hg.projects[hpi];
            if (!hp) continue;
            var pMatch = grpMatches || matchesFilter((hp.name || '') + ' ' + (hp.cwd || ''));
            var rawPSess = Array.isArray(hp.sessions) ? hp.sessions : [];
            var pSess = [];
            for (var hsi = 0; hsi < rawPSess.length; hsi++) {
              var hs = rawPSess[hsi];
              if (!hs) continue;
              if (pMatch || matchesFilter((hs.title || '') + ' ' + (hs.conversationId || ''))) {
                pSess.push(hs);
              }
            }
            if (pMatch || pSess.length > 0) {
              matchedProjs.push({ proj: hp, sessions: pSess });
            }
          }
          if (hasQuery && matchedProjs.length === 0) continue;
          var grpOpen = hasQuery ? true : Boolean(state.extGroupExpanded[hg.id]);
          var grpBody = '';
          if (grpOpen) {
            grpBody += '<div class="ext-grp-body">';
            for (var mpi = 0; mpi < matchedProjs.length; mpi++) {
              var mp = matchedProjs[mpi].proj;
              var mpSess = matchedProjs[mpi].sessions;
              var projOpen = hasQuery ? true : Boolean(state.extProjExpanded[mp.id]);
              var pSessHtml = '';
              if (projOpen) {
                pSessHtml += '<div class="ext-proj-sessions">';
                if (mpSess.length === 0) {
                  pSessHtml += '<div class="item-sub" style="padding:3px 4px">暂无历史会话，点右侧 + 新建</div>';
                } else {
                  for (var msi = 0; msi < mpSess.length; msi++) {
                    var ms = mpSess[msi];
                    var isActExt = Boolean(state.activeSession && state.activeSession.conversationId && state.activeSession.conversationId === ms.conversationId);
                    var runDot = ms.running ? '<span class="dot run" style="flex:0 0 auto"></span>' : '';
                    pSessHtml += '<button class="ext-sess-row' + (isActExt ? ' active' : '') + '" type="button" ' +
                      'data-ext-open-sess="' + escHtml(ms.conversationId) + '" ' +
                      'data-ext-engine="' + escHtml(hg.engine) + '" ' +
                      'data-ext-cwd="' + escHtml(ms.cwd || mp.cwd || '') + '" ' +
                      'data-ext-title="' + escHtml(ms.title || mp.name || '') + '" ' +
                      'title="' + escHtml((ms.title || '') + '\n' + (ms.cwd || mp.cwd || '')) + '">' +
                      runDot +
                      '<span class="ext-sess-title">' + escHtml(ms.title || ms.conversationId.slice(0, 14)) + '</span>' +
                    '</button>';
                  }
                }
                pSessHtml += '</div>';
              }
              grpBody += '<div class="ext-proj-node">' +
                '<div class="ext-proj-head" data-ext-proj-toggle="' + escHtml(mp.id) + '" title="' + escHtml(mp.cwd || '') + '">' +
                  '<span class="ext-proj-left">' +
                    '<span class="ws-caret">' + (projOpen ? '▾' : '▸') + '</span>' +
                    '<span class="ext-proj-name">' + escHtml(mp.name || mp.cwd) + '</span>' +
                    '<span class="ext-grp-cnt">(' + mpSess.length + ')</span>' +
                  '</span>' +
                  '<button class="ws-icon-btn" type="button" data-ext-new-sess="' + escHtml(mp.cwd || '') + '" data-ext-engine="' + escHtml(hg.engine) + '" data-ext-name="' + escHtml(mp.name || '') + '" title="在此外部项目目录新建 ' + escHtml(hg.engine.toUpperCase()) + ' 会话">＋</button>' +
                '</div>' +
                pSessHtml +
              '</div>';
            }
            grpBody += '</div>';
          }
          grpBlocks += '<div class="ext-grp-node">' +
            '<div class="ext-grp-head" data-ext-grp-toggle="' + escHtml(hg.id) + '">' +
              '<span class="ext-grp-left">' +
                '<span class="ws-caret">' + (grpOpen ? '▾' : '▸') + '</span>' +
                '<span>' + escHtml(hg.icon || '🔌') + '</span>' +
                '<span>' + escHtml(hg.name || hg.id) + '</span>' +
              '</span>' +
              '<span class="ext-grp-cnt">' + matchedProjs.length + ' 项目 · ' + (hg.sessionCount || 0) + ' 会话</span>' +
            '</div>' +
            grpBody +
          '</div>';
        }
        if (grpBlocks) {
          extHtml = '<div class="ext-harness-sec">' +
            '<div class="ext-harness-sec-lbl"><span>🔌 其他 Harness 已有项目群（只读发现）</span></div>' +
            grpBlocks +
          '</div>';
        }
      }
      elWsTree.innerHTML = (projHtml || '<div class="item-sub" style="padding:10px">暂无项目，点上方「+ 添加项目」挂载目录</div>') + extHtml;
    }

    // 2. 🏢 工作室视图（FT 联邦工作室流程：只展示含 SimpleFileBrain/ 的工作室 -> 中台 / 项目 5 席，状态灯 100% 统一）
    if (elStudioTree) {
      var studioHtml = '';
      var visibleStudioCnt = 0;
      for (var si2 = 0; si2 < workspaces.length; si2++) {
        var sws = workspaces[si2];
        var studioMeta = findStudioMeta(sws.id);
        var subprojects = (studioMeta && Array.isArray(studioMeta.subprojects)) ? studioMeta.subprojects : [];
        if (!studioMeta || (!studioMeta.hasCoreBrain && subprojects.length === 0)) continue;

        // 收集已归属到各项目 5 席的角色会话，避免重复混入「🏛️ 中台 / 核心会话」
        var subRoleSessIds = {};
        var subRoleConvIds = {};
        var subRoleProjIds = {};
        for (var rpi = 0; rpi < subprojects.length; rpi++) {
          var rspRoles = Array.isArray(subprojects[rpi].roles) ? subprojects[rpi].roles : [];
          for (var rri = 0; rri < rspRoles.length; rri++) {
            var rRole = rspRoles[rri];
            if (!rRole) continue;
            if (rRole.sessionId) subRoleSessIds[rRole.sessionId] = true;
            if (rRole.conversationId) subRoleConvIds[rRole.conversationId] = true;
            if (rRole.id) subRoleProjIds[rRole.id] = true;
          }
        }

        var sRawItems = (wsMap[sws.id] && wsMap[sws.id].list) ? wsMap[sws.id].list : [];
        var sWsMatched = matchesFilter(sws.name + ' ' + sws.id + ' ' + sws.cwd);
        var sFilteredItems = [];
        for (var sj = 0; sj < sRawItems.length; sj++) {
          var sit = sRawItems[sj];
          var belongsToSubRole = Boolean(
            (sit.sessionId && subRoleSessIds[sit.sessionId]) ||
            (sit.conversationId && subRoleConvIds[sit.conversationId]) ||
            (sit.projectId && subRoleProjIds[sit.projectId])
          );
          if (!belongsToSubRole && sit.title) {
            for (var subRoleId in subRoleProjIds) {
              if (subRoleProjIds.hasOwnProperty(subRoleId) && sit.title.indexOf(subRoleId) >= 0) {
                belongsToSubRole = true;
                break;
              }
            }
          }
          if (belongsToSubRole) continue;
          if (sWsMatched || matchesFilter(sit.title + ' ' + (sit.projectName || '') + ' ' + (sit.preview || ''))) {
            sFilteredItems.push(sit);
          }
        }

        // 先匹配子项目以决定搜索过滤下是否显示该工作室
        var subHtml = '';
        var matchedSubCnt = 0;
        for (var spi = 0; spi < subprojects.length; spi++) {
          var sp = subprojects[spi];
          var spKey = sws.id + '::' + sp.id;
          var spRelBrain = sp.relativeBrainPath || sp.brainName || (sp.id + '/SimpleFileBrain');
          var spMatched = sWsMatched || matchesFilter(sp.id + ' ' + sp.label + ' ' + spRelBrain);
          var spRoles = Array.isArray(sp.roles) ? sp.roles : [];
          var matchedRoles = [];
          for (var sri = 0; sri < spRoles.length; sri++) {
            var sr = spRoles[sri];
            if (spMatched || matchesFilter(sr.id + ' ' + sr.label + ' ' + sr.shortLabel + ' ' + sr.title)) {
              matchedRoles.push(sr);
            }
          }
          if (hasQuery && !spMatched && matchedRoles.length === 0) continue;
          matchedSubCnt++;

          // 统一汇聚项目 5 席实时状态（完全以旗下 Agent 真实状态为准：工作中 > 黄点出错 > 绿点完成未读 > 灰点待命）
          var spAnyRunning = false;
          var spAnyWarn = false;
          var spAnyUnread = false;
          for (var srk = 0; srk < spRoles.length; srk++) {
            var rAll = spRoles[srk];
            if (!rAll) continue;
            var rAllKey = rAll.conversationId || (rAll.sessionId ? ('sess:' + rAll.sessionId) : ('role:' + rAll.id));
            var rAllSessKey = rAll.sessionId ? ('sess:' + rAll.sessionId) : '';
            var rAllActive = Boolean(
              (rAll.sessionId && rAll.sessionId === state.activeId) ||
              (rAll.conversationId && state.activeSession && state.activeSession.conversationId === rAll.conversationId) ||
              (state.activeSession && state.activeSession.projectId === rAll.id)
            );
            if (rAll.isRunning) spAnyRunning = true;
            else if (state.warnConvs[rAllKey] || (rAllSessKey && state.warnConvs[rAllSessKey])) spAnyWarn = true;
            else if (!rAllActive && (state.unreadConvs[rAllKey] || (rAllSessKey && state.unreadConvs[rAllSessKey]))) spAnyUnread = true;
          }
          var spDot = spAnyRunning ? 'dot run' : (spAnyWarn ? 'dot warn' : (spAnyUnread ? 'dot unread' : 'dot'));
          var spPillCls = spAnyRunning ? 'running' : (spAnyWarn ? 'warn' : (spAnyUnread ? 'unread' : ''));
          var spPillTxt = spAnyRunning ? '工作中' : (spAnyWarn ? '出错' : (spAnyUnread ? '完成' : '待命'));

          var spOpen = hasQuery ? true : Boolean(state.subprojExpanded[spKey]);
          var rolesHtml = '';
          if (spOpen) {
            rolesHtml += '<div class="fed-sub-roles">';
            for (var rk = 0; rk < matchedRoles.length; rk++) {
              var rr = matchedRoles[rk];
              var rConvKey = rr.conversationId || (rr.sessionId ? ('sess:' + rr.sessionId) : ('role:' + rr.id));
              var rSessKey2 = rr.sessionId ? ('sess:' + rr.sessionId) : '';
              var rActive = Boolean(
                (rr.sessionId && rr.sessionId === state.activeId) ||
                (rr.conversationId && state.activeSession && state.activeSession.conversationId === rr.conversationId) ||
                (state.activeSession && state.activeSession.projectId === rr.id)
              );
              var rWarnReason = state.warnConvs[rConvKey] || (rSessKey2 ? state.warnConvs[rSessKey2] : '') || '';
              var rHasWarn = Boolean(!rr.isRunning && rWarnReason);
              var rHasUnread = Boolean(!rr.isRunning && !rHasWarn && !rActive && (state.unreadConvs[rConvKey] || (rSessKey2 && state.unreadConvs[rSessKey2])));
              var rDot = rr.isRunning ? 'dot run' : (rHasWarn ? 'dot warn' : (rHasUnread ? 'dot unread' : 'dot'));
              var rStatusTip = rr.isRunning ? '执行中...' : (rHasWarn ? ('异常/出错：' + rWarnReason) : (rHasUnread ? '响应完成 · 未读' : '待命'));
              var rRightStatus = rr.isRunning
                ? '<span class="role-badge-run"><span class="run-word">执行中</span><span class="run-dots"></span></span>'
                : '<span class="fed-role-tag">' + (rr.hasSession ? '就绪' : '按需') + '</span>';
              var rIsCodex = Boolean(rr.engine === 'codex' || /codex/i.test(rr.platform || ''));
              var rIsDsh = !rIsCodex && Boolean(rr.engine === 'dsh' || /dsh/i.test(rr.platform || ''));
              var rDshTag = rIsCodex
                ? '<span class="fed-codex-pill" title="OpenAI Codex CLI 引擎驱动">CODEX</span>'
                : (rIsDsh ? '<span class="fed-dsh-pill" title="DSH (DeepSeek) 引擎驱动">DSH</span>' : '');
              rolesHtml += '<div class="fed-role-row ' + (rActive ? 'active' : '') + '" ' +
                'data-open-fed-role="' + escHtml(rr.id) + '" ' +
                'data-fed-sess="' + escHtml(rr.sessionId || '') + '" ' +
                'data-fed-conv="' + escHtml(rr.conversationId || '') + '" ' +
                'data-fed-conv-key="' + escHtml(rConvKey) + '" ' +
                'data-fed-source="' + escHtml(rr.source || 'cli') + '" ' +
                'data-fed-title="' + escHtml(rr.title || rr.label) + '" ' +
                'data-fed-cwd="' + escHtml(rr.cwd || sws.cwd) + '" ' +
                'data-fed-platform="' + escHtml(rr.platform || 'Antigravity') + '" ' +
                'title="' + escHtml(rr.label + ' (' + rr.id + (rIsCodex ? ' · Codex' : (rIsDsh ? ' · DSH' : '')) + ') · ' + rStatusTip) + '">' +
                '<span class="fed-role-left"><span class="' + rDot + '"></span><span class="fed-role-name">' + escHtml(rr.shortLabel || rr.label) + '</span>' + rDshTag + '</span>' +
                '<span class="fed-role-right">' +
                  '<button class="ws-icon-btn fed-role-recover" type="button" data-recover-role="' + escHtml(rr.id) + '" title="按身份找回记忆（预填口令，不自动发送）">🧠</button>' +
                  rRightStatus +
                '</span>' +
              '</div>';
            }
            rolesHtml += '</div>';
          }
          var spAllCodex = spRoles.length > 0 && spRoles.every(function(x) { return x && (x.engine === 'codex' || /codex/i.test(x.platform || '')); });
          var spAllDsh = !spAllCodex && spRoles.length > 0 && spRoles.every(function(x) { return x && (x.engine === 'dsh' || /dsh/i.test(x.platform || '')); });
          var spDshTag = spAllCodex
            ? '<span class="fed-codex-pill" title="Codex 驱动项目">CODEX</span>'
            : (spAllDsh ? '<span class="fed-dsh-pill" title="DSH 驱动项目">DSH</span>' : '');
          var spBrainTag = sp.isEmbedded ? ' (项目内嵌大脑)' : (sp.hasGit ? ' (外置大脑·Git)' : ' (外置大脑)');
          subHtml += '<div class="fed-sub-node" data-subproj-id="' + escHtml(sp.id) + '" data-brain-rel="' + escHtml(spRelBrain) + '">' +
            '<div class="fed-sub-head" data-subproj-toggle="' + escHtml(spKey) + '" title="' + escHtml(sp.label + ' · ' + spRelBrain + spBrainTag) + '">' +
              '<span class="fed-sub-left">' +
                '<span class="ws-caret">' + (spOpen ? '▾' : '▸') + '</span>' +
                '<span class="' + spDot + '"></span>' +
                '<span>🎮</span>' +
                '<span class="fed-sub-name">' + escHtml(sp.label) + '</span>' +
                spDshTag +
              '</span>' +
              '<span class="fed-sub-right">' +
                '<span class="fed-state-pill ' + spPillCls + '">' + spPillTxt + '</span>' +
                '<span class="ws-node-cnt">(' + spRoles.length + ')</span>' +
              '</span>' +
            '</div>' +
            rolesHtml +
          '</div>';
        }

        if (hasQuery && !sWsMatched && sFilteredItems.length === 0 && matchedSubCnt === 0) continue;
        visibleStudioCnt++;

        var sIsExpanded = hasQuery
          ? true
          : (state.wsExpanded.hasOwnProperty(sws.id)
              ? Boolean(state.wsExpanded[sws.id])
              : (visibleStudioCnt === 1 || sws.isDefault || sws.id === activeWsId));
        var sShowAll = hasQuery || Boolean(state.wsShowAll[sws.id]);
        var sVisibleCount = sShowAll ? sFilteredItems.length : Math.min(sFilteredItems.length, COLLAPSE_LIMIT);

        var stBodyHtml = '';
        if (sIsExpanded) {
          stBodyHtml += '<div class="ws-sessions">';
          var coreHidden = Boolean(!hasQuery && state.coreCollapsed[sws.id]);
          stBodyHtml += '<div class="fed-sec-hdr" data-core-toggle="' + escHtml(sws.id) + '">' +
            '<span>' + (coreHidden ? '▸' : '▾') + ' 🏛️ 中台 / 核心会话</span>' +
            '<span class="ws-node-cnt">(' + sFilteredItems.length + ')</span>' +
          '</div>';
          if (!coreHidden) {
            if (sFilteredItems.length === 0) {
              stBodyHtml += '<div class="item-sub" style="padding:4px 6px">暂无中台会话，点右侧 + 新建</div>';
            } else {
              for (var sk = 0; sk < sVisibleCount; sk++) {
                stBodyHtml += renderSessionRowHtml(sFilteredItems[sk], false);
              }
              if (!hasQuery && sFilteredItems.length > COLLAPSE_LIMIT) {
                var sRemain = sFilteredItems.length - COLLAPSE_LIMIT;
                stBodyHtml += '<button class="ws-more-btn" type="button" data-ws-more="' + escHtml(sws.id) + '">' +
                  (sShowAll ? '▴ 收起历史会话' : ('▾ 展开其余 ' + sRemain + ' 条会话')) + '</button>';
              }
            }
          }
          if (matchedSubCnt > 0) {
            stBodyHtml += '<div class="fed-sec-hdr" style="cursor:default">' +
              '<span>🎮 项目</span>' +
              '<span class="ws-node-cnt">(' + matchedSubCnt + ')</span>' +
            '</div><div class="fed-sub-wrap">' + subHtml + '</div>';
          }
          stBodyHtml += '</div>';
        }

        studioHtml +=
          '<div class="ws-node" data-ws-id="' + escHtml(sws.id) + '">' +
            '<div class="ws-node-head ' + (sws.isDefault ? 'is-default' : '') + '" draggable="true" data-drag-ws="' + escHtml(sws.id) + '" data-ws-toggle="' + escHtml(sws.id) + '" title="' + escHtml(sws.cwd) + '（工作室）">' +
              '<span class="ws-node-left">' +
                '<span class="ws-caret">' + (sIsExpanded ? '▾' : '▸') + '</span>' +
                '<span>🏢</span>' +
                '<span class="ws-node-name">' + escHtml(sws.name) + '</span>' +
                (sws.isDefault ? '<span class="ws-default-pill">默认</span>' : '') +
                '<span class="ws-node-cnt">(' + subprojects.length + ' 项目)</span>' +
              '</span>' +
              '<span class="ws-node-acts">' +
                '<button class="ws-icon-btn" type="button" data-ws-menu="' + escHtml(sws.id) + '" title="更多操作">⋯</button>' +
                '<button class="ws-icon-btn" type="button" data-ws-new-sess="' + escHtml(sws.id) + '" data-ws-proj="' + escHtml(sws.defaultProjectId || sws.id) + '" title="在此工作室新建会话">＋</button>' +
              '</span>' +
            '</div>' +
            stBodyHtml +
          '</div>';
      }
      if (elCntStudios) elCntStudios.textContent = String(visibleStudioCnt);
      elStudioTree.innerHTML = studioHtml || '<div class="item-sub" style="padding:10px">暂未导入工作室，点上方「📂 导入工作室」选择含 SimpleFileBrain/ 的目录</div>';
    }

    // 2. ⚡ 角色直达视图（绑定当前默认工作区的全部会话，支持一键切换「全部工作区」）
    if (elBtnQuickDefault && elBtnQuickAll) {
      elBtnQuickDefault.textContent = '★ ' + (defaultWs ? defaultWs.name : '默认工作区');
      elBtnQuickDefault.className = state.quickScope === 'default' ? 'quick-scope-btn active' : 'quick-scope-btn';
      elBtnQuickAll.className = state.quickScope === 'all' ? 'quick-scope-btn active' : 'quick-scope-btn';
    }
    if (elRoleQuickList) {
      var quickItems = [];
      if (state.quickScope === 'all') {
        for (var qwi = 0; qwi < workspaces.length; qwi++) {
          var qws = workspaces[qwi];
          var ql = (wsMap[qws.id] && wsMap[qws.id].list) ? wsMap[qws.id].list : [];
          for (var qi = 0; qi < ql.length; qi++) {
            var copyItem = Object.assign({}, ql[qi], { wsName: qws.name });
            quickItems.push(copyItem);
          }
        }
      } else if (defaultWs && wsMap[defaultWs.id]) {
        quickItems = wsMap[defaultWs.id].list.slice();
      }

      var rHtml = '';
      var rCnt = 0;
      for (var ri = 0; ri < quickItems.length; ri++) {
        var qit = quickItems[ri];
        if (!matchesFilter(qit.title + ' ' + (qit.projectName || '') + ' ' + (qit.wsName || ''))) continue;
        rCnt++;
        rHtml += renderSessionRowHtml(qit, state.quickScope === 'all');
      }
      if (matchesFilter('FeiTuCart 废土狂飙 DSH')) {
        rCnt++;
        rHtml += '<a class="role-quick-row" style="margin-top:6px" href="/"><span class="role-quick-left"><span class="dot"></span><span class="role-quick-name">废土狂飙 (DSH)</span></span><span class="tag">DSH</span></a>';
      }
      if (elCntRoles) elCntRoles.textContent = String(rCnt);
      elRoleQuickList.innerHTML = rHtml || '<div class="item-sub" style="padding:10px">默认工作区暂无会话</div>';
    }
  }

  function closeSse() {
    if (state.es) {
      try { state.es.close(); } catch (e) {}
      state.es = null;
    }
    state.sseConnected = false;
  }

  function findMsg(id) {
    if (!state.activeSession || !state.activeSession.messages) return null;
    var arr = state.activeSession.messages;
    for (var i = arr.length - 1; i >= 0; i--) {
      if (arr[i].id === id) return arr[i];
    }
    return null;
  }

  function pushLiveMessage(msg, forceScroll) {
    if (!state.activeSession || !msg) return;
    if (findMsg(msg.id)) return;
    var wasAtTail = isAtWindowTail();
    var near = isNearBottom();
    state.win.totalMessages += 1;
    if (!wasAtTail) {
      state.win.hasUnreadBelow = true;
      if (forceScroll) {
        jumpToLatestTail();
      } else {
        updateJumpBtn();
      }
      return;
    }
    // 用户正在上方阅读历史消息且非主动发送时，不裁剪头部 DOM 也不跳到底部，稳稳停在当前阅读位置并提示「有新消息 · 回到底部」
    var keepReadingPos = !forceScroll && !near;
    var readAnchor = keepReadingPos ? captureVisibleAnchor(false) : null;
    state.activeSession.messages.push(msg);
    state.win.windowEnd = state.win.totalMessages;
    var trimmed = false;
    if (!keepReadingPos && state.activeSession.messages.length > state.win.maxRendered) {
      trimExcessHeadForSliding();
      trimmed = true;
    }
    if (trimmed || elChatStream.querySelector('.empty')) {
      renderChat(forceScroll, readAnchor);
      if (keepReadingPos) {
        state.win.hasUnreadBelow = true;
        updateJumpBtn();
      }
    } else {
      var globalIdx = state.win.windowStart + state.activeSession.messages.length - 1;
      var wrap = document.createElement('div');
      wrap.innerHTML = renderSingleMsgHtml(msg, globalIdx);
      if (wrap.firstChild) {
        elChatStream.appendChild(wrap.firstChild);
        if (state.search.open && state.search.query) applySearchHighlights(wrap.firstChild);
      }
      if (keepReadingPos) {
        state.win.hasUnreadBelow = true;
        updateJumpBtn();
      } else {
        scrollToBottom(forceScroll || near);
      }
    }
  }

  function findMsgIndex(id) {
    if (!state.activeSession || !state.activeSession.messages) return -1;
    var arr = state.activeSession.messages;
    for (var i = arr.length - 1; i >= 0; i--) {
      if (arr[i].id === id) return i;
    }
    return -1;
  }

  function getCachedSessionEntry(sid) {
    if (!sid || !state.sessionCache || !state.sessionCache[sid]) return null;
    return state.sessionCache[sid];
  }

  function putCachedSessionEntry(sid, snap, outline) {
    if (!sid || !snap) return;
    var prev = state.sessionCache[sid];
    state.sessionCache[sid] = {
      snap: snap,
      outline: outline !== undefined ? outline : (prev ? prev.outline : null),
      ts: Date.now()
    };
    var nextOrder = [];
    for (var i = 0; i < state.sessionCacheOrder.length; i++) {
      if (state.sessionCacheOrder[i] !== sid) nextOrder.push(state.sessionCacheOrder[i]);
    }
    nextOrder.push(sid);
    while (nextOrder.length > 12) {
      var evict = nextOrder.shift();
      delete state.sessionCache[evict];
    }
    state.sessionCacheOrder = nextOrder;
  }

  function buildSessionSnapDigest(snap) {
    if (!snap) return '';
    var msgs = Array.isArray(snap.messages) ? snap.messages : [];
    var last = msgs.length ? msgs[msgs.length - 1] : null;
    var lastToolCnt = last
      ? ((last.toolSummary && last.toolSummary.count) || (Array.isArray(last.tools) ? last.tools.length : 0))
      : 0;
    return [
      snap.status || '',
      snap.title || '',
      snap.totalMessages || msgs.length,
      snap.windowStart || 0,
      snap.windowEnd || msgs.length,
      last ? (last.id || '') : '',
      last ? (last.status || '') : '',
      last ? String(last.text || '').length : 0,
      lastToolCnt
    ].join('|');
  }

  function renderSwitchingSkeleton(sid) {
    state.renderedSessionId = '';
    var knownTitle = '';
    for (var i = 0; i < state.sessions.length; i++) {
      if (state.sessions[i] && state.sessions[i].id === sid) {
        knownTitle = state.sessions[i].title || state.sessions[i].projectName || '';
        break;
      }
    }
    if (knownTitle && elHdrTitle) elHdrTitle.textContent = knownTitle;
    if (elHdrSub) elHdrSub.textContent = '正在加载会话...';
    if (elChatStream) {
      elChatStream.innerHTML =
        '<div class="chat-loading-skel">' +
          '<div class="skel-card"><div class="skel-line" style="width:36%"></div><div class="skel-line" style="width:88%"></div><div class="skel-line" style="width:68%"></div></div>' +
          '<div class="skel-card"><div class="skel-line" style="width:42%"></div><div class="skel-line" style="width:94%"></div><div class="skel-line" style="width:78%"></div><div class="skel-line" style="width:52%"></div></div>' +
        '</div>';
    }
  }

  function hasMsgIdInList(msgs, mid) {
    if (!mid || !Array.isArray(msgs)) return false;
    for (var i = 0; i < msgs.length; i++) {
      if (msgs[i] && msgs[i].id === mid) return true;
    }
    return false;
  }

  function applyLoadedSessionPayload(sid, snap, outline, isSwrRefresh, renderOpts) {
    if (!snap || sid !== state.activeId) return;
    var opts = renderOpts || {};
    if (opts.profile) {
      mergeServerSessionProfile(sid, opts.profile, snap);
      if (!isSwrRefresh && elInput && !elInput.value) {
        restoreSessionDraft(sid);
      }
    }

    // 门禁 4：若当前正在切换锁定、正在加载历史切片、或用户正停留在历史滑动窗口，
    // 后台 SWR 静默刷新绝不覆盖当前窗口与滚动位置，只同步状态/标题/大纲/底部未读角标。
    if (isSwrRefresh && (state.switchingLock || state.win.loading || (state.activeSession && !isAtWindowTail()))) {
      if (state.activeSession && state.activeSession.id === sid) {
        var swrTotal = typeof snap.totalMessages === 'number'
          ? snap.totalMessages
          : (Array.isArray(snap.messages) ? snap.messages.length : state.win.totalMessages);
        if (swrTotal > state.win.totalMessages) {
          state.win.totalMessages = swrTotal;
          state.win.hasUnreadBelow = true;
        }
        state.activeSession.status = snap.status;
        state.activeSession.title = snap.title;
        if (Array.isArray(snap.pendingQueue)) state.activeSession.pendingQueue = snap.pendingQueue;
        if (typeof snap.queuePaused === 'boolean') state.activeSession.queuePaused = snap.queuePaused;
        if (snap.lastActivityTs) state.activeSession.lastActivityTs = snap.lastActivityTs;
        markServerConnected();
        updateHeader();
        syncActiveSessionIntoList();
        updateJumpBtn();
      }
      if (outline) applyOutlineData(outline);
      return;
    }

    var prevDigest = isSwrRefresh ? buildSessionSnapDigest(state.activeSession) : '';
    var nextDigest = buildSessionSnapDigest(snap);
    putCachedSessionEntry(sid, snap, outline !== undefined ? outline : undefined);
    if (isSwrRefresh && prevDigest && prevDigest === nextDigest) {
      if (outline && (!state.outline.turns || state.outline.turns.length !== (outline.turns || []).length)) {
        applyOutlineData(outline);
      }
      return;
    }

    // 决定渲染后的滚动行为：后台切回/SWR刷新/跨端恢复均优先尊重该会话独立配置文件的阅读锚点
    var restoreAnchorObj = null;
    var needAroundIdx = -1;
    var shouldScrollBottom = true;
    if (opts.preserveScroll) {
      if (opts.anchor && !opts.anchor.atBottom) {
        restoreAnchorObj = opts.anchor;
        shouldScrollBottom = false;
      }
    } else if (isSwrRefresh && state.activeSession && state.renderedSessionId === sid && !isNearBottom()) {
      restoreAnchorObj = captureReadingAnchor();
      shouldScrollBottom = false;
    } else if (!isSwrRefresh) {
      var savedPos = loadSessionScrollPos(sid, snap);
      if (savedPos && !savedPos.atBottom) {
        if (hasMsgIdInList(snap.messages, savedPos.mid)) {
          restoreAnchorObj = savedPos;
          shouldScrollBottom = false;
        } else if (typeof savedPos.idx === 'number' && savedPos.idx >= 0) {
          var nextWinStart = typeof snap.windowStart === 'number'
            ? snap.windowStart
            : Math.max(0, (typeof snap.totalMessages === 'number' ? snap.totalMessages : (snap.messages || []).length) - (snap.messages || []).length);
          if (savedPos.idx < nextWinStart) {
            restoreAnchorObj = savedPos;
            needAroundIdx = savedPos.idx;
            shouldScrollBottom = false;
          }
        }
      }
    }

    state.activeSession = snap;
    syncWindowMetaFromPayload(snap);
    var snapActTs = Math.max(Number(snap.lastActivityTs) || 0, Number(snap.lastTurnTs) || 0);
    var snapConvKey = snap.conversationId || ('sess:' + sid);
    if (!document.hidden && snap.status !== 'running' && snapActTs > getEffectiveReadAckTs(snapConvKey, ['sess:' + sid])) {
      acknowledgeSessionAlerts(sid, snapActTs);
    }
    state.win.lastSlideAt = Date.now() + 350;
    markServerConnected();
    updateHeader();
    syncActiveSessionIntoList();

    // 门禁 3：若记忆锚点在更早的历史窗口，先保持切换锁并一步拉取 around 切片后再渲染，彻底消除二次大跳与末尾误写
    if (needAroundIdx >= 0 && !state.win.loading) {
      var restoreSeq = state.switchSeq;
      state.switchingLock = true;
      state.renderedSessionId = '';
      state.win.loading = true;
      if (outline) applyOutlineData(outline);
      else loadSessionOutline(sid);
      api('GET', '/ag/api/sessions/' + encodeURIComponent(sid) + '/messages?around=' + needAroundIdx + '&limit=' + state.win.windowSize + '&compactTools=1')
        .then(function(d) {
          state.win.loading = false;
          if (restoreSeq !== state.switchSeq || sid !== state.activeId || !state.activeSession) return;
          if (d && Array.isArray(d.messages) && d.messages.length) {
            state.activeSession.messages = d.messages;
            syncWindowMetaFromPayload(d);
            putCachedSessionEntry(sid, state.activeSession, undefined);
          }
          state.win.lastSlideAt = Date.now() + 350;
          state.suppressScrollSaveUntil = Date.now() + 300;
          renderChat(false, restoreAnchorObj);
          state.switchingLock = false;
          if (state.search.open && state.search.query) runChatSearch();
        })
        .catch(function() {
          state.win.loading = false;
          if (restoreSeq !== state.switchSeq || sid !== state.activeId || !state.activeSession) return;
          state.suppressScrollSaveUntil = Date.now() + 300;
          renderChat(true);
          state.switchingLock = false;
        });
      if (elHandoffMask.className.indexOf('open') >= 0) loadHandoffDoc();
      syncFilesPanelOnSessionChange();
      return;
    }

    state.suppressScrollSaveUntil = Date.now() + 260;
    if (restoreAnchorObj) {
      renderChat(false, restoreAnchorObj);
    } else {
      renderChat(shouldScrollBottom);
    }
    state.switchingLock = false;
    if (outline) {
      applyOutlineData(outline);
    } else {
      loadSessionOutline(sid);
    }
    if (state.search.open && state.search.query) runChatSearch();
    if (elHandoffMask.className.indexOf('open') >= 0) loadHandoffDoc();
    syncFilesPanelOnSessionChange();
  }

  function connectSession(sid, preloaded, opts) {
    var connectOpts = opts || {};
    var prevSid = state.activeId;
    var isSameSessionReconnect = Boolean(connectOpts.preserveScroll && prevSid === sid && state.activeSession && state.renderedSessionId === sid);
    // 门禁 1 & 2：切换前立刻取消挂起定时器并把旧会话位置/草稿实锤落盘，再拉上 switchingLock 清空旧 DOM 归属，杜绝串写
    cancelPendingScrollPosSave();
    if (prevSid && prevSid !== sid) {
      saveSessionScrollPos(prevSid, false, true, false);
      saveSessionDraft(prevSid);
      flushSessionProfileSync(prevSid, false);
      if (state.activeSession && state.activeSession.id === prevSid) {
        putCachedSessionEntry(prevSid, state.activeSession, undefined);
      }
    }
    var reconnectAnchor = isSameSessionReconnect ? captureReadingAnchor() : null;
    if (isSameSessionReconnect) {
      saveSessionScrollPos(sid, false, false, false);
    }
    flushPendingDelta();
    closeSse();
    if (!isSameSessionReconnect) {
      state.switchingLock = true;
      state.renderedSessionId = '';
      state.activeSession = null;
    }
    state.activeId = sid;
    var seq = ++state.switchSeq;
    acknowledgeSessionAlerts(sid);
    if (!isSameSessionReconnect) {
      state.attachments = [];
      state.queueEditId = '';
      state.queueExpanded = {};
      state.queueRenderSig = '';
      renderAttachmentsBar();
      renderPendingQueue(true);
      state.win.loading = false;
      state.win.hasUnreadBelow = false;
      state.search.matches = [];
      state.search.activeIdx = -1;
      state.search.focusMsgId = '';
      if (state.search.open) renderSearchResultsList();
      restoreSessionDraft(sid);
    }
    try { localStorage.setItem('ag_last_session', sid); } catch (e) {}

    var cachedEntry = getCachedSessionEntry(sid);
    if (isSameSessionReconnect) {
      // 同会话后台切回/闪断静默重连：绝不闪骨架屏，也不把用户阅读位置强拉回底部
      api('GET', '/ag/api/sessions/' + encodeURIComponent(sid) + '?limit=' + state.win.windowSize + '&compactTools=1&withOutline=1')
        .then(function(d) {
          if (seq !== state.switchSeq || sid !== state.activeId || !d || !d.session) return;
          if (d.profile) mergeServerSessionProfile(sid, d.profile, d.session);
          if (!isAtWindowTail()) {
            // 用户正在翻看更早的历史滑动窗口：原地保持窗口与滚动位置，仅同步元数据与新消息角标
            var nextTotal = typeof d.session.totalMessages === 'number'
              ? d.session.totalMessages
              : (Array.isArray(d.session.messages) ? d.session.messages.length : state.win.totalMessages);
            if (nextTotal > state.win.totalMessages) {
              state.win.totalMessages = nextTotal;
              state.win.hasUnreadBelow = true;
            }
            state.activeSession.status = d.session.status;
            state.activeSession.title = d.session.title;
            if (Array.isArray(d.session.pendingQueue)) state.activeSession.pendingQueue = d.session.pendingQueue;
            if (typeof d.session.queuePaused === 'boolean') state.activeSession.queuePaused = d.session.queuePaused;
            if (d.session.lastActivityTs) state.activeSession.lastActivityTs = d.session.lastActivityTs;
            markServerConnected();
            updateHeader();
            syncActiveSessionIntoList();
            updateJumpBtn();
            if (d.outline) applyOutlineData(d.outline);
            return;
          }
          applyLoadedSessionPayload(sid, d.session, d.outline || null, true, {
            preserveScroll: true,
            anchor: reconnectAnchor,
            profile: d.profile || null
          });
        })
        .catch(function() {});
    } else if (preloaded && preloaded.session) {
      applyLoadedSessionPayload(sid, preloaded.session, preloaded.outline || null, false, { profile: preloaded.profile || null });
    } else if (cachedEntry && cachedEntry.snap) {
      // 0ms 瞬切已缓存会话，同时后台走 Brotli 静默刷新最新增量（SWR）
      applyLoadedSessionPayload(sid, cachedEntry.snap, cachedEntry.outline || null, false);
      api('GET', '/ag/api/sessions/' + encodeURIComponent(sid) + '?limit=' + state.win.windowSize + '&compactTools=1&withOutline=1')
        .then(function(d) {
          if (seq !== state.switchSeq || sid !== state.activeId || !d || !d.session) return;
          applyLoadedSessionPayload(sid, d.session, d.outline || null, true, { profile: d.profile || null });
        })
        .catch(function() {});
    } else {
      clearQaOutline();
      renderSwitchingSkeleton(sid);
      // 单次 Brotli/Gzip 请求同时拉取精简窗口 + 大纲 + 逐会话配置（0 额外 RTT）
      api('GET', '/ag/api/sessions/' + encodeURIComponent(sid) + '?limit=' + state.win.windowSize + '&compactTools=1&withOutline=1')
        .then(function(d) {
          if (seq !== state.switchSeq || sid !== state.activeId || !d || !d.session) return;
          applyLoadedSessionPayload(sid, d.session, d.outline || null, false, { profile: d.profile || null });
        })
        .catch(function(err) {
          if (seq !== state.switchSeq || sid !== state.activeId) return;
          state.switchingLock = false;
          showToast('加载会话失败：' + (err && err.message ? err.message : '网络异常'), 3500);
        });
    }

    // 轻量 SSE 仅订阅实时流式事件（跳过未压缩大快照）
    var es = new EventSource('/ag/api/sessions/' + encodeURIComponent(sid) + '/events?skipSnapshot=1');
    state.es = es;

    es.onopen = function() {
      state.sseConnected = true;
      markServerConnected();
      updateHeader();
    };
    es.onerror = function() {
      state.sseConnected = false;
      scheduleServerDisconnected('正在重连本地网关 (dsh-remote)...');
      updateHeader();
    };

    es.addEventListener('snapshot', function(e) {
      try {
        var snap = JSON.parse(e.data);
        state.sseConnected = true;
        var snapOpts = (state.activeSession && !isNearBottom())
          ? { preserveScroll: true, anchor: captureReadingAnchor() }
          : null;
        applyLoadedSessionPayload(sid, snap, undefined, false, snapOpts);
      } catch (err) {}
    });

    es.addEventListener('init', function(e) {
      try {
        var d = JSON.parse(e.data);
        if (state.activeSession) {
          if (d.conversationId) state.activeSession.conversationId = d.conversationId;
          if (d.model) state.activeSession.model = d.model;
          updateHeader();
        }
      } catch (err) {}
    });

    es.addEventListener('user', function(e) {
      try {
        var d = JSON.parse(e.data);
        if (!state.activeSession) return;
        if (d.session) {
          state.activeSession.status = d.session.status;
          state.activeSession.title = d.session.title;
        }
        updateHeader();
        // SSE 收到后台新工单/外部派发消息时不强制跳底：停留上方阅读则保持原位并提示「回到底部」，已在底部才自动跟随
        if (d.message) pushLiveMessage(d.message, false);
        if (d.assistantMessage) pushLiveMessage(d.assistantMessage, false);
        syncActiveSessionIntoList();
        loadSessionOutline(sid);
      } catch (err) {}
    });

    es.addEventListener('delta', function(e) {
      try {
        var d = JSON.parse(e.data);
        if (!state.activeSession) return;
        var idx = findMsgIndex(d.messageId);
        var m = idx >= 0 ? state.activeSession.messages[idx] : null;
        if (!m) {
          m = { id: d.messageId, role: 'assistant', text: d.textDelta || '', tools: [], subagents: [], status: 'RUNNING', error: '', durationSeconds: typeof d.durationSeconds === 'number' ? d.durationSeconds : 0, usage: d.usage || null, ts: Date.now(), origin: 'cli' };
          pushLiveMessage(m, false);
          return;
        }
        if (d.textDelta) m.text += d.textDelta;
        if (d.usage) m.usage = d.usage;
        if (typeof d.durationSeconds === 'number') m.durationSeconds = d.durationSeconds;
        scheduleDeltaFlush(m, state.win.windowStart + idx);
      } catch (err) {}
    });

    es.addEventListener('tool', function(e) {
      try {
        flushPendingDelta();
        var d = JSON.parse(e.data);
        if (!state.activeSession) return;
        var idx = findMsgIndex(d.messageId);
        var m = idx >= 0 ? state.activeSession.messages[idx] : null;
        if (!m) {
          m = { id: d.messageId, role: 'assistant', text: '', tools: [d.tool], toolSummary: summarizeToolsClient([d.tool], null), subagents: [], status: 'RUNNING', error: '', durationSeconds: 0, usage: null, ts: Date.now(), origin: 'cli' };
          pushLiveMessage(m, false);
          return;
        }
        if (!Array.isArray(m.tools)) m.tools = [];
        var found = false;
        for (var i = 0; i < m.tools.length; i++) {
          if (m.tools[i].stepIndex === d.tool.stepIndex) { m.tools[i] = d.tool; found = true; break; }
        }
        if (!found) m.tools.push(d.tool);
        var prevSum = summarizeToolsClient(m.tools, m.toolSummary);
        var nextSum = summarizeToolsClient(m.tools, null);
        m.toolSummary = {
          count: Math.max(prevSum.count, nextSum.count),
          runningName: nextSum.runningName,
          permBlocked: Boolean(prevSum.permBlocked || nextSum.permBlocked),
          stepProgress: nextSum.stepProgress || prevSum.stepProgress || null
        };
        updateSingleMessageDom(m, state.win.windowStart + idx, false);
      } catch (err) {}
    });

    es.addEventListener('result', function(e) {
      try {
        flushPendingDelta();
        var d = JSON.parse(e.data);
        if (!state.activeSession) return;
        if (d.session) {
          state.activeSession.status = d.session.status;
          state.activeSession.conversationId = d.session.conversationId;
          state.activeSession.processActive = d.session.processActive;
          state.activeSession.usage = d.session.usage;
          state.activeSession.hasDesktopOrigin = d.session.hasDesktopOrigin;
          state.activeSession.desktopNewer = d.session.desktopNewer;
          if (Number(d.session.lastTurnTs) > 0) state.activeSession.lastTurnTs = Number(d.session.lastTurnTs);
          if (Number(d.session.lastActivityTs) > 0) state.activeSession.lastActivityTs = Number(d.session.lastActivityTs);
        }
        updateHeader();
        var idx = findMsgIndex(d.message.id);
        var m = idx >= 0 ? state.activeSession.messages[idx] : null;
        if (m) {
          m.text = d.message.text;
          m.tools = d.message.tools || m.tools;
          m.toolSummary = summarizeToolsClient(m.tools, d.message.toolSummary || m.toolSummary);
          m.status = d.message.status;
          m.error = d.message.error;
          m.durationSeconds = d.message.durationSeconds;
          m.usage = d.message.usage;
          if (d.message.planMode) m.planMode = true;
          updateSingleMessageDom(m, state.win.windowStart + idx, false);
        } else {
          if (d.message && !d.message.toolSummary) d.message.toolSummary = summarizeToolsClient(d.message.tools, null);
          pushLiveMessage(d.message, false);
        }
        putCachedSessionEntry(sid, state.activeSession, undefined);
        syncActiveSessionIntoList();
        if (!document.hidden && d.session && d.session.status !== 'error') {
          acknowledgeSessionAlerts(sid, Math.max(Number(d.session.lastActivityTs) || 0, Number(d.session.lastTurnTs) || 0));
        }
        loadSessionOutline(sid);
      } catch (err) {}
    });

    es.addEventListener('status', function(e) {
      try {
        var d = JSON.parse(e.data);
        if (!state.activeSession) return;
        if (d.session) {
          state.activeSession.status = d.session.status;
          state.activeSession.processActive = d.session.processActive;
          state.activeSession.model = d.session.model;
          state.activeSession.mode = d.session.mode;
          state.activeSession.dshWaitingApproval = d.session.dshWaitingApproval || null;
          state.activeSession.hasDesktopOrigin = d.session.hasDesktopOrigin;
          state.activeSession.desktopNewer = d.session.desktopNewer;
        } else {
          if (d.status) state.activeSession.status = d.status;
          if (typeof d.processActive === 'boolean') state.activeSession.processActive = d.processActive;
        }
        updateHeader();
        if (d.assistantMessage && d.assistantMessage.id) {
          var aIdx = findMsgIndex(d.assistantMessage.id);
          if (aIdx >= 0) {
            var am = state.activeSession.messages[aIdx];
            if (typeof d.assistantMessage.text === 'string') am.text = d.assistantMessage.text;
            if (Array.isArray(d.assistantMessage.tools)) am.tools = d.assistantMessage.tools;
            am.status = d.assistantMessage.status;
            am.error = d.assistantMessage.error || '';
            updateSingleMessageDom(am, state.win.windowStart + aIdx, false);
          } else {
            pushLiveMessage(d.assistantMessage, false);
          }
        } else if (state.activeSession.status !== 'running' && Array.isArray(state.activeSession.messages)) {
          // 进程异常退出未附带 assistantMessage 时，同步收口前端残留 RUNNING 气泡，避免界面假卡死
          var fallbackStatus = d.canceled ? 'CANCELED' : 'INTERRUPTED';
          for (var si = state.activeSession.messages.length - 1; si >= 0; si--) {
            var sm = state.activeSession.messages[si];
            if (sm && sm.role === 'assistant' && sm.status === 'RUNNING') {
              sm.status = fallbackStatus;
              if (Array.isArray(sm.tools)) {
                for (var ti = 0; ti < sm.tools.length; ti++) {
                  var tst = String(sm.tools[ti].state || '').toUpperCase();
                  if (!sm.tools[ti].error && tst && tst !== 'DONE' && tst !== 'INTERRUPTED' && tst !== 'CANCELED') {
                    sm.tools[ti].state = fallbackStatus;
                  }
                }
              }
              updateSingleMessageDom(sm, state.win.windowStart + si, false);
            }
          }
        }
        if (d.message && !findMsg(d.message.id)) {
          pushLiveMessage(d.message, false);
        }
        putCachedSessionEntry(sid, state.activeSession, undefined);
        syncActiveSessionIntoList();
      } catch (err) {}
    });

    es.addEventListener('queue', function(e) {
      try {
        var d = JSON.parse(e.data);
        if (!state.activeSession || sid !== state.activeId) return;
        if (Array.isArray(d.pendingQueue)) {
          state.activeSession.pendingQueue = d.pendingQueue;
        }
        if (typeof d.queuePaused === 'boolean') {
          state.activeSession.queuePaused = d.queuePaused;
        }
        renderPendingQueue();
        putCachedSessionEntry(sid, state.activeSession, undefined);
      } catch (err) {}
    });

    es.addEventListener('input_required', function(e) {
      try {
        var d = JSON.parse(e.data);
        if (!state.activeSession || sid !== state.activeId) return;
        state.activeSession.dshWaitingApproval = (d && d.active) ? (d.dshWaitingApproval || { active: true, pendingKinds: ['approval'] }) : null;
        renderDshApprovalBar();
      } catch (err) {}
    });

    es.addEventListener('stderr', function(e) {
      try {
        var d = JSON.parse(e.data);
        if (d && d.text) showToast(d.text.slice(0, 120), 4000);
      } catch (err) {}
    });
  }

  function createAndOpenSession(payload) {
    showToast('正在加载会话历史...', 1400);
    var reqBody = Object.assign({}, payload, {
      compactTools: true,
      windowLimit: state.win.windowSize,
      withOutline: true
    });
    return api('POST', '/ag/api/sessions', reqBody).then(function(data) {
      openDrawer(false);
      connectSession(data.session.id, data);
      refreshLists();
      return data.session;
    }).catch(function(err) {
      showToast('打开失败：' + err.message, 3500);
    });
  }

  function syncActiveDesktop() {
    if (!state.activeId) return;
    showToast('正在从桌面端同步最新历史...', 2200);
    api('POST', '/ag/api/sessions/' + encodeURIComponent(state.activeId) + '/sync-desktop', {}).then(function() {
      showToast('已同步桌面端最新进度');
      refreshLists();
    }).catch(function(err) {
      showToast('同步失败：' + err.message, 3500);
    });
  }

  function stopCurrentTurn() {
    var s = state.activeSession;
    if (!s || !state.activeId) return;
    api('POST', '/ag/api/sessions/' + encodeURIComponent(s.id) + '/cancel', {}).then(function() {
      showToast('已发送停止请求');
    }).catch(function(err) { showToast(err.message); });
  }

  function enqueuePendingPrompt(rawText, composed, savedAtts) {
    var sid = state.activeId;
    if (!sid) return;
    elBtnSend.disabled = true;
    api('POST', '/ag/api/sessions/' + encodeURIComponent(sid) + '/queue', { content: composed, sendIfIdle: true })
      .then(function(d) {
        elBtnSend.disabled = false;
        if (state.activeSession && state.activeId === sid) {
          if (Array.isArray(d.pendingQueue)) state.activeSession.pendingQueue = d.pendingQueue;
          if (typeof d.queuePaused === 'boolean') state.activeSession.queuePaused = d.queuePaused;
          if (d.session) {
            state.activeSession.status = d.session.status;
            state.activeSession.title = d.session.title;
          }
          if (d.queued === false) {
            if (d.message) pushLiveMessage(d.message, true);
            if (d.assistantMessage) pushLiveMessage(d.assistantMessage, true);
          } else {
            showToast('已加入待接收队列（可修改或点插话）', 2200);
          }
          updateHeader();
          syncActiveSessionIntoList();
          putCachedSessionEntry(sid, state.activeSession, undefined);
        }
      })
      .catch(function(err) {
        elBtnSend.disabled = false;
        elInput.value = rawText;
        state.attachments = savedAtts;
        renderAttachmentsBar();
        autoResize();
        updateComposerButtons();
        showToast('入队失败：' + err.message, 3500);
      });
  }

  function startEditQueuedItem(qid) {
    if (!state.activeId || !qid) return;
    var sid = state.activeId;
    if (state.queueEditId && state.queueEditId !== qid) {
      var prevId = state.queueEditId;
      api('PATCH', '/ag/api/sessions/' + encodeURIComponent(sid) + '/queue/' + encodeURIComponent(prevId), { editing: false }).catch(function() {});
    }
    state.queueEditId = qid;
    renderPendingQueue(true);
    var ta = elPendingQueueBar ? elPendingQueueBar.querySelector('[data-pq-edit-ta]') : null;
    if (ta) {
      ta.focus();
      try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch (e) {}
    }
    api('PATCH', '/ag/api/sessions/' + encodeURIComponent(sid) + '/queue/' + encodeURIComponent(qid), { editing: true })
      .then(function(d) {
        if (state.activeSession && state.activeId === sid && d && Array.isArray(d.pendingQueue)) {
          state.activeSession.pendingQueue = d.pendingQueue;
        }
      })
      .catch(function(err) {
        state.queueEditId = '';
        renderPendingQueue(true);
        showToast(err && err.message ? err.message : '该请求已被读取执行', 2600);
      });
  }

  function saveEditQueuedItem(qid) {
    if (!state.activeId || !qid) return;
    var sid = state.activeId;
    var ta = elPendingQueueBar ? elPendingQueueBar.querySelector('[data-pq-edit-ta="' + qid + '"]') : null;
    var val = ta ? String(ta.value || '').trim() : '';
    if (!val) {
      showToast('修改内容不能为空', 2000);
      if (ta) ta.focus();
      return;
    }
    api('PATCH', '/ag/api/sessions/' + encodeURIComponent(sid) + '/queue/' + encodeURIComponent(qid), { content: val, editing: false })
      .then(function(d) {
        state.queueEditId = '';
        if (state.activeSession && state.activeId === sid && d) {
          if (Array.isArray(d.pendingQueue)) state.activeSession.pendingQueue = d.pendingQueue;
          if (typeof d.queuePaused === 'boolean') state.activeSession.queuePaused = d.queuePaused;
          renderPendingQueue(true);
          putCachedSessionEntry(sid, state.activeSession, undefined);
        }
        showToast('已更新待发请求', 1600);
      })
      .catch(function(err) {
        state.queueEditId = '';
        renderPendingQueue(true);
        showToast('保存失败：' + (err && err.message ? err.message : '未知错误'), 3000);
      });
  }

  function cancelEditQueuedItem(qid) {
    var sid = state.activeId;
    state.queueEditId = '';
    renderPendingQueue(true);
    if (!sid || !qid) return;
    api('PATCH', '/ag/api/sessions/' + encodeURIComponent(sid) + '/queue/' + encodeURIComponent(qid), { editing: false })
      .then(function(d) {
        if (state.activeSession && state.activeId === sid && d && Array.isArray(d.pendingQueue)) {
          state.activeSession.pendingQueue = d.pendingQueue;
          renderPendingQueue();
        }
      })
      .catch(function() {});
  }

  function deleteQueuedItem(qid) {
    if (!state.activeId || !qid) return;
    var sid = state.activeId;
    if (state.queueEditId === qid) state.queueEditId = '';
    api('DELETE', '/ag/api/sessions/' + encodeURIComponent(sid) + '/queue/' + encodeURIComponent(qid))
      .then(function(d) {
        if (state.activeSession && state.activeId === sid && d) {
          if (Array.isArray(d.pendingQueue)) state.activeSession.pendingQueue = d.pendingQueue;
          if (typeof d.queuePaused === 'boolean') state.activeSession.queuePaused = d.queuePaused;
          renderPendingQueue(true);
          putCachedSessionEntry(sid, state.activeSession, undefined);
        }
      })
      .catch(function(err) {
        showToast(err && err.message ? err.message : '移除失败', 2600);
      });
  }

  function interruptQueuedItem(qid) {
    if (!state.activeId || !qid) return;
    var sid = state.activeId;
    var isRunning = Boolean(state.activeSession && state.activeSession.status === 'running');
    if (state.queueEditId === qid) state.queueEditId = '';
    showToast(isRunning ? '正在停止当前回合并插话发送...' : '正在立即发送该请求...', 2200);
    api('POST', '/ag/api/sessions/' + encodeURIComponent(sid) + '/queue/' + encodeURIComponent(qid) + '/interrupt', {})
      .then(function(d) {
        if (state.activeSession && state.activeId === sid && d) {
          if (Array.isArray(d.pendingQueue)) state.activeSession.pendingQueue = d.pendingQueue;
          if (typeof d.queuePaused === 'boolean') state.activeSession.queuePaused = d.queuePaused;
          if (d.session) {
            state.activeSession.status = d.session.status;
            state.activeSession.title = d.session.title;
            state.activeSession.hasError = false;
            state.activeSession.lastTurnError = '';
          }
          if (d.message) pushLiveMessage(d.message, true);
          if (d.assistantMessage) pushLiveMessage(d.assistantMessage, true);
          updateHeader();
          syncActiveSessionIntoList();
          putCachedSessionEntry(sid, state.activeSession, undefined);
        }
      })
      .catch(function(err) {
        showToast('发送失败：' + (err && err.message ? err.message : '未知错误'), 3500);
      });
  }

  function interruptAndSend() {
    var s = state.activeSession;
    if (!s || !state.activeId) return;
    var rawText = elInput.value.trim();
    if (!rawText && (!state.attachments || !state.attachments.length)) {
      showToast('请先输入要插话的内容');
      elInput.focus();
      return;
    }
    var composed = buildComposedPrompt(rawText);
    var savedAtts = state.attachments.slice();
    pushInputHistory(rawText);
    elInput.value = '';
    state.attachments = [];
    renderAttachmentsBar();
    clearSessionDraft(state.activeId);
    autoResize();
    updateComposerButtons();
    showToast('正在停止当前回合并插话发送...', 2200);
    elBtnSend.disabled = true;
    api('POST', '/ag/api/sessions/' + encodeURIComponent(state.activeId) + '/interrupt-send', { content: composed })
      .then(function(d) {
        elBtnSend.disabled = false;
        if (d && d.session && state.activeSession) {
          state.activeSession.status = d.session.status;
          state.activeSession.title = d.session.title;
          state.activeSession.hasError = false;
          state.activeSession.lastTurnError = '';
          updateHeader();
        }
        if (d && d.message) pushLiveMessage(d.message, true);
        if (d && d.assistantMessage) pushLiveMessage(d.assistantMessage, true);
        syncActiveSessionIntoList();
      })
      .catch(function(err) {
        elBtnSend.disabled = false;
        if (state.activeSession) {
          state.activeSession.status = 'error';
          state.activeSession.hasError = true;
          state.activeSession.lastTurnError = err.message || '插话失败';
          updateHeader();
          syncActiveSessionIntoList();
        }
        elInput.value = rawText;
        state.attachments = savedAtts;
        renderAttachmentsBar();
        autoResize();
        updateComposerButtons();
        showToast('插话失败：' + err.message, 3500);
      });
  }

  function sendCurrent() {
    var s = state.activeSession;
    var isRunning = Boolean(s && s.status === 'running');
    var rawText = elInput.value.trim();
    if (!rawText && (!state.attachments || !state.attachments.length)) return;
    if (isRunning && state.activeId) {
      var qComposed = buildComposedPrompt(rawText);
      var qSavedAtts = state.attachments.slice();
      pushInputHistory(rawText);
      elInput.value = '';
      state.attachments = [];
      renderAttachmentsBar();
      clearSessionDraft(state.activeId);
      autoResize();
      updateComposerButtons();
      enqueuePendingPrompt(rawText, qComposed, qSavedAtts);
      return;
    }
    // 拦截 /plan 指令：自动切换至只读规划模式；仅输入 /plan 时只切模式不发空消息
    if (/^\/plan(?:\s+([\s\S]*))?$/i.test(rawText)) {
      var planMatch = /^\/plan(?:\s+([\s\S]*))?$/i.exec(rawText);
      var planBody = planMatch && planMatch[1] ? planMatch[1].trim() : '';
      if (!planBody && (!state.attachments || !state.attachments.length)) {
        elInput.value = '';
        autoResize();
        updateComposerButtons();
        if (state.activeId) {
          applySessionSettingsPatch({ mode: 'plan' }, '已切入 📋 只读规划模式，请输入需求');
        } else {
          elSelMode.value = 'plan';
          updateComposerMetaBar();
          showToast('已切入 📋 只读规划模式');
        }
        return;
      }
      rawText = planBody;
      if (state.activeId && state.activeSession && state.activeSession.mode !== 'plan') {
        elInput.value = rawText;
        applySessionSettingsPatch({ mode: 'plan' }, '已切入 📋 只读规划模式并开始规划').then(function() {
          sendCurrent();
        });
        return;
      }
    }
    var composed = buildComposedPrompt(rawText);
    var savedAtts = state.attachments.slice();
    pushInputHistory(rawText);
    if (!state.activeId) {
      var defProj = state.projects[0] ? state.projects[0].id : '';
      if (!defProj) { showToast('请先选择项目'); openDrawer(true); return; }
      elInput.value = '';
      state.attachments = [];
      renderAttachmentsBar();
      autoResize();
      updateComposerButtons();
      createAndOpenSession({ projectId: defProj, initialPrompt: composed });
      return;
    }
    elInput.value = '';
    state.attachments = [];
    renderAttachmentsBar();
    clearSessionDraft(state.activeId);
    autoResize();
    updateComposerButtons();
    // 点击瞬间同步侧边栏为“执行中...”并给出按钮即时反馈，消除任何无状态延迟
    if (state.activeSession) {
      state.activeSession.status = 'running';
      state.activeSession.hasError = false;
      state.activeSession.lastTurnError = '';
      updateHeader();
      syncActiveSessionIntoList();
    }
    elBtnSend.disabled = true;
    elBtnSend.textContent = '发送中...';
    api('POST', '/ag/api/sessions/' + encodeURIComponent(state.activeId) + '/message', { content: composed })
      .then(function(d) {
        elBtnSend.disabled = false;
        if (d && d.session && state.activeSession) {
          state.activeSession.status = d.session.status;
          state.activeSession.title = d.session.title;
          updateHeader();
        }
        if (d && d.message) pushLiveMessage(d.message, true);
        if (d && d.assistantMessage) pushLiveMessage(d.assistantMessage, true);
        syncActiveSessionIntoList();
      })
      .catch(function(err) {
        elBtnSend.disabled = false;
        if (state.activeSession) {
          state.activeSession.status = 'error';
          state.activeSession.hasError = true;
          state.activeSession.lastTurnError = err.message || '发送失败';
          updateHeader();
          syncActiveSessionIntoList();
        }
        elInput.value = rawText;
        state.attachments = savedAtts;
        renderAttachmentsBar();
        autoResize();
        updateComposerButtons();
        showToast('发送失败：' + err.message, 3500);
      });
  }

  var elReloadPendingBanner = null;
  function renderPendingReloadBanner(pr) {
    if (!pr || !pr.pending) {
      if (elReloadPendingBanner) elReloadPendingBanner.className = 'reload-pending-banner';
      return;
    }
    if (!elReloadPendingBanner && elAdBanner && elAdBanner.parentNode) {
      var b = document.createElement('div');
      b.className = 'reload-pending-banner';
      b.id = 'reloadPendingBanner';
      elAdBanner.parentNode.insertBefore(b, elAdBanner.nextSibling);
      elReloadPendingBanner = b;
    }
    if (!elReloadPendingBanner) return;
    var parts = [];
    if (pr.busyCount > 0) parts.push(pr.busyCount + ' 个 Agent 执行中');
    if (pr.activeDriverSlots && pr.activeDriverSlots.length) parts.push('自治驱动(' + pr.activeDriverSlots.join('/') + ')运行中');
    var detail = parts.length ? parts.join(' · ') : '等待空闲';
    var retrySec = Math.max(1, Math.round((Number(pr.retryIntervalMs) || 60000) / 1000));
    elReloadPendingBanner.textContent = '⏳ 新版本排队待重载：' + detail + '（每 ' + retrySec + 's 自动复查，绝不打断当前任务）';
    elReloadPendingBanner.className = 'reload-pending-banner show';
  }

  function refreshLists() {
    var q = state.showInternalConvs ? '?includeInternal=1&includeDesktop=0' : '?includeDesktop=0';
    return api('GET', '/ag/api/conversations' + q).then(function(data) {
      if (data.readState) mergeServerReadState(data.readState);
      if (data.pendingReload) renderPendingReloadBanner(data.pendingReload);
      state.sessions = data.sessions || [];
      state.desktopConversations = [];
      state.cliConversations = data.cliConversations || data.savedConversations || [];
      if (Array.isArray(data.workspaces)) state.workspaces = data.workspaces;
      if (data.defaultWorkspaceId) state.defaultWorkspaceId = data.defaultWorkspaceId;
      if (Array.isArray(data.studios)) state.studios = data.studios;
      if (Array.isArray(data.harnessGroups)) state.harnessGroups = data.harnessGroups;
      renderDrawerLists();
    }).catch(function(){});
  }

  function closeWsMoreMenu() {
    state.openMenuWsId = '';
    state.openMenuSessKey = '';
    var openedRows = document.querySelectorAll('.ws-sess-row.menu-open');
    for (var ri = 0; ri < openedRows.length; ri++) {
      openedRows[ri].className = openedRows[ri].className.replace(/\s*\bmenu-open\b/g, '');
    }
    if (elWsMenuPop) {
      elWsMenuPop.className = 'ws-menu-pop';
      elWsMenuPop.innerHTML = '';
    }
  }

  function positionMenuPop(anchorEl) {
    if (!elWsMenuPop || !anchorEl || !anchorEl.getBoundingClientRect) return;
    var r = anchorEl.getBoundingClientRect();
    var menuW = elWsMenuPop.offsetWidth || 195;
    var menuH = elWsMenuPop.offsetHeight || 130;
    var left = Math.max(8, Math.min(window.innerWidth - menuW - 8, r.right - menuW));
    var top = r.bottom + 4;
    if (top + menuH > window.innerHeight - 10) top = Math.max(8, r.top - menuH - 4);
    elWsMenuPop.style.left = Math.round(left) + 'px';
    elWsMenuPop.style.top = Math.round(top) + 'px';
  }

  function findRoleRecoveryInfo(item) {
    if (!item) return null;
    if (item.projectId && state.roleRecoveryMap && state.roleRecoveryMap[item.projectId]) {
      return state.roleRecoveryMap[item.projectId];
    }
    if (item.sessionId && state.roleRecoveryBySess && state.roleRecoveryBySess[item.sessionId]) {
      return state.roleRecoveryBySess[item.sessionId];
    }
    if (item.conversationId && state.roleRecoveryByConv && state.roleRecoveryByConv[item.conversationId]) {
      return state.roleRecoveryByConv[item.conversationId];
    }
    return null;
  }

  function fillRecoveryPromptIntoInput(promptText, roleLabel) {
    if (!elInput) return;
    elInput.value = String(promptText || '');
    autoResize();
    updateComposerButtons();
    if (state.activeId) saveSessionDraft(state.activeId);
    try {
      elInput.focus();
      if (typeof elInput.setSelectionRange === 'function') {
        var len = elInput.value.length;
        elInput.setSelectionRange(len, len);
      }
    } catch (e) {}
    showToast('已为「' + (roleLabel || '当前身份') + '」预填记忆恢复口令（未自动发送，请确认后发送）', 3600);
  }

  function buildFallbackRecoveryPrompt(roleId, label, brainName) {
    var brain = brainName || 'SimpleFileBrain';
    return '【按身份找回记忆】你的角色身份是「' + (label || roleId) + '」（RoleId: ' + roleId + '）。' +
      '请先阅读 ' + brain + '/Agent_Inbox/README.md、' + brain + '/Human_AI_Sync_Info/ 下的 Agent同步状态-*.md、' +
      brain + '/Agent_Inbox/inbox-' + roleId + '.md 以及 ' +
      brain + '/Human_AI_Sync_Info/agents/' + roleId + '/ 最新任务单与工作列表，' +
      '用 3~5 条简明要点汇报当前进度、待办与阻塞后，再等待我确认下一步指令。';
  }

  function triggerRoleMemoryRecovery(roleId, sessOverride) {
    var rec = (roleId && state.roleRecoveryMap && state.roleRecoveryMap[roleId]) ? state.roleRecoveryMap[roleId] : null;
    var label = (rec && (rec.label || rec.shortLabel)) || (sessOverride && sessOverride.title) || roleId || '当前身份';
    var promptText = (rec && rec.recoveryPrompt) || buildFallbackRecoveryPrompt(roleId || 'Agent', label, rec && rec.brainName);
    var targetSessId = (sessOverride && sessOverride.sessionId) || (rec && rec.sessionId) || '';
    var targetConvId = (sessOverride && sessOverride.conversationId) || (rec && rec.conversationId) || '';
    var targetSrc = (rec && rec.source) || 'cli';
    var targetCwd = (rec && rec.cwd) || '';
    var targetTitle = (rec && rec.title) || label;

    openDrawer(false);
    if (targetSessId) {
      acknowledgeSessionAlerts(targetSessId);
      if (targetSessId !== state.activeId) {
        connectSession(targetSessId);
      }
      fillRecoveryPromptIntoInput(promptText, label);
      renderDrawerLists();
      return;
    }
    if (roleId && rec) {
      createAndOpenSession({
        projectId: rec.id,
        cwd: targetCwd,
        conversationId: targetConvId,
        engine: (rec.engine === 'codex' || /codex/i.test(rec.platform || '')) ? 'codex' : ((rec.engine === 'dsh' || /dsh/i.test(rec.platform || '')) ? 'dsh' : undefined),
        source: targetSrc === 'app' ? 'app' : 'cli',
        title: targetTitle,
        model: elSelModel.value,
        mode: elSelMode.value
      }).then(function(sess) {
        if (sess) fillRecoveryPromptIntoInput(promptText, label);
      });
      return;
    }
    fillRecoveryPromptIntoInput(promptText, label);
  }

  function openSessMoreMenu(menuKey, anchorEl) {
    if (!elWsMenuPop) return;
    if (state.openMenuSessKey === menuKey && elWsMenuPop.className.indexOf('open') >= 0) {
      closeWsMoreMenu();
      return;
    }
    var item = state.sessMenuMap && state.sessMenuMap[menuKey];
    if (!item) return;
    closeWsMoreMenu();
    state.openMenuSessKey = menuKey;
    var rowEl = anchorEl ? anchorEl.closest('.ws-sess-row') : null;
    if (rowEl && rowEl.className.indexOf('menu-open') < 0) rowEl.className += ' menu-open';
    var hideKey = item.conversationId || item.sessionId || '';
    var recRole = findRoleRecoveryInfo(item);
    var html = '';
    if (item.isHidden && hideKey) {
      html += '<button class="ws-menu-item" type="button" data-sess-menu-action="unhide" data-conv-id="' + escHtml(hideKey) + '"><span>👁 恢复显示该会话</span></button>';
    } else {
      if (recRole) {
        html += '<button class="ws-menu-item" type="button" data-sess-menu-action="recover-memory" data-role-id="' + escHtml(recRole.id) + '" data-sess-id="' + escHtml(item.sessionId || '') + '" data-conv-id="' + escHtml(item.conversationId || '') + '" data-cur-title="' + escHtml(item.title) + '"><span>🧠 按身份找回记忆</span></button>';
        html += '<div class="ws-menu-sep"></div>';
      }
      if (item.wsId && menuKey) {
        var wsSessKeys = (state.sessOrder && Array.isArray(state.sessOrder[item.wsId])) ? state.sessOrder[item.wsId] : [];
        var sIdx = wsSessKeys.indexOf(menuKey);
        html += '<button class="ws-menu-item" type="button" data-sess-menu-action="move-top" data-ws-id="' + escHtml(item.wsId) + '" data-conv-key="' + escHtml(menuKey) + '"' + (sIdx === 0 ? ' disabled' : '') + '><span>📌 置顶到首位</span></button>';
        html += '<button class="ws-menu-item" type="button" data-sess-menu-action="move-up" data-ws-id="' + escHtml(item.wsId) + '" data-conv-key="' + escHtml(menuKey) + '"' + (sIdx === 0 ? ' disabled' : '') + '><span>⬆ 上移一位</span></button>';
        html += '<button class="ws-menu-item" type="button" data-sess-menu-action="move-down" data-ws-id="' + escHtml(item.wsId) + '" data-conv-key="' + escHtml(menuKey) + '"><span>⬇ 下移一位</span></button>';
        html += '<div class="ws-menu-sep"></div>';
      }
      if (item.desktopNewer && item.conversationId) {
        html += '<button class="ws-menu-item" type="button" data-sess-menu-action="sync-desktop" data-conv-id="' + escHtml(item.conversationId) + '" data-proj="' + escHtml(item.projectId || '') + '" data-title="' + escHtml(item.title) + '"><span>🔄 同步桌面端最新进度</span></button>';
      }
      if (item.sessionId) {
        html += '<button class="ws-menu-item" type="button" data-sess-menu-action="rename" data-sess-id="' + escHtml(item.sessionId) + '" data-cur-title="' + escHtml(item.title) + '"><span>✎ 重命名会话</span></button>';
        html += '<div class="ws-menu-sep"></div>';
        if (item.conversationId) {
          html += '<button class="ws-menu-item danger" type="button" data-sess-menu-action="delete" data-sess-id="' + escHtml(item.sessionId) + '" data-conv-id="' + escHtml(item.conversationId) + '" data-cur-title="' + escHtml(item.title) + '"><span>🙈 从列表移除/隐藏</span></button>';
        } else {
          html += '<button class="ws-menu-item danger" type="button" data-sess-menu-action="delete" data-sess-id="' + escHtml(item.sessionId) + '" data-cur-title="' + escHtml(item.title) + '"><span>✕ 从列表移除</span></button>';
        }
      } else if (item.conversationId) {
        html += '<button class="ws-menu-item danger" type="button" data-sess-menu-action="hide" data-conv-id="' + escHtml(item.conversationId) + '" data-cur-title="' + escHtml(item.title) + '"><span>🙈 从列表隐藏</span></button>';
      }
    }
    elWsMenuPop.innerHTML = html;
    elWsMenuPop.className = 'ws-menu-pop open';
    positionMenuPop(anchorEl);
  }

  function openWsMoreMenu(wsId, anchorEl) {
    if (!elWsMenuPop) return;
    if (state.openMenuWsId === wsId && elWsMenuPop.className.indexOf('open') >= 0) {
      closeWsMoreMenu();
      return;
    }
    var workspaces = getWorkspacesList();
    var ws = null;
    for (var i = 0; i < workspaces.length; i++) {
      if (workspaces[i].id === wsId) { ws = workspaces[i]; break; }
    }
    if (!ws) return;
    closeWsMoreMenu();
    state.openMenuWsId = wsId;
    var html = '';
    if (ws.isDefault) {
      html += '<button class="ws-menu-item muted" type="button" disabled><span>★ 当前已是默认工作区</span></button>';
    } else {
      html += '<button class="ws-menu-item" type="button" data-ws-menu-action="default" data-ws-id="' + escHtml(ws.id) + '"><span>☆ 设为默认工作区</span></button>';
    }
    if (!isMobileClient()) {
      html += '<button class="ws-menu-item" type="button" data-ws-menu-action="open-dir" data-ws-id="' + escHtml(ws.id) + '" data-ws-name="' + escHtml(ws.name) + '"><span>📂 打开工作区目录</span></button>';
    }
    html += '<button class="ws-menu-item" type="button" data-ws-menu-action="toggle-internal"><span>👁 显示内部/已隐藏会话</span><span>' + (state.showInternalConvs ? '✓' : '') + '</span></button>';
    if (workspaces.length > 1) {
      var wsIdx = -1;
      for (var wi2 = 0; wi2 < workspaces.length; wi2++) { if (workspaces[wi2].id === ws.id) { wsIdx = wi2; break; } }
      html += '<div class="ws-menu-sep"></div>';
      html += '<button class="ws-menu-item" type="button" data-ws-menu-action="move-top" data-ws-id="' + escHtml(ws.id) + '"' + (wsIdx === 0 ? ' disabled' : '') + '><span>📌 置顶项目</span></button>';
      html += '<button class="ws-menu-item" type="button" data-ws-menu-action="move-up" data-ws-id="' + escHtml(ws.id) + '"' + (wsIdx === 0 ? ' disabled' : '') + '><span>⬆ 上移项目</span></button>';
      html += '<button class="ws-menu-item" type="button" data-ws-menu-action="move-down" data-ws-id="' + escHtml(ws.id) + '"' + (wsIdx === workspaces.length - 1 ? ' disabled' : '') + '><span>⬇ 下移项目</span></button>';
    }
    if (!ws.isStudioRoot) {
      html += '<div class="ws-menu-sep"></div>';
      html += '<button class="ws-menu-item danger" type="button" data-ws-menu-action="delete" data-ws-id="' + escHtml(ws.id) + '" data-ws-name="' + escHtml(ws.name) + '"><span>✕ 移除工作区</span></button>';
    }
    elWsMenuPop.innerHTML = html;
    elWsMenuPop.className = 'ws-menu-pop open';
    positionMenuPop(anchorEl);
  }

  function loadModelsForEngine(engineId, cb) {
    var eng = engineId === 'dsh' ? 'dsh' : (engineId === 'codex' ? 'codex' : 'agy');
    api('GET', '/ag/api/models?engine=' + encodeURIComponent(eng)).then(function(data) {
      var list = (data && Array.isArray(data.models)) ? data.models : [];
      state.modelsByEngine[eng] = {
        models: list,
        defaultModel: (data && data.defaultModel) ? String(data.defaultModel) : '',
        note: (data && data.note) ? String(data.note) : ''
      };
      if (eng === 'agy') {
        state.models = list;
        var cur = state.activeSession ? (state.activeSession.model || '') : '';
        var html = '<option value="">CLI 默认</option>';
        for (var i = 0; i < state.models.length; i++) {
          var m = state.models[i];
          html += '<option value="' + escHtml(m.id) + '">' + escHtml(m.label + ' (' + m.id + ')') + '</option>';
        }
        elSelModel.innerHTML = html;
        elSelModel.value = cur;
      }
      if (typeof updateComposerMetaBar === 'function') updateComposerMetaBar();
      if (typeof cb === 'function') cb(state.modelsByEngine[eng]);
    }).catch(function(){
      if (typeof cb === 'function') cb(null);
    });
  }

  function loadModels() {
    loadModelsForEngine('agy');
    loadModelsForEngine('dsh');
    loadModelsForEngine('codex');
  }

  function autoResize() {
    elInput.style.height = '44px';
    elInput.style.height = Math.max(44, Math.min(elInput.scrollHeight, 146)) + 'px';
  }

  function stopConnProbe() {
    if (connState.probeTimer) {
      clearInterval(connState.probeTimer);
      connState.probeTimer = null;
    }
  }

  function startConnProbe() {
    if (connState.probeTimer) return;
    connState.probeTimer = setInterval(function() {
      fetch('/ag/api/status?includeDesktop=0', { credentials: 'same-origin', cache: 'no-store', headers: { 'ngrok-skip-browser-warning': '1' } })
        .then(function(r) {
          if (r.ok) {
            markServerConnected();
            if (state.activeId && !state.sseConnected) {
              connectSession(state.activeId, null, { preserveScroll: true });
            }
          }
        })
        .catch(function() {});
    }, 2500);
  }

  function scheduleServerDisconnected(msg) {
    if (connState.offline || connState.offlineTimer) return;
    // 2.5s 防抖宽限：隧道短时闪断若自动恢复或本地网关仍在线，不弹刺眼红条误报
    connState.offlineTimer = setTimeout(function() {
      connState.offlineTimer = null;
      if (state.sseConnected) return;
      fetch('/ag/api/status?includeDesktop=0', { credentials: 'same-origin', cache: 'no-store', headers: { 'ngrok-skip-browser-warning': '1' } })
        .then(function(r) {
          if (r.ok) {
            if (state.activeId && !state.sseConnected) connectSession(state.activeId, null, { preserveScroll: true });
          } else {
            markServerDisconnected(msg);
          }
        })
        .catch(function() {
          markServerDisconnected(msg);
        });
    }, 2500);
  }

  function markServerDisconnected(msg) {
    if (!elConnBanner) return;
    if (connState.offlineTimer) {
      clearTimeout(connState.offlineTimer);
      connState.offlineTimer = null;
    }
    if (connState.hideTimer) {
      clearTimeout(connState.hideTimer);
      connState.hideTimer = null;
    }
    connState.offline = true;
    elConnBannerText.textContent = msg || '正在重连本地网关 (dsh-remote)...';
    elConnBanner.className = 'conn-banner offline';
    startConnProbe();
  }

  function markServerConnected() {
    if (connState.offlineTimer) {
      clearTimeout(connState.offlineTimer);
      connState.offlineTimer = null;
    }
    stopConnProbe();
    var wasOffline = Boolean(connState.offline);
    if (typeof accountState !== 'undefined' && (wasOffline || accountState.networkError || !accountState.data) && !accountState.loading) {
      if (typeof loadAccountStatus === 'function') loadAccountStatus(false);
    }
    if (!elConnBanner || !connState.offline) return;
    connState.offline = false;
    elConnBannerText.textContent = '🟢 本地网关已连接';
    elConnBanner.className = 'conn-banner online';
    if (connState.hideTimer) clearTimeout(connState.hideTimer);
    connState.hideTimer = setTimeout(function() {
      connState.hideTimer = null;
      if (!connState.offline) {
        elConnBanner.className = 'conn-banner';
      }
    }, 3000);
  }

  function getAdDismissKey(adState) {
    if (!adState) return '';
    return String(adState.runId || '') + ':' + String(adState.status || '') + ':' + String(adState.stoppedAt || 0);
  }

  function isAdBannerDismissed(key) {
    if (!key) return false;
    try { return localStorage.getItem('ag_ad_dismissed_key') === key; } catch (e) { return false; }
  }

  function updateAutoDriverBanner(adState) {
    if (!elAdBanner || !adState) return;
    var s = adState.status || 'IDLE';
    if (s === 'IDLE') {
      elAdBanner.style.display = 'none';
      return;
    }
    // 服务重启导致的有界自治安全暂停不常驻红条（服务器连接态由 #connBanner 负责，详情见 /hub）
    if (s === 'STOPPED_BY_HUMAN' && String(adState.stopReason || '').indexOf('服务重启') >= 0) {
      elAdBanner.style.display = 'none';
      return;
    }
    var dismissKey = getAdDismissKey(adState);
    lastAdDismissKey = dismissKey;
    if (s !== 'RUNNING' && isAdBannerDismissed(dismissKey)) {
      elAdBanner.style.display = 'none';
      return;
    }
    var cnt = adState.counters || {};
    var modeTxt = adState.effectiveMode === 'night' ? '🌙夜班' : '☀️白班';
    elAdBanner.style.display = 'flex';
    if (s === 'RUNNING') {
      elAdBanner.style.background = '#133124';
      elAdBanner.style.color = '#86efac';
      elAdBannerText.textContent = '🟢 自治运行中（第 ' + (cnt.round || 0) + ' 轮 · ' + modeTxt + '）';
      elBtnAdBannerStop.style.display = 'inline-flex';
      if (elBtnAdBannerDismiss) elBtnAdBannerDismiss.style.display = 'none';
    } else if (s === 'GOAL_SATISFIED') {
      elAdBanner.style.background = '#153229';
      elAdBanner.style.color = '#9ef5cc';
      elAdBannerText.textContent = '🎉 ' + (adState.humanNotice || 'PM 已达标满意，请前往总控台验收');
      elBtnAdBannerStop.style.display = 'none';
      if (elBtnAdBannerDismiss) elBtnAdBannerDismiss.style.display = 'inline-flex';
    } else if (s === 'PAUSED_WAITING_HUMAN') {
      elAdBanner.style.background = '#382911';
      elAdBanner.style.color = '#fde68a';
      elAdBannerText.textContent = '🟡 ' + (adState.humanNotice || '有待拍板工单，自治已暂停');
      elBtnAdBannerStop.style.display = 'none';
      if (elBtnAdBannerDismiss) elBtnAdBannerDismiss.style.display = 'inline-flex';
    } else {
      elAdBanner.style.background = '#3a1a21';
      elAdBanner.style.color = '#fca5a5';
      elAdBannerText.textContent = '🔴 自治驱动：' + (adState.humanNotice || adState.stopReason || '已停止');
      elBtnAdBannerStop.style.display = 'none';
      if (elBtnAdBannerDismiss) elBtnAdBannerDismiss.style.display = 'inline-flex';
    }
  }

  if (elBtnAdBannerDismiss) {
    elBtnAdBannerDismiss.addEventListener('click', function() {
      if (lastAdDismissKey) {
        try { localStorage.setItem('ag_ad_dismissed_key', lastAdDismissKey); } catch (e) {}
      }
      elAdBanner.style.display = 'none';
    });
  }

  if (elBtnAdBannerStop) {
    elBtnAdBannerStop.addEventListener('click', function() {
      if (!confirm('确认立即急停有界自治驱动？')) return;
      api('POST', '/ag/api/auto-driver/stop', { reason: '人类在 /ag 触发一键急停' }).then(function(d) {
        updateAutoDriverBanner(d && d.state);
        showToast('已触发一键急停', 2500);
      }).catch(function(e) { showToast('急停失败：' + e.message, 3000); });
    });
  }

  function updateBusBadge(counts) {
    var n = (counts && counts.PENDING) ? Number(counts.PENDING) : 0;
    if (n > 0) {
      elBusBadge.textContent = String(n);
      elBusBadge.style.display = 'inline-flex';
    } else {
      elBusBadge.style.display = 'none';
    }
  }

  function renderBusTickets() {
    var list = state.busTickets || [];
    var f = state.busFilter || 'OPEN';
    var filtered = [];
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      if (f === 'OPEN' && (t.status === 'PENDING' || t.status === 'DISPATCHED')) filtered.push(t);
      else if (f === 'ALL' || t.status === f) filtered.push(t);
    }
    if (!filtered.length) {
      elBusTicketList.innerHTML = '<div class="item-sub" style="text-align:center;padding:18px 0">当前筛选下暂无工单</div>';
      return;
    }
    var html = '';
    for (var j = 0; j < filtered.length; j++) {
      var tk = filtered[j];
      var cls = tk.status === 'PENDING' ? 'pending' : (tk.status === 'DISPATCHED' ? 'dispatched' : '');
      var tagCls = tk.status === 'PENDING' ? 'busy' : (tk.status === 'DONE' ? 'live' : (tk.status === 'DISPATCHED' ? 'origin-app' : ''));
      var actions = '';
      if (tk.status === 'PENDING') {
        actions += '<button class="btn sm primary" type="button" data-bus-dispatch="' + escHtml(tk.id) + '">批准并派发执行</button>';
        actions += '<button class="btn sm danger" type="button" data-bus-reject="' + escHtml(tk.id) + '">暂缓</button>';
      } else if (tk.status === 'DISPATCHED') {
        actions += '<button class="btn sm primary" type="button" data-bus-done="' + escHtml(tk.id) + '">标记完成</button>';
        actions += '<button class="btn sm" type="button" data-bus-dispatch="' + escHtml(tk.id) + '">重新派发</button>';
      }
      var replyHtml = (tk.reply && tk.reply.indexOf('待接收方完成后填写回执') < 0)
        ? ('<div class="ticket-reply">回执：' + escHtml(tk.reply) + '</div>')
        : '';
      html +=
        '<div class="ticket-card ' + cls + '">' +
          '<div class="ticket-head">' +
            '<span class="ticket-title">' + escHtml(tk.title) + '</span>' +
            '<span class="tag ' + tagCls + '">' + escHtml(tk.status + ' · ' + (tk.priority || 'P1')) + '</span>' +
          '</div>' +
          '<div class="ticket-meta">' + escHtml((tk.from || '?') + ' → ' + (tk.to || '?') + ' · ' + tk.id + (tk.created ? ' · ' + tk.created : '')) + '</div>' +
          '<div class="ticket-detail">' + escHtml(tk.detail) + (tk.ref && tk.ref !== '（无）' ? ('\n关联：' + tk.ref) : '') + '</div>' +
          replyHtml +
          (actions ? ('<div class="item-actions">' + actions + '</div>') : '') +
        '</div>';
    }
    elBusTicketList.innerHTML = html;
  }

  function loadBusTickets() {
    return api('GET', '/ag/api/bus/tickets').then(function(data) {
      state.busTickets = data.tickets || [];
      state.busRoles = data.roleMeta || [];
      updateBusBadge(data.counts);
      var optsHtml = '';
      for (var i = 0; i < state.busRoles.length; i++) {
        var r = state.busRoles[i];
        optsHtml += '<option value="' + escHtml(r.id) + '">发给：' + escHtml(r.name + ' (' + r.id + ')') + '</option>';
      }
      if (optsHtml && !elBusTo.innerHTML) elBusTo.innerHTML = optsHtml;
      renderBusTickets();
    }).catch(function(err) {
      showToast('读取工单失败：' + err.message, 3000);
    });
  }

  function updatePanelButtons() {
    var busOpen = elBusMask.className.indexOf('open') >= 0;
    var handOpen = elHandoffMask.className.indexOf('open') >= 0;
    var filesOpen = elFilesMask.className.indexOf('open') >= 0;
    elBtnBus.className = busOpen ? 'btn sm active-btn' : 'btn sm';
    elBtnHandoff.className = handOpen ? 'btn sm active-btn' : 'btn sm';
    elBtnFiles.className = filesOpen ? 'btn sm active-btn' : 'btn sm';
  }

  function openBusModal(open) {
    if (open) {
      elHandoffMask.className = 'modal-mask';
      elFilesMask.className = 'modal-mask files-dock';
    }
    elBusMask.className = open ? 'modal-mask open' : 'modal-mask';
    updatePanelButtons();
    if (open) loadBusTickets();
  }

  function getFilesApiBase() {
    if (state.files.scopeType === 'workspace' && state.files.scopeId) {
      return '/ag/api/workspaces/' + encodeURIComponent(state.files.scopeId) + '/files';
    }
    if (state.activeId) {
      return '/ag/api/sessions/' + encodeURIComponent(state.activeId) + '/files';
    }
    return '';
  }

  var overlayHistoryStack = [];
  var ignoreOverlayPopCount = 0;

  function pushOverlayHistory(tag) {
    if (!tag || !window.history || typeof window.history.pushState !== 'function') return;
    if (overlayHistoryStack.length && overlayHistoryStack[overlayHistoryStack.length - 1] === tag) return;
    overlayHistoryStack.push(tag);
    try {
      window.history.pushState({ agOverlay: tag, agDepth: overlayHistoryStack.length }, '');
    } catch (e) {}
  }

  function popOverlayHistory(tag) {
    var idx = overlayHistoryStack.lastIndexOf(tag);
    if (idx < 0) return;
    var steps = overlayHistoryStack.length - idx;
    overlayHistoryStack.splice(idx, steps);
    if (window.history && typeof window.history.go === 'function' && steps > 0) {
      ignoreOverlayPopCount += 1;
      try { window.history.go(-steps); } catch (e) { ignoreOverlayPopCount = Math.max(0, ignoreOverlayPopCount - 1); }
    }
  }

  function normalizeFilesWorkspaceKey(cwd) {
    var s = String(cwd || '').trim().replace(/\//g, '\\').replace(/\\+$/, '');
    return s.toLowerCase();
  }

  function resolveActiveSessionWorkspaceKey() {
    if (state.activeSession && state.activeSession.cwd) {
      return normalizeFilesWorkspaceKey(state.activeSession.cwd);
    }
    if (state.activeId && Array.isArray(state.sessions)) {
      for (var i = 0; i < state.sessions.length; i++) {
        if (state.sessions[i] && state.sessions[i].id === state.activeId && state.sessions[i].cwd) {
          return normalizeFilesWorkspaceKey(state.sessions[i].cwd);
        }
      }
    }
    return '';
  }

  function syncFilesPanelOnSessionChange() {
    if (!elFilesMask || elFilesMask.className.indexOf('open') < 0) return;
    var nextWsKey = resolveActiveSessionWorkspaceKey();
    var curWsKey = state.files.loadedWorkspaceKey || '';
    // 同工作区切换会话：保持文件区原状（不刷新目录树、不关闭当前正在阅读/朗读的文件）
    if (curWsKey && nextWsKey && curWsKey === nextWsKey) {
      if (state.files.scopeType === 'session' && state.activeId) {
        state.files.scopeId = state.activeId;
      }
      return;
    }
    // 切换到不同工作区的会话：自动刷新文件区到新工作区
    if (state.activeId) {
      state.files.scopeType = 'session';
      state.files.scopeId = state.activeId;
      state.files.scopeLabel = '';
      if (elFilesModalTitle) elFilesModalTitle.textContent = '📁 工作区文件';
    }
    initFilesPanel(true);
  }

  function openFilesModal(open, fromPopstate) {
    var needResetFiles = false;
    var skipReloadSameWs = false;
    if (open) {
      if (state.activeId) {
        var nextWsKey = resolveActiveSessionWorkspaceKey();
        var curWsKey = state.files.loadedWorkspaceKey || '';
        state.files.scopeType = 'session';
        state.files.scopeId = state.activeId;
        state.files.scopeLabel = '';
        if (elFilesModalTitle) elFilesModalTitle.textContent = '📁 工作区文件';
        if (curWsKey && nextWsKey) {
          if (curWsKey === nextWsKey && state.files.roots && state.files.roots.length > 0) {
            skipReloadSameWs = true;
          } else if (curWsKey !== nextWsKey) {
            needResetFiles = true;
          }
        }
      } else if (state.workspaces && state.workspaces.length) {
        state.files.scopeType = 'workspace';
        state.files.scopeId = state.workspaces[0].id;
        state.files.scopeLabel = state.workspaces[0].name;
        if (elFilesModalTitle) elFilesModalTitle.textContent = '📁 ' + state.workspaces[0].name;
      } else {
        showToast('请先打开一个项目会话或工作区');
        return;
      }
      elBusMask.className = 'modal-mask';
      elHandoffMask.className = 'modal-mask';
      if (!elFileEditorView || elFileEditorView.className.indexOf('open') < 0) {
        state.files.openedFrom = 'tree';
      }
      if (window.innerWidth < 1200) pushOverlayHistory('files');
    } else {
      stopActiveMediaPlayback();
      if (state.files.openedFrom === 'chat' && elFileEditorView && elFileEditorView.className.indexOf('open') >= 0) {
        showFileTreeView();
      }
      if (!fromPopstate) {
        if (overlayHistoryStack.indexOf('files') >= 0) popOverlayHistory('files');
        else if (overlayHistoryStack.indexOf('file-from-chat') >= 0) popOverlayHistory('file-from-chat');
        else if (overlayHistoryStack.indexOf('file-view') >= 0) popOverlayHistory('file-view');
      }
    }
    var isReading = elFileEditorView && elFileEditorView.className.indexOf('open') >= 0;
    elFilesMask.className = open ? ('modal-mask files-dock open' + (isReading ? ' reading-file' : '')) : 'modal-mask files-dock';
    updatePanelButtons();
    if (open && !skipReloadSameWs) initFilesPanel(needResetFiles);
  }

  function openWorkspaceFilesModal(wsId, wsName) {
    if (!wsId) return;
    state.files.scopeType = 'workspace';
    state.files.scopeId = wsId;
    state.files.scopeLabel = wsName || wsId;
    if (elFilesModalTitle) elFilesModalTitle.textContent = '📁 ' + (wsName || wsId);
    elBusMask.className = 'modal-mask';
    elHandoffMask.className = 'modal-mask';
    elFilesMask.className = 'modal-mask files-dock open';
    if (window.innerWidth < 1200) pushOverlayHistory('files');
    updatePanelButtons();
    initFilesPanel(true);
  }

  function formatBytesShort(n) {
    n = Number(n) || 0;
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
    return n + ' B';
  }

  // ===== 1. Git 改动 / Diff 预览面板（内嵌于工作区文件面板，0 额外 HTML 膨胀） =====
  var fileGitState = {
    mode: 'tree',
    loading: false,
    data: null,
    activeDiff: null,
    byPath: {},
    untrackedDirs: [],
    dirCounts: {},
    rootKey: ''
  };
  var elFilesModeTabs = null;
  var elBtnFilesTabTree = null;
  var elBtnFilesTabGit = null;
  var elFilesGitCntPill = null;
  var elFileGitChangesView = null;
  var elFilePreviewGitBadge = null;
  var elBtnFileDiffToggle = null;

  function normGitRelPath(p) {
    return String(p || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  }

  function rebuildFileGitIndex() {
    var byPath = {};
    var untrackedDirs = [];
    var dirCounts = {};
    var data = fileGitState.data;
    if (data && Array.isArray(data.repos)) {
      for (var i = 0; i < data.repos.length; i++) {
        var repo = data.repos[i];
        var files = repo && Array.isArray(repo.files) ? repo.files : [];
        for (var j = 0; j < files.length; j++) {
          var f = files[j];
          if (!f || !f.fullRelPath) continue;
          var fp = normGitRelPath(f.fullRelPath);
          var enriched = Object.assign({ repoName: repo.repoName || '', branch: repo.branch || '' }, f);
          byPath[fp] = enriched;
          if (f.isDir && f.untracked) {
            untrackedDirs.push({
              prefix: fp + '/',
              repoRel: f.repoRel || '',
              repoName: repo.repoName || '',
              branch: repo.branch || ''
            });
          }
          var parts = fp.split('/');
          var acc = '';
          for (var k = 0; k < parts.length - 1; k++) {
            acc = acc ? (acc + '/' + parts[k]) : parts[k];
            dirCounts[acc] = (dirCounts[acc] || 0) + 1;
          }
          if (f.isDir) {
            dirCounts[fp] = (dirCounts[fp] || 0) + 1;
          }
        }
      }
    }
    fileGitState.byPath = byPath;
    fileGitState.untrackedDirs = untrackedDirs;
    fileGitState.dirCounts = dirCounts;
  }

  function findFileGitInfo(relPath) {
    var fp = normGitRelPath(relPath);
    if (!fp) return null;
    if (fileGitState.byPath[fp]) return fileGitState.byPath[fp];
    for (var i = 0; i < fileGitState.untrackedDirs.length; i++) {
      var u = fileGitState.untrackedDirs[i];
      if (fp.indexOf(u.prefix) === 0) {
        var inner = u.repoRel ? fp.slice(u.repoRel.length + 1) : fp;
        return {
          status: '?',
          code: '??',
          relPath: inner,
          repoRel: u.repoRel,
          repoName: u.repoName,
          branch: u.branch,
          fullRelPath: fp,
          isDir: false,
          untracked: true,
          insertions: 0,
          deletions: 0
        };
      }
    }
    return null;
  }

  function formatFileGitBadgeText(g) {
    if (!g) return '';
    if (g.status === '?') return '? 未跟踪';
    var parts = [g.status];
    if (g.insertions > 0) parts.push('+' + g.insertions);
    if (g.deletions > 0) parts.push('-' + g.deletions);
    return parts.join(' ');
  }

  function updateFilePreviewGitControls() {
    ensureFilesGitUi();
    var f = state.files.currentFile;
    var g = f ? findFileGitInfo(f.relPath) : null;
    var isTextLike = f && (f.kind === 'text' || f.kind === 'too_large');
    if (elFilePreviewGitBadge) {
      if (g) {
        var stCls = g.status === '?' ? 'st-Q' : ('st-' + g.status);
        elFilePreviewGitBadge.className = 'file-git-pill ' + stCls;
        elFilePreviewGitBadge.textContent = formatFileGitBadgeText(g);
        elFilePreviewGitBadge.title = 'Git 状态：' + (g.code || g.status) + (g.repoName ? (' · ' + g.repoName) : '') + '（点击切换 Diff）';
        elFilePreviewGitBadge.style.display = 'inline-flex';
      } else {
        elFilePreviewGitBadge.style.display = 'none';
      }
    }
    if (elBtnFileDiffToggle) {
      var showBtn = Boolean(g && isTextLike && !state.files.editMode);
      elBtnFileDiffToggle.style.display = showBtn ? 'inline-flex' : 'none';
      if (showBtn) {
        elBtnFileDiffToggle.textContent = state.files.diffMode ? '原文件' : '± Diff';
        elBtnFileDiffToggle.className = state.files.diffMode ? 'btn sm active-btn' : 'btn sm';
      }
    }
  }

  function toggleCurrentFileDiff(forceOn) {
    var f = state.files.currentFile;
    if (!f) return;
    var g = findFileGitInfo(f.relPath);
    if (!g) {
      showToast('当前文件暂无未提交 Git 改动');
      return;
    }
    var nextOn = typeof forceOn === 'boolean' ? forceOn : !state.files.diffMode;
    if (!nextOn) {
      state.files.diffMode = false;
      state.files.diffLoading = false;
      renderCurrentFile({ skipRestoreScroll: false });
      return;
    }
    saveFileScrollPos(f, true);
    state.files.editMode = false;
    state.files.diffMode = true;
    state.files.diffLoading = true;
    state.files.diffData = null;
    renderCurrentFile({ skipRestoreScroll: true });
    var base = getFilesApiBase();
    if (!base) return;
    var q = '?root=' + encodeURIComponent(state.files.rootIndex || 0) +
      '&path=' + encodeURIComponent(g.relPath || f.relPath) +
      '&repo=' + encodeURIComponent(g.repoRel || '');
    api('GET', base + '/git-diff' + q).then(function(d) {
      if (!state.files.currentFile || state.files.currentFile.relPath !== f.relPath || !state.files.diffMode) return;
      state.files.diffLoading = false;
      state.files.diffData = Object.assign({ gitInfo: g }, d);
      renderCurrentFile({ skipRestoreScroll: true });
    }).catch(function(err) {
      if (!state.files.currentFile || state.files.currentFile.relPath !== f.relPath || !state.files.diffMode) return;
      state.files.diffLoading = false;
      state.files.diffData = { error: err.message, gitInfo: g };
      renderCurrentFile({ skipRestoreScroll: true });
    });
  }

  function ensureFilesGitUi() {
    var toolbar = elFilesMask ? elFilesMask.querySelector('.files-toolbar') : null;
    if (toolbar && !elFilesModeTabs) {
      var tabs = document.createElement('div');
      tabs.className = 'files-mode-tabs';
      tabs.id = 'filesModeTabs';
      tabs.innerHTML =
        '<button class="files-mode-tab active" id="btnFilesTabTree" type="button">📂 文件</button>' +
        '<button class="files-mode-tab" id="btnFilesTabGit" type="button">± 改动 <span class="git-cnt-pill" id="filesGitCntPill" style="display:none">0</span></button>';
      toolbar.insertBefore(tabs, toolbar.firstChild);
      elFilesModeTabs = tabs;
      elBtnFilesTabTree = document.getElementById('btnFilesTabTree');
      elBtnFilesTabGit = document.getElementById('btnFilesTabGit');
      elFilesGitCntPill = document.getElementById('filesGitCntPill');
      elBtnFilesTabTree.addEventListener('click', function() { switchFilesTab('tree'); });
      elBtnFilesTabGit.addEventListener('click', function() { switchFilesTab('git'); });
    }
    if (!elFilePreviewGitBadge && elFileCurPath && elFileCurPath.parentNode) {
      var badge = document.createElement('button');
      badge.className = 'file-git-pill';
      badge.id = 'filePreviewGitBadge';
      badge.type = 'button';
      badge.style.display = 'none';
      elFileCurPath.parentNode.insertBefore(badge, elFileCurPath.nextSibling);
      elFilePreviewGitBadge = badge;
      badge.addEventListener('click', function() { toggleCurrentFileDiff(); });
    }
    if (!elBtnFileDiffToggle && elBtnFileMdToggle && elBtnFileMdToggle.parentNode) {
      var diffBtn = document.createElement('button');
      diffBtn.className = 'btn sm';
      diffBtn.id = 'btnFileDiffToggle';
      diffBtn.type = 'button';
      diffBtn.textContent = '± Diff';
      diffBtn.title = '查看当前文件 Git Diff 差异';
      diffBtn.style.display = 'none';
      elBtnFileMdToggle.parentNode.insertBefore(diffBtn, elBtnFileMdToggle.nextSibling);
      elBtnFileDiffToggle = diffBtn;
      diffBtn.addEventListener('click', function() { toggleCurrentFileDiff(); });
    }
    if (elFileTreeView && elFileTreeView.parentNode && !elFileGitChangesView) {
      var gitBox = document.createElement('div');
      gitBox.className = 'git-changes-wrap';
      gitBox.id = 'fileGitChangesView';
      elFileTreeView.parentNode.insertBefore(gitBox, elFileTreeView.nextSibling);
      elFileGitChangesView = gitBox;
      gitBox.addEventListener('click', function(e) {
        var t = e.target;
        while (t && t !== gitBox) {
          if (t.getAttribute) {
            if (t.getAttribute('data-git-back') === '1') {
              fileGitState.activeDiff = null;
              renderGitChangesView();
              return;
            }
            var openPath = t.getAttribute('data-git-open-file');
            if (openPath) {
              state.files.openedFrom = 'git';
              openWorkspaceFile(openPath);
              return;
            }
            var refPath = t.getAttribute('data-git-ref-file');
            if (refPath) {
              var cur = elInput.value || '';
              elInput.value = (cur ? (cur + ' ') : '') + '@' + refPath + ' ';
              autoResize();
              updateComposerButtons();
              elInput.focus();
              if (window.innerWidth < 1200) openFilesModal(false);
              showToast('已引用改动文件到输入框');
              return;
            }
            var diffPath = t.getAttribute('data-git-diff-path');
            if (diffPath !== null) {
              var diffRepo = t.getAttribute('data-git-diff-repo') || '';
              var fullPath = t.getAttribute('data-git-full-path') || diffPath;
              openGitFileDiff(diffRepo, diffPath, fullPath);
              return;
            }
          }
          t = t.parentNode;
        }
      });
    }
  }

  function switchFilesTab(mode) {
    ensureFilesGitUi();
    fileGitState.mode = mode === 'git' ? 'git' : 'tree';
    if (elBtnFilesTabTree) elBtnFilesTabTree.className = fileGitState.mode === 'tree' ? 'files-mode-tab active' : 'files-mode-tab';
    if (elBtnFilesTabGit) elBtnFilesTabGit.className = fileGitState.mode === 'git' ? 'files-mode-tab active' : 'files-mode-tab';
    if (elFileEditorView && elFileEditorView.className.indexOf('open') >= 0) return;
    if (elFileTreeView) elFileTreeView.style.display = fileGitState.mode === 'tree' ? 'block' : 'none';
    if (elFileGitChangesView) elFileGitChangesView.className = fileGitState.mode === 'git' ? 'git-changes-wrap open' : 'git-changes-wrap';
    if (fileGitState.mode === 'git') {
      fileGitState.activeDiff = null;
      loadWorkspaceGitChanges(false);
    }
  }

  function renderUnifiedDiffLines(diffText) {
    var lines = String(diffText || '').replace(/\r\n/g, '\n').split('\n');
    var html = '<div class="diff-lines">';
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i];
      var cls = 'diff-line';
      if (ln.indexOf('@@') === 0) cls += ' hunk';
      else if (ln.indexOf('+++') === 0 || ln.indexOf('---') === 0 || ln.indexOf('diff --git') === 0 || ln.indexOf('index ') === 0) cls += ' meta';
      else if (ln.indexOf('+') === 0) cls += ' add';
      else if (ln.indexOf('-') === 0) cls += ' del';
      html += '<div class="' + cls + '">' + escHtml(ln) + '</div>';
    }
    html += '</div>';
    return html;
  }

  function renderGitChangesView() {
    ensureFilesGitUi();
    if (!elFileGitChangesView) return;
    if (fileGitState.activeDiff) {
      var d = fileGitState.activeDiff;
      var truncNote = d.truncated ? '<div class="perm-fix" style="margin-bottom:6px">Diff 内容较长，已截断显示前 160 KB</div>' : '';
      elFileGitChangesView.innerHTML =
        '<div class="git-diff-box">' +
          '<div class="git-diff-bar">' +
            '<button class="btn sm" type="button" data-git-back="1">← 改动列表</button>' +
            '<span class="git-path" title="' + escHtml(d.fullRelPath) + '">' + escHtml(d.fullRelPath) + '</span>' +
            (!d.isDir ? ('<button class="btn sm" type="button" data-git-open-file="' + escHtml(d.fullRelPath) + '">打开原文件</button>') : '') +
            '<button class="btn sm" type="button" data-git-ref-file="' + escHtml(d.fullRelPath) + '">@ 引用</button>' +
          '</div>' +
          truncNote +
          (d.diff ? renderUnifiedDiffLines(d.diff) : '<div class="item-sub" style="padding:14px;text-align:center">暂无文本差异内容</div>') +
        '</div>';
      return;
    }
    if (fileGitState.loading) {
      elFileGitChangesView.innerHTML = '<div class="item-sub" style="padding:16px;text-align:center">正在扫描 Git 改动...</div>';
      return;
    }
    var data = fileGitState.data;
    if (!data || !data.isGitRepo) {
      elFileGitChangesView.innerHTML = '<div class="item-sub" style="padding:16px;text-align:center">当前工作区不是 Git 仓库（或未检测到子仓库）</div>';
      return;
    }
    var repos = data.repos || [];
    var total = Number(data.totalChanged) || 0;
    if (!total) {
      elFileGitChangesView.innerHTML = '<div class="item-sub" style="padding:18px;text-align:center">✨ 工作区干净，当前无未提交改动</div>';
      return;
    }
    var html = '';
    for (var i = 0; i < repos.length; i++) {
      var repo = repos[i];
      if (!repo.files || !repo.files.length) continue;
      html += '<div class="git-repo-hdr"><span>📦 ' + escHtml(repo.repoName) + (repo.branch ? (' (' + escHtml(repo.branch) + ')') : '') + '</span><span>' + repo.files.length + ' 项</span></div>';
      var showLimit = Math.min(repo.files.length, 60);
      for (var j = 0; j < showLimit; j++) {
        var f = repo.files[j];
        var stCls = f.status === '?' ? 'st-Q' : ('st-' + f.status);
        var statHtml = '';
        if (f.insertions > 0 || f.deletions > 0) {
          statHtml = '<span class="git-numstat">' +
            (f.insertions > 0 ? ('<span class="ins">+' + f.insertions + '</span>') : '') +
            (f.deletions > 0 ? ('<span class="del">-' + f.deletions + '</span>') : '') +
          '</span>';
        }
        html +=
          '<div class="git-file-row" data-git-diff-repo="' + escHtml(f.repoRel || '') + '" data-git-diff-path="' + escHtml(f.relPath) + '" data-git-full-path="' + escHtml(f.fullRelPath) + '">' +
            '<span class="git-code ' + stCls + '">' + escHtml(f.status) + '</span>' +
            '<span class="git-path" title="' + escHtml(f.fullRelPath) + '">' + escHtml(f.relPath) + '</span>' +
            statHtml +
          '</div>';
      }
      if (repo.files.length > showLimit) {
        html += '<div class="item-sub" style="padding:4px 8px 8px">… 其余 ' + (repo.files.length - showLimit) + ' 项已折叠</div>';
      }
    }
    elFileGitChangesView.innerHTML = html;
  }

  function loadWorkspaceGitChanges(silent, forceRefresh) {
    ensureFilesGitUi();
    var base = getFilesApiBase();
    if (!base) return;
    var reqKey = base + '#' + (state.files.rootIndex || 0);
    if (!silent) {
      fileGitState.loading = true;
      renderGitChangesView();
    }
    var q = '?root=' + encodeURIComponent(state.files.rootIndex || 0) + (forceRefresh ? '&refresh=1' : '');
    api('GET', base + '/git-status' + q).then(function(d) {
      fileGitState.loading = false;
      fileGitState.data = d;
      fileGitState.rootKey = reqKey;
      rebuildFileGitIndex();
      var cnt = (d && typeof d.totalChanged === 'number') ? d.totalChanged : 0;
      if (elFilesGitCntPill) {
        elFilesGitCntPill.textContent = String(cnt);
        elFilesGitCntPill.style.display = cnt > 0 ? 'inline-flex' : 'none';
      }
      if (fileGitState.mode === 'git') renderGitChangesView();
      else renderFileTree();
      if (state.files.currentFile) updateFilePreviewGitControls();
    }).catch(function(err) {
      fileGitState.loading = false;
      if (!silent && elFileGitChangesView) {
        elFileGitChangesView.innerHTML = '<div class="item-sub" style="padding:14px;color:#fda4af">读取 Git 改动失败：' + escHtml(err.message) + '</div>';
      }
    });
  }

  function openGitFileDiff(repoRel, relPath, fullRelPath) {
    var base = getFilesApiBase();
    if (!base) return;
    fileGitState.loading = true;
    renderGitChangesView();
    var q = '?root=' + encodeURIComponent(state.files.rootIndex || 0) +
      '&path=' + encodeURIComponent(relPath || '') +
      '&repo=' + encodeURIComponent(repoRel || '');
    api('GET', base + '/git-diff' + q).then(function(d) {
      fileGitState.loading = false;
      fileGitState.activeDiff = Object.assign({ fullRelPath: fullRelPath || relPath }, d);
      renderGitChangesView();
    }).catch(function(err) {
      fileGitState.loading = false;
      showToast('读取 Diff 失败：' + err.message, 3200);
      renderGitChangesView();
    });
  }

  function initFilesPanel(resetRoot) {
    ensureFilesGitUi();
    var base = getFilesApiBase();
    if (!base) return;
    if (resetRoot) {
      state.files.rootIndex = 0;
      state.files.expanded = {};
      state.files.cache = {};
      state.files.selectedDir = '';
      state.files.currentFile = null;
      state.files.editMode = false;
      state.files.dirty = false;
      fileGitState.activeDiff = null;
      showFileTreeView();
    }
    api('GET', base + '/roots').then(function(d) {
      state.files.roots = d.roots || [];
      var root0Path = (state.files.roots[0] && state.files.roots[0].path) ? state.files.roots[0].path : '';
      var fallbackKey = resolveActiveSessionWorkspaceKey();
      state.files.loadedWorkspaceKey = normalizeFilesWorkspaceKey(root0Path) || fallbackKey;
      var html = '';
      for (var i = 0; i < state.files.roots.length; i++) {
        var r = state.files.roots[i];
        html += '<option value="' + r.index + '">' + escHtml(r.label) + '</option>';
      }
      elFilesRootSel.innerHTML = html;
      elFilesRootSel.value = String(state.files.rootIndex || 0);
      loadTreeDir('');
      loadWorkspaceGitChanges(true);
    }).catch(function(err) {
      elFileTreeView.innerHTML = '<div class="item-sub" style="padding:12px">读取目录失败：' + escHtml(err.message) + '</div>';
    });
  }

  function loadTreeDir(relPath) {
    var base = getFilesApiBase();
    if (!base) return Promise.resolve();
    var q = '?root=' + encodeURIComponent(state.files.rootIndex) +
      '&path=' + encodeURIComponent(relPath || '') +
      '&showHidden=' + (state.files.showHidden ? '1' : '0');
    return api('GET', base + '/tree' + q).then(function(d) {
      state.files.cache[relPath || ''] = d.entries || [];
      renderFileTree();
    }).catch(function(err) {
      showToast('展开目录失败：' + err.message, 3000);
    });
  }

  function fileIcon(e) {
    if (e.isDir) return state.files.expanded[e.relPath] ? '📂' : '📁';
    var ext = e.ext || '';
    if (ext === '.md' || ext === '.txt') return '📝';
    if (ext === '.mp4' || ext === '.m4v' || ext === '.webm' || ext === '.mov' || ext === '.ogv') return '🎬';
    if (ext === '.mp3' || ext === '.wav' || ext === '.ogg' || ext === '.m4a' || ext === '.aac' || ext === '.flac' || ext === '.opus' || ext === '.weba') return '🎵';
    if (ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp' || ext === '.svg' || ext === '.gif' || ext === '.bmp' || ext === '.ico' || ext === '.avif') return '🖼';
    if (ext === '.pdf') return '📕';
    if (ext === '.csv' || ext === '.tsv') return '📊';
    if (ext === '.json' || ext === '.yaml' || ext === '.yml' || ext === '.toml') return '⚙';
    return '📄';
  }

  function renderTreeBranch(relPath, depth) {
    var entries = state.files.cache[relPath || ''];
    if (!entries) return '';
    var html = '';
    var pad = 8 + depth * 14;
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      var isSel = state.files.currentFile && state.files.currentFile.relPath === e.relPath;
      var gitBadgeHtml = '';
      if (e.isDir) {
        var dirCnt = fileGitState.dirCounts[normGitRelPath(e.relPath)] || 0;
        if (dirCnt > 0) {
          gitBadgeHtml = '<span class="tree-git-dir-dot" title="含 ' + dirCnt + ' 项未提交改动">' + (dirCnt > 99 ? '99+' : dirCnt) + '</span>';
        }
      } else {
        var fg = findFileGitInfo(e.relPath);
        if (fg) {
          var gCls = fg.status === '?' ? 'st-Q' : ('st-' + fg.status);
          gitBadgeHtml = '<span class="git-code ' + gCls + ' tree-git-badge" title="Git ' + escHtml(fg.code || fg.status) + '">' + escHtml(fg.status) + '</span>';
        }
      }
      html +=
        '<div class="tree-row ' + (isSel ? 'selected' : '') + '" style="padding-left:' + pad + 'px" ' +
          (e.isDir ? ('data-tree-dir="' + escHtml(e.relPath) + '"') : ('data-tree-file="' + escHtml(e.relPath) + '"')) + '>' +
          '<span>' + fileIcon(e) + '</span>' +
          '<span class="tree-name">' + escHtml(e.name) + '</span>' +
          gitBadgeHtml +
          (!e.isDir ? ('<span class="tree-size">' + escHtml(formatBytesShort(e.size)) + '</span>') : '') +
          '<button class="tree-act" type="button" data-tree-rename="' + escHtml(e.relPath) + '" title="重命名">✎</button>' +
          '<button class="tree-act del" type="button" data-tree-trash="' + escHtml(e.relPath) + '" title="移入.trash">✕</button>' +
        '</div>';
      if (e.isDir && state.files.expanded[e.relPath]) {
        html += renderTreeBranch(e.relPath, depth + 1);
      }
    }
    return html;
  }

  function renderFileTree() {
    var html = renderTreeBranch('', 0);
    elFileTreeView.innerHTML = html || '<div class="item-sub" style="padding:14px;text-align:center">空目录</div>';
  }

  var FILE_SCROLL_KEY = 'ag_file_scroll_pos_v1';
  var FILE_READER_FS_KEY = 'ag_reader_fs_v1';
  var FILE_RAIL_MAX_TICKS = 80;

  function loadReaderFontSize() {
    var def = window.innerWidth <= 640 ? 16.5 : 15.5;
    try {
      var raw = parseFloat(localStorage.getItem(FILE_READER_FS_KEY));
      if (!isNaN(raw) && raw >= 13 && raw <= 22) return raw;
    } catch (e) {}
    return def;
  }

  function applyReaderFontSize(px, persist) {
    var val = Math.max(13, Math.min(22, Math.round(Number(px || 15.5) * 2) / 2));
    state.files.readerFontSize = val;
    if (elFileBody && elFileBody.style && typeof elFileBody.style.setProperty === 'function') {
      elFileBody.style.setProperty('--reader-fs', val + 'px');
    }
    if (elFileFontVal) elFileFontVal.textContent = val + 'px';
    if (persist) {
      try { localStorage.setItem(FILE_READER_FS_KEY, String(val)); } catch (e) {}
    }
  }

  state.files.readerFontSize = loadReaderFontSize();

  function ensureFileSearchBar() {
    if (elFileSearchBar) return elFileSearchBar;
    if (!elFileEditorView || !elFileStage) return null;
    var bar = document.createElement('div');
    bar.className = 'file-search-bar';
    bar.id = 'fileSearchBar';
    bar.innerHTML =
      '<input class="file-search-input" id="fileSearchInput" type="search" placeholder="在当前文件中查找关键词..." autocomplete="off">' +
      '<span class="file-search-count" id="fileSearchCount">0/0</span>' +
      '<button class="btn sm" id="btnFileSearchPrev" type="button" title="上一处">↑</button>' +
      '<button class="btn sm" id="btnFileSearchNext" type="button" title="下一处">↓</button>' +
      '<button class="btn sm" id="btnFileSearchClose" type="button" title="关闭查找">×</button>';
    elFileEditorView.insertBefore(bar, elFileStage);
    elFileSearchBar = bar;
    elFileSearchInput = document.getElementById('fileSearchInput');
    elFileSearchCount = document.getElementById('fileSearchCount');
    elBtnFileSearchPrev = document.getElementById('btnFileSearchPrev');
    elBtnFileSearchNext = document.getElementById('btnFileSearchNext');
    elBtnFileSearchClose = document.getElementById('btnFileSearchClose');

    elFileSearchInput.addEventListener('input', function() {
      state.files.searchQuery = elFileSearchInput.value;
      if (state.files.searchTimer) clearTimeout(state.files.searchTimer);
      state.files.searchTimer = setTimeout(function() { runFileSearch(false); }, 110);
    });
    elFileSearchInput.addEventListener('keydown', function(ev) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        if (!state.files.searchMatches.length && elFileSearchInput.value) {
          state.files.searchQuery = elFileSearchInput.value;
          runFileSearch(false);
        } else {
          navigateFileSearch(ev.shiftKey ? -1 : 1);
        }
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        openFileSearch(false);
      }
    });
    elBtnFileSearchPrev.addEventListener('click', function() { navigateFileSearch(-1); });
    elBtnFileSearchNext.addEventListener('click', function() { navigateFileSearch(1); });
    elBtnFileSearchClose.addEventListener('click', function() { openFileSearch(false); });
    return bar;
  }

  function isProseTextFile(f) {
    if (!f) return false;
    if (f.kind !== 'text' && f.kind !== 'too_large') return false;
    if (f.isMarkdown) return false;
    var ext = String(f.ext || '').toLowerCase();
    return ext === '.txt' || ext === '.text' || ext === '.log' || ext === '.rst' ||
      ext === '.adoc' || ext === '.srt' || ext === '.vtt' || ext === '.lrc' || ext === '';
  }

  function detectFileEol(text) {
    return String(text || '').indexOf('\r\n') >= 0 ? '\r\n' : '\n';
  }

  function isChapterHeadingLine(line) {
    var s = String(line || '').trim();
    if (!s || s.length > 64) return false;
    if (/^(第[零一二三四五六七八九十百千万两〇0-9]{1,8}[章节回卷节部篇集]|序章|楔子|尾声|番外|引子|后记|终章)(\s|$|[：:·—\-（(])/.test(s)) return true;
    if (/^(Chapter|Part|Section|Act|Episode)\s+[0-9IVXLC]+/i.test(s)) return true;
    if (/^#{1,6}\s+\S/.test(s)) return true;
    if (/^【[^】]{1,24}】$/.test(s)) return true;
    return false;
  }

  function summarizeFileSnippet(text, maxLen) {
    var clean = String(text || '').replace(/\s+/g, ' ').trim();
    var lim = maxLen || 60;
    if (clean.length <= lim) return clean;
    return clean.slice(0, lim) + '…';
  }

  function parseFileParagraphBlocks(text) {
    var raw = String(text || '').replace(/\r\n/g, '\n');
    var lines = raw.split('\n');
    var nonEmptyCount = 0;
    var blankBetween = 0;
    var seenText = false;
    for (var i = 0; i < lines.length; i++) {
      if (lines[i].trim()) {
        nonEmptyCount += 1;
        seenText = true;
      } else if (seenText) {
        blankBetween += 1;
      }
    }
    // 中文网文/章节 TXT 常见“每行一段、无空行”格式；若空行较少则按非空单行切段，否则按空行合并段落
    var linePerPara = nonEmptyCount >= 6 && (blankBetween * 5 < nonEmptyCount);
    var blocks = [];
    var curStart = -1;
    var curLines = [];

    function flushCur(endIdx) {
      if (curStart < 0 || !curLines.length) return;
      var body = curLines.join('\n');
      blocks.push({
        idx: blocks.length,
        startLine: curStart + 1,
        endLine: endIdx + 1,
        text: body,
        excerpt: summarizeFileSnippet(body, 64),
        isChapter: curLines.length === 1 && isChapterHeadingLine(curLines[0])
      });
      curStart = -1;
      curLines = [];
    }

    for (var j = 0; j < lines.length; j++) {
      var ln = lines[j];
      if (!ln.trim()) {
        flushCur(j - 1);
        continue;
      }
      if (isChapterHeadingLine(ln)) {
        flushCur(j - 1);
        blocks.push({
          idx: blocks.length,
          startLine: j + 1,
          endLine: j + 1,
          text: ln,
          excerpt: summarizeFileSnippet(ln, 64),
          isChapter: true
        });
        continue;
      }
      if (linePerPara) {
        blocks.push({
          idx: blocks.length,
          startLine: j + 1,
          endLine: j + 1,
          text: ln,
          excerpt: summarizeFileSnippet(ln, 64),
          isChapter: false
        });
      } else {
        if (curStart < 0) curStart = j;
        curLines.push(ln);
      }
    }
    flushCur(lines.length - 1);
    return blocks;
  }

  function spliceParagraphIntoContent(rawContent, startLine, endLine, nextParaText) {
    var raw = String(rawContent || '');
    var eol = detectFileEol(raw);
    var lines = raw.replace(/\r\n/g, '\n').split('\n');
    var sIdx = Math.max(0, (parseInt(startLine, 10) || 1) - 1);
    var eIdx = Math.max(sIdx, (parseInt(endLine, 10) || (sIdx + 1)) - 1);
    var replacementLines = String(nextParaText === undefined || nextParaText === null ? '' : nextParaText).replace(/\r\n/g, '\n').split('\n');
    var out = lines.slice(0, sIdx).concat(replacementLines).concat(lines.slice(eIdx + 1));
    return out.join(eol);
  }

  function isCsvTableFile(f) {
    if (!f) return false;
    var ext = String(f.ext || '').toLowerCase();
    return (f.kind === 'text' || f.kind === 'too_large') && (ext === '.csv' || ext === '.tsv');
  }

  function parseCsvRows(text, delim, maxRows) {
    var rows = [];
    var row = [];
    var cell = '';
    var inQuotes = false;
    var src = String(text || '');
    var lim = maxRows || 500;
    for (var i = 0; i < src.length; i++) {
      var ch = src.charAt(i);
      if (inQuotes) {
        if (ch === '"') {
          if (i + 1 < src.length && src.charAt(i + 1) === '"') {
            cell += '"';
            i += 1;
          } else {
            inQuotes = false;
          }
        } else {
          cell += ch;
        }
      } else {
        if (ch === '"' && !cell) {
          inQuotes = true;
        } else if (ch === delim) {
          row.push(cell);
          cell = '';
        } else if (ch === '\r') {
          if (i + 1 < src.length && src.charAt(i + 1) === '\n') i += 1;
          row.push(cell);
          rows.push(row);
          row = [];
          cell = '';
          if (rows.length >= lim) return { rows: rows, truncated: i < src.length - 1 };
        } else if (ch === '\n') {
          row.push(cell);
          rows.push(row);
          row = [];
          cell = '';
          if (rows.length >= lim) return { rows: rows, truncated: i < src.length - 1 };
        } else {
          cell += ch;
        }
      }
    }
    if (cell.length > 0 || row.length > 0) {
      row.push(cell);
      rows.push(row);
    }
    return { rows: rows, truncated: false };
  }

  function renderCsvTableHtml(f) {
    var delim = String(f.ext || '').toLowerCase() === '.tsv' ? '\t' : ',';
    var parsed = parseCsvRows(f.content || '', delim, 500);
    var rows = parsed.rows || [];
    if (!rows.length) return '<div class="item-sub" style="padding:16px;text-align:center">空表格文件</div>';
    var colCnt = 0;
    for (var ci = 0; ci < rows.length; ci++) {
      if (rows[ci].length > colCnt) colCnt = rows[ci].length;
    }
    var headRow = rows[0] || [];
    var html = '';
    if (parsed.truncated) {
      html += '<div class="perm-fix" style="margin-bottom:8px">表格行数较多，当前预览前 500 行（可切「源码」查看全文）</div>';
    }
    html += '<div class="file-csv-wrap"><table class="file-csv-tbl"><thead><tr><th class="file-csv-rn">#</th>';
    for (var h = 0; h < colCnt; h++) {
      html += '<th>' + escHtml(headRow[h] !== undefined ? headRow[h] : ('列' + (h + 1))) + '</th>';
    }
    html += '</tr></thead><tbody>';
    for (var r = 1; r < rows.length; r++) {
      html += '<tr><td class="file-csv-rn">' + r + '</td>';
      for (var c = 0; c < colCnt; c++) {
        html += '<td>' + escHtml(rows[r][c] !== undefined ? rows[r][c] : '') + '</td>';
      }
      html += '</tr>';
    }
    html += '</tbody></table></div>';
    return html;
  }

  function stopActiveMediaPlayback() {
    if (typeof stopFileTts === 'function') {
      var curPathNow = (state.files && state.files.currentFile) ? String(state.files.currentFile.relPath || '') : '';
      if (!curPathNow || (fileTtsState && fileTtsState.filePath && fileTtsState.filePath !== curPathNow)) {
        stopFileTts(false);
      }
    }
    if (!elFileBody) return;
    var els = elFileBody.querySelectorAll('video, audio');
    for (var i = 0; i < els.length; i++) {
      try {
        els[i].pause();
        els[i].removeAttribute('src');
        els[i].load();
      } catch (e) {}
    }
  }

  function getFileViewMode(f) {
    if (!f) return 'other';
    if (state.files.editMode) return 'edit';
    if (f.kind === 'image' || f.kind === 'video' || f.kind === 'audio' || f.kind === 'pdf' || f.kind === 'binary') return 'other';
    if (f.isMarkdown && state.files.mdPreview && !state.files.highlightLine) return 'md';
    if (isCsvTableFile(f) && state.files.csvTableMode && !state.files.highlightLine) return 'csv';
    if (isProseTextFile(f) && state.files.readerMode && !state.files.highlightLine) return 'reader';
    return 'code';
  }

  function getFileScrollKey(f) {
    if (!f || !f.relPath) return '';
    return (state.files.scopeType || 'session') + '|' + String(state.files.rootIndex || 0) + '|' + f.relPath;
  }

  function readFileScrollMap() {
    try {
      var raw = localStorage.getItem(FILE_SCROLL_KEY);
      if (raw) {
        var obj = JSON.parse(raw);
        if (obj && typeof obj === 'object') return obj;
      }
    } catch (e) {}
    return {};
  }

  function writeFileScrollMap(map) {
    try {
      var keys = Object.keys(map || {});
      if (keys.length > 80) {
        keys.sort(function(a, b) {
          return ((map[a] && map[a].ts) || 0) - ((map[b] && map[b].ts) || 0);
        });
        for (var i = 0; i < keys.length - 80; i++) {
          delete map[keys[i]];
        }
      }
      localStorage.setItem(FILE_SCROLL_KEY, JSON.stringify(map));
    } catch (e) {}
  }

  function computeFileScrollProgress() {
    if (!elFileBody) return 0;
    var maxScroll = elFileBody.scrollHeight - elFileBody.clientHeight;
    if (maxScroll <= 4) return 100;
    var pct = Math.round((elFileBody.scrollTop / maxScroll) * 100);
    if (pct < 0) pct = 0;
    if (pct > 100) pct = 100;
    return pct;
  }

  function updateFileCurMeta() {
    var f = state.files.currentFile;
    if (!f || !elFileCurMeta) return;
    var sizeStr = formatBytesShort(f.size);
    if (state.files.dirty) {
      elFileCurMeta.textContent = sizeStr + ' · 未保存';
      return;
    }
    if (state.files.editMode) {
      elFileCurMeta.textContent = sizeStr + ' · 编辑中';
      return;
    }
    var mode = getFileViewMode(f);
    if (mode === 'other') {
      elFileCurMeta.textContent = sizeStr + ' · 只读';
      return;
    }
    var pct = computeFileScrollProgress();
    state.files.scrollProgressPct = pct;
    var label = mode === 'reader' ? '阅读' : (mode === 'md' ? '预览' : '源码');
    elFileCurMeta.textContent = sizeStr + ' · ' + label + ' ' + pct + '%';
  }

  function saveFileScrollPos(f, immediate) {
    if (!f || !elFileBody) return;
    var mode = getFileViewMode(f);
    if (mode === 'edit' || mode === 'other') return;
    function commit() {
      var key = getFileScrollKey(f);
      if (!key) return;
      var maxScroll = Math.max(0, elFileBody.scrollHeight - elFileBody.clientHeight);
      var st = elFileBody.scrollTop;
      var ratio = maxScroll > 0 ? (st / maxScroll) : 0;
      var activeTick = state.files.railTicks[state.files.railActiveIdx] || null;
      var map = readFileScrollMap();
      map[key] = {
        scrollTop: st,
        ratio: ratio,
        paraIdx: activeTick && typeof activeTick.paraStart === 'number' ? activeTick.paraStart : -1,
        line: activeTick && activeTick.startLine ? activeTick.startLine : 1,
        mode: mode,
        ts: Date.now()
      };
      state.files.lastSavedScrollTop = st;
      writeFileScrollMap(map);
    }
    if (state.files.scrollSaveTimer) {
      clearTimeout(state.files.scrollSaveTimer);
      state.files.scrollSaveTimer = null;
    }
    if (immediate) {
      commit();
    } else {
      state.files.scrollSaveTimer = setTimeout(commit, 180);
    }
  }

  function restoreFileScrollPos(f) {
    if (!f || !elFileBody) return;
    if (state.files.highlightLine || state.files.editMode) return;
    var key = getFileScrollKey(f);
    if (!key) return;
    var map = readFileScrollMap();
    var rec = map[key];
    if (!rec) {
      elFileBody.scrollTop = 0;
      return;
    }
    var maxScroll = Math.max(0, elFileBody.scrollHeight - elFileBody.clientHeight);
    var mode = getFileViewMode(f);
    if (rec.mode === mode && typeof rec.scrollTop === 'number' && rec.scrollTop > 0) {
      elFileBody.scrollTop = Math.min(maxScroll, rec.scrollTop);
    } else if (mode === 'reader' && typeof rec.paraIdx === 'number' && rec.paraIdx >= 0) {
      var pEl = elFileBody.querySelector('.reader-para[data-para-idx="' + rec.paraIdx + '"]');
      if (pEl) {
        elFileBody.scrollTop = Math.max(0, pEl.offsetTop - 16);
      } else if (typeof rec.ratio === 'number') {
        elFileBody.scrollTop = Math.round(maxScroll * rec.ratio);
      }
    } else if (typeof rec.ratio === 'number' && rec.ratio > 0) {
      elFileBody.scrollTop = Math.round(maxScroll * rec.ratio);
    }
    state.files.lastSavedScrollTop = elFileBody.scrollTop;
  }

  function clearFileRail() {
    state.files.railTicks = [];
    state.files.railActiveIdx = -1;
    state.files.railHoverIdx = -1;
    state.files.railTouchActive = false;
    if (elFileRail) {
      elFileRail.className = 'file-rail';
      elFileRail.innerHTML = '';
    }
    if (elFilePreviewCard) {
      elFilePreviewCard.className = 'file-preview';
      elFilePreviewCard.setAttribute('aria-hidden', 'true');
    }
    if (elFileBody) {
      elFileBody.className = 'file-body';
    }
  }

  function buildFileRailTicks(f, mode) {
    var ticks = [];
    if (!f || mode === 'edit' || mode === 'other') return ticks;

    if (mode === 'reader') {
      var blocks = state.files.paraBlocks || [];
      if (blocks.length < 2) return ticks;
      if (blocks.length <= FILE_RAIL_MAX_TICKS) {
        for (var i = 0; i < blocks.length; i++) {
          var b = blocks[i];
          ticks.push({
            kind: 'reader',
            paraStart: i,
            paraEnd: i,
            jumpPara: i,
            startLine: b.startLine,
            endLine: b.endLine,
            isChapter: b.isChapter,
            label: '第 ' + (i + 1) + ' 段',
            lineRange: 'L' + b.startLine + (b.endLine > b.startLine ? ('-L' + b.endLine) : ''),
            title: b.isChapter ? b.excerpt : '',
            excerpt: b.isChapter ? ((blocks[i + 1] && blocks[i + 1].excerpt) || b.excerpt) : b.excerpt
          });
        }
        return ticks;
      }
      var bucketCount = FILE_RAIL_MAX_TICKS;
      for (var k = 0; k < bucketCount; k++) {
        var sIdx = Math.floor((k * blocks.length) / bucketCount);
        var eIdx = Math.max(sIdx, Math.floor(((k + 1) * blocks.length) / bucketCount) - 1);
        var chapIdx = -1;
        for (var p = sIdx; p <= eIdx; p++) {
          if (blocks[p].isChapter) { chapIdx = p; break; }
        }
        var lead = chapIdx >= 0 ? blocks[chapIdx] : blocks[sIdx];
        var nextBody = (chapIdx >= 0 && blocks[chapIdx + 1]) ? blocks[chapIdx + 1].excerpt : lead.excerpt;
        ticks.push({
          kind: 'reader',
          paraStart: sIdx,
          paraEnd: eIdx,
          jumpPara: chapIdx >= 0 ? chapIdx : sIdx,
          startLine: blocks[sIdx].startLine,
          endLine: blocks[eIdx].endLine,
          isChapter: chapIdx >= 0,
          label: '第 ' + (sIdx + 1) + (eIdx > sIdx ? ('-' + (eIdx + 1)) : '') + ' 段',
          lineRange: 'L' + blocks[sIdx].startLine + '-L' + blocks[eIdx].endLine,
          title: chapIdx >= 0 ? lead.excerpt : '',
          excerpt: nextBody
        });
      }
      return ticks;
    }

    if (mode === 'md') {
      var mdWrap = elFileBody ? elFileBody.querySelector('.md') : null;
      if (!mdWrap) return ticks;
      var kids = mdWrap.children;
      var items = [];
      for (var m = 0; m < kids.length; m++) {
        var el = kids[m];
        var txt = (el.textContent || '').trim();
        if (!txt) continue;
        el.setAttribute('data-md-idx', String(items.length));
        var tag = (el.tagName || '').toUpperCase();
        var isHead = tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4';
        items.push({
          idx: items.length,
          el: el,
          tag: tag,
          isChapter: isHead,
          excerpt: summarizeFileSnippet(txt, 64)
        });
      }
      if (items.length < 2) return ticks;
      var mCount = Math.min(FILE_RAIL_MAX_TICKS, items.length);
      for (var mi = 0; mi < mCount; mi++) {
        var ms = Math.floor((mi * items.length) / mCount);
        var me = Math.max(ms, Math.floor(((mi + 1) * items.length) / mCount) - 1);
        var mChap = -1;
        for (var mp = ms; mp <= me; mp++) {
          if (items[mp].isChapter) { mChap = mp; break; }
        }
        var mLead = mChap >= 0 ? items[mChap] : items[ms];
        var mNext = (mChap >= 0 && items[mChap + 1]) ? items[mChap + 1].excerpt : mLead.excerpt;
        ticks.push({
          kind: 'md',
          mdStart: ms,
          mdEnd: me,
          jumpMd: mChap >= 0 ? mChap : ms,
          isChapter: mChap >= 0,
          label: mChap >= 0 ? (mLead.tag + ' 章节') : ('第 ' + (ms + 1) + ' 块'),
          lineRange: (ms + 1) + '/' + items.length,
          title: mChap >= 0 ? mLead.excerpt : '',
          excerpt: mNext
        });
      }
      return ticks;
    }

    // code / source mode
    var codeLines = String(f.content || '').replace(/\r\n/g, '\n').split('\n');
    if (codeLines.length < 4) return ticks;
    var step = Math.max(1, Math.ceil(codeLines.length / FILE_RAIL_MAX_TICKS));
    for (var start = 0; start < codeLines.length; start += step) {
      var end = Math.min(codeLines.length - 1, start + step - 1);
      var titleLine = '';
      var firstNonEmpty = '';
      var jumpLn = start + 1;
      for (var c = start; c <= end; c++) {
        var cl = codeLines[c].trim();
        if (!cl) continue;
        if (!firstNonEmpty) firstNonEmpty = cl;
        if (!titleLine && (isChapterHeadingLine(cl) || /^(export\s+)?(async\s+)?(function|class)\s+\w+|^(const|let|var)\s+\w+\s*=\s*(async\s+)?function|^\/\/\s*===/.test(cl))) {
          titleLine = cl;
          jumpLn = c + 1;
        }
      }
      ticks.push({
        kind: 'code',
        startLine: start + 1,
        endLine: end + 1,
        jumpLine: jumpLn,
        isChapter: Boolean(titleLine),
        label: 'L' + (start + 1) + (end > start ? ('-L' + (end + 1)) : ''),
        lineRange: '共 ' + codeLines.length + ' 行',
        title: titleLine ? summarizeFileSnippet(titleLine, 54) : '',
        excerpt: summarizeFileSnippet(firstNonEmpty || '(空行)', 64)
      });
    }
    return ticks;
  }

  function renderFileRail() {
    var f = state.files.currentFile;
    var mode = getFileViewMode(f);
    if (!f || !elFileRail || !elFileBody || mode === 'edit' || mode === 'other') {
      clearFileRail();
      return;
    }
    var ticks = buildFileRailTicks(f, mode);
    state.files.railTicks = ticks;
    state.files.railActiveIdx = -1;
    state.files.railHoverIdx = -1;
    if (ticks.length < 2) {
      clearFileRail();
      return;
    }
    var html = '';
    for (var i = 0; i < ticks.length; i++) {
      var cls = 'file-tick-hit' + (ticks[i].isChapter ? ' chapter' : '');
      html += '<div class="' + cls + '" data-file-tick="' + i + '" role="button" aria-label="' + escHtml(ticks[i].label) + '"><span class="file-tick-bar"></span></div>';
    }
    elFileRail.innerHTML = html;
    elFileRail.className = ticks.length > 44 ? 'file-rail show dense' : 'file-rail show';
    elFileBody.className = 'file-body has-rail';
    updateActiveFileTick();
    syncFileRailSearchDots();
  }

  function getFileTickTargetEl(tick) {
    if (!tick || !elFileBody) return null;
    if (tick.kind === 'reader') {
      return elFileBody.querySelector('.reader-para[data-para-idx="' + tick.jumpPara + '"]');
    }
    if (tick.kind === 'md') {
      return elFileBody.querySelector('[data-md-idx="' + tick.jumpMd + '"]');
    }
    if (tick.kind === 'code') {
      return elFileBody.querySelector('.code-line[data-line="' + tick.jumpLine + '"]');
    }
    return null;
  }

  function updateActiveFileTick() {
    var ticks = state.files.railTicks;
    updateFileCurMeta();
    if (!elFileRail || !ticks.length || !elFileBody) return;
    var bodyRect = elFileBody.getBoundingClientRect();
    var anchorY = bodyRect.top + Math.min(110, elFileBody.clientHeight * 0.25);
    var active = 0;
    for (var i = 0; i < ticks.length; i++) {
      var target = getFileTickTargetEl(ticks[i]);
      if (!target) continue;
      var r = target.getBoundingClientRect();
      if (r.top <= anchorY) {
        active = i;
      } else {
        break;
      }
    }
    if (active === state.files.railActiveIdx) return;
    state.files.railActiveIdx = active;
    var hits = elFileRail.querySelectorAll('.file-tick-hit');
    for (var j = 0; j < hits.length; j++) {
      var isAct = j === active;
      var isHov = j === state.files.railHoverIdx;
      var isChap = ticks[j] && ticks[j].isChapter;
      var hasMatch = hits[j].className.indexOf(' match') >= 0;
      hits[j].className = 'file-tick-hit' +
        (isChap ? ' chapter' : '') +
        (isAct ? ' active' : '') +
        (isHov ? ' hover' : '') +
        (hasMatch ? ' match' : '');
    }
    if (active >= 0 && active < hits.length && !state.files.railTouchActive && state.files.railHoverIdx < 0) {
      scrollTickIntoRailView(elFileRail, hits[active]);
    }
  }

  function resolveFileTickFromClientY(clientY) {
    if (!elFileRail || !state.files.railTicks.length) return -1;
    var hits = elFileRail.querySelectorAll('.file-tick-hit');
    if (!hits.length) return -1;
    var best = 0;
    var bestDist = Infinity;
    for (var i = 0; i < hits.length; i++) {
      var r = hits[i].getBoundingClientRect();
      var cy = (r.top + r.bottom) / 2;
      var d = Math.abs(clientY - cy);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    return best;
  }

  function showFilePreview(idx, isTouch) {
    var ticks = state.files.railTicks;
    if (!elFilePreviewCard || !elFileRail || !elFileStage || idx < 0 || idx >= ticks.length) return;
    state.files.railHoverIdx = idx;
    var hits = elFileRail.querySelectorAll('.file-tick-hit');
    for (var i = 0; i < hits.length; i++) {
      var isChap = ticks[i] && ticks[i].isChapter;
      var isAct = i === state.files.railActiveIdx;
      var hasMatch = hits[i].className.indexOf(' match') >= 0;
      hits[i].className = 'file-tick-hit' +
        (isChap ? ' chapter' : '') +
        (isAct ? ' active' : '') +
        (i === idx ? ' hover' : '') +
        (hasMatch ? ' match' : '');
    }
    var tick = ticks[idx];
    var html = '<div class="file-preview-head"><span>' + escHtml(tick.label) + ' · ' + escHtml(tick.lineRange) + '</span><span>' + (isTouch ? '松手跳转' : '点击跳转') + '</span></div>';
    if (tick.title) {
      html += '<div class="file-preview-title">' + escHtml(tick.title) + '</div>';
    }
    html += '<div class="file-preview-text">' + escHtml(tick.excerpt || '') + '</div>';
    elFilePreviewCard.innerHTML = html;
    elFilePreviewCard.className = 'file-preview show';
    elFilePreviewCard.setAttribute('aria-hidden', 'false');

    var hitEl = hits[idx];
    if (hitEl) {
      var stageRect = elFileStage.getBoundingClientRect();
      var hitRect = hitEl.getBoundingClientRect();
      var cardH = elFilePreviewCard.offsetHeight || 96;
      var centerY = (hitRect.top + hitRect.bottom) / 2 - stageRect.top;
      var minY = cardH / 2 + 10;
      var maxY = Math.max(minY, stageRect.height - cardH / 2 - 10);
      var clampedY = Math.max(minY, Math.min(maxY, centerY));
      elFilePreviewCard.style.top = clampedY + 'px';
    }
  }

  function hideFilePreview() {
    state.files.railHoverIdx = -1;
    if (elFilePreviewCard) {
      elFilePreviewCard.className = 'file-preview';
      elFilePreviewCard.setAttribute('aria-hidden', 'true');
    }
    if (elFileRail) {
      var ticks = state.files.railTicks;
      var hits = elFileRail.querySelectorAll('.file-tick-hit');
      for (var i = 0; i < hits.length; i++) {
        var isChap = ticks[i] && ticks[i].isChapter;
        var isAct = i === state.files.railActiveIdx;
        var hasMatch = hits[i].className.indexOf(' match') >= 0;
        hits[i].className = 'file-tick-hit' +
          (isChap ? ' chapter' : '') +
          (isAct ? ' active' : '') +
          (hasMatch ? ' match' : '');
      }
    }
  }

  function jumpToFileTick(idx) {
    var tick = state.files.railTicks[idx];
    if (!tick || !elFileBody) return;
    var el = getFileTickTargetEl(tick);
    if (!el) return;
    if (typeof el.scrollIntoView === 'function') {
      try { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { el.scrollIntoView(true); }
    }
    if (state.files.railFlashTimer) clearTimeout(state.files.railFlashTimer);
    var prevFlash = elFileBody.querySelectorAll('.rail-flash,.md-flash');
    for (var i = 0; i < prevFlash.length; i++) {
      prevFlash[i].className = prevFlash[i].className.replace(/\s*(rail-flash|md-flash)/g, '');
    }
    var flashCls = tick.kind === 'md' ? ' md-flash' : ' rail-flash';
    el.className += flashCls;
    state.files.railFlashTimer = setTimeout(function() {
      el.className = el.className.replace(/\s*(rail-flash|md-flash)/g, '');
    }, 1500);
    setTimeout(function() {
      updateActiveFileTick();
      saveFileScrollPos(state.files.currentFile, false);
    }, 260);
  }

  // ===== 文件内快速查找与高亮（支持阅读/Markdown/源码模式 + 右侧导航条黄点标记） =====
  function clearFileSearchHighlights() {
    state.files.searchMatches = [];
    state.files.searchCurIdx = -1;
    if (elFileBody) {
      var marks = elFileBody.querySelectorAll('mark.file-hit');
      for (var i = 0; i < marks.length; i++) {
        var m = marks[i];
        var parent = m.parentNode;
        if (parent) {
          parent.replaceChild(document.createTextNode(m.textContent || ''), m);
          parent.normalize();
        }
      }
    }
    if (elFileSearchCount) elFileSearchCount.textContent = '0/0';
    syncFileRailSearchDots();
  }

  function highlightTextNodesInElement(rootEl, query) {
    var qLow = String(query || '').toLowerCase();
    if (!rootEl || !qLow) return [];
    var found = [];
    var skipTags = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, INPUT: 1, BUTTON: 1 };

    function walk(node) {
      if (!node) return;
      if (node.nodeType === 1) {
        if (skipTags[node.tagName]) return;
        var cls = typeof node.className === 'string' ? node.className : '';
        if (cls.indexOf('reader-para-meta') >= 0 || cls.indexOf('para-inline-box') >= 0 || cls.indexOf('code-ln') >= 0 || cls.indexOf('perm-fix') >= 0) {
          return;
        }
        var child = node.firstChild;
        while (child) {
          var next = child.nextSibling;
          walk(child);
          child = next;
        }
        return;
      }
      if (node.nodeType !== 3) return;
      var text = node.nodeValue || '';
      if (!text) return;
      var low = text.toLowerCase();
      var pos = low.indexOf(qLow);
      if (pos < 0) return;
      var frag = document.createDocumentFragment();
      var cursor = 0;
      while (pos >= 0) {
        if (pos > cursor) {
          frag.appendChild(document.createTextNode(text.slice(cursor, pos)));
        }
        var mk = document.createElement('mark');
        mk.className = 'file-hit';
        mk.textContent = text.slice(pos, pos + qLow.length);
        frag.appendChild(mk);
        found.push(mk);
        cursor = pos + qLow.length;
        pos = low.indexOf(qLow, cursor);
      }
      if (cursor < text.length) {
        frag.appendChild(document.createTextNode(text.slice(cursor)));
      }
      if (node.parentNode) node.parentNode.replaceChild(frag, node);
    }

    walk(rootEl);
    return found;
  }

  function syncFileRailSearchDots() {
    if (!elFileRail) return;
    var ticks = state.files.railTicks || [];
    var hits = elFileRail.querySelectorAll('.file-tick-hit');
    if (!hits.length) return;
    var matchedTickMap = {};
    var marks = state.files.searchMatches || [];
    for (var i = 0; i < marks.length; i++) {
      var cur = marks[i];
      var paraIdx = -1;
      var mdIdx = -1;
      var lineNum = -1;
      while (cur && cur !== elFileBody) {
        if (cur.getAttribute) {
          var pAttr = cur.getAttribute('data-para-idx');
          if (pAttr !== null) { paraIdx = parseInt(pAttr, 10); break; }
          var mAttr = cur.getAttribute('data-md-idx');
          if (mAttr !== null) { mdIdx = parseInt(mAttr, 10); break; }
          var lAttr = cur.getAttribute('data-line');
          if (lAttr !== null) { lineNum = parseInt(lAttr, 10); break; }
        }
        cur = cur.parentNode;
      }
      for (var t = 0; t < ticks.length; t++) {
        var tk = ticks[t];
        if (tk.kind === 'reader' && paraIdx >= tk.paraStart && paraIdx <= tk.paraEnd) {
          matchedTickMap[t] = true; break;
        }
        if (tk.kind === 'md' && mdIdx >= tk.mdStart && mdIdx <= tk.mdEnd) {
          matchedTickMap[t] = true; break;
        }
        if (tk.kind === 'code' && lineNum >= tk.startLine && lineNum <= tk.endLine) {
          matchedTickMap[t] = true; break;
        }
      }
    }
    for (var j = 0; j < hits.length; j++) {
      var isChap = ticks[j] && ticks[j].isChapter;
      var isAct = j === state.files.railActiveIdx;
      var isHov = j === state.files.railHoverIdx;
      hits[j].className = 'file-tick-hit' +
        (isChap ? ' chapter' : '') +
        (isAct ? ' active' : '') +
        (isHov ? ' hover' : '') +
        (matchedTickMap[j] ? ' match' : '');
    }
  }

  function focusFileSearchMatch(idx) {
    var list = state.files.searchMatches;
    if (!list.length) {
      if (elFileSearchCount) elFileSearchCount.textContent = '0/0';
      return;
    }
    var n = ((idx % list.length) + list.length) % list.length;
    for (var i = 0; i < list.length; i++) {
      list[i].className = i === n ? 'file-hit cur' : 'file-hit';
    }
    state.files.searchCurIdx = n;
    if (elFileSearchCount) elFileSearchCount.textContent = (n + 1) + '/' + list.length;
    var el = list[n];
    if (el && typeof el.scrollIntoView === 'function') {
      try { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { el.scrollIntoView(false); }
    }
  }

  function runFileSearch(keepIdx) {
    clearFileSearchHighlights();
    var q = String(state.files.searchQuery || '').trim();
    if (!q || !elFileBody) return;
    var f = state.files.currentFile;
    var mode = getFileViewMode(f);
    if (mode === 'edit' || mode === 'other') return;
    var found = highlightTextNodesInElement(elFileBody, q);
    state.files.searchMatches = found;
    syncFileRailSearchDots();
    if (!found.length) {
      if (elFileSearchCount) elFileSearchCount.textContent = '0/0';
      return;
    }
    var nextIdx = (keepIdx && state.files.searchCurIdx >= 0) ? Math.min(state.files.searchCurIdx, found.length - 1) : 0;
    focusFileSearchMatch(nextIdx);
  }

  function navigateFileSearch(delta) {
    if (!state.files.searchMatches.length) return;
    var cur = state.files.searchCurIdx < 0 ? 0 : state.files.searchCurIdx;
    focusFileSearchMatch(cur + (delta || 1));
  }

  function openFileSearch(open) {
    ensureFileSearchBar();
    state.files.searchOpen = Boolean(open);
    if (elFileSearchBar) {
      elFileSearchBar.className = state.files.searchOpen ? 'file-search-bar open' : 'file-search-bar';
    }
    if (elBtnFileSearch) {
      elBtnFileSearch.className = state.files.searchOpen ? 'btn sm active-btn' : 'btn sm';
    }
    if (state.files.searchOpen && elFileSearchInput) {
      elFileSearchInput.value = state.files.searchQuery || '';
      elFileSearchInput.focus();
      elFileSearchInput.select();
      if (state.files.searchQuery) runFileSearch(true);
    } else {
      state.files.searchQuery = '';
      if (elFileSearchInput) elFileSearchInput.value = '';
      clearFileSearchHighlights();
    }
  }

  // ===== 阅读模式单段轻量编辑与引用给 Agent =====
  function renderReaderParagraphs(f) {
    var blocks = parseFileParagraphBlocks(f.content || '');
    state.files.paraBlocks = blocks;
    if (!blocks.length) {
      return '<div class="file-reader"><div class="item-sub" style="padding:16px">空文本文件</div></div>';
    }
    var html = '<div class="file-reader">';
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      var isEd = state.files.editingParaIdx === i && f.editable;
      var isSel = state.files.selectedParaIdx === i;
      var cls = 'reader-para' +
        (b.isChapter ? ' is-chapter' : '') +
        (isSel ? ' selected' : '') +
        (isEd ? ' editing' : '');
      var lineTag = 'L' + b.startLine + (b.endLine > b.startLine ? ('-L' + b.endLine) : '');
      html += '<div class="' + cls + '" data-para-idx="' + i + '">';
      if (isEd) {
        html += '<div class="para-inline-box">' +
          '<textarea class="para-inline-ta" id="activeParaTextarea" spellcheck="false">' + escHtml(b.text) + '</textarea>' +
          '<div class="para-inline-acts">' +
            '<span>第 ' + (i + 1) + ' 段 · ' + lineTag + ' · Ctrl+Enter 保存</span>' +
            '<span class="reader-para-acts">' +
              '<button class="para-act-btn" type="button" data-para-cancel="' + i + '">取消</button>' +
              '<button class="btn sm primary" type="button" data-para-save="' + i + '">保存此段</button>' +
            '</span>' +
          '</div>' +
        '</div>';
      } else {
        html += '<div class="reader-para-text">' + escHtml(b.text) + '</div>';
        html += '<div class="reader-para-meta">' +
          '<span>第 ' + (i + 1) + ' 段 · ' + lineTag + '</span>' +
          '<span class="reader-para-acts">' +
            (f.editable ? '<button class="para-act-btn" type="button" data-para-edit="' + i + '">✎ 改此段</button>' : '') +
            '<button class="para-act-btn" type="button" data-para-quote="' + i + '">@ 发给 Agent</button>' +
          '</span>' +
        '</div>';
      }
      html += '</div>';
    }
    html += '</div>';
    return html;
  }

  function openInlineParaEdit(idx) {
    var f = state.files.currentFile;
    if (!f || !f.editable) return;
    if (idx < 0 || idx >= state.files.paraBlocks.length) return;
    var curScroll = elFileBody ? elFileBody.scrollTop : 0;
    state.files.selectedParaIdx = idx;
    state.files.editingParaIdx = idx;
    renderCurrentFile({ preserveScrollTop: curScroll });
    var ta = document.getElementById('activeParaTextarea');
    if (ta) {
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
      ta.addEventListener('keydown', function(ev) {
        if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
          ev.preventDefault();
          saveInlineParaEdit(idx, ta.value, false);
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          cancelInlineParaEdit();
        }
      });
    }
  }

  function cancelInlineParaEdit() {
    if (state.files.editingParaIdx < 0) return;
    var curScroll = elFileBody ? elFileBody.scrollTop : 0;
    state.files.editingParaIdx = -1;
    renderCurrentFile({ preserveScrollTop: curScroll });
  }

  function saveInlineParaEdit(idx, nextParaText, force) {
    var f = state.files.currentFile;
    var base = getFilesApiBase();
    var block = state.files.paraBlocks[idx];
    if (!f || !base || !block) return;
    var nextContent = spliceParagraphIntoContent(f.content || '', block.startLine, block.endLine, nextParaText);
    var curScroll = elFileBody ? elFileBody.scrollTop : 0;
    fetch(base + '/content', {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        root: state.files.rootIndex,
        path: f.relPath,
        content: nextContent,
        expectedMtimeMs: f.mtimeMs,
        force: Boolean(force)
      })
    }).then(function(r) {
      return r.json().then(function(d) { return { ok: r.ok, status: r.status, data: d }; });
    }).then(function(res) {
      if (res.status === 409 && res.data && res.data.code === 'CONFLICT') {
        if (confirm('该文件刚被 Agent 或外部程序修改过。\n点「确定」强制覆盖保存此段；点「取消」保留磁盘新版并重载。')) {
          saveInlineParaEdit(idx, nextParaText, true);
        } else {
          state.files.editingParaIdx = -1;
          openWorkspaceFile(f.relPath);
        }
        return;
      }
      if (!res.ok) throw new Error((res.data && res.data.error) || ('HTTP ' + res.status));
      f.content = nextContent;
      f.mtimeMs = res.data.mtimeMs;
      f.size = res.data.size;
      state.files.dirty = false;
      state.files.editingParaIdx = -1;
      state.files.selectedParaIdx = idx;
      renderCurrentFile({ preserveScrollTop: curScroll });
      showToast('已保存第 ' + (idx + 1) + ' 段');
      loadTreeDir(state.files.selectedDir || '');
    }).catch(function(err) {
      showToast('保存此段失败：' + err.message, 3500);
    });
  }

  function quoteParagraphToAgent(idx) {
    var f = state.files.currentFile;
    var block = state.files.paraBlocks[idx];
    if (!f || !block) return;
    var lineTag = '#L' + block.startLine + (block.endLine > block.startLine ? ('-L' + block.endLine) : '');
    var snip = summarizeFileSnippet(block.text, 56);
    var prefix = '@' + f.relPath + lineTag + ' 「' + snip + '」\n';
    var cur = elInput.value || '';
    elInput.value = cur ? (cur + (cur.slice(-1) === '\n' ? '' : '\n') + prefix) : prefix;
    autoResize();
    elInput.focus();
    if (window.innerWidth < 1200) openFilesModal(false);
    showToast('已引用第 ' + (idx + 1) + ' 段到输入框');
  }

  function setFileMorePopOpen(open) {
    if (!elFileMorePop) return;
    elFileMorePop.className = open ? 'file-extra-bar open' : 'file-extra-bar';
    if (elBtnFileMore) {
      elBtnFileMore.textContent = open ? '收起 ▴' : '更多 ▾';
      elBtnFileMore.className = open ? 'btn sm file-more-toggle active-btn' : 'btn sm file-more-toggle';
    }
  }

  function setFilesMaskReadingClass(isReading) {
    if (!elFilesMask) return;
    var cls = elFilesMask.className.replace(/\s*\breading-file\b/g, '');
    elFilesMask.className = isReading ? (cls + ' reading-file') : cls;
  }

  var TTS_DEFAULT_VOICES = [
    { id: 'zh-CN-XiaoxiaoNeural', label: '晓晓（女 · 温暖自然）' },
    { id: 'zh-CN-YunjianNeural', label: '云健（男 · 小说旁白）' },
    { id: 'zh-CN-YunxiNeural', label: '云希（男 · 清朗）' },
    { id: 'zh-CN-XiaoyiNeural', label: '晓伊（女 · 清晰）' },
    { id: 'zh-CN-YunyangNeural', label: '云扬（男 · 播音）' },
    { id: 'en-US-JennyNeural', label: 'Jenny (EN)' }
  ];
  var fileTtsState = {
    open: false,
    playing: false,
    paused: false,
    loading: false,
    useBrowserFallback: false,
    voicesLoaded: false,
    voices: TTS_DEFAULT_VOICES.slice(),
    voice: 'zh-CN-XiaoxiaoNeural',
    rate: '1.0',
    filePath: '',
    segments: [],
    segIdx: 0,
    runSeq: 0,
    audio: null,
    blobCache: {},
    prefetchKey: ''
  };
  try {
    var savedV = localStorage.getItem('ag_tts_voice');
    if (savedV) fileTtsState.voice = savedV;
    var savedR = localStorage.getItem('ag_tts_rate');
    if (savedR) fileTtsState.rate = savedR;
  } catch (e) {}

  function clearTtsBlobCache() {
    for (var k in fileTtsState.blobCache) {
      if (fileTtsState.blobCache.hasOwnProperty(k)) {
        try { URL.revokeObjectURL(fileTtsState.blobCache[k]); } catch (e) {}
      }
    }
    fileTtsState.blobCache = {};
    fileTtsState.prefetchKey = '';
  }

  function cleanMdChunkClient(raw) {
    var s = String(raw || '').replace(/\r\n/g, '\n');
    s = s.replace(/```[\s\S]*?```/g, ' ');
    s = s.replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1');
    s = s.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
    s = s.replace(/https?:\/\/[^\s)）>]+/g, '');
    s = s.replace(/^\s{0,3}#{1,6}\s+/gm, '');
    s = s.replace(/^\s*>\s?/gm, '');
    s = s.replace(/^\s*[-*+]\s+(?:\[[ xX]\]\s*)?/gm, '');
    s = s.replace(/^\s*(?:[-*_]\s*){3,}$/gm, '');
    s = s.replace(/`([^`]+)`/g, '$1');
    s = s.replace(/(\*\*|__|\*|~~)/g, '');
    s = s.replace(/\|/g, '，');
    s = s.replace(/\s+/g, ' ').trim();
    return s;
  }

  function buildTtsSegmentsForCurrentFile() {
    var f = state.files.currentFile;
    if (!f || typeof f.content !== 'string') return [];
    var segs = [];
    if (Array.isArray(state.files.paraBlocks) && state.files.paraBlocks.length > 0) {
      for (var pi = 0; pi < state.files.paraBlocks.length; pi++) {
        var pb = state.files.paraBlocks[pi];
        var raw = pb ? (pb.rawText || pb.text || '') : '';
        var clean = cleanMdChunkClient(raw);
        if (!clean || clean.length < 2) continue;
        segs.push({ text: raw, cleanText: clean, paraIdx: pi });
      }
      if (segs.length > 0) return segs;
    }
    var rawText = f.content.replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n?/, '');
    var blocks = rawText.split(/\n{2,}/);
    for (var bi = 0; bi < blocks.length; bi++) {
      var chunk = blocks[bi].trim();
      if (!chunk || /^```/.test(chunk)) continue;
      var cleaned = cleanMdChunkClient(chunk);
      if (!cleaned || cleaned.length < 2) continue;
      if (cleaned.length <= 500) {
        segs.push({ text: chunk, cleanText: cleaned, paraIdx: -1 });
      } else {
        var parts = cleaned.match(/[^。！？!?；;\n]+[。！？!?；;\n]?/g) || [cleaned];
        var cur = '';
        for (var si = 0; si < parts.length; si++) {
          if ((cur + parts[si]).length > 420 && cur) {
            segs.push({ text: cur, cleanText: cur, paraIdx: -1 });
            cur = parts[si];
          } else {
            cur += parts[si];
          }
        }
        if (cur.trim()) segs.push({ text: cur.trim(), cleanText: cur.trim(), paraIdx: -1 });
      }
    }
    return segs;
  }

  function highlightTtsPara(paraIdx) {
    if (!elFileBody) return;
    var prev = elFileBody.querySelectorAll('.tts-speaking');
    for (var i = 0; i < prev.length; i++) {
      prev[i].className = prev[i].className.replace(/\s*\btts-speaking\b/g, '');
    }
    if (paraIdx < 0) return;
    var el = elFileBody.querySelector('[data-para-idx="' + paraIdx + '"]');
    if (el) {
      el.className += ' tts-speaking';
      try { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {}
    }
  }

  function updateFileTtsBarUi() {
    if (elBtnFileTts) {
      elBtnFileTts.className = (fileTtsState.open || fileTtsState.playing) ? 'btn sm active-btn' : 'btn sm';
      elBtnFileTts.textContent = fileTtsState.playing ? (fileTtsState.paused ? '⏸ 朗读' : '🔊 朗读中') : '🔊 朗读';
    }
    if (!elFileTtsBar) return;
    elFileTtsBar.className = fileTtsState.open ? 'file-tts-bar open' : 'file-tts-bar';
    var playBtn = document.getElementById('btnTtsPlayPause');
    if (playBtn) {
      playBtn.textContent = (fileTtsState.playing && !fileTtsState.paused) ? '⏸ 暂停' : '▶ 播放';
    }
    var stEl = document.getElementById('ttsStatusText');
    if (stEl) {
      var total = fileTtsState.segments.length;
      if (!total) {
        stEl.textContent = '准备朗读';
      } else if (fileTtsState.loading) {
        stEl.textContent = '合成第 ' + (fileTtsState.segIdx + 1) + '/' + total + ' 段...';
      } else if (fileTtsState.playing) {
        var modeTag = fileTtsState.useBrowserFallback ? '离线语音' : 'Edge 神经语音';
        stEl.textContent = (fileTtsState.paused ? '已暂停 · ' : '') + '第 ' + (fileTtsState.segIdx + 1) + '/' + total + ' 段 · ' + modeTag;
      } else {
        stEl.textContent = '共 ' + total + ' 段（Edge 神经语音）';
      }
    }
  }

  function fetchTtsSegmentUrl(seg, voice, rate) {
    var key = voice + '|' + rate + '|' + seg.cleanText;
    if (fileTtsState.blobCache[key]) {
      return Promise.resolve(fileTtsState.blobCache[key]);
    }
    return fetch('/ag/api/tts/speak', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: seg.text, voice: voice, rate: Number(rate) || 1.0, cleanMarkdown: true })
    }).then(function(r) {
      if (!r.ok) {
        return r.json().catch(function() { return {}; }).then(function(d) {
          throw new Error((d && d.error) || ('HTTP ' + r.status));
        });
      }
      return r.blob();
    }).then(function(blob) {
      var url = URL.createObjectURL(blob);
      fileTtsState.blobCache[key] = url;
      return url;
    });
  }

  function prefetchNextTtsSegment(nextIdx, seq) {
    if (fileTtsState.useBrowserFallback || nextIdx >= fileTtsState.segments.length) return;
    var seg = fileTtsState.segments[nextIdx];
    if (!seg) return;
    var key = fileTtsState.voice + '|' + fileTtsState.rate + '|' + seg.cleanText;
    if (fileTtsState.blobCache[key] || fileTtsState.prefetchKey === key) return;
    fileTtsState.prefetchKey = key;
    fetchTtsSegmentUrl(seg, fileTtsState.voice, fileTtsState.rate).catch(function() {}).finally(function() {
      if (fileTtsState.prefetchKey === key) fileTtsState.prefetchKey = '';
      void seq;
    });
  }

  function speakSegmentViaBrowser(seg, seq) {
    if (typeof window.speechSynthesis === 'undefined') {
      fileTtsState.playing = false;
      fileTtsState.loading = false;
      updateFileTtsBarUi();
      showToast('当前浏览器不支持离线语音合成', 3000);
      return;
    }
    try { window.speechSynthesis.cancel(); } catch (e) {}
    var u = new SpeechSynthesisUtterance(seg.cleanText);
    u.lang = /^en-/i.test(fileTtsState.voice) ? 'en-US' : 'zh-CN';
    u.rate = Math.max(0.5, Math.min(2.0, Number(fileTtsState.rate) || 1.0));
    u.onend = function() {
      if (fileTtsState.runSeq !== seq || !fileTtsState.playing) return;
      playTtsSegmentAt(fileTtsState.segIdx + 1);
    };
    u.onerror = function() {
      if (fileTtsState.runSeq !== seq) return;
      fileTtsState.playing = false;
      updateFileTtsBarUi();
    };
    fileTtsState.loading = false;
    updateFileTtsBarUi();
    window.speechSynthesis.speak(u);
  }

  function playTtsSegmentAt(idx) {
    var segs = fileTtsState.segments;
    if (!segs || !segs.length) {
      showToast('当前文档没有可朗读的文字内容', 2400);
      stopFileTts(false);
      return;
    }
    if (idx < 0) idx = 0;
    if (idx >= segs.length) {
      showToast('全文朗读完毕');
      stopFileTts(false);
      return;
    }
    // 立即打断当前正在播的旧声线/旧语速，确保切声线或切段瞬间生效
    if (fileTtsState.audio) {
      try { fileTtsState.audio.pause(); } catch (e) {}
    }
    if (typeof window.speechSynthesis !== 'undefined') {
      try { window.speechSynthesis.cancel(); } catch (e) {}
    }
    fileTtsState.prefetchKey = '';
    fileTtsState.segIdx = idx;
    fileTtsState.playing = true;
    fileTtsState.paused = false;
    fileTtsState.loading = true;
    var seq = ++fileTtsState.runSeq;
    var seg = segs[idx];
    highlightTtsPara(seg.paraIdx);
    updateFileTtsBarUi();

    if (fileTtsState.useBrowserFallback) {
      speakSegmentViaBrowser(seg, seq);
      return;
    }

    fetchTtsSegmentUrl(seg, fileTtsState.voice, fileTtsState.rate).then(function(blobUrl) {
      if (fileTtsState.runSeq !== seq || !fileTtsState.playing) return;
      if (!fileTtsState.audio) {
        fileTtsState.audio = new Audio();
      }
      var audio = fileTtsState.audio;
      audio.onended = function() {
        if (fileTtsState.runSeq !== seq || !fileTtsState.playing) return;
        playTtsSegmentAt(fileTtsState.segIdx + 1);
      };
      audio.onerror = function() {
        if (fileTtsState.runSeq !== seq || !fileTtsState.playing) return;
        fileTtsState.useBrowserFallback = true;
        speakSegmentViaBrowser(seg, seq);
      };
      audio.src = blobUrl;
      fileTtsState.loading = false;
      updateFileTtsBarUi();
      prefetchNextTtsSegment(idx + 1, seq);
      var playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(function(err) {
          if (fileTtsState.runSeq !== seq) return;
          showToast('播放被浏览器拦截，请点击「▶ 播放」继续：' + (err && err.message ? err.message : ''), 3000);
          fileTtsState.paused = true;
          updateFileTtsBarUi();
        });
      }
    }).catch(function(err) {
      if (fileTtsState.runSeq !== seq || !fileTtsState.playing) return;
      fileTtsState.useBrowserFallback = true;
      var errMsg = (err && err.message) ? String(err.message) : '网络异常';
      if (errMsg.indexOf('未知接口') >= 0 || errMsg.indexOf('404') >= 0) {
        showToast('3200 尚未完成空闲重载，暂以浏览器离线语音朗读（待 3200 空闲重启后即启用 Edge 全部神经声线）', 4500);
      } else {
        showToast('Edge TTS 暂不可用，已切换浏览器离线语音（' + errMsg + '）', 3200);
      }
      speakSegmentViaBrowser(seg, seq);
    });
  }

  function stopFileTts(closeBar) {
    fileTtsState.runSeq++;
    fileTtsState.playing = false;
    fileTtsState.paused = false;
    fileTtsState.loading = false;
    if (fileTtsState.audio) {
      try {
        fileTtsState.audio.pause();
        fileTtsState.audio.removeAttribute('src');
        fileTtsState.audio.load();
      } catch (e) {}
    }
    if (typeof window.speechSynthesis !== 'undefined') {
      try { window.speechSynthesis.cancel(); } catch (e) {}
    }
    highlightTtsPara(-1);
    if (closeBar) fileTtsState.open = false;
    updateFileTtsBarUi();
  }

  function startOrToggleFileTts() {
    var f = state.files.currentFile;
    if (!f) return;
    if (fileTtsState.playing && !fileTtsState.paused) {
      fileTtsState.paused = true;
      if (fileTtsState.useBrowserFallback && typeof window.speechSynthesis !== 'undefined') {
        try { window.speechSynthesis.pause(); } catch (e) {}
      } else if (fileTtsState.audio) {
        try { fileTtsState.audio.pause(); } catch (e) {}
      }
      updateFileTtsBarUi();
      return;
    }
    if (fileTtsState.playing && fileTtsState.paused) {
      fileTtsState.paused = false;
      if (fileTtsState.useBrowserFallback && typeof window.speechSynthesis !== 'undefined') {
        try { window.speechSynthesis.resume(); } catch (e) {}
      } else if (fileTtsState.audio) {
        try { fileTtsState.audio.play(); } catch (e) {}
      }
      updateFileTtsBarUi();
      return;
    }
    var curPath = String(f.relPath || f.name || '');
    if (fileTtsState.filePath !== curPath || !fileTtsState.segments.length) {
      clearTtsBlobCache();
      fileTtsState.filePath = curPath;
      fileTtsState.segments = buildTtsSegmentsForCurrentFile();
      fileTtsState.segIdx = 0;
      fileTtsState.useBrowserFallback = false;
      if (state.files.selectedParaIdx >= 0) {
        for (var i = 0; i < fileTtsState.segments.length; i++) {
          if (fileTtsState.segments[i].paraIdx >= state.files.selectedParaIdx) {
            fileTtsState.segIdx = i;
            break;
          }
        }
      }
    }
    playTtsSegmentAt(fileTtsState.segIdx);
  }

  function populateTtsVoiceSelect() {
    var sel = document.getElementById('selTtsVoice');
    if (!sel) return;
    var html = '';
    for (var i = 0; i < fileTtsState.voices.length; i++) {
      var v = fileTtsState.voices[i];
      if (!v || !v.id) continue;
      html += '<option value="' + escHtml(v.id) + '">' + escHtml(v.label || v.id) + '</option>';
    }
    sel.innerHTML = html;
    sel.value = fileTtsState.voice;
    if (!sel.value && fileTtsState.voices.length) {
      fileTtsState.voice = fileTtsState.voices[0].id;
      sel.value = fileTtsState.voice;
    }
  }

  function ensureFileTtsControls() {
    if (!elBtnFileTts && elBtnFileSearch && elBtnFileSearch.parentNode) {
      var btn = document.createElement('button');
      btn.className = 'btn sm';
      btn.id = 'btnFileTts';
      btn.type = 'button';
      btn.style.display = 'none';
      btn.textContent = '🔊 朗读';
      btn.title = '微软 Edge 神经网络语音朗读当前文档（自动清洗 Markdown）';
      elBtnFileSearch.parentNode.insertBefore(btn, elBtnFileSearch.nextSibling);
      elBtnFileTts = btn;
      btn.addEventListener('click', function() {
        ensureFileTtsControls();
        if (!fileTtsState.open) {
          fileTtsState.open = true;
          if (!fileTtsState.voicesLoaded) {
            fileTtsState.voicesLoaded = true;
            api('GET', '/ag/api/tts/voices').then(function(d) {
              if (d && Array.isArray(d.voices) && d.voices.length) {
                fileTtsState.voices = d.voices;
                populateTtsVoiceSelect();
              }
              if (d && d.available === false) {
                fileTtsState.useBrowserFallback = true;
              }
            }).catch(function() {});
          }
          startOrToggleFileTts();
        } else if (fileTtsState.playing) {
          startOrToggleFileTts();
        } else {
          stopFileTts(true);
        }
      });
    }
    if (!elFileTtsBar && elFileStage && elFileStage.parentNode) {
      var bar = document.createElement('div');
      bar.className = 'file-tts-bar';
      bar.id = 'fileTtsBar';
      bar.innerHTML =
        '<div class="file-tts-ctrls">' +
          '<button class="btn sm primary" id="btnTtsPlayPause" type="button">▶ 播放</button>' +
          '<button class="btn sm" id="btnTtsPrev" type="button" title="上一段">⏮</button>' +
          '<button class="btn sm" id="btnTtsNext" type="button" title="下一段">⏭</button>' +
          '<button class="btn sm" id="btnTtsStop" type="button" title="停止并关闭朗读条">⏹</button>' +
        '</div>' +
        '<select class="file-tts-sel" id="selTtsVoice" title="选择朗读声线"></select>' +
        '<select class="file-tts-sel" id="selTtsRate" title="语速" style="max-width:74px">' +
          '<option value="0.8">0.8x</option><option value="1.0">1.0x</option><option value="1.15">1.15x</option><option value="1.3">1.3x</option><option value="1.5">1.5x</option><option value="1.8">1.8x</option><option value="2.0">2.0x</option>' +
        '</select>' +
        '<span class="file-tts-status" id="ttsStatusText">准备朗读</span>';
      elFileStage.parentNode.insertBefore(bar, elFileStage);
      elFileTtsBar = bar;
      populateTtsVoiceSelect();
      var selR = document.getElementById('selTtsRate');
      if (selR) selR.value = fileTtsState.rate;

      bar.addEventListener('click', function(e) {
        var t = e.target;
        while (t && t !== bar) {
          if (t.id === 'btnTtsPlayPause') { startOrToggleFileTts(); return; }
          if (t.id === 'btnTtsPrev') {
            if (!fileTtsState.segments.length) fileTtsState.segments = buildTtsSegmentsForCurrentFile();
            playTtsSegmentAt(Math.max(0, fileTtsState.segIdx - 1));
            return;
          }
          if (t.id === 'btnTtsNext') {
            if (!fileTtsState.segments.length) fileTtsState.segments = buildTtsSegmentsForCurrentFile();
            playTtsSegmentAt(fileTtsState.segIdx + 1);
            return;
          }
          if (t.id === 'btnTtsStop') { stopFileTts(true); return; }
          t = t.parentNode;
        }
      });
      bar.addEventListener('change', function(e) {
        var t = e.target;
        if (t && t.id === 'selTtsVoice') {
          fileTtsState.voice = t.value || 'zh-CN-XiaoxiaoNeural';
          fileTtsState.useBrowserFallback = false;
          fileTtsState.prefetchKey = '';
          try { localStorage.setItem('ag_tts_voice', fileTtsState.voice); } catch (err) {}
          if (!fileTtsState.segments.length) fileTtsState.segments = buildTtsSegmentsForCurrentFile();
          if (fileTtsState.playing || fileTtsState.open) {
            playTtsSegmentAt(fileTtsState.segIdx);
          }
        } else if (t && t.id === 'selTtsRate') {
          fileTtsState.rate = t.value || '1.0';
          fileTtsState.prefetchKey = '';
          try { localStorage.setItem('ag_tts_rate', fileTtsState.rate); } catch (err) {}
          if (!fileTtsState.segments.length) fileTtsState.segments = buildTtsSegmentsForCurrentFile();
          if (fileTtsState.playing) {
            playTtsSegmentAt(fileTtsState.segIdx);
          }
        }
      });
    }
  }

  function showFileTreeView() {
    stopFileTts(true);
    stopActiveMediaPlayback();
    saveFileScrollPos(state.files.currentFile, true);
    state.files.editingParaIdx = -1;
    state.files.selectedParaIdx = -1;
    state.files.diffMode = false;
    state.files.diffLoading = false;
    setFileMorePopOpen(false);
    setFilesMaskReadingClass(false);
    openFileSearch(false);
    clearFileRail();
    elFileEditorView.className = 'file-pane';
    if (elFileTreeView) elFileTreeView.style.display = fileGitState.mode === 'git' ? 'none' : 'block';
    if (elFileGitChangesView) elFileGitChangesView.className = fileGitState.mode === 'git' ? 'git-changes-wrap open' : 'git-changes-wrap';
  }

  function renderCodeWithLineNumbers(text, highlightLine) {
    var lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
    var html = '<div class="code-lines">';
    for (var i = 0; i < lines.length; i++) {
      var ln = i + 1;
      var cls = (highlightLine && ln === highlightLine) ? 'code-line hl-line' : 'code-line';
      html += '<div class="' + cls + '" data-line="' + ln + '"><span class="code-ln">' + ln + '</span><span class="code-lc">' + escHtml(lines[i]) + '</span></div>';
    }
    html += '</div>';
    return html;
  }

  function renderCurrentFile(opts) {
    var f = state.files.currentFile;
    if (!f) { showFileTreeView(); return; }
    var options = opts || {};
    elFileTreeView.style.display = 'none';
    if (elFileGitChangesView) elFileGitChangesView.className = 'git-changes-wrap';
    var wasClosed = elFileEditorView.className.indexOf('open') < 0;
    elFileEditorView.className = 'file-pane open';
    if (wasClosed) {
      if (state.files.openedFrom === 'chat') {
        pushOverlayHistory('file-from-chat');
      } else {
        pushOverlayHistory('file-view');
      }
    }
    var elBackBtn = document.getElementById('btnFileBack');
    if (elBackBtn) {
      if (state.files.openedFrom === 'chat') {
        elBackBtn.textContent = '← 返回';
        elBackBtn.title = '返回对话';
      } else if (state.files.openedFrom === 'git') {
        elBackBtn.textContent = '← 改动';
        elBackBtn.title = '返回 Git 改动列表';
      } else {
        elBackBtn.textContent = '← 目录';
        elBackBtn.title = '返回工作区目录';
      }
    }
    var elShowTreeBtn = document.getElementById('btnFileShowTree');
    if (elShowTreeBtn) {
      elShowTreeBtn.style.display = state.files.openedFrom === 'chat' ? 'inline-flex' : 'none';
    }
    setFilesMaskReadingClass(true);
    setFileMorePopOpen(false);
    var dispPath = String(f.relPath || f.name || '');
    elFileCurPath.textContent = dispPath.length > 30 && f.name ? ('…/' + f.name) : dispPath;
    elFileCurPath.title = dispPath;
    applyReaderFontSize(state.files.readerFontSize, false);

    var isTextLike = f.kind === 'text' || f.kind === 'too_large';
    var isProse = isProseTextFile(f);
    var viewMode = getFileViewMode(f);

    elBtnFileEditToggle.style.display = f.editable ? 'inline-flex' : 'none';
    elBtnFileEditToggle.textContent = state.files.editMode ? '只读' : '编辑';
    elBtnFileSave.style.display = state.files.editMode ? 'inline-flex' : 'none';
    if (elBtnFileSearch) {
      elBtnFileSearch.style.display = (isTextLike && !state.files.editMode && !state.files.diffMode) ? 'inline-flex' : 'none';
    }
    ensureFileTtsControls();
    if (elBtnFileTts) {
      var showTts = Boolean(isTextLike && !state.files.editMode && !state.files.diffMode);
      elBtnFileTts.style.display = showTts ? 'inline-flex' : 'none';
      if (!showTts && fileTtsState.open) stopFileTts(true);
    }
    if (elFileFontCtrl) {
      elFileFontCtrl.style.display = ((viewMode === 'reader' || viewMode === 'md') && !state.files.diffMode) ? 'inline-flex' : 'none';
    }
    if (f.isMarkdown && !state.files.editMode && !state.files.diffMode) {
      elBtnFileMdToggle.style.display = 'inline-flex';
      elBtnFileMdToggle.textContent = state.files.mdPreview ? '看源码' : '渲染预览';
    } else if (isCsvTableFile(f) && !state.files.editMode && !state.files.diffMode) {
      elBtnFileMdToggle.style.display = 'inline-flex';
      elBtnFileMdToggle.textContent = state.files.csvTableMode ? '看源码' : '表格视图';
    } else if (isProse && !state.files.editMode && !state.files.diffMode) {
      elBtnFileMdToggle.style.display = 'inline-flex';
      elBtnFileMdToggle.textContent = state.files.readerMode ? '源码' : '阅读';
    } else {
      elBtnFileMdToggle.style.display = 'none';
    }
    updateFilePreviewGitControls();
    stopActiveMediaPlayback();

    if (state.files.diffMode && !state.files.editMode && isTextLike) {
      openFileSearch(false);
      clearFileRail();
      var gInfo = findFileGitInfo(f.relPath) || (state.files.diffData && state.files.diffData.gitInfo) || null;
      var totalChangedCnt = (fileGitState.data && Number(fileGitState.data.totalChanged)) || 0;
      var repoTag = gInfo && gInfo.repoName ? ('📦 ' + gInfo.repoName + (gInfo.branch ? (' (' + gInfo.branch + ')') : '')) : 'Git 差异';
      var diffHead =
        '<div class="git-diff-bar" style="margin-bottom:8px">' +
          '<span class="git-path">' + escHtml(repoTag) + (gInfo ? (' · ' + escHtml(formatFileGitBadgeText(gInfo))) : '') + '</span>' +
          '<button class="btn sm" type="button" data-preview-diff-act="orig">返回原文</button>' +
          (totalChangedCnt > 0 ? ('<button class="btn sm" type="button" data-preview-diff-act="all">全部改动 (' + totalChangedCnt + ')</button>') : '') +
        '</div>';
      if (state.files.diffLoading) {
        elFileBody.innerHTML = diffHead + '<div class="item-sub" style="padding:16px;text-align:center">正在加载 Git Diff...</div>';
      } else if (state.files.diffData && state.files.diffData.error) {
        elFileBody.innerHTML = diffHead + '<div class="item-sub" style="padding:16px;color:#fda4af">读取 Diff 失败：' + escHtml(state.files.diffData.error) + '</div>';
      } else {
        var dd = state.files.diffData || {};
        var truncNote = dd.truncated ? '<div class="perm-fix" style="margin-bottom:6px">Diff 内容较长，已截断显示前 160 KB</div>' : '';
        elFileBody.innerHTML =
          '<div class="git-diff-box">' +
            diffHead +
            truncNote +
            (dd.diff ? renderUnifiedDiffLines(dd.diff) : '<div class="item-sub" style="padding:14px;text-align:center">当前文件暂无文本差异内容</div>') +
          '</div>';
      }
      updateFileCurMeta();
      return;
    }

    if (f.kind === 'image' && !state.files.editMode) {
      openFileSearch(false);
      clearFileRail();
      var imgDl = f.rawUrl ? (f.rawUrl + '&download=1') : '';
      elFileBody.innerHTML =
        '<div style="text-align:center">' +
          '<img class="file-img" draggable="false" src="' + escHtml(f.rawUrl) + '" alt="' + escHtml(f.name) + '">' +
          '<div class="item-sub" style="margin-top:8px;display:flex;align-items:center;justify-content:center;gap:10px;flex-wrap:wrap">' +
            '<span>拖拽可平移浏览 · 点击图片全屏缩放 · ' + escHtml(formatBytesShort(f.size)) + '</span>' +
            (imgDl ? ('<a class="btn sm" href="' + escHtml(imgDl) + '" download="' + escHtml(f.name) + '" style="text-decoration:none">⬇ 下载原图</a>') : '') +
          '</div>' +
        '</div>';
      updateFileCurMeta();
      return;
    }
    if (f.kind === 'video' && !state.files.editMode) {
      openFileSearch(false);
      clearFileRail();
      var vidDl = f.rawUrl ? (f.rawUrl + '&download=1') : '';
      elFileBody.innerHTML =
        '<div class="file-media-card">' +
          '<video class="file-video" id="activePreviewMedia" controls playsinline webkit-playsinline preload="metadata" src="' + escHtml(f.rawUrl) + '"></video>' +
          '<div class="file-media-bar">' +
            '<span class="file-speed-grp">' +
              '<button class="file-speed-btn" type="button" data-media-rate="0.75">0.75×</button>' +
              '<button class="file-speed-btn active" type="button" data-media-rate="1">1×</button>' +
              '<button class="file-speed-btn" type="button" data-media-rate="1.25">1.25×</button>' +
              '<button class="file-speed-btn" type="button" data-media-rate="1.5">1.5×</button>' +
              '<button class="file-speed-btn" type="button" data-media-rate="2">2×</button>' +
              '<button class="file-speed-btn" type="button" data-media-loop="1">循环:关</button>' +
            '</span>' +
            '<span class="file-speed-grp">' +
              '<span class="item-sub">' + escHtml((f.ext || '').toUpperCase().replace(/^\./, '') + ' · ' + formatBytesShort(f.size)) + '</span>' +
              (vidDl ? ('<a class="btn sm" href="' + escHtml(vidDl) + '" download="' + escHtml(f.name) + '" style="text-decoration:none">⬇ 下载</a>') : '') +
            '</span>' +
          '</div>' +
        '</div>';
      updateFileCurMeta();
      return;
    }
    if (f.kind === 'audio' && !state.files.editMode) {
      openFileSearch(false);
      clearFileRail();
      var audDl = f.rawUrl ? (f.rawUrl + '&download=1') : '';
      elFileBody.innerHTML =
        '<div class="file-media-card">' +
          '<div class="file-media-head">' +
            '<div class="file-media-ico">🎵</div>' +
            '<div class="file-media-meta">' +
              '<div class="file-media-name">' + escHtml(f.name) + '</div>' +
              '<div class="file-media-sub">' + escHtml((f.ext || '').toUpperCase().replace(/^\./, '') + ' 音频 · ' + formatBytesShort(f.size)) + '</div>' +
            '</div>' +
          '</div>' +
          '<audio class="file-audio" id="activePreviewMedia" controls preload="metadata" src="' + escHtml(f.rawUrl) + '"></audio>' +
          '<div class="file-media-bar">' +
            '<span class="file-speed-grp">' +
              '<button class="file-speed-btn" type="button" data-media-rate="0.75">0.75×</button>' +
              '<button class="file-speed-btn active" type="button" data-media-rate="1">1×</button>' +
              '<button class="file-speed-btn" type="button" data-media-rate="1.25">1.25×</button>' +
              '<button class="file-speed-btn" type="button" data-media-rate="1.5">1.5×</button>' +
              '<button class="file-speed-btn" type="button" data-media-rate="2">2×</button>' +
              '<button class="file-speed-btn" type="button" data-media-loop="1">循环:关</button>' +
            '</span>' +
            (audDl ? ('<a class="btn sm" href="' + escHtml(audDl) + '" download="' + escHtml(f.name) + '" style="text-decoration:none">⬇ 下载音频</a>') : '') +
          '</div>' +
        '</div>';
      updateFileCurMeta();
      return;
    }
    if (f.kind === 'pdf' && !state.files.editMode) {
      openFileSearch(false);
      clearFileRail();
      var pdfDl = f.rawUrl ? (f.rawUrl + '&download=1') : '';
      elFileBody.innerHTML =
        '<div class="file-pdf-wrap">' +
          '<div class="file-media-bar">' +
            '<span class="item-sub">📕 PDF 文档 · ' + escHtml(formatBytesShort(f.size)) + '（移动端若仅显示首页，可点右侧新窗口查看）</span>' +
            '<span class="file-speed-grp">' +
              '<a class="btn sm" href="' + escHtml(f.rawUrl) + '" target="_blank" rel="noopener" style="text-decoration:none">↗ 新窗口</a>' +
              (pdfDl ? ('<a class="btn sm" href="' + escHtml(pdfDl) + '" download="' + escHtml(f.name) + '" style="text-decoration:none">⬇ 下载</a>') : '') +
            '</span>' +
          '</div>' +
          '<iframe class="file-pdf-frame" src="' + escHtml(f.rawUrl) + '" title="' + escHtml(f.name) + '"></iframe>' +
        '</div>';
      updateFileCurMeta();
      return;
    }
    if (f.kind === 'binary') {
      openFileSearch(false);
      clearFileRail();
      var binDl = f.rawUrl ? (f.rawUrl + '&download=1') : '';
      elFileBody.innerHTML =
        '<div class="file-media-card">' +
          '<div class="file-media-head">' +
            '<div class="file-media-ico">📦</div>' +
            '<div class="file-media-meta">' +
              '<div class="file-media-name">' + escHtml(f.name) + '</div>' +
              '<div class="file-media-sub">二进制文件（' + escHtml((f.ext || '未知格式') + ' · ' + formatBytesShort(f.size)) + '），暂不支持内置预览</div>' +
            '</div>' +
          '</div>' +
          '<div class="file-media-bar">' +
            (binDl ? ('<a class="btn sm primary" href="' + escHtml(binDl) + '" download="' + escHtml(f.name) + '" style="text-decoration:none">⬇ 下载原文件</a>') : '') +
          '</div>' +
        '</div>';
      updateFileCurMeta();
      return;
    }
    if (state.files.editMode) {
      openFileSearch(false);
      clearFileRail();
      elFileBody.innerHTML = '<textarea class="file-editor" id="activeFileTextarea" spellcheck="false"></textarea>';
      var ta = document.getElementById('activeFileTextarea');
      ta.value = f.content || '';
      ta.addEventListener('input', function() {
        f.content = ta.value;
        if (!state.files.dirty) {
          state.files.dirty = true;
          updateFileCurMeta();
        }
      });
      ta.addEventListener('keydown', function(ev) {
        if ((ev.ctrlKey || ev.metaKey) && (ev.key === 's' || ev.key === 'S')) {
          ev.preventDefault();
          saveCurrentFile(false);
        }
      });
      updateFileCurMeta();
      ta.focus();
      return;
    }

    var bannerHtml = '';
    if (f.kind === 'too_large') {
      bannerHtml = '<div class="perm-fix" style="margin-bottom:8px">文件较大（' + escHtml(formatBytesShort(f.size)) + '），仅只读预览前 ' + escHtml(formatBytesShort(f.previewBytes || 524288)) + '</div>';
    }

    if (viewMode === 'md') {
      elFileBody.innerHTML = bannerHtml + '<div class="md">' + renderMd(f.content || '') + '</div>';
    } else if (viewMode === 'csv') {
      elFileBody.innerHTML = bannerHtml + renderCsvTableHtml(f);
    } else if (viewMode === 'reader') {
      elFileBody.innerHTML = bannerHtml + renderReaderParagraphs(f);
    } else {
      elFileBody.innerHTML = bannerHtml + renderCodeWithLineNumbers(f.content || '', state.files.highlightLine);
    }

    renderFileRail();

    if (typeof options.preserveScrollTop === 'number') {
      elFileBody.scrollTop = options.preserveScrollTop;
    } else if (state.files.highlightLine) {
      var targetLineEl = elFileBody.querySelector('.code-line[data-line="' + state.files.highlightLine + '"]');
      if (targetLineEl && typeof targetLineEl.scrollIntoView === 'function') {
        try { targetLineEl.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { targetLineEl.scrollIntoView(false); }
      }
    } else if (!options.skipRestoreScroll) {
      restoreFileScrollPos(f);
    }

    updateActiveFileTick();
    if (state.files.searchOpen && state.files.searchQuery) {
      runFileSearch(true);
    }
  }

  function openWorkspaceFile(relPath, targetLine) {
    var base = getFilesApiBase();
    if (!base) return;
    if (state.files.currentFile) saveFileScrollPos(state.files.currentFile, true);
    var q = '?root=' + encodeURIComponent(state.files.rootIndex) + '&path=' + encodeURIComponent(relPath);
    api('GET', base + '/content' + q).then(function(f) {
      state.files.currentFile = f;
      state.files.editMode = false;
      state.files.diffMode = false;
      state.files.diffLoading = false;
      state.files.diffData = null;
      state.files.highlightLine = targetLine ? (parseInt(targetLine, 10) || 0) : 0;
      state.files.mdPreview = Boolean(f.isMarkdown && !state.files.highlightLine);
      state.files.readerMode = Boolean(isProseTextFile(f) && !state.files.highlightLine);
      state.files.selectedParaIdx = -1;
      state.files.editingParaIdx = -1;
      state.files.dirty = false;
      var slash = relPath.lastIndexOf('/');
      state.files.selectedDir = slash >= 0 ? relPath.slice(0, slash) : '';
      renderFileTree();
      renderCurrentFile();
      var curKey = base + '#' + (state.files.rootIndex || 0);
      if (!fileGitState.data || fileGitState.rootKey !== curKey) {
        loadWorkspaceGitChanges(true, false);
      }
    }).catch(function(err) {
      showToast('打开文件失败：' + err.message, 3500);
    });
  }

  function openFileFromLink(rawFileUrl, lineNum) {
    if (!state.activeId) { showToast('请先打开一个会话'); return; }
    var decoded = String(rawFileUrl || '');
    try { decoded = decodeURIComponent(decoded); } catch (e) {}
    decoded = decoded.replace(/^file:\/\/\//i, '').replace(/^file:\/\//i, '').replace(/\\/g, '/');
    var normPath = decoded.toLowerCase();

    function matchAndOpen(roots) {
      var best = null;
      for (var i = 0; i < roots.length; i++) {
        var r = roots[i];
        var rNorm = String(r.path || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
        if (rNorm && (normPath === rNorm || normPath.indexOf(rNorm + '/') === 0)) {
          if (!best || rNorm.length > best.prefixLen) {
            best = { rootIndex: r.index, relPath: decoded.slice(rNorm.length + 1), prefixLen: rNorm.length };
          }
        }
      }
      if (!best) {
        showToast('该路径不在当前会话允许的工作区根目录内，已复制路径');
        copyText(decoded, '已复制路径');
        return;
      }
      elBusMask.className = 'modal-mask';
      elHandoffMask.className = 'modal-mask';
      elFilesMask.className = 'modal-mask files-dock open';
      updatePanelButtons();
      state.files.openedFrom = 'chat';
      state.files.rootIndex = best.rootIndex;
      if (elFilesRootSel) elFilesRootSel.value = String(best.rootIndex);
      openWorkspaceFile(best.relPath, lineNum || 0);
    }

    if (state.files.roots && state.files.roots.length && state.files.scopeType === 'session') {
      matchAndOpen(state.files.roots);
      return;
    }
    state.files.scopeType = 'session';
    state.files.scopeId = state.activeId;
    if (elFilesModalTitle) elFilesModalTitle.textContent = '📁 工作区文件';
    api('GET', '/ag/api/sessions/' + encodeURIComponent(state.activeId) + '/files/roots').then(function(d) {
      state.files.roots = d.roots || [];
      var root0Path = (state.files.roots[0] && state.files.roots[0].path) ? state.files.roots[0].path : '';
      state.files.loadedWorkspaceKey = normalizeFilesWorkspaceKey(root0Path) || resolveActiveSessionWorkspaceKey();
      var html = '';
      for (var i = 0; i < state.files.roots.length; i++) {
        html += '<option value="' + state.files.roots[i].index + '">' + escHtml(state.files.roots[i].label) + '</option>';
      }
      elFilesRootSel.innerHTML = html;
      matchAndOpen(state.files.roots);
    }).catch(function(err) {
      showToast('读取工作区根目录失败：' + err.message, 3000);
    });
  }

  function saveCurrentFile(force) {
    var f = state.files.currentFile;
    var base = getFilesApiBase();
    if (!base || !f) return;
    var ta = document.getElementById('activeFileTextarea');
    var content = ta ? ta.value : (f.content || '');
    fetch(base + '/content', {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        root: state.files.rootIndex,
        path: f.relPath,
        content: content,
        expectedMtimeMs: f.mtimeMs,
        force: Boolean(force)
      })
    }).then(function(r) {
      return r.json().then(function(d) { return { ok: r.ok, status: r.status, data: d }; });
    }).then(function(res) {
      if (res.status === 409 && res.data && res.data.code === 'CONFLICT') {
        if (confirm('该文件刚被 Agent 或外部程序修改过。\n点「确定」强制覆盖保存；点「取消」保留磁盘新版并重载。')) {
          saveCurrentFile(true);
        } else {
          openWorkspaceFile(f.relPath);
        }
        return;
      }
      if (!res.ok) throw new Error((res.data && res.data.error) || ('HTTP ' + res.status));
      f.content = content;
      f.mtimeMs = res.data.mtimeMs;
      f.size = res.data.size;
      state.files.dirty = false;
      elFileCurMeta.textContent = formatBytesShort(f.size) + ' · 已保存';
      showToast('已保存 ' + f.name);
      loadTreeDir(state.files.selectedDir || '');
      loadWorkspaceGitChanges(true, true);
    }).catch(function(err) {
      showToast('保存失败：' + err.message, 3500);
    });
  }

  // ===== 导入已有工作室目录弹窗（KISS 极简） =====
  function browseHostDirs(dirPath) {
    api('GET', '/ag/api/fs/browse?path=' + encodeURIComponent(dirPath || '')).then(function(d) {
      state.wsBrowseCurrent = d.current || '';
      state.wsBrowseParent = d.parent || '';
      if (elImportBrowsePath) elImportBrowsePath.textContent = d.current || '本机磁盘列表';
      if (d.current && elImportStudioCwdInput) {
        elImportStudioCwdInput.value = d.current;
      }
      var html = '';
      var entries = d.entries || [];
      for (var i = 0; i < entries.length; i++) {
        var e = entries[i];
        html += '<div class="ws-dir-row" data-ws-dir="' + escHtml(e.path) + '"><span>' + (e.isDrive ? '💽' : '📁') + '</span><span>' + escHtml(e.name) + '</span></div>';
      }
      if (elImportDirList) {
        elImportDirList.innerHTML = html || '<div class="item-sub" style="padding:8px">（此目录下无子目录，可直接选中当前路径）</div>';
      }
    }).catch(function(err) {
      showToast('浏览目录失败：' + err.message, 3000);
    });
  }

  function openImportStudioModal(open, mode) {
    if (!elImportStudioModalMask) return;
    elImportStudioModalMask.className = open ? 'modal-mask center-modal open' : 'modal-mask center-modal';
    if (!open) return;
    state.importModalMode = mode === 'project' ? 'project' : 'studio';
    if (state.importModalMode === 'project') {
      if (elImportModalTitle) elImportModalTitle.textContent = '📁 添加普通 AG 项目目录';
      if (elImportModalDesc) elImportModalDesc.innerHTML = '输入或浏览任意本机代码目录，挂载为标准 AG 项目工作区（不要求 <code>SimpleFileBrain/</code>）。';
      if (elImportStudioCwdInput) elImportStudioCwdInput.placeholder = '项目根目录绝对路径（例如 /path/to/myApp）';
      if (elBtnSubmitImportStudio) elBtnSubmitImportStudio.textContent = '📁 添加项目工作区';
    } else {
      if (elImportModalTitle) elImportModalTitle.textContent = '📂 导入已有工作室目录';
      if (elImportModalDesc) elImportModalDesc.innerHTML = '输入或浏览已包含 <code>SimpleFileBrain/</code> 的工作室根目录，自动扫描中台大脑与全部项目内嵌 <code>&lt;项目&gt;/SimpleFileBrain/</code>（兼容旧 <code>SimpleFileBrain_*</code>），按 Agent 身份与项目归属展示（只读扫描，绝不改写磁盘目录）。';
      if (elImportStudioCwdInput) elImportStudioCwdInput.placeholder = '工作室根目录绝对路径（例如 /path/to/studioRoot）';
      if (elBtnSubmitImportStudio) elBtnSubmitImportStudio.textContent = '📂 导入并扫描工作室';
    }
    var startPath = (state.activeSession && state.activeSession.cwd) ? state.activeSession.cwd : '';
    if (elImportStudioCwdInput && startPath) elImportStudioCwdInput.value = startPath;
    browseHostDirs(startPath);
    if (elImportStudioCwdInput) setTimeout(function() { elImportStudioCwdInput.focus(); }, 60);
  }

  function loadHandoffDoc() {
    if (!state.activeId) return;
    elHandoffFileInfo.innerHTML = '正在读取项目同步文档信息...';
    api('GET', '/ag/api/sessions/' + encodeURIComponent(state.activeId) + '/sync-doc').then(function(d) {
      if (!d.path) {
        elHandoffFileInfo.innerHTML = '<b>未配置同步文档</b>请先在 config.json 为该项目配置 sync_file';
        elHandoffPromptInput.value = '';
        elHandoffDocPreview.textContent = '';
        return;
      }
      elHandoffFileInfo.innerHTML =
        '<b>' + escHtml(d.name) + '</b>' +
        escHtml(d.displayPath || d.path) +
        (d.exists ? (' · 更新于 ' + escHtml(d.updatedAt)) : ' · （尚未创建，写入时将自动生成）');
      elHandoffPromptInput.value = d.desktopPrompt || '';
      elHandoffDocPreview.textContent = d.content || '(文档为空)';
      if (window.innerWidth >= 1200) elHandoffDocPreview.className = 'doc-preview open';
    }).catch(function(err) {
      elHandoffFileInfo.textContent = '读取失败：' + err.message;
    });
  }

  function openHandoffModal(open) {
    if (open) {
      elBusMask.className = 'modal-mask';
      elFilesMask.className = 'modal-mask files-dock';
    }
    elHandoffMask.className = open ? 'modal-mask open' : 'modal-mask';
    updatePanelButtons();
    if (!open || !state.activeId) return;
    elHandoffDocPreview.className = window.innerWidth >= 1200 ? 'doc-preview open' : 'doc-preview';
    loadHandoffDoc();
  }

  function runHandoff(mode) {
    if (!state.activeId) return;
    var note = elHandoffNote.value.trim();
    api('POST', '/ag/api/sessions/' + encodeURIComponent(state.activeId) + '/handoff', {
      mode: mode,
      note: note
    }).then(function(d) {
      elHandoffNote.value = '';
      if (d.desktopPrompt) elHandoffPromptInput.value = d.desktopPrompt;
      if (mode === 'agent') {
        if (window.innerWidth < 1200) openHandoffModal(false);
        showToast('已让 Agent 整理并写入 ' + d.name, 3200);
      } else {
        showToast('已直写到 ' + d.name + '（可复制口令给桌面端）', 3200);
        loadHandoffDoc();
      }
    }).catch(function(err) {
      showToast('交接失败：' + err.message, 3500);
    });
  }

  // 事件绑定
  document.getElementById('btnMenu').addEventListener('click', function(){ openDrawer(true); });
  document.getElementById('btnCloseDrawer').addEventListener('click', function(){ openDrawer(false); });
  elMask.addEventListener('click', function(){ openDrawer(false); });
  elDrawerSearch.addEventListener('input', function(){
    state.drawerQuery = elDrawerSearch.value || '';
    renderDrawerLists();
  });

  // 普通项目添加 + 按需从桌面 AG 手动导入会话 + 导入已有工作室目录与刷新扫描事件
  var elBtnAddProject = document.getElementById('btnAddProject');
  if (elBtnAddProject) {
    elBtnAddProject.addEventListener('click', function(e){
      e.preventDefault();
      e.stopPropagation();
      openImportStudioModal(true, 'project');
    });
  }

  var desktopImportState = { items: [], query: '', loading: false };
  var elDesktopImportMask = null;
  var elDesktopImportSearch = null;
  var elDesktopImportList = null;

  function ensureDesktopImportModal() {
    if (elDesktopImportMask) return elDesktopImportMask;
    var mask = document.createElement('div');
    mask.className = 'modal-mask center-modal';
    mask.id = 'desktopImportMask';
    mask.innerHTML =
      '<div class="modal">' +
        '<div class="modal-head">' +
          '<strong>📥 从桌面 AG 手动导入会话</strong>' +
          '<div style="display:flex;gap:5px">' +
            '<button class="btn sm" id="btnRefreshDesktopImport" type="button">刷新</button>' +
            '<button class="btn sm" id="btnCloseDesktopImport" type="button">关闭</button>' +
          '</div>' +
        '</div>' +
        '<div class="modal-body">' +
          '<div class="item-sub" style="white-space:normal;line-height:1.45">桌面 AG 与 Web AG 默认独立运行，不再自动混入列表；需要长期跟进某个桌面会话时，点下方「导入并打开」即可按需只读复制历史（不影响桌面端）。</div>' +
          '<input class="modal-input" id="desktopImportSearch" type="search" placeholder="筛选桌面会话标题或项目名...">' +
          '<div class="desk-import-list" id="desktopImportList"></div>' +
        '</div>' +
      '</div>';
    document.body.appendChild(mask);
    elDesktopImportMask = mask;
    elDesktopImportSearch = document.getElementById('desktopImportSearch');
    elDesktopImportList = document.getElementById('desktopImportList');

    document.getElementById('btnCloseDesktopImport').addEventListener('click', function() {
      openDesktopImportModal(false);
    });
    document.getElementById('btnRefreshDesktopImport').addEventListener('click', function() {
      loadDesktopImportList();
    });
    mask.addEventListener('click', function(ev) {
      if (ev.target === mask) openDesktopImportModal(false);
    });
    elDesktopImportSearch.addEventListener('input', function() {
      desktopImportState.query = elDesktopImportSearch.value || '';
      renderDesktopImportList();
    });
    elDesktopImportList.addEventListener('click', function(ev) {
      var t = ev.target;
      while (t && t !== elDesktopImportList) {
        var cid = t.getAttribute && t.getAttribute('data-do-import-desktop');
        if (cid) {
          var proj = t.getAttribute('data-proj') || '';
          var title = t.getAttribute('data-title') || '';
          var cwd = t.getAttribute('data-cwd') || '';
          var isSync = t.getAttribute('data-sync') === '1';
          openDesktopImportModal(false);
          createAndOpenSession({
            projectId: proj,
            conversationId: cid,
            source: 'app',
            syncFromDesktop: isSync,
            cwd: cwd || undefined,
            title: title,
            model: elSelModel.value,
            mode: elSelMode.value
          });
          showToast(isSync ? ('正在同步桌面会话「' + (title || cid.slice(0, 8)) + '」...') : ('正在导入桌面会话「' + (title || cid.slice(0, 8)) + '」...'));
          return;
        }
        t = t.parentNode;
      }
    });
    return mask;
  }

  function renderDesktopImportList() {
    if (!elDesktopImportList) return;
    if (desktopImportState.loading) {
      elDesktopImportList.innerHTML = '<div class="item-sub" style="padding:14px;text-align:center">正在扫描桌面 AG 会话列表...</div>';
      return;
    }
    var q = String(desktopImportState.query || '').trim().toLowerCase();
    var items = desktopImportState.items || [];
    var filtered = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (q) {
        var hay = (String(it.title || '') + ' ' + String(it.projectName || '') + ' ' + String(it.cwd || '') + ' ' + String(it.id || '')).toLowerCase();
        if (hay.indexOf(q) < 0) continue;
      }
      filtered.push(it);
    }
    if (!filtered.length) {
      elDesktopImportList.innerHTML = '<div class="item-sub" style="padding:14px;text-align:center">' + (q ? '无匹配的桌面 AG 会话' : '未发现可导入的桌面 AG 会话') + '</div>';
      return;
    }
    var html = '';
    for (var j = 0; j < filtered.length; j++) {
      var dc = filtered[j];
      var subParts = [];
      if (dc.projectName) subParts.push(dc.projectName);
      if (dc.modified) subParts.push(dc.modified);
      if (dc.alreadyImported) subParts.push('已在 Web AG');
      html +=
        '<div class="desk-import-row">' +
          '<div class="desk-import-info">' +
            '<div class="desk-import-title">' + escHtml(dc.title || dc.projectName || dc.id) + '</div>' +
            '<div class="desk-import-sub">' + escHtml(subParts.join(' · ') || dc.id) + '</div>' +
          '</div>' +
          '<button class="btn sm ' + (dc.alreadyImported ? '' : 'primary') + '" type="button" ' +
            'data-do-import-desktop="' + escHtml(dc.id) + '" ' +
            'data-proj="' + escHtml(dc.projectId || '') + '" ' +
            'data-cwd="' + escHtml(dc.cwd || '') + '" ' +
            'data-title="' + escHtml(dc.title || '') + '" ' +
            'data-sync="' + (dc.alreadyImported ? '1' : '0') + '">' +
            (dc.alreadyImported ? '同步最新' : '导入并打开') +
          '</button>' +
        '</div>';
    }
    elDesktopImportList.innerHTML = html;
  }

  function loadDesktopImportList() {
    desktopImportState.loading = true;
    renderDesktopImportList();
    api('GET', '/ag/api/desktop-conversations').then(function(d) {
      desktopImportState.loading = false;
      desktopImportState.items = (d && Array.isArray(d.desktopConversations)) ? d.desktopConversations : [];
      renderDesktopImportList();
    }).catch(function(err) {
      desktopImportState.loading = false;
      desktopImportState.items = [];
      if (elDesktopImportList) {
        elDesktopImportList.innerHTML = '<div class="item-sub" style="padding:14px;color:#fda4af">读取桌面会话失败：' + escHtml(err.message) + '</div>';
      }
    });
  }

  function openDesktopImportModal(open) {
    ensureDesktopImportModal();
    if (!elDesktopImportMask) return;
    elDesktopImportMask.className = open ? 'modal-mask center-modal open' : 'modal-mask center-modal';
    if (open) {
      desktopImportState.query = '';
      if (elDesktopImportSearch) elDesktopImportSearch.value = '';
      loadDesktopImportList();
    }
  }

  var elBtnImportDesktop = document.getElementById('btnImportDesktop');
  if (elBtnImportDesktop) {
    elBtnImportDesktop.addEventListener('click', function(e){
      e.preventDefault();
      e.stopPropagation();
      openDesktopImportModal(true);
    });
  }
  var elBtnRefreshProjects = document.getElementById('btnRefreshProjects');
  if (elBtnRefreshProjects) {
    elBtnRefreshProjects.addEventListener('click', function(e){
      e.preventDefault();
      e.stopPropagation();
      refreshLists().then(function() {
        showToast('已刷新项目与会话列表');
      });
    });
  }
  var elBtnImportStudio = document.getElementById('btnImportStudio');
  if (elBtnImportStudio) {
    elBtnImportStudio.addEventListener('click', function(e){
      e.preventDefault();
      e.stopPropagation();
      openImportStudioModal(true, 'studio');
    });
  }
  var elBtnScanStudios = document.getElementById('btnScanStudios');
  if (elBtnScanStudios) {
    elBtnScanStudios.addEventListener('click', function(e){
      e.preventDefault();
      e.stopPropagation();
      refreshLists().then(function() {
        showToast('已重新扫描工作室大脑与会话归属');
      });
    });
  }
  var elBtnCloseImport = document.getElementById('btnCloseImportModal');
  if (elBtnCloseImport) elBtnCloseImport.addEventListener('click', function(){ openImportStudioModal(false); });
  if (elImportStudioModalMask) elImportStudioModalMask.addEventListener('click', function(e){ if (e.target === elImportStudioModalMask) openImportStudioModal(false); });
  var elBtnImportDrives = document.getElementById('btnImportDrives');
  if (elBtnImportDrives) elBtnImportDrives.addEventListener('click', function(){ browseHostDirs(''); });
  var elBtnImportUp = document.getElementById('btnImportUp');
  if (elBtnImportUp) elBtnImportUp.addEventListener('click', function(){ browseHostDirs(state.wsBrowseParent || ''); });
  if (elImportDirList) {
    elImportDirList.addEventListener('click', function(e){
      var t = e.target;
      while (t && t !== elImportDirList) {
        if (t.getAttribute && t.getAttribute('data-ws-dir')) {
          browseHostDirs(t.getAttribute('data-ws-dir'));
          return;
        }
        t = t.parentNode;
      }
    });
  }
  function submitImportStudio() {
    var isProjectMode = state.importModalMode === 'project';
    var cwd = elImportStudioCwdInput ? elImportStudioCwdInput.value.trim() : '';
    if (!cwd) {
      showToast(isProjectMode ? '请输入或选择项目目录路径' : '请输入或选择已有工作室根目录（需包含 SimpleFileBrain/）');
      return;
    }
    if (elBtnSubmitImportStudio) {
      elBtnSubmitImportStudio.disabled = true;
      elBtnSubmitImportStudio.textContent = isProjectMode ? '正在添加项目...' : '正在扫描工作室大脑...';
    }
    if (isProjectMode) {
      api('POST', '/ag/api/projects', { cwd: cwd }).then(function(d){
        if (elBtnSubmitImportStudio) {
          elBtnSubmitImportStudio.disabled = false;
          elBtnSubmitImportStudio.textContent = '📁 添加项目工作区';
        }
        if (Array.isArray(d.projects)) state.projects = d.projects;
        if (Array.isArray(d.workspaces)) state.workspaces = d.workspaces;
        if (d.defaultWorkspaceId) state.defaultWorkspaceId = d.defaultWorkspaceId;
        var added = d.project;
        if (added && added.id) state.wsExpanded[added.id] = true;
        openImportStudioModal(false);
        setDrawerTab('projects');
        renderDrawerLists();
        refreshLists();
        showToast('已添加项目「' + (added ? added.name : cwd) + '」', 3200);
      }).catch(function(err){
        if (elBtnSubmitImportStudio) {
          elBtnSubmitImportStudio.disabled = false;
          elBtnSubmitImportStudio.textContent = '📁 添加项目工作区';
        }
        showToast('添加项目失败：' + err.message, 4000);
      });
      return;
    }
    api('POST', '/ag/api/studios/import', { cwd: cwd }).then(function(d){
      if (elBtnSubmitImportStudio) {
        elBtnSubmitImportStudio.disabled = false;
        elBtnSubmitImportStudio.textContent = '📂 导入并扫描工作室';
      }
      if (Array.isArray(d.projects)) state.projects = d.projects;
      if (Array.isArray(d.workspaces)) state.workspaces = d.workspaces;
      if (d.defaultWorkspaceId) state.defaultWorkspaceId = d.defaultWorkspaceId;
      if (Array.isArray(d.studios)) state.studios = d.studios;
      if (d.studio && d.studio.id) state.wsExpanded[d.studio.id] = true;
      openImportStudioModal(false);
      setDrawerTab('studio');
      renderDrawerLists();
      refreshLists();
      var spCnt = (d.studio && Array.isArray(d.studio.subprojects)) ? d.studio.subprojects.length : 0;
      var sName = (d.studio && d.studio.name) ? d.studio.name : cwd;
      showToast((d.alreadyImported ? '已刷新已有工作室「' : '已导入工作室「') + sName + '」（中台 + ' + spCnt + ' 个项目）', 3800);
    }).catch(function(err){
      if (elBtnSubmitImportStudio) {
        elBtnSubmitImportStudio.disabled = false;
        elBtnSubmitImportStudio.textContent = '📂 导入并扫描工作室';
      }
      showToast('导入工作室失败：' + err.message, 4200);
    });
  }
  if (elBtnSubmitImportStudio) {
    elBtnSubmitImportStudio.addEventListener('click', submitImportStudio);
  }
  if (elImportStudioCwdInput) {
    elImportStudioCwdInput.addEventListener('keydown', function(e){
      if (e.key === 'Enter') {
        e.preventDefault();
        submitImportStudio();
      }
    });
  }

  // 左侧工作区栏左右拖动缩放（PC 端 >=960px，宽度持久化 localStorage）
  try {
    var savedDrawerW = Number(localStorage.getItem('ag_drawer_w'));
    if (savedDrawerW >= 220 && savedDrawerW <= 520) elDrawer.style.setProperty('--drawer-w', savedDrawerW + 'px');
  } catch (e) {}
  (function initDrawerResizer(){
    if (!elDrawerResizer) return;
    var dragging = false;
    elDrawerResizer.addEventListener('mousedown', function(e){
      if (window.innerWidth < 960) return;
      dragging = true;
      elDrawerResizer.className = 'drawer-resizer dragging';
      document.body.style.userSelect = 'none';
      e.preventDefault();
    });
    document.addEventListener('mousemove', function(e){
      if (!dragging) return;
      var w = Math.max(220, Math.min(520, e.clientX));
      elDrawer.style.setProperty('--drawer-w', Math.round(w) + 'px');
      try { localStorage.setItem('ag_drawer_w', String(Math.round(w))); } catch (err) {}
    });
    document.addEventListener('mouseup', function(){
      if (!dragging) return;
      dragging = false;
      elDrawerResizer.className = 'drawer-resizer';
      document.body.style.userSelect = '';
    });
  })();

  function isMobileClient() {
    var ua = (navigator && navigator.userAgent) ? navigator.userAgent : '';
    if (/Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(ua)) return true;
    if (/Windows NT|Macintosh|X11|Linux x86_64/i.test(ua)) return false;
    return Boolean(window.innerWidth < 768 && ('ontouchstart' in window || (navigator && navigator.maxTouchPoints > 0)));
  }

  function openWorkspaceInHostExplorer(wsId, wsName) {
    if (!wsId) return;
    if (isMobileClient()) {
      showToast('手机端无此本地目录，请在 Windows 电脑端打开，或使用顶栏「文件」远程浏览', 4200);
      return;
    }
    api('POST', '/ag/api/workspaces/' + encodeURIComponent(wsId) + '/open-dir', {}).then(function(d) {
      showToast('已在 Windows 文件管理器打开：' + (d && d.cwd ? d.cwd : (wsName || wsId)), 3200);
    }).catch(function(err) {
      showToast('打开工作区目录失败：' + err.message, 3500);
    });
  }

  // 工作区「⋯ 更多」与会话「⋮ 更多」弹出菜单事件
  if (elWsMenuPop) {
    elWsMenuPop.addEventListener('click', function(e) {
      var t = e.target;
      while (t && t !== elWsMenuPop) {
        if (t.getAttribute && t.getAttribute('data-sess-menu-action')) {
          var sAct = t.getAttribute('data-sess-menu-action');
          var sId = t.getAttribute('data-sess-id') || '';
          var cId = t.getAttribute('data-conv-id') || '';
          var sRoleId = t.getAttribute('data-role-id') || '';
          var sWsId = t.getAttribute('data-ws-id') || '';
          var sConvKey = t.getAttribute('data-conv-key') || '';
          var curT = t.getAttribute('data-cur-title') || t.getAttribute('data-title') || '';
          var sProj = t.getAttribute('data-proj') || '';
          closeWsMoreMenu();
          if (sAct === 'recover-memory' && sRoleId) {
            triggerRoleMemoryRecovery(sRoleId, { sessionId: sId, conversationId: cId, title: curT });
          } else if (sAct === 'move-top' && sWsId && sConvKey) {
            moveSessionBy(sWsId, sConvKey, 'top');
          } else if (sAct === 'move-up' && sWsId && sConvKey) {
            moveSessionBy(sWsId, sConvKey, -1);
          } else if (sAct === 'move-down' && sWsId && sConvKey) {
            moveSessionBy(sWsId, sConvKey, 1);
          } else if (sAct === 'rename' && sId) {
            var newT = prompt('重命名会话标题：', curT);
            if (!newT || !newT.trim() || newT.trim() === curT) return;
            api('POST', '/ag/api/sessions/' + encodeURIComponent(sId) + '/settings', { title: newT.trim() }).then(function(d) {
              if (state.activeSession && state.activeId === sId && d && d.session) {
                state.activeSession.title = d.session.title;
                updateHeader();
              }
              refreshLists();
              showToast('已重命名为「' + newT.trim() + '」');
            }).catch(function(err) { showToast('重命名失败：' + err.message, 3500); });
          } else if (sAct === 'sync-desktop' && cId) {
            createAndOpenSession({
              projectId: sProj,
              conversationId: cId,
              source: 'app',
              syncFromDesktop: true,
              title: curT,
              model: elSelModel.value,
              mode: elSelMode.value
            });
          } else if (sAct === 'delete' && sId) {
            var delUrl = '/ag/api/sessions/' + encodeURIComponent(sId) + (cId ? '?hide=1' : '');
            api('DELETE', delUrl).then(function() {
              delete state.sessionCache[sId];
              if (state.activeId === sId) {
                cancelPendingScrollPosSave();
                closeSse();
                state.activeId = null;
                state.activeSession = null;
                state.renderedSessionId = '';
                state.switchingLock = false;
                clearQaOutline();
                updateHeader();
                renderChat(true);
              }
              refreshLists();
              showToast(cId ? ('已从列表隐藏「' + (curT || cId.slice(0, 8)) + '」（可在 ⋯ 恢复）') : '已移除会话');
            }).catch(function(err) { showToast(err.message); });
          } else if (sAct === 'hide' && cId) {
            if (!confirm('从列表隐藏历史会话「' + (curT || cId.slice(0, 8)) + '」？（绝不删除磁盘 .db，随时可在 ⋯ 菜单恢复显示）')) return;
            api('POST', '/ag/api/conversations/hide', { conversationId: cId, hidden: true }).then(function() {
              refreshLists();
              showToast('已隐藏「' + (curT || cId.slice(0, 8)) + '」');
            }).catch(function(err) { showToast('隐藏失败：' + err.message, 3500); });
          } else if (sAct === 'unhide' && cId) {
            api('POST', '/ag/api/conversations/hide', { conversationId: cId, hidden: false }).then(function() {
              refreshLists();
              showToast('已恢复显示该会话');
            }).catch(function(err) { showToast('恢复失败：' + err.message, 3500); });
          }
          return;
        }
        if (t.getAttribute && t.getAttribute('data-ws-menu-action')) {
          var act = t.getAttribute('data-ws-menu-action');
          var wsId = t.getAttribute('data-ws-id') || '';
          var wsName = t.getAttribute('data-ws-name') || wsId;
          closeWsMoreMenu();
          if (act === 'default' && wsId) {
            api('POST', '/ag/api/workspaces/default', { workspaceId: wsId }).then(function(d) {
              if (Array.isArray(d.workspaces)) state.workspaces = d.workspaces;
              if (d.defaultWorkspaceId) state.defaultWorkspaceId = d.defaultWorkspaceId;
              renderDrawerLists();
              showToast('已设「' + wsName + '」为默认工作区（同步至角色直达）');
            }).catch(function(err) { showToast('设置默认工作区失败：' + err.message, 3500); });
          } else if (act === 'open-dir' && wsId) {
            openWorkspaceInHostExplorer(wsId, wsName);
          } else if (act === 'toggle-internal') {
            state.showInternalConvs = !state.showInternalConvs;
            refreshLists();
            showToast(state.showInternalConvs ? '已开启显示内部/已隐藏会话' : '已隐藏内部/已隐藏会话');
          } else if (act === 'move-top' && wsId) {
            moveWorkspaceBy(wsId, 'top');
          } else if (act === 'move-up' && wsId) {
            moveWorkspaceBy(wsId, -1);
          } else if (act === 'move-down' && wsId) {
            moveWorkspaceBy(wsId, 1);
          } else if (act === 'delete' && wsId) {
            if (!confirm('确认从列表移除工作区「' + wsName + '」？（不会删除磁盘上的任何项目文件）')) return;
            api('DELETE', '/ag/api/workspaces/' + encodeURIComponent(wsId)).then(function(d) {
              if (Array.isArray(d.projects)) state.projects = d.projects;
              if (Array.isArray(d.workspaces)) state.workspaces = d.workspaces;
              if (d.defaultWorkspaceId !== undefined) state.defaultWorkspaceId = d.defaultWorkspaceId;
              renderDrawerLists();
              showToast('已移除工作区 ' + wsName);
            }).catch(function(err) { showToast('移除失败：' + err.message, 3500); });
          }
          return;
        }
        t = t.parentNode;
      }
    });
    document.addEventListener('click', function(e) {
      if (!state.openMenuWsId && !state.openMenuSessKey) return;
      if (elWsMenuPop.contains(e.target)) return;
      var t = e.target;
      while (t && t !== document) {
        if (t.getAttribute && (t.getAttribute('data-ws-menu') || t.getAttribute('data-sess-menu'))) return;
        t = t.parentNode;
      }
      closeWsMoreMenu();
    });
    document.addEventListener('keydown', function(e) {
      if (e.key === 'Escape' && (state.openMenuWsId || state.openMenuSessKey)) closeWsMoreMenu();
    });
  }
  if (elBtnNextAlert) {
    elBtnNextAlert.addEventListener('click', function() {
      jumpToNextAlertSession();
    });
  }

  // 项目与会话拖拽手动排序（HTML5 Drag & Drop，支持同项目内会话与项目间排序）
  (function initDrawerDragSort() {
    if (!elDrawer) return;
    var dragState = { kind: '', key: '', wsId: '', el: null, overEl: null, placeAfter: false };
    function clearOver() {
      if (dragState.overEl) {
        dragState.overEl.className = dragState.overEl.className.replace(/\s*\bdrag-over-(?:top|bottom)\b/g, '');
        dragState.overEl = null;
      }
    }
    function resetDrag() {
      clearOver();
      if (dragState.el) {
        dragState.el.className = dragState.el.className.replace(/\s*\bdragging\b/g, '');
        dragState.el = null;
      }
      dragState.kind = '';
      dragState.key = '';
      dragState.wsId = '';
    }
    elDrawer.addEventListener('dragstart', function(e) {
      if (e.target && e.target.closest && e.target.closest('button')) {
        e.preventDefault();
        return;
      }
      var sessRow = e.target && e.target.closest ? e.target.closest('[data-drag-sess]') : null;
      var wsHead = !sessRow && e.target && e.target.closest ? e.target.closest('[data-drag-ws]') : null;
      if (sessRow) {
        dragState.kind = 'sess';
        dragState.key = sessRow.getAttribute('data-drag-sess') || '';
        dragState.wsId = sessRow.getAttribute('data-drag-ws-scope') || '';
        dragState.el = sessRow;
      } else if (wsHead) {
        dragState.kind = 'ws';
        dragState.key = wsHead.getAttribute('data-drag-ws') || '';
        dragState.wsId = '';
        dragState.el = wsHead;
      } else {
        return;
      }
      if (dragState.el.className.indexOf('dragging') < 0) dragState.el.className += ' dragging';
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        try { e.dataTransfer.setData('text/plain', dragState.kind + ':' + dragState.key); } catch (err) {}
      }
    });
    elDrawer.addEventListener('dragover', function(e) {
      if (!dragState.kind) return;
      var target = null;
      if (dragState.kind === 'sess') {
        var row = e.target && e.target.closest ? e.target.closest('[data-drag-sess]') : null;
        if (row && row.getAttribute('data-drag-ws-scope') === dragState.wsId && row.getAttribute('data-drag-sess') !== dragState.key) {
          target = row;
        }
      } else if (dragState.kind === 'ws') {
        var head = e.target && e.target.closest ? e.target.closest('[data-drag-ws]') : null;
        if (head && head.getAttribute('data-drag-ws') !== dragState.key) {
          target = head;
        }
      }
      if (!target) { clearOver(); return; }
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      var rect = target.getBoundingClientRect();
      var after = e.clientY > rect.top + rect.height / 2;
      if (dragState.overEl !== target || dragState.placeAfter !== after) {
        clearOver();
        dragState.overEl = target;
        dragState.placeAfter = after;
        target.className += after ? ' drag-over-bottom' : ' drag-over-top';
      }
    });
    elDrawer.addEventListener('drop', function(e) {
      if (!dragState.kind || !dragState.overEl) { resetDrag(); return; }
      e.preventDefault();
      var kind = dragState.kind;
      var dragKey = dragState.key;
      var wsId = dragState.wsId;
      var placeAfter = dragState.placeAfter;
      var targetKey = kind === 'sess'
        ? (dragState.overEl.getAttribute('data-drag-sess') || '')
        : (dragState.overEl.getAttribute('data-drag-ws') || '');
      resetDrag();
      if (kind === 'sess' && wsId && dragKey && targetKey) {
        reorderSession(wsId, dragKey, targetKey, placeAfter);
      } else if (kind === 'ws' && dragKey && targetKey) {
        reorderWorkspace(dragKey, targetKey, placeAfter);
      }
    });
    elDrawer.addEventListener('dragend', resetDrag);
  })();

  // 工作区文件树与编辑器事件
  try {
    var savedW = Number(localStorage.getItem('ag_files_w'));
    if (savedW >= 320 && savedW <= 780) elFilesMask.style.setProperty('--files-w', savedW + 'px');
  } catch (e) {}
  (function initResizer(){
    var dragging = false;
    elFilesResizer.addEventListener('mousedown', function(e){
      if (window.innerWidth < 1200) return;
      dragging = true;
      e.preventDefault();
    });
    document.addEventListener('mousemove', function(e){
      if (!dragging) return;
      var w = Math.max(320, Math.min(780, window.innerWidth - e.clientX));
      elFilesMask.style.setProperty('--files-w', w + 'px');
      try { localStorage.setItem('ag_files_w', String(Math.round(w))); } catch (err) {}
    });
    document.addEventListener('mouseup', function(){ dragging = false; });
  })();

  elBtnFiles.addEventListener('click', function(){
    var isOpen = elFilesMask.className.indexOf('open') >= 0;
    openFilesModal(!isOpen);
  });
  document.getElementById('btnCloseFiles').addEventListener('click', function(){ openFilesModal(false); });
  elFilesMask.addEventListener('click', function(e){ if (e.target === elFilesMask && window.innerWidth < 1200) openFilesModal(false); });
  document.getElementById('btnRefreshFiles').addEventListener('click', function(){
    state.files.cache = {};
    loadTreeDir('');
    for (var k in state.files.expanded) {
      if (state.files.expanded[k]) loadTreeDir(k);
    }
    if (state.files.currentFile) openWorkspaceFile(state.files.currentFile.relPath);
    fileGitState.activeDiff = null;
    loadWorkspaceGitChanges(fileGitState.mode !== 'git');
    showToast('已刷新文件树');
  });
  elFilesRootSel.addEventListener('change', function(){
    state.files.rootIndex = Number(elFilesRootSel.value) || 0;
    state.files.expanded = {};
    state.files.cache = {};
    state.files.selectedDir = '';
    state.files.currentFile = null;
    fileGitState.activeDiff = null;
    showFileTreeView();
    loadTreeDir('');
    loadWorkspaceGitChanges(fileGitState.mode !== 'git');
  });
  elChkShowHidden.addEventListener('change', function(){
    state.files.showHidden = elChkShowHidden.checked;
    state.files.cache = {};
    loadTreeDir('');
  });

  function promptCreateEntry(type) {
    var base = getFilesApiBase();
    if (!base) return;
    var prefix = state.files.selectedDir ? (state.files.selectedDir + '/') : '';
    var name = prompt(type === 'dir' ? '新建文件夹相对路径：' : '新建文件相对路径：', prefix);
    if (!name || !name.trim()) return;
    api('POST', base + '/create', {
      root: state.files.rootIndex,
      path: name.trim(),
      type: type
    }).then(function(d){
      showToast('已创建 ' + d.relPath);
      var parentDir = d.relPath.indexOf('/') >= 0 ? d.relPath.slice(0, d.relPath.lastIndexOf('/')) : '';
      if (parentDir) state.files.expanded[parentDir] = true;
      loadTreeDir(parentDir).then(function(){
        if (parentDir) loadTreeDir('');
        if (type === 'file') openWorkspaceFile(d.relPath);
      });
    }).catch(function(err){ showToast('创建失败：' + err.message, 3500); });
  }
  document.getElementById('btnNewFile').addEventListener('click', function(){ promptCreateEntry('file'); });
  document.getElementById('btnNewDir').addEventListener('click', function(){ promptCreateEntry('dir'); });

  function doRenamePath(relPath) {
    var base = getFilesApiBase();
    if (!base) return;
    var oldName = relPath.indexOf('/') >= 0 ? relPath.slice(relPath.lastIndexOf('/') + 1) : relPath;
    var nextName = prompt('重命名「' + oldName + '」为：', oldName);
    if (!nextName || !nextName.trim() || nextName.trim() === oldName) return;
    api('POST', base + '/rename', {
      root: state.files.rootIndex,
      path: relPath,
      newName: nextName.trim()
    }).then(function(d){
      showToast('已重命名为 ' + d.relPath);
      var parentDir = relPath.indexOf('/') >= 0 ? relPath.slice(0, relPath.lastIndexOf('/')) : '';
      loadTreeDir(parentDir);
      if (state.files.currentFile && state.files.currentFile.relPath === relPath) {
        openWorkspaceFile(d.relPath);
      }
    }).catch(function(err){ showToast('重命名失败：' + err.message, 3500); });
  }

  function doTrashPath(relPath) {
    var base = getFilesApiBase();
    if (!base) return;
    if (!confirm('确认将「' + relPath + '」移入工作区 .trash 目录？（可随时恢复）')) return;
    api('POST', base + '/trash', {
      root: state.files.rootIndex,
      path: relPath
    }).then(function(d){
      showToast('已移入 ' + d.trashRelPath);
      var parentDir = relPath.indexOf('/') >= 0 ? relPath.slice(0, relPath.lastIndexOf('/')) : '';
      if (state.files.currentFile && state.files.currentFile.relPath === relPath) {
        state.files.currentFile = null;
        showFileTreeView();
      }
      loadTreeDir(parentDir);
    }).catch(function(err){ showToast('移入 .trash 失败：' + err.message, 3500); });
  }

  elFileTreeView.addEventListener('click', function(e){
    var t = e.target;
    while (t && t !== elFileTreeView) {
      if (t.getAttribute) {
        var ren = t.getAttribute('data-tree-rename');
        if (ren) { e.stopPropagation(); doRenamePath(ren); return; }
        var tr = t.getAttribute('data-tree-trash');
        if (tr) { e.stopPropagation(); doTrashPath(tr); return; }
        var dir = t.getAttribute('data-tree-dir');
        if (dir !== null) {
          state.files.selectedDir = dir;
          if (state.files.expanded[dir]) {
            delete state.files.expanded[dir];
            renderFileTree();
          } else {
            state.files.expanded[dir] = true;
            loadTreeDir(dir);
          }
          return;
        }
        var fp = t.getAttribute('data-tree-file');
        if (fp) {
          state.files.openedFrom = 'tree';
          openWorkspaceFile(fp);
          return;
        }
      }
      t = t.parentNode;
    }
  });

  function handleFilePreviewBack(fromPopstate) {
    if (state.files.dirty && !confirm('有未保存修改，确定放弃并返回？')) {
      if (fromPopstate) {
        pushOverlayHistory(state.files.openedFrom === 'chat' ? 'file-from-chat' : 'file-view');
      }
      return;
    }
    state.files.dirty = false;
    state.files.editMode = false;
    if (state.files.openedFrom === 'chat') {
      showFileTreeView();
      openFilesModal(false, fromPopstate);
    } else {
      showFileTreeView();
      if (!fromPopstate) popOverlayHistory('file-view');
    }
  }

  document.getElementById('btnFileBack').addEventListener('click', function(){
    handleFilePreviewBack(false);
  });
  var elBtnFileShowTree = document.getElementById('btnFileShowTree');
  if (elBtnFileShowTree) {
    elBtnFileShowTree.addEventListener('click', function(){
      if (state.files.dirty && !confirm('有未保存修改，确定放弃并查看目录？')) return;
      state.files.dirty = false;
      state.files.editMode = false;
      state.files.openedFrom = 'tree';
      var chatIdx = overlayHistoryStack.lastIndexOf('file-from-chat');
      if (chatIdx >= 0) overlayHistoryStack[chatIdx] = 'files';
      showFileTreeView();
      if (!state.files.cache['']) loadTreeDir('');
    });
  }
  window.addEventListener('popstate', function(){
    if (ignoreOverlayPopCount > 0) {
      ignoreOverlayPopCount -= 1;
      return;
    }
    if (overlayHistoryStack.length) overlayHistoryStack.pop();
    if (lightboxState.open) {
      closeImgLightbox(true);
      return;
    }
    if (elFileEditorView && elFileEditorView.className.indexOf('open') >= 0) {
      handleFilePreviewBack(true);
      return;
    }
    if (elFilesMask && elFilesMask.className.indexOf('open') >= 0 && window.innerWidth < 1200) {
      openFilesModal(false, true);
    }
  });
  document.getElementById('btnFileRef').addEventListener('click', function(){
    setFileMorePopOpen(false);
    if (!state.files.currentFile) return;
    var ref = state.files.currentFile.relPath;
    var cur = elInput.value;
    elInput.value = (cur ? (cur + ' ') : '') + '`' + ref + '` ';
    autoResize();
    elInput.focus();
    if (window.innerWidth < 1200) openFilesModal(false);
    showToast('已引用路径到输入框');
  });
  if (elBtnFileMore) {
    elBtnFileMore.addEventListener('click', function(e){
      e.stopPropagation();
      var isOpen = elFileMorePop && elFileMorePop.className.indexOf('open') >= 0;
      setFileMorePopOpen(!isOpen);
    });
  }
  if (elBtnCloseFilesReading) {
    elBtnCloseFilesReading.addEventListener('click', function(){
      setFileMorePopOpen(false);
      openFilesModal(false);
    });
  }
  elBtnFileEditToggle.addEventListener('click', function(){
    if (!state.files.currentFile || !state.files.currentFile.editable) return;
    if (state.files.editMode && state.files.dirty && !confirm('切回只读将放弃未保存改动，继续？')) return;
    if (!state.files.editMode) saveFileScrollPos(state.files.currentFile, true);
    state.files.editingParaIdx = -1;
    state.files.diffMode = false;
    state.files.editMode = !state.files.editMode;
    if (!state.files.editMode) state.files.dirty = false;
    renderCurrentFile();
  });
  elBtnFileMdToggle.addEventListener('click', function(){
    var f = state.files.currentFile;
    if (!f) return;
    saveFileScrollPos(f, true);
    state.files.highlightLine = 0;
    state.files.editingParaIdx = -1;
    if (f.isMarkdown) {
      state.files.mdPreview = !state.files.mdPreview;
    } else if (isCsvTableFile(f)) {
      state.files.csvTableMode = !state.files.csvTableMode;
    } else if (isProseTextFile(f)) {
      state.files.readerMode = !state.files.readerMode;
    }
    renderCurrentFile();
  });
  if (elBtnFileSearch) {
    elBtnFileSearch.addEventListener('click', function(){
      openFileSearch(!state.files.searchOpen);
    });
  }
  if (elBtnFileFontDec) {
    elBtnFileFontDec.addEventListener('click', function(){
      applyReaderFontSize(state.files.readerFontSize - 1, true);
      showToast('阅读字号 ' + state.files.readerFontSize + 'px', 1200);
    });
  }
  if (elBtnFileFontInc) {
    elBtnFileFontInc.addEventListener('click', function(){
      applyReaderFontSize(state.files.readerFontSize + 1, true);
      showToast('阅读字号 ' + state.files.readerFontSize + 'px', 1200);
    });
  }
  if (elFileBody) {
    elFileBody.addEventListener('scroll', function() {
      updateActiveFileTick();
      saveFileScrollPos(state.files.currentFile, false);
    });
    elFileBody.addEventListener('click', function(e) {
      var t = e.target;
      while (t && t !== elFileBody) {
        if (t.getAttribute) {
          var diffAct = t.getAttribute('data-preview-diff-act');
          if (diffAct === 'orig') {
            e.stopPropagation();
            toggleCurrentFileDiff(false);
            return;
          }
          if (diffAct === 'all') {
            e.stopPropagation();
            showFileTreeView();
            switchFilesTab('git');
            return;
          }
          var editIdx = t.getAttribute('data-para-edit');
          if (editIdx !== null) {
            e.stopPropagation();
            openInlineParaEdit(parseInt(editIdx, 10));
            return;
          }
          var cancelIdx = t.getAttribute('data-para-cancel');
          if (cancelIdx !== null) {
            e.stopPropagation();
            cancelInlineParaEdit();
            return;
          }
          var saveIdx = t.getAttribute('data-para-save');
          if (saveIdx !== null) {
            e.stopPropagation();
            var ta = document.getElementById('activeParaTextarea');
            saveInlineParaEdit(parseInt(saveIdx, 10), ta ? ta.value : '', false);
            return;
          }
          var quoteIdx = t.getAttribute('data-para-quote');
          if (quoteIdx !== null) {
            e.stopPropagation();
            quoteParagraphToAgent(parseInt(quoteIdx, 10));
            return;
          }
          if (t.className && typeof t.className === 'string' && t.className.indexOf('para-inline-box') >= 0) {
            return;
          }
          var pAttr = t.getAttribute('data-para-idx');
          if (pAttr !== null) {
            if (state.files.editingParaIdx >= 0) return;
            try {
              var sel = window.getSelection ? String(window.getSelection() || '') : '';
              if (sel && sel.trim().length > 0) return;
            } catch (ex) {}
            var pIdx = parseInt(pAttr, 10);
            state.files.selectedParaIdx = (state.files.selectedParaIdx === pIdx) ? -1 : pIdx;
            var allP = elFileBody.querySelectorAll('.reader-para');
            for (var pi = 0; pi < allP.length; pi++) {
              var curIdx = parseInt(allP[pi].getAttribute('data-para-idx'), 10);
              var isSel = curIdx === state.files.selectedParaIdx;
              var baseCls = allP[pi].className.replace(/\s*selected\b/g, '');
              allP[pi].className = isSel ? (baseCls + ' selected') : baseCls;
            }
            return;
          }
        }
        t = t.parentNode;
      }
    });
  }
  if (elFileRail) {
    elFileRail.addEventListener('mousemove', function(e) {
      if (state.files.railTouchActive) return;
      var t = e.target;
      var idx = -1;
      while (t && t !== elFileRail) {
        if (t.getAttribute && t.getAttribute('data-file-tick') !== null) {
          idx = parseInt(t.getAttribute('data-file-tick'), 10);
          break;
        }
        t = t.parentNode;
      }
      if (idx < 0 || isNaN(idx)) idx = resolveFileTickFromClientY(e.clientY);
      if (idx >= 0) showFilePreview(idx, false);
    });
    elFileRail.addEventListener('mouseleave', function() {
      if (!state.files.railTouchActive) hideFilePreview();
    });
    elFileRail.addEventListener('click', function(e) {
      var t = e.target;
      var idx = -1;
      while (t && t !== elFileRail) {
        if (t.getAttribute && t.getAttribute('data-file-tick') !== null) {
          idx = parseInt(t.getAttribute('data-file-tick'), 10);
          break;
        }
        t = t.parentNode;
      }
      if (idx < 0 || isNaN(idx)) idx = resolveFileTickFromClientY(e.clientY);
      if (idx >= 0) jumpToFileTick(idx);
    });
    elFileRail.addEventListener('touchstart', function(e) {
      if (!e.touches || !e.touches.length) return;
      e.preventDefault();
      state.files.railTouchActive = true;
      var idx = resolveFileTickFromClientY(e.touches[0].clientY);
      if (idx >= 0) showFilePreview(idx, true);
    }, { passive: false });
    elFileRail.addEventListener('touchmove', function(e) {
      if (!state.files.railTouchActive || !e.touches || !e.touches.length) return;
      e.preventDefault();
      var idx = resolveFileTickFromClientY(e.touches[0].clientY);
      if (idx >= 0) showFilePreview(idx, true);
    }, { passive: false });
    elFileRail.addEventListener('touchend', function() {
      if (!state.files.railTouchActive) return;
      state.files.railTouchActive = false;
      var targetIdx = state.files.railHoverIdx;
      hideFilePreview();
      if (targetIdx >= 0) jumpToFileTick(targetIdx);
    });
    elFileRail.addEventListener('touchcancel', function() {
      state.files.railTouchActive = false;
      hideFilePreview();
    });
  }
  elBtnFileSave.addEventListener('click', function(){ saveCurrentFile(false); });
  document.getElementById('btnFileReload').addEventListener('click', function(){
    setFileMorePopOpen(false);
    if (state.files.currentFile) {
      openWorkspaceFile(state.files.currentFile.relPath);
      loadWorkspaceGitChanges(true, true);
    }
  });
  document.getElementById('btnFileRename').addEventListener('click', function(){
    setFileMorePopOpen(false);
    if (state.files.currentFile) doRenamePath(state.files.currentFile.relPath);
  });
  document.getElementById('btnFileTrash').addEventListener('click', function(){
    setFileMorePopOpen(false);
    if (state.files.currentFile) doTrashPath(state.files.currentFile.relPath);
  });

  elBtnBus.addEventListener('click', function(){
    if (elSettings) elSettings.className = 'settings-bar';
    var isOpen = elBusMask.className.indexOf('open') >= 0;
    openBusModal(!isOpen);
  });
  document.getElementById('btnCloseBus').addEventListener('click', function(){ openBusModal(false); });
  elBusMask.addEventListener('click', function(e){ if (e.target === elBusMask && window.innerWidth < 1200) openBusModal(false); });
  document.getElementById('btnRefreshBus').addEventListener('click', function(){ loadBusTickets(); showToast('已刷新工单'); });
  document.getElementById('btnToggleNewTicket').addEventListener('click', function(){
    var open = elBusForm.className.indexOf('open') < 0;
    elBusForm.className = open ? 'bus-form open' : 'bus-form';
  });
  document.getElementById('btnCancelNewTicket').addEventListener('click', function(){ elBusForm.className = 'bus-form'; });
  document.getElementById('btnCreateTicket').addEventListener('click', function(){
    var title = elBusTitle.value.trim();
    if (!title) { showToast('请填写工单标题'); return; }
    var fromRole = state.activeSession && state.activeSession.projectId ? state.activeSession.projectId : 'Human';
    api('POST', '/ag/api/bus/tickets', {
      from: fromRole,
      to: elBusTo.value,
      priority: elBusPriority.value,
      title: title,
      detail: elBusDetail.value.trim() || title
    }).then(function(d){
      elBusTitle.value = '';
      elBusDetail.value = '';
      elBusForm.className = 'bus-form';
      showToast('已投递工单 ' + d.ticket.id);
      loadBusTickets();
    }).catch(function(err){ showToast('投递失败：' + err.message, 3500); });
  });
  elBusTabs.addEventListener('click', function(e){
    var f = e.target && e.target.getAttribute && e.target.getAttribute('data-bus-filter');
    if (!f) return;
    state.busFilter = f;
    var btns = elBusTabs.querySelectorAll('.bus-tab');
    for (var i = 0; i < btns.length; i++) {
      btns[i].className = btns[i].getAttribute('data-bus-filter') === f ? 'bus-tab active' : 'bus-tab';
    }
    renderBusTickets();
  });
  elBusTicketList.addEventListener('click', function(e){
    var t = e.target;
    while (t && t !== elBusTicketList) {
      if (t.getAttribute) {
        var dispId = t.getAttribute('data-bus-dispatch');
        if (dispId) {
          showToast('正在派发工单 ' + dispId + '...', 2500);
          api('POST', '/ag/api/bus/tickets/' + encodeURIComponent(dispId) + '/dispatch', {}).then(function(d){
            loadBusTickets();
            if (d.targetSessionId) {
              if (window.innerWidth < 1200) openBusModal(false);
              connectSession(d.targetSessionId);
              refreshLists();
              showToast('已派发并唤醒 ' + (d.targetSession ? d.targetSession.projectName : '目标会话') + (d.engine === 'dsh' ? ' (DSH)' : '') + ' 开工', 3200);
              return;
            }
            if (d.platform === 'dsh') {
              if (d.dispatchPrompt) copyText(d.dispatchPrompt, 'DSH 工单已标记派发并复制指令，请切到 DSH (/) 粘贴执行');
              return;
            }
          }).catch(function(err){ showToast('派发失败：' + err.message, 4000); });
          return;
        }
        var rejId = t.getAttribute('data-bus-reject');
        if (rejId) {
          api('POST', '/ag/api/bus/tickets/' + encodeURIComponent(rejId) + '/status', { status: 'REJECTED', reply: '人类暂缓处理' }).then(function(){
            showToast('已暂缓工单 ' + rejId);
            loadBusTickets();
          }).catch(function(err){ showToast(err.message); });
          return;
        }
        var doneId = t.getAttribute('data-bus-done');
        if (doneId) {
          api('POST', '/ag/api/bus/tickets/' + encodeURIComponent(doneId) + '/status', { status: 'DONE', reply: '人类确认完成' }).then(function(){
            showToast('已标记完成 ' + doneId);
            loadBusTickets();
          }).catch(function(err){ showToast(err.message); });
          return;
        }
      }
      t = t.parentNode;
    }
  });

  elBtnHandoff.addEventListener('click', function(){
    if (elSettings) elSettings.className = 'settings-bar';
    var isOpen = elHandoffMask.className.indexOf('open') >= 0;
    openHandoffModal(!isOpen);
  });
  document.getElementById('btnCloseHandoff').addEventListener('click', function(){ openHandoffModal(false); });
  elHandoffMask.addEventListener('click', function(e){ if (e.target === elHandoffMask && window.innerWidth < 1200) openHandoffModal(false); });
  document.getElementById('btnHandoffAgent').addEventListener('click', function(){ runHandoff('agent'); });
  document.getElementById('btnHandoffQuick').addEventListener('click', function(){ runHandoff('quick'); });
  document.getElementById('btnCopyPrompt').addEventListener('click', function(){ copyText(elHandoffPromptInput.value, '已复制桌面端接力口令'); });
  document.getElementById('btnToggleDoc').addEventListener('click', function(){
    var open = elHandoffDocPreview.className.indexOf('open') < 0;
    elHandoffDocPreview.className = open ? 'doc-preview open' : 'doc-preview';
  });

  elChat.addEventListener('scroll', onChatScroll);
  elBtnJumpBottom.addEventListener('click', jumpToLatestTail);
  elChat.addEventListener('click', function(e) {
    var t = e.target;
    if (t && t.className && String(t.className).indexOf('code-copy') >= 0) {
      var wrap = t.parentNode;
      var codeEl = wrap ? wrap.querySelector('code') : null;
      if (codeEl) copyText(codeEl.textContent, '已复制代码块');
      return;
    }
    while (t && t !== elChat) {
      if (t.getAttribute) {
        var planApprove = t.getAttribute('data-plan-approve');
        if (planApprove === '1') {
          e.preventDefault();
          approvePlanAndExecute();
          return;
        }
        var copyMsgId = t.getAttribute('data-copy-msg');
        if (copyMsgId) {
          var cm = findMsg(copyMsgId);
          var copyPayload = cm ? (cm.text || cm.error || '') : '';
          if (copyPayload) copyText(copyPayload, '已复制消息内容');
          return;
        }
        var foldMsgId = t.getAttribute('data-toggle-fold');
        if (foldMsgId) {
          e.preventDefault();
          var fm = findMsg(foldMsgId);
          if (fm) {
            var isLive = fm.status === 'RUNNING' && Boolean(state.activeSession && state.activeSession.status === 'running');
            var fMeta = analyzeMessageFoldMeta(fm, isLive);
            var currentlyFolded = isMessageFolded(foldMsgId, fMeta);
            setMessageFolded(foldMsgId, !currentlyFolded, true);
          }
          return;
        }
        var copyErrId = t.getAttribute('data-copy-tool-err');
        if (copyErrId) {
          e.preventDefault();
          e.stopPropagation();
          var em = findMsg(copyErrId);
          if (em && em.tools && em.tools.length) {
            var errBlocks = [];
            for (var ei = 0; ei < em.tools.length; ei++) {
              var et = em.tools[ei];
              if (et && et.error) {
                errBlocks.push('工具: ' + et.name + '\n参数:\n' + JSON.stringify(et.parameters || {}, null, 2) + '\n错误:\n' + (typeof et.error === 'string' ? et.error : JSON.stringify(et.error, null, 2)));
              }
            }
            if (errBlocks.length) copyText(errBlocks.join('\n\n---\n\n'), '已复制 ' + errBlocks.length + ' 条报错详情');
          }
          return;
        }
        var openFileUrl = t.getAttribute('data-open-file');
        if (openFileUrl) {
          e.preventDefault();
          openFileFromLink(openFileUrl, t.getAttribute('data-open-line'));
          return;
        }
        var winLoad = t.getAttribute('data-win-load');
        if (winLoad === 'up') { slideWindowUp(); return; }
        if (winLoad === 'down') { slideWindowDown(); return; }
        if (t.getAttribute('data-switch-bypass')) {
          elSelMode.value = 'bypass';
          applySettings();
          return;
        }
      }
      t = t.parentNode;
    }
  });

  initChatWidthSetting();
  if (elRngChatWidth) {
    elRngChatWidth.addEventListener('input', function() {
      applyChatWidthPct(elRngChatWidth.value, true);
    });
  }

  elBtnChatSearch.addEventListener('click', function() {
    if (elSettings) elSettings.className = 'settings-bar';
    openChatSearch(!state.search.open);
  });
  elBtnSearchClose.addEventListener('click', function() { openChatSearch(false); });
  elBtnSearchPrev.addEventListener('click', function() {
    if (state.search.matches.length) jumpToSearchMatch(state.search.activeIdx - 1);
  });
  elBtnSearchNext.addEventListener('click', function() {
    if (state.search.matches.length) jumpToSearchMatch(state.search.activeIdx + 1);
  });
  elBtnSearchList.addEventListener('click', function() {
    state.search.listOpen = !state.search.listOpen;
    renderSearchResultsList();
  });
  elChkSearchTools.addEventListener('change', function() {
    if (state.search.query) runChatSearch();
  });
  elChatSearchInput.addEventListener('input', function() {
    if (state.search.timer) clearTimeout(state.search.timer);
    state.search.timer = setTimeout(runChatSearch, 180);
  });
  elChatSearchInput.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') { e.preventDefault(); openChatSearch(false); return; }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!state.search.matches.length) {
        runChatSearch();
      } else {
        jumpToSearchMatch(e.shiftKey ? (state.search.activeIdx - 1) : (state.search.activeIdx + 1));
      }
    }
  });
  elChatSearchResults.addEventListener('click', function(e) {
    var t = e.target;
    while (t && t !== elChatSearchResults) {
      if (t.getAttribute && t.getAttribute('data-hit-idx') !== null) {
        jumpToSearchMatch(parseInt(t.getAttribute('data-hit-idx'), 10));
        return;
      }
      t = t.parentNode;
    }
  });
  document.addEventListener('keydown', function(e) {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && String(e.key || '').toLowerCase() === 'f') {
      e.preventDefault();
      openChatSearch(true);
    }
  });

  document.getElementById('btnRefresh').addEventListener('click', function(){ refreshLists(); showToast('已刷新'); });
  document.getElementById('btnSettings').addEventListener('click', function(){
    var open = elSettings.className.indexOf('open') < 0;
    elSettings.className = open ? 'settings-bar open' : 'settings-bar';
  });
  document.getElementById('btnSyncBanner').addEventListener('click', syncActiveDesktop);
  elBtnSyncDesktop.addEventListener('click', syncActiveDesktop);
  document.getElementById('btnRelease').addEventListener('click', function(){
    if (!state.activeId) return;
    api('POST', '/ag/api/sessions/' + encodeURIComponent(state.activeId) + '/release', {}).then(function(){
      showToast('已释放常驻进程（下次发消息会自动恢复）');
    }).catch(function(err){ showToast(err.message); });
  });

  function applySessionSettingsPatch(patch, toastMsg) {
    if (!state.activeId) return Promise.resolve(false);
    var body = {};
    if (patch && typeof patch.model === 'string') body.model = patch.model;
    if (patch && typeof patch.mode === 'string') body.mode = patch.mode;
    if (patch && typeof patch.effort === 'string') body.effort = patch.effort;
    return api('POST', '/ag/api/sessions/' + encodeURIComponent(state.activeId) + '/settings', body).then(function(d) {
      if (d && d.session && state.activeSession) {
        if (typeof d.session.model === 'string') state.activeSession.model = d.session.model;
        if (typeof d.session.mode === 'string') state.activeSession.mode = d.session.mode;
        if (typeof d.session.effort === 'string') state.activeSession.effort = d.session.effort;
        elSelModel.value = state.activeSession.model || '';
        elSelMode.value = state.activeSession.mode || 'bypass';
        updateHeader();
        updateComposerMetaBar();
        syncActiveSessionIntoList();
      }
      if (toastMsg) showToast(toastMsg);
      return true;
    }).catch(function(err) {
      showToast(err && err.message ? err.message : '更新配置失败', 3200);
      return false;
    });
  }

  function approvePlanAndExecute() {
    if (!state.activeId) return;
    if (state.activeSession && state.activeSession.status === 'running') {
      showToast('当前回合正在执行中，请稍候');
      return;
    }
    applySessionSettingsPatch({ mode: 'bypass' }, '已切回 ⚡ 执行模式，开始按计划执行').then(function(ok) {
      if (!ok) return;
      elInput.value = '批准以上计划，请按计划开始执行。';
      autoResize();
      updateComposerButtons();
      sendCurrent();
    });
  }

  function applySettings() {
    if (!state.activeId) return;
    applySessionSettingsPatch({
      model: elSelModel.value,
      mode: elSelMode.value
    }, '已更新配置（下次发消息生效）');
  }
  elSelModel.addEventListener('change', applySettings);
  elSelMode.addEventListener('change', applySettings);

  elBtnSend.addEventListener('click', sendCurrent);
  if (elBtnStopTurn) elBtnStopTurn.addEventListener('click', stopCurrentTurn);
  if (elPendingQueueBar) {
    elPendingQueueBar.addEventListener('click', function(e) {
      var t = e.target;
      while (t && t !== elPendingQueueBar) {
        if (t.getAttribute) {
          var editId = t.getAttribute('data-pq-edit');
          if (editId) { startEditQueuedItem(editId); return; }
          var saveId = t.getAttribute('data-pq-save');
          if (saveId) { saveEditQueuedItem(saveId); return; }
          var cancelId = t.getAttribute('data-pq-cancel');
          if (cancelId) { cancelEditQueuedItem(cancelId); return; }
          var intId = t.getAttribute('data-pq-interrupt');
          if (intId) { interruptQueuedItem(intId); return; }
          var delId = t.getAttribute('data-pq-del');
          if (delId) { deleteQueuedItem(delId); return; }
          var togId = t.getAttribute('data-pq-toggle');
          if (togId) {
            state.queueExpanded[togId] = !state.queueExpanded[togId];
            renderPendingQueue(true);
            return;
          }
        }
        t = t.parentNode;
      }
    });
    elPendingQueueBar.addEventListener('keydown', function(e) {
      var t = e.target;
      if (!t || !t.getAttribute) return;
      var qid = t.getAttribute('data-pq-edit-ta');
      if (!qid) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelEditQueuedItem(qid);
      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        saveEditQueuedItem(qid);
      }
    });
  }
  if (elBtnUploadImg && elFileImgInput) {
    elBtnUploadImg.addEventListener('click', function() { elFileImgInput.click(); });
    elFileImgInput.addEventListener('change', function() {
      var files = elFileImgInput.files || [];
      for (var i = 0; i < files.length; i++) uploadImageFile(files[i]);
      elFileImgInput.value = '';
    });
  }
  if (elComposerAttachBar) {
    elComposerAttachBar.addEventListener('click', function(e) {
      var t = e.target;
      if (t && t.getAttribute && t.getAttribute('data-rm-attach') !== null) {
        var idx = parseInt(t.getAttribute('data-rm-attach'), 10);
        if (!isNaN(idx) && idx >= 0 && idx < state.attachments.length) {
          state.attachments.splice(idx, 1);
          renderAttachmentsBar();
          updateComposerButtons();
        }
      }
    });
  }
  elInput.addEventListener('paste', function(e) {
    var items = e.clipboardData && e.clipboardData.items ? e.clipboardData.items : [];
    for (var i = 0; i < items.length; i++) {
      if (items[i] && items[i].type && items[i].type.indexOf('image/') === 0) {
        var file = items[i].getAsFile ? items[i].getAsFile() : null;
        if (file) {
          e.preventDefault();
          uploadImageFile(file);
        }
      }
    }
  });
  // ===== 2. 图片全屏灯箱放大与拖拽平移预览 =====
  var lightboxState = {
    open: false,
    scale: 1,
    tx: 0,
    ty: 0,
    src: '',
    dragging: false,
    moved: false,
    startX: 0,
    startY: 0,
    startTx: 0,
    startTy: 0,
    pinchDist: 0,
    pinchScale: 1
  };
  var elImgLightboxMask = null;
  var elImgLightboxStage = null;
  var elImgLightboxImg = null;
  var elImgLightboxTitle = null;
  var elImgLightboxPct = null;

  function clampLightboxPan(tx, ty, scale) {
    if (scale <= 1.01) return { tx: 0, ty: 0 };
    var stageW = elImgLightboxStage ? elImgLightboxStage.clientWidth : window.innerWidth;
    var stageH = elImgLightboxStage ? elImgLightboxStage.clientHeight : window.innerHeight;
    var imgW = elImgLightboxImg ? (elImgLightboxImg.offsetWidth || stageW * 0.8) : stageW * 0.8;
    var imgH = elImgLightboxImg ? (elImgLightboxImg.offsetHeight || stageH * 0.8) : stageH * 0.8;
    var maxX = Math.max(80, Math.round((imgW * scale - stageW) / 2 + 80));
    var maxY = Math.max(80, Math.round((imgH * scale - stageH) / 2 + 80));
    return {
      tx: Math.max(-maxX, Math.min(maxX, tx)),
      ty: Math.max(-maxY, Math.min(maxY, ty))
    };
  }

  function applyLightboxTransform() {
    var s = lightboxState.scale;
    var clamped = clampLightboxPan(lightboxState.tx, lightboxState.ty, s);
    lightboxState.tx = clamped.tx;
    lightboxState.ty = clamped.ty;
    if (elImgLightboxImg) {
      var cls = 'img-lightbox-img';
      if (s > 1.01) cls += ' zoomed';
      if (lightboxState.dragging) cls += ' dragging';
      elImgLightboxImg.className = cls;
      if (Math.abs(s - 1) < 0.01 && Math.abs(lightboxState.tx) < 0.5 && Math.abs(lightboxState.ty) < 0.5) {
        elImgLightboxImg.style.transform = '';
      } else {
        elImgLightboxImg.style.transform = 'translate3d(' + Math.round(lightboxState.tx) + 'px,' + Math.round(lightboxState.ty) + 'px,0) scale(' + s + ')';
      }
    }
    if (elImgLightboxPct) elImgLightboxPct.textContent = Math.round(s * 100) + '%';
  }

  function ensureImgLightbox() {
    if (elImgLightboxMask) return;
    var mask = document.createElement('div');
    mask.className = 'img-lightbox-mask';
    mask.id = 'imgLightboxMask';
    mask.innerHTML =
      '<div class="img-lightbox-bar">' +
        '<button class="btn sm back-btn" id="btnLbBack" type="button" title="返回">← 返回</button>' +
        '<span class="img-lightbox-title" id="imgLightboxTitle">图片预览</span>' +
        '<span class="img-lightbox-acts">' +
          '<button class="btn sm" id="btnLbZoomOut" type="button" title="缩小">−</button>' +
          '<button class="btn sm" id="imgLightboxPct" type="button" title="点击复位 100%" style="min-width:44px;color:#93c5fd;font-family:ui-monospace,Menlo,monospace">100%</button>' +
          '<button class="btn sm" id="btnLbZoomIn" type="button" title="放大">+</button>' +
          '<button class="btn sm" id="btnLbOpenRaw" type="button" title="新窗口打开原图">原图</button>' +
          '<button class="btn sm" id="btnLbClose" type="button" title="关闭">✕</button>' +
        '</span>' +
      '</div>' +
      '<div class="img-lightbox-stage" id="imgLightboxStage"><img class="img-lightbox-img" id="imgLightboxImg" draggable="false" alt=""></div>';
    document.body.appendChild(mask);
    elImgLightboxMask = mask;
    elImgLightboxStage = document.getElementById('imgLightboxStage');
    elImgLightboxImg = document.getElementById('imgLightboxImg');
    elImgLightboxTitle = document.getElementById('imgLightboxTitle');
    elImgLightboxPct = document.getElementById('imgLightboxPct');
    document.getElementById('btnLbBack').addEventListener('click', function() { closeImgLightbox(false); });
    document.getElementById('btnLbClose').addEventListener('click', function() { closeImgLightbox(false); });
    document.getElementById('btnLbZoomOut').addEventListener('click', function() { setLightboxScale(lightboxState.scale - 0.25); });
    document.getElementById('btnLbZoomIn').addEventListener('click', function() { setLightboxScale(lightboxState.scale + 0.25); });
    elImgLightboxPct.addEventListener('click', function() {
      lightboxState.tx = 0;
      lightboxState.ty = 0;
      setLightboxScale(1);
    });
    document.getElementById('btnLbOpenRaw').addEventListener('click', function() {
      if (lightboxState.src) window.open(lightboxState.src, '_blank', 'noopener');
    });

    // PC 滚轮缩放
    elImgLightboxStage.addEventListener('wheel', function(ev) {
      if (!lightboxState.open) return;
      ev.preventDefault();
      var step = ev.deltaY < 0 ? 0.25 : -0.25;
      setLightboxScale(lightboxState.scale + step);
    }, { passive: false });

    // PC 鼠标拖拽平移
    elImgLightboxStage.addEventListener('mousedown', function(ev) {
      if (ev.button !== 0) return;
      if (ev.target !== elImgLightboxImg && ev.target !== elImgLightboxStage) return;
      if (lightboxState.scale <= 1.01) return;
      ev.preventDefault();
      lightboxState.dragging = true;
      lightboxState.moved = false;
      lightboxState.startX = ev.clientX;
      lightboxState.startY = ev.clientY;
      lightboxState.startTx = lightboxState.tx;
      lightboxState.startTy = lightboxState.ty;
      applyLightboxTransform();
    });
    window.addEventListener('mousemove', function(ev) {
      if (!lightboxState.open || !lightboxState.dragging) return;
      var dx = ev.clientX - lightboxState.startX;
      var dy = ev.clientY - lightboxState.startY;
      if (Math.abs(dx) > 5 || Math.abs(dy) > 5) lightboxState.moved = true;
      lightboxState.tx = lightboxState.startTx + dx;
      lightboxState.ty = lightboxState.startTy + dy;
      applyLightboxTransform();
    });
    window.addEventListener('mouseup', function() {
      if (!lightboxState.dragging) return;
      lightboxState.dragging = false;
      applyLightboxTransform();
    });

    // 移动端单指拖拽平移 + 双指捏合缩放
    elImgLightboxStage.addEventListener('touchstart', function(ev) {
      if (!lightboxState.open) return;
      var touches = ev.touches;
      if (touches.length === 2) {
        var dx2 = touches[0].clientX - touches[1].clientX;
        var dy2 = touches[0].clientY - touches[1].clientY;
        lightboxState.pinchDist = Math.sqrt(dx2 * dx2 + dy2 * dy2) || 1;
        lightboxState.pinchScale = lightboxState.scale;
        lightboxState.dragging = true;
        lightboxState.moved = true;
      } else if (touches.length === 1 && lightboxState.scale > 1.01) {
        lightboxState.pinchDist = 0;
        lightboxState.dragging = true;
        lightboxState.moved = false;
        lightboxState.startX = touches[0].clientX;
        lightboxState.startY = touches[0].clientY;
        lightboxState.startTx = lightboxState.tx;
        lightboxState.startTy = lightboxState.ty;
        applyLightboxTransform();
      }
    }, { passive: true });
    elImgLightboxStage.addEventListener('touchmove', function(ev) {
      if (!lightboxState.open || !lightboxState.dragging) return;
      var touches = ev.touches;
      if (touches.length === 2 && lightboxState.pinchDist > 0) {
        ev.preventDefault();
        var dx2 = touches[0].clientX - touches[1].clientX;
        var dy2 = touches[0].clientY - touches[1].clientY;
        var curDist = Math.sqrt(dx2 * dx2 + dy2 * dy2) || lightboxState.pinchDist;
        var nextS = Math.max(0.5, Math.min(4, lightboxState.pinchScale * (curDist / lightboxState.pinchDist)));
        lightboxState.scale = Math.round(nextS * 20) / 20;
        applyLightboxTransform();
      } else if (touches.length === 1 && lightboxState.pinchDist === 0) {
        ev.preventDefault();
        var dx = touches[0].clientX - lightboxState.startX;
        var dy = touches[0].clientY - lightboxState.startY;
        if (Math.abs(dx) > 5 || Math.abs(dy) > 5) lightboxState.moved = true;
        lightboxState.tx = lightboxState.startTx + dx;
        lightboxState.ty = lightboxState.startTy + dy;
        applyLightboxTransform();
      }
    }, { passive: false });
    elImgLightboxStage.addEventListener('touchend', function(ev) {
      if (!lightboxState.dragging) return;
      if (!ev.touches || ev.touches.length === 0) {
        lightboxState.dragging = false;
        lightboxState.pinchDist = 0;
        applyLightboxTransform();
      }
    });

    elImgLightboxStage.addEventListener('click', function(ev) {
      if (lightboxState.moved) { lightboxState.moved = false; return; }
      if (ev.target === this) closeImgLightbox(false);
    });
    elImgLightboxImg.addEventListener('click', function(ev) {
      ev.stopPropagation();
      if (lightboxState.moved) { lightboxState.moved = false; return; }
      if (lightboxState.scale > 1.05) {
        lightboxState.tx = 0;
        lightboxState.ty = 0;
        setLightboxScale(1);
      } else {
        setLightboxScale(2);
      }
    });
  }

  function setLightboxScale(nextScale) {
    var s = Math.max(0.5, Math.min(4, Math.round(Number(nextScale || 1) * 4) / 4));
    lightboxState.scale = s;
    if (s <= 1.01) {
      lightboxState.tx = 0;
      lightboxState.ty = 0;
    }
    applyLightboxTransform();
  }

  function openImgLightbox(src, alt) {
    if (!src) return;
    ensureImgLightbox();
    var wasOpen = lightboxState.open;
    lightboxState.open = true;
    lightboxState.src = src;
    lightboxState.tx = 0;
    lightboxState.ty = 0;
    lightboxState.dragging = false;
    lightboxState.moved = false;
    if (elImgLightboxImg) {
      elImgLightboxImg.src = src;
      elImgLightboxImg.alt = alt || '';
    }
    if (elImgLightboxTitle) elImgLightboxTitle.textContent = alt || '图片预览（点击 1×/2× 缩放 · 放大后拖拽平移）';
    setLightboxScale(1);
    if (elImgLightboxMask) elImgLightboxMask.className = 'img-lightbox-mask open';
    if (!wasOpen) pushOverlayHistory('lightbox');
  }

  function closeImgLightbox(fromPopstate) {
    var wasOpen = lightboxState.open;
    lightboxState.open = false;
    lightboxState.dragging = false;
    lightboxState.moved = false;
    if (elImgLightboxMask) elImgLightboxMask.className = 'img-lightbox-mask';
    if (wasOpen && !fromPopstate) popOverlayHistory('lightbox');
  }

  if (elChatStream) {
    elChatStream.addEventListener('click', function(e) {
      var t = e.target;
      if (t && t.tagName === 'IMG' && t.src) {
        openImgLightbox(t.src, t.alt || '');
        return;
      }
      while (t && t !== elChatStream) {
        if (t.getAttribute && t.getAttribute('data-toggle-steps') === '1') {
          var card = t.parentNode;
          if (card && card.className) {
            card.className = card.className.indexOf(' open') >= 0
              ? card.className.replace(/\s*\bopen\b/g, '')
              : (card.className + ' open');
          }
          return;
        }
        t = t.parentNode;
      }
    });
  }
  if (elFileBody) {
    // 内联大图预览超出视口时支持直接按住拖拽滚动（无需拉细滚动条）
    var fileImgDrag = { active: false, moved: false, startX: 0, startY: 0, startLeft: 0, startTop: 0 };
    elFileBody.addEventListener('mousedown', function(e) {
      if (e.button !== 0) return;
      if (!e.target || e.target.tagName !== 'IMG') return;
      var canScroll = (elFileBody.scrollHeight > elFileBody.clientHeight + 2) || (elFileBody.scrollWidth > elFileBody.clientWidth + 2);
      if (!canScroll) return;
      e.preventDefault();
      fileImgDrag.active = true;
      fileImgDrag.moved = false;
      fileImgDrag.startX = e.clientX;
      fileImgDrag.startY = e.clientY;
      fileImgDrag.startLeft = elFileBody.scrollLeft;
      fileImgDrag.startTop = elFileBody.scrollTop;
      if (elFileBody.className.indexOf('img-pan-dragging') < 0) elFileBody.className += ' img-pan-dragging';
    });
    window.addEventListener('mousemove', function(e) {
      if (!fileImgDrag.active) return;
      var dx = e.clientX - fileImgDrag.startX;
      var dy = e.clientY - fileImgDrag.startY;
      if (Math.abs(dx) > 5 || Math.abs(dy) > 5) fileImgDrag.moved = true;
      elFileBody.scrollLeft = fileImgDrag.startLeft - dx;
      elFileBody.scrollTop = fileImgDrag.startTop - dy;
    });
    window.addEventListener('mouseup', function() {
      if (!fileImgDrag.active) return;
      fileImgDrag.active = false;
      elFileBody.className = elFileBody.className.replace(/\s*\bimg-pan-dragging\b/g, '');
    });

    elFileBody.addEventListener('click', function(e) {
      var t = e.target;
      if (t && t.tagName === 'IMG' && t.src) {
        if (fileImgDrag.moved) { fileImgDrag.moved = false; return; }
        openImgLightbox(t.src, t.alt || '');
        return;
      }
      while (t && t !== elFileBody) {
        if (t.getAttribute) {
          var rateVal = t.getAttribute('data-media-rate');
          if (rateVal) {
            var mediaEl = document.getElementById('activePreviewMedia');
            if (mediaEl) {
              mediaEl.playbackRate = Number(rateVal) || 1;
              var btns = elFileBody.querySelectorAll('[data-media-rate]');
              for (var bi = 0; bi < btns.length; bi++) {
                btns[bi].className = btns[bi] === t ? 'file-speed-btn active' : 'file-speed-btn';
              }
              showToast('倍速 ' + rateVal + '×', 1200);
            }
            return;
          }
          if (t.getAttribute('data-media-loop') === '1') {
            var loopEl = document.getElementById('activePreviewMedia');
            if (loopEl) {
              loopEl.loop = !loopEl.loop;
              t.textContent = loopEl.loop ? '循环:开' : '循环:关';
              t.className = loopEl.loop ? 'file-speed-btn active' : 'file-speed-btn';
            }
            return;
          }
        }
        t = t.parentNode;
      }
    });
  }

  // ===== 3. Slash 与常用审阅快捷指令面板 =====
  var SLASH_PRESETS = [
    { group: 'Slash 指令', cmd: '/compact', desc: '压缩上下文，释放对话窗口', insert: '/compact' },
    { group: 'Slash 指令', cmd: '/plan', desc: '先出分步规划再动手执行', insert: '/plan ' },
    { group: 'Slash 指令', cmd: '/grill-me', desc: '交互式追问对齐关键设计决策', insert: '/grill-me ' },
    { group: 'Slash 指令', cmd: '/goal', desc: '设定长程目标持续推进至达标', insert: '/goal ' },
    { group: 'Slash 指令', cmd: '/boost', desc: '深度思考与多视角严格验证', insert: '/boost ' },
    { group: '常用审阅短语', cmd: '批准执行', desc: '批准执行，请按计划继续。', insert: '批准执行，请按计划继续。' },
    { group: '常用审阅短语', cmd: '先给方案', desc: '先给方案与改动范围，暂不动代码。', insert: '先给出方案与改动范围，暂不要改代码，等我确认后再动手。' },
    { group: '常用审阅短语', cmd: '自检单测', desc: '跑完单测与边界自检后再汇报。', insert: '请跑完相关单测、检查边界条件与报错后再汇报结果。' },
    { group: '常用审阅短语', cmd: '查 Git', desc: '检查当前工作区 git 状态与改动。', insert: '请只读检查当前工作区 git status 与未提交改动并简要汇报。' },
    { group: '常用审阅短语', cmd: '同步记忆', desc: '将当前结论写入项目记忆文档。', insert: '请把本轮关键决策、当前进度与待办同步更新到记忆文档。' }
  ];
  var slashState = { open: false, items: [], activeIdx: 0 };
  var elSlashPop = null;

  function ensureSlashPalette() {
    if (!elSlashPop) {
      var cw = document.querySelector('.composer-wrap');
      if (!cw) return;
      var pop = document.createElement('div');
      pop.className = 'slash-pop';
      pop.id = 'slashPop';
      cw.appendChild(pop);
      elSlashPop = pop;
      pop.addEventListener('click', function(e) {
        var t = e.target;
        while (t && t !== pop) {
          var idxAttr = t.getAttribute && t.getAttribute('data-slash-idx');
          if (idxAttr !== null) {
            applySlashPreset(parseInt(idxAttr, 10));
            return;
          }
          t = t.parentNode;
        }
      });
    }
  }

  function openSlashPalette(filterText) {
    ensureSlashPalette();
    if (!elSlashPop) return;
    var q = String(filterText || '').trim().toLowerCase();
    var filtered = [];
    for (var i = 0; i < SLASH_PRESETS.length; i++) {
      var it = SLASH_PRESETS[i];
      if (q) {
        var hay = (it.cmd + ' ' + it.desc + ' ' + it.insert).toLowerCase();
        if (hay.indexOf(q) < 0) continue;
      }
      filtered.push(it);
    }
    slashState.items = filtered;
    slashState.activeIdx = 0;
    if (!filtered.length) {
      closeSlashPalette();
      return;
    }
    var html = '';
    var lastGroup = '';
    for (var j = 0; j < filtered.length; j++) {
      var p = filtered[j];
      if (p.group !== lastGroup) {
        html += '<div class="slash-sec">' + escHtml(p.group) + '</div>';
        lastGroup = p.group;
      }
      var isCmd = p.cmd.indexOf('/') === 0;
      html += '<button class="slash-item' + (j === 0 ? ' active' : '') + '" type="button" data-slash-idx="' + j + '">' +
        (isCmd
          ? ('<span class="slash-cmd">' + escHtml(p.cmd) + '</span><span class="slash-desc">' + escHtml(p.desc) + '</span>')
          : ('<span class="slash-phrase">💬 ' + escHtml(p.desc) + '</span>')) +
      '</button>';
    }
    elSlashPop.innerHTML = html;
    elSlashPop.className = 'slash-pop open';
    slashState.open = true;
  }

  function closeSlashPalette() {
    slashState.open = false;
    if (elSlashPop) elSlashPop.className = 'slash-pop';
  }

  function moveSlashSelection(delta) {
    if (!slashState.open || !slashState.items.length || !elSlashPop) return;
    var n = slashState.items.length;
    slashState.activeIdx = ((slashState.activeIdx + delta) % n + n) % n;
    var btns = elSlashPop.querySelectorAll('.slash-item');
    for (var i = 0; i < btns.length; i++) {
      btns[i].className = i === slashState.activeIdx ? 'slash-item active' : 'slash-item';
    }
  }

  function applySlashPreset(idx) {
    var it = slashState.items[idx];
    if (!it) return;
    elInput.value = it.insert;
    closeSlashPalette();
    autoResize();
    updateComposerButtons();
    saveSessionDraft(state.activeId);
    elInput.focus();
  }

  // ===== 4. 输入框底栏：分组模型+深度+额度联动选单 & @ 工作区文件补全 =====
  var EFFORT_OPTIONS = [
    { id: '', label: '默认' },
    { id: 'low', label: 'Low' },
    { id: 'medium', label: 'Medium' },
    { id: 'high', label: 'High' },
    { id: 'xhigh', label: 'XHigh' }
  ];
  var modelPopState = { open: false };
  var elModelPop = null;

  function formatShortModelLabel(modelId, effort) {
    var id = String(modelId || '').trim();
    var lbl = '';
    if (id && Array.isArray(state.models)) {
      for (var i = 0; i < state.models.length; i++) {
        if (state.models[i] && state.models[i].id === id) {
          lbl = state.models[i].label || id;
          break;
        }
      }
    }
    if (!lbl) lbl = id ? id : '默认模型';
    lbl = lbl.replace(/^Gemini 4\s+/i, '').replace(/^Claude\s+/i, 'Claude ');
    if (effort) lbl += ' · ' + effort;
    return lbl;
  }

  function classifyModelFamily(m) {
    var id = String((m && m.id) || '').toLowerCase();
    var lbl = String((m && m.label) || '').toLowerCase();
    if (id.indexOf('claude') >= 0 || lbl.indexOf('claude') >= 0) return { family: 'Claude 5.5', quotaHint: 'claude' };
    if (id.indexOf('orchestrator') >= 0 || lbl.indexOf('orchestrator') >= 0) return { family: 'Orchestrator', quotaHint: 'gemini' };
    if (id.indexOf('neon') >= 0) return { family: 'Gemini 4 Neon', quotaHint: 'gemini' };
    if (id.indexOf('carbon') >= 0) return { family: 'Gemini 4 Carbon', quotaHint: 'gemini' };
    if (id.indexOf('hydrogen') >= 0) return { family: 'Gemini 4 Hydrogen', quotaHint: 'gemini' };
    return { family: '其他模型', quotaHint: 'gemini' };
  }

  function lookupQuotaBadgeForHint(hint) {
    var d = accountState && accountState.data;
    if (!d || !d.signedIn || !d.usageAvailable) return null;
    if (hint === 'gemini' && d.gemini) {
      var p5 = d.gemini.fiveHour && d.gemini.fiveHour.percent !== null && d.gemini.fiveHour.percent !== undefined ? d.gemini.fiveHour.percent : null;
      var pw = d.gemini.weekly && d.gemini.weekly.percent !== null && d.gemini.weekly.percent !== undefined ? d.gemini.weekly.percent : null;
      if (p5 !== null || pw !== null) {
        var minP = (p5 !== null && pw !== null) ? Math.min(p5, pw) : (p5 !== null ? p5 : pw);
        var txt = (p5 !== null ? ('5h ' + p5 + '%') : '') + (p5 !== null && pw !== null ? ' · ' : '') + (pw !== null ? ('周 ' + pw + '%') : '');
        return { text: txt, lvl: getQuotaLevelClass(minP) };
      }
    }
    var groups = Array.isArray(d.groups) ? d.groups : [];
    for (var i = 0; i < groups.length; i++) {
      var g = groups[i];
      var nm = String((g && g.name) || '').toLowerCase();
      if (hint === 'claude' && nm.indexOf('claude') < 0 && nm.indexOf('anthropic') < 0 && nm.indexOf('gpt') < 0) continue;
      if (hint === 'gemini' && nm.indexOf('gemini') < 0) continue;
      var buckets = Array.isArray(g.buckets) ? g.buckets : [];
      var b5 = null;
      var bw = null;
      for (var j = 0; j < buckets.length; j++) {
        if (buckets[j].window === '5h') b5 = buckets[j].percent;
        else if (buckets[j].window === 'weekly') bw = buckets[j].percent;
      }
      var firstPct = buckets[0] && buckets[0].percent !== null && buckets[0].percent !== undefined ? buckets[0].percent : null;
      var pA = b5 !== null && b5 !== undefined ? b5 : firstPct;
      var pB = bw !== null && bw !== undefined ? bw : null;
      if (pA !== null || pB !== null) {
        var minV = (pA !== null && pB !== null) ? Math.min(pA, pB) : (pA !== null ? pA : pB);
        var labelTxt = (pA !== null ? ('5h ' + pA + '%') : '') + (pA !== null && pB !== null ? ' · ' : '') + (pB !== null ? ('周 ' + pB + '%') : '');
        return { text: labelTxt, lvl: getQuotaLevelClass(minV) };
      }
    }
    return null;
  }

  var DEFAULT_HARNESS_FALLBACK = [
    { id: 'agy', label: 'Antigravity (AGY)', shortLabel: 'AGY', icon: '✦', available: true, detail: 'Antigravity CLI', defaultModel: '', capabilities: { models: true, effort: true, customModel: false } },
    { id: 'dsh', label: 'DeepSeek (DSH)', shortLabel: 'DSH', icon: '🌊', available: true, detail: 'DSH Web 原生 RPC', defaultModel: '', capabilities: { models: true, effort: true, customModel: true } },
    { id: 'codex', label: 'OpenAI Codex', shortLabel: 'Codex', icon: '⚡', available: true, detail: 'OpenAI Codex CLI', defaultModel: '', capabilities: { models: true, effort: true, customModel: true } },
    { id: 'openai-compat', label: 'OpenAI API (直连)', shortLabel: 'API', icon: '🌐', available: false, detail: '免 CLI 直连任意 OpenAI 兼容端点', defaultModel: '', capabilities: { models: true, effort: true, customModel: true } }
  ];
  var harnessPopState = { open: false };
  var elHarnessPop = null;
  var elExpBanner = null;
  var elDshApprovalBar = null;
  var elNewSessMask = null;
  var newSessModalState = { wsId: '', projId: '', wsName: '', engine: 'agy' };

  function getHarnessesList() {
    return (Array.isArray(state.harnesses) && state.harnesses.length) ? state.harnesses : DEFAULT_HARNESS_FALLBACK;
  }

  function getHarnessMeta(engineId) {
    var key = String(engineId || 'agy').toLowerCase();
    var list = getHarnessesList();
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === key) return list[i];
    }
    return { id: key, label: key, shortLabel: key, icon: '🔌', available: true, detail: '', defaultModel: '', capabilities: { models: true, effort: false, customModel: true } };
  }

  function renderExperimentBanner() {
    if (!state.experimentMode) {
      if (elExpBanner) elExpBanner.className = 'exp-banner';
      return;
    }
    if (!elExpBanner) {
      var topbar = document.querySelector('.topbar');
      if (!topbar || !topbar.parentNode) return;
      elExpBanner = document.createElement('div');
      elExpBanner.className = 'exp-banner';
      elExpBanner.id = 'expModeBanner';
      topbar.parentNode.insertBefore(elExpBanner, topbar.nextSibling);
    }
    var lbl = state.experimentLabel || 'Multi-Harness 实验服';
    var defMeta = getHarnessMeta(state.defaultHarness);
    elExpBanner.innerHTML = '<div class="exp-banner-meta"><span class="exp-banner-pill">🧪 实验沙箱</span><span>' + escHtml(lbl) + ' · 独立状态目录，不影响 3200/3080 生产工作室</span></div>' +
      '<span style="font-size:11px;color:#c9b8ff;flex:0 0 auto">默认：' + escHtml(defMeta.icon + ' ' + defMeta.shortLabel) + '</span>';
    elExpBanner.className = 'exp-banner show';
  }

  function renderDshApprovalBar() {
    var s = state.activeSession;
    var wait = (s && s.engine === 'dsh' && s.dshWaitingApproval && s.dshWaitingApproval.active) ? s.dshWaitingApproval : null;
    if (!wait) {
      if (elDshApprovalBar) elDshApprovalBar.className = 'dsh-approval-bar';
      return;
    }
    if (!elDshApprovalBar) {
      var cw = document.querySelector('.composer-wrap');
      if (!cw || !cw.parentNode) return;
      elDshApprovalBar = document.createElement('div');
      elDshApprovalBar.className = 'dsh-approval-bar';
      elDshApprovalBar.id = 'dshApprovalBar';
      cw.insertBefore(elDshApprovalBar, cw.firstChild);
      elDshApprovalBar.addEventListener('click', function(e) {
        var t = e.target;
        while (t && t !== elDshApprovalBar) {
          if (t.id === 'btnDshGrantBypass') {
            if (!state.activeId) return;
            t.disabled = true;
            api('POST', '/ag/api/sessions/' + encodeURIComponent(state.activeId) + '/dsh-permission', { mode: 'bypass' }).then(function(d) {
              if (d && d.session && state.activeSession) {
                state.activeSession.mode = d.session.mode || 'bypass';
              }
              updateHeader();
              showToast('已切为 DSH 全放行（danger-full-access）；若当前仍挂着一次旧审批弹窗，在 DSH 确认后本页会自动续接全部输出', 4200);
            }).catch(function(err) {
              showToast('切换 DSH 权限失败：' + ((err && err.message) || '未知错误'), 3500);
            }).finally(function() {
              t.disabled = false;
            });
            return;
          }
          t = t.parentNode;
        }
      });
    }
    var kinds = (Array.isArray(wait.pendingKinds) && wait.pendingKinds.length) ? wait.pendingKinds.join('/') : 'approval';
    elDshApprovalBar.innerHTML =
      '<div class="dsh-approval-msg"><span>⏳</span><span>DSH 正在等待确认（' + escHtml(kinds) + '）——流监听保持在线，确认后本页将自动续接全部输出</span></div>' +
      '<div class="dsh-approval-acts">' +
        '<button class="btn sm warn" id="btnDshGrantBypass" type="button" title="调用 DSH /permission danger-full-access，后续不再弹窗">⚡ 切为本会话全放行</button>' +
        '<a class="btn sm" href="/" target="_blank" rel="noopener noreferrer">↗ 打开 DSH 确认</a>' +
      '</div>';
    elDshApprovalBar.className = 'dsh-approval-bar show';
  }

  function updateComposerMetaBar() {
    var s = state.activeSession;
    var curEngine = (s && s.engine) ? s.engine : (state.defaultHarness || 'agy');
    var isDsh = curEngine === 'dsh';
    var isCodex = curEngine === 'codex';
    var hMeta = getHarnessMeta(curEngine);
    var curModel = (s && typeof s.model === 'string') ? s.model : (elSelModel ? elSelModel.value : '');
    var curEffort = (s && typeof s.effort === 'string') ? s.effort : '';
    var curMode = (s && typeof s.mode === 'string') ? s.mode : (elSelMode ? elSelMode.value : 'bypass');
    if (elBtnHarnessPicker) {
      elBtnHarnessPicker.textContent = hMeta.icon + ' ' + hMeta.shortLabel + ' ▾';
      elBtnHarnessPicker.className = 'composer-pill harness-pill is-' + hMeta.id;
      elBtnHarnessPicker.title = '当前后端 Harness：' + hMeta.label + '（点击自由切换任意已注册后端）';
    }
    if (elBtnModelPicker) {
      if (isCodex) {
        var codexInfo = state.modelsByEngine.codex || null;
        var codexDef = (codexInfo && codexInfo.defaultModel) ? codexInfo.defaultModel : (hMeta.defaultModel || '');
        var codexLbl = curModel ? curModel : (codexDef ? (codexDef + ' (默认)') : 'Codex 默认');
        elBtnModelPicker.textContent = '⚡ ' + codexLbl + (curEffort ? (' · ' + curEffort) : '') + ' ▾';
        elBtnModelPicker.title = '当前 Codex 模型：' + codexLbl + (curEffort ? (' · 深度 ' + curEffort) : '') + '（点击切换或自定义输入）';
      } else if (isDsh) {
        var dshInfo = state.modelsByEngine.dsh || null;
        var dshDef = (dshInfo && dshInfo.defaultModel) ? dshInfo.defaultModel : (hMeta.defaultModel || '');
        var rawDshM = curModel || dshDef;
        var dshShort = rawDshM ? (rawDshM.indexOf('::') >= 0 ? rawDshM.split('::')[1] : rawDshM) : 'DSH 默认';
        if (dshShort.length > 26) dshShort = dshShort.slice(0, 24) + '…';
        elBtnModelPicker.textContent = '🌊 ' + dshShort + (curEffort ? (' · ' + curEffort) : '') + ' ▾';
        elBtnModelPicker.title = '当前 DSH 模型：' + (rawDshM || 'DSH 默认') + '（点击切换 DSH 模型与思考深度）';
      } else if (curEngine !== 'agy') {
        var engInfo = state.modelsByEngine[curEngine] || null;
        var engDef = (engInfo && engInfo.defaultModel) ? engInfo.defaultModel : (hMeta.defaultModel || '');
        var rawEngM = curModel || engDef;
        var engShort = rawEngM ? (rawEngM.indexOf('::') >= 0 ? rawEngM.split('::')[1] : rawEngM) : (hMeta.shortLabel + ' 默认');
        if (engShort.length > 26) engShort = engShort.slice(0, 24) + '…';
        elBtnModelPicker.textContent = (hMeta.icon || '🌐') + ' ' + engShort + (curEffort ? (' · ' + curEffort) : '') + ' ▾';
        elBtnModelPicker.title = '当前 ' + hMeta.label + ' 模型：' + (rawEngM || '默认') + '（点击切换或自定义输入）';
      } else {
        elBtnModelPicker.textContent = '✦ ' + formatShortModelLabel(curModel, curEffort) + ' ▾';
        elBtnModelPicker.title = '当前模型：' + (curModel || 'CLI 默认') + (curEffort ? (' · 深度 ' + curEffort) : '') + '（点击切换）';
      }
    }
    if (elBtnModeToggle) {
      var isPlan = curMode === 'plan';
      elBtnModeToggle.textContent = isPlan ? '📋 规划' : '⚡ 执行';
      elBtnModeToggle.className = isPlan ? 'composer-pill is-plan' : 'composer-pill';
      elBtnModeToggle.title = isPlan ? '当前为只读规划模式（点击切回执行）' : '当前为执行模式（点击切入只读规划）';
    }
  }

  function closeHarnessPicker() {
    harnessPopState.open = false;
    if (elHarnessPop) elHarnessPop.className = 'harness-pop';
  }

  function switchActiveSessionHarness(engineId) {
    closeHarnessPicker();
    if (!state.activeId) {
      setDefaultHarnessEngine(engineId);
      return;
    }
    if (state.activeSession && state.activeSession.engine === engineId) {
      return;
    }
    var targetMeta = getHarnessMeta(engineId);
    api('POST', '/ag/api/sessions/' + encodeURIComponent(state.activeId) + '/harness', { engine: engineId }).then(function(data) {
      if (data && data.session && state.activeSession) {
        state.activeSession.engine = data.session.engine;
        state.activeSession.conversationId = data.session.conversationId;
        state.activeSession.model = data.session.model || '';
        state.activeSession.effort = data.session.effort || '';
        state.activeSession.harnessThreads = data.session.harnessThreads || {};
      }
      if (data && data.message && !findMsg(data.message.id)) {
        pushLiveMessage(data.message, true);
      }
      updateHeader();
      updateComposerMetaBar();
      syncActiveSessionIntoList();
      showToast('已切换后端 Harness：' + targetMeta.icon + ' ' + targetMeta.label, 2600);
    }).catch(function(err) {
      var msg = (err && err.message) ? err.message : '切换失败';
      if (msg.indexOf('未知接口') >= 0) {
        showToast('当前服务进程尚未加载 Multi-Harness 接口，请在实验端口 :3201 体验或重载服务', 3600);
      } else {
        showToast('切换后端失败：' + msg, 3500);
      }
    });
  }

  function setDefaultHarnessEngine(engineId) {
    api('POST', '/ag/api/harnesses/default', { engine: engineId }).then(function(data) {
      if (data && data.defaultHarness) state.defaultHarness = data.defaultHarness;
      if (data && Array.isArray(data.harnesses)) state.harnesses = data.harnesses;
      renderExperimentBanner();
      updateComposerMetaBar();
      if (harnessPopState.open) renderHarnessPicker();
      var meta = getHarnessMeta(state.defaultHarness);
      showToast('默认新建会话引擎已设为：' + meta.icon + ' ' + meta.shortLabel, 2400);
    }).catch(function(err) {
      showToast('设置默认引擎失败：' + ((err && err.message) || '接口未就绪'), 3000);
    });
  }

  function ensureHarnessPop() {
    if (elHarnessPop) return elHarnessPop;
    var cw = document.querySelector('.composer-wrap');
    if (!cw) return null;
    var pop = document.createElement('div');
    pop.className = 'harness-pop';
    pop.id = 'harnessPop';
    cw.appendChild(pop);
    elHarnessPop = pop;
    pop.addEventListener('click', function(e) {
      var t = e.target;
      while (t && t !== pop) {
        if (t.getAttribute) {
          var pickH = t.getAttribute('data-pick-harness');
          if (pickH) {
            switchActiveSessionHarness(pickH);
            return;
          }
          var pickDef = t.getAttribute('data-pick-default-harness');
          if (pickDef) {
            setDefaultHarnessEngine(pickDef);
            return;
          }
        }
        t = t.parentNode;
      }
    });
    return elHarnessPop;
  }

  function renderHarnessPicker() {
    var pop = ensureHarnessPop();
    if (!pop) return;
    var s = state.activeSession;
    var curEngine = (s && s.engine) ? s.engine : (state.defaultHarness || 'agy');
    var list = getHarnessesList();
    var html = '<div class="model-pop-head"><span>🔀 切换后端 Harness</span><span style="font-size:11px;color:#8a9ab8">' + (s ? '保留时间线 · 自动接力上下文' : '选择默认后端引擎') + '</span></div>';
    for (var i = 0; i < list.length; i++) {
      var h = list[i];
      if (!h) continue;
      var isAct = curEngine === h.id;
      var avail = h.available !== false;
      var threadTip = (s && s.harnessThreads && s.harnessThreads[h.id]) ? (' · 已存线程 ' + String(s.harnessThreads[h.id]).slice(0, 8)) : '';
      html += '<button class="harness-opt' + (isAct ? ' active' : '') + '" type="button" data-pick-harness="' + escHtml(h.id) + '">' +
        '<div class="harness-opt-main">' +
          '<div class="harness-opt-title"><span>' + escHtml((h.icon || '') + ' ' + (h.label || h.id)) + '</span>' + (isAct ? '<span style="font-size:11px;color:#7aa2ff">✓ 当前</span>' : '') + '</div>' +
          '<div class="harness-opt-desc">' + escHtml((h.detail || h.description || '') + threadTip) + '</div>' +
        '</div>' +
        '<span class="harness-status' + (avail ? '' : ' off') + '">' + (avail ? '就绪' : '不可用') + '</span>' +
      '</button>';
    }
    html += '<div class="harness-def-bar"><span class="harness-def-lbl">默认新建引擎</span><div class="harness-def-chips">';
    for (var j = 0; j < list.length; j++) {
      var hj = list[j];
      if (!hj) continue;
      var isDef = (state.defaultHarness || 'agy') === hj.id;
      html += '<button class="effort-chip' + (isDef ? ' active' : '') + '" type="button" data-pick-default-harness="' + escHtml(hj.id) + '">' + escHtml((hj.icon || '') + ' ' + (hj.shortLabel || hj.id)) + '</button>';
    }
    html += '</div></div>';
    pop.innerHTML = html;
  }

  function openHarnessPicker() {
    closeSlashPalette();
    closeMentionPalette();
    closeModelPicker();
    renderHarnessPicker();
    if (elHarnessPop) {
      elHarnessPop.className = 'harness-pop open';
      harnessPopState.open = true;
    }
    api('GET', '/ag/api/harnesses?refresh=1').then(function(data) {
      if (data && Array.isArray(data.harnesses)) state.harnesses = data.harnesses;
      if (data && data.defaultHarness) state.defaultHarness = data.defaultHarness;
      if (harnessPopState.open) renderHarnessPicker();
      renderExperimentBanner();
    }).catch(function(){});
  }

  function ensureNewSessionModal() {
    if (elNewSessMask) return elNewSessMask;
    var root = document.querySelector('.workbench') || document.body;
    var mask = document.createElement('div');
    mask.className = 'modal-mask center-modal';
    mask.id = 'newSessModalMask';
    mask.innerHTML =
      '<div class="modal">' +
        '<div class="modal-head"><strong id="newSessModalTitle">✨ 新建会话</strong><button class="btn sm" id="btnCloseNewSessModal" type="button">关闭</button></div>' +
        '<div class="modal-body">' +
          '<div class="item-sub" id="newSessModalWs">工作区</div>' +
          '<input class="modal-input" id="newSessTitleInput" type="text" placeholder="会话标题（留空则按首条消息自动命名）">' +
          '<div style="font-size:12px;color:#9fb0cf;font-weight:600;margin-top:2px">选择后端 Harness 引擎</div>' +
          '<div class="new-sess-harness-grid" id="newSessHarnessGrid"></div>' +
          '<button class="btn primary" id="btnSubmitNewSess" type="button" style="padding:10px;margin-top:4px">创建并进入会话</button>' +
        '</div>' +
      '</div>';
    root.appendChild(mask);
    elNewSessMask = mask;
    mask.addEventListener('click', function(e) {
      if (e.target === mask) {
        mask.className = 'modal-mask center-modal';
        return;
      }
      var t = e.target;
      while (t && t !== mask) {
        if (t.id === 'btnCloseNewSessModal') {
          mask.className = 'modal-mask center-modal';
          return;
        }
        if (t.getAttribute && t.getAttribute('data-ns-engine')) {
          newSessModalState.engine = t.getAttribute('data-ns-engine');
          renderNewSessHarnessGrid();
          return;
        }
        if (t.id === 'btnSubmitNewSess') {
          var titleInput = document.getElementById('newSessTitleInput');
          var titleVal = titleInput ? titleInput.value.trim() : '';
          var chosenEngine = newSessModalState.engine || state.defaultHarness || 'agy';
          mask.className = 'modal-mask center-modal';
          state.wsExpanded[newSessModalState.wsId] = true;
          saveWsExpanded();
          createAndOpenSession({
            projectId: newSessModalState.projId,
            title: titleVal,
            engine: chosenEngine,
            model: chosenEngine === 'agy' ? (elSelModel ? elSelModel.value : '') : '',
            mode: elSelMode ? elSelMode.value : 'bypass'
          });
          return;
        }
        t = t.parentNode;
      }
    });
    return elNewSessMask;
  }

  function renderNewSessHarnessGrid() {
    var grid = document.getElementById('newSessHarnessGrid');
    if (!grid) return;
    var list = getHarnessesList();
    var html = '';
    for (var i = 0; i < list.length; i++) {
      var h = list[i];
      if (!h) continue;
      var act = newSessModalState.engine === h.id;
      var avail = h.available !== false;
      html += '<button class="new-sess-harness-card' + (act ? ' active' : '') + '" type="button" data-ns-engine="' + escHtml(h.id) + '">' +
        '<div class="nh-top"><span>' + escHtml((h.icon || '') + ' ' + (h.shortLabel || h.id)) + '</span><span class="harness-status' + (avail ? '' : ' off') + '">' + (avail ? '就绪' : '未就绪') + '</span></div>' +
        '<div class="nh-sub">' + escHtml(h.detail || h.description || '') + '</div>' +
      '</button>';
    }
    grid.innerHTML = html;
  }

  function openNewSessionModal(wsId, projId, wsName) {
    var mask = ensureNewSessionModal();
    newSessModalState.wsId = wsId;
    newSessModalState.projId = projId || wsId;
    newSessModalState.wsName = wsName || projId || wsId;
    newSessModalState.engine = state.defaultHarness || 'agy';
    var wsEl = document.getElementById('newSessModalWs');
    if (wsEl) wsEl.textContent = '目标工作区：' + newSessModalState.wsName;
    var titleEl = document.getElementById('newSessTitleInput');
    if (titleEl) titleEl.value = '';
    renderNewSessHarnessGrid();
    mask.className = 'modal-mask center-modal open';
    if (titleEl) {
      setTimeout(function() { try { titleEl.focus(); } catch (e) {} }, 30);
    }
  }

  function ensureModelPop() {
    if (elModelPop) return elModelPop;
    var cw = document.querySelector('.composer-wrap');
    if (!cw) return null;
    var pop = document.createElement('div');
    pop.className = 'model-pop';
    pop.id = 'modelPop';
    cw.appendChild(pop);
    elModelPop = pop;
    pop.addEventListener('click', function(e) {
      var t = e.target;
      while (t && t !== pop) {
        if (t.getAttribute) {
          var pickModel = t.getAttribute('data-pick-model');
          if (pickModel !== null) {
            closeModelPicker();
            if (state.activeId) {
              applySessionSettingsPatch({ model: pickModel }, '已切换模型：' + formatShortModelLabel(pickModel, ''));
            } else {
              elSelModel.value = pickModel;
              updateComposerMetaBar();
            }
            return;
          }
          var pickEffort = t.getAttribute('data-pick-effort');
          if (pickEffort !== null) {
            closeModelPicker();
            if (state.activeId) {
              applySessionSettingsPatch({ effort: pickEffort }, '已更新思考深度：' + (pickEffort || '默认'));
            }
            return;
          }
          if (t.id === 'btnApplyCustomModel') {
            var inp = pop.querySelector('#customModelInput');
            var customVal = inp ? String(inp.value || '').trim() : '';
            if (customVal) {
              closeModelPicker();
              if (state.activeId) {
                applySessionSettingsPatch({ model: customVal }, '已切换自定义模型：' + customVal);
              } else {
                updateComposerMetaBar();
              }
            }
            return;
          }
        }
        t = t.parentNode;
      }
    });
    pop.addEventListener('keydown', function(e) {
      if (e.key === 'Enter' && e.target && e.target.id === 'customModelInput') {
        e.preventDefault();
        var val = String(e.target.value || '').trim();
        if (val) {
          closeModelPicker();
          if (state.activeId) {
            applySessionSettingsPatch({ model: val }, '已切换自定义模型：' + val);
          }
        }
      }
    });
    return elModelPop;
  }

  function buildCustomModelInputHtml(curModel, placeholder) {
    return '<div class="model-custom-bar" style="display:flex;gap:6px;padding:6px 4px 2px;border-top:1px solid #24304a;margin-top:6px">' +
      '<input id="customModelInput" type="text" value="' + escHtml(curModel || '') + '" placeholder="' + escHtml(placeholder || '输入任意模型 ID（如 provider::model）') + '" style="flex:1;min-width:0;background:#0e1422;color:#eaf0ff;border:1px solid #2c3a57;border-radius:7px;padding:5px 8px;font-size:12px">' +
      '<button class="btn sm primary" id="btnApplyCustomModel" type="button" style="flex:0 0 auto">应用</button>' +
    '</div>';
  }

  function buildEffortBarHtml(curEffort) {
    var out = '<div class="model-effort-bar"><span class="model-effort-lbl">思考深度</span>';
    for (var ei = 0; ei < EFFORT_OPTIONS.length; ei++) {
      var ef = EFFORT_OPTIONS[ei];
      out += '<button class="effort-chip' + (curEffort === ef.id ? ' active' : '') + '" type="button" data-pick-effort="' + escHtml(ef.id) + '">' + escHtml(ef.label) + '</button>';
    }
    return out + '</div>';
  }

  function renderModelPicker() {
    var pop = ensureModelPop();
    if (!pop) return;
    var s = state.activeSession;
    var curEngine = (s && s.engine) ? s.engine : (state.defaultHarness || 'agy');
    var curModel = (s && typeof s.model === 'string') ? s.model : (elSelModel ? elSelModel.value : '');
    var curEffort = (s && typeof s.effort === 'string') ? s.effort : '';

    if (curEngine === 'dsh') {
      var dBundle = state.modelsByEngine.dsh || { models: [], defaultModel: '', note: '' };
      var dList = Array.isArray(dBundle.models) ? dBundle.models : [];
      var dDefShort = dBundle.defaultModel ? (dBundle.defaultModel.indexOf('::') >= 0 ? dBundle.defaultModel.split('::')[1] : dBundle.defaultModel) : '';
      var dDefLabel = dDefShort ? ('DSH 默认 (' + dDefShort + ')') : 'DSH Web 默认模型';
      var dHtml = '<div class="model-pop-head"><span>🌊 切换 DSH 模型</span><span style="font-size:11px;color:#8a9ab8">实时同步 DSH Web 目录</span></div>';
      dHtml += '<button class="model-opt' + (!curModel ? ' active' : '') + '" type="button" data-pick-model=""><span>' + escHtml(dDefLabel) + '</span><span class="model-opt-id">' + (!curModel ? '✓' : 'default') + '</span></button>';
      var dGroups = {};
      var dGroupOrder = [];
      for (var di = 0; di < dList.length; di++) {
        var dm = dList[di];
        if (!dm || !dm.id) continue;
        var dg = dm.group || dm.provider || 'DSH';
        if (!dGroups[dg]) {
          dGroups[dg] = [];
          dGroupOrder.push(dg);
        }
        dGroups[dg].push(dm);
      }
      for (var dgi = 0; dgi < dGroupOrder.length; dgi++) {
        var dgName = dGroupOrder[dgi];
        var dItems = dGroups[dgName];
        dHtml += '<div class="model-grp-hdr"><span>' + escHtml(dgName) + '</span></div>';
        for (var dmi = 0; dmi < dItems.length; dmi++) {
          var dit = dItems[dmi];
          var dAct = curModel === dit.id;
          dHtml += '<button class="model-opt' + (dAct ? ' active' : '') + '" type="button" data-pick-model="' + escHtml(dit.id) + '">' +
            '<span>' + escHtml(dit.label || dit.model || dit.id) + '</span>' +
            '<span class="model-opt-id">' + (dAct ? '✓' : escHtml(dit.model || dit.id)) + '</span>' +
          '</button>';
        }
      }
      if (!dList.length) {
        dHtml += '<div style="padding:8px;font-size:12px;color:#8a9ab8">正在加载 DSH 模型目录（请确认 DSH Web 3080 在线）...</div>';
      }
      dHtml += buildEffortBarHtml(curEffort);
      dHtml += buildCustomModelInputHtml(curModel, '自定义 DSH 模型（如 provider::model）');
      pop.innerHTML = dHtml;
      return;
    }

    if (curEngine === 'codex') {
      var cBundle = state.modelsByEngine.codex || { models: [], defaultModel: '', note: '' };
      var cList = Array.isArray(cBundle.models) ? cBundle.models : [];
      var cDefLabel = cBundle.defaultModel ? ('~/.codex/config.toml 默认 (' + cBundle.defaultModel + ')') : '~/.codex/config.toml 默认模型';
      var cHtml = '<div class="model-pop-head"><span>⚡ 切换 Codex 模型</span><span style="font-size:11px;color:#8a9ab8">支持任意模型与思考深度</span></div>';
      cHtml += '<button class="model-opt' + (!curModel ? ' active' : '') + '" type="button" data-pick-model=""><span>' + escHtml(cDefLabel) + '</span><span class="model-opt-id">' + (!curModel ? '✓' : 'default') + '</span></button>';
      for (var ci = 0; ci < cList.length; ci++) {
        var cm = cList[ci];
        if (!cm || !cm.id) continue;
        var cAct = curModel === cm.id;
        cHtml += '<button class="model-opt' + (cAct ? ' active' : '') + '" type="button" data-pick-model="' + escHtml(cm.id) + '">' +
          '<span>' + escHtml(cm.label || cm.id) + '</span>' +
          '<span class="model-opt-id">' + (cAct ? '✓' : escHtml(cm.id)) + '</span>' +
        '</button>';
      }
      cHtml += buildEffortBarHtml(curEffort);
      cHtml += buildCustomModelInputHtml(curModel, '输入任意 Codex 模型名（回车生效）');
      pop.innerHTML = cHtml;
      return;
    }

    if (curEngine !== 'agy') {
      var pMeta = getHarnessMeta(curEngine);
      var pBundle = state.modelsByEngine[curEngine] || { models: [], defaultModel: '', note: '' };
      var pList = Array.isArray(pBundle.models) ? pBundle.models : [];
      var pHtml = '<div class="model-pop-head"><span>' + escHtml((pMeta.icon || '🌐') + ' 切换 ' + (pMeta.shortLabel || curEngine) + ' 模型') + '</span><span style="font-size:11px;color:#8a9ab8">支持直连任意模型 ID</span></div>';
      pHtml += '<button class="model-opt' + (!curModel ? ' active' : '') + '" type="button" data-pick-model=""><span>默认模型' + (pBundle.defaultModel ? (' (' + escHtml(pBundle.defaultModel) + ')') : '') + '</span><span class="model-opt-id">' + (!curModel ? '✓' : 'default') + '</span></button>';
      var pGroups = {};
      var pOrder = [];
      for (var pi = 0; pi < pList.length; pi++) {
        var pm = pList[pi];
        if (!pm || !pm.id) continue;
        var pg = pm.group || pm.provider || pMeta.shortLabel || curEngine;
        if (!pGroups[pg]) { pGroups[pg] = []; pOrder.push(pg); }
        pGroups[pg].push(pm);
      }
      for (var pgi = 0; pgi < pOrder.length; pgi++) {
        var pgn = pOrder[pgi];
        pHtml += '<div class="model-grp-hdr"><span>' + escHtml(pgn) + '</span></div>';
        var pItems = pGroups[pgn];
        for (var pmi = 0; pmi < pItems.length; pmi++) {
          var pit = pItems[pmi];
          var pAct = curModel === pit.id;
          pHtml += '<button class="model-opt' + (pAct ? ' active' : '') + '" type="button" data-pick-model="' + escHtml(pit.id) + '">' +
            '<span>' + escHtml(pit.label || pit.model || pit.id) + '</span>' +
            '<span class="model-opt-id">' + (pAct ? '✓' : escHtml(pit.model || pit.id)) + '</span>' +
          '</button>';
        }
      }
      if (!pList.length && pBundle.note) {
        pHtml += '<div style="padding:8px;font-size:12px;color:#8a9ab8">' + escHtml(pBundle.note) + '</div>';
      }
      if (!pMeta.capabilities || pMeta.capabilities.effort !== false) {
        pHtml += buildEffortBarHtml(curEffort);
      }
      pHtml += buildCustomModelInputHtml(curModel, '输入任意模型 ID（如 provider::model 或 deepseek-chat）');
      pop.innerHTML = pHtml;
      return;
    }

    var list = Array.isArray(state.models) ? state.models : [];

    var groupOrder = ['Gemini 4 Neon', 'Gemini 4 Carbon', 'Gemini 4 Hydrogen', 'Orchestrator', 'Claude 5.5', '其他模型'];
    var buckets = {};
    var hintByGrp = {};
    for (var i = 0; i < list.length; i++) {
      var m = list[i];
      if (!m || !m.id) continue;
      var cls = classifyModelFamily(m);
      if (!buckets[cls.family]) buckets[cls.family] = [];
      buckets[cls.family].push(m);
      hintByGrp[cls.family] = cls.quotaHint;
    }

    var html = '<div class="model-pop-head"><span>✦ 切换会话模型</span><span style="font-size:11px;color:#8a9ab8">下轮对话立即生效</span></div>';
    html += '<button class="model-opt' + (!curModel ? ' active' : '') + '" type="button" data-pick-model=""><span>CLI 默认模型</span><span class="model-opt-id">' + (!curModel ? '✓' : 'auto') + '</span></button>';

    for (var gi = 0; gi < groupOrder.length; gi++) {
      var gName = groupOrder[gi];
      var items = buckets[gName];
      if (!items || !items.length) continue;
      var qBadge = lookupQuotaBadgeForHint(hintByGrp[gName]);
      var qHtml = qBadge ? ('<span class="model-grp-quota' + (qBadge.lvl ? (' ' + qBadge.lvl) : '') + '">' + escHtml(qBadge.text) + '</span>') : '';
      html += '<div class="model-grp-hdr"><span>' + escHtml(gName) + '</span>' + qHtml + '</div>';
      for (var mi = 0; mi < items.length; mi++) {
        var it = items[mi];
        var isAct = curModel === it.id;
        html += '<button class="model-opt' + (isAct ? ' active' : '') + '" type="button" data-pick-model="' + escHtml(it.id) + '">' +
          '<span>' + escHtml(it.label || it.id) + '</span>' +
          '<span class="model-opt-id">' + (isAct ? '✓' : escHtml(it.id)) + '</span>' +
        '</button>';
      }
    }

    html += '<div class="model-effort-bar"><span class="model-effort-lbl">思考深度</span>';
    for (var ei = 0; ei < EFFORT_OPTIONS.length; ei++) {
      var ef = EFFORT_OPTIONS[ei];
      var efAct = curEffort === ef.id;
      html += '<button class="effort-chip' + (efAct ? ' active' : '') + '" type="button" data-pick-effort="' + escHtml(ef.id) + '">' + escHtml(ef.label) + '</button>';
    }
    html += '</div>';
    pop.innerHTML = html;
  }

  function openModelPicker() {
    closeSlashPalette();
    closeMentionPalette();
    closeHarnessPicker();
    renderModelPicker();
    if (elModelPop) {
      elModelPop.className = 'model-pop open';
      modelPopState.open = true;
    }
    var s = state.activeSession;
    var curEngine = (s && s.engine) ? s.engine : (state.defaultHarness || 'agy');
    if (curEngine && curEngine !== 'agy' && !state.modelsByEngine[curEngine]) {
      api('GET', '/ag/api/models?engine=' + encodeURIComponent(curEngine)).then(function(bundle) {
        if (bundle && typeof bundle === 'object') {
          state.modelsByEngine[curEngine] = bundle;
          if (modelPopState.open) renderModelPicker();
          updateComposerMetaBar();
        }
      }).catch(function(){});
    }
  }

  function closeModelPicker() {
    modelPopState.open = false;
    if (elModelPop) elModelPop.className = 'model-pop';
  }

  if (elBtnHarnessPicker) {
    elBtnHarnessPicker.addEventListener('click', function(e) {
      e.stopPropagation();
      if (harnessPopState.open) closeHarnessPicker();
      else openHarnessPicker();
    });
  }
  if (elBtnModelPicker) {
    elBtnModelPicker.addEventListener('click', function(e) {
      e.stopPropagation();
      var curEngine = (state.activeSession && state.activeSession.engine) ? state.activeSession.engine : (state.defaultHarness || 'agy');
      if (curEngine === 'dsh' && (!state.modelsByEngine.dsh || !state.modelsByEngine.dsh.models.length)) {
        loadModelsForEngine('dsh', function() {
          if (modelPopState.open) renderModelPicker();
        });
      }
      if (curEngine === 'codex' && !state.modelsByEngine.codex) {
        loadModelsForEngine('codex', function() {
          if (modelPopState.open) renderModelPicker();
        });
      }
      if (modelPopState.open) closeModelPicker();
      else openModelPicker();
    });
  }
  if (elBtnModeToggle) {
    elBtnModeToggle.addEventListener('click', function(e) {
      e.stopPropagation();
      var curMode = (state.activeSession && state.activeSession.mode) || (elSelMode ? elSelMode.value : 'bypass');
      var nextMode = curMode === 'plan' ? 'bypass' : 'plan';
      if (state.activeId) {
        applySessionSettingsPatch({ mode: nextMode }, nextMode === 'plan' ? '已切入 📋 只读规划模式' : '已切回 ⚡ 执行模式');
      } else if (elSelMode) {
        elSelMode.value = nextMode;
        updateComposerMetaBar();
      }
    });
  }

  // ===== @ 工作区文件模糊补全浮层 =====
  var mentionState = { open: false, items: [], activeIdx: 0, startPos: -1, endPos: -1, query: '', reqSeq: 0, timer: null };
  var elMentionPop = null;

  function ensureMentionPalette() {
    if (elMentionPop) return elMentionPop;
    var cw = document.querySelector('.composer-wrap');
    if (!cw) return null;
    var pop = document.createElement('div');
    pop.className = 'mention-pop';
    pop.id = 'mentionPop';
    cw.appendChild(pop);
    elMentionPop = pop;
    pop.addEventListener('click', function(e) {
      var t = e.target;
      while (t && t !== pop) {
        var idxAttr = t.getAttribute && t.getAttribute('data-mention-idx');
        if (idxAttr !== null) {
          applyMentionItem(parseInt(idxAttr, 10));
          return;
        }
        t = t.parentNode;
      }
    });
    return elMentionPop;
  }

  function closeMentionPalette() {
    mentionState.open = false;
    if (mentionState.timer) {
      clearTimeout(mentionState.timer);
      mentionState.timer = null;
    }
    if (elMentionPop) elMentionPop.className = 'mention-pop';
  }

  function renderMentionPalette(items) {
    var pop = ensureMentionPalette();
    if (!pop) return;
    mentionState.items = items || [];
    mentionState.activeIdx = 0;
    if (!mentionState.items.length) {
      pop.innerHTML = '<div class="item-sub" style="padding:8px 10px">未找到匹配的工作区文件</div>';
      pop.className = 'mention-pop open';
      mentionState.open = true;
      return;
    }
    var html = '<div class="slash-sec">工作区文件引用（@）</div>';
    for (var i = 0; i < mentionState.items.length; i++) {
      var it = mentionState.items[i];
      var icon = it.isDir ? '📁' : '📄';
      html += '<button class="mention-item' + (i === 0 ? ' active' : '') + '" type="button" data-mention-idx="' + i + '">' +
        '<span>' + icon + '</span>' +
        '<span class="mention-name">' + escHtml(it.name) + '</span>' +
        '<span class="mention-path">' + escHtml(it.relPath) + '</span>' +
      '</button>';
    }
    pop.innerHTML = html;
    pop.className = 'mention-pop open';
    mentionState.open = true;
  }

  function moveMentionSelection(delta) {
    if (!mentionState.open || !mentionState.items.length || !elMentionPop) return;
    var n = mentionState.items.length;
    mentionState.activeIdx = ((mentionState.activeIdx + delta) % n + n) % n;
    var btns = elMentionPop.querySelectorAll('.mention-item');
    for (var i = 0; i < btns.length; i++) {
      btns[i].className = i === mentionState.activeIdx ? 'mention-item active' : 'mention-item';
    }
  }

  function applyMentionItem(idx) {
    var it = mentionState.items[idx];
    if (!it || !elInput) return;
    var val = elInput.value || '';
    var sPos = mentionState.startPos >= 0 ? mentionState.startPos : val.length;
    var ePos = mentionState.endPos >= sPos ? mentionState.endPos : val.length;
    var insertText = '@' + it.relPath + (it.isDir ? '/ ' : ' ');
    elInput.value = val.slice(0, sPos) + insertText + val.slice(ePos);
    var nextCursor = sPos + insertText.length;
    closeMentionPalette();
    autoResize();
    updateComposerButtons();
    saveSessionDraft(state.activeId);
    elInput.focus();
    try { elInput.setSelectionRange(nextCursor, nextCursor); } catch (e) {}
  }

  function detectAndOpenMention() {
    if (!state.activeId || !elInput) { closeMentionPalette(); return; }
    var val = elInput.value || '';
    var caret = typeof elInput.selectionStart === 'number' ? elInput.selectionStart : val.length;
    var before = val.slice(0, caret);
    var m = /(?:^|\s)(@([^\s@]{0,64}))$/.exec(before);
    if (!m) {
      if (mentionState.open) closeMentionPalette();
      return;
    }
    var token = m[1];
    var query = m[2] || '';
    mentionState.startPos = caret - token.length;
    mentionState.endPos = caret;
    mentionState.query = query;
    closeSlashPalette();
    closeModelPicker();
    if (mentionState.timer) clearTimeout(mentionState.timer);
    var seq = ++mentionState.reqSeq;
    var sid = state.activeId;
    mentionState.timer = setTimeout(function() {
      mentionState.timer = null;
      if (seq !== mentionState.reqSeq || sid !== state.activeId) return;
      api('GET', '/ag/api/sessions/' + encodeURIComponent(sid) + '/files/search?root=0&limit=16&q=' + encodeURIComponent(query))
        .then(function(d) {
          if (seq !== mentionState.reqSeq || sid !== state.activeId) return;
          renderMentionPalette((d && Array.isArray(d.matches)) ? d.matches : []);
        })
        .catch(function() {});
    }, 100);
  }

  ensureSlashPalette();
  document.addEventListener('click', function(e) {
    var t = e.target;
    if (slashState.open) {
      var p1 = t;
      var inSlash = false;
      while (p1) { if (p1 === elSlashPop || p1 === elInput) { inSlash = true; break; } p1 = p1.parentNode; }
      if (!inSlash) closeSlashPalette();
    }
    if (mentionState.open) {
      var p2 = t;
      var inMention = false;
      while (p2) { if (p2 === elMentionPop || p2 === elInput) { inMention = true; break; } p2 = p2.parentNode; }
      if (!inMention) closeMentionPalette();
    }
    if (modelPopState.open) {
      var p3 = t;
      var inModel = false;
      while (p3) { if (p3 === elModelPop || p3 === elBtnModelPicker) { inModel = true; break; } p3 = p3.parentNode; }
      if (!inModel) closeModelPicker();
    }
    if (harnessPopState.open) {
      var p4 = t;
      var inHarness = false;
      while (p4) { if (p4 === elHarnessPop || p4 === elBtnHarnessPicker) { inHarness = true; break; } p4 = p4.parentNode; }
      if (!inHarness) closeHarnessPicker();
    }
  });
  document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') {
      if (lightboxState.open) { e.preventDefault(); closeImgLightbox(); return; }
      if (harnessPopState.open) { e.preventDefault(); closeHarnessPicker(); return; }
      if (modelPopState.open) { e.preventDefault(); closeModelPicker(); return; }
      if (mentionState.open) { e.preventDefault(); closeMentionPalette(); return; }
      if (elNewSessMask && elNewSessMask.className.indexOf('open') >= 0) {
        e.preventDefault();
        elNewSessMask.className = 'modal-mask center-modal';
        return;
      }
    }
  });

  elInput.addEventListener('input', function() {
    state.inputHistIdx = -1;
    autoResize();
    updateComposerButtons();
    saveSessionDraft(state.activeId);
    var v = elInput.value || '';
    if (v.indexOf('/') === 0 && v.indexOf('\n') < 0 && v.indexOf(' ') < 0 && v.length <= 16) {
      closeMentionPalette();
      closeModelPicker();
      openSlashPalette(v);
    } else {
      if (slashState.open) closeSlashPalette();
      detectAndOpenMention();
    }
  });
  elInput.addEventListener('keydown', function(e) {
    if (mentionState.open && !e.isComposing && e.keyCode !== 229) {
      if (e.key === 'ArrowUp') { e.preventDefault(); moveMentionSelection(-1); return; }
      if (e.key === 'ArrowDown') { e.preventDefault(); moveMentionSelection(1); return; }
      if ((e.key === 'Enter' || e.key === 'Tab') && mentionState.items.length) { e.preventDefault(); applyMentionItem(mentionState.activeIdx); return; }
      if (e.key === 'Escape') { e.preventDefault(); closeMentionPalette(); return; }
    }
    if (slashState.open && !e.isComposing && e.keyCode !== 229) {
      if (e.key === 'ArrowUp') { e.preventDefault(); moveSlashSelection(-1); return; }
      if (e.key === 'ArrowDown') { e.preventDefault(); moveSlashSelection(1); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); applySlashPreset(slashState.activeIdx); return; }
      if (e.key === 'Escape') { e.preventDefault(); closeSlashPalette(); return; }
    }
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.isComposing && e.keyCode !== 229 && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      var hist = state.inputHistory || [];
      if (hist.length > 0) {
        var val = elInput.value || '';
        var selStart = typeof elInput.selectionStart === 'number' ? elInput.selectionStart : val.length;
        var selEnd = typeof elInput.selectionEnd === 'number' ? elInput.selectionEnd : val.length;
        if (selStart === selEnd) {
          if (e.key === 'ArrowUp') {
            var onFirstLine = val.slice(0, selStart).indexOf('\n') === -1;
            if (onFirstLine) {
              e.preventDefault();
              if (state.inputHistIdx === -1) {
                state.inputHistStash = val;
                state.inputHistIdx = hist.length - 1;
              } else if (state.inputHistIdx > 0) {
                state.inputHistIdx -= 1;
              }
              var upText = hist[state.inputHistIdx] || '';
              applyInputHistoryValue(upText, upText.indexOf('\n') >= 0);
              return;
            }
          } else if (e.key === 'ArrowDown' && state.inputHistIdx >= 0) {
            var onLastLine = val.slice(selEnd).indexOf('\n') === -1;
            if (onLastLine) {
              e.preventDefault();
              if (state.inputHistIdx < hist.length - 1) {
                state.inputHistIdx += 1;
                var downText = hist[state.inputHistIdx] || '';
                applyInputHistoryValue(downText, false);
              } else {
                state.inputHistIdx = -1;
                applyInputHistoryValue(state.inputHistStash || '', false);
              }
              return;
            }
          }
        }
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      var isRunning = Boolean(state.activeSession && state.activeSession.status === 'running');
      if (isRunning) {
        if ((e.ctrlKey || e.metaKey) && ((elInput.value || '').trim() || state.attachments.length > 0)) {
          e.preventDefault();
          interruptAndSend();
          return;
        }
        if (window.innerWidth >= 768 && ((elInput.value || '').trim() || state.attachments.length > 0)) {
          e.preventDefault();
          sendCurrent();
        }
        return;
      }
      if (window.innerWidth >= 768 || e.ctrlKey || e.metaKey) {
        e.preventDefault();
        sendCurrent();
      }
    }
  });

  elDrawer.addEventListener('click', function(e) {
    var t = e.target;
    while (t && t !== elDrawer) {
      if (t.getAttribute) {
        var drawerTab = t.getAttribute('data-drawer-tab');
        if (drawerTab) {
          setDrawerTab(drawerTab);
          return;
        }
        var quickScope = t.getAttribute('data-quick-scope');
        if (quickScope) {
          setQuickScope(quickScope);
          return;
        }
        var wsMenu = t.getAttribute('data-ws-menu');
        if (wsMenu) {
          e.stopPropagation();
          openWsMoreMenu(wsMenu, t);
          return;
        }
        var sessMenu = t.getAttribute('data-sess-menu');
        if (sessMenu) {
          e.stopPropagation();
          openSessMoreMenu(sessMenu, t);
          return;
        }
        var wsDefault = t.getAttribute('data-ws-default');
        if (wsDefault) {
          e.stopPropagation();
          api('POST', '/ag/api/workspaces/default', { workspaceId: wsDefault }).then(function(d) {
            if (Array.isArray(d.workspaces)) state.workspaces = d.workspaces;
            if (d.defaultWorkspaceId) state.defaultWorkspaceId = d.defaultWorkspaceId;
            renderDrawerLists();
            var picked = null;
            for (var pi = 0; pi < state.workspaces.length; pi++) {
              if (state.workspaces[pi].id === state.defaultWorkspaceId) { picked = state.workspaces[pi]; break; }
            }
            showToast('已设「' + (picked ? picked.name : wsDefault) + '」为默认工作区（同步至角色直达）');
          }).catch(function(err) { showToast('设置默认工作区失败：' + err.message, 3500); });
          return;
        }
        var wsNewSess = t.getAttribute('data-ws-new-sess');
        if (wsNewSess) {
          e.stopPropagation();
          var targetProj = t.getAttribute('data-ws-proj') || wsNewSess;
          var targetWsName = t.getAttribute('data-ws-name') || targetProj;
          openNewSessionModal(wsNewSess, targetProj, targetWsName);
          return;
        }
        var wsOpenDir = t.getAttribute('data-ws-open-dir');
        if (wsOpenDir) {
          e.stopPropagation();
          var dirName = t.getAttribute('data-ws-name') || wsOpenDir;
          openWorkspaceInHostExplorer(wsOpenDir, dirName);
          return;
        }
        var wsDel = t.getAttribute('data-ws-del');
        if (wsDel) {
          e.stopPropagation();
          var wName = t.getAttribute('data-ws-name') || wsDel;
          if (!confirm('确认从列表移除工作区「' + wName + '」？（不会删除磁盘上的任何项目文件）')) return;
          api('DELETE', '/ag/api/workspaces/' + encodeURIComponent(wsDel)).then(function(d) {
            if (Array.isArray(d.projects)) state.projects = d.projects;
            if (Array.isArray(d.workspaces)) state.workspaces = d.workspaces;
            if (d.defaultWorkspaceId !== undefined) state.defaultWorkspaceId = d.defaultWorkspaceId;
            renderDrawerLists();
            showToast('已移除工作区 ' + wName);
          }).catch(function(err) { showToast('移除失败：' + err.message, 3500); });
          return;
        }
        var wsMore = t.getAttribute('data-ws-more');
        if (wsMore) {
          e.stopPropagation();
          state.wsShowAll[wsMore] = !state.wsShowAll[wsMore];
          renderDrawerLists();
          return;
        }
        var extGrpToggle = t.getAttribute('data-ext-grp-toggle');
        if (extGrpToggle) {
          e.stopPropagation();
          state.extGroupExpanded[extGrpToggle] = !state.extGroupExpanded[extGrpToggle];
          renderDrawerLists();
          return;
        }
        var extProjToggle = t.getAttribute('data-ext-proj-toggle');
        if (extProjToggle) {
          e.stopPropagation();
          state.extProjExpanded[extProjToggle] = !state.extProjExpanded[extProjToggle];
          renderDrawerLists();
          return;
        }
        var extNewSessCwd = t.getAttribute('data-ext-new-sess');
        if (extNewSessCwd) {
          e.stopPropagation();
          var extEngNew = t.getAttribute('data-ext-engine') || 'dsh';
          var extProjName = t.getAttribute('data-ext-name') || '';
          createAndOpenSession({
            cwd: extNewSessCwd,
            engine: extEngNew,
            title: extProjName ? (extProjName + ' (' + extEngNew.toUpperCase() + ')') : '',
            mode: elSelMode ? elSelMode.value : 'bypass'
          });
          return;
        }
        var extOpenSess = t.getAttribute('data-ext-open-sess');
        if (extOpenSess) {
          e.stopPropagation();
          var extEngOpen = t.getAttribute('data-ext-engine') || 'dsh';
          var extCwdOpen = t.getAttribute('data-ext-cwd') || '';
          var extTitleOpen = t.getAttribute('data-ext-title') || '';
          createAndOpenSession({
            cwd: extCwdOpen,
            conversationId: extOpenSess,
            engine: extEngOpen,
            title: extTitleOpen,
            mode: elSelMode ? elSelMode.value : 'bypass'
          });
          return;
        }
        var wsToggle = t.getAttribute('data-ws-toggle');
        if (wsToggle) {
          var workspacesNow = getWorkspacesList();
          var curOpen = state.wsExpanded.hasOwnProperty(wsToggle)
            ? Boolean(state.wsExpanded[wsToggle])
            : Boolean(workspacesNow.length && (workspacesNow[0].id === wsToggle || (state.defaultWorkspaceId === wsToggle)));
          state.wsExpanded[wsToggle] = !curOpen;
          saveWsExpanded();
          renderDrawerLists();
          return;
        }
        var coreToggle = t.getAttribute('data-core-toggle');
        if (coreToggle) {
          e.stopPropagation();
          state.coreCollapsed[coreToggle] = !state.coreCollapsed[coreToggle];
          renderDrawerLists();
          return;
        }
        var subToggle = t.getAttribute('data-subproj-toggle');
        if (subToggle) {
          e.stopPropagation();
          state.subprojExpanded[subToggle] = !state.subprojExpanded[subToggle];
          saveSubprojExpanded();
          renderDrawerLists();
          return;
        }
        var recoverRole = t.getAttribute('data-recover-role');
        if (recoverRole) {
          e.stopPropagation();
          triggerRoleMemoryRecovery(recoverRole);
          return;
        }
        var fedRole = t.getAttribute('data-open-fed-role');
        if (fedRole) {
          e.stopPropagation();
          var fPlat = String(t.getAttribute('data-fed-platform') || '');
          var fSess = t.getAttribute('data-fed-sess') || '';
          var fConv = t.getAttribute('data-fed-conv') || '';
          var fConvKey = t.getAttribute('data-fed-conv-key') || '';
          var fSrc = t.getAttribute('data-fed-source') || 'cli';
          var fTitle = t.getAttribute('data-fed-title') || fedRole;
          var fCwd = t.getAttribute('data-fed-cwd') || '';
          if (/dsh/i.test(fPlat) && !fSess && !fCwd) {
            location.href = '/';
            return;
          }
          openDrawer(false);
          if (fSess) acknowledgeSessionAlerts(fSess);
          if (fConvKey) acknowledgeSessionAlerts(fConvKey);
          if (fConv && fConv !== fConvKey) acknowledgeSessionAlerts(fConv);
          if (!fSess && !fConvKey && !fConv) acknowledgeSessionAlerts('role:' + fedRole);
          if (fSess) {
            if (fSess !== state.activeId) connectSession(fSess);
            renderDrawerLists();
          } else {
            createAndOpenSession({
              projectId: fedRole,
              cwd: fCwd,
              conversationId: fConv,
              engine: /codex/i.test(fPlat) ? 'codex' : (/dsh/i.test(fPlat) ? 'dsh' : undefined),
              source: fSrc === 'app' ? 'app' : 'cli',
              title: fTitle,
              model: elSelModel.value,
              mode: elSelMode.value
            });
          }
          return;
        }
        var renameSess = t.getAttribute('data-rename-sess');
        if (renameSess) {
          e.stopPropagation();
          var oldT = t.getAttribute('data-cur-title') || '';
          var newT = prompt('重命名会话标题：', oldT);
          if (!newT || !newT.trim() || newT.trim() === oldT) return;
          api('POST', '/ag/api/sessions/' + encodeURIComponent(renameSess) + '/settings', { title: newT.trim() }).then(function(d) {
            if (state.activeSession && state.activeId === renameSess && d && d.session) {
              state.activeSession.title = d.session.title;
              updateHeader();
            }
            refreshLists();
            showToast('已重命名为「' + newT.trim() + '」');
          }).catch(function(err) { showToast('重命名失败：' + err.message, 3500); });
          return;
        }
        var syncDesk = t.getAttribute('data-sync-desktop');
        if (syncDesk) {
          e.stopPropagation();
          createAndOpenSession({
            projectId: t.getAttribute('data-proj') || '',
            conversationId: syncDesk,
            source: 'app',
            syncFromDesktop: true,
            title: t.getAttribute('data-title') || '',
            model: elSelModel.value,
            mode: elSelMode.value
          });
          return;
        }
        var openDesk = t.getAttribute('data-open-desktop');
        if (openDesk) {
          e.stopPropagation();
          createAndOpenSession({
            projectId: t.getAttribute('data-proj') || '',
            conversationId: openDesk,
            source: 'app',
            title: t.getAttribute('data-title') || '',
            model: elSelModel.value,
            mode: elSelMode.value
          });
          return;
        }
        var openCli = t.getAttribute('data-open-cli');
        if (openCli) {
          e.stopPropagation();
          createAndOpenSession({
            projectId: t.getAttribute('data-proj') || '',
            conversationId: openCli,
            source: 'cli',
            title: t.getAttribute('data-title') || '',
            model: elSelModel.value,
            mode: elSelMode.value
          });
          return;
        }
        var hideConv = t.getAttribute('data-hide-conv');
        if (hideConv) {
          e.stopPropagation();
          var hTitle = t.getAttribute('data-cur-title') || hideConv.slice(0, 8);
          if (!confirm('从列表隐藏历史会话「' + hTitle + '」？（绝不删除磁盘 .db，随时可在 ⋯ 菜单恢复显示）')) return;
          api('POST', '/ag/api/conversations/hide', { conversationId: hideConv, hidden: true }).then(function() {
            refreshLists();
            showToast('已隐藏「' + hTitle + '」');
          }).catch(function(err) { showToast('隐藏失败：' + err.message, 3500); });
          return;
        }
        var unhideConv = t.getAttribute('data-unhide-conv');
        if (unhideConv) {
          e.stopPropagation();
          api('POST', '/ag/api/conversations/hide', { conversationId: unhideConv, hidden: false }).then(function() {
            refreshLists();
            showToast('已恢复显示该会话');
          }).catch(function(err) { showToast('恢复失败：' + err.message, 3500); });
          return;
        }
        var delSess = t.getAttribute('data-del-sess');
        if (delSess) {
          e.stopPropagation();
          api('DELETE', '/ag/api/sessions/' + encodeURIComponent(delSess)).then(function(){
            delete state.sessionCache[delSess];
            if (state.activeId === delSess) {
              cancelPendingScrollPosSave();
              closeSse();
              state.activeId = null;
              state.activeSession = null;
              state.renderedSessionId = '';
              state.switchingLock = false;
              clearQaOutline();
              updateHeader();
              renderChat(true);
            }
            refreshLists();
            showToast('已移除会话');
          }).catch(function(err){ showToast(err.message); });
          return;
        }
        var openSess = t.getAttribute('data-open-sess');
        if (openSess) {
          openDrawer(false);
          acknowledgeSessionAlerts(openSess);
          if (openSess !== state.activeId) {
            connectSession(openSess);
          }
          renderDrawerLists();
          return;
        }
      }
      t = t.parentNode;
    }
  });

  if (elQaRail) {
    elQaRail.addEventListener('mousemove', function(e) {
      if (state.outline.touchActive) return;
      var t = e.target;
      var idx = -1;
      while (t && t !== elQaRail) {
        if (t.getAttribute && t.getAttribute('data-qa-idx') !== null) {
          idx = parseInt(t.getAttribute('data-qa-idx'), 10);
          break;
        }
        t = t.parentNode;
      }
      if (idx < 0 || isNaN(idx)) idx = resolveQaIndexFromClientY(e.clientY);
      if (idx >= 0) showQaPreview(idx, false);
    });
    elQaRail.addEventListener('mouseleave', function() {
      if (!state.outline.touchActive) hideQaPreview();
    });
    elQaRail.addEventListener('click', function(e) {
      var t = e.target;
      var idx = -1;
      while (t && t !== elQaRail) {
        if (t.getAttribute && t.getAttribute('data-qa-idx') !== null) {
          idx = parseInt(t.getAttribute('data-qa-idx'), 10);
          break;
        }
        t = t.parentNode;
      }
      if (idx < 0 || isNaN(idx)) idx = resolveQaIndexFromClientY(e.clientY);
      if (idx >= 0) jumpToQaTurn(idx);
    });
    elQaRail.addEventListener('touchstart', function(e) {
      if (!e.touches || !e.touches.length) return;
      e.preventDefault();
      state.outline.touchActive = true;
      var idx = resolveQaIndexFromClientY(e.touches[0].clientY);
      if (idx >= 0) showQaPreview(idx, true);
    }, { passive: false });
    elQaRail.addEventListener('touchmove', function(e) {
      if (!state.outline.touchActive || !e.touches || !e.touches.length) return;
      e.preventDefault();
      var idx = resolveQaIndexFromClientY(e.touches[0].clientY);
      if (idx >= 0) showQaPreview(idx, true);
    }, { passive: false });
    elQaRail.addEventListener('touchend', function() {
      if (!state.outline.touchActive) return;
      state.outline.touchActive = false;
      var targetIdx = state.outline.hoverIdx;
      hideQaPreview();
      if (targetIdx >= 0) jumpToQaTurn(targetIdx);
    });
    elQaRail.addEventListener('touchcancel', function() {
      state.outline.touchActive = false;
      hideQaPreview();
    });
  }

  // 切到后台（如手机切去备忘录）时立即保存当前阅读位置；切回前台若 SSE 断开则保位静默重连，绝不跳回底部
  document.addEventListener('visibilitychange', function() {
    if (document.hidden) {
      saveSessionScrollPos(state.activeId, false, true, true);
      saveFileScrollPos(state.files.currentFile, true);
      return;
    }
    if (state.files.currentFile && elFilesMask && elFilesMask.className.indexOf('open') >= 0 && elFileBody && !state.files.editMode) {
      if (elFileBody.scrollTop <= 2 && state.files.lastSavedScrollTop > 40) {
        restoreFileScrollPos(state.files.currentFile);
      }
    }
    if (state.activeId && (!state.sseConnected || !state.es || state.es.readyState === 2)) {
      connectSession(state.activeId, null, { preserveScroll: true });
    }
    if ((!accountState.data || accountState.networkError) && !accountState.loading) {
      loadAccountStatus(false);
    }
  });
  window.addEventListener('pagehide', function() {
    saveSessionScrollPos(state.activeId, false, true, true);
    saveFileScrollPos(state.files.currentFile, true);
  });
  var qaRailResizeTimer = null;
  window.addEventListener('resize', function() {
    if (qaRailResizeTimer) clearTimeout(qaRailResizeTimer);
    qaRailResizeTimer = setTimeout(function() {
      if (state.outline.turns && state.outline.turns.length) renderQaRail();
    }, 180);
  });

  if (elBtnCollapseDrawer) {
    elBtnCollapseDrawer.addEventListener('click', function() {
      setDrawerCollapsed(!state.drawerCollapsed);
    });
  }

  // ===== 左下角 Gemini 账号信息、实时额度与无浏览器 OAuth 登录（v0.0.6.4 · 决策 #51 · ES5） =====
  var elAcctCardBtn = document.getElementById('acctCardBtn');
  var elAcctAvatar = document.getElementById('acctAvatar');
  var elAcctName = document.getElementById('acctName');
  var elAcctSub = document.getElementById('acctSub');
  var elAcctCollapsedPct = document.getElementById('acctCollapsedPct');
  var elAcctMiniBars = document.getElementById('acctMiniBars');
  var elAcctBar5h = document.getElementById('acctBar5h');
  var elAcctPct5h = document.getElementById('acctPct5h');
  var elAcctBarWk = document.getElementById('acctBarWk');
  var elAcctPctWk = document.getElementById('acctPctWk');
  var elBtnRefreshAccount = document.getElementById('btnRefreshAccount');
  var elAccountMask = document.getElementById('accountMask');
  var elBtnRefreshAccountModal = document.getElementById('btnRefreshAccountModal');
  var elBtnCloseAccount = document.getElementById('btnCloseAccount');
  var elAcctModalSummary = document.getElementById('acctModalSummary');
  var elAcctQuotaGroups = document.getElementById('acctQuotaGroups');
  var elBtnStartOAuth = document.getElementById('btnStartOAuth');
  var elBtnAskLogout = document.getElementById('btnAskLogout');
  var elAcctLogoutConfirm = document.getElementById('acctLogoutConfirm');
  var elBtnConfirmLogout = document.getElementById('btnConfirmLogout');
  var elBtnCancelLogout = document.getElementById('btnCancelLogout');
  var elAcctOAuthBox = document.getElementById('acctOAuthBox');
  var elAcctOAuthLink = document.getElementById('acctOAuthLink');
  var elBtnCopyOAuthUrl = document.getElementById('btnCopyOAuthUrl');
  var elAcctOAuthUrlText = document.getElementById('acctOAuthUrlText');
  var elAcctOAuthCode = document.getElementById('acctOAuthCode');
  var elBtnSubmitOAuthCode = document.getElementById('btnSubmitOAuthCode');
  var elBtnCancelOAuth = document.getElementById('btnCancelOAuth');
  var elAcctOAuthStatus = document.getElementById('acctOAuthStatus');

  var accountState = {
    data: null,
    loading: false,
    networkError: '',
    loginSessionId: '',
    authUrl: ''
  };

  function getQuotaLevelClass(pct) {
    if (pct === null || pct === undefined || isNaN(pct)) return '';
    if (pct <= 5) return 'danger';
    if (pct <= 15) return 'warn';
    return '';
  }

  function formatAccountAvatarLetter(email, signedIn) {
    if (!signedIn) return '?';
    var s = String(email || '').trim();
    if (!s) return 'G';
    return s.charAt(0).toUpperCase();
  }

  function formatResetCountdown(isoStr) {
    if (!isoStr) return '满额 / 无需重置';
    var ts = Date.parse(isoStr);
    if (isNaN(ts)) return '重置时间：' + isoStr;
    var diffMs = ts - Date.now();
    var dt = new Date(ts);
    var pad = function(n) { return n < 10 ? ('0' + n) : String(n); };
    var localStr = (dt.getMonth() + 1) + '-' + pad(dt.getDate()) + ' ' + pad(dt.getHours()) + ':' + pad(dt.getMinutes());
    if (diffMs <= 0) return '即将重置（' + localStr + '）';
    var totalMin = Math.ceil(diffMs / 60000);
    var days = Math.floor(totalMin / 1440);
    var hours = Math.floor((totalMin % 1440) / 60);
    var mins = totalMin % 60;
    var parts = [];
    if (days > 0) parts.push(days + 'd');
    if (hours > 0) parts.push(hours + 'h');
    if (days === 0) parts.push(mins + 'm');
    return parts.join(' ') + ' 后重置（' + localStr + '）';
  }

  function setAccountLoadingUi(isLoading) {
    accountState.loading = isLoading;
    if (elBtnRefreshAccount) {
      if (isLoading) elBtnRefreshAccount.classList.add('loading');
      else elBtnRefreshAccount.classList.remove('loading');
    }
    if (elBtnRefreshAccountModal) {
      elBtnRefreshAccountModal.disabled = isLoading;
      elBtnRefreshAccountModal.textContent = isLoading ? '刷新中...' : '↻ 刷新';
    }
  }

  function renderAccountSidebarCard() {
    if (!elAcctCardBtn) return;
    var d = accountState.data;
    elAcctCardBtn.classList.remove('warn', 'danger');
    if (!d) {
      if (elAcctAvatar) { elAcctAvatar.textContent = 'G'; elAcctAvatar.className = 'acct-avatar'; }
      if (accountState.networkError) {
        if (elAcctName) elAcctName.textContent = accountState.loading ? '重新连接中...' : '网关重连中';
        if (elAcctSub) elAcctSub.textContent = '网络波动，连上后自动恢复（点 ↻ 重试）';
        if (elAcctMiniBars) elAcctMiniBars.style.display = 'none';
        if (elAcctCollapsedPct) { elAcctCollapsedPct.textContent = '重连'; elAcctCollapsedPct.className = 'acct-collapsed-pct warn'; }
        elAcctCardBtn.classList.add('warn');
        return;
      }
      if (elAcctName) elAcctName.textContent = accountState.loading ? '检测账号中...' : '点击查看额度';
      if (elAcctSub) elAcctSub.textContent = 'Gemini 实时额度';
      if (elAcctCollapsedPct) { elAcctCollapsedPct.textContent = '--%'; elAcctCollapsedPct.className = 'acct-collapsed-pct muted'; }
      return;
    }

    var signedIn = !!d.signedIn;
    if (elAcctAvatar) {
      elAcctAvatar.textContent = formatAccountAvatarLetter(d.email, signedIn);
      elAcctAvatar.className = signedIn ? 'acct-avatar' : 'acct-avatar signed-out';
    }
    if (!signedIn) {
      if (elAcctName) elAcctName.textContent = d.cliAvailable === false ? 'CLI 不可用' : '未登录账号';
      if (elAcctSub) elAcctSub.textContent = d.cliError || '点击立即 OAuth 登录';
      if (elAcctMiniBars) elAcctMiniBars.style.display = 'none';
      if (elAcctCollapsedPct) { elAcctCollapsedPct.textContent = '未登'; elAcctCollapsedPct.className = 'acct-collapsed-pct danger'; }
      elAcctCardBtn.classList.add('danger');
      return;
    }

    if (elAcctName) elAcctName.textContent = d.email || '已登录账号';
    if (elAcctMiniBars) elAcctMiniBars.style.display = 'flex';

    var g5 = d.gemini && d.gemini.fiveHour ? d.gemini.fiveHour : null;
    var gw = d.gemini && d.gemini.weekly ? d.gemini.weekly : null;
    var p5 = g5 && g5.percent !== null && g5.percent !== undefined ? g5.percent : null;
    var pw = gw && gw.percent !== null && gw.percent !== undefined ? gw.percent : null;
    var lvl5 = getQuotaLevelClass(p5);
    var lvlw = getQuotaLevelClass(pw);
    var worstLvl = (lvl5 === 'danger' || lvlw === 'danger') ? 'danger' : ((lvl5 === 'warn' || lvlw === 'warn') ? 'warn' : '');

    if (worstLvl) elAcctCardBtn.classList.add(worstLvl);
    if (elAcctSub) {
      if (!d.usageAvailable) {
        elAcctSub.textContent = d.usageError || '额度暂不可用';
      } else if (worstLvl === 'danger') {
        elAcctSub.textContent = '⚠ Gemini 额度告急，点击切号';
      } else if (worstLvl === 'warn') {
        elAcctSub.textContent = '⚠ Gemini 额度偏低';
      } else {
        elAcctSub.textContent = d.provider || 'Google OAuth';
      }
    }

    var RING_CIRCUMFERENCE = 91.11;
    function updateQuotaRing(ringEl, valEl, pct, lvl) {
      var num = (pct !== null && pct !== undefined && !isNaN(Number(pct))) ? Math.max(0, Math.min(100, Number(pct))) : null;
      if (ringEl) {
        var offset = num !== null ? (RING_CIRCUMFERENCE * (1 - num / 100)) : RING_CIRCUMFERENCE;
        ringEl.style.strokeDashoffset = offset.toFixed(2);
        ringEl.setAttribute('class', 'acct-ring-fg' + (lvl ? (' ' + lvl) : ''));
      }
      if (valEl) {
        valEl.textContent = num !== null ? (num + '%') : '--%';
        valEl.className = 'acct-ring-val' + (lvl ? (' ' + lvl) : '');
      }
    }
    updateQuotaRing(elAcctBar5h, elAcctPct5h, p5, lvl5);
    updateQuotaRing(elAcctBarWk, elAcctPctWk, pw, lvlw);
    if (modelPopState.open) renderModelPicker();

    if (elAcctCollapsedPct) {
      var minPct = (p5 !== null && pw !== null) ? Math.min(p5, pw) : (p5 !== null ? p5 : pw);
      elAcctCollapsedPct.textContent = minPct !== null ? ('G ' + minPct + '%') : 'G --%';
      elAcctCollapsedPct.className = 'acct-collapsed-pct' + (worstLvl ? (' ' + worstLvl) : (minPct === null ? ' muted' : ''));
    }
  }

  function renderAccountModalContent() {
    if (!elAcctModalSummary || !elAcctQuotaGroups) return;
    var d = accountState.data;
    if (!d) {
      elAcctModalSummary.innerHTML = accountState.networkError
        ? ('<span style="font-size:12.5px;color:#fbbf24">暂时无法连接网关：' + escHtml(accountState.networkError) + '（请点击右上角「刷新」重试）</span>')
        : '<span style="font-size:12.5px;color:#94a3b8">正在读取官方 agy 账号与实时额度...</span>';
      elAcctQuotaGroups.innerHTML = '';
      return;
    }

    var signedIn = !!d.signedIn;
    var avatarLetter = formatAccountAvatarLetter(d.email, signedIn);
    var emailText = signedIn ? (d.email || '已登录（未返回邮箱）') : '尚未登录账号';
    var providerText = signedIn
      ? ((d.provider || 'Google OAuth') + (d.fetchedAt ? (' · 更新于 ' + new Date(d.fetchedAt).toLocaleTimeString()) : ''))
      : (d.cliError || '请点击下方按钮完成无浏览器 OAuth 登录');

    elAcctModalSummary.innerHTML =
      '<span class="acct-avatar' + (signedIn ? '' : ' signed-out') + '">' + escHtml(avatarLetter) + '</span>' +
      '<div class="acct-modal-meta">' +
        '<div class="acct-modal-email">' + escHtml(emailText) + '</div>' +
        '<div class="acct-modal-provider">' + escHtml(providerText) + '</div>' +
      '</div>' +
      '<span class="acct-status-pill' + (signedIn ? '' : ' signed-out') + '">' + (signedIn ? '已登录' : '未登录') + '</span>';

    if (elBtnAskLogout) {
      elBtnAskLogout.style.display = signedIn ? '' : 'none';
    }

    if (!signedIn) {
      elAcctQuotaGroups.innerHTML = '<div class="acct-quota-group"><div class="acct-quota-group-desc">当前未登录 agy 账号，登录后将自动显示 Gemini 与 Claude/GPT 全分组实时剩余额度与重置倒计时。</div></div>';
      return;
    }

    var groups = Array.isArray(d.groups) ? d.groups : [];
    if (groups.length === 0) {
      elAcctQuotaGroups.innerHTML = '<div class="acct-quota-group"><div class="acct-quota-group-desc">' + escHtml(d.usageError || '暂未获取到模型额度分组，请点击右上角「刷新」重试。') + '</div></div>';
      return;
    }

    var html = [];
    for (var i = 0; i < groups.length; i++) {
      var grp = groups[i];
      html.push('<div class="acct-quota-group">');
      html.push('<div class="acct-quota-group-head"><span class="acct-quota-group-title">' + escHtml(grp.name) + '</span></div>');
      if (grp.description) {
        html.push('<div class="acct-quota-group-desc">' + escHtml(grp.description) + '</div>');
      }
      var buckets = Array.isArray(grp.buckets) ? grp.buckets : [];
      for (var j = 0; j < buckets.length; j++) {
        var b = buckets[j];
        var pct = b.percent !== null && b.percent !== undefined ? b.percent : 0;
        var lvl = getQuotaLevelClass(b.percent);
        var label = b.window === '5h' ? '5 小时窗口剩余' : (b.window === 'weekly' ? '本周额度剩余' : (b.name || b.id));
        html.push('<div class="acct-quota-row">');
        html.push(
          '<div class="acct-quota-row-top">' +
            '<span class="acct-quota-row-name">' + escHtml(label) + '</span>' +
            '<span class="acct-quota-row-pct' + (lvl ? (' ' + lvl) : '') + '">' + (b.percent !== null && b.percent !== undefined ? (pct + '%') : '--%') + '</span>' +
          '</div>'
        );
        html.push('<div class="acct-bar-track acct-quota-bar-lg"><span class="acct-bar-fill' + (lvl ? (' ' + lvl) : '') + '" style="width:' + pct + '%"></span></div>');
        html.push('<div class="acct-quota-reset">' + escHtml(formatResetCountdown(b.resetTime)) + '</div>');
        html.push('</div>');
      }
      html.push('</div>');
    }
    elAcctQuotaGroups.innerHTML = html.join('');
  }

  function loadAccountStatus(forceRefresh) {
    setAccountLoadingUi(true);
    var url = forceRefresh ? '/ag/api/account/status?refresh=1' : '/ag/api/account/status';
    return api('GET', url).then(function(data) {
      accountState.networkError = '';
      accountState.data = data;
      renderAccountSidebarCard();
      renderAccountModalContent();
      return data;
    }).catch(function(err) {
      // 网络波动或 ngrok 拦截页导致请求失败时，绝不误报为「CLI 不可用」，保留旧有效数据并在网关恢复后自动重拉
      accountState.networkError = (err && err.message) || '网络波动，暂无法获取账号状态';
      renderAccountSidebarCard();
      renderAccountModalContent();
    }).then(function(res) {
      setAccountLoadingUi(false);
      return res;
    });
  }

  function setOAuthStatusText(text, cls) {
    if (!elAcctOAuthStatus) return;
    elAcctOAuthStatus.textContent = text || '';
    elAcctOAuthStatus.className = 'acct-oauth-status' + (cls ? (' ' + cls) : '');
  }

  function resetOAuthPanelUi() {
    accountState.loginSessionId = '';
    accountState.authUrl = '';
    if (elAcctOAuthBox) elAcctOAuthBox.style.display = 'none';
    if (elAcctOAuthCode) elAcctOAuthCode.value = '';
    if (elAcctOAuthUrlText) elAcctOAuthUrlText.textContent = '';
    setOAuthStatusText('', '');
  }

  function openAccountModal(open) {
    if (!elAccountMask) return;
    if (open) {
      if (elAcctLogoutConfirm) elAcctLogoutConfirm.style.display = 'none';
      elAccountMask.classList.add('open');
      renderAccountModalContent();
      if (!accountState.data) loadAccountStatus(false);
    } else {
      elAccountMask.classList.remove('open');
      if (elAcctLogoutConfirm) elAcctLogoutConfirm.style.display = 'none';
    }
  }

  if (elAcctCardBtn) {
    elAcctCardBtn.addEventListener('click', function() { openAccountModal(true); });
    elAcctCardBtn.addEventListener('keydown', function(ev) {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        openAccountModal(true);
      }
    });
  }
  if (elBtnRefreshAccount) {
    elBtnRefreshAccount.addEventListener('click', function(ev) {
      ev.stopPropagation();
      loadAccountStatus(true).then(function() { showToast('已刷新账号与实时额度'); });
    });
  }
  if (elBtnRefreshAccountModal) {
    elBtnRefreshAccountModal.addEventListener('click', function() {
      loadAccountStatus(true).then(function() { showToast('已刷新实时额度'); });
    });
  }
  if (elBtnCloseAccount) {
    elBtnCloseAccount.addEventListener('click', function() { openAccountModal(false); });
  }
  if (elAccountMask) {
    elAccountMask.addEventListener('click', function(ev) {
      if (ev.target === elAccountMask) openAccountModal(false);
    });
  }
  if (elBtnAskLogout) {
    elBtnAskLogout.addEventListener('click', function() {
      if (elAcctLogoutConfirm) elAcctLogoutConfirm.style.display = 'flex';
    });
  }
  if (elBtnCancelLogout) {
    elBtnCancelLogout.addEventListener('click', function() {
      if (elAcctLogoutConfirm) elAcctLogoutConfirm.style.display = 'none';
    });
  }
  if (elBtnConfirmLogout) {
    elBtnConfirmLogout.addEventListener('click', function() {
      elBtnConfirmLogout.disabled = true;
      api('POST', '/ag/api/account/logout', {}).then(function(res) {
        if (elAcctLogoutConfirm) elAcctLogoutConfirm.style.display = 'none';
        resetOAuthPanelUi();
        if (res && res.status) {
          accountState.data = res.status;
          renderAccountSidebarCard();
          renderAccountModalContent();
        } else {
          loadAccountStatus(true);
        }
        showToast('已退出当前账号');
      }).catch(function(err) {
        showToast('退出失败：' + ((err && err.message) || '未知错误'));
      }).then(function() {
        elBtnConfirmLogout.disabled = false;
      });
    });
  }
  if (elBtnStartOAuth) {
    elBtnStartOAuth.addEventListener('click', function() {
      if (elAcctLogoutConfirm) elAcctLogoutConfirm.style.display = 'none';
      elBtnStartOAuth.disabled = true;
      if (elAcctOAuthBox) elAcctOAuthBox.style.display = 'flex';
      setOAuthStatusText('正在向官方 agy 请求无浏览器 OAuth 登录链接...', '');
      api('POST', '/ag/api/account/login/start', {}).then(function(res) {
        if (res && res.ok && res.authUrl) {
          accountState.loginSessionId = res.loginSessionId || '';
          accountState.authUrl = res.authUrl;
          if (elAcctOAuthLink) elAcctOAuthLink.href = res.authUrl;
          if (elAcctOAuthUrlText) elAcctOAuthUrlText.textContent = res.authUrl;
          setOAuthStatusText('链接已就绪（5 分钟内有效），完成授权后请粘贴授权码并提交。', '');
        } else {
          setOAuthStatusText((res && (res.message || res.error)) || '获取登录链接失败', 'err');
        }
      }).catch(function(err) {
        var msg = (err && err.message) || '发起登录失败';
        setOAuthStatusText(msg, 'err');
      }).then(function() {
        elBtnStartOAuth.disabled = false;
      });
    });
  }
  if (elBtnCopyOAuthUrl) {
    elBtnCopyOAuthUrl.addEventListener('click', function() {
      if (!accountState.authUrl) return;
      copyText(accountState.authUrl, '已复制官方 OAuth 登录链接');
    });
  }
  if (elBtnSubmitOAuthCode) {
    elBtnSubmitOAuthCode.addEventListener('click', function() {
      var codeVal = elAcctOAuthCode ? elAcctOAuthCode.value.trim() : '';
      if (!codeVal) {
        setOAuthStatusText('请先粘贴 Google 页面显示的授权码', 'err');
        return;
      }
      elBtnSubmitOAuthCode.disabled = true;
      setOAuthStatusText('正在提交授权码并验证账号...', '');
      api('POST', '/ag/api/account/login/code', {
        loginSessionId: accountState.loginSessionId,
        code: codeVal
      }).then(function(res) {
        if (res && res.ok) {
          setOAuthStatusText('登录成功！已自动刷新账号与实时额度。', 'ok');
          if (res.status) {
            accountState.data = res.status;
            renderAccountSidebarCard();
            renderAccountModalContent();
          } else {
            loadAccountStatus(true);
          }
          showToast('账号登录成功');
          setTimeout(function() { resetOAuthPanelUi(); }, 900);
        } else {
          setOAuthStatusText((res && (res.message || res.error)) || '授权码校验失败', 'err');
        }
      }).catch(function(err) {
        setOAuthStatusText((err && err.message) || '提交授权码失败', 'err');
      }).then(function() {
        elBtnSubmitOAuthCode.disabled = false;
      });
    });
  }
  if (elBtnCancelOAuth) {
    elBtnCancelOAuth.addEventListener('click', function() {
      api('POST', '/ag/api/account/login/cancel', {}).catch(function() {}).then(function() {
        resetOAuthPanelUi();
        showToast('已取消本次登录');
      });
    });
  }

  // 初始化
  loadDrawerPrefs();
  setDrawerCollapsed(state.drawerCollapsed);
  setDrawerTab(state.drawerTab);
  loadAccountStatus(false);
  setInterval(function() {
    if (!document.hidden && !accountState.loading) {
      loadAccountStatus(false);
    }
  }, 5 * 60 * 1000);
  api('GET', '/ag/api/status?includeDesktop=0').then(function(st) {
    state.status = st;
    if (Array.isArray(st.harnesses)) state.harnesses = st.harnesses;
    if (st.defaultHarness) state.defaultHarness = st.defaultHarness;
    state.experimentMode = Boolean(st.experimentMode);
    state.experimentLabel = st.experimentLabel || '';
    renderExperimentBanner();
    if (st.readState) mergeServerReadState(st.readState);
    if (st.pendingReload) renderPendingReloadBanner(st.pendingReload);
    state.projects = st.projects || [];
    if (Array.isArray(st.workspaces)) state.workspaces = st.workspaces;
    if (st.defaultWorkspaceId) state.defaultWorkspaceId = st.defaultWorkspaceId;
    if (Array.isArray(st.studios)) state.studios = st.studios;
    updateBusBadge(st.busCounts);
    updateAutoDriverBanner(st.autoDriver);
    updateHeader();
    loadModels();
    setInterval(function() {
      api('GET', '/ag/api/auto-driver/status').then(function(d) {
        markServerConnected();
        if (d && d.state) updateAutoDriverBanner(d.state);
      }).catch(function(){
        scheduleServerDisconnected('正在重连本地网关 (dsh-remote)...');
      });
      refreshLists();
    }, 8000);
    return refreshLists();
  }).then(function() {
    var params = new URLSearchParams(location.search);
    if (params.get('bus') === '1') {
      openBusModal(true);
    }
    var reqConv = params.get('conv');
    var reqProj = params.get('project');
    var reqSource = params.get('source') || '';
    if (reqConv) {
      createAndOpenSession({
        projectId: reqProj || '',
        conversationId: reqConv,
        source: reqSource === 'app' || reqSource === 'cli' ? reqSource : undefined
      });
      return;
    }
    if (reqProj) {
      for (var i = 0; i < state.sessions.length; i++) {
        if (state.sessions[i].projectId === reqProj) {
          connectSession(state.sessions[i].id);
          return;
        }
      }
      var deskMatch = findLatestDesktopForProject(reqProj);
      if (deskMatch) {
        createAndOpenSession({
          projectId: reqProj,
          conversationId: deskMatch.id,
          source: 'app',
          title: deskMatch.title
        });
        return;
      }
      createAndOpenSession({ projectId: reqProj });
      return;
    }
    var lastId = '';
    try { lastId = localStorage.getItem('ag_last_session') || ''; } catch (e) {}
    if (lastId) {
      for (var j = 0; j < state.sessions.length; j++) {
        if (state.sessions[j].id === lastId) { connectSession(lastId); return; }
      }
    }
    if (state.sessions.length > 0) {
      connectSession(state.sessions[0].id);
    } else {
      renderChat(true);
      openDrawer(true);
    }
  }).catch(function(err) {
    elHdrSub.textContent = '初始化失败：' + err.message;
    elHdrDot.className = 'dot err';
    markServerDisconnected('正在重连本地网关 (dsh-remote)...');
  });
})();
