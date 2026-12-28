(function(global) {
  'use strict';

  function createComposerPickersController(deps) {
    var state = deps.state;
    var api = deps.api;
    var escHtml = deps.escHtml;
    var showToast = deps.showToast;
    var autoResize = deps.autoResize;
    var updateComposerButtons = deps.updateComposerButtons;
    var updateHeader = deps.updateHeader;
    var saveSessionDraft = deps.saveSessionDraft;
    var saveWsExpanded = deps.saveWsExpanded;
    var applySessionSettingsPatch = deps.applySessionSettingsPatch;
    var createAndOpenSession = deps.createAndOpenSession;
    var loadModelsForEngine = deps.loadModelsForEngine;
    var pushLiveMessage = deps.pushLiveMessage;
    var findMsg = deps.findMsg;
    var syncActiveSessionIntoList = deps.syncActiveSessionIntoList;
    var lightboxState = deps.lightboxState;
    var closeImgLightbox = deps.closeImgLightbox;
    var getQuotaLevelClass = deps.getQuotaLevelClass || function(pct) {
      if (pct === null || pct === undefined || isNaN(pct)) return '';
      if (pct <= 15) return 'danger';
      if (pct <= 35) return 'warn';
      return '';
    };
    var elInput = deps.elInput;
    var elSelMode = deps.elSelMode;
    var elSelModel = deps.elSelModel;
    var elBtnHarnessPicker = deps.elBtnHarnessPicker;
    var elBtnModeToggle = deps.elBtnModeToggle;
    var elBtnModelPicker = deps.elBtnModelPicker;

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
    if (!lbl) lbl = id ? id : 'CLI 默认';
    lbl = lbl.replace(/^Gemini 4\s+/i, '').replace(/^Gemini\s+/i, '').replace(/^Claude\s+/i, 'Claude ');
    if (effort && lbl.toLowerCase().indexOf('(' + String(effort).toLowerCase() + ')') < 0) {
      lbl += ' · ' + effort;
    }
    return lbl;
  }

  function formatModelSourceLabel(src) {
    if (src === 'session') return '会话指定';
    if (src === 'role') return '角色默认';
    if (src === 'global') return '全局默认';
    return 'CLI 默认';
  }

  function classifyModelFamily(m) {
    var id = String((m && m.id) || '').toLowerCase();
    var lbl = String((m && m.label) || '').toLowerCase();
    if (id.indexOf('claude') >= 0 || lbl.indexOf('claude') >= 0) return { family: 'Claude 5.5', quotaHint: 'claude' };
    if (id.indexOf('orchestrator') >= 0 || lbl.indexOf('orchestrator') >= 0) return { family: 'Orchestrator', quotaHint: 'gemini' };
    if (id.indexOf('neon') >= 0) return { family: 'Gemini 4 Neon', quotaHint: 'gemini' };
    if (id.indexOf('carbon') >= 0) return { family: 'Gemini 4 Carbon', quotaHint: 'gemini' };
    if (id.indexOf('helium') >= 0 || lbl.indexOf('helium') >= 0) return { family: 'Gemini Helium', quotaHint: 'gemini' };
    if (id.indexOf('hydrogen') >= 0) return { family: 'Gemini 4 Hydrogen', quotaHint: 'gemini' };
    return { family: '其他模型', quotaHint: 'gemini' };
  }

  function lookupQuotaBadgeForHint(hint) {
    var _as = deps.getAccountState ? deps.getAccountState() : null; var d = _as && _as.data;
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
        var effAgyModel = (s && (s.model || s.effectiveModel)) ? (s.model || s.effectiveModel) : curModel;
        var srcAgy = (s && s.modelSource) ? s.modelSource : (effAgyModel ? 'session' : 'cli');
        var agyShort = formatShortModelLabel(effAgyModel, curEffort);
        elBtnModelPicker.textContent = '✦ ' + agyShort + (srcAgy === 'role' ? ' · 角色' : '') + ' ▾';
        elBtnModelPicker.title = '当前生效模型：' + (effAgyModel || 'CLI 默认') + '（来源：' + formatModelSourceLabel(srcAgy) + (curEffort ? (' · 深度 ' + curEffort) : '') + '，点击切换或设为角色默认）';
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
            var chkEl = pop.querySelector('#chkSaveAsRoleDefault');
            var saveRoleDef = Boolean(chkEl && chkEl.checked);
            closeModelPicker();
            if (state.activeId) {
              var patchObj = { model: pickModel };
              if (saveRoleDef) patchObj.saveAsRoleDefault = true;
              var roleLbl = (state.activeSession && (state.activeSession.projectName || state.activeSession.projectId)) || '当前角色';
              var msgTxt = saveRoleDef
                ? (pickModel ? ('已切换并设为「' + roleLbl + '」默认模型：' + formatShortModelLabel(pickModel, '')) : ('已清除「' + roleLbl + '」角色默认模型'))
                : (pickModel ? ('已切换模型：' + formatShortModelLabel(pickModel, '')) : '已恢复跟随角色 / CLI 默认模型');
              applySessionSettingsPatch(patchObj, msgTxt);
            } else {
              elSelModel.value = pickModel;
              updateComposerMetaBar();
            }
            return;
          }
          if (t.id === 'btnSaveCurAsRoleDefault') {
            var actS = state.activeSession;
            if (!state.activeId || !actS || !actS.projectId) return;
            var modelToPin = String(actS.model || actS.effectiveModel || '').trim();
            var pinRoleLbl = actS.projectName || actS.projectId;
            closeModelPicker();
            applySessionSettingsPatch(
              { model: modelToPin, saveAsRoleDefault: true },
              modelToPin ? ('📌 已将「' + formatShortModelLabel(modelToPin, '') + '」设为「' + pinRoleLbl + '」默认模型') : ('已清除「' + pinRoleLbl + '」角色默认模型')
            );
            return;
          }
          var pickEffort = t.getAttribute('data-pick-effort');
          if (pickEffort !== null) {
            var chkEf = pop.querySelector('#chkSaveAsRoleDefault');
            var saveEfRole = Boolean(chkEf && chkEf.checked);
            closeModelPicker();
            if (state.activeId) {
              var efPatch = { effort: pickEffort };
              if (saveEfRole) efPatch.saveAsRoleDefault = true;
              applySessionSettingsPatch(efPatch, '已更新思考深度：' + (pickEffort || '默认'));
            }
            return;
          }
          if (t.id === 'btnApplyCustomModel') {
            var inp = pop.querySelector('#customModelInput');
            var customVal = inp ? String(inp.value || '').trim() : '';
            var chkCustom = pop.querySelector('#chkSaveAsRoleDefault');
            var saveCustomRole = Boolean(chkCustom && chkCustom.checked);
            if (customVal) {
              closeModelPicker();
              if (state.activeId) {
                var cPatch = { model: customVal };
                if (saveCustomRole) cPatch.saveAsRoleDefault = true;
                applySessionSettingsPatch(cPatch, (saveCustomRole ? '📌 已切换并设为角色默认模型：' : '已切换自定义模型：') + customVal);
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

  function buildRoleDefaultBarHtml(s) {
    if (!s || !s.projectId) return '';
    var roleName = s.projectName || s.projectId;
    var curRoleDef = s.roleDefaultModel ? formatShortModelLabel(s.roleDefaultModel, '') : '未设';
    var effM = s.model || s.effectiveModel || '';
    return '<div class="model-role-def-bar">' +
      '<label class="model-role-def-chk" title="勾选后，点击上方任意模型将同步保存到 config.json 作为该角色默认模型">' +
        '<input type="checkbox" id="chkSaveAsRoleDefault">' +
        '<span>📌 同时设为「' + escHtml(roleName) + '」默认（当前：' + escHtml(curRoleDef) + '）</span>' +
      '</label>' +
      (effM ? '<button class="btn sm" id="btnSaveCurAsRoleDefault" type="button" title="将当前生效模型持久化为本角色默认模型">存为默认</button>' : '') +
    '</div>';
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
      dHtml += buildRoleDefaultBarHtml(s);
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
      cHtml += buildRoleDefaultBarHtml(s);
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
      pHtml += buildRoleDefaultBarHtml(s);
      pop.innerHTML = pHtml;
      return;
    }

    var list = Array.isArray(state.models) ? state.models : [];
    var effModel = (s && (s.model || s.effectiveModel)) ? (s.model || s.effectiveModel) : curModel;
    var modelSrc = (s && s.modelSource) ? s.modelSource : (curModel ? 'session' : 'cli');
    var roleDefM = (s && s.roleDefaultModel) ? s.roleDefaultModel : '';

    var groupOrder = ['Gemini 4 Neon', 'Gemini 4 Carbon', 'Gemini Helium', 'Gemini 4 Hydrogen', 'Orchestrator', 'Claude 5.5', '其他模型'];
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

    var headSub = effModel
      ? ('当前：' + formatShortModelLabel(effModel, '') + ' · ' + formatModelSourceLabel(modelSrc))
      : '下轮对话立即生效';
    var html = '<div class="model-pop-head"><span>✦ 切换会话模型</span><span class="model-src-badge">' + escHtml(headSub) + '</span></div>';
    var inheritTitle = roleDefM
      ? ('📌 跟随角色默认（' + formatShortModelLabel(roleDefM, '') + '）')
      : '跟随 CLI / 全局默认';
    html += '<button class="model-opt' + (!curModel ? ' active' : '') + '" type="button" data-pick-model=""><span>' + escHtml(inheritTitle) + '</span><span class="model-opt-id">' + (!curModel ? '✓' : 'inherit') + '</span></button>';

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
        var isInheritedEff = !curModel && effModel === it.id;
        var rowCls = 'model-opt' + (isAct ? ' active' : (isInheritedEff ? ' is-inherited' : ''));
        var idTag = isAct ? '✓ 当前' : (isInheritedEff ? '📌 生效中' : escHtml(it.id));
        html += '<button class="' + rowCls + '" type="button" data-pick-model="' + escHtml(it.id) + '">' +
          '<span>' + escHtml(it.label || it.id) + '</span>' +
          '<span class="model-opt-id">' + idTag + '</span>' +
        '</button>';
      }
    }

    html += buildEffortBarHtml(curEffort);
    html += buildRoleDefaultBarHtml(s);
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


    return {
      slashState: slashState,
      modelPopState: modelPopState,
      harnessPopState: harnessPopState,
      mentionState: mentionState,
      ensureSlashPalette: ensureSlashPalette,
      openSlashPalette: openSlashPalette,
      closeSlashPalette: closeSlashPalette,
      moveSlashSelection: moveSlashSelection,
      applySlashPreset: applySlashPreset,
      renderExperimentBanner: renderExperimentBanner,
      renderDshApprovalBar: renderDshApprovalBar,
      updateComposerMetaBar: updateComposerMetaBar,
      closeHarnessPicker: closeHarnessPicker,
      openNewSessionModal: openNewSessionModal,
      formatShortModelLabel: formatShortModelLabel,
      renderModelPicker: renderModelPicker,
      closeModelPicker: closeModelPicker,
      closeMentionPalette: closeMentionPalette,
      moveMentionSelection: moveMentionSelection,
      applyMentionItem: applyMentionItem,
      detectAndOpenMention: detectAndOpenMention
    };
  }

  global.AgComposerPickers = { create: createComposerPickersController };
})(window);
