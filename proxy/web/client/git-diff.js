(function(global) {
  'use strict';

  function createGitDiffController(deps) {
    var state = deps.state;
    var api = deps.api;
    var escHtml = deps.escHtml;
    var showToast = deps.showToast;
    var autoResize = deps.autoResize;
    var updateComposerButtons = deps.updateComposerButtons;
    var getFilesApiBase = deps.getFilesApiBase;
    var openFilesModal = deps.openFilesModal;
    var openWorkspaceFile = deps.openWorkspaceFile;
    var renderCurrentFile = deps.renderCurrentFile;
    var renderFileTree = deps.renderFileTree;
    var saveFileScrollPos = deps.saveFileScrollPos;
    var elFilesMask = deps.elFilesMask;
    var elFileTreeView = deps.elFileTreeView;
    var elFileEditorView = deps.elFileEditorView;
    var elFileCurPath = deps.elFileCurPath;
    var elBtnFileMdToggle = deps.elBtnFileMdToggle;
    var elInput = deps.elInput;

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
      else if (Array.isArray(state.files.cache[''])) renderFileTree();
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


    return {
      state: fileGitState,
      getChangesViewEl: function() { return elFileGitChangesView; },
      normGitRelPath: normGitRelPath,
      findFileGitInfo: findFileGitInfo,
      formatFileGitBadgeText: formatFileGitBadgeText,
      ensureFilesGitUi: ensureFilesGitUi,
      switchFilesTab: switchFilesTab,
      loadWorkspaceGitChanges: loadWorkspaceGitChanges,
      renderUnifiedDiffLines: renderUnifiedDiffLines,
      updateFilePreviewGitControls: updateFilePreviewGitControls,
      toggleCurrentFileDiff: toggleCurrentFileDiff
    };
  }

  global.AgGitDiff = { create: createGitDiffController };
})(window);
