import test from 'node:test';
import assert from 'node:assert/strict';
import { createCheekSfx } from '../app/lib/cheek/CheekSfx.js';

function createFakeAudioEnv() {
  const createdSources = [];
  const panners = [];

  function makeParam(initial = 0) {
    return {
      value: initial,
      calls: [],
      setValueAtTime(v, t) { this.value = v; this.calls.push(['setValueAtTime', v, t]); },
      linearRampToValueAtTime(v, t) { this.value = v; this.calls.push(['linearRampToValueAtTime', v, t]); },
      exponentialRampToValueAtTime(v, t) { this.value = v; this.calls.push(['exponentialRampToValueAtTime', v, t]); },
      setTargetAtTime(v, t, tau) { this.value = v; this.calls.push(['setTargetAtTime', v, t, tau]); },
      cancelScheduledValues(t) { this.calls.push(['cancelScheduledValues', t]); },
    };
  }

  function makeGain(initial = 1) {
    return {
      gain: makeParam(initial),
      connect() { return this; },
      disconnect() {},
    };
  }

  const ctx = {
    sampleRate: 8000,
    currentTime: 1.0,
    state: 'running',
    destination: { kind: 'dest' },
    createGain: () => makeGain(1),
    createBiquadFilter: () => ({ type: '', frequency: makeParam(0), Q: makeParam(0), gain: makeParam(0), connect() { return this; } }),
    createDynamicsCompressor: () => ({
      threshold: makeParam(0), knee: makeParam(0), ratio: makeParam(0), attack: makeParam(0), release: makeParam(0),
      connect() { return this; },
    }),
    createStereoPanner: () => {
      const p = { pan: makeParam(0), connect() { return this; } };
      panners.push(p);
      return p;
    },
    createBuffer: (ch, len, sr) => ({
      numberOfChannels: ch,
      length: len,
      sampleRate: sr,
      _data: new Float32Array(len),
      getChannelData() { return this._data; },
    }),
    createBufferSource: () => {
      const node = {
        buffer: null,
        loop: false,
        playbackRate: makeParam(1),
        started: false,
        stopped: false,
        onended: null,
        connect() { return this; },
        disconnect() {},
        start() { this.started = true; },
        stop() { this.stopped = true; },
      };
      createdSources.push(node);
      return node;
    },
    createOscillator: () => ({
      type: 'sine',
      frequency: makeParam(440),
      connect() { return this; },
      start() {},
      stop() {},
    }),
    decodeAudioData: async (ab) => ({ decodedTag: ab.tag, length: 4000, sampleRate: 8000 }),
  };

  return { ctx, createdSources, panners };
}

function createFakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    dump: () => Object.fromEntries(map),
  };
}

test('优先级解析（角色专属 > default > 内置合成）与局部事件替换', async () => {
  const env = createFakeAudioEnv();
  const manifests = {
    'denia://audio/cheek/default/manifest.json': {
      version: 1,
      events: {
        poke: { files: ['def_poke.wav'], volume: 0.7, channel: 'sfx', pan: true },
        angry: { files: ['def_angry.wav'], volume: 0.8, channel: 'voice', cooldownMs: 500 },
        cup_release: { files: [], volume: 0.8, channel: 'voice' },
      },
    },
    'denia://audio/cheek/lily/manifest.json': {
      version: 1,
      events: {
        poke: { files: [], volume: 0.8, channel: 'sfx' },
        angry: { files: ['lily_angry_01.wav'], volume: 0.95, channel: 'voice', cooldownMs: 800 },
      },
    },
  };

  const sfx = createCheekSfx({
    characterId: 'lily',
    baseUrl: 'denia://audio/cheek',
    storage: createFakeStorage(),
    audioContextFactory: () => env.ctx,
    fetchImpl: async (url) => {
      if (manifests[url]) return { ok: true, json: async () => manifests[url] };
      return { ok: true, arrayBuffer: async () => ({ tag: url }) };
    },
  });

  await sfx.ready();
  assert.equal(sfx.resolveSlot('angry').tier, 'character', 'lily 有文件时应优先角色目录');
  assert.equal(sfx.resolveSlot('poke').tier, 'default', 'lily.poke 留空应回落到 default');
  assert.equal(sfx.resolveSlot('cup_release').mode, 'synth', '双方均无文件时应回落到内置合成音');

  sfx.unlock();
  await new Promise((r) => setTimeout(r, 10));

  const resAngry = sfx.playSlot('angry', { side: 1 });
  assert.equal(resAngry.source, 'file');
  assert.ok(resAngry.url.endsWith('/lily/lily_angry_01.wav'));

  const resPoke = sfx.playSlot('poke', { side: -1 });
  assert.equal(resPoke.source, 'file');
  assert.ok(resPoke.url.endsWith('/default/def_poke.wav'));
  assert.equal(env.panners.at(-1).pan.value, -0.28, 'poke 应按 side 应用 StereoPanner');
});

test('多条文件防连续重复随机轮播', async () => {
  const env = createFakeAudioEnv();
  const manifests = {
    'denia://audio/cheek/default/manifest.json': { version: 1, events: {} },
    'denia://audio/cheek/lily/manifest.json': {
      version: 1,
      events: {
        poke: { files: ['a.wav', 'b.wav', 'c.wav'], channel: 'sfx' },
      },
    },
  };

  // 即便 rng 连续给出接近 0 的值，相邻两次也不会连续命中同一条
  const seq = [0.0, 0.0, 0.0, 0.99, 0.0];
  let idx = 0;
  const sfx = createCheekSfx({
    characterId: 'lily',
    baseUrl: 'denia://audio/cheek',
    storage: createFakeStorage(),
    rng: () => seq[idx++] ?? 0.0,
    audioContextFactory: () => env.ctx,
    fetchImpl: async (url) => {
      if (manifests[url]) return { ok: true, json: async () => manifests[url] };
      return { ok: true, arrayBuffer: async () => ({ tag: url }) };
    },
  });

  await sfx.ready();
  sfx.unlock();
  await new Promise((r) => setTimeout(r, 10));

  const played = [];
  for (let i = 0; i < 4; i++) played.push(sfx.playSlot('poke', { side: 1 }).url);
  for (let i = 1; i < played.length; i++) {
    assert.notEqual(played[i], played[i - 1], `第 ${i} 次不应与上一次重复: ${played.join(', ')}`);
  }
});

test('voice 通道防叠音与 cooldownMs 冷却、sfx 允许叠加', async () => {
  const env = createFakeAudioEnv();
  let t = 1000;
  const manifests = {
    'denia://audio/cheek/default/manifest.json': { version: 1, events: {} },
    'denia://audio/cheek/lily/manifest.json': {
      version: 1,
      events: {
        poke: { files: ['p.wav'], channel: 'sfx', cooldownMs: 0 },
        angry: { files: ['angry.wav'], channel: 'voice', cooldownMs: 800 },
        cup_release: { files: ['happy.wav'], channel: 'voice', cooldownMs: 500 },
      },
    },
  };

  const sfx = createCheekSfx({
    characterId: 'lily',
    baseUrl: 'denia://audio/cheek',
    storage: createFakeStorage(),
    now: () => t,
    audioContextFactory: () => env.ctx,
    fetchImpl: async (url) => {
      if (manifests[url]) return { ok: true, json: async () => manifests[url] };
      return { ok: true, arrayBuffer: async () => ({ tag: url }) };
    },
  });

  await sfx.ready();
  sfx.unlock();
  await new Promise((r) => setTimeout(r, 10));

  // angry 与 300ms 内的第二次 angry 被 cooldown 拦截
  assert.equal(sfx.playSlot('angry').played, true);
  t += 300;
  assert.equal(sfx.playSlot('angry').reason, 'cooldown');

  // 触发另一个 voice 槽位 cup_release → 自动停止/淡出上一条 voice
  const firstVoiceNode = env.createdSources.at(-1);
  assert.equal(firstVoiceNode.stopped, false);
  assert.equal(sfx.playSlot('cup_release').played, true);
  assert.equal(firstVoiceNode.stopped, true, '新 voice 触发应立即淡停上一条 voice');

  // sfx 通道连戳两次不互相 stop
  assert.equal(sfx.playSlot('poke').played, true);
  const p1 = env.createdSources.at(-1);
  assert.equal(sfx.playSlot('poke').played, true);
  assert.equal(p1.stopped, false, 'sfx 通道不应强停前一条短音效');
});

test('disableSynth、cupRelease satisfied 守卫、静音持久化与损坏文件回落', async () => {
  const env = createFakeAudioEnv();
  const storage = createFakeStorage();
  const manifests = {
    'denia://audio/cheek/default/manifest.json': {
      version: 1,
      events: {
        drip: { files: [], disableSynth: true },
        poke: { files: ['broken.wav'], channel: 'sfx' },
      },
    },
    'denia://audio/cheek/lily/manifest.json': {
      version: 1,
      events: {
        cup_release: { files: ['happy.wav'], channel: 'voice' },
      },
    },
  };

  const sfx = createCheekSfx({
    characterId: 'lily',
    baseUrl: 'denia://audio/cheek',
    storage,
    audioContextFactory: () => env.ctx,
    fetchImpl: async (url) => {
      if (manifests[url]) return { ok: true, json: async () => manifests[url] };
      if (url.endsWith('broken.wav')) return { ok: false, status: 404 };
      return { ok: true, arrayBuffer: async () => ({ tag: url }) };
    },
  });

  await sfx.ready();
  sfx.unlock();
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(sfx.playSlot('drip').reason, 'disabled-synth', 'disableSynth 应彻底静音');
  assert.equal(sfx.playSlot('poke').source, 'fallback-synth', '缺失/损坏的 wav 应安全回落到内置合成音');

  // cupRelease 仅在 satisfied=true 时触发
  const ignored = sfx.handleEvents([{ type: 'cupRelease', satisfied: false }]);
  assert.equal(ignored.length, 0);
  const satisfied = sfx.handleEvents([{ type: 'cupRelease', satisfied: true }]);
  assert.equal(satisfied.length, 1);
  assert.equal(satisfied[0].played, true);

  // 静音开关持久化并阻断发声
  assert.equal(sfx.toggleMuted(), true);
  assert.equal(storage.dump().deniaCheekMute, '1');
  assert.equal(sfx.playSlot('cup_release').reason, 'muted');
});

test('延迟解码期间热切换角色，旧角色音效不得在新角色下开播', async () => {
  const env = createFakeAudioEnv();
  const deferred = {};
  env.ctx.decodeAudioData = (ab) => new Promise((resolve) => {
    deferred[ab.tag] = () => resolve({ decodedTag: ab.tag, length: 4000, sampleRate: 8000 });
  });

  let t = 1000;
  const manifests = {
    'denia://audio/cheek/default/manifest.json': { version: 1, events: {} },
    'denia://audio/cheek/lily/manifest.json': {
      version: 1,
      events: {
        angry: { files: ['lily_slow.wav'], channel: 'voice', cooldownMs: 0 },
      },
    },
    'denia://audio/cheek/daniya/manifest.json': {
      version: 1,
      events: {
        angry: { files: ['daniya_fast.wav'], channel: 'voice', cooldownMs: 0 },
      },
    },
  };

  const sfx = createCheekSfx({
    characterId: 'lily',
    baseUrl: 'denia://audio/cheek',
    storage: createFakeStorage(),
    now: () => t,
    audioContextFactory: () => env.ctx,
    fetchImpl: async (url) => {
      if (manifests[url]) return { ok: true, json: async () => manifests[url] };
      return { ok: true, arrayBuffer: async () => ({ tag: url }) };
    },
  });

  await sfx.ready();
  // 在解码尚未完成前触发 playSlot → 进入 file-pending
  const pendingRes = sfx.playSlot('angry');
  assert.equal(pendingRes.source, 'file-pending');
  await new Promise((r) => setTimeout(r, 10));

  // 在 350ms 窗口内热切换到 daniya，然后才 resolve lily 的延迟解码
  await sfx.setCharacter('daniya');
  t += 100;
  deferred['denia://audio/cheek/lily/lily_slow.wav']?.();
  await new Promise((r) => setTimeout(r, 10));

  const startedUrls = env.createdSources.filter((s) => s.started).map((s) => s.buffer?.decodedTag);
  assert.equal(startedUrls.includes('denia://audio/cheek/lily/lily_slow.wav'), false, '切换角色后旧角色延迟解码结果不得开播');

  // 正向对照：未切换角色时，350ms 内完成解码应正常开播并记录 lastPlay
  const envOk = createFakeAudioEnv();
  const deferredOk = {};
  envOk.ctx.decodeAudioData = (ab) => new Promise((resolve) => {
    deferredOk[ab.tag] = () => resolve({ decodedTag: ab.tag, length: 4000, sampleRate: 8000 });
  });
  let tOk = 2000;
  const sfxOk = createCheekSfx({
    characterId: 'lily',
    baseUrl: 'denia://audio/cheek',
    storage: createFakeStorage(),
    now: () => tOk,
    audioContextFactory: () => envOk.ctx,
    fetchImpl: async (url) => {
      if (manifests[url]) return { ok: true, json: async () => manifests[url] };
      return { ok: true, arrayBuffer: async () => ({ tag: url }) };
    },
  });
  await sfxOk.ready();
  assert.equal(sfxOk.playSlot('angry').source, 'file-pending');
  await new Promise((r) => setTimeout(r, 10));
  tOk += 80;
  deferredOk['denia://audio/cheek/lily/lily_slow.wav']?.();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(envOk.createdSources.filter((s) => s.started).length, 1);
  assert.equal(sfxOk.getDebugState().lastPlay?.source, 'file-async');
});
