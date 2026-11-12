'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const launcherPath = path.join(__dirname, '..', 'app', 'launcher.html');
const launcherHtml = fs.readFileSync(launcherPath, 'utf8');
const inlineScripts = [...launcherHtml.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script\s*>/gi)];
assert.equal(inlineScripts.length, 1, 'launcher.html should have one inline script for this harness');
const launcherScript = inlineScripts[0][1];

class FakeElement {
  constructor(id = '', tagName = 'div') {
    this.id = id;
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.listeners = new Map();
    this.style = {};
    this.hidden = false;
    this.checked = false;
    this.value = '';
    this.textContent = '';
    this.className = '';
    this.name = '';
    this.type = '';
    this.parentElement = null;
  }

  set innerHTML(value) {
    this._innerHTML = String(value ?? '');
    this.textContent = this._innerHTML;
    this.children = [];
  }

  get innerHTML() {
    return this._innerHTML || '';
  }

  append(...nodes) {
    for (const node of nodes) {
      if (!node) continue;
      node.parentElement = this;
      this.children.push(node);
    }
  }

  addEventListener(type, callback) {
    const list = this.listeners.get(type) || [];
    list.push(callback);
    this.listeners.set(type, list);
  }

  async click() {
    const event = { preventDefault() {}, stopPropagation() {} };
    for (const callback of this.listeners.get('click') || []) await callback(event);
  }
}

class FakeDocument {
  constructor(html, seeds = {}) {
    this.elements = [];
    this.byId = new Map();
    for (const [, id] of html.matchAll(/\bid="([^"]+)"/g)) {
      if (!this.byId.has(id)) this.byId.set(id, this.createElementWithId(id));
    }
    this.h1 = new FakeElement('', 'h1');
    this.register(this.h1);
    for (const [id, seed] of Object.entries(seeds)) Object.assign(this.getElementById(id), seed);
    this.title = '';
  }

  register(element) {
    this.elements.push(element);
    return element;
  }

  createElementWithId(id) {
    return this.register(new FakeElement(id));
  }

  createElement(tagName) {
    return this.register(new FakeElement('', tagName));
  }

  getElementById(id) {
    if (!this.byId.has(id)) this.byId.set(id, this.createElementWithId(id));
    return this.byId.get(id);
  }

  querySelector(selector) {
    if (selector === 'h1') return this.h1;
    const match = selector.match(/^input\[name=["']([^"']+)["']\]:checked$/);
    if (match) return this.elements.find((el) => el.tagName === 'INPUT' && el.name === match[1] && el.checked) || null;
    return null;
  }
}

function publicConfig(overrides = {}) {
  return {
    enabled: true,
    baseURL: 'http://example.test/proxy',
    expectedAgentId: 'fake-agent',
    deviceId: 'fake-device',
    hasCredential: true,
    ...overrides,
  };
}

function state(connection = 'disconnected', overrides = {}) {
  return {
    connection,
    snapshot: null,
    lastSuccessAt: null,
    stale: false,
    activityStale: false,
    estimatedServerTime: null,
    error: null,
    pollingStopped: false,
    stats: { requests: 0, inFlight: 0, maxInFlight: 1 },
    ...overrides,
  };
}

async function createLauncherHarness(options = {}) {
  const document = new FakeDocument(launcherHtml, options.seeds || {});
  const calls = [];
  const forbiddenCalls = [];
  const windowListeners = new Map();
  const call = (name, args = []) => calls.push({ name, args });
  const api = {
    async launcherState() {
      call('launcherState');
      return {
        cfg: { form: 'red', size: 'standard', dpr: 2, phys: 'off', skip: false },
        forms: [{ key: 'red', label: '红', desc: '' }],
        sizes: ['standard'],
        dprs: [{ value: 2, label: '标准', desc: '' }],
        phys: [{ key: 'off', label: '关闭', desc: '' }],
        running: false,
        petName: '假角色',
      };
    },
    async backendState() {
      call('backendState');
      return {
        backends: [{ key: 'standalone', label: '独立后端' }],
        backend: 'standalone',
        bridge: { consoleToken: '', ownerQQ: '', bridgePort: 3100, sshHost: '' },
        bridgeOk: false,
      };
    },
    async stateSyncConfig() {
      call('stateSyncConfig');
      if (options.configThrows) throw new Error(options.configThrows);
      return options.configResult ?? publicConfig({ hasCredential: false });
    },
    async stateSyncSave(saveOptions) {
      call('stateSyncSave', [saveOptions]);
      if (options.saveResult instanceof Error) throw options.saveResult;
      return options.saveResult ?? { ok: true, config: publicConfig() };
    },
    async stateSyncConnect() {
      call('stateSyncConnect');
      return options.connectResult ?? { ok: true, state: state('disconnected') };
    },
    async stateSyncDisconnect() {
      call('stateSyncDisconnect');
      return options.disconnectResult ?? { ok: true, state: state('disconnected') };
    },
    async stateSyncRefresh() {
      call('stateSyncRefresh');
      return options.refreshResult ?? { ok: true, state: state('offline', { error: '暂时离线' }) };
    },
    async stateSyncState() {
      call('stateSyncState');
      return options.initialState ?? state('disabled');
    },
    onStateSync(callback) {
      call('onStateSync');
      api.stateSyncListener = callback;
      return () => { api.stateSyncListener = null; };
    },
  };
  for (const name of ['backendSave', 'launcherLaunch', 'say', 'voice', 'recent']) {
    api[name] = (...args) => forbiddenCalls.push({ name, args });
  }
  Object.assign(api, options.api || {});

  const window = {
    pet: api,
    addEventListener(type, callback) {
      const list = windowListeners.get(type) || [];
      list.push(callback);
      windowListeners.set(type, list);
    },
  };
  const context = { window, document, console };
  vm.runInNewContext(launcherScript, context, { filename: launcherPath });

  async function settle() {
    for (let i = 0; i < 80; i += 1) await Promise.resolve();
    assert.ok(calls.some((entry) => entry.name === 'stateSyncState'), 'launcher init should read the sync state');
  }
  await settle();
  return { document, window, api, calls, forbiddenCalls, windowListeners, settle };
}

test('runs launcher inline script and keeps config-read errors visible without clearing form values', async () => {
  const h = await createLauncherHarness({
    configResult: { ok: false, error: '受保护存储暂不可用' },
    initialState: state('disconnected'),
    seeds: {
      stateSyncEnabled: { checked: true },
      stateSyncBaseURL: { value: 'http://typed.example/proxy' },
      stateSyncExpectedAgentId: { value: 'typed-agent' },
      stateSyncDeviceId: { value: 'typed-device' },
    },
  });

  assert.equal(h.document.getElementById('stateSyncEnabled').checked, true);
  assert.equal(h.document.getElementById('stateSyncBaseURL').value, 'http://typed.example/proxy');
  assert.equal(h.document.getElementById('stateSyncExpectedAgentId').value, 'typed-agent');
  assert.equal(h.document.getElementById('stateSyncDeviceId').value, 'typed-device');
  assert.match(h.document.getElementById('stateSyncMessage').textContent, /受保护存储暂不可用/);
  assert.equal(h.document.getElementById('stateSyncStatusCompact').textContent, '手机状态：未连接；聊天仍使用当前后端。');
  assert.equal(h.calls.filter((entry) => entry.name === 'stateSyncConfig').length, 1);
  assert.equal(h.calls.filter((entry) => entry.name === 'stateSyncState').length, 1);
});

test('offline and authentication-stopped refreshes never claim the state was refreshed', async (t) => {
  const cases = [
    ['offline', state('offline', { error: '手机暂时离线' })],
    ['401 stopped', state('auth_required', { error: '需要重新配对', pollingStopped: true })],
  ];
  for (const [name, resultState] of cases) {
    await t.test(name, async () => {
      const h = await createLauncherHarness({
        configResult: publicConfig(),
        initialState: state('connected', { snapshot: { life: { status: 'empty' } }, lastSuccessAt: '2026-10-27T00:00:00Z' }),
        refreshResult: { ok: true, state: resultState },
      });
      await h.document.getElementById('stateSyncRefresh').click();
      const message = h.document.getElementById('stateSyncMessage').textContent;
      assert.notEqual(message, '状态已刷新。');
      assert.doesNotMatch(message, /状态已刷新/);
      assert.match(message, new RegExp(resultState.error));
      assert.equal(h.document.getElementById('stateSyncStatusCompact').textContent.includes(name === 'offline' ? '离线' : '需要重新配对'), true);
    });
  }
});

test('connect saves the typed credential once, then connects, without reading it back or touching chat APIs', async () => {
  const h = await createLauncherHarness({
    configResult: publicConfig({ hasCredential: false }),
    initialState: state('disconnected'),
    saveResult: { ok: true, config: publicConfig() },
    connectResult: {
      ok: true,
      state: state('connected', { snapshot: { life: { status: 'empty' } }, lastSuccessAt: '2026-10-27T00:00:00Z' }),
    },
  });
  h.document.getElementById('stateSyncCredential').value = 'rawsecret';

  await h.document.getElementById('stateSyncConnect').click();

  const syncCalls = h.calls.filter((entry) => ['stateSyncSave', 'stateSyncConnect'].includes(entry.name));
  assert.deepEqual(syncCalls.map((entry) => entry.name), ['stateSyncSave', 'stateSyncConnect']);
  assert.equal(syncCalls[0].args[0].credential, 'rawsecret');
  assert.equal(h.document.getElementById('stateSyncCredential').value, '');
  assert.equal(h.document.getElementById('stateSyncCredentialState').textContent, '已有设备凭据（内容不会回读）');
  assert.doesNotMatch(h.document.getElementById('stateSyncMessage').textContent, /rawsecret/);
  const visibleText = h.document.elements.map((element) => element.textContent).join('\n');
  assert.doesNotMatch(visibleText, /rawsecret/);
  assert.deepEqual(h.forbiddenCalls, []);
});

test('clearing a saved credential is explicit and only submits state-sync configuration', async () => {
  const h = await createLauncherHarness({
    configResult: publicConfig(),
    initialState: state('connected', { snapshot: { life: { status: 'empty' } } }),
    saveResult: { ok: true, config: publicConfig({ enabled: false, hasCredential: false }) },
  });

  await h.document.getElementById('stateSyncClearCredential').click();

  const saves = h.calls.filter((entry) => entry.name === 'stateSyncSave');
  assert.equal(saves.length, 1);
  assert.equal(saves[0].args[0].clearCredential, true);
  assert.equal(saves[0].args[0].credential, undefined);
  assert.equal(h.calls.some((entry) => entry.name === 'stateSyncConnect'), false);
  assert.equal(h.calls.some((entry) => entry.name === 'stateSyncDisconnect'), false);
  assert.equal(h.document.getElementById('stateSyncCredential').value, '');
  assert.equal(h.document.getElementById('stateSyncCredentialState').textContent, '尚无已保存的设备凭据');
  assert.deepEqual(h.forbiddenCalls, []);
});

test('launcher labels an activity boundary as pending instead of fully synchronized', async () => {
  const h = await createLauncherHarness({
    configResult: publicConfig(),
    initialState: state('connected', {
      snapshot: { life: { status: 'ready' } },
      lastSuccessAt: '2026-10-27T00:00:00Z',
      activityStale: true,
    }),
  });
  const status = h.document.getElementById('stateSyncStatusCompact').textContent;
  assert.match(status, /活动已到切换时间，等待重新同步/);
  assert.doesNotMatch(status, /状态已同步/);
});

test('offline connect preserves the returned error and does not claim a connection', async () => {
  const h = await createLauncherHarness({
    configResult: publicConfig(),
    initialState: state('disconnected'),
    saveResult: { ok: true, config: publicConfig() },
    connectResult: { ok: true, state: state('offline', { error: '手机暂时离线' }) },
  });

  await h.document.getElementById('stateSyncConnect').click();

  assert.equal(h.document.getElementById('stateSyncMessage').textContent, '手机暂时离线');
  assert.match(h.document.getElementById('stateSyncStatusCompact').textContent, /离线/);
  assert.notEqual(h.document.getElementById('stateSyncMessage').textContent, '已连接手机状态服务。');
});
