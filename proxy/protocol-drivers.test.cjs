'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createAntigravityAdapter } = require('./antigravity');
const openAiCompatMod = require('./harnesses/openai-compat');
const anthropicApiMod = require('./harnesses/anthropic-api');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeSseStreamResponse(chunks) {
  const enc = new TextEncoder();
  let idx = 0;
  return {
    ok: true,
    status: 200,
    headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'text/event-stream; charset=utf-8' : '') },
    body: {
      getReader() {
        return {
          async read() {
            if (idx >= chunks.length) return { done: true, value: undefined };
            return { done: false, value: enc.encode(chunks[idx++]) };
          },
        };
      },
    },
  };
}

function callApi(adapter, method, url, body) {
  return new Promise((resolve, reject) => {
    const req = {
      method,
      url,
      headers: { 'content-type': 'application/json' },
      on(ev, fn) {
        if (ev === 'data' && body !== undefined) fn(Buffer.from(JSON.stringify(body), 'utf8'));
        if (ev === 'end') fn();
      },
      destroy() {},
    };
    const res = {
      statusCode: 200,
      headers: {},
      chunks: [],
      writeHead(code, headers) {
        this.statusCode = code;
        this.headers = headers || {};
      },
      write(chunk) {
        this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      },
      end(chunk) {
        if (chunk) this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        const raw = Buffer.concat(this.chunks).toString('utf8');
        resolve({
          status: this.statusCode,
          headers: this.headers,
          raw,
          json: () => JSON.parse(raw),
        });
      },
    };
    Promise.resolve(adapter.handleRequest(req, res)).then((handled) => {
      if (handled === false) resolve({ status: 404, headers: {}, raw: '', json: () => ({}) });
    }).catch(reject);
  });
}

test('OpenAI Responses API (/v1/responses): payload, SSE streaming, usage, error redaction & Web AG end-to-end', async () => {
  const tmp = makeTempDir('proto-oai-resp-');
  const projDir = path.join(tmp, 'proj');
  fs.mkdirSync(projDir, { recursive: true });
  const cfgPath = path.join(tmp, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    antigravity: {
      projects: [{ id: 'p1', name: 'P1', cwd: projDir }],
      openai_responses_providers: [{
        id: 'oai-resp',
        name: 'OpenAI Responses',
        base_url: 'https://api.example-oai.test/v1',
        api_key_env: 'TEST_OAI_RESP_KEY',
        default_model: 'gpt-5.4',
        models: ['gpt-5.4', 'o3'],
        system_prompt: 'You are concise.',
      }],
    },
  }, null, 2), 'utf8');

  const capturedReqs = [];
  const mockFetch = async (url, init) => {
    capturedReqs.push({ url: String(url), method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    if (String(url).endsWith('/models')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ id: 'gpt-5.4' }, { id: 'o4-mini' }] }),
      };
    }
    if (String(url).endsWith('/responses')) {
      const body = JSON.parse(init.body);
      if (String(body.input[body.input.length - 1].content).includes('TRIGGER_ERR')) {
        return {
          ok: false,
          status: 401,
          text: async () => 'Invalid auth header Bearer sk-resp-secret-999999',
        };
      }
      return makeSseStreamResponse([
        'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Responses "}\n\n',
        'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"API 就绪！"}\n\n',
        'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_123","usage":{"input_tokens":42,"output_tokens":18,"input_tokens_details":{"cached_tokens":10},"total_tokens":60}}}\n\n',
      ]);
    }
    throw new Error('unexpected url: ' + url);
  };

  const adapter = createAntigravityAdapter({
    configFile: cfgPath,
    sessionsFile: path.join(tmp, 'ag_sessions.json'),
    openAiResponsesFetchFn: mockFetch,
    openAiResponsesEnv: { TEST_OAI_RESP_KEY: 'sk-resp-secret-999999' },
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    disableIdleInboxWatcher: true,
    disableMemoryArchiveTimer: true,
    disableReloadWatcher: true,
    disableDshDiskScan: true,
    disableExternalHarnessDiscovery: true,
  });

  try {
    // 1. /ag/api/harnesses exposes openai-responses as available
    const hRes = await callApi(adapter, 'GET', '/ag/api/harnesses');
    assert.equal(hRes.status, 200);
    const respHarness = hRes.json().harnesses.find((x) => x.id === 'openai-responses');
    assert.ok(respHarness);
    assert.equal(respHarness.available, true);
    assert.equal(respHarness.mode, 'http-sse-responses');

    // 2. /ag/api/models?engine=openai-responses merges static + /v1/models discovery
    const mRes = await callApi(adapter, 'GET', '/ag/api/models?engine=openai-responses');
    assert.equal(mRes.status, 200);
    const ids = mRes.json().models.map((m) => m.id);
    assert.ok(ids.includes('oai-resp::gpt-5.4'));
    assert.ok(ids.includes('oai-resp::o4-mini'));

    // 3. Create session on openai-responses with effort=xhigh -> maps to reasoning.effort="high"
    const sRes = await callApi(adapter, 'POST', '/ag/api/sessions', {
      projectId: 'p1',
      engine: 'openai-responses',
      model: 'oai-resp::gpt-5.4',
      effort: 'xhigh',
    });
    assert.equal(sRes.status, 201);
    const sid = sRes.json().session.id;

    const msgRes = await callApi(adapter, 'POST', '/ag/api/sessions/' + sid + '/message', { content: '测试 Responses 协议' });
    assert.equal(msgRes.status, 200);
    await new Promise((r) => setTimeout(r, 80));

    const postReq = capturedReqs.find((r) => r.url.endsWith('/responses'));
    assert.ok(postReq);
    assert.equal(postReq.headers.Authorization, 'Bearer sk-resp-secret-999999');
    assert.equal(postReq.body.model, 'gpt-5.4');
    assert.deepEqual(postReq.body.reasoning, { effort: 'high' });
    assert.match(postReq.body.instructions, /You are concise/);

    const got = (await callApi(adapter, 'GET', '/ag/api/sessions/' + sid)).json().session;
    assert.equal(got.status, 'idle');
    const aMsg = got.messages.find((m) => m.role === 'assistant');
    assert.equal(aMsg.text, 'Responses API 就绪！');
    assert.equal(aMsg.usage.total_tokens, 60);
    assert.equal(aMsg.usage.cache_read_tokens, 10);

    // 4. Error redaction: API key must NEVER appear in assistant error message
    const errRes = await callApi(adapter, 'POST', '/ag/api/sessions/' + sid + '/message', { content: 'TRIGGER_ERR' });
    assert.equal(errRes.status, 200);
    await new Promise((r) => setTimeout(r, 80));
    const got2 = (await callApi(adapter, 'GET', '/ag/api/sessions/' + sid)).json().session;
    const errMsg = got2.messages.filter((m) => m.role === 'assistant').pop();
    assert.equal(errMsg.status, 'ERROR');
    assert.equal(errMsg.error.includes('sk-resp-secret-999999'), false, 'secret must be redacted');
    assert.match(errMsg.error, /HTTP 401/);

    // 5. Direct unit test: redactSecrets helper
    assert.equal(openAiCompatMod.redactSecrets('Bearer sk-abc123456789 failed', 'sk-abc123456789').includes('sk-abc123456789'), false);
  } finally {
    adapter.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Anthropic Messages API (/v1/messages): cache_control, thinking_delta, role coalescing, redaction & Web AG end-to-end', async () => {
  // 1. Pure payload normalization test: adjacent same-role coalescing + system cache_control + thinking budget
  const payload = anthropicApiMod.buildAnthropicPayload(
    {
      cwd: '/repo/demo',
      messages: [
        { role: 'assistant', text: 'leading orphan assistant should be dropped' },
        { role: 'user', text: 'u1' },
        { role: 'user', text: 'u2' },
        { role: 'assistant', text: 'a1' },
      ],
    },
    'u3',
    { systemPrompt: 'Sys prompt', maxTokens: 4096, promptCaching: true },
    'claude-sonnet-4-5',
    'high'
  );
  assert.equal(payload.messages.length, 3);
  assert.equal(payload.messages[0].role, 'user');
  assert.equal(payload.messages[0].content, 'u1\n\nu2');
  assert.equal(payload.messages[1].role, 'assistant');
  assert.equal(payload.messages[2].role, 'user');
  assert.equal(payload.messages[2].content, 'u3');
  assert.deepEqual(payload.thinking, { type: 'enabled', budget_tokens: 12288 });
  assert.ok(payload.max_tokens > 12288, 'max_tokens must exceed thinking budget_tokens');
  assert.equal(Array.isArray(payload.system), true);
  assert.deepEqual(payload.system[0].cache_control, { type: 'ephemeral' });

  // 2. End-to-end Web AG test with mocked Anthropic SSE stream
  const tmp = makeTempDir('proto-anthropic-');
  const projDir = path.join(tmp, 'proj');
  fs.mkdirSync(projDir, { recursive: true });
  const cfgPath = path.join(tmp, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    antigravity: {
      projects: [{ id: 'p1', name: 'P1', cwd: projDir }],
      anthropic_providers: [{
        id: 'claude',
        name: 'Anthropic Official',
        base_url: 'https://api.anthropic.test/v1',
        api_key_env: 'TEST_ANTHROPIC_KEY',
        default_model: 'claude-sonnet-4-5',
      }],
    },
  }, null, 2), 'utf8');

  const capturedReqs = [];
  const mockFetch = async (url, init) => {
    capturedReqs.push({ url: String(url), method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    if (String(url).endsWith('/models')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ id: 'claude-sonnet-4-5' }, { id: 'claude-opus-4-5' }] }),
      };
    }
    if (String(url).endsWith('/messages')) {
      return makeSseStreamResponse([
        'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":100,"cache_read_input_tokens":80,"output_tokens":1}}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"let me think..."}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Claude 原生 "}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Messages 正常！"}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":25}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]);
    }
    throw new Error('unexpected url: ' + url);
  };

  const adapter = createAntigravityAdapter({
    configFile: cfgPath,
    sessionsFile: path.join(tmp, 'ag_sessions.json'),
    anthropicFetchFn: mockFetch,
    anthropicEnv: { TEST_ANTHROPIC_KEY: 'sk-ant-secret-888888' },
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    disableIdleInboxWatcher: true,
    disableMemoryArchiveTimer: true,
    disableReloadWatcher: true,
    disableDshDiskScan: true,
    disableExternalHarnessDiscovery: true,
  });

  try {
    const hRes = await callApi(adapter, 'GET', '/ag/api/harnesses');
    const anthHarness = hRes.json().harnesses.find((x) => x.id === 'anthropic');
    assert.ok(anthHarness);
    assert.equal(anthHarness.available, true);
    assert.equal(anthHarness.mode, 'http-sse-anthropic');

    const mRes = await callApi(adapter, 'GET', '/ag/api/models?engine=anthropic');
    assert.equal(mRes.status, 200);
    assert.ok(mRes.json().models.some((m) => m.id === 'claude::claude-opus-4-5'));

    const sRes = await callApi(adapter, 'POST', '/ag/api/sessions', {
      projectId: 'p1',
      engine: 'anthropic',
      model: 'claude::claude-sonnet-4-5',
      effort: 'medium',
    });
    assert.equal(sRes.status, 201);
    const sid = sRes.json().session.id;

    const msgRes = await callApi(adapter, 'POST', '/ag/api/sessions/' + sid + '/message', { content: '你好 Claude' });
    assert.equal(msgRes.status, 200);
    await new Promise((r) => setTimeout(r, 80));

    const postReq = capturedReqs.find((r) => r.url.endsWith('/messages'));
    assert.ok(postReq);
    assert.equal(postReq.headers['x-api-key'], 'sk-ant-secret-888888');
    assert.equal(postReq.headers['anthropic-version'], '2023-06-01');
    assert.deepEqual(postReq.body.thinking, { type: 'enabled', budget_tokens: 6144 });

    const got = (await callApi(adapter, 'GET', '/ag/api/sessions/' + sid)).json().session;
    assert.equal(got.status, 'idle');
    const aMsg = got.messages.find((m) => m.role === 'assistant');
    assert.equal(aMsg.text, 'Claude 原生 Messages 正常！');
    assert.equal(aMsg.usage.input_tokens, 100);
    assert.equal(aMsg.usage.output_tokens, 25);
    assert.equal(aMsg.usage.cache_read_tokens, 80);
    assert.equal(aMsg.usage.total_tokens, 125);
  } finally {
    adapter.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Modular frontend web/client/*.js assets: all 8 modules serve HTTP 200 + ETag and pass strict ES5', async () => {
  const tmp = makeTempDir('mod-assets-');
  const adapter = createAntigravityAdapter({
    configFile: path.join(tmp, 'config.json'),
    sessionsFile: path.join(tmp, 'ag_sessions.json'),
    disableAutoDriverTimer: true,
    disableAutoDriverCmdWatcher: true,
    disableIdleInboxWatcher: true,
    disableMemoryArchiveTimer: true,
    disableReloadWatcher: true,
    disableDshDiskScan: true,
    disableExternalHarnessDiscovery: true,
  });
  try {
    const clientModDir = path.join(__dirname, 'web', 'client');
    const files = fs.readdirSync(clientModDir).filter((f) => f.endsWith('.js')).sort();
    assert.ok(files.length >= 8, 'expected >= 8 modular frontend ES5 files');
    for (const f of files) {
      const r = await callApi(adapter, 'GET', '/ag/assets/client/' + f);
      assert.equal(r.status, 200, 'asset ' + f + ' must return 200');
      assert.ok(r.headers.ETag, 'asset ' + f + ' must include ETag');
      assert.equal(/^\s*(?:const|let)\s+/m.test(r.raw), false, f + ' must be strict ES5');
      assert.equal(/=>/.test(r.raw), false, f + ' must not use arrow functions');
      new Function(r.raw);
    }
    // Dynamic asset resolver blocks path traversal and non-whitelisted extensions cleanly with 404
    const trav = await callApi(adapter, 'GET', '/ag/assets/client/..%2f..%2fconfig.json');
    assert.equal(trav.status, 404);
    const badExt = await callApi(adapter, 'GET', '/ag/assets/antigravity.html');
    assert.equal(badExt.status, 404);
    const missing = await callApi(adapter, 'GET', '/ag/assets/client/nonexistent-mod.js');
    assert.equal(missing.status, 404);
  } finally {
    adapter.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Codex subscription quota reader & adaptive bottom-left card + ArrowUp draft preservation guard', async () => {
  const codexQuotaMod = require('./harnesses/codex-quota');
  const tmp = makeTempDir('codex-quota-');
  const codexHome = path.join(tmp, '.codex');
  const sessDayDir = path.join(codexHome, 'sessions', '2026', '12', '23');
  fs.mkdirSync(sessDayDir, { recursive: true });
  fs.writeFileSync(path.join(codexHome, 'auth.json'), JSON.stringify({
    auth_mode: 'chatgpt',
    OPENAI_API_KEY: 'sk-never-leak-this-key',
    tokens: { access_token: 'secret-jwt-token-xyz' },
  }), 'utf8');
  fs.writeFileSync(path.join(codexHome, 'config.toml'), 'model = "gpt-5.4"\n', 'utf8');

  const nowMs = Date.UTC(2026, 11, 23, 8, 0, 0);
  const futureReset5h = Math.floor((nowMs + 2 * 3600 * 1000) / 1000);
  const pastResetWk = Math.floor((nowMs - 60 * 1000) / 1000);
  fs.writeFileSync(path.join(sessDayDir, 'rollout-2026-12-23T08-00-00-test.jsonl'), [
    JSON.stringify({ timestamp: '2026-12-23T07:55:00Z', type: 'session_meta', payload: { id: 'abc' } }),
    JSON.stringify({
      timestamp: '2026-12-23T07:59:00Z',
      type: 'event_msg',
      payload: {
        type: 'token_count',
        rate_limits: {
          limit_id: 'codex_main',
          limit_name: 'GPT-5.4-Codex',
          plan_type: 'pro',
          primary: { used_percent: 28.4, window_minutes: 300, resets_at: futureReset5h },
          secondary: { used_percent: 65.0, window_minutes: 10080, resets_at: pastResetWk },
        },
      },
    }),
  ].join('\n') + '\n', 'utf8');

  try {
    const q = codexQuotaMod.readCodexQuotaStatus(codexHome, nowMs);
    assert.equal(q.available, true);
    assert.equal(q.signedIn, true);
    assert.equal(q.authMode, 'chatgpt');
    assert.equal(q.planType, 'pro');
    assert.equal(q.model, 'gpt-5.4');
    assert.equal(q.usageAvailable, true);
    assert.equal(q.fiveHour.percent, 72);
    assert.equal(q.fiveHour.resetExpired, false);
    assert.equal(q.weekly.percent, 100, 'expired weekly window should report 100% reset');
    assert.equal(q.weekly.resetExpired, true);
    const serialized = JSON.stringify(q);
    assert.equal(serialized.includes('sk-never-leak-this-key'), false);
    assert.equal(serialized.includes('secret-jwt-token-xyz'), false);

    // Verify /ag/api/account/status exposes codex without breaking AGY fields
    const adapter = createAntigravityAdapter({
      configFile: path.join(tmp, 'config.json'),
      sessionsFile: path.join(tmp, 'ag_sessions.json'),
      codexHome,
      disableAutoDriverTimer: true,
      disableAutoDriverCmdWatcher: true,
      disableIdleInboxWatcher: true,
      disableMemoryArchiveTimer: true,
      disableReloadWatcher: true,
      disableDshDiskScan: true,
      disableExternalHarnessDiscovery: true,
    });
    try {
      const res = await callApi(adapter, 'GET', '/ag/api/account/status');
      assert.equal(res.status, 200);
      const body = res.json();
      assert.ok(body.codex && body.codex.planType === 'pro');
      assert.equal(body.codex.fiveHour.percent, 72);
    } finally {
      adapter.shutdown();
    }

    // Verify frontend ArrowUp draft preservation guard + adaptive card ES5 contract
    const clientJs = fs.readFileSync(path.join(__dirname, 'web', 'antigravity-client.js'), 'utf8');
    const acctJs = fs.readFileSync(path.join(__dirname, 'web', 'client', 'account-ui.js'), 'utf8');
    assert.ok(clientJs.includes("var canEnterHist = (state.inputHistIdx === -1) && (val === '' || forceAlt)"), 'ArrowUp must not hijack non-empty draft without Alt');
    assert.ok(clientJs.includes('state.inputHistIdx >= 0') && clientJs.includes('state.inputHistStash'), 'Escape/Down must restore stashed draft');
    assert.ok(acctJs.includes("activeEng !== 'agy' && activeEng !== 'codex'"), 'non-subscription engines must hide quota rings');
    assert.ok(acctJs.includes("activeEng === 'codex'"), 'Codex engine must render subscription rings');
    assert.equal(/^\s*(?:const|let)\s+/m.test(acctJs), false);
    assert.equal(/=>/.test(acctJs), false);
    new Function(acctJs);
    new Function(clientJs);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
