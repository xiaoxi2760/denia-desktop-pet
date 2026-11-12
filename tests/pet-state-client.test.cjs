'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createPetStateClient, MAX_RESPONSE_BYTES, validateBaseURL } = require('../electron/pet-state-client.cjs');

const FIXTURE_DIR = process.env.PET_STATE_CONTRACT_DIR
  || 'D:\\Plugin\\情绪日记\\astrbot_plugin_denia_diary\\contracts\\pet-state-v1';
const FIXTURE_FILES = fs.readdirSync(FIXTURE_DIR).filter((name) => /^(example|error)-.*\.json$/.test(name)).sort();
const fixtures = Object.fromEntries(FIXTURE_FILES.map((name) => [name, JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, name), 'utf8'))]));
const snapshotSchema = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, 'snapshot.schema.json'), 'utf8'));
const READY = fixtures['example-ready.json'];

class FakeClock {
  constructor() {
    this.wall = Date.parse('2026-10-27T14:30:00+08:00');
    this.mono = 0;
    this.nextId = 1;
    this.timers = new Map();
  }

  now = () => this.wall;
  monotonicNow = () => this.mono;

  setTimeout = (callback, delay) => {
    const id = this.nextId++;
    this.timers.set(id, { callback, due: this.mono + Math.max(0, Number(delay) || 0) });
    return id;
  };

  clearTimeout = (id) => { this.timers.delete(id); };

  advanceOnly(milliseconds) {
    this.wall += milliseconds;
    this.mono += milliseconds;
  }

  setWall(milliseconds) { this.wall = milliseconds; }

  async advance(milliseconds) {
    const target = this.mono + milliseconds;
    let turns = 0;
    while (true) {
      const next = [...this.timers.entries()].sort((a, b) => a[1].due - b[1].due)[0];
      if (!next || next[1].due > target) break;
      if (++turns > 100) throw new Error('fake timer loop');
      const [id, timer] = next;
      this.timers.delete(id);
      const step = Math.max(0, timer.due - this.mono);
      this.mono += step;
      this.wall += step;
      timer.callback();
      await flushAsync();
    }
    const remainder = target - this.mono;
    this.mono = target;
    this.wall += remainder;
    await flushAsync();
  }
}

function makeClient(fetchImpl, clock = new FakeClock(), overrides = {}) {
  const client = createPetStateClient({
    fetchImpl,
    now: clock.now,
    monotonicNow: clock.monotonicNow,
    setTimeoutImpl: clock.setTimeout,
    clearTimeoutImpl: clock.clearTimeout,
    requestTimeoutMs: 8000,
    random: () => 0.5,
    ...overrides,
  });
  client.configure({
    enabled: true,
    baseURL: 'http://127.0.0.1:6196/proxy/prefix/',
    expectedAgentId: 'yaya',
    deviceId: 'device-fixture',
    credential: 'fixture-device-token',
  });
  return { client, clock };
}

function jsonResponse(value, status = 200, headers = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

async function flushAsync() {
  for (let i = 0; i < 16; i += 1) await Promise.resolve();
}

function validConfigOverrides(extra = {}) {
  return { expectedAgentId: 'yaya', deviceId: 'device-fixture', ...extra };
}

test('reads every shared example and error fixture without requiring a live endpoint', () => {
  assert.equal(snapshotSchema.properties.schema_version.const, 1);
  assert.ok(snapshotSchema.required.includes('life'));
  assert.ok(snapshotSchema.required.includes('mood'));
  const examples = FIXTURE_FILES.filter((name) => name.startsWith('example-'));
  const errors = FIXTURE_FILES.filter((name) => name.startsWith('error-'));
  assert.ok(examples.length >= 6);
  assert.deepEqual(errors, ['error-401.json', 'error-403.json', 'error-404.json', 'error-429.json', 'error-503.json']);
  for (const name of errors) {
    assert.equal(fixtures[name].schema_version, 1);
    assert.equal(typeof fixtures[name].error.code, 'string');
    assert.equal(typeof fixtures[name].error.message, 'string');
  }
  for (const name of examples) assert.equal(fixtures[name].schema_version, 1);
});

test('accepts all shared example snapshots through the same strict projection', async (t) => {
  for (const name of FIXTURE_FILES.filter((file) => file.startsWith('example-'))) {
    await t.test(name, async () => {
      const clock = new FakeClock();
      const { client } = makeClient(async () => jsonResponse(fixtures[name]), clock);
      const state = await client.connect();
      assert.equal(state.connection, 'connected');
      assert.equal(state.snapshot.agent_id, 'yaya');
      assert.equal(state.snapshot.device_id, 'device-fixture');
      assert.equal(Object.hasOwn(state.snapshot, 'private_file_path'), false);
      client.dispose();
    });
  }
});

test('accepts ready snapshots with an empty current/next window and stale mood without retained timestamps', async (t) => {
  await t.test('ready with no current or next activity', async () => {
    const readyGap = structuredClone(READY);
    readyGap.life.current = null;
    readyGap.life.next = null;
    const { client } = makeClient(async () => jsonResponse(readyGap));
    const state = await client.connect();
    assert.equal(state.connection, 'connected');
    assert.equal(state.snapshot.life.status, 'ready');
    assert.equal(state.snapshot.life.current, null);
    assert.equal(state.snapshot.life.next, null);
    client.dispose();
  });
  await t.test('stale mood with null observed/expiry times', async () => {
    const staleMood = structuredClone(READY);
    staleMood.mood = { status: 'stale', word: null, observed_at: null, valid_until: null };
    const { client } = makeClient(async () => jsonResponse(staleMood));
    const state = await client.connect();
    assert.equal(state.connection, 'connected');
    assert.deepEqual(state.snapshot.mood, staleMood.mood);
    client.dispose();
  });
  await t.test('disabled state may have no readable revision', async () => {
    const disabled = structuredClone(fixtures['example-disabled.json']);
    disabled.life.revision = null;
    const { client } = makeClient(async () => jsonResponse(disabled));
    const state = await client.connect();
    assert.equal(state.connection, 'connected');
    assert.equal(state.snapshot.life.status, 'disabled');
    assert.equal(state.snapshot.life.revision, null);
    client.dispose();
  });
});

test('validates schema string limits by Unicode code point', async (t) => {
  await t.test('60 emoji are within the title limit', async () => {
    const snapshot = structuredClone(READY);
    snapshot.life.current.title = '😀'.repeat(60);
    const { client } = makeClient(async () => jsonResponse(snapshot));
    const state = await client.connect();
    assert.equal(state.connection, 'connected');
    assert.equal(Array.from(state.snapshot.life.current.title).length, 60);
    client.dispose();
  });
  await t.test('61 emoji exceed the title limit', async () => {
    const snapshot = structuredClone(READY);
    snapshot.life.current.title = '😀'.repeat(61);
    const { client } = makeClient(async () => jsonResponse(snapshot));
    const state = await client.connect();
    assert.equal(state.connection, 'protocol_error');
    assert.equal(state.snapshot, null);
    client.dispose();
  });
});

test('accepts a valid proxy-prefix URL and rejects credentials, query, fragment, and non-http schemes', () => {
  assert.equal(
    validateBaseURL('https://example.invalid/reverse/proxy/').snapshotURL,
    'https://example.invalid/reverse/proxy/api/pet/v1/snapshot',
  );
  for (const value of [
    'https://user:pass@example.invalid',
    'https://example.invalid/path?token=x',
    'https://example.invalid/path#section',
    'file:///tmp/test',
    'https://example.invalid/path?',
  ]) assert.equal(validateBaseURL(value), null);
});

test('projects only allowlisted fields, ignores unknown fields, and applies same-revision snapshots', async () => {
  const clock = new FakeClock();
  let call = 0;
  const received = [];
  const fetchImpl = async (url, options) => {
    received.push({ url, options });
    call += 1;
    const snapshot = structuredClone(READY);
    snapshot.private_file_path = 'must-not-leak';
    snapshot.life.unpublished_plan = [{ title: 'private' }];
    snapshot.mood.coordinates = { x: 123, y: 456 };
    if (call === 2) snapshot.life.current.title = '二次同步';
    return jsonResponse(snapshot);
  };
  const { client } = makeClient(fetchImpl, clock);
  const first = await client.connect();
  assert.equal(first.connection, 'connected');
  assert.equal(first.snapshot.life.current.title, '看书');
  const second = await client.refresh();
  assert.equal(second.snapshot.life.revision, first.snapshot.life.revision);
  assert.equal(second.snapshot.life.current.title, '二次同步');
  assert.equal(Object.hasOwn(second.snapshot, 'private_file_path'), false);
  assert.equal(Object.hasOwn(second.snapshot.life, 'unpublished_plan'), false);
  assert.equal(Object.hasOwn(second.snapshot.mood, 'coordinates'), false);
  assert.equal(received[0].url, 'http://127.0.0.1:6196/proxy/prefix/api/pet/v1/snapshot');
  assert.equal(received[0].options.method, 'GET');
  assert.equal(received[0].options.redirect, 'error');
  assert.equal(received[0].options.headers.Authorization, 'Bearer fixture-device-token');
  assert.equal(JSON.stringify(second).includes('fixture-device-token'), false);
  client.dispose();
});

test('checks freshness and activity boundaries using monotonic time when wall time moves backward', async () => {
  const clock = new FakeClock();
  const { client } = makeClient(async () => jsonResponse(READY), clock);
  await client.connect();
  clock.setWall(clock.now() - 24 * 60 * 60 * 1000);
  clock.advanceOnly(60_000);
  let state = client.getState();
  assert.equal(state.stale, true);
  assert.equal(state.estimatedServerTime, '2026-10-27T06:31:00.000Z');
  assert.notEqual(state.lastSuccessAt, null);
  clock.advanceOnly(29 * 60 * 1000);
  state = client.getState();
  assert.equal(state.activityStale, true);
  assert.equal(state.snapshot.life.current.status, 'current');
  assert.equal(state.snapshot.life.next.status, 'planned');
  client.dispose();
});

test('expires mood independently and removes its word without promoting activities', async () => {
  const clock = new FakeClock();
  const soonStale = structuredClone(READY);
  soonStale.mood.observed_at = '2026-10-27T13:00:00+08:00';
  soonStale.mood.valid_until = '2026-10-27T19:00:00+08:00';
  const { client } = makeClient(async () => jsonResponse(soonStale), clock);
  await client.connect();
  clock.advanceOnly(4.5 * 60 * 60 * 1000);
  const state = client.getState();
  assert.equal(state.snapshot.mood.status, 'stale');
  assert.equal(state.snapshot.mood.word, null);
  assert.equal(state.snapshot.life.current.status, 'current');
  assert.equal(state.snapshot.life.next.status, 'planned');
  assert.equal(state.activityStale, true);
  client.dispose();
});

test('keeps one request slot occupied after timeout until a slow fetch actually settles', async () => {
  const clock = new FakeClock();
  const gate = deferred();
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) return gate.promise;
    return jsonResponse(READY);
  };
  const { client } = makeClient(fetchImpl, clock, { requestTimeoutMs: 100 });
  const initial = client.connect();
  await flushAsync();
  assert.equal(calls, 1);
  await clock.advance(100);
  const timedOut = await initial;
  assert.equal(timedOut.connection, 'offline');
  assert.equal(timedOut.stats.inFlight, 1);
  const queued = client.refresh();
  await flushAsync();
  assert.equal(calls, 1);
  gate.resolve(jsonResponse(READY));
  const completed = await queued;
  assert.equal(calls, 2);
  assert.equal(completed.connection, 'connected');
  assert.equal(completed.stats.inFlight, 0);
  assert.equal(completed.stats.maxInFlight, 1);
  assert.equal(completed.snapshot.life.revision, READY.life.revision);
  client.dispose();
});

test('configuration generation changes clear cache and ignore a late old-binding response', async () => {
  const clock = new FakeClock();
  const firstGate = deferred();
  let calls = 0;
  const fetchImpl = async (_url, options) => {
    calls += 1;
    if (calls === 1) return firstGate.promise;
    assert.equal(options.headers.Authorization, 'Bearer second-token');
    const second = structuredClone(READY);
    second.agent_id = 'aimisi';
    second.device_id = 'device-two';
    return jsonResponse(second);
  };
  const { client } = makeClient(fetchImpl, clock);
  const oldConnect = client.connect();
  await flushAsync();
  client.configure({ enabled: true, baseURL: 'http://127.0.0.1:6196/prefix', expectedAgentId: 'aimisi', deviceId: 'device-two', credential: 'second-token' });
  assert.equal(client.getState().snapshot, null);
  const newConnect = client.connect();
  await flushAsync();
  assert.equal(calls, 1);
  firstGate.resolve(jsonResponse(READY));
  await oldConnect;
  const state = await newConnect;
  assert.equal(calls, 2);
  assert.equal(state.snapshot.agent_id, 'aimisi');
  assert.equal(state.snapshot.device_id, 'device-two');
  assert.equal(state.stats.maxInFlight, 1);
  client.dispose();
});

test('401 withdraws cached data immediately even when response cancellation is slow', async () => {
  const cancellation = deferred();
  let calls = 0;
  const { client } = makeClient(async () => {
    calls++;
    if (calls === 1) return jsonResponse(READY);
    return { status: 401, body: { cancel: () => cancellation.promise } };
  });
  await client.connect();
  await flushAsync();
  const failed = await client.refresh();
  assert.equal(failed.connection, 'auth_required');
  assert.equal(failed.snapshot, null);
  assert.equal(failed.lastSuccessAt, null);
  assert.equal(failed.stats.inFlight, 1, 'keep actual network cleanup in its single request slot');
  await client.refresh();
  assert.equal(calls, 2, 'refresh cannot reconnect after withdrawal');
  cancellation.resolve();
  await flushAsync();
  assert.equal(client.getState().stats.inFlight, 0);
  client.dispose();
});

test('explicit reconnect from the immediate auth notification queues behind the abandoned request', async () => {
  const cancellation = deferred();
  let calls = 0;
  let client;
  let reconnectPromise = null;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1 || calls === 3) return jsonResponse(READY);
    return { status: 401, body: { cancel: () => cancellation.promise } };
  };
  ({ client } = makeClient(fetchImpl, new FakeClock(), {
    onState(state) {
      if (state.connection === 'auth_required' && reconnectPromise === null) reconnectPromise = client.connect();
    },
  }));

  await client.connect();
  await client.refresh();
  assert.equal(client.getState().snapshot, null);
  assert.equal(client.getState().stats.inFlight, 1);
  assert.ok(reconnectPromise);
  assert.equal(calls, 2, 'the new request waits while response-body cancellation is pending');

  cancellation.resolve();
  const reconnected = await reconnectPromise;
  assert.equal(reconnected.connection, 'connected');
  assert.equal(reconnected.snapshot.agent_id, 'yaya');
  assert.equal(calls, 3);
  assert.equal(reconnected.stats.inFlight, 0);
  assert.equal(reconnected.stats.maxInFlight, 1);
  client.dispose();
});

test('binding changes during slow 401 cleanup apply only the new binding after settlement', async () => {
  const cancellation = deferred();
  let calls = 0;
  const fetchImpl = async (_url, options) => {
    calls += 1;
    if (calls === 1) return jsonResponse(READY);
    if (calls === 2) return { status: 401, body: { cancel: () => cancellation.promise } };
    assert.equal(options.headers.Authorization, 'Bearer second-token');
    const second = structuredClone(READY);
    second.agent_id = 'aimisi';
    second.device_id = 'device-two';
    return jsonResponse(second);
  };
  const { client } = makeClient(fetchImpl);
  await client.connect();
  await client.refresh();
  assert.equal(client.getState().connection, 'auth_required');

  client.configure({ enabled: true, baseURL: 'https://new.example.invalid/prefix', expectedAgentId: 'aimisi', deviceId: 'device-two', credential: 'second-token' });
  assert.equal(client.getState().snapshot, null);
  const reconnect = client.connect();
  await flushAsync();
  assert.equal(calls, 2);
  cancellation.resolve();
  const state = await reconnect;
  assert.equal(state.connection, 'connected');
  assert.equal(state.snapshot.agent_id, 'aimisi');
  assert.equal(state.snapshot.device_id, 'device-two');
  assert.equal(state.stats.maxInFlight, 1);
  client.dispose();
});

test('dispose during slow 401 cleanup prevents queued work or late state revival', async () => {
  const cancellation = deferred();
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) return jsonResponse(READY);
    return { status: 401, body: { cancel: () => cancellation.promise } };
  };
  const { client } = makeClient(fetchImpl);
  await client.connect();
  await client.refresh();
  client.dispose();
  cancellation.resolve();
  await flushAsync();
  assert.equal(calls, 2);
  assert.equal(client.getState().connection, 'disconnected');
  assert.equal(client.getState().snapshot, null);
  assert.equal(client.getState().stats.inFlight, 0);
});

for (const status of [401, 403]) {
  test(`${status} clears the private snapshot and blocks retries until explicit reconnect`, async () => {
    const clock = new FakeClock();
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      if (calls === 1 || calls === 3) return jsonResponse(READY);
      return new Response(JSON.stringify(fixtures[`error-${status}.json`]), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    };
    const { client } = makeClient(fetchImpl, clock);
    await client.connect();
    assert.ok(client.getState().snapshot);
    const denied = await client.refresh();
    assert.equal(denied.connection, 'auth_required');
    assert.equal(denied.snapshot, null);
    assert.equal(denied.lastSuccessAt, null);
    assert.equal(denied.pollingStopped, true);
    await flushAsync();
    assert.equal(client.getState().stats.inFlight, 0, 'auth response cleanup has settled before retry checks');

    const requestsAfterAuth = calls;
    const refreshed = await client.refresh();
    assert.equal(refreshed.connection, 'auth_required');
    assert.equal(refreshed.pollingStopped, true);
    assert.equal(calls, requestsAfterAuth, 'manual refresh does not retry after auth failure');
    const resumedOnFocus = client.resume();
    assert.equal(resumedOnFocus.connection, 'auth_required');
    assert.equal(resumedOnFocus.pollingStopped, true);
    assert.equal(calls, requestsAfterAuth, 'focus resume does not retry after auth failure');

    await clock.advance(120_000);
    const stopped = client.getState();
    assert.equal(calls, requestsAfterAuth, 'no automatic retry is scheduled');
    assert.equal(stopped.snapshot, null);
    assert.equal(stopped.lastSuccessAt, null);
    assert.equal(stopped.pollingStopped, true);

    const resumed = await client.connect();
    assert.equal(resumed.connection, 'connected');
    assert.equal(resumed.pollingStopped, false);
    assert.ok(resumed.snapshot);
    assert.ok(resumed.lastSuccessAt);
    assert.equal(calls, requestsAfterAuth + 1, 'explicit reconnect starts the next request');
    client.dispose();
  });
}

test('binding mismatch clears the snapshot and stops polling', async () => {
  const clock = new FakeClock();
  const wrong = structuredClone(READY);
  wrong.device_id = 'someone-elses-device';
  const { client } = makeClient(async () => jsonResponse(wrong), clock);
  const state = await client.connect();
  assert.equal(state.connection, 'protocol_error');
  assert.equal(state.error, '角色或设备绑定不匹配');
  assert.equal(state.snapshot, null);
  assert.equal(state.lastSuccessAt, null);
  assert.equal(state.pollingStopped, true);
  client.dispose();
});

test('role mismatch is treated as a permanent binding failure, including after a prior good snapshot', async () => {
  const clock = new FakeClock();
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) return jsonResponse(READY);
    const wrongRole = structuredClone(READY);
    wrongRole.agent_id = 'aimisi';
    return jsonResponse(wrongRole);
  };
  const { client } = makeClient(fetchImpl, clock);
  await client.connect();
  assert.ok(client.getState().snapshot);
  const mismatch = await client.refresh();
  assert.equal(mismatch.connection, 'protocol_error');
  assert.equal(mismatch.error, '角色或设备绑定不匹配');
  assert.equal(mismatch.snapshot, null);
  assert.equal(mismatch.lastSuccessAt, null);
  assert.equal(mismatch.pollingStopped, true);
  client.dispose();
});

test('permanent protocol, missing endpoint, login HTML, and redirects stop retries safely', async (t) => {
  const cases = [
    ['404', async () => new Response(JSON.stringify(fixtures['error-404.json']), { status: 404, headers: { 'content-type': 'application/json' } }), '状态服务地址或接口不存在'],
    ['HTML', async () => new Response('<html>login</html>', { status: 200, headers: { 'content-type': 'text/html' } }), '状态服务返回不兼容数据'],
    ['redirect', async () => {
      const response = jsonResponse(READY);
      Object.defineProperty(response, 'redirected', { value: true });
      return response;
    }, '状态服务返回不兼容数据'],
    ['malformed JSON', async () => new Response('{bad', { status: 200, headers: { 'content-type': 'application/json' } }), '状态服务返回不兼容数据'],
  ];
  for (const [label, fetchImpl, message] of cases) {
    await t.test(label, async () => {
      const clock = new FakeClock();
      let calls = 0;
      const { client } = makeClient(async (...args) => { calls += 1; return fetchImpl(...args); }, clock);
      const state = await client.connect();
      assert.equal(state.connection, 'protocol_error');
      assert.equal(state.error, message);
      assert.equal(state.pollingStopped, true);
      await clock.advance(120_000);
      assert.equal(calls, 1);
      client.dispose();
    });
  }
});

test('rejects an oversized streamed body and validates exact snapshot TTL and activity semantics', async () => {
  const clock = new FakeClock();
  const exactLimit = structuredClone(READY);
  exactLimit.ignored_padding = '';
  const emptySize = Buffer.byteLength(JSON.stringify(exactLimit));
  exactLimit.ignored_padding = 'x'.repeat(MAX_RESPONSE_BYTES - emptySize);
  assert.equal(Buffer.byteLength(JSON.stringify(exactLimit)), MAX_RESPONSE_BYTES);
  const atLimit = makeClient(async () => jsonResponse(exactLimit), clock);
  const accepted = await atLimit.client.connect();
  assert.equal(accepted.connection, 'connected');
  assert.equal(Object.hasOwn(accepted.snapshot, 'ignored_padding'), false);
  atLimit.client.dispose();

  const largeBody = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(MAX_RESPONSE_BYTES + 1));
      controller.close();
    },
  });
  const { client } = makeClient(async () => new Response(largeBody, { status: 200, headers: { 'content-type': 'application/json' } }), clock);
  const oversized = await client.connect();
  assert.equal(oversized.connection, 'protocol_error');
  assert.equal(oversized.snapshot, null);
  client.dispose();

  const bad = structuredClone(READY);
  bad.valid_until = '2026-10-27T14:32:00+08:00';
  const second = makeClient(async () => jsonResponse(bad), new FakeClock());
  const invalid = await second.client.connect();
  assert.equal(invalid.connection, 'protocol_error');
  assert.equal(invalid.snapshot, null);
  second.client.dispose();
});

test('honors Retry-After without shortening long server delays', async () => {
  const clock = new FakeClock();
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) return new Response(JSON.stringify(fixtures['error-429.json']), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '120' } });
    return jsonResponse(READY);
  };
  const { client } = makeClient(fetchImpl, clock);
  const limited = await client.connect();
  assert.equal(limited.connection, 'offline');
  assert.equal(limited.error, '状态同步请求受限');
  await client.refresh();
  client.resume();
  await client.connect();
  assert.equal(calls, 1);
  await clock.advance(119_999);
  assert.equal(calls, 1);
  await clock.advance(1);
  assert.equal(calls, 2);
  assert.equal(client.getState().connection, 'connected');
  client.dispose();
});

test('a changed configuration can reconnect immediately after a Retry-After cooldown', async () => {
  const clock = new FakeClock();
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) return new Response(JSON.stringify(fixtures['error-429.json']), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '120' } });
    return jsonResponse(READY);
  };
  const { client } = makeClient(fetchImpl, clock);
  await client.connect();
  client.configure({ enabled: true, baseURL: 'https://different.example.invalid/prefix', expectedAgentId: 'yaya', deviceId: 'device-fixture', credential: 'new-fixture-token' });
  const reconnected = await client.connect();
  assert.equal(calls, 2);
  assert.equal(reconnected.connection, 'connected');
  client.dispose();
});

test('freshness notifications continue during a long Retry-After without an early network request', async () => {
  const clock = new FakeClock();
  const updates = [];
  let calls = 0;
  const expiringMood = structuredClone(READY);
  expiringMood.mood.observed_at = '2026-10-27T08:30:30+08:00';
  expiringMood.mood.valid_until = '2026-10-27T14:30:30+08:00';
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) return jsonResponse(expiringMood);
    return new Response(JSON.stringify(fixtures['error-429.json']), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '120' } });
  };
  const { client } = makeClient(fetchImpl, clock, { onState: (state) => updates.push(state) });
  await client.connect();
  await client.refresh();
  assert.equal(client.getState().connection, 'offline');
  const before = calls;
  await clock.advance(30_000);
  assert.equal(calls, before);
  assert.ok(updates.some((state) => state.snapshot?.mood.status === 'stale' && state.stats.requests === before));
  client.dispose();
});

test('protocol stop keeps TTL notifications active for the previous snapshot', async () => {
  const clock = new FakeClock();
  const updates = [];
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) return jsonResponse(READY);
    return new Response(JSON.stringify(fixtures['error-404.json']), { status: 404, headers: { 'content-type': 'application/json' } });
  };
  const { client } = makeClient(fetchImpl, clock, { onState: (state) => updates.push(state) });
  await client.connect();
  await client.refresh();
  assert.equal(client.getState().connection, 'protocol_error');
  assert.equal(client.getState().pollingStopped, true);
  await clock.advance(60_000);
  assert.equal(calls, 2);
  assert.ok(updates.some((state) => state.connection === 'protocol_error' && state.stale === true));
  await clock.advance(29 * 60 * 1000);
  assert.equal(client.getState().activityStale, true);
  assert.equal(calls, 2);
  await clock.advance(9 * 60 * 60 * 1000);
  assert.ok(updates.some((state) => state.estimatedServerTime === '2026-10-27T16:00:00.000Z' && state.activityStale === true));
  assert.equal(calls, 2);
  client.dispose();
});

test('uses safe state payloads only and never returns response bodies or credentials in errors', async () => {
  const clock = new FakeClock();
  const body = '{"private":"secret-response"}';
  const { client } = makeClient(async () => new Response(body, { status: 503, headers: { 'content-type': 'application/json' } }), clock);
  const state = await client.connect();
  const serialized = JSON.stringify(state);
  assert.equal(state.connection, 'offline');
  assert.equal(serialized.includes(body), false);
  assert.equal(serialized.includes('fixture-device-token'), false);
  client.dispose();
});

