'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createUnifiedChatClient } = require('../electron/unified-chat-client.cjs');

const CREDENTIAL = `denia2.${'a'.repeat(43)}`;

function connection(overrides = {}) {
  return {
    enabled: true,
    baseURL: 'https://example.invalid/prefix',
    expectedAgentId: 'yaya',
    deviceId: 'device-yaya',
    scopeId: 'scope-one',
    platformSubjectId: 'subject-one',
    presetId: 'preset-one',
    namespace: 'ns-one',
    credential: CREDENTIAL,
    ...overrides,
  };
}

function jsonResponse(status, payload) {
  const bytes = Buffer.from(JSON.stringify({protocol_version:2,device_id:'device-yaya',...payload}), 'utf8');
  return {
    status,
    headers: { get: (name) => (String(name).toLowerCase() === 'content-length' ? String(bytes.length) : null) },
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
}

function textResponse(status, text) {
  const bytes = Buffer.from(text, 'utf8');
  return {
    status,
    headers: { get: (name) => (String(name).toLowerCase() === 'content-length' ? String(bytes.length) : null) },
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  };
}

function completedTurn(extra = {}) {
  return {
    protocol_version: 2,
    ok: true,
    status: 'completed',
    request_id: 'req_0123456789abcdef',
    turn_id: `turn_${'a'.repeat(32)}`,
    agent_id: 'yaya',
    device_id: 'device-yaya',
    validated_reply: '今天也要好好的呀',
    validation: 'accepted',
    degraded: false,
    delivery_status: 'ready',
    ...extra,
  };
}

function capabilitiesPayload(extra = {}) {
  return {
    ok: true,
    protocol_version: 2,
    device_id: 'device-yaya',
    agent_id: 'yaya',
    scope_id: 'scope-one',
    platform_subject_id: 'subject-one',
    preset_id: 'preset-one',
    namespace: 'ns-one',
    capabilities: { chat: true, turn_query: true, state_read: false, speech: false },
    ...extra,
  };
}

function makeClient(fetchImpl, options = {}) {
  const client = createUnifiedChatClient({
    fetchImpl,
    requestIdFactory: () => 'req_0123456789abcdef',
    ...options,
  });
  client.configure(connection());
  return client;
}

test('reads capabilities over the fixed v2 endpoint and rejects a foreign protocol version', async () => {
  const calls = [];
  const client = makeClient(async (url, options) => {
    calls.push({ url, options });
    return jsonResponse(200, capabilitiesPayload());
  });

  const result = await client.capabilities();
  assert.equal(result.ok, true);
  assert.equal(result.capabilities.chat, true);
  assert.equal(result.capabilities.turnQuery, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://example.invalid/prefix/api/pet/v2/capabilities');
  assert.equal(calls[0].options.method, 'GET');
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(calls[0].options.headers.authorization, `Bearer ${CREDENTIAL}`);
  assert.equal(calls[0].options.body, undefined);

  const badVersion = makeClient(async () => jsonResponse(200, capabilitiesPayload({ protocol_version: 1 })));
  const failed = await badVersion.capabilities();
  assert.equal(failed.ok, false);
  assert.equal(failed.kind, 'protocol');
});

test('distinguishes 401 authorization failures from 503 service unavailability', async () => {
  const unauthorized = makeClient(async () => jsonResponse(401, { ok: false, error: 'unauthorized' }));
  const authResult = await unauthorized.capabilities();
  assert.equal(authResult.ok, false);
  assert.equal(authResult.kind, 'auth');
  assert.equal(authResult.message, '聊天授权被拒绝，请检查设备凭据或角色授权');
  assert.equal('body' in authResult, false);
  assert.equal('response' in authResult, false);
  assert.equal(JSON.stringify(authResult).includes(CREDENTIAL), false);

  const forbidden = makeClient(async () => jsonResponse(403, { ok: false }));
  const forbiddenResult = await forbidden.capabilities();
  assert.equal(forbiddenResult.kind, 'forbidden');

  const unavailable = makeClient(async () => jsonResponse(503, { ok: false }));
  const serverResult = await unavailable.capabilities();
  assert.equal(serverResult.ok, false);
  assert.equal(serverResult.kind, 'server');
  assert.equal(serverResult.message, '聊天服务暂不可用，凭据已保留');
  assert.notEqual(serverResult.kind, authResult.kind);

  // The credential survives a 503 and no legacy endpoint is contacted.
  const state = unavailable.getState();
  assert.equal(state.hasCredential, true);
  assert.equal(state.configured, true);
});

test('never falls back to a legacy protocol when the v2 chat endpoint fails', async () => {
  const urls = [];
  const client = makeClient(async (url) => {
    urls.push(url);
    return jsonResponse(503, { ok: false });
  });

  const result = await client.send('你好');
  assert.equal(result.ok, false);
  assert.equal(result.kind, 'server');
  assert.equal(urls.length, 1);
  assert.equal(urls[0], 'https://example.invalid/prefix/api/pet/v2/chat');
  assert.equal(urls.some((url) => url.includes('/api/pet/v1/')), false);
});

test('rejects a role or device mismatch reported by the server', async () => {
  const wrongAgent = makeClient(async () => jsonResponse(200, capabilitiesPayload({ agent_id: 'someone-else' })));
  const agentResult = await wrongAgent.capabilities();
  assert.equal(agentResult.ok, false);
  assert.equal(agentResult.kind, 'identity');

  const wrongDevice = makeClient(async () => jsonResponse(200, capabilitiesPayload({ device_id: 'other-device' })));
  const deviceResult = await wrongDevice.capabilities();
  assert.equal(deviceResult.kind, 'identity');

  const wrongScope = makeClient(async () => jsonResponse(200, capabilitiesPayload({ scope_id: 'scope-two' })));
  const scopeResult = await wrongScope.capabilities();
  assert.equal(scopeResult.kind, 'identity');
});

test('rejects oversized responses and requires redirects to be refused', async () => {
  const huge = 'x'.repeat(64 * 1024 + 10);
  const bigClient = makeClient(async () => textResponse(200, JSON.stringify({ ok: true, payload: huge })));
  const bigResult = await bigClient.capabilities();
  assert.equal(bigResult.ok, false);
  assert.equal(bigResult.kind, 'protocol');

  let seenOptions = null;
  const redirectClient = makeClient(async (url, options) => {
    seenOptions = options;
    throw new TypeError('fetch failed: unexpected redirect');
  });
  const redirectResult = await redirectClient.capabilities();
  assert.equal(redirectResult.ok, false);
  assert.equal(redirectResult.kind, 'network');
  assert.equal(seenOptions.redirect, 'error');
});

test('recovers a timed out turn by querying the original request id only', async () => {
  const calls = [];
  const client = createUnifiedChatClient({
    requestIdFactory: () => 'req_0123456789abcdef',
    requestTimeoutMs: 20,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (options.method === 'POST') {
        return new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort', () => reject(new Error('aborted')));
        });
      }
      return jsonResponse(200, completedTurn());
    },
  });
  client.configure(connection());

  const timedOut = await client.send('晚安');
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.kind, 'timeout');
  assert.equal(timedOut.requestId, 'req_0123456789abcdef');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://example.invalid/prefix/api/pet/v2/chat');
  assert.deepEqual(JSON.parse(calls[0].options.body), { request_id: 'req_0123456789abcdef', text: '晚安' });

  const resumed = await client.resume();
  assert.equal(resumed.ok, true);
  assert.equal(resumed.text, '今天也要好好的呀');
  assert.equal(resumed.requestId, 'req_0123456789abcdef');
  assert.equal(resumed.turnId, `turn_${'a'.repeat(32)}`);
  assert.equal(resumed.validation, 'accepted');
  assert.equal(resumed.degraded, false);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, 'https://example.invalid/prefix/api/pet/v2/turns/req_0123456789abcdef');
  assert.equal(calls[1].options.method, 'GET');
  assert.equal(calls.filter((call) => call.options.method === 'POST').length, 1);
});

test('re-posting the same text after a timeout reuses the original request id', async () => {
  const calls = [];
  const client = createUnifiedChatClient({
    requestIdFactory: () => 'req_0123456789abcdef',
    requestTimeoutMs: 20,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (options.method === 'POST') {
        return new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort', () => reject(new Error('aborted')));
        });
      }
      return jsonResponse(200, completedTurn());
    },
  });
  client.configure(connection());

  await client.send('晚安');
  const again = await client.send('晚安');
  assert.equal(again.ok, true);
  assert.equal(again.requestId, 'req_0123456789abcdef');
  assert.equal(calls.filter((call) => call.options.method === 'POST').length, 1);
  assert.equal(calls.filter((call) => call.options.method === 'GET').length, 1);
  assert.equal(calls[1].url.endsWith('/api/pet/v2/turns/req_0123456789abcdef'), true);
});

test('refuses a different message while a turn is still pending', async () => {
  const calls = [];
  const client = makeClient(async (url, options) => {
    calls.push({ url, options });
    return jsonResponse(202, { ok: true, status: 'generating', request_id: 'req_0123456789abcdef', turn_id: `turn_${'b'.repeat(32)}` });
  });

  const pending = await client.send('你好');
  assert.equal(pending.ok, false);
  assert.equal(pending.kind, 'pending');
  assert.match(pending.message, /查回/);
  assert.equal(client.getState().pendingRequestId, 'req_0123456789abcdef');

  const rejected = await client.send('换个话题');
  assert.equal(rejected.ok, false);
  assert.equal(rejected.kind, 'busy');
  assert.equal(calls.length, 1);
  assert.equal(calls.filter((call) => call.options.method === 'POST').length, 1);
});

test('blocks further sends after an uncertain turn until an administrator resolves it', async () => {
  const client = makeClient(async () => jsonResponse(409, {
    ok: false,
    status: 'uncertain',
    request_id: 'req_0123456789abcdef',
    turn_id: `turn_${'c'.repeat(32)}`,
    error_code: 'settlement_uncertain',
  }));

  const failed = await client.send('你好');
  assert.equal(failed.ok, false);
  assert.equal(failed.kind, 'uncertain');
  assert.equal(failed.message, '该回合状态待管理员确认，暂不能继续发送');
  assert.equal(client.getState().blocked, true);

  const blocked = await client.send('再试一次');
  assert.equal(blocked.ok, false);
  assert.equal(blocked.kind, 'uncertain');
});

test('reports a failed turn without any dialogue text', async () => {
  const client = makeClient(async () => jsonResponse(409, {
    ok: false,
    status: 'failed',
    request_id: 'req_0123456789abcdef',
    turn_id: `turn_${'d'.repeat(32)}`,
    error_code: 'generation_failed',
  }));

  const failed = await client.send('你好');
  assert.equal(failed.ok, false);
  assert.equal(failed.kind, 'failed');
  assert.equal('text' in failed, false);
  assert.equal(JSON.stringify(failed).includes('你好'), false);
});

test('a completed turn clears pending state without exposing the input or credential', async () => {
  const client = makeClient(async () => jsonResponse(200, completedTurn()));
  const first = await client.send('你好');
  assert.equal(first.ok, true);

  const state = client.getState();
  assert.equal(state.pendingRequestId, null);
  assert.equal(state.hasCredential, true);
  assert.equal(JSON.stringify(state).includes(CREDENTIAL), false);
  assert.equal(JSON.stringify(state).includes('你好'), false);
});

test('a late response from an old connection never overwrites the new connection', async () => {
  let releaseOld = null;
  const calls = [];
  const client = createUnifiedChatClient({
    requestIdFactory: () => 'req_0123456789abcdef',
    fetchImpl: async (url, options) => {
      calls.push(url);
      if (url.endsWith('/api/pet/v2/chat')) {
        return new Promise((resolve) => {
          releaseOld = () => resolve(jsonResponse(200, completedTurn()));
        });
      }
      return jsonResponse(200, capabilitiesPayload());
    },
  });
  client.configure(connection());

  const inFlight = client.send('你好');
  await new Promise((resolve) => setImmediate(resolve));

  client.configure(connection({ deviceId: 'device-two', expectedAgentId: 'yaya' }));
  assert.equal(client.getState().deviceId, 'device-two');

  releaseOld();
  const late = await inFlight;
  assert.equal(late.ok, false);
  assert.equal(late.kind, 'cancelled');
  assert.equal(client.getState().deviceId, 'device-two');
  assert.equal(client.getState().pendingRequestId, null);
});

test('a new connection drops the previous pending turn', async () => {
  const client = makeClient(async () => jsonResponse(202, {
    ok: true, status: 'accepted', request_id: 'req_0123456789abcdef', turn_id: `turn_${'e'.repeat(32)}`,
  }));
  await client.send('你好');
  assert.equal(client.getState().pendingRequestId, 'req_0123456789abcdef');

  client.configure(connection({ deviceId: 'device-two' }));
  assert.equal(client.getState().pendingRequestId, null);
  const resumed = await client.resume();
  assert.equal(resumed.ok, false);
  assert.equal(resumed.kind, 'idle');
});

test('refuses malformed completed payloads and never leaks the raw body', async () => {
  const badValidation = makeClient(async () => jsonResponse(200, completedTurn({ validation: 'unknown' })));
  const invalid = await badValidation.send('你好');
  assert.equal(invalid.ok, false);
  assert.equal(invalid.kind, 'protocol');
  assert.equal(JSON.stringify(invalid).includes('unknown'), false);

  const missingDelivery = makeClient(async () => jsonResponse(200, completedTurn({ delivery_status: 'pending' })));
  const delivery = await missingDelivery.send('你好');
  assert.equal(delivery.kind, 'protocol');

  const wrongAgent = makeClient(async () => jsonResponse(200, completedTurn({ agent_id: 'other' })));
  const identity = await wrongAgent.send('你好');
  assert.equal(identity.kind, 'identity');
});

test('reposts the original request id when a turn query reports the turn is missing', async () => {
  const calls = [];
  let posts = 0;
  const client = makeClient(async (url, options) => {
    calls.push({ url, options });
    if (options.method === 'GET') return jsonResponse(404, { ok: false, error_code: 'turn_not_found' });
    posts += 1;
    if (posts === 1) {
      return jsonResponse(202, { ok: true, status: 'accepted', request_id: 'req_0123456789abcdef', turn_id: `turn_${'f'.repeat(32)}` });
    }
    return jsonResponse(200, completedTurn());
  });

  const first = await client.send('你好');
  assert.equal(first.ok, false);
  assert.equal(first.kind, 'pending');

  const resumed = await client.resume();
  assert.equal(resumed.ok, true);
  assert.equal(resumed.requestId, 'req_0123456789abcdef');
  const postCalls = calls.filter((call) => call.options.method === 'POST');
  assert.equal(postCalls.length, 2);
  assert.deepEqual(JSON.parse(postCalls[1].options.body), { request_id: 'req_0123456789abcdef', text: '你好' });
});

test('rejects a chat body that carries identity fields', async () => {
  let body = null;
  const client = makeClient(async (url, options) => {
    body = JSON.parse(options.body);
    return jsonResponse(200, completedTurn());
  });
  await client.send('你好');
  assert.deepEqual(Object.keys(body).sort(), ['request_id', 'text']);
  assert.equal('device_id' in body, false);
  assert.equal('agent_id' in body, false);
});
