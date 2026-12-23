'use strict';

const { URL } = require('url');
const { sendCompressed, sendJson } = require('./http-utils');
const { handleSystemRoutes } = require('./routes-system');
const { handleWorkspaceRoutes } = require('./routes-workspace');
const { handleSessionRoutes } = require('./routes-sessions');

function createAgHttpHandler(ctx) {
  const { renderHubHtml, log } = ctx;

  return async function handleRequest(req, res) {
    if (res && typeof res === 'object') res.__req = req;
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;

    if (p === '/hub' || p === '/hub/') {
      res.__tag = 'ag-hub';
      sendCompressed(req, res, 200, 'text/html; charset=utf-8', renderHubHtml(), {
        'Cache-Control': 'no-store',
      });
      return true;
    }

    if (p !== '/ag' && !p.startsWith('/ag/')) return false;

    try {
      if (await handleSystemRoutes(req, res, u, p, ctx)) return true;
      if (await handleWorkspaceRoutes(req, res, u, p, ctx)) return true;
      if (await handleSessionRoutes(req, res, u, p, ctx)) return true;

      sendJson(res, 404, { error: '未知接口：' + p });
      return true;
    } catch (err) {
      log('[ag] request error ' + p + ': ' + (err && err.message));
      const code = (err && Number(err.statusCode)) || 400;
      const payload = { error: (err && err.message) || '请求失败' };
      if (err && err.code) payload.code = err.code;
      if (err && err.currentMtimeMs) payload.currentMtimeMs = err.currentMtimeMs;
      sendJson(res, code, payload);
      return true;
    }
  };
}

module.exports = { createAgHttpHandler };
