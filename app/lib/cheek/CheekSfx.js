// 桌宠原生脸颊互动 · 可替换音频引擎
//
// 优先级（逐事件独立回落）：
//   1) audio/cheek/<characterId>/manifest.json 中的有效 files / disableSynth
//   2) audio/cheek/default/manifest.json 中的有效 files / disableSynth
//   3) 内置轻量 Web Audio 程序化合成音（零外部资源依赖）
//
// 规范详见：docs/脸颊互动音效替换说明.md

const TAU = Math.PI * 2;
const PENTA = [0, 2, 4, 7, 9, 12, 14, 16];
const CONTINUOUS_SLOTS = new Set(['pull_move', 'cup_rub']);

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v) => clamp(v, 0, 1);

function defaultBaseUrl() {
  if (typeof location !== 'undefined' && location?.protocol === 'denia:') {
    return 'denia://audio/cheek';
  }
  return '/audio/cheek';
}

function readMutedFlag(storage, key) {
  try {
    const v = storage?.getItem?.(key);
    return v === '1' || v === 'true' || v === 'on';
  } catch {
    return false;
  }
}

function writeMutedFlag(storage, key, muted) {
  try {
    storage?.setItem?.(key, muted ? '1' : '0');
  } catch {
    // 隐私模式或无存储环境安全忽略
  }
}

function synthPullSample(ctx, name) {
  const sr = ctx.sampleRate || 44100;
  const make = (sec, fn) => {
    const n = Math.max(1, Math.round(sec * sr));
    const buf = ctx.createBuffer(1, n, sr);
    const d = buf.getChannelData(0);
    fn(d, n);
    let peak = 0;
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(d[i]));
    if (peak > 0) for (let i = 0; i < n; i++) d[i] *= 0.9 / peak;
    return buf;
  };
  const lowpass = (fc) => {
    const a = Math.exp((-TAU * fc) / sr);
    let y = 0;
    return (x) => (y = (1 - a) * x + a * y);
  };

  if (name === 'tension') {
    return make(0.48, (d, n) => {
      const lp = lowpass(2200);
      const np = lowpass(1400);
      let ph = 0;
      for (let i = 0; i < n; i++) {
        const t = i / sr;
        const u = t / 0.48;
        const f = 170 + 260 * Math.pow(u, 0.6) + 18 * Math.sin(TAU * 7 * t);
        ph += (TAU * f) / sr;
        const grit = 0.6 + 0.4 * Math.sin(TAU * 43 * t + 3 * Math.sin(TAU * 11 * t));
        const env = Math.min(1, t / 0.025) * (u < 0.8 ? 1 : 1 - (u - 0.8) / 0.2);
        const tone = Math.sin(ph) + 0.35 * Math.sin(2 * ph) + 0.15 * Math.sin(3 * ph);
        d[i] = env * (lp(tone * grit) * 0.8 + np(Math.random() * 2 - 1) * 0.12);
      }
    });
  }

  if (name === 'rub') {
    const sec = 1.2;
    return make(sec, (d, n) => {
      const lp = lowpass(900);
      const lp2 = lowpass(300);
      for (let i = 0; i < n; i++) {
        const t = i / sr;
        const squish = 0.5 + 0.5 * Math.sin(TAU * (5 / sec) * t);
        const body = Math.sin(TAU * 125 * t + 2 * Math.sin(TAU * (5 / sec) * t));
        const noise = lp(Math.random() * 2 - 1) - lp2(Math.random() * 2 - 1) * 0.5;
        d[i] = squish * squish * (0.55 * body * 0.35 + 0.9 * noise);
      }
    });
  }

  return make(0.32, (d, n) => {
    const lp = lowpass(3000);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const f = 150 + 520 * Math.exp(-t / 0.045) + 25 * Math.exp(-t / 0.1) * Math.sin(TAU * 22 * t);
      ph += (TAU * f) / sr;
      const env = Math.min(1, t / 0.003) * Math.exp(-t / 0.085);
      const click = t < 0.012 ? (Math.random() * 2 - 1) * (1 - t / 0.012) * 0.4 : 0;
      d[i] = env * lp(Math.sin(ph) + 0.25 * Math.sin(2 * ph)) + click;
    }
  });
}

function normalizeSlotConfig(slotName, raw = {}) {
  const files = Array.isArray(raw?.files)
    ? raw.files.filter((f) => typeof f === 'string' && f.trim().length > 0).map((f) => f.trim())
    : [];
  const channel = raw?.channel === 'voice' ? 'voice' : 'sfx';
  const rawVol = Number(raw?.volume);
  const volume = Number.isFinite(rawVol) ? clamp(rawVol, 0, 1.5) : 0.8;
  const cooldownMs = Math.max(0, Number(raw?.cooldownMs) || 0);
  const pan = raw?.pan !== undefined ? !!raw.pan : slotName === 'poke';
  const pitchJitter = raw?.pitchJitter !== undefined
    ? Math.max(0, Number(raw.pitchJitter) || 0)
    : (channel === 'voice' ? 0 : 0.04);
  const loop = CONTINUOUS_SLOTS.has(slotName) ? !!raw?.loop : false;
  const disableSynth = !!raw?.disableSynth;
  return { files, volume, channel, cooldownMs, pan, pitchJitter, loop, disableSynth };
}

export function createCheekSfx(options = {}) {
  const baseUrl = String(options.baseUrl || defaultBaseUrl()).replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl !== undefined
    ? options.fetchImpl
    : (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  const storage = options.storage !== undefined
    ? options.storage
    : (typeof localStorage !== 'undefined' ? localStorage : null);
  const muteStorageKey = options.muteStorageKey || 'deniaCheekMute';
  const rng = typeof options.rng === 'function' ? options.rng : Math.random;
  const nowFn = typeof options.now === 'function'
    ? options.now
    : () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const isHidden = typeof options.isHidden === 'function'
    ? options.isHidden
    : () => (typeof document !== 'undefined' ? !!document.hidden : false);
  const audioContextFactory = options.audioContextFactory || (() => {
    const AC = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null;
    return AC ? new AC({ latencyHint: 'interactive' }) : null;
  });

  let characterId = options.characterId || 'lily';
  let muted = options.muted !== undefined ? !!options.muted : readMutedFlag(storage, muteStorageKey);

  let defaultManifest = options.defaultManifest || null;
  let charManifest = options.characterManifest || null;
  const bufferCache = new Map();       // url -> AudioBuffer | null (失败缓存为 null)
  const pendingDecodes = new Map();    // url -> Promise<AudioBuffer | null>
  const lastPickedIdx = new Map();     // slotName -> number
  const lastTriggeredAt = new Map();   // slotName -> number (ms)

  let ctx = null;
  let master = null;
  let noiseBuf = null;
  const synthBufs = {};
  let activeVoice = null;              // { source, gain, token }
  let voiceToken = 0;

  // 连续循环通道（pull_move / cup_rub）
  const pullState = {
    state: 'ready',
    voice: null,
    url: null,
    lastR: 0,
    lastY: 0,
    startY: 0,
  };
  let cupRubVoice = null;
  let cupRubUrl = null;

  let loadEpoch = 0;
  let stopEpoch = 0;
  let lastPlay = null;
  let readyPromise = Promise.resolve();

  function ensureContext() {
    if (!ctx) {
      const created = audioContextFactory();
      if (!created) return null;
      ctx = created;
      const output = options.outputNode?.() || ctx.destination;
      master = ctx.createGain();
      master.gain.value = muted ? 0 : 0.9;
      if (typeof ctx.createBiquadFilter === 'function' && typeof ctx.createDynamicsCompressor === 'function') {
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -18;
        comp.knee.value = 12;
        comp.ratio.value = 3;
        comp.attack.value = 0.003;
        comp.release.value = 0.15;
        const shelf = ctx.createBiquadFilter();
        shelf.type = 'highshelf';
        shelf.frequency.value = 2400;
        shelf.gain.value = 2;
        master.connect(shelf);
        shelf.connect(comp);
        comp.connect(output);
      } else {
        master.connect(output);
      }

      const sr = ctx.sampleRate || 44100;
      noiseBuf = ctx.createBuffer(1, sr, sr);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < sr; i++) d[i] = Math.random() * 2 - 1;

      synthBufs.tension = synthPullSample(ctx, 'tension');
      synthBufs.rub = synthPullSample(ctx, 'rub');
      synthBufs.release = synthPullSample(ctx, 'release');
      preloadConfiguredFiles();
    }
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      void ctx.resume().catch(() => {});
    }
    return ctx;
  }

  function unlock() {
    if (muted) return null;
    return ensureContext();
  }

  async function fetchJson(url) {
    if (!fetchImpl) return null;
    try {
      const res = await fetchImpl(url);
      if (!res || !res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  async function decodeAudioUrl(url) {
    if (bufferCache.has(url)) return bufferCache.get(url);
    if (pendingDecodes.has(url)) return pendingDecodes.get(url);
    if (!fetchImpl || !ctx) return null;

    const task = (async () => {
      try {
        const res = await fetchImpl(url);
        if (!res || !res.ok) {
          bufferCache.set(url, null);
          return null;
        }
        const ab = await res.arrayBuffer();
        const decoded = await ctx.decodeAudioData(ab);
        bufferCache.set(url, decoded || null);
        return decoded || null;
      } catch {
        bufferCache.set(url, null);
        return null;
      } finally {
        pendingDecodes.delete(url);
      }
    })();

    pendingDecodes.set(url, task);
    return task;
  }

  function resolveSlot(slotName) {
    const rawChar = charManifest?.events?.[slotName];
    const rawDef = defaultManifest?.events?.[slotName];
    const charNorm = rawChar ? normalizeSlotConfig(slotName, rawChar) : null;
    const defNorm = rawDef ? normalizeSlotConfig(slotName, rawDef) : null;

    if (charNorm && charNorm.files.length > 0) {
      return {
        tier: 'character',
        dir: characterId,
        mode: 'files',
        config: charNorm,
        urls: charNorm.files.map((f) => `${baseUrl}/${encodeURIComponent(characterId)}/${encodeURI(f)}`),
      };
    }
    if (charNorm?.disableSynth) {
      return { tier: 'character', dir: characterId, mode: 'disabled', config: charNorm, urls: [] };
    }
    if (defNorm && defNorm.files.length > 0) {
      return {
        tier: 'default',
        dir: 'default',
        mode: 'files',
        config: defNorm,
        urls: defNorm.files.map((f) => `${baseUrl}/default/${encodeURI(f)}`),
      };
    }
    if (defNorm?.disableSynth) {
      return { tier: 'default', dir: 'default', mode: 'disabled', config: defNorm, urls: [] };
    }
    const mergedSynth = normalizeSlotConfig(slotName, { ...(rawDef || {}), ...(rawChar || {}) });
    return { tier: 'builtin', dir: null, mode: 'synth', config: mergedSynth, urls: [] };
  }

  function preloadConfiguredFiles() {
    if (!ctx || !fetchImpl) return;
    const slots = [
      ...Object.keys(defaultManifest?.events || {}),
      ...Object.keys(charManifest?.events || {}),
    ];
    for (const slotName of new Set(slots)) {
      const resolved = resolveSlot(slotName);
      if (resolved.mode !== 'files') continue;
      for (const url of resolved.urls) void decodeAudioUrl(url);
    }
  }

  function reloadManifests() {
    const epoch = ++loadEpoch;
    const id = characterId;
    readyPromise = (async () => {
      const [defData, charData] = await Promise.all([
        options.defaultManifest ? Promise.resolve(options.defaultManifest) : fetchJson(`${baseUrl}/default/manifest.json`),
        options.characterManifest
          ? Promise.resolve(options.characterManifest)
          : (id && id !== 'default' ? fetchJson(`${baseUrl}/${encodeURIComponent(id)}/manifest.json`) : Promise.resolve(null)),
      ]);
      if (epoch !== loadEpoch) return;
      defaultManifest = defData;
      charManifest = charData;
      preloadConfiguredFiles();
    })();
    return readyPromise;
  }

  if (options.autoload !== false) {
    reloadManifests();
  }

  function setCharacter(nextId) {
    const id = nextId || 'default';
    if (id === characterId && charManifest !== null) return readyPromise;
    characterId = id;
    charManifest = null;
    stopAll();
    return reloadManifests();
  }

  function pickUrl(slotName, urls) {
    if (!urls.length) return null;
    if (urls.length === 1) {
      lastPickedIdx.set(slotName, 0);
      return urls[0];
    }
    const prev = lastPickedIdx.get(slotName);
    const r = clamp(Number(rng()) || 0, 0, 0.999999);
    let idx;
    if (prev === undefined || prev < 0 || prev >= urls.length) {
      idx = Math.floor(r * urls.length);
    } else {
      idx = Math.floor(r * (urls.length - 1));
      if (idx >= prev) idx += 1;
    }
    lastPickedIdx.set(slotName, idx);
    return urls[idx];
  }

  function stopHandle(handle, fade = 0.02) {
    if (!handle || !ctx) return;
    const t = ctx.currentTime;
    try {
      handle.gain.gain.cancelScheduledValues?.(t);
      handle.gain.gain.setTargetAtTime(0, t, fade);
      handle.source.stop?.(t + Math.max(0.04, fade * 3.5));
    } catch {
      // 节点已停止
    }
  }

  function stopVoiceChannel() {
    if (!activeVoice) return;
    stopHandle(activeVoice, 0.025);
    activeVoice = null;
  }

  function destNode(pan = 0) {
    if (!pan || !ctx.createStereoPanner) return master;
    const p = ctx.createStereoPanner();
    p.pan.value = clamp(pan, -1, 1);
    p.connect(master);
    return p;
  }

  function playBuffer(buffer, { gain = 0.8, rate = 1, pan = 0, loop = false, channel = 'sfx' } = {}) {
    if (!ctx || !buffer || muted || isHidden()) return null;
    if (channel === 'voice') stopVoiceChannel();

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = !!loop;
    if (source.playbackRate) source.playbackRate.value = rate;

    const g = ctx.createGain();
    g.gain.value = gain;
    source.connect(g);
    g.connect(destNode(pan));

    const token = ++voiceToken;
    const handle = { source, gain: g, token, channel };
    source.onended = () => {
      if (activeVoice && activeVoice.token === token) activeVoice = null;
      try { source.disconnect(); g.disconnect(); } catch { /* ignore */ }
    };
    if (channel === 'voice') activeVoice = handle;
    source.start(ctx.currentTime);
    return handle;
  }

  // ── 内置合成音积木 ──
  function envGain(at, peak, attack, dur) {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.linearRampToValueAtTime(Math.max(0.0002, peak), at + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    return g;
  }

  function tone({ type = 'sine', f0, f1 = f0, glide = 0.08, at = 0, attack = 0.004, dur = 0.15, gain = 0.3, pan = 0, dest = null }) {
    const t = ctx.currentTime + at;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + glide);
    const g = envGain(t, gain, attack, dur);
    o.connect(g);
    g.connect(dest || destNode(pan));
    o.start(t);
    o.stop(t + dur + 0.02);
    return o;
  }

  function noiseBurst({ type = 'lowpass', f0, f1 = f0, q = 0.8, at = 0, attack = 0.003, dur = 0.05, gain = 0.1, pan = 0 }) {
    if (!noiseBuf) return;
    const t = ctx.currentTime + at;
    const s = ctx.createBufferSource();
    s.buffer = noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) f.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = envGain(t, gain, attack, dur);
    s.connect(f);
    f.connect(g);
    g.connect(destNode(pan));
    s.start(t, (Number(rng()) || 0) * 0.5);
    s.stop(t + dur + 0.02);
  }

  function playBuiltinSynth(slotName, payload = {}, cfg = {}) {
    if (!ctx || muted || isHidden()) return null;
    const volScale = clamp(cfg.volume ?? 0.8, 0, 1.5);
    const side = payload.side || 0;
    const pan = cfg.pan ? side * 0.28 : 0;
    const jit = cfg.pitchJitter ? 1 + ((Number(rng()) || 0.5) * 2 - 1) * cfg.pitchJitter : 1;

    if (slotName === 'poke') {
      const idx = clamp((payload.combo || 1) - 1, 0, PENTA.length - 1);
      const k = Math.pow(2, PENTA[idx] / 12) * jit;
      tone({ f0: 520 * k, f1: 250 * k, glide: 0.07, dur: 0.16, gain: 0.42 * volScale, pan });
      tone({ f0: 1040 * k, f1: 520 * k, glide: 0.05, dur: 0.06, gain: 0.07 * volScale, pan });
      noiseBurst({ type: 'bandpass', f0: 2400, f1: 900, q: 1.1, dur: 0.03, gain: 0.12 * volScale, pan });
      return 'synth:poke';
    }

    if (slotName === 'angry') {
      if (cfg.channel === 'voice') stopVoiceChannel();
      tone({ type: 'triangle', f0: 660 * jit, f1: 420 * jit, glide: 0.07, dur: 0.11, gain: 0.22 * volScale, pan });
      tone({ type: 'triangle', f0: 540 * jit, f1: 310 * jit, glide: 0.09, at: 0.07, dur: 0.13, gain: 0.18 * volScale, pan });
      return 'synth:angry';
    }

    if (slotName === 'pull_release') {
      const r = clamp01(payload.strength ?? 0.5);
      if (r < 0.035) return null;
      playBuffer(synthBufs.release, {
        gain: (0.105 + 0.115 * r) * (volScale / 0.8),
        rate: (0.95 + 0.05 * r) * jit,
        pan,
        channel: cfg.channel,
      });
      return 'synth:pull_release';
    }

    if (slotName === 'cup_press') {
      tone({ f0: 250 * jit, f1: 185 * jit, glide: 0.14, attack: 0.012, dur: 0.22, gain: 0.3 * volScale, pan });
      noiseBurst({ f0: 900, f1: 260, q: 0.7, attack: 0.01, dur: 0.16, gain: 0.07 * volScale, pan });
      return 'synth:cup_press';
    }

    if (slotName === 'cup_release') {
      tone({ f0: 330 * jit, f1: 420 * jit, glide: 0.06, dur: 0.1, gain: 0.14 * volScale, pan });
      return 'synth:cup_release';
    }

    if (slotName === 'dizzy') {
      if (cfg.channel === 'voice') stopVoiceChannel();
      for (let i = 0; i < 2; i++) {
        tone({
          type: 'triangle',
          f0: (620 - i * 80) * jit,
          f1: (380 - i * 60) * jit,
          glide: 0.22,
          at: i * 0.2,
          attack: 0.02,
          dur: 0.24,
          gain: 0.1 * volScale,
          pan: i ? 0.25 : -0.25,
        });
      }
      return 'synth:dizzy';
    }

    if (slotName === 'puff') {
      if (cfg.channel === 'voice') stopVoiceChannel();
      noiseBurst({ f0: 700, f1: 320, q: 0.6, attack: 0.03, dur: 0.24, gain: 0.1 * volScale, pan });
      tone({ type: 'triangle', f0: 200 * jit, f1: 165 * jit, glide: 0.2, attack: 0.03, dur: 0.24, gain: 0.09 * volScale, pan });
      return 'synth:puff';
    }

    if (slotName === 'drip') {
      const v = Number.isFinite(payload.volume) ? payload.volume : 0.16;
      tone({ f0: 650 * jit, f1: 1700 * jit, glide: 0.045, attack: 0.002, dur: 0.09, gain: v * (volScale / 0.8), pan: 0.3 });
      return 'synth:drip';
    }

    return null;
  }

  function playSlot(slotName, payload = {}) {
    if (muted || isHidden()) return { played: false, reason: muted ? 'muted' : 'hidden' };
    const c = ensureContext();
    if (!c) return { played: false, reason: 'no-audio-context' };

    const resolved = resolveSlot(slotName);
    if (resolved.mode === 'disabled') {
      return { played: false, reason: 'disabled-synth', tier: resolved.tier };
    }

    const tNow = nowFn();
    const cfg = resolved.config;
    if (cfg.cooldownMs > 0) {
      const prev = lastTriggeredAt.get(slotName);
      if (prev !== undefined && tNow - prev < cfg.cooldownMs) {
        return { played: false, reason: 'cooldown', tier: resolved.tier };
      }
    }
    lastTriggeredAt.set(slotName, tNow);

    const side = payload.side || 0;
    const pan = cfg.pan ? side * 0.28 : 0;
    const rate = cfg.pitchJitter ? 1 + ((Number(rng()) || 0.5) * 2 - 1) * cfg.pitchJitter : 1;

    if (resolved.mode === 'files') {
      const url = pickUrl(slotName, resolved.urls);
      const cached = url ? bufferCache.get(url) : undefined;
      const vol = payload.strength !== undefined && slotName === 'pull_release'
        ? cfg.volume * (0.45 + 0.55 * clamp01(payload.strength))
        : cfg.volume;
      if (cached) {
        const handle = playBuffer(cached, { gain: vol, rate, pan, channel: cfg.channel });
        lastPlay = {
          played: !!handle,
          source: 'file',
          tier: resolved.tier,
          channel: cfg.channel,
          slot: slotName,
          characterId,
          url,
        };
        return lastPlay;
      }
      if (url && cached === undefined) {
        // 首次触发尚未完成预解码时异步解码；完成时核对加载/停止代次与角色未切换才开播
        const triggerEpoch = loadEpoch;
        const triggerStopEpoch = stopEpoch;
        const triggerChar = characterId;
        void decodeAudioUrl(url).then((buf) => {
          if (
            buf
            && loadEpoch === triggerEpoch
            && stopEpoch === triggerStopEpoch
            && characterId === triggerChar
            && !muted
            && !isHidden()
            && nowFn() - tNow < 350
          ) {
            const handle = playBuffer(buf, { gain: vol, rate, pan, channel: cfg.channel });
            lastPlay = {
              played: !!handle,
              source: 'file-async',
              tier: resolved.tier,
              channel: cfg.channel,
              slot: slotName,
              characterId: triggerChar,
              url,
            };
          }
        });
        return { played: true, source: 'file-pending', tier: resolved.tier, channel: cfg.channel, url };
      }
      // 读取或解码失败 → 回落内置合成音（永不抛错或静默卡死）
      const fb = playBuiltinSynth(slotName, payload, cfg);
      lastPlay = {
        played: !!fb,
        source: 'fallback-synth',
        tier: resolved.tier,
        channel: cfg.channel,
        slot: slotName,
        characterId,
      };
      return lastPlay;
    }

    const synthId = playBuiltinSynth(slotName, payload, cfg);
    lastPlay = {
      played: !!synthId,
      source: 'synth',
      tier: resolved.tier,
      channel: cfg.channel,
      slot: slotName,
      characterId,
    };
    return lastPlay;
  }

  function stopPullContinuous() {
    if (pullState.voice) {
      stopHandle(pullState.voice, 0.03);
      pullState.voice = null;
    }
    pullState.url = null;
    pullState.lastR = 0;
    pullState.lastY = 0;
    pullState.state = 'ready';
  }

  function stopCupRubContinuous() {
    if (cupRubVoice) {
      stopHandle(cupRubVoice, 0.05);
      cupRubVoice = null;
    }
    cupRubUrl = null;
  }

  function stopContinuous() {
    stopPullContinuous();
    stopCupRubContinuous();
  }

  function stopAll() {
    stopEpoch += 1;
    stopContinuous();
    stopVoiceChannel();
  }

  function updateContinuous({ pullMove = null, cupRub = 0 } = {}, dt = 1 / 60) {
    if (muted || isHidden() || !ctx) {
      stopContinuous();
      return;
    }

    // 1) pull_move
    const r = pullMove?.strength || 0;
    const pullRes = r >= 0.025 ? resolveSlot('pull_move') : null;
    const ny = pullMove?.normY || 0;
    if (!pullRes || pullRes.mode === 'disabled') {
      if (pullState.voice || pullState.state !== 'ready') stopPullContinuous();
    } else if (pullRes.mode === 'files') {
      if (pullRes.config.loop) {
        if (!pullState.voice) {
          const url = pickUrl('pull_move', pullRes.urls);
          const buf = url ? bufferCache.get(url) : null;
          if (buf) {
            pullState.url = url;
            pullState.voice = playBuffer(buf, { gain: 0, loop: true, channel: pullRes.config.channel });
          } else if (url && bufferCache.get(url) === undefined) {
            void decodeAudioUrl(url);
          }
        }
        if (pullState.voice) {
          const speed = Math.max(Math.abs(r - pullState.lastR), Math.abs(ny - pullState.lastY)) / Math.max(0.001, dt);
          const targetGain = pullRes.config.volume * (0.2 + 0.8 * clamp01(r)) * (0.45 + 0.55 * clamp01(speed));
          pullState.voice.gain.gain.setTargetAtTime(targetGain, ctx.currentTime, 0.045);
        }
        pullState.lastR = r;
        pullState.lastY = ny;
      }
    } else if (synthBufs.tension && synthBufs.rub) {
      const move = Math.max(0, r - pullState.lastR, Math.abs(ny - pullState.lastY));
      pullState.lastR = r;
      pullState.lastY = ny;
      if (move >= 1.5e-4) {
        const t = ctx.currentTime;
        if (pullState.state === 'ready') {
          pullState.state = 'tighten';
          pullState.startY = ny;
          const v = playBuffer(synthBufs.tension, { gain: 0.22 * (pullRes.config.volume / 0.45) });
          if (v) {
            v.gain.gain.setTargetAtTime(0, t + 0.4, 0.018);
            pullState.voice = v;
          }
        } else {
          if (pullState.state === 'tighten' && Math.abs(ny - pullState.startY) >= 0.035) {
            stopHandle(pullState.voice, 0.012);
            pullState.state = 'rub';
            pullState.voice = playBuffer(synthBufs.rub, { gain: 0, loop: true });
          }
          if (pullState.voice && pullState.state === 'rub') {
            const speed = Math.min(1, move / Math.max(0.001, dt));
            const g = pullState.voice.gain.gain;
            g.cancelScheduledValues?.(t);
            g.setTargetAtTime((0.09 + 0.15 * Math.sqrt(speed)) * (pullRes.config.volume / 0.45), t, 0.035);
            g.setTargetAtTime(0, t + 0.095, 0.065);
          }
        }
      }
    }

    // 2) cup_rub
    const rubRes = cupRub > 0.01 ? resolveSlot('cup_rub') : null;
    if (!rubRes || rubRes.mode === 'disabled') {
      if (cupRubVoice) stopCupRubContinuous();
    } else if (rubRes.mode === 'files') {
      if (rubRes.config.loop) {
        if (!cupRubVoice) {
          const url = pickUrl('cup_rub', rubRes.urls);
          const buf = url ? bufferCache.get(url) : null;
          if (buf) {
            cupRubUrl = url;
            cupRubVoice = playBuffer(buf, { gain: 0, loop: true, channel: rubRes.config.channel });
          } else if (url && bufferCache.get(url) === undefined) {
            void decodeAudioUrl(url);
          }
        }
        if (cupRubVoice) {
          cupRubVoice.gain.gain.setTargetAtTime(rubRes.config.volume * Math.sqrt(clamp01(cupRub)), ctx.currentTime, 0.05);
        }
      }
    } else if (synthBufs.rub) {
      if (!cupRubVoice) {
        cupRubVoice = playBuffer(synthBufs.rub, { gain: 0, loop: true, rate: 0.9 });
      }
      if (cupRubVoice) {
        cupRubVoice.gain.gain.setTargetAtTime(0.16 * Math.sqrt(clamp01(cupRub)) * (rubRes.config.volume / 0.45), ctx.currentTime, 0.05);
      }
    }
  }

  function handleEvents(events) {
    if (!Array.isArray(events) || !events.length) return [];
    const results = [];
    for (const ev of events) {
      if (!ev || !ev.type) continue;
      if (ev.type === 'poke') results.push(playSlot('poke', ev));
      else if (ev.type === 'angry') results.push(playSlot('angry', ev));
      else if (ev.type === 'cupPress') results.push(playSlot('cup_press', ev));
      else if (ev.type === 'cupRelease') {
        if (ev.satisfied) results.push(playSlot('cup_release', ev));
      } else if (ev.type === 'pullRelease') {
        if (ev.wasPulling !== false && (ev.strength ?? 0) >= 0.035) {
          results.push(playSlot('pull_release', ev));
        }
      } else if (ev.type === 'dizzy') results.push(playSlot('dizzy', ev));
      else if (ev.type === 'puff') results.push(playSlot('puff', ev));
      else if (ev.type === 'drip') results.push(playSlot('drip', ev));
    }
    return results;
  }

  function setMuted(next) {
    muted = !!next;
    writeMutedFlag(storage, muteStorageKey, muted);
    if (master?.gain) {
      const t = ctx?.currentTime || 0;
      if (typeof master.gain.setTargetAtTime === 'function') master.gain.setTargetAtTime(muted ? 0 : 0.9, t, 0.02);
      else master.gain.value = muted ? 0 : 0.9;
    }
    if (muted) stopAll();
    return muted;
  }

  function toggleMuted() {
    return setMuted(!muted);
  }

  return {
    unlock,
    setCharacter,
    reloadManifests,
    ready: () => readyPromise,
    resolveSlot,
    playSlot,
    handleEvents,
    updateContinuous,
    stopContinuous,
    stopAll,
    isMuted: () => muted,
    setMuted,
    toggleMuted,
    getDebugState: () => ({
      characterId,
      baseUrl,
      muted,
      hasContext: !!ctx,
      cachedUrls: [...bufferCache.keys()],
      activeVoice: !!activeVoice,
      pullContinuous: !!pullState.voice,
      cupRubContinuous: !!cupRubVoice,
      pullLoopUrl: pullState.url,
      cupRubLoopUrl: cupRubUrl,
      lastPlay,
    }),
  };
}
