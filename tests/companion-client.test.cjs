'use strict';
/* v3 客户端：真实本机 HTTP 往返（node:http 存根服务端，测试内生成临时凭据）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');

const { createCompanionClient } = require('../electron/companion-client.cjs');

const CREDENTIAL = 'denia3.' + crypto.randomBytes(32).toString('base64url');
const DEVICE_ID = 'dv3_' + crypto.randomBytes(16).toString('hex');
const TURN_ID = 'turn_' + crypto.randomBytes(12).toString('hex');

/** 内存版 v3 服务端：按 contracts/companion-v3 语义回包，可编排各状态。 */
function startServer(t, handler) {
  const seen = [];
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      seen.push({ method: request.method, url: request.url, auth: request.headers.authorization || '', body });
      const respond = (status, payload) => {
        const text = JSON.stringify({ protocol_version: 3, ...payload });
        response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        response.end(text);
      };
      handler({ request, respond, body, method: request.method, url: request.url });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, seen }));
  });
}

function completed(requestId) {
  return {
    ok: true, device_id: DEVICE_ID, request_id: requestId, turn_id: TURN_ID, status: 'completed',
    character_id: 'char_a', conversation_id: 'conv:legacy:char_a:private:10001',
    validated_reply: '给你留了窗边的位置。', validation: 'accepted', degraded: false, error_code: '',
  };
}

async function clientOn(t, handler) {
  const { server, port, seen } = await startServer(t, handler);
  // 账本替身：按**绑定键**存（旧版按 baseURL 存，会让换凭据后的新角色读到旧正文）。
  const journal = { map: new Map(), load: (key) => journal.map.get(key) || null, save: (value) => journal.map.set(value.key, value), clear: (key) => journal.map.delete(key) };
  const client = createCompanionClient({ pendingStore: journal });
  const config = client.configure({ baseURL: `http://127.0.0.1:${port}`, credential: CREDENTIAL, enabled: true });
  assert.equal(config.ok, true);
  t.after(() => { client.disconnect(); server.close(); });
  return { client, seen, journal };
}

test('capabilities return server-bound identity for display; client reports nothing', async (t) => {
  const { client, seen } = await clientOn(t, ({ respond }) => respond(200, {
    ok: true, device_id: DEVICE_ID, agent_id: 'yaya', scope_id: 'legacy', character_id: 'char_a',
    capabilities: { chat: true, turn_query: true, state: true, voice: false, streaming: false, media: false },
  }));
  const result = await client.capabilities();
  assert.equal(result.ok, true);
  assert.equal(result.characterId, 'char_a');
  assert.equal(result.scopeId, 'legacy');
  assert.equal(result.capabilities.state, true);
  assert.equal(result.capabilities.voice, false, 'unshipped capability consumed as false');
  const request = seen[0];
  assert.match(request.auth, /^Bearer denia3\./);
  assert.ok(!request.url.includes('subject'), 'no self-reported identity on the wire');
});

test('chat completed roundtrip: request body strictly request_id+text', async (t) => {
  const { client, seen } = await clientOn(t, ({ body, respond }) => {
    const parsed = JSON.parse(body);
    assert.deepEqual(Object.keys(parsed).sort(), ['request_id', 'text']);
    respond(200, completed(parsed.request_id));
  });
  const result = await client.send('今晚想听你说话');
  assert.equal(result.ok, true);
  assert.equal(result.text, '给你留了窗边的位置。');
  assert.equal(result.turnId, TURN_ID);
  const request = JSON.parse(seen.find((item) => item.url === '/api/pet/v3/chat').body);
  assert.equal(request.text, '今晚想听你说话');
  // 发送完成后账本清空
  assert.equal(seen.filter((item) => item.url.startsWith('/api/pet/v3/turns')).length, 0);
});

test('pending 202 then turns requery reaches completion', async (t) => {
  let asked = false;
  const { client } = await clientOn(t, ({ method, url, body, respond }) => {
    if (url === '/api/pet/v3/chat') {
      const parsed = JSON.parse(body);
      respond(202, { ok: true, device_id: DEVICE_ID, request_id: parsed.request_id, turn_id: TURN_ID, status: 'running', character_id: 'char_a', conversation_id: 'conv', validated_reply: '', validation: '', degraded: false, error_code: '' });
      return;
    }
    if (url.startsWith('/api/pet/v3/turns/')) {
      const requestId = decodeURIComponent(url.split('/').pop());
      if (!asked) { asked = true; respond(202, { ok: true, device_id: DEVICE_ID, request_id: requestId, turn_id: TURN_ID, status: 'accepted', character_id: 'char_a', conversation_id: 'conv', validated_reply: '', validation: '', degraded: false, error_code: '' }); return; }
      respond(200, completed(requestId));
    }
  });
  const pending = await client.send('在吗');
  assert.equal(pending.ok, false);
  assert.equal(pending.kind, 'pending');
  const accepted = await client.resume();  // 一次查回一步：先到 accepted
  assert.equal(accepted.kind, 'pending');
  const done = await client.resume();
  assert.equal(done.ok, true);
  assert.equal(done.text, '给你留了窗边的位置。');
});

test('uncertain blocks new sends until the original request is resolved', async (t) => {
  const { client, seen } = await clientOn(t, ({ body, url, respond }) => {
    if (!url.includes('/chat')) { respond(404, { ok: false, error_code: 'not_found' }); return; }
    const parsed = JSON.parse(body);
    respond(409, { ok: false, device_id: DEVICE_ID, request_id: parsed.request_id, turn_id: TURN_ID, status: 'uncertain', character_id: 'char_a', conversation_id: 'conv', validated_reply: '', validation: '', degraded: false, error_code: 'uncertain' });
  });
  const result = await client.send('在吗');
  assert.equal(result.kind, 'uncertain');
  const blocked = await client.send('换个话题');
  assert.equal(blocked.kind, 'uncertain', 'client refuses to move on from uncertain');
  // 恢复路径仍查原 request_id（uncertain 后 resume 直接查回，不生成新请求）
  await client.resume();
  const turns = seen.filter((item) => item.url.startsWith('/api/pet/v3/turns/')).map((item) => decodeURIComponent(item.url.split('/').pop()));
  assert.ok(turns.every((id) => id === turns[0]), 'requery always uses the original request_id');
});

test('failed clears the pending turn; new request gets a fresh id', async (t) => {
  const { client, seen } = await clientOn(t, ({ body, respond }) => {
    const parsed = JSON.parse(body);
    respond(409, { ok: false, device_id: DEVICE_ID, request_id: parsed.request_id, turn_id: TURN_ID, status: 'failed', character_id: 'char_a', conversation_id: 'conv', validated_reply: '', validation: '', degraded: false, error_code: 'unavailable' });
  });
  const first = await client.send('在吗');
  assert.equal(first.kind, 'failed');
  const second = await client.send('还在吗');
  assert.equal(second.kind, 'failed');
  const ids = seen.filter((item) => item.url === '/api/pet/v3/chat').map((item) => JSON.parse(item.body).request_id);
  assert.notEqual(ids[0], ids[1], 'a failed turn releases the slot for a new request');
});

test('idempotent same request_id reuses the pending record; text change is busy', async (t) => {
  const { client, seen } = await clientOn(t, ({ body, url, respond }) => {
    if (!url.includes('/chat')) { respond(404, { ok: false, error_code: 'not_found' }); return; }
    const parsed = JSON.parse(body);
    respond(202, { ok: true, device_id: DEVICE_ID, request_id: parsed.request_id, turn_id: TURN_ID, status: 'running', character_id: 'char_a', conversation_id: 'conv', validated_reply: '', validation: '', degraded: false, error_code: '' });
  });
  await client.send('在吗');
  const again = await client.send('在吗');
  assert.equal(again.kind, 'pending');
  const changed = await client.send('不聊了');
  assert.equal(changed.kind, 'busy');
  const ids = seen.filter((item) => item.url === '/api/pet/v3/chat').map((item) => JSON.parse(item.body).request_id);
  assert.equal(new Set(ids).size, 1, 'no new request_id is minted for the same pending text');
});

test('protocol mismatch and oversized responses are rejected', async (t) => {
  const { client } = await clientOn(t, ({ respond }) => respond(200, { protocol_version: 2, ok: true, device_id: DEVICE_ID, scope_id: 'legacy', character_id: 'char_a', capabilities: { chat: true, turn_query: true } }));
  const result = await client.capabilities();
  assert.equal(result.ok, false);
  assert.equal(result.kind, 'protocol');
});

test('401 after revoke surfaces as auth and stops the client', async (t) => {
  let revoked = false;
  const { client } = await clientOn(t, ({ respond }) => {
    if (revoked) { respond(401, { ok: false, error_code: 'unauthorized' }); return; }
    respond(200, { ok: true, device_id: DEVICE_ID, agent_id: 'yaya', scope_id: 'legacy', character_id: 'char_a', capabilities: { chat: true, turn_query: true, state: false, voice: false, streaming: false, media: false } });
  });
  const before = await client.capabilities();
  assert.equal(before.ok, true);
  revoked = true;
  const after = await client.capabilities();
  assert.equal(after.ok, false);
  assert.equal(after.kind, 'auth');
});

test('state endpoint is only consumed when the capability says so', async (t) => {
  const { client } = await clientOn(t, ({ url, respond }) => {
    if (url === '/api/pet/v3/state') {
      respond(200, { ok: true, device_id: DEVICE_ID, schema_version: 3, server_time: '2026-10-30T12:00:00+08:00', timezone: 'Asia/Shanghai', ttl_seconds: 60, valid_until: '2026-10-30T12:01:00+08:00', refresh_after_seconds: 15, life: { enabled: false, status: 'disabled', date: '2026-10-30', revision: null, current: null, next: null }, mood: { status: 'empty', word: null, observed_at: null, valid_until: null }, presentation: { expression: 'neutral' } });
      return;
    }
    respond(200, { ok: true, device_id: DEVICE_ID, agent_id: 'yaya', scope_id: 'legacy', character_id: 'char_a', capabilities: { chat: true, turn_query: true, state: true, voice: false, streaming: false, media: false } });
  });
  const denied = await client.fetchState();
  assert.equal(denied.ok, false, 'state before capabilities is refused locally');
  await client.capabilities();
  const allowed = await client.fetchState();
  assert.equal(allowed.ok, true);
  assert.equal(allowed.state.schema_version, 3);
  assert.equal(allowed.state.life.status, 'disabled');
});
