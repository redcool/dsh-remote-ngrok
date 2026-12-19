// DSH web 前置代理（本机 127.0.0.1:3200）
// 功能：
//   1. Cookie 会话认证（登录一次，WebSocket 握手不再被 401 弹窗——basic-auth 对 WS 无效的替代解）
//   2. 向 HTML 页面注入 AbortSignal.any/timeout polyfill（iOS < 17.4 兼容）
//   3. 剥离 Origin 头：绕开 dsh web browser-trust fence 的 "Origin 须与 Host 精确同源" 校验
//   4. 转发 HTTP + WebSocket 到 127.0.0.1:3080（dsh web）
//   5. dsh web 浏览器会话认证（新版 dsh ≥ 0.1.2-rc.1）：dsh web 要求浏览器先用启动 token
//      换 signed cookie（无则返回 401 "dsh web authentication required"，手机上即"需要 dsh web
//      授权"）。本 proxy 在上游返回该 401 时，对已过本 proxy 认证的访问 302 到
//      /?token=<dsh 启动 token>，由 dsh **原生**完成换票（按 Host 签发 domain 绑定 cookie，
//      302 回干净 /）——不复制 dsh 内部 cookie 格式，天然兼容 dsh 版本升级。
//      token 来源：start_remote_all(.ps1/.bat/.sh) 启动 dsh web 时捕获其打印的 URL 写入
//      proxy/dsh_token.txt；环境变量 DSH_PROXY_DSH_TOKEN 可覆盖。
//   6. 压缩与编码处理：polyfill 注入必须在明文 HTML 上做（对压缩流注入会破坏响应，手机表现为
//      连接中断）。故仅对 HTML 页面请求剥离 Accept-Encoding（上游回明文），html 分支再防御性
//      解压（content-encoding: gzip/br/deflate → 明文）并去掉 content-encoding/vary 后以
//      chunked 明文回包；静态资源（JS/CSS/字体/图，含 /plugins/?? 多包合包）保留 Accept-Encoding
//      原样透传——上游 gzip/br 压缩后直通（实测 12.3MB 合包 → 4.7MB gzip，隧道 5s）。
//   7. 指纹（rev）防过期：dsh 前端 bundle 按内容指纹 rev 内容寻址（index 引用
//      /plugins/??...&rev=<hash>；dsh 重启/升级后 rev 会变）。index 若不禁止缓存会被浏览器/边缘
//      缓存 → 手机请求旧 rev → 404 → "Failed to load plugins"。html 分支强制回
//      cache-control: no-store，每次都拿当前 index / 当前 rev。
//   8. 保守的静态资源再压缩：只对内容寻址的 JS/CSS 合包缓存 br；聊天 API、JSON、SSE、错误、
//      HEAD/Range 和不可安全转换的响应原样透传。上游 gzip/deflate 在客户端支持 br 时先异步转为 br，
//      明文冷请求则先完整透传并后台填充缓存；热请求返回 br，避免手机首访被错误响应头或重复下载拖住。
// 适配版本基线：@deepseek-ai/dsh 系列（dsh / dsh-client-connection / dsh-web-frontend /
//      dsh-web-app）0.1.5-rc.3（2026-09-23 实测：本次再加功能 8 起因——rc.3 升级致 rev 全变，
//      手机一次性重下 12MB 合包慢 20-30s）。耦合点清单与升级后再适配指引见 dsh-remote/
//      README.md §13（§13.4 runbook：升级后 ~10 分钟自查）。
// 用法：
//   set DSH_PROXY_USER=dsh && set DSH_PROXY_PASSWORD=你的强密码
//   set DSH_PROXY_DSH_TOKEN=当前 dsh web 的启动 token （可选；缺省读本目录 dsh_token.txt）
//   set DSH_PROXY_TARGET=http://127.0.0.1:3080 （可选；缺省同上）
//   npm install http-proxy   （本项目目录）
//   node server.js
'use strict';
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { URL } = require('url');
const zlib = require('zlib');
const httpProxy = require('http-proxy');
const { createAntigravityAdapter } = require('./antigravity');

const PORT = Number(process.env.DSH_PROXY_PORT || 3200);
const TARGET = process.env.DSH_PROXY_TARGET || 'http://127.0.0.1:3080';
const EXPERIMENT_MODE = /^(?:1|true|yes)$/i.test(String(process.env.DSH_PROXY_EXPERIMENT_MODE || '').trim());
const DISABLE_AUTOMATION = EXPERIMENT_MODE || /^(?:1|true|yes)$/i.test(String(process.env.DSH_PROXY_DISABLE_AUTOMATION || '').trim());
const STATE_DIR = (() => {
  const explicit = String(process.env.DSH_PROXY_STATE_DIR || '').trim();
  if (explicit) return path.resolve(explicit);
  if (EXPERIMENT_MODE) return path.resolve(__dirname, '..', 'tmp', 'exp-' + PORT);
  return '';
})();
if (STATE_DIR) {
  try { fs.mkdirSync(STATE_DIR, { recursive: true }); } catch (e) {}
}
const EXPERIMENT_LABEL = String(process.env.DSH_PROXY_EXPERIMENT_LABEL || '').trim()
  || (EXPERIMENT_MODE ? ('Multi-Harness 实验服 :' + PORT) : '');
const USERNAME = process.env.DSH_PROXY_USER || 'dsh';
const PASSWORD = process.env.DSH_PROXY_PASSWORD;
if (!PASSWORD) {
  console.error('[dsh-proxy] 必须设置环境变量 DSH_PROXY_PASSWORD（登录密码）后才能启动');
  process.exit(1);
}
const SESSION_TTL_MS = 24 * 3600 * 1000; // 24h

const sessions = new Map(); // token -> expiresAt
// 会话持久化：dsh_session 存在内存 → proxy 一重启全部手机被踢下线（401/403 → 应用转圈）。
// 落盘 sessions.json，重启后恢复未过期会话，手机无需重新登录。
const SESSION_FILE = STATE_DIR ? path.join(STATE_DIR, 'sessions.json') : path.join(__dirname, 'sessions.json');
function persistSessions() {
  try {
    const now = Date.now();
    const out = {};
    for (const [k, exp] of sessions) if (exp > now) out[k] = exp;
    fs.writeFileSync(SESSION_FILE, JSON.stringify(out));
  } catch (e) {}
}
function loadSessions() {
  try {
    const raw = fs.readFileSync(SESSION_FILE, 'utf8');
    const obj = JSON.parse(raw);
    const now = Date.now();
    let n = 0;
    for (const [k, exp] of Object.entries(obj)) {
      if (exp > now) { sessions.set(k, Number(exp)); n++; }
    }
    logLine('[dsh-proxy] restored ' + n + ' sessions from ' + SESSION_FILE);
  } catch (e) { /* 首次启动无文件，正常 */ }
}
const proxy = httpProxy.createProxyServer({ target: TARGET, ws: true, selfHandleResponse: true });
proxy.on("open", (proxySocket) => { if (proxySocket && typeof proxySocket.setKeepAlive === "function") proxySocket.setKeepAlive(true, 8000); });

// 功能 8：brotli 内存缓存 —— key=目标/Host/URL，value=br-6 压缩后的 Buffer。
// 12 项上限约 48 MiB，内容寻址 rev 变化时自然产生新缓存键。
const brCache = new Map();

// ---------- 请求日志（proxy.log）：排查手机卡顿/失败用 ----------
const LOG_FILE = STATE_DIR ? path.join(STATE_DIR, 'proxy.log') : path.join(__dirname, 'proxy.log');
const LOG_W = fs.createWriteStream(LOG_FILE, { flags: 'a' });
function logLine(s) {
  const line = '[' + new Date().toISOString().replace('T', ' ').slice(0, 23) + '] ' + s;
  try { LOG_W.write(line + '\n'); } catch (e) {}
  try { console.log(line); } catch (e) {}
}

// ---------- 会话（非 3200 / 实验端口使用独立 Cookie 名，避免同机 127.0.0.1 多端口登录互斥） ----------
const SESSION_COOKIE_NAME = (PORT === 3200 && !EXPERIMENT_MODE) ? 'dsh_session' : ('dsh_session_' + PORT);
const SESSION_COOKIE_RE = new RegExp('(?:^|;\\s*)' + SESSION_COOKIE_NAME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '=([^;]+)');
function grantSession(res) {
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, Date.now() + SESSION_TTL_MS);
  // 惰性清理：每次发新会话时清一次过期项（防 Map 无限增长）
  if (sessions.size > 256) {
    const now = Date.now();
    for (const [k, exp] of sessions) if (now > exp) sessions.delete(k);
  }
  res.setHeader('Set-Cookie', `${SESSION_COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`);
  persistSessions(); // 落盘：重启后该手机会话仍有效
}
function sessionOk(req) {
  const m = SESSION_COOKIE_RE.exec(req.headers.cookie || '');
  if (!m) return false;
  const exp = sessions.get(m[1]);
  if (!exp) return false;
  if (Date.now() > exp) { sessions.delete(m[1]); return false; }
  return true;
}

// ---------- 登录防爆破：同一来源连续失败 >5 次 → 延迟 1s（内存计数，重启即清零） ----------
const failCount = new Map(); // 来源 -> 连续失败次数
// ngrok 场景 socket.remoteAddress 恒为 127.0.0.1（本地转发）→ 取 X-Forwarded-For 才是真实客户端 ip
function clientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (xff) return String(xff).split(',')[0].trim();
  return (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}
function tooManyFails(ip) {
  const n = failCount.get(ip) || 0;
  if (n >= 5) return true;
  setTimeout(() => failCount.delete(ip), 5 * 60 * 1000); // 5 分钟窗口后清计数
  return false;
}
function recordFail(ip) { failCount.set(ip, (failCount.get(ip) || 0) + 1); }

// ---------- basic-auth 兼容（浏览器记住的旧凭据也能进） ----------
function safeEqual(a, b) {
  const ba = Buffer.from(a), bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}
function basicOk(req) {
  const h = req.headers['authorization'] || '';
  if (!h.startsWith('Basic ')) return false;
  return safeEqual(h.slice(6), Buffer.from(`${USERNAME}:${PASSWORD}`).toString('base64'));
}

// ---------- dsh web 浏览器会话认证（功能 5） ----------
// 新版 dsh（≥ 0.1.2-rc.1）要求浏览器先用"每进程启动 token"换 signed cookie 才能访问根页面
// （无有效 cookie → 401 "dsh web authentication required"，手机页面上即"需要 dsh web 授权"）。
// 本 proxy 不复制 dsh 的 cookie 内部格式，而是把 401 重定向到 <同路径>?token=<启动 token>，
// 交给 dsh 自己完成换票：dsh 按请求 Host 签发 domain 绑定签名 cookie（30 天，跨 dsh 重启有效），
// 302 回干净的 / —— 手机登录一次即全通，且天然兼容 dsh 版本升级。
// token 由 start_remote_all(.ps1/.bat/.sh) 启动 dsh web 时捕获其打印的 URL 写入
// proxy/dsh_token.txt；环境变量 DSH_PROXY_DSH_TOKEN 可覆盖。
function loadDshToken() {
  const fromEnv = (process.env.DSH_PROXY_DSH_TOKEN || '').trim();
  if (fromEnv) return fromEnv;
  try { return fs.readFileSync(path.join(__dirname, 'dsh_token.txt'), 'utf8').trim(); } catch { return ''; }
}

// ---------- 登录页（外置模板文件 proxy/templates/login.html） ----------
const LOGIN_HTML = fs.readFileSync(path.join(__dirname, 'templates', 'login.html'), 'utf8');

function sanitizeNextPath(raw) {
  const s = String(raw || '').trim();
  if (!s || !/^\/(?!\/)[^\r\n\\]*$/.test(s)) return '/';
  if (s === '/__login' || s.startsWith('/__login?')) return '/';
  return s;
}

// ---------- 浏览器 polyfill（注入 HTML；iOS < 17.4 兼容） ----------
const POLYFILL = `(function(){
  if (typeof AbortSignal !== 'undefined') {
    if (!AbortSignal.timeout) {
      AbortSignal.timeout = function(ms){
        var ctrl = new AbortController();
        setTimeout(function(){ try { ctrl.abort(new DOMException('The operation timed out.','TimeoutError')); } catch(e){ ctrl.abort(); } }, ms);
        return ctrl.signal;
      };
    }
    if (!AbortSignal.any) {
      AbortSignal.any = function(signals){
        var ctrl = new AbortController(); var done = false;
        function fire(src){
          if (done) return; done = true;
          try { if (src && src.reason !== undefined) ctrl.abort(src.reason); else ctrl.abort(new DOMException('Aborted','AbortError')); }
          catch(e){ ctrl.abort(); }
        }
        var arr = signals || [];
        for (var i=0;i<arr.length;i++){ var s=arr[i]; if (s && s.aborted) { fire(s); return ctrl.signal; } }
        for (var j=0;j<arr.length;j++){ var ss=arr[j]; if (ss) ss.addEventListener('abort', function(){ fire(this); }); }
        return ctrl.signal;
      };
    }
    // iOS 16.4 < Safari 17.2 无 AbortSignal.prototype.throwIfAborted——dsh 客户端在网关 mux 路径
    // 调用它 ~15 次，缺了必崩 → ready 永不触发 → 15s generation 超时 → “Remote stream WebSocket failed”
    if (AbortSignal.prototype && typeof AbortSignal.prototype.throwIfAborted !== 'function') {
      AbortSignal.prototype.throwIfAborted = function(){
        if (this.aborted) {
          var r = this.reason;
          if (r !== undefined) throw r;
          throw new DOMException('The operation was aborted.', 'AbortError');
        }
      };
    }
  }
  if (typeof Promise !== 'undefined' && typeof Promise.withResolvers !== 'function') {
    Promise.withResolvers = function(){
      var out = {};
      out.promise = new Promise(function(res, rej){ out.resolve = res; out.reject = rej; });
      return out;
    };
  }
  if (typeof URL !== 'undefined' && typeof URL.canParse !== 'function') {
    URL.canParse = function(u, base){ try { new URL(u, base); return true; } catch(e){ return false; } };
  }
  if (typeof Object.hasOwn !== 'function') {
    Object.hasOwn = function(obj, key){ return Object.prototype.hasOwnProperty.call(obj, key); };
  }
  if (typeof Array !== 'undefined') {
    if (typeof Array.prototype.findLast !== 'function') {
      Array.prototype.findLast = function(fn, thisArg){ for (var i=this.length-1;i>=0;i--){ if (fn.call(thisArg, this[i], i, this)) return this[i]; } return undefined; };
      Array.prototype.findLastIndex = function(fn, thisArg){ for (var i=this.length-1;i>=0;i--){ if (fn.call(thisArg, this[i], i, this)) return i; } return -1; };
    }
    if (typeof Array.prototype.at !== 'function') {
      Array.prototype.at = function(n){ n = Math.trunc(n) || 0; if (n < 0) n += this.length; return n >= 0 && n < this.length ? this[n] : undefined; };
    }
  }
  // ---- Map upsert helpers (used by PDF.js 6.x; absent on iOS 16.4) ----
  if (typeof Map !== 'undefined' && Map.prototype) {
    if (typeof Map.prototype.getOrInsert !== 'function') {
      Map.prototype.getOrInsert = function(key, value){ if (this.has(key)) return this.get(key); this.set(key, value); return value; };
    }
    if (typeof Map.prototype.getOrInsertComputed !== 'function') {
      Map.prototype.getOrInsertComputed = function(key, callback){ if (this.has(key)) return this.get(key); var value = callback(key); this.set(key, value); return value; };
    }
  }
  // ---- ES2024 Iterator Helpers shim (iOS < 17.4 lacks global Iterator) ----
  // dsh-client-ui-sidebar-documentpreview (PDF.js) runs:
  //   if (typeof Iterator.prototype.join !== 'function') Iterator.prototype.join = ...
  // which throws ReferenceError where the Iterator global is absent.
  var _itJoin = function(separator){
    var it = this, s = separator === undefined ? ',' : String(separator);
    if (it != null && typeof it[Symbol.iterator] === 'function' && typeof it.next !== 'function') it = it[Symbol.iterator]();
    var out = [], r;
    while (true) { r = it.next(); if (r.done) break; out.push(String(r.value)); }
    return out.join(s);
  };
  if (typeof Iterator === 'undefined') {
    var IteratorCtor = function Iterator(){ throw new TypeError('Iterator is not a constructor'); };
    var _itProto = { join: _itJoin };
    if (typeof Symbol !== 'undefined' && Symbol.iterator) _itProto[Symbol.iterator] = function(){ return this; };
    IteratorCtor.prototype = _itProto;
    try { Object.defineProperty(globalThis, 'Iterator', { value: IteratorCtor, writable: true, configurable: true }); }
    catch(e){ try { (typeof window !== 'undefined' ? window : globalThis).Iterator = IteratorCtor; } catch(e2){} }
  } else {
    try { if (typeof Iterator.prototype.join !== 'function') Iterator.prototype.join = _itJoin; } catch(e){}
  }
  // expose join on built-in iterator prototypes too (Map/Set/Array iterators)
  if (typeof Symbol !== 'undefined' && Symbol.iterator) {
    try {
      var _builtins = [];
      try { _builtins.push([][Symbol.iterator]()); } catch(e){}
      try { _builtins.push(new Map().values()); } catch(e){}
      try { _builtins.push(new Set().values()); } catch(e){}
      try { _builtins.push(new Map().keys()); } catch(e){}
      try { _builtins.push(new Map().entries()); } catch(e){}
      // generator prototype (function* objects) does not link to Iterator.prototype on iOS 16.4
      try {
        var _genObj = (function*(){ var _gx = 1; yield _gx; })();
        var _genProto = Object.getPrototypeOf(_genObj);
        if (_genProto && typeof _genProto.join !== 'function') _genProto.join = _itJoin;
      } catch(e){}
      for (var bi = 0; bi < _builtins.length; bi++) {
        var bp = Object.getPrototypeOf(_builtins[bi]);
        if (bp && typeof bp.join !== 'function') { try { bp.join = _itJoin; } catch(e){} }
      }
    } catch(e){}
  }
  // ---- URL.parse (Safari/iOS < 17.4) ----
  if (typeof URL !== 'undefined' && typeof URL.parse !== 'function') {
    URL.parse = function(u, base){
      try { return typeof base === 'undefined' ? new URL(u) : new URL(u, base); }
      catch(e){ return null; }
    };
  }
  // ---- Promise.try (Safari < 18) ----
  if (typeof Promise !== 'undefined' && typeof Promise.try !== 'function') {
    Promise.try = function(fn){
      var args = Array.prototype.slice.call(arguments, 1);
      return new Promise(function(resolve, reject){
        try { resolve(fn.apply(null, args)); } catch(e){ reject(e); }
      });
    };
  }
  // ---- Mobile Web DSH Enter-for-newline patch ----
  // 手机软键盘在 DSH Lexical 输入框 ([data-composer-input]) 按回车时默认会触发发送，无法换行。
  // 在 document 捕获阶段拦断 plain Enter 的 keydown 传播（不 preventDefault），
  // 让浏览器原生 beforeinput(insertParagraph/insertLineBreak) 落入 Lexical 插入换行，PC 端完全不受影响。
  if (typeof document !== 'undefined' && !window.__dshMobileEnterFix) {
    window.__dshMobileEnterFix = true;
    var _isMobileInputEnv = function(){
      try {
        if (/Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(navigator.userAgent || '')) return true;
        if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches && window.innerWidth < 1024) return true;
      } catch(e){}
      return false;
    };
    document.addEventListener('focusin', function(e){
      try {
        if (!_isMobileInputEnv()) return;
        var el = e.target && e.target.closest ? e.target.closest('[data-composer-input]') : null;
        if (el && el.getAttribute('enterkeyhint') !== 'enter') {
          el.setAttribute('enterkeyhint', 'enter');
        }
      } catch(err){}
    }, true);
    document.addEventListener('keydown', function(e){
      try {
        if (!_isMobileInputEnv()) return;
        if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key !== 'Enter' && e.keyCode !== 13) return;
        var el = e.target && e.target.closest ? e.target.closest('[data-composer-input]') : null;
        if (!el) return;
        if (document.querySelector('[role="listbox"] [aria-selected="true"]')) return;
        e.stopImmediatePropagation();
      } catch(err){}
    }, true);
  }
})();`;

function injectPolyfill(html) {
  const tag = `<script>${POLYFILL}<\/script>`;
  // 无条件注入（polyfill 幂等：每个 API 都有 typeof 守卫，重复注入无害）。
  // 不要用 html.includes('AbortSignal') 做 guard：页面本身含该字样会跳过注入 → iOS 老设备复发。
  if (html.includes('</head>')) return html.replace('</head>', tag + '</head>');
  return tag + html;
}

// ---------- 请求处理 ----------
function reqShort(req) {
  const u = new URL(req.url, 'http://proxy.invalid');
  const rev = (u.searchParams.get('rev') || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return req.method + ' ' + u.pathname.replace(/[\r\n\t ]+/g, '').slice(0, 90) + (rev ? ' rev=' + rev : '');
}
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  res.__t0 = Date.now();
  res.__tag = '';
  const _rs = reqShort(req);
  let responseBytes = 0;
  const countChunk = (chunk, encoding) => {
    if (typeof chunk === 'string') responseBytes += Buffer.byteLength(chunk, typeof encoding === 'string' ? encoding : undefined);
    else if (Buffer.isBuffer(chunk) || ArrayBuffer.isView(chunk)) responseBytes += chunk.byteLength;
  };
  const originalWrite = res.write, originalEnd = res.end;
  res.write = function(chunk, encoding, callback) { countChunk(chunk, encoding); return originalWrite.apply(this, arguments); };
  res.end = function(chunk, encoding, callback) { countChunk(chunk, encoding); return originalEnd.apply(this, arguments); };
  res.on('finish', () => {
    const ms = Date.now() - res.__t0;
    let line = res.statusCode + ' ' + _rs + ' ip=' + clientIp(req).slice(0, 14);
    line += ' n=' + responseBytes + 'B ce=' + (res.getHeader('content-encoding') || 'identity');
    line += ' ct=' + String(res.getHeader('content-type') || '').split(';')[0];
    if (res.__tag) line += ' ' + res.__tag;
    if (ms >= 3000) line += ' SLOW=' + (ms / 1000).toFixed(1) + 's';
    line += ' ' + ms + 'ms';
    logLine(line);
  });
  res.on('close', () => {
    if (!res.writableEnded) logLine('ABORT ' + _rs + ' ip=' + clientIp(req).slice(0, 14) + ' stopped=' + (Date.now() - res.__t0) + 'ms n=' + (res.socket ? res.socket.bytesWritten : 0) + 'B');
  });

  // 登录提交
  if (u.pathname === '/__login' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const ip = clientIp(req);
      const sp = new URLSearchParams(body);
      const nextPath = sanitizeNextPath(sp.get('next'));
      const ok = sp.get('u') === USERNAME && sp.get('p') === PASSWORD;
      if (ok) {
        failCount.delete(ip);           // 成功 → 清失败计数
        grantSession(res);
        res.writeHead(302, { Location: nextPath });
        res.end();
      } else {
        recordFail(ip);
        const wait = tooManyFails(ip);  // 连续 5 次失败后延迟回应（防爆破）
        const failLoc = nextPath + (nextPath.includes('?') ? '&' : '?') + 'fail=1';
        setTimeout(() => {
          res.writeHead(302, { Location: failLoc });
          res.end();
        }, wait ? 1000 : 0);
      }
    });
    return;
  }

  // 未登录 → 登录页（页面类请求），其余给 401（不弹 basic 框）
  const authed = sessionOk(req) || basicOk(req);
  if (!authed) {
    const accept = req.headers.accept || '';
    if (accept.includes('text/html') || u.pathname === '/' || u.pathname === '/ag' || u.pathname === '/ag/' || u.pathname === '/hub' || u.pathname === '/hub/') {
      res.__tag = 'noauth';
      res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(LOGIN_HTML);
      return;
    }
    res.__tag = 'noauth';
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'unauthorized' }));
    return;
  }

  // Antigravity 适配器与统一总控台（复用同一鉴权网关与 ngrok 链路，不与 DSH 路由冲突）
  if (u.pathname === '/hub' || u.pathname === '/hub/' || u.pathname === '/ag' || u.pathname.startsWith('/ag/')) {
    agAdapter.handleRequest(req, res).catch((err) => {
      logLine('[ag] unhandled error: ' + (err && err.message));
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'internal error' }));
      }
    });
    return;
  }

  // 已认证 → 转发；剥离 Origin：让 fence 走"无 Origin → 放行"分支（Host 白名单校验仍在）
  delete req.headers.origin;
  // 客户端原始 Accept-Encoding（功能 8 brotli 判断用；静态资源不外剥，非静态被剥，先留存）
  req._clientAE = String(req.headers['accept-encoding'] || '');
  // 压缩策略：仅 HTML 页面请求剥离 Accept-Encoding（polyfill 注入依赖明文 HTML，压缩流注入
  // 会损坏响应——手机端即表现为连接中断/超时）。静态资源（JS/CSS/字体/图等）保留
  // Accept-Encoding，让 dsh 上游 gzip/br 压缩（实测 740KB→~210KB，约 -72%）后原样透传，
  // 手机 4G 流量与加载时间大幅下降。
  // 注意用 req.url 而非 u.pathname 判断：复合 bundle 形如 /plugins/??a.js,b.js&rev=...，
  // 其中 '?' 让 u.pathname 截断为 /plugins/（不含 .js），会误判为 HTML；完整 URL 上
  // 的 .js/.css 等扩展名（后随 ? , & 或行尾）才是静态资源。
  const isStaticAsset = /\.(js|mjs|cjs|css|woff2?|ttf|eot|svg|png|jpe?g|gif|ico|webmanifest|map)(?:[?,&]|$)/i.test(req.url);
  if (!isStaticAsset) delete req.headers['accept-encoding'];
  proxy.web(req, res, { target: TARGET }, (err) => {
    res.writeHead(502);
    res.end('proxy error: ' + err.message);
  });
});

// ---------- 功能 8：保守的静态资源 brotli 缓存 ----------
// 只处理内容寻址的 JS/CSS 合包；聊天 API、JSON、SSE、错误和 Range 不进入缓存。
const BR_MAX_INPUT = 24 * 1024 * 1024;
const BR_MAX_OUTPUT = 4 * 1024 * 1024;
const brInflight = new Set();
function brKey(req) { return JSON.stringify([TARGET, req.headers.host || "", req.url]); }
function versionedStatic(req) {
  const u = new URL(req.url, "http://proxy.invalid");
  const plugin = u.pathname === "/plugins/" && req.url.startsWith("/plugins/??") && /^[a-zA-Z0-9_-]+$/.test(u.searchParams.get("rev") || "");
  const asset = /^\/assets\/[^/]+-[a-zA-Z0-9_-]{8,}\.(?:js|css)$/.test(u.pathname);
  return plugin || asset;
}
function wantsBrotli(proxyRes, req) {
  if (req.method !== "GET" || proxyRes.statusCode !== 200 || req.headers.range || !versionedStatic(req)) return false;
  const br = String(req._clientAE || "").split(",").map(x => x.trim()).find(x => /^br(?:\s*;|$)/i.test(x));
  if (!br) return false;
  const q = /;\s*q\s*=\s*([0-9.]+)/i.exec(br);
  if (q && !(Number(q[1]) > 0)) return false;
  const h = proxyRes.headers;
  if (!/^(?:text|application)\/(?:javascript|x-javascript|css)(?:;|$)/i.test(h["content-type"] || "")) return false;
  if (h["set-cookie"] || h["content-range"] || /\b(?:private|no-store|no-cache|no-transform)\b/i.test(h["cache-control"] || "")) return false;
  if (String(h.vary || "").split(",").some(x => x.trim() && x.trim().toLowerCase() !== "accept-encoding")) return false;
  const encoding = String(h["content-encoding"] || "").toLowerCase();
  if (encoding && encoding !== "identity" && encoding !== "gzip" && encoding !== "x-gzip" && encoding !== "deflate") return false;
  const length = Number(h["content-length"]);
  return h["content-length"] === undefined || (length >= 32768 && length <= BR_MAX_INPUT);
}
function withVary(headers) {
  const h = Object.assign({}, headers);
  const vary = String(h.vary || "");
  if (!/(^|,\s*)accept-encoding(\s*,|$)/i.test(vary)) h.vary = vary ? vary + ", Accept-Encoding" : "Accept-Encoding";
  return h;
}
function originalHeaders(headers, bodyLength) {
  const h = Object.assign({}, headers);
  delete h.connection; delete h["transfer-encoding"];
  if (bodyLength !== undefined) h["content-length"] = String(bodyLength);
  return h;
}
function encodedHeaders(headers, size) {
  const h = withVary(headers);
  for (const name of ["content-length", "transfer-encoding", "connection", "content-encoding", "etag", "content-md5", "digest", "content-digest", "accept-ranges"]) delete h[name];
  h["content-encoding"] = "br"; h["content-length"] = String(size);
  return h;
}
function storeBrotli(key, out, owner) {
  if (!owner) return;
  brInflight.delete(key);
  if (!out || out.length > BR_MAX_OUTPUT) return;
  if (brCache.size >= 12) brCache.delete(brCache.keys().next().value);
  brCache.set(key, out);
  logLine("[dsh-proxy] brotli cached " + key.slice(0, 50) + "... -> " + (out.length / 1048576).toFixed(2) + "MB");
}
function decodeEncoding(body, encoding, callback) {
  if (!encoding || encoding === "identity") return callback(null, body);
  const fn = encoding === "gzip" || encoding === "x-gzip" ? zlib.gunzip : zlib.inflate;
  fn(body, { maxOutputLength: BR_MAX_INPUT }, callback);
}
function sendOriginal(res, proxyRes, body) {
  res.writeHead(proxyRes.statusCode, originalHeaders(proxyRes.headers, body.length));
  res.end(body);
}
function serveBrotli(proxyRes, req, res) {
  const key = brKey(req), cached = brCache.get(key);
  if (cached) {
    res.__tag = (res.__tag || '') + ' br-hit';
    res.writeHead(proxyRes.statusCode, encodedHeaders(proxyRes.headers, cached.length));
    res.end(cached);
    proxyRes.on('error', () => {}); proxyRes.resume();
    return;
  }
  let owns = !brInflight.has(key) && brInflight.size < 2;
  if (owns) brInflight.add(key);
  let stopped = false, passthrough = false, chunks = [], bytes = 0;
  const release = () => { if (owns) { brInflight.delete(key); owns = false; } };
  const finish = out => { if (owns) { owns = false; storeBrotli(key, out, true); } };
  const stop = () => { stopped = true; chunks = []; release(); res.destroy(); };
  proxyRes.on('error', stop); proxyRes.on('aborted', stop);
  proxyRes.on('close', () => { if (!proxyRes.readableEnded) stop(); });
  res.on('close', () => { if (!res.writableFinished) { stopped = true; chunks = []; release(); proxyRes.destroy(); } });
  const encoding = String(proxyRes.headers['content-encoding'] || '').toLowerCase();
  if (!encoding || encoding === 'identity' || !owns) {
    // 并发转码槽满或重复请求原样透传；明文只在预算内后台填缓存。
    res.__tag = (res.__tag || '') + ' br-miss';
    const h = withVary(proxyRes.headers); delete h.connection;
    if (h['transfer-encoding']) delete h['content-length'];
    res.writeHead(proxyRes.statusCode, h);
    proxyRes.on('data', chunk => {
      if (!owns) return;
      bytes += chunk.length;
      if (bytes > BR_MAX_INPUT) { chunks = []; release(); } else chunks.push(chunk);
    });
    proxyRes.on('end', () => {
      if (!owns || stopped) return;
      const plain = Buffer.concat(chunks); chunks = [];
      zlib.brotliCompress(plain, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 } }, (err, out) => {
        if (!stopped) finish(err ? null : out);
      });
    });
    proxyRes.pipe(res);
    return;
  }
  res.__tag = (res.__tag || '') + ' br-transcode';
  const onData = chunk => {
    bytes += chunk.length;
    chunks.push(chunk);
    if (bytes <= BR_MAX_INPUT) return;
    // 未知长度越界时完整转发已读前缀 + 剩余流；绝不能截断后伪装成功。
    passthrough = true; release(); proxyRes.pause(); proxyRes.removeListener('data', onData);
    res.writeHead(proxyRes.statusCode, originalHeaders(proxyRes.headers));
    const prefix = Buffer.concat(chunks); chunks = [];
    const startPipe = () => { if (!stopped) proxyRes.pipe(res); };
    if (res.write(prefix)) startPipe(); else res.once('drain', startPipe);
  };
  proxyRes.on('data', onData);
  proxyRes.on('end', () => {
    if (passthrough || stopped) return;
    const body = Buffer.concat(chunks); chunks = [];
    decodeEncoding(body, encoding, (decodeErr, plain) => {
      if (stopped) return;
      if (decodeErr) { release(); sendOriginal(res, proxyRes, body); return; }
      zlib.brotliCompress(plain, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 } }, (err, out) => {
        if (stopped) return;
        if (err || !out || out.length > BR_MAX_OUTPUT) { release(); sendOriginal(res, proxyRes, body); return; }
        res.writeHead(proxyRes.statusCode, encodedHeaders(proxyRes.headers, out.length));
        res.end(out); finish(out);
      });
    });
  });
}
// 拦截响应做 polyfill 注入（selfHandleResponse:true 后由本处理器统一回写）
proxy.on('proxyRes', (proxyRes, req, res) => {
  // 功能 5：dsh web 返回 "authentication required"（401，缺浏览器会话）且客户端已过本 proxy 认证
  // → 302 到 /?token=<dsh 启动 token>，由 dsh 原生换票（自愈：已登录过本 proxy 的老会话同样直接救活）
  if (proxyRes.statusCode === 401 && req.method === 'GET') {
    const u = new URL(req.url, 'http://x');
    const hadProxySession = sessionOk(req) || basicOk(req);
    // 已带 ?token= 的换票请求不再二次重定向（防 token 失效时无限 302 循环）
    if (hadProxySession && u.pathname === '/' && !u.searchParams.has('token')) {
      const dshToken = loadDshToken();
      if (dshToken) {
        proxyRes.resume(); // 排空上游 401 响应体
        res.__tag += ' heal';
        res.writeHead(302, { 'cache-control': 'no-store', location: '/?token=' + encodeURIComponent(dshToken) });
        res.end();
        logLine('[dsh-proxy] redirect to dsh token exchange (authority=' + String(req.headers.host) + ')');
        return;
      }
    }
  }
  const ct = proxyRes.headers['content-type'] || '';
  if (ct.includes('text/html')) {
    if (res.__tag) res.__tag += ' html'; else res.__tag = ' html';
    const chunks = [];
    proxyRes.on('data', (c) => chunks.push(c));
    proxyRes.on('end', () => {
      let buf = Buffer.concat(chunks);
      // 防御：即便上游仍回压缩内容（个别上游可能无视 Accept-Encoding 剥离），先还原成明文再注入
      const ce = String(proxyRes.headers['content-encoding'] || '').toLowerCase();
      try {
        if (ce === 'gzip' || ce === 'x-gzip') buf = zlib.gunzipSync(buf);
        else if (ce === 'br') buf = zlib.brotliDecompressSync(buf);
        else if (ce === 'deflate') buf = zlib.inflateSync(buf);
      } catch (err) {
        console.error('[dsh-proxy] decompress error (' + ce + '): ' + err.message + ' — 按原样转发');
      }
      const html = buf.toString('utf8');
      const out = injectPolyfill(html);
      const headers = Object.assign({}, proxyRes.headers);
      delete headers['content-length'];          // 注入后体积变化：旧长度不再成立
      delete headers['transfer-encoding'];       // 上游可能是 chunked 动态渲染（如 Host 非 loopback 时）
      delete headers['connection'];              // hop-by-hop，交由本机 Node 决定
      delete headers['content-encoding'];        // 已解压为明文
      delete headers['vary'];                    // 恒回明文，不再有 AE 变体
      // 指纹（rev）防过期：dsh 前端 bundle 按内容指纹 rev 内容寻址（index 里 /plugins/??...&rev=<hash>），
      // dsh 重启/升级后 rev 会变。index 若不禁止缓存，浏览器/边缘会启发式缓存旧 index → 手机一直请求
      // 旧 rev → 上游回 404/错误文本 → loader 报 "bundle script ... failed to load"（页面上即
      // "Failed to load plugins"）。强制 no-store：每次访问都拿到当前 index / 当前 rev。
      headers['cache-control'] = 'no-store';
      // 不再重算 content-length：不写 Content-Length + res.end() → Node 自动用 Transfer-Encoding: chunked
      // 回包（浏览器同样正确读全，且实测 chunked 走 ngrok 隧道稳定；写死长度反而会在代理/隧道链路触发帧错乱）。
      res.writeHead(proxyRes.statusCode, headers);
      res.end(out);
    });
    proxyRes.on('error', (e) => {               // 上游读流异常：兜底关连接，防挂起
      res.destroy();
    });
  } else if (wantsBrotli(proxyRes, req)) {
    // 功能 8：客户端支持 br 且为大型文本资源 → brotli-11 再压缩（按 rev URL 内存缓存）
    serveBrotli(proxyRes, req, res);
  } else {
    if (req.method === 'GET' && !proxyRes.headers['cache-control'] && /\.(?:js|mjs|cjs|css|woff2?|ttf|svg|png|jpe?g|gif|ico|webmanifest|map)(?:[?,&]|$)/i.test(req.url)) {
      proxyRes.headers['cache-control'] = 'public, max-age=86400';
    }
    res.writeHead(proxyRes.statusCode, proxyRes.headers);
    proxyRes.pipe(res);
    proxyRes.on('error', (e) => res.destroy());
  }
});

// WebSocket 转发（握手带 cookie → 通过；无 cookie → 403 应用层拒绝，不弹 basic 框）
server.on('upgrade', (req, socket, head) => {
  const us = Date.now(); const uip = clientIp(req).slice(0, 14); const uu = req.url.slice(0, 60);
  if (!sessionOk(req)) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    logLine('WS-403 ' + uu + ' ip=' + uip);
    return;
  }
  delete req.headers.origin; // 同正文转发：剥 Origin，避免 fence 误拦
  proxy.ws(req, socket, head, { target: TARGET }, (err) => {
    socket.destroy(); logLine('WS-ERR ' + uu + ' ip=' + uip + ' ' + (err && err.message));
  });
  // 不向原始 WebSocket TCP 流直接插入 0x89 ping：proxySocket.pipe(socket) 可能正处于帧体中，插入会破坏帧边界。
  // 使用 TCP keepalive 只能探测半连接，不伪造 WebSocket 帧；应用层心跳由 dsh 自身协议负责。
  if (typeof socket.setKeepAlive === "function") socket.setKeepAlive(true, 8000);
  socket.on('close', () => {
    logLine('WS-END ' + uu + ' ip=' + uip + ' ' + (Date.now() - us) + 'ms');
  });
});

loadSessions();
// 禁用 Node.js 默认 5 分钟 requestTimeout，防止长连接 SSE (/ag/api/sessions/:id/events) 被静默断连触发频繁重连
server.requestTimeout = 0;
const adapterOptions = {
  log: logLine,
  dshTarget: TARGET,
  dshTokenProvider: loadDshToken,
  experimentMode: EXPERIMENT_MODE,
  experimentLabel: EXPERIMENT_LABEL,
};
const envHiddenDesk = String(process.env.DSH_PROXY_HIDDEN_DESKTOP || '').trim().toLowerCase();
if (envHiddenDesk === '1' || envHiddenDesk === 'true' || envHiddenDesk === 'yes') {
  adapterOptions.hiddenWorkerDesktop = true;
} else if (envHiddenDesk === '0' || envHiddenDesk === 'false' || envHiddenDesk === 'no') {
  adapterOptions.hiddenWorkerDesktop = false;
}
if (STATE_DIR) {
  adapterOptions.sessionsFile = path.join(STATE_DIR, 'ag_sessions.json');
  adapterOptions.readStateFile = path.join(STATE_DIR, 'ag_read_state.json');
  adapterOptions.sessionProfilesDir = path.join(STATE_DIR, 'session-profiles');
  adapterOptions.harnessPrefsFile = path.join(STATE_DIR, 'harness_prefs.json');
}
if (DISABLE_AUTOMATION) {
  adapterOptions.disableAutoDriverTimer = true;
  adapterOptions.disableAutoDriverCmdWatcher = true;
  adapterOptions.disableIdleInboxWatcher = true;
  adapterOptions.disableMemoryArchiveTimer = true;
  adapterOptions.disableMemoryArchiveStartupCheck = true;
  adapterOptions.disableReloadWatcher = true;
}
const agAdapter = createAntigravityAdapter(adapterOptions);
process.on('SIGTERM', () => { agAdapter.shutdown(); process.exit(0); });
process.on('SIGINT', () => { agAdapter.shutdown(); process.exit(0); });
setInterval(persistSessions, 60000); // 周期性落盘（过期项在 persistSessions 内被裁剪）
function resolveListenHost(envObj, configFilePath) {
  const env = envObj || process.env;
  const explicit = String(env.DSH_PROXY_HOST || '').trim();
  if (explicit) return explicit;
  const envLan = String(env.DSH_PROXY_LISTEN_LAN || '').trim().toLowerCase();
  if (envLan === '1' || envLan === 'true' || envLan === 'yes') return '0.0.0.0';
  if (envLan === '0' || envLan === 'false' || envLan === 'no') return '127.0.0.1';
  const cfgPath = configFilePath || path.join(__dirname, '..', 'config.json');
  try {
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (cfg && cfg.listen_lan === true) return '0.0.0.0';
    }
  } catch (e) {}
  return '127.0.0.1';
}

function getLanIpv4Addresses() {
  const out = [];
  try {
    const nets = os.networkInterfaces();
    for (const name of Object.keys(nets || {})) {
      const list = nets[name] || [];
      for (const item of list) {
        if (!item || item.internal) continue;
        const fam = typeof item.family === 'string' ? item.family : String(item.family);
        if (fam !== 'IPv4' && fam !== '4') continue;
        if (!item.address || item.address.startsWith('169.254.')) continue;
        out.push({ name, address: item.address });
      }
    }
  } catch (e) {}
  return out;
}

const LISTEN_HOST = resolveListenHost(process.env, path.join(__dirname, '..', 'config.json'));
server.listen(PORT, LISTEN_HOST, () => {
  logLine(`[dsh-proxy] listening on http://${LISTEN_HOST}:${PORT} -> ${TARGET} (+ Antigravity /ag, /hub) (PID ${process.pid})`);
  if (LISTEN_HOST === '0.0.0.0') {
    const lanAddrs = getLanIpv4Addresses().map((x) => `http://${x.address}:${PORT}/ag (${x.name})`);
    if (lanAddrs.length > 0) {
      logLine(`[dsh-proxy] LAN direct enabled (listen_lan=true): ${lanAddrs.join(' | ')}`);
    }
  }
  // 静态缓存惰性填充；不在启动时额外进行认证或整包下载。
});