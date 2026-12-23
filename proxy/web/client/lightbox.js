(function(global) {
  'use strict';

  function createLightboxController(deps) {
    var pushOverlayHistory = deps.pushOverlayHistory;
    var popOverlayHistory = deps.popOverlayHistory;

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


    return {
      state: lightboxState,
      clampLightboxPan: clampLightboxPan,
      applyLightboxTransform: applyLightboxTransform,
      ensureImgLightbox: ensureImgLightbox,
      setLightboxScale: setLightboxScale,
      openImgLightbox: openImgLightbox,
      closeImgLightbox: closeImgLightbox
    };
  }

  global.AgLightbox = { create: createLightboxController };
})(window);
