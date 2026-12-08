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
    var scopeDesc = (sc.ticketIds && sc.ticketIds.length) ? ('白名单[' + sc.ticketIds.join(',') + ']') : ('范围=' + (sc.priorityFilter || 'ALL'));
    elMeta.textContent = (st.runId ? ('[' + st.runId + ' · ' + (st.initiator || 'HUMAN') + '] ') : '') +
      '验收=' + reviewRole + ' · ' +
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
  refresh();
  refreshMem();
  setInterval(refresh, 8000);
})();
