(function(global) {
  'use strict';

  function createAccountUiController(deps) {
    var api = deps.api;
    var showToast = deps.showToast;
    var escHtml = deps.escHtml;
    var copyText = deps.copyText;
    var getActiveEngine = typeof deps.getActiveEngine === 'function' ? deps.getActiveEngine : function() { return 'agy'; };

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
    var activeEng = String(getActiveEngine() || 'agy').toLowerCase();
    elAcctCardBtn.classList.remove('warn', 'danger');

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

    // 仅 agy（Gemini 订阅）与 codex（ChatGPT/Codex 订阅）显示订阅额度圆环；
    // DeepSeek (dsh) 及直连按量 API 不显示额度圆环（Token 与缓存信息已在会话消息内展示）。
    if (activeEng !== 'agy' && activeEng !== 'codex') {
      var metaMap = {
        'dsh': { icon: '🌊', name: 'DeepSeek (DSH)', sub: '无订阅额度 · 点看 AGY/Codex', short: 'DSH' },
        'openai-compat': { icon: '🌐', name: 'OpenAI API', sub: '按量直连 · 点看 AGY/Codex', short: 'API' },
        'openai-responses': { icon: '🧩', name: 'Responses API', sub: '按量直连 · 点看 AGY/Codex', short: 'RSP' },
        'anthropic': { icon: '🧠', name: 'Claude API', sub: '按量直连 · 点看 AGY/Codex', short: 'CLD' }
      };
      var meta = metaMap[activeEng] || { icon: '🔌', name: activeEng.toUpperCase(), sub: '无订阅额度 · 点看 AGY/Codex', short: 'API' };
      if (elAcctAvatar) { elAcctAvatar.textContent = meta.icon; elAcctAvatar.className = 'acct-avatar'; }
      if (elAcctName) elAcctName.textContent = meta.name;
      if (elAcctSub) elAcctSub.textContent = meta.sub;
      if (elAcctMiniBars) elAcctMiniBars.style.display = 'none';
      if (elAcctCollapsedPct) { elAcctCollapsedPct.textContent = meta.short; elAcctCollapsedPct.className = 'acct-collapsed-pct muted'; }
      return;
    }

    if (activeEng === 'codex') {
      var cx = d && d.codex ? d.codex : null;
      if (elAcctAvatar) {
        elAcctAvatar.textContent = '⚡';
        elAcctAvatar.className = (cx && cx.signedIn) ? 'acct-avatar' : 'acct-avatar signed-out';
      }
      if (!cx) {
        if (elAcctName) elAcctName.textContent = accountState.loading ? '读取 Codex 额度...' : 'Codex 订阅';
        if (elAcctSub) elAcctSub.textContent = '点击查看 AGY / Codex 额度';
        if (elAcctMiniBars) elAcctMiniBars.style.display = 'none';
        if (elAcctCollapsedPct) { elAcctCollapsedPct.textContent = 'C --%'; elAcctCollapsedPct.className = 'acct-collapsed-pct muted'; }
        return;
      }
      var planLabel = cx.planType ? ('Codex · ' + cx.planType.charAt(0).toUpperCase() + cx.planType.slice(1)) : 'Codex 订阅';
      if (elAcctName) elAcctName.textContent = planLabel;
      if (!cx.usageAvailable) {
        if (elAcctSub) elAcctSub.textContent = cx.model ? (cx.model + ' · 尚无本地快照') : (cx.note || '尚无本地额度快照');
        if (elAcctMiniBars) elAcctMiniBars.style.display = 'none';
        if (elAcctCollapsedPct) { elAcctCollapsedPct.textContent = 'CDX'; elAcctCollapsedPct.className = 'acct-collapsed-pct muted'; }
        return;
      }
      if (elAcctMiniBars) elAcctMiniBars.style.display = 'flex';
      var cp5 = cx.fiveHour && cx.fiveHour.percent !== null && cx.fiveHour.percent !== undefined ? cx.fiveHour.percent : null;
      var cpw = cx.weekly && cx.weekly.percent !== null && cx.weekly.percent !== undefined ? cx.weekly.percent : null;
      var clvl5 = getQuotaLevelClass(cp5);
      var clvlw = getQuotaLevelClass(cpw);
      var cWorst = (clvl5 === 'danger' || clvlw === 'danger') ? 'danger' : ((clvl5 === 'warn' || clvlw === 'warn') ? 'warn' : '');
      if (cWorst) elAcctCardBtn.classList.add(cWorst);
      if (elAcctSub) {
        if (cWorst === 'danger') elAcctSub.textContent = '⚠ Codex 额度告急';
        else if (cWorst === 'warn') elAcctSub.textContent = '⚠ Codex 额度偏低';
        else elAcctSub.textContent = cx.model || cx.limitName || 'ChatGPT OAuth';
      }
      updateQuotaRing(elAcctBar5h, elAcctPct5h, cp5, clvl5);
      updateQuotaRing(elAcctBarWk, elAcctPctWk, cpw, clvlw);
      if (elAcctCollapsedPct) {
        var cMin = (cp5 !== null && cpw !== null) ? Math.min(cp5, cpw) : (cp5 !== null ? cp5 : cpw);
        elAcctCollapsedPct.textContent = cMin !== null ? ('C ' + cMin + '%') : 'C --%';
        elAcctCollapsedPct.className = 'acct-collapsed-pct' + (cWorst ? (' ' + cWorst) : (cMin === null ? ' muted' : ''));
      }
      return;
    }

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

    updateQuotaRing(elAcctBar5h, elAcctPct5h, p5, lvl5);
    updateQuotaRing(elAcctBarWk, elAcctPctWk, pw, lvlw);
    if (deps.onQuotaUpdated) deps.onQuotaUpdated();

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
    var groups = Array.isArray(d.groups) ? d.groups : [];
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

    var html = [];
    if (!signedIn) {
      html.push('<div class="acct-quota-group"><div class="acct-quota-group-desc">当前未登录 agy 账号，登录后将自动显示 Gemini 与 Claude/GPT 全分组实时剩余额度与重置倒计时。</div></div>');
    } else if (groups.length === 0) {
      html.push('<div class="acct-quota-group"><div class="acct-quota-group-desc">' + escHtml(d.usageError || '暂未获取到模型额度分组，请点击右上角「刷新」重试。') + '</div></div>');
    } else {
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
    }

    // 附加 Codex 订阅额度分组（若本机检测到 Codex 订阅/本地快照）
    var cx = d.codex;
    if (cx && (cx.available || cx.usageAvailable)) {
      html.push('<div class="acct-quota-group">');
      var cxTitle = '⚡ OpenAI Codex' + (cx.planType ? ('（' + cx.planType.toUpperCase() + ' 订阅）') : ' 订阅');
      html.push('<div class="acct-quota-group-head"><span class="acct-quota-group-title">' + escHtml(cxTitle) + '</span></div>');
      var cxDesc = cx.note || (cx.model ? ('默认模型：' + cx.model) : '');
      if (cxDesc) html.push('<div class="acct-quota-group-desc">' + escHtml(cxDesc) + '</div>');
      var cxRows = [];
      if (cx.fiveHour) cxRows.push({ label: '5 小时窗口剩余', item: cx.fiveHour });
      if (cx.weekly) cxRows.push({ label: '本周额度剩余', item: cx.weekly });
      for (var ci = 0; ci < cxRows.length; ci++) {
        var cRow = cxRows[ci];
        var cPct = cRow.item.percent !== null && cRow.item.percent !== undefined ? cRow.item.percent : 0;
        var cLvl = getQuotaLevelClass(cRow.item.percent);
        html.push('<div class="acct-quota-row">');
        html.push(
          '<div class="acct-quota-row-top">' +
            '<span class="acct-quota-row-name">' + escHtml(cRow.label) + '</span>' +
            '<span class="acct-quota-row-pct' + (cLvl ? (' ' + cLvl) : '') + '">' + cPct + '%</span>' +
          '</div>'
        );
        html.push('<div class="acct-bar-track acct-quota-bar-lg"><span class="acct-bar-fill' + (cLvl ? (' ' + cLvl) : '') + '" style="width:' + cPct + '%"></span></div>');
        html.push('<div class="acct-quota-reset">' + escHtml(cRow.item.resetExpired ? '已过重置时间（待下次 Codex 对话刷新）' : formatResetCountdown(cRow.item.resetTime)) + '</div>');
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


    return {
      state: accountState,
      getQuotaLevelClass: getQuotaLevelClass,
      formatAccountAvatarLetter: formatAccountAvatarLetter,
      formatResetCountdown: formatResetCountdown,
      renderAccountSidebarCard: renderAccountSidebarCard,
      renderAccountModalContent: renderAccountModalContent,
      loadAccountStatus: loadAccountStatus,
      openAccountModal: openAccountModal
    };
  }

  global.AgAccountUi = { create: createAccountUiController };
})(window);
