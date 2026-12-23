(function(global) {
  'use strict';

  function createFileTtsController(deps) {
    var state = deps.state;
    var api = deps.api;
    var showToast = deps.showToast;
    var escHtml = deps.escHtml;
    var elFileBody = deps.elFileBody;
    var elBtnFileSearch = deps.elBtnFileSearch;
    var elFileStage = deps.elFileStage;
    var elBtnFileTts = null;
    var elFileTtsBar = null;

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
      elBtnFileTts = btn; if (deps.onBtnReady) deps.onBtnReady(elBtnFileTts, elFileTtsBar);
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
      elFileTtsBar = bar; if (deps.onBtnReady) deps.onBtnReady(elBtnFileTts, elFileTtsBar);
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


    return {
      state: fileTtsState,
      cleanMdChunkClient: cleanMdChunkClient,
      buildTtsSegmentsForCurrentFile: buildTtsSegmentsForCurrentFile,
      updateFileTtsBarUi: updateFileTtsBarUi,
      stopFileTts: stopFileTts,
      startOrToggleFileTts: startOrToggleFileTts,
      ensureFileTtsControls: ensureFileTtsControls
    };
  }

  global.AgFileTts = { create: createFileTtsController };
})(window);
