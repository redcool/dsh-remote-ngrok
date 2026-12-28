'use strict';

const fs = require('fs');
const path = require('path');

const TEMPLATES_DIR = __dirname;
const templateCache = new Map();

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function readTemplateFile(fileName) {
  const fullPath = path.join(TEMPLATES_DIR, fileName);
  const st = fs.statSync(fullPath);
  const hit = templateCache.get(fullPath);
  if (hit && hit.mtimeMs === st.mtimeMs) return hit.content;
  const content = fs.readFileSync(fullPath, 'utf8');
  templateCache.set(fullPath, { mtimeMs: st.mtimeMs, content });
  return content;
}

function renderTemplate(fileName, vars) {
  const tpl = readTemplateFile(fileName);
  const map = vars || {};
  return tpl.replace(/\{\{([A-Z0-9_]+)\}\}/g, (_, key) => (
    Object.prototype.hasOwnProperty.call(map, key) ? String(map[key]) : ''
  ));
}

function renderHubBusCard({ roleCount, pendingCount, dispatchedCount }) {
  const pillStyle = pendingCount > 0 ? '#6b3e14;color:#fcd34d' : '#1e3561;color:#8cb4ff';
  return (
    '<a class="card" style="border-color:#6b4e1e;background:linear-gradient(135deg,#271f13,#181e2c)" href="/ag?bus=1">' +
    '<div class="row"><strong>📬 跨 Agent 工单总线（' + roleCount + ' 角色全员）</strong>' +
    '<span class="pill" style="background:' + pillStyle + '">' +
    '待审批 ' + pendingCount + ' · 执行中 ' + dispatchedCount + '</span></div>' +
    '<div class="sub">查看跨项目交付通知、一键批准派发给对应项目 Agent</div></a>'
  );
}

function renderHubProjectCard({ project, matched }) {
  const srcBadge = matched
    ? (matched.source === 'cli'
      ? '<span class="pill" style="background:#173b3a;color:#62e6d5">CLI 会话</span>'
      : '<span class="ok">桌面会话</span>')
    : (project.exists ? '<span class="ok">目录就绪</span>' : '<span class="warn">目录缺失</span>');
  const href = matched
    ? ('/ag?project=' + encodeURIComponent(project.id) + '&conv=' + encodeURIComponent(matched.id) + '&source=' + encodeURIComponent(matched.source))
    : ('/ag?project=' + encodeURIComponent(project.id));
  const subLine = matched
    ? ('继续' + (matched.source === 'cli' ? ' CLI ' : '桌面') + '会话：' + matched.title + '（' + matched.modified + '）')
    : (project.id + ' · 新建对话');
  const modelPill = project.defaultModel
    ? ('<span class="pill" style="background:#1c2b4a;color:#93c5fd;margin-left:6px">✦ ' + escapeHtml(project.defaultModel) + '</span>')
    : '';
  return (
    '<a class="card ag" href="' + href + '">' +
    '<div class="row"><strong>' + escapeHtml(project.name) + '</strong><span>' + srcBadge + modelPill + '</span></div>' +
    '<div class="sub">' + escapeHtml(subLine) + '</div>' +
    '<div class="path">' + escapeHtml(project.cwd) + '</div>' +
    '</a>'
  );
}

function renderMissingUiFallback() {
  return '<!doctype html><html><body style="background:#0f1219;color:#fff;font-family:sans-serif;padding:24px"><h2>antigravity.html 缺失</h2></body></html>';
}

module.exports = {
  escapeHtml,
  readTemplateFile,
  renderTemplate,
  renderHubBusCard,
  renderHubProjectCard,
  renderMissingUiFallback,
};
