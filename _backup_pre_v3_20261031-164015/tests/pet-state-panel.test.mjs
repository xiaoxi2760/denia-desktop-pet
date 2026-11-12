import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const panelSource = await readFile(new URL('../app/lib/PetStatePanel.js', import.meta.url), 'utf8');
const sandbox = { window: {} };
vm.runInNewContext(panelSource, sandbox, { filename: 'PetStatePanel.js' });
const summarizeState = sandbox.window.DeniaPetStatePanel.summarizeState;
const createPetStatePanel = sandbox.window.DeniaPetStatePanel.createPetStatePanel;

test('unavailable snapshot remains unknown rather than an empty schedule', () => {
  const view = summarizeState({
    connection: 'offline', snapshot: null, lastSuccessAt: null, stale: false,
    activityStale: false, pollingStopped: false, stats: { inFlight: 0 },
  });

  assert.equal(view.connection, '离线');
  assert.equal(view.current, '当前活动：未知（尚未同步）');
  assert.equal(view.next, '下一活动：未知（尚未同步）');
  assert.equal(view.mood, '情绪：未知（尚未同步）');
  assert.equal(view.lastSync, '最后同步：尚未成功');
  assert.match(view.headline, /离线/);
});

test('empty schedule and empty mood are shown as known empty values', () => {
  const view = summarizeState({
    connection: 'connected', snapshot: {
      timezone: 'Asia/Shanghai',
      life: { status: 'empty', current: null, next: null },
      mood: { status: 'empty', word: null, valid_until: null },
    },
    lastSuccessAt: '2026-10-27T14:30:00+08:00', stale: false,
    activityStale: false, pollingStopped: false, stats: { inFlight: 0 },
  });

  assert.equal(view.current, '当前活动：尚无日程安排');
  assert.equal(view.next, '下一活动：尚无日程安排');
  assert.equal(view.mood, '情绪：尚无记录');
  assert.match(view.headline, /状态已同步/);
});

test('ready activity, server timezone, stale mood and boundary refresh remain distinct', () => {
  const view = summarizeState({
    connection: 'offline', snapshot: {
      timezone: 'Asia/Shanghai',
      life: {
        status: 'ready',
        current: null,
        next: { title: '<散步>', location: null, start_at: '2026-10-27T15:00:00+08:00', end_at: '2026-10-27T16:00:00+08:00' },
      },
      mood: { status: 'fresh', word: '开心', valid_until: '2026-10-27T13:00:00+08:00' },
    },
    lastSuccessAt: '2026-10-27T14:30:00+08:00', estimatedServerTime: '2026-10-27T14:31:00+08:00',
    stale: true, activityStale: true, pollingStopped: false, stats: { inFlight: 0 },
  });

  assert.equal(view.current, '当前没有安排');
  assert.match(view.next, /^下一活动：<散步> · /);
  assert.match(view.next, /15:00/);
  assert.equal(view.mood, '情绪上次记录：开心（已过期）');
  assert.equal(view.freshness, '活动边界已到，待刷新');
  assert.match(view.headline, /已过期/);
});

test('disabled state panel starts hidden and authentication stop stays visible', () => {
  assert.equal(summarizeState({ connection: 'disabled' }).hidden, true);
  const authRequired = summarizeState({ connection: 'auth_required', pollingStopped: true, snapshot: null });
  assert.equal(authRequired.hidden, false);
  assert.equal(authRequired.connection, '需要重新配对');
  assert.equal(authRequired.freshness, '自动刷新已停止');
});

test('crossing a known activity boundary never claims the state is synchronized', () => {
  const view = summarizeState({ connection: 'connected', snapshot: { life: { status: 'ready', current: null, next: null }, mood: { status: 'empty' } }, activityStale: true, stale: false });
  assert.match(view.headline, /等待重新同步/);
  assert.ok(!view.headline.includes('状态已同步'));
});

test('panel subscribes to state, exposes only its visible hit area, and refreshes without speech APIs', async () => {
  const nodes = new Map();
  function node(name, rect) {
    return {
      name, hidden: false, disabled: false, textContent: '', attributes: {}, handlers: {}, rect,
      addEventListener(type, fn) { this.handlers[type] = fn; },
      setAttribute(key, value) { this.attributes[key] = value; },
      getBoundingClientRect() { return this.rect; },
    };
  }
  for (const [name, rect] of Object.entries({
    toggle: { left: 190, top: 12, right: 260, bottom: 38, width: 70, height: 26 },
    card: { left: 28, top: 44, right: 260, bottom: 210, width: 232, height: 166 },
    refresh: { left: 38, top: 176, right: 94, bottom: 198, width: 56, height: 22 },
    connection: null, headline: null, freshness: null, current: null, next: null, mood: null, lastSync: null, error: null,
  })) nodes.set(name, node(name, rect));
  nodes.get('card').hidden = true;
  const root = node('root', null);
  root.hidden = true;
  root.querySelector = (selector) => {
    const match = selector.match(/data-state-sync="([^"]+)"/);
    return match ? nodes.get(match[1]) || null : null;
  };

  const connectedState = {
    connection: 'connected', lastSuccessAt: '2026-10-27T14:30:00+08:00', stale: false,
    snapshot: {
      timezone: 'Asia/Shanghai',
      life: { status: 'ready', current: null, next: { title: '散步', location: null, start_at: '2026-10-27T15:00:00+08:00', end_at: '2026-10-27T16:00:00+08:00' } },
      mood: { status: 'empty', word: null },
    },
    stats: { inFlight: 0 },
  };
  let listener;
  let refreshCount = 0;
  let speechCount = 0;
  const api = {
    onStateSync(fn) { listener = fn; return () => { listener = null; }; },
    async stateSyncState() { return connectedState; },
    async stateSyncRefresh() { refreshCount += 1; return { ok: true, state: connectedState }; },
    say() { speechCount += 1; },
  };
  const panel = createPetStatePanel(root, api);
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(root.hidden, false);
  assert.match(nodes.get('headline').textContent, /状态已同步/);
  assert.equal(nodes.get('current').textContent, '当前没有安排');
  assert.equal(nodes.get('mood').textContent, '情绪：尚无记录');
  const collapsedRect = panel.getHitRect();
  assert.deepEqual({ ...collapsedRect }, { x: 190, y: 12, w: 70, h: 26 });

  const event = { preventDefault() {}, stopPropagation() {} };
  nodes.get('toggle').handlers.click(event);
  assert.equal(nodes.get('card').hidden, false);
  const expandedRect = panel.getHitRect();
  assert.deepEqual({ ...expandedRect }, { x: 28, y: 12, w: 232, h: 198 });
  await nodes.get('refresh').handlers.click(event);
  assert.equal(refreshCount, 1);
  assert.equal(speechCount, 0);

  listener({ connection: 'offline', snapshot: null, lastSuccessAt: null, stats: { inFlight: 0 } });
  assert.equal(nodes.get('connection').textContent, '离线');
  assert.match(nodes.get('current').textContent, /未知/);
  panel.destroy();
  assert.equal(listener, null);
});
