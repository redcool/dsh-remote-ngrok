(function(){
  var elPill = document.getElementById('adStatusPill');
  var elStop = document.getElementById('adStopBtn');
  var elStart = document.getElementById('adStartBtn');
  var elRefresh = document.getElementById('adRefreshBtn');
  var elNotice = document.getElementById('adNotice');
  var elMeta = document.getElementById('adMetaLine');
  var elLogs = document.getElementById('adLogs');
  var elMission = document.getElementById('adMission');
  var elReviewRole = document.getElementById('adReviewRole');
  var elTargetModel = document.getElementById('adTargetModel');
  var elMode = document.getElementById('adMode');
  var elPriorityFilter = document.getElementById('adPriorityFilter');
  var elTicketIds = document.getElementById('adTicketIds');
  var elMaxTotal = document.getElementById('adMaxTotal');
  var elMaxRetry = document.getElementById('adMaxRetry');
  var elMaxConc = document.getElementById('adMaxConc');

  function esc(s){return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
  function api(m,u,b){
    return fetch(u,{method:m,credentials:'same-origin',headers:b?{'Content-Type':'application/json'}:{},body:b?JSON.stringify(b):undefined})
      .then(function(r){return r.json().then(function(d){if(!r.ok)throw new Error(d.error||('HTTP '+r.status));return d;});});
  }
  function render(data){
    var st = data && data.state ? data.state : {};
    var s = st.status || 'IDLE';
    var modeTxt = st.effectiveMode === 'night' ? '🌙夜班' : '☀️白班';
    var cnt = st.counters || {};
    var lim = st.limits || {};
    if (s === 'RUNNING') {
      elPill.textContent = '🟢 自治运行中（第 ' + (cnt.round || 0) + ' 轮 · ' + modeTxt + '）';
      elPill.style.background = '#16422c'; elPill.style.color = '#6ef2b1';
      elStop.style.display = 'inline-block';
      elStart.disabled = true;
    } else if (s === 'GOAL_SATISFIED') {
      elPill.textContent = '🎉 已达标停机 · 请验收';
      elPill.style.background = '#174231'; elPill.style.color = '#7cf7c1';
      elStop.style.display = 'none';
      elStart.disabled = false;
    } else if (s === 'PAUSED_WAITING_HUMAN') {
      elPill.textContent = '🟡 暂停等待人类拍板';
      elPill.style.background = '#573c12'; elPill.style.color = '#fde047';
      elStop.style.display = 'none';
      elStart.disabled = false;
    } else if (s === 'FUSE_TRIPPED' || s === 'REDLINE_STOP' || s === 'STOPPED_BY_HUMAN') {
      elPill.textContent = '🔴 ' + (s === 'REDLINE_STOP' ? '红线强停' : (s === 'FUSE_TRIPPED' ? '熔断停机' : '已手动急停'));
      elPill.style.background = '#541e25'; elPill.style.color = '#fca5a5';
      elStop.style.display = 'none';
      elStart.disabled = false;
    } else {
      elPill.textContent = '⚪ 待命（当前时段：' + modeTxt + '）';
      elPill.style.background = '#1e3561'; elPill.style.color = '#8cb4ff';
      elStop.style.display = 'none';
      elStart.disabled = false;
    }

    var activeNames = (st.activeDispatches || []).map(function(a){return a.roleId + (a.ticketId ? '('+a.ticketId+')' : '');}).join(', ');
    var sc = st.scope || {};
    var reviewRole = st.reviewRoleId || 'PM_Ops';
    if (elReviewRole && s === 'RUNNING' && st.reviewRoleId) elReviewRole.value = st.reviewRoleId;
    if (elTargetModel && s === 'RUNNING' && st.targetModel) {
      var hasOpt = false;
      for (var oi = 0; oi < elTargetModel.options.length; oi++) {
        if (elTargetModel.options[oi].value === st.targetModel) { hasOpt = true; break; }
      }
      if (!hasOpt) {
        var extraOpt = document.createElement('option');
        extraOpt.value = st.targetModel;
        extraOpt.textContent = st.targetModel;
        elTargetModel.appendChild(extraOpt);
      }
      elTargetModel.value = st.targetModel;
    }
    var scopeDesc = (sc.ticketIds && sc.ticketIds.length) ? ('白名单[' + sc.ticketIds.join(',') + ']') : ('范围=' + (sc.priorityFilter || 'ALL'));
    elMeta.textContent = (st.runId ? ('[' + st.runId + ' · ' + (st.initiator || 'HUMAN') + '] ') : '') +
      '验收=' + reviewRole + ' · ' +
      (st.targetModel ? ('模型=' + st.targetModel + ' · ') : '') +
      scopeDesc + ' · 唤醒 ' + (cnt.totalDispatches || 0) + '/' + (lim.maxTotalDispatches || 8) +
      ' · 连续异常 ' + (cnt.consecutiveFailures || 0) + '/' + (lim.maxConsecutiveFailures || 2) +
      (activeNames ? (' · 运行中: ' + activeNames) : '') +
      (st.mission ? (' · 目标: ' + st.mission) : '');

    elNotice.className = 'driver-notice';
    if (st.humanNotice || st.pmSummary) {
      var cls = s === 'GOAL_SATISFIED' ? 'ok' : (s === 'PAUSED_WAITING_HUMAN' ? 'warn' : 'err');
      elNotice.className = 'driver-notice ' + cls;
      elNotice.innerHTML = '<div>' + esc(st.humanNotice || st.stopReason) + '</div>' +
        (st.pmSummary ? ('<div style="margin-top:6px;opacity:.92"><strong>' + esc(reviewRole) + ' 摘要：</strong>' + esc(st.pmSummary) + '</div>') : '');
    }

    var logs = data && data.recentLogs ? data.recentLogs : [];
    if (!logs.length) {
      elLogs.textContent = '暂无自治驱动日志（启动后实时写入 tmp/auto-driver-log.jsonl）。';
    } else {
      elLogs.innerHTML = logs.slice(0, 12).map(function(l){
        return '<div>[' + esc((l.time||'').slice(11)) + '] <b>' + esc(l.event) + '</b> ' +
          esc(l.role || '') + (l.ticketId ? (' ' + esc(l.ticketId)) : '') +
          (l.status ? (' [' + esc(l.status) + ']') : '') +
          (l.reason ? (' — ' + esc(l.reason)) : '') + '</div>';
      }).join('');
    }
  }
  function refresh(){
    api('GET','/ag/api/auto-driver/status').then(render).catch(function(){elPill.textContent='状态读取失败';});
  }
  elStart.addEventListener('click',function(){
    elStart.disabled = true;
    var rawIds = (elTicketIds.value || '').trim();
    api('POST','/ag/api/auto-driver/start',{
      initiator: 'HUMAN',
      reviewRoleId: (elReviewRole && elReviewRole.value) || 'PM_Ops',
      model: (elTargetModel && elTargetModel.value) || '',
      mission: elMission.value.trim(),
      mode: elMode.value,
      priorityFilter: elPriorityFilter.value || 'ALL',
      ticketIds: rawIds ? rawIds.split(/[\s,]+/).filter(Boolean) : [],
      maxTotalDispatches: Number(elMaxTotal.value)||8,
      maxRetriesPerTicket: Number(elMaxRetry.value)||2,
      maxConcurrency: Number(elMaxConc.value)||1
    }).then(render).catch(function(e){alert('启动失败：'+e.message);elStart.disabled=false;});
  });
  elStop.addEventListener('click',function(){
    if (!confirm('确认立即急停有界自治驱动并中断当前自动派发中的会话？')) return;
    api('POST','/ag/api/auto-driver/stop',{reason:'人类在 /hub 触发一键急停'}).then(render).catch(function(e){alert('急停失败：'+e.message);});
  });
  elRefresh.addEventListener('click',refresh);
  function loadTargetModelOptions(){
    if (!elTargetModel) return;
    var fallbackEngines = [
      { id: 'agy', label: 'Antigravity (AGY)' },
      { id: 'dsh', label: 'DeepSeek (DSH)' },
      { id: 'codex', label: 'OpenAI Codex' },
      { id: 'openai-compat', label: 'OpenAI API (直连)' }
    ];
    api('GET', '/ag/api/harnesses')
      .then(function(hData){
        var list = (hData && Array.isArray(hData.harnesses) && hData.harnesses.length) ? hData.harnesses : fallbackEngines;
        return list.map(function(h){ return { id: h.id, label: h.label || h.id }; });
      })
      .catch(function(){ return fallbackEngines; })
      .then(function(engines){
        return Promise.all(engines.map(function(eng){
          return api('GET', '/ag/api/models?engine=' + encodeURIComponent(eng.id))
            .then(function(d){ return { eng: eng, models: (d && Array.isArray(d.models)) ? d.models : [] }; })
            .catch(function(){ return { eng: eng, models: [] }; });
        }));
      })
      .then(function(groups){
        var prev = elTargetModel.value || '';
        var html = '<option value="">沿用各角色会话默认模型</option>';
        for (var gi = 0; gi < groups.length; gi++) {
          var g = groups[gi];
          if (!g.models.length) continue;
          html += '<optgroup label="' + esc(g.eng.label) + '">';
          for (var mi = 0; mi < g.models.length; mi++) {
            var m = g.models[mi];
            if (!m || !m.id) continue;
            html += '<option value="' + esc(m.id) + '">' + esc((m.label || m.id) + (m.group ? (' [' + m.group + ']') : '')) + '</option>';
          }
          html += '</optgroup>';
        }
        elTargetModel.innerHTML = html;
        if (prev) elTargetModel.value = prev;
      });
  }
  loadTargetModelOptions();
  var elMemPill = document.getElementById('memStatusPill');
  var elMemMeta = document.getElementById('memMetaLine');
  var elMemNotice = document.getElementById('memNotice');
  var elMemRunBtn = document.getElementById('memRunBtn');
  var elMemWeeklyBtn = document.getElementById('memWeeklyBtn');
  function renderMem(data){
    if (!elMemPill || !data) return;
    var st = data.state || {};
    var wk = data.weekly || {};
    if (!data.scriptExists) {
      elMemPill.textContent = '⚠ 归档脚本未就绪';
      elMemPill.style.background = '#541e25'; elMemPill.style.color = '#fca5a5';
    } else if (data.running) {
      elMemPill.textContent = '⏳ 归档中...';
      elMemPill.style.background = '#573c12'; elMemPill.style.color = '#fde047';
    } else {
      elMemPill.textContent = st.lastArchivedDate ? ('✅ 已归档至 ' + st.lastArchivedDate) : '⚪ 待首次归档';
      elMemPill.style.background = '#16422c'; elMemPill.style.color = '#6ef2b1';
    }
    var wkTxt = wk.hasSummary ? ('本周 ' + wk.weekKey + ' 摘要已归档') : (wk.remindedThisWeek ? ('本周 ' + wk.weekKey + ' 已提醒 PM') : ('本周 ' + wk.weekKey + ' 摘要待生成'));
    elMemMeta.textContent = wkTxt + (st.lastSummary ? (' · 最近：' + st.lastSummary) : ' · 每日 00:05 后及夜班停机自动归档（零 Token 幂等）');
    if (elMemWeeklyBtn) {
      elMemWeeklyBtn.textContent = wk.hasSummary ? ('📝 本周(' + wk.weekKey + ')摘要已存在 · 再次提醒 PM') : ('📝 提醒 PM 生成本周(' + (wk.weekKey || '') + ')记忆摘要');
    }
  }
  function refreshMem(){
    api('GET','/ag/api/memory/status').then(renderMem).catch(function(){});
  }
  if (elMemRunBtn) {
    elMemRunBtn.addEventListener('click', function(){
      elMemRunBtn.disabled = true;
      elMemNotice.className = 'driver-notice warn';
      elMemNotice.textContent = '正在执行零 Token 长期记忆归档...';
      api('POST','/ag/api/memory/archive',{mode:'today'}).then(function(d){
        elMemRunBtn.disabled = false;
        elMemNotice.className = 'driver-notice ok';
        elMemNotice.textContent = '归档完成（' + (d.date || '') + '）：' + (d.summary || '成功');
        refreshMem();
      }).catch(function(e){
        elMemRunBtn.disabled = false;
        elMemNotice.className = 'driver-notice err';
        elMemNotice.textContent = '归档失败：' + e.message;
      });
    });
  }
  if (elMemWeeklyBtn) {
    elMemWeeklyBtn.addEventListener('click', function(){
      elMemWeeklyBtn.disabled = true;
      api('POST','/ag/api/memory/remind-weekly',{}).then(function(d){
        elMemWeeklyBtn.disabled = false;
        elMemNotice.className = 'driver-notice ok';
        elMemNotice.textContent = '已提醒 ' + (d.targetRole || 'PM') + ' 生成 ' + (d.weekKey || '本周') + ' 记忆摘要（方式：' + (d.deliveredVia || 'session') + '）。';
        refreshMem();
      }).catch(function(e){
        elMemWeeklyBtn.disabled = false;
        elMemNotice.className = 'driver-notice err';
        elMemNotice.textContent = '发送提醒失败：' + e.message;
      });
    });
  }
  var elSpawnPill = document.getElementById('spawnStatusPill');
  var elSpawnMeta = document.getElementById('spawnMetaLine');
  var elSpawnNotice = document.getElementById('spawnNotice');
  var elSpawnPlatform = document.getElementById('spawnPlatformSel');
  var elSpawnPreviewBtn = document.getElementById('spawnPreviewBtn');
  var elSpawnRunBtn = document.getElementById('spawnRunBtn');
  var elSpawnLogs = document.getElementById('spawnLogs');

  function renderSpawnResult(data, isAction){
    if (!elSpawnPill || !data) return;
    var miss = Number(data.missingCount) || 0;
    var exist = Number(data.existingCount) || 0;
    var total = Number(data.totalScanned) || 0;
    var created = Number(data.createdCount) || 0;
    var failed = Number(data.failedCount) || 0;
    if (isAction) {
      elSpawnPill.textContent = failed > 0 ? ('⚠ 新建 ' + created + ' · 失败 ' + failed) : ('✅ 已补齐 ' + created + ' 席');
      elSpawnPill.style.background = failed > 0 ? '#573c12' : '#16422c';
      elSpawnPill.style.color = failed > 0 ? '#fde047' : '#6ef2b1';
      elSpawnNotice.className = 'driver-notice ' + (failed > 0 ? 'warn' : 'ok');
      elSpawnNotice.textContent = '补齐完成：扫描 ' + total + ' 席，已有 ' + exist + ' 席，新静默建壳 ' + created + ' 席' + (failed > 0 ? ('，失败/离线 ' + failed + ' 席') : '') + '。';
    } else {
      elSpawnPill.textContent = miss > 0 ? ('缺失 ' + miss + ' / ' + total + ' 席') : ('✅ 全齐（' + exist + '/' + total + '）');
      elSpawnPill.style.background = miss > 0 ? '#573c12' : '#16422c';
      elSpawnPill.style.color = miss > 0 ? '#fde047' : '#6ef2b1';
      elSpawnNotice.className = 'driver-notice';
    }
    if (elSpawnMeta) {
      elSpawnMeta.textContent = '已扫描 ' + total + ' 席（就绪 ' + exist + ' · 缺失 ' + miss + '）· DSH Web RPC：' + (data.dshWebAvailable ? '在线' : '未就绪/无DSH角色');
    }
    if (elSpawnLogs && Array.isArray(data.items)) {
      var notable = data.items.filter(function(it){ return it.status !== 'already-exists'; });
      if (!notable.length) {
        elSpawnLogs.style.display = 'none';
      } else {
        elSpawnLogs.style.display = 'block';
        elSpawnLogs.innerHTML = notable.map(function(it){
          return '<div>[' + esc(it.project || 'core') + '/' + esc(it.engine || it.platform) + '] <b>' + esc(it.roleId) + '</b> (' + esc(it.status) + ')' +
            (it.error ? (' — ' + esc(it.error)) : '') + '</div>';
        }).join('');
      }
    }
  }

  function refreshSpawnPreview(){
    if (!elSpawnPill) return;
    var plat = (elSpawnPlatform && elSpawnPlatform.value) || 'all';
    api('GET', '/ag/api/roles/spawn-missing?platform=' + encodeURIComponent(plat))
      .then(function(d){ renderSpawnResult(d, false); })
      .catch(function(){ if (elSpawnPill) elSpawnPill.textContent = '检测失败'; });
  }

  if (elSpawnPlatform) {
    elSpawnPlatform.addEventListener('change', refreshSpawnPreview);
  }
  if (elSpawnPreviewBtn) {
    elSpawnPreviewBtn.addEventListener('click', refreshSpawnPreview);
  }
  if (elSpawnRunBtn) {
    elSpawnRunBtn.addEventListener('click', function(){
      var plat = (elSpawnPlatform && elSpawnPlatform.value) || 'all';
      elSpawnRunBtn.disabled = true;
      elSpawnNotice.className = 'driver-notice warn';
      elSpawnNotice.textContent = '正在扫描并静默补齐缺失角色会话（0 Token 消耗）...';
      api('POST', '/ag/api/roles/spawn-missing', { platform: plat, dryRun: false })
        .then(function(d){
          elSpawnRunBtn.disabled = false;
          renderSpawnResult(d, true);
        })
        .catch(function(e){
          elSpawnRunBtn.disabled = false;
          elSpawnNotice.className = 'driver-notice err';
          elSpawnNotice.textContent = '补齐失败：' + e.message;
        });
    });
  }

  refresh();
  refreshMem();
  refreshSpawnPreview();
  setInterval(refresh, 8000);
})();
