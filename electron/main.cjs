// 娅娅桌面版 · 主进程
// 职责：透明置顶窗口 / 本地资源协议 / 托盘 / 拖拽 / 鼠标穿透 / 右键菜单
const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, protocol, screen, shell, powerMonitor, session, desktopCapturer, globalShortcut, Notification, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { createWhisperIdleController, createAsrCoordinator, waitReadyBounded, DEFAULT_IDLE_MS: WHISPER_IDLE_DEFAULT_MS } = require('./whisper-idle.cjs');
const { normalizeChatInput, buildStandaloneUserTurn, readChatCompletionResponse } = require('./standalone-stream.cjs');
const { validateManagerCommand, resolveModelRoot } = require('./model-catalog.cjs');

let cheekMode = 'off';
let cheekMuted = false;
let cheekSupported = true;
const CHEEK_SUPPORTED_FORMS = new Set(['red', 'blue', 'white', 'solar5', 'aimisi', 'sigrid', 'lily', 'lily_nurse', 'lily_tights']);

let timerPhase = 'idle';
let timerPaused = false;
let timerRemainingText = '00:00';
let careIntervalMin = 0;

function timerMenu() {
  const submenu = [
    { label: '番茄专注 · 25 分钟（休 5 分钟）', click: () => win?.webContents.send('pet:command', 'timer:focus:25') },
    { label: '长专注 · 45 分钟（休 10 分钟）', click: () => win?.webContents.send('pet:command', 'timer:focus:45') },
    { label: '短专注 · 15 分钟（休 3 分钟）', click: () => win?.webContents.send('pet:command', 'timer:focus:15') },
  ];
  if (timerPhase !== 'idle') {
    submenu.push({ type: 'separator' });
    submenu.push({
      label: timerPaused ? '继续当前计时' : '暂停当前计时',
      click: () => win?.webContents.send('pet:command', 'timer:toggle-pause'),
    });
    submenu.push({
      label: '结束当前番茄钟',
      click: () => win?.webContents.send('pet:command', 'timer:stop'),
    });
  }
  submenu.push({ type: 'separator' });
  for (const [min, label] of [
    [0, '喝水 / 伸展提醒：关'],
    [30, '喝水 / 伸展提醒：每 30 分钟'],
    [45, '喝水 / 伸展提醒：每 45 分钟'],
    [60, '喝水 / 伸展提醒：每 60 分钟'],
  ]) {
    submenu.push({
      label,
      type: 'radio',
      checked: careIntervalMin === min,
      click: () => win?.webContents.send('pet:command', 'timer:care:' + min),
    });
  }
  return [{ label: '专注与提醒', submenu }];
}

function faceMenu() {
  const effectiveMode = cheekSupported ? cheekMode : 'off';
  const modes = [
    ['off', '日常'],
    ['single', '单手捏脸'],
    ['double', '双手拉脸'],
    ['cup', '捧脸'],
    ['poke', '戳脸'],
  ].map(([mode, label]) => ({
    label,
    type: 'radio',
    checked: effectiveMode === mode,
    enabled: mode === 'off' || cheekSupported,
    click: () => win?.webContents.send('pet:command', 'cheek:' + mode),
  }));
  const submenu = [];
  if (!cheekSupported) {
    submenu.push({ label: '（当前角色暂未启用脸颊互动）', enabled: false });
    submenu.push({ type: 'separator' });
  }
  submenu.push(...modes);
  if (cheekSupported && effectiveMode !== 'off') {
    submenu.push({
      label: '退出脸颊互动（Esc）',
      click: () => win?.webContents.send('pet:command', 'cheek:off'),
    });
  }
  submenu.push({ type: 'separator' });
  submenu.push({
    label: '互动音效静音',
    type: 'checkbox',
    checked: cheekMuted,
    click: () => win?.webContents.send('pet:command', 'cheek:mute:toggle'),
  });
  return [{ label: '脸颊互动', submenu }];
}

const SELF_TEST = process.env.PET_STANDALONE_SELFTEST === '1';

const ROOT = path.join(__dirname, '..');
const SCHEME = 'denia';
const DEV = process.argv.includes('--dev');
// 允许无人操作时自动播放她的语音
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// ── 多角色独立桌宠（2026-10-26）：--pet=<id> 选角色 ─────────────────────
// 每个角色 = 一个可**同时运行**的独立桌宠实例：独立单实例锁、独立 userData
// （启动器记忆/设置/语音缓存）、独立 config.<id>.json（大脑/人设/密钥）。
// 娅娅是不带参数的默认角色，沿用原 userData 与 config.local.json，完全向后兼容。
const PET_ARG = process.argv.find((a) => a.startsWith('--pet='));
const petIdRaw = (PET_ARG ? PET_ARG.slice(6) : 'yaya').trim();
const { PETS, announce, launchInstance } = require('./role-registry.cjs');
const PET_ID = PETS[petIdRaw] ? petIdRaw : 'yaya';
const PET = PETS[PET_ID];
const profileRoot = app.getPath('userData');
const voiceDir = path.join(profileRoot, 'role-voice');
try {
  if (PET_ID !== 'yaya') app.setPath('userData', path.join(app.getPath('userData'), PET_ID));
} catch { /* 改不了就共用，只影响缓存隔离 */ }
const LOCAL_CFG_FILE = PET_ID === 'yaya' ? 'config.local.json' : `config.${PET_ID}.json`;
function localCfgPath() { return path.join(ROOT, LOCAL_CFG_FILE); }

// ── 她的大脑：Windows → pc 的 SSH 隧道 + 桥接控制台接口 ──────────────
function loadLocalConfig() {
  try {
    return JSON.parse(fs.readFileSync(localCfgPath(), 'utf8'));
  } catch {
    return {};
  }
}
const localCfg = loadLocalConfig();
const ROLE_HOTKEY = String(localCfg.hotkey || PET.hotkey || 'Ctrl+Alt+Y').trim();
let hotkeyRegistered = false;
function hotkeyMenuSuffix() {
  if (!ROLE_HOTKEY) return '';
  return hotkeyRegistered ? `（${ROLE_HOTKEY}）` : `（${ROLE_HOTKEY} 已被占用）`;
}
const ROLE_APP_ID = PET_ID === 'yaya' ? 'denia.yaya.pet' : `denia.${PET_ID}.pet`;
function loginItemOptions() {
  const appPath = typeof app.getAppPath === 'function' ? app.getAppPath() : ROOT;
  const args = [
    ...(app.isPackaged ? [] : [appPath]),
    `--pet=${PET_ID}`,
  ];
  return { name: ROLE_APP_ID, path: process.execPath, args };
}
// 大脑（对话后端）预设（2026-10-25）：可选 standalone（独立模式）或三套 bot 桥接。
// 旧配置没有 backend 字段时推断：独立模式开着 → standalone；有 consoleToken → dsh。
function inferBackend() {
  if (localCfg.backend && BACKEND_KEYS.includes(localCfg.backend)) return localCfg.backend;
  if (localCfg.standalone?.enabled) return 'standalone';
  if (localCfg.consoleToken) return 'dsh';
  return 'standalone';
}
const BACKEND_KEYS = ['standalone', 'dsh', 'astrbot', 'maibot', 'unified'];
const BACKEND_LABELS = {
  standalone: '独立模式（直连 AI）',
  dsh: 'DSH bot（自研后端）',
  astrbot: 'AstrBot',
  maibot: 'MaiBot（麦麦）',
  unified: '陪伴设备（达妮娅核心）',
};
let currentBackend = null;
// 桥接相关量改成可刷新（backend 切换/改配置不再要求重启）
let TUNNEL_PORT = 0, BRIDGE_PORT = 0, SSH_HOST = '', OWNER_QQ = '', CHAT_KEY = '', BASE = '';
function applyLocalCfgVars() {
  currentBackend = inferBackend();
  TUNNEL_PORT = Number(localCfg.tunnelLocalPort) || 13100;
  BRIDGE_PORT = Number(localCfg.bridgePort) || 3100;
  SSH_HOST = String(localCfg.sshHost || 'pc');
  OWNER_QQ = String(localCfg.ownerQQ || '');
  CHAT_KEY = `private:${OWNER_QQ}`;
  BASE = `http://127.0.0.1:${TUNNEL_PORT}`;
}
applyLocalCfgVars();
let tunnelProc = null;
let tunnelReady = false;

// ── 独立模式（无大脑，朋友也能用）：设置页直连 OpenAI 兼容模型 + 本地语音 ──────
// 默认关闭：开着时 pet:say / pet:voice 不再走桥接，而是走这里。
// 语音引擎的出厂默认（可在设置页改；engine=sapi 为本机Windows语音，其余是"复刻声线"接口）
const STANDALONE_VOICE_DEFAULTS = {
  engine: 'sapi',                        // sapi | sovits | fish | openai | volcano
  sapiVoice: 'Microsoft Huihui Desktop',
  // GPT-SoVITS 本地服务（api_v2）——就是主机那边娅娅用的同款引擎
  sovitsUrl: 'http://127.0.0.1:9880',
  sovitsRef: '', sovitsPrompt: '', sovitsPromptLang: 'zh', sovitsLang: 'auto',
  sovitsGptWeights: '', sovitsSovitsWeights: '', sovitsSpeed: 1,
  // Fish Audio（fish.audio：网站上传音频复刻音色 → 得到音色 ID 填这里）
  fishUrl: 'https://api.fish.audio', fishKey: '', fishRefId: '', fishModel: 's1',
  // OpenAI 兼容 /v1/audio/speech（硅基流动 CosyVoice2 等）
  oaiUrl: 'https://api.siliconflow.cn/v1', oaiKey: '', oaiModel: 'FunAudioLLM/CosyVoice2-0.5B', oaiVoice: '',
  // 火山引擎（豆包）语音合成 / 声音复刻（AppID + Access Token + 声音ID S_xxx，集群默认 volcano_icl）
  volcanoUrl: 'https://openspeech.bytedance.com/api/v1/tts',
  volcanoAppId: '', volcanoToken: '', volcanoCluster: 'volcano_icl', volcanoVoiceId: '', volcanoSpeed: 1,
  // 火山引擎·新版控制台（V3 单向流式 SSE：只需 API Key；支持声音复刻2.0）
  volcano3Url: 'https://openspeech.bytedance.com/api/v3/tts/unidirectional/sse',
  volcano3ApiKey: '', volcano3AppId: '', volcano3AccessKey: '',
  volcano3Resource: 'seed-icl-2.0', volcano3Speaker: '', volcano3SpeechRate: 0,
  // MiniMax（海螺）语音合成（音色快速复刻 → Voice ID；模型如 speech-2.8-hd）
  minimaxUrl: 'https://api.minimax.cn/v1/t2a_v2',
  minimaxKey: '', minimaxVoiceId: '', minimaxModel: 'speech-2.8-hd', minimaxSpeed: 1,
};

const STANDALONE = Object.assign({
  enabled: false,
  baseUrl: 'https://discovery-api.intern-ai.org.cn/v1',
  apiKey: '',
  model: 'deepseek-v4-flash-0731',
  persona: '',             // 留空 = 使用内置 assets/standalone-persona.md（鸣潮官方向达妮娅卡）
  ttsVoice: 'Microsoft Huihui Desktop',
  voice: {},
  historyLimit: 40,
  maxTokens: 2048,
  // 生成参数（2026-10-25）：null = 不向接口发送该字段（跟随平台默认）
  temperature: null,
  topP: null,
  timeoutSec: 120,          // 对话请求超时（秒）
}, (localCfg.standalone && typeof localCfg.standalone === 'object') ? localCfg.standalone : {});
STANDALONE.voice = Object.assign({}, STANDALONE_VOICE_DEFAULTS, (STANDALONE.voice && typeof STANDALONE.voice === 'object') ? STANDALONE.voice : {});
// 兼容更早的配置：声音名写在 ttsVoice 里
if (!STANDALONE.voice.sapiVoice) STANDALONE.voice.sapiVoice = STANDALONE.ttsVoice || STANDALONE_VOICE_DEFAULTS.sapiVoice;
STANDALONE.enabled = currentBackend === 'standalone';

function builtinStandalonePersona() {
  // 每个角色实例有自己的内置人设卡：assets/persona-<petId>.md；
  // 娅娅（默认）与未提供卡的角色回落到达妮娅官方卡。
  try {
    if (PET_ID !== 'yaya') {
      const per = fs.readFileSync(path.join(ROOT, 'assets', `persona-${PET_ID}.md`), 'utf8').trim();
      if (per) return per;
    }
    return fs.readFileSync(path.join(ROOT, 'assets', 'standalone-persona.md'), 'utf8').trim();
  } catch {
    return '你是《鸣潮》里的达妮娅，星炬学院的学生。';
  }
}

const STANDALONE_HISTORY = [];
let activeStandaloneStream = null; // { streamId, ctl, userCancelled }

// ── 无bot·本地"看屏幕 / 陪看"：本机截屏 + 视觉模型 ─────────────────────
// 桥接模式里这两项靠主机大脑抓屏；独立模式改为本地截屏、直接发给（朋友自己的）
// 视觉模型。要求对话模型支持"看图"（如 deepseek-v4-flash-vision）。
const STANDALONE_INBOX = [];   // 她的主动发言队列（renderer 轮询 pet:recent 来消费）

async function captureScreenJpeg(width = 1280, quality = 60) {
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height: Math.round((width * 9) / 16) } });
  if (!sources || !sources.length) throw new Error('抓不到屏幕（desktopCapturer 为空）');
  const img = sources[0].thumbnail;
  if (img.isEmpty()) throw new Error('抓屏结果是空图');
  return img.toJPEG(quality);
}

async function captureScreenBitmap(width = 320) {
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height: Math.round((width * 9) / 16) } });
  if (!sources || !sources.length) throw new Error('抓不到屏幕');
  const img = sources[0].thumbnail;
  if (img.isEmpty()) throw new Error('抓屏结果是空图');
  return img.toBitmap();
}

/** 两帧位图的粗略差异（采样比对 B 通道，返回百分比） */
function bitmapDiffPercent(a, b) {
  if (!a || !b || a.length !== b.length) return 100;
  let changed = 0;
  let count = 0;
  const step = 4 * 61;   // 每 61 个像素采样一次
  for (let i = 0; i < a.length; i += step) { count++; if (Math.abs(a[i] - b[i]) > 24) changed++; }
  return count ? (changed / count) * 100 : 0;
}

/** 单次"看图"（不带对话历史）：陪看/看屏专用，省 token 也不污染聊天上下文 */
async function standaloneVisionOnce(text, jpegBuf, maxTokens = 300) {
  if (!STANDALONE.apiKey) throw new Error('独立模式还没配 API Key');
  const sys = String(STANDALONE.persona || '').trim() || builtinStandalonePersona();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 120000);
  try {
    const res = await fetch(`${String(STANDALONE.baseUrl).replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${STANDALONE.apiKey}` },
      body: JSON.stringify({
        model: STANDALONE.model,
        messages: [
          { role: 'system', content: sys },
          {
            role: 'user',
            content: [
              { type: 'text', text },
              { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + jpegBuf.toString('base64') } },
            ],
          },
        ],
        max_tokens: Math.max(64, Number(maxTokens) || 300),
        stream: false,
      }),
      signal: ctl.signal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const base = String(data?.error?.message || `HTTP ${res.status}`);
      return { ok: false, error: base + '（看屏幕需要支持"看图"的模型，换一个视觉模型再试）' };
    }
    const reply = String(data?.choices?.[0]?.message?.content ?? '').trim();
    if (!reply) return { ok: false, error: '模型没有返回内容（看屏幕需要支持"看图"的模型）' };
    return { ok: true, reply };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  } finally {
    clearTimeout(timer);
  }
}

const WATCH_PROMPTS = {
  quiet: '（你正安静地陪主人看屏幕，偶尔瞄一眼。看到明显的变化、或者有意思的东西，就慵懒地轻声说一句，一个短句就好；没什么值得说的就只回复一个「…」。不要提问、不要罗列。）',
  chatty: '（你正陪主人看屏幕，话多一点：看到变化就随口念叨一句，一两句话就好，语气懒散一点。实在没什么可说的才回复一个「…」。不要提问、不要罗列。）',
};
const LOCAL_WATCH_PRESETS = {
  quiet: { intervalMs: 60000, diffPercent: 6, minGapMs: 240000, maxPerHour: 6 },
  chatty: { intervalMs: 30000, diffPercent: 2.5, minGapMs: 60000, maxPerHour: 30 },
};
let localWatch = null;

function startLocalWatch(mode) {
  const m = mode === 'chatty' ? 'chatty' : 'quiet';
  const p = LOCAL_WATCH_PRESETS[m];
  if (localWatch) clearInterval(localWatch.timer);
  else localWatch = { mode: m, lastBitmap: null, lastSpeakAt: 0, speaks: [], tickBusy: false };
  localWatch.mode = m;
  localWatch.timer = setInterval(() => { localWatchTick().catch(() => {}); }, p.intervalMs);
  // 开看她的时候先瞄一眼（略等几秒，等窗口/视线稳定）
  setTimeout(() => { if (localWatch) localWatchTick(true).catch(() => {}); }, 6000);
  console.log(`[watch-local] 陪看开始（${m}，每 ${Math.round(p.intervalMs / 1000)} 秒看一眼）`);
}

function stopLocalWatch() {
  if (!localWatch) return;
  clearInterval(localWatch.timer);
  localWatch = null;
  console.log('[watch-local] 陪看结束');
}

async function localWatchTick(force = false) {
  if (!STANDALONE.enabled || !localWatch || localWatch.tickBusy) return null;
  localWatch.tickBusy = true;
  try {
    const bitmap = await captureScreenBitmap(320);
    const diff = bitmapDiffPercent(localWatch.lastBitmap, bitmap);
    localWatch.lastBitmap = bitmap;
    const p = LOCAL_WATCH_PRESETS[localWatch.mode];
    const now = Date.now();
    localWatch.speaks = localWatch.speaks.filter((t) => now - t < 3600000);
    const canSpeak = now - localWatch.lastSpeakAt >= p.minGapMs && localWatch.speaks.length < p.maxPerHour;
    if (!force && !(diff >= p.diffPercent && canSpeak)) return { diff: Math.round(diff), spoke: false, queued: STANDALONE_INBOX.length };
    const jpeg = await captureScreenJpeg(960, 55);
    const r = await standaloneVisionOnce(WATCH_PROMPTS[localWatch.mode], jpeg, 220);
    if (!r.ok) return { diff: Math.round(diff), spoke: false, error: r.error, queued: STANDALONE_INBOX.length };
    const t = String(r.reply || '').trim();
    if (!t || /^[.。…，,~～\s]{0,4}$/.test(t)) return { diff: Math.round(diff), spoke: false, skipped: true, queued: STANDALONE_INBOX.length };
    localWatch.lastSpeakAt = now;
    localWatch.speaks.push(now);
    STANDALONE_INBOX.push({ ts: now, text: t });
    return { diff: Math.round(diff), spoke: true, reply: t, queued: STANDALONE_INBOX.length };
  } catch (e) {
    return { spoke: false, error: String(e?.message || e) };
  } finally {
    localWatch.tickBusy = false;
  }
}

async function standaloneReply(rawInput, opts = {}) {
  if (!STANDALONE.apiKey) return { ok: false, error: '独立模式还没配 API Key（桌宠设置 → 连接设置）' };
  const norm = normalizeChatInput(rawInput);
  const text = norm.text;
  const images = norm.images;
  const streamId = String(opts.streamId || norm.streamId || '').trim();
  const sender = opts.sender && !opts.sender.isDestroyed?.() ? opts.sender : null;
  const wantStream = Boolean(streamId && sender);

  const sys = String(STANDALONE.persona || '').trim() || builtinStandalonePersona();
  // 无bot 版的"看屏幕 / 陪看"：本地截屏（原来这两项靠主机大脑）
  const wantLook = !images.length && /^看看屏幕$/.test(text);
  if (!images.length && /^陪我看会儿$/.test(text)) startLocalWatch('quiet');   // 默认安静档；renderer 随后会用 watchPreset 校正档位
  if (!images.length && /^别看了$/.test(text)) stopLocalWatch();
  let imageJpeg = null;
  if (wantLook) {
    try { imageJpeg = await captureScreenJpeg(1280, 60); }
    catch (e) { return { ok: false, error: '抓屏失败：' + String(e?.message || e) }; }
  }
  const turn = buildStandaloneUserTurn({
    text,
    images,
    screenJpegBase64: imageJpeg ? imageJpeg.toString('base64') : '',
  });
  STANDALONE_HISTORY.push({ role: 'user', content: turn.historyContent });
  const keep = Math.max(2, Number(STANDALONE.historyLimit) || 40);
  while (STANDALONE_HISTORY.length > keep) STANDALONE_HISTORY.shift();
  const ctl = new AbortController();
  const streamEntry = wantStream ? { streamId, ctl, userCancelled: false } : null;
  if (streamEntry) activeStandaloneStream = streamEntry;
  // 超时可配（2026-10-25）：默认 120s，夹在 [10,300]。别超过 90s 太多——
  // 联机模式的客户端硬超时是 90s，独立模式没有这个限制但等太久也没意义。
  const timeoutMs = Math.min(300, Math.max(10, Number(STANDALONE.timeoutSec) || 120)) * 1000;
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  // 生成参数只在用户填了的情况下才发送（部分平台收到非预期参数会报错）
  const optNum = (v) => {
    const n = Number(v);
    return (v === null || v === undefined || v === '' || !Number.isFinite(n)) ? null : n;
  };
  const genParams = {};
  const temperature = optNum(STANDALONE.temperature);
  const topP = optNum(STANDALONE.topP);
  if (temperature !== null) genParams.temperature = temperature;
  if (topP !== null) genParams.top_p = topP;
  let streamedSoFar = '';
  const emitStream = (payload) => {
    if (!wantStream || !sender || sender.isDestroyed?.()) return;
    try { sender.send('pet:say-stream', { streamId, ...payload }); } catch { /* 忽略已销毁窗口 */ }
  };
  const visionHint = wantLook
    ? '（看屏幕需要模型支持"看图"）'
    : (images.length > 0 ? '（发送图片需要模型支持"看图"）' : '');
  try {
    const res = await fetch(`${String(STANDALONE.baseUrl).replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${STANDALONE.apiKey}` },
      body: JSON.stringify({
        model: STANDALONE.model,
        messages: [{ role: 'system', content: sys }, ...STANDALONE_HISTORY.slice(0, -1), turn.apiMessage],
        max_tokens: Math.max(64, Number(STANDALONE.maxTokens) || 2048),
        ...genParams,
        stream: wantStream,
      }),
      signal: ctl.signal,
    });
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      STANDALONE_HISTORY.pop();
      const base = String(data?.error?.message || data?.base_resp?.status_msg || `HTTP ${res.status}`);
      // 常见填错的人话提示（实测：漏 /v1 → 404；Key 不对 → 401 login fail）
      const hint = res.status === 404
        ? '——检查「接口地址」是否只填到 /v1 结尾（后面的 /chat/completions 会自动接上，不要再带别的路径）'
        : (res.status === 401 || res.status === 403)
          ? '——检查 API Key 是否为该平台的 Key（部分平台"按量付费 Key"和"订阅 Key"是分开的）'
          : '';
      const errMsg = base + hint + visionHint;
      emitStream({ type: 'error', error: errMsg });
      return { ok: false, error: errMsg };
    }
    const parsed = await readChatCompletionResponse(res, {
      onDelta(delta, accumulated) {
        streamedSoFar = accumulated;
        emitStream({ type: 'delta', delta, text: accumulated });
      },
    });
    if (!parsed.ok) {
      STANDALONE_HISTORY.pop();
      const partialReply = String(parsed.reply || '').trim();
      const errMsg = parsed.error || '模型返回异常';
      emitStream({ type: 'error', error: errMsg, partialReply, streamed: parsed.streamed });
      return { ok: false, error: errMsg, partialReply, standalone: true, streamed: parsed.streamed };
    }
    const reply = String(parsed.reply || '').trim();
    if (!reply) {
      STANDALONE_HISTORY.pop();
      const errMsg = '模型没有返回内容（检查模型名是不是这个平台支持的）' + visionHint;
      emitStream({ type: 'error', error: errMsg });
      return { ok: false, error: errMsg };
    }
    STANDALONE_HISTORY.push({ role: 'assistant', content: reply });
    emitStream({ type: 'done', reply, streamed: parsed.streamed });
    return { ok: true, reply, standalone: true, streamed: parsed.streamed };
  } catch (err) {
    if (streamEntry?.userCancelled) {
      const partial = streamedSoFar.trim();
      if (partial) {
        STANDALONE_HISTORY.push({ role: 'assistant', content: partial });
        emitStream({ type: 'done', reply: partial, streamed: true, aborted: true });
        return { ok: true, reply: partial, standalone: true, streamed: true, aborted: true };
      }
      STANDALONE_HISTORY.pop();
      emitStream({ type: 'aborted' });
      return { ok: false, aborted: true, error: '已停止生成' };
    }
    STANDALONE_HISTORY.pop();
    const errMsg = err?.name === 'AbortError' ? '请求超时了，请稍后再试' : String(err?.message || err);
    emitStream({ type: 'error', error: errMsg });
    return { ok: false, error: errMsg };
  } finally {
    clearTimeout(timer);
    if (activeStandaloneStream && activeStandaloneStream.ctl === ctl) {
      activeStandaloneStream = null;
    }
  }
}

async function pingBridge(timeoutMs = 1200) {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    const res = await fetch(`${BASE}/api/status`, {
      headers: { 'x-console-token': localCfg.consoleToken || '' },
      signal: ctl.signal,
    });
    clearTimeout(t);
    return res.ok;
  } catch {
    return false;
  }
}

// 隧道/桥接状态变化 → 托盘"大脑"一行的 ·已连上/未连上 跟着变
function setTunnelReady(v) {
  if (tunnelReady === v) return;
  tunnelReady = v;
  try { refreshTrayMenu(); } catch { /* 托盘还没建就算了 */ }
}

async function ensureTunnel() {
  if (currentBackend === 'unified') return false;
  if (await pingBridge()) {
    setTunnelReady(true);
    return true;
  }
  if (!localCfg.consoleToken) return false;
  if (tunnelProc && !tunnelProc.killed) {
    // 进程还在但没通，等它一下
    await new Promise((r) => setTimeout(r, 1500));
    setTunnelReady(await pingBridge());
    return tunnelReady;
  }
  tunnelProc = spawn('ssh', [
    '-o', 'BatchMode=yes',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ServerAliveInterval=20',
    '-N',
    '-L', `${TUNNEL_PORT}:127.0.0.1:${BRIDGE_PORT}`,
    SSH_HOST,
  ], { windowsHide: true, stdio: 'ignore' });
  tunnelProc.on('exit', () => { tunnelProc = null; setTunnelReady(false); });
  for (let i = 0; i < 12; i++) {
    await new Promise((r) => setTimeout(r, 400));
    if (await pingBridge()) { setTunnelReady(true); return true; }
  }
  return false;
}

async function bridgeGet(pathname, timeoutMs = 20000) {
  if (currentBackend === 'unified') throw new Error('统一聊天模式未开放旧桥接。');
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE}${pathname}`, {
      headers: { 'x-console-token': localCfg.consoleToken || '' },
      signal: ctl.signal,
    });
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

async function bridgePost(pathname, body, timeoutMs = 90000) {
  if (currentBackend === 'unified') throw new Error('统一聊天模式未开放旧桥接。');
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE}${pathname}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-console-token': localCfg.consoleToken || '' },
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

let win = null;
let tray = null;
let dragging = false;
let dragOrigin = { cursor: { x: 0, y: 0 }, window: { x: 0, y: 0 } };
let hitRect = null;          // 渲染层报上来的"她的矩形"（窗口坐标）
let stateSyncHitRect = null; // 独立面板区域，避免把两矩形之间的透明区也拦住
let stateSyncClient = null;
let stateSyncIpc = null;
let stateSyncResume = null;
let stateSyncStore = null;
// 陪伴设备 v3（达妮娅核心 /api/pet/v3）：统一聊天的唯一出口。
// 旧 v2（日记＋核心统一聊天）协议服务端已下线，模块与回落路径已整体移除。
let companionV3 = null;
let interactive = null;      // 是否允许鼠标落在她身上
let alwaysOnTop = true;
let anchorY = 0;             // 站姿时的窗口 y（拖动会更新它）
let poseWindowDy = 0;        // 当前姿势带来的下移量
let freeRoam = true;         // 自由活动开关
let posLocked = false;       // 锁定位置（防误拖）——由渲染层同步（pet:ui-state）
let voiceMode = 'hold';      // 'hold' 按住说话 | 'hands' 免提对话
// 换装（2026-10-25）：形态列表与渲染层 FORMS 的键保持一致（app/main.js）。
// 当前值由渲染层 boot 时的 ui-state 上报同步——localStorage 记忆的形态只有渲染层知道。
// 显示名按用户叫法定稿（2026-10-25）：red=白娅娅、blue=黑娅娅（键名保留历史值，只改显示）。
// 全部形态注册（达妮娅 4 套 + 爱弥斯/西格莉卡各 1 套 + 莉莉 3 套）；每个角色实例只见自己的形态集
const FORM_KEYS_ALL = ['red', 'blue', 'solar5', 'white', 'aimisi', 'sigrid', 'lily', 'lily_nurse', 'lily_tights'];
const FORM_LABELS = {
  red: '白娅娅（默认）', blue: '黑娅娅', solar5: 'Solar5娅娅', white: '白裙绷带娅娅',
  aimisi: '爱弥斯', sigrid: '西格莉卡',
  lily: '莉莉', lily_nurse: '护士莉莉', lily_tights: '黑丝莉莉',
};
const FORM_KEYS = PET.forms.filter((k) => FORM_KEYS_ALL.includes(k));
// 本角色的默认形态（娅娅=red，新角色=自己唯一那套）——normalize/查询串的兜底都用它
const DEFAULT_FORM = FORM_KEYS[0] || 'red';
let currentForm = DEFAULT_FORM;
cheekSupported = CHEEK_SUPPORTED_FORMS.has(currentForm);

protocol.registerSchemesAsPrivileged([
  {
    scheme: SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      // 必须有这个，跨 host（app ↔ model）的 fetch 才不会被拦
      corsEnabled: true,
      stream: true,
    },
  },
]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.tga': 'image/x-tga',
  '.gif': 'image/gif',
  '.pmx': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

/** 大小写不敏感地解析路径：模型里写 tex/ 而磁盘上是 TEX/ */
function resolveUnderRoot(urlPath) {
  const parts = decodeURIComponent(urlPath).replace(/\\/g, '/').split('/').filter((p) => p && p !== '.' && p !== '..');
  let cur = ROOT;
  let walkParts = parts;
  if (parts[0] && parts[0].toLowerCase() === 'model') {
    cur = resolveModelRoot(ROOT);
    walkParts = parts.slice(1);
  }
  for (const part of walkParts) {
    let entries;
    try {
      entries = fs.readdirSync(cur);
    } catch {
      return null;
    }
    const hit = entries.find((e) => e.toLowerCase() === part.toLowerCase());
    if (!hit) return null;
    cur = path.join(cur, hit);
  }
  return cur;
}

function registerProtocol() {
  protocol.handle(SCHEME, async (request) => {
    const url = new URL(request.url);
    const sub = url.hostname ? `/${url.hostname}${url.pathname}` : url.pathname;
    const file = resolveUnderRoot(sub);
    if (!file || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      return new Response('not found: ' + sub, { status: 404 });
    }
    const body = fs.readFileSync(file);
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        // 页面在 denia://app，模型在 denia://model —— 跨 origin，必须放开 CORS
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
      },
    });
  });
}

// ── 启动器（2026-10-25）：启动时选模型 / 窗口大小 / 画质 / 物理 ──────────────
// 配置存 userData/launcher.json（主进程持有：托盘换装、启动器、直启三条路径都写这里，
// 避免和渲染层 localStorage 各记各的）。skip=true 时下次直接按记忆启动。
const LAUNCHER_SIZES = {
  micro: [208, 276],
  compact: [280, 372],
  pocket: [360, 480],    // 2026-11-15：新增小档（比例 0.75，可视宽度 ≈10.3 模型单位，张臂 8.8 不出框）
  mini: [440, 580],
  standard: [660, 860],
  large: [880, 1150],
};
// 首次启动选口袋档，已有档位仍按各自显示器的工作区限制。
const DEFAULT_LAUNCHER_SIZE = 'pocket';
// 当前档位的"基础宽度"：坐姿头顶留白、变大变小/角落窥视都以它为基准。
// 以前这些地方硬编码 660（标准档宽），选 pocket/mini 档时留白会按错的比例算——统一走这里。
function baseWidth() {
  return (LAUNCHER_SIZES[launcherCfg.size] || LAUNCHER_SIZES[DEFAULT_LAUNCHER_SIZE])[0];
}
function baseHeight() {
  return (LAUNCHER_SIZES[launcherCfg.size] || LAUNCHER_SIZES[DEFAULT_LAUNCHER_SIZE])[1];
}
// 屏幕占比上限（2026-11-15 用户反馈"经常占满屏幕"；2026-11-16 补宽度与外部改尺寸）：
// 窗口高度永远 ≤ 工作区高度的 45%（用户红框实测 ≈43%），宽度同时 ≤ 工作区的 40%。
// 两个方向取同一个缩小系数，取景比例不变。创建/启动器应用/托盘缩放/恢复默认/坐姿加高/
// "看看屏幕"/鼠标拖边框/Win+方向键全走这里，托盘"大一点"点多少次都不会再占满屏幕。
const MAX_WORKAREA_HEIGHT_RATIO = 0.45;
const MAX_WORKAREA_WIDTH_RATIO = 0.4;
const CORNER_MARGIN_X = 20;
const CORNER_MARGIN_Y = 10;

/** 窗口所在显示器的工作区（跨屏拖动后按当前屏限制，不再永远用主屏）。 */
function workAreaForBounds(bounds) {
  try {
    if (bounds && typeof screen.getDisplayMatching === 'function') {
      return screen.getDisplayMatching(bounds).workArea;
    }
  } catch { /* 旧版 Electron / 测试桩没有 getDisplayMatching，回落主屏 */ }
  return screen.getPrimaryDisplay().workArea;
}

/** 等比压到工作区的比例上限内；只缩不放。 */
function fitToScreen(w, h, area) {
  const wa = (area && area.width > 0 && area.height > 0)
    ? area
    : screen.getPrimaryDisplay().workArea;
  const safeW = Number.isFinite(w) && w > 0 ? w : 1;
  const safeH = Number.isFinite(h) && h > 0 ? h : 1;
  const capW = Math.max(1, Math.round(wa.width * MAX_WORKAREA_WIDTH_RATIO));
  const capH = Math.max(1, Math.round(wa.height * MAX_WORKAREA_HEIGHT_RATIO));
  const k = Math.min(1, capW / safeW, capH / safeH);
  return { w: Math.max(1, Math.round(safeW * k)), h: Math.max(1, Math.round(safeH * k)) };
}

/** 把窗口完整夹回工作区（尺寸已确定时用）。 */
function clampBoundsToArea(area, b) {
  const maxX = Math.max(area.x, area.x + area.width - b.width);
  const maxY = Math.max(area.y, area.y + area.height - b.height);
  return {
    x: Math.min(Math.max(b.x, area.x), maxX),
    y: Math.min(Math.max(b.y, area.y), maxY),
    width: b.width,
    height: b.height,
  };
}

/** 右下角落点：右边留 20px、底边留 10px，保证全身都在工作区内。 */
function cornerBounds(area, w, h) {
  return clampBoundsToArea(area, {
    x: area.x + area.width - w - CORNER_MARGIN_X,
    y: area.y + area.height - h - CORNER_MARGIN_Y,
    width: w,
    height: h,
  });
}
// 全量形态选项；每个角色实例的启动器只显示自己那一套（FORM_KEYS 已按角色过滤）
const LAUNCHER_FORMS = [
  { key: 'red', label: '白娅娅（默认）', desc: '初版形态（red ver），贴图 1024 档最省内存' },
  { key: 'blue', label: '黑娅娅', desc: '二形态（blue ver），另一套配色' },
  { key: 'solar5', label: 'Solar5娅娅', desc: '打歌服，2048 贴图，内存约为白娅娅 3 倍' },
  { key: 'white', label: '白裙绷带娅娅', desc: '含 4096 贴图，内存约为白娅娅 5.9 倍' },
  { key: 'aimisi', label: '爱弥斯', desc: '鸣潮新角色，独立桌宠（--pet=aimisi 实例）' },
  { key: 'sigrid', label: '西格莉卡', desc: '鸣潮新角色，独立桌宠（--pet=sigrid 实例）' },
  { key: 'lily', label: '莉莉', desc: '鸣潮莉莉原皮（1.05），1024 贴图档' },
  { key: 'lily_nurse', label: '护士莉莉', desc: '鸣潮莉莉护士服（1.1），1024 贴图档' },
  { key: 'lily_tights', label: '黑丝莉莉', desc: '透肉黑丝裤袜 + 紫色高跟凉鞋，1024 贴图档' },
];
const LAUNCHER_DPRS = [
  { value: 1.25, label: '流畅', desc: '渲染上限 1.25x，最省显存' },
  { value: 2, label: '标准', desc: '渲染上限 2x（默认）' },
  { value: 3, label: '高清', desc: '渲染上限 3x，高分屏更锐，更占显存' },
];
const LAUNCHER_PHYS = [
  { key: 'off', label: '关闭（默认）', desc: '不加载物理引擎，最省内存' },
  { key: 'safe', label: '裙摆 + 头发（推荐）', desc: '需要时才加载 Ammo' },
  { key: 'full', label: '全部都飘', desc: '袖子也飘，容易穿模' },
];
let launcherWin = null;
let launcherCfg = normalizeLauncherCfg(readLauncherCfg());

function launcherCfgPath() { return path.join(app.getPath('userData'), 'launcher.json'); }
function readLauncherCfg() {
  try { return JSON.parse(fs.readFileSync(launcherCfgPath(), 'utf8')); } catch { return {}; }
}
function writeLauncherCfg(cfg) {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(launcherCfgPath(), JSON.stringify(cfg, null, 2));
  } catch { /* 配置写不进就算了，这次仍按选择启动 */ }
}
function normalizeLauncherCfg(cfg) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  return {
    form: FORM_KEYS_ALL.includes(c.form) ? c.form : DEFAULT_FORM,
    size: Object.hasOwn(LAUNCHER_SIZES, c.size) ? c.size : DEFAULT_LAUNCHER_SIZE,
    dpr: LAUNCHER_DPRS.some((d) => d.value === Number(c.dpr)) ? Number(c.dpr) : 2,
    phys: LAUNCHER_PHYS.some((p) => p.key === c.phys) ? c.phys : 'off',
    ...(typeof c.roleVoice === 'boolean' ? { roleVoice: c.roleVoice } : {}),
    skip: !!c.skip,
    // maybeShowHideHint 的记录也在这里保留；旧 normalize 会把它丢掉，导致每次重启都弹。
    hideHintShown: !!c.hideHintShown,
  };
}
let openingClaimed = false;
const roleByForm = Object.fromEntries(Object.entries(PETS).flatMap(([id, pet]) => pet.forms.map(form => [form, id])));
function voiceFor(form) {
  const id = roleByForm[form] || PET_ID;
  let enabled = true;
  try {
    enabled = JSON.parse(fs.readFileSync(path.join(voiceDir, id + '.json'), 'utf8')) !== false;
  } catch {
    // 旧开关只控制莉莉的录音；只有莉莉沿用它。
    if (id === 'lily') {
      for (const profile of [path.join(profileRoot, 'lily'), profileRoot]) {
        try {
          const old = JSON.parse(fs.readFileSync(path.join(profile, 'launcher.json'), 'utf8'));
          if ((roleByForm[old.form] === 'lily' || (!old.form && profile !== profileRoot)) && typeof old.roleVoice === 'boolean') {
            enabled = old.roleVoice;
            break;
          }
        } catch { /* 此实例没有旧偏好 */ }
      }
    }
  }
  return { id, form, name: id === 'yaya' ? '达妮娅' : PETS[id].name, enabled };
}
ipcMain.handle('pet:opening-voice', (event, form) => {
  if (!win || event.sender !== win.webContents) return null;
  const opening = !openingClaimed;
  openingClaimed = true;
  return { ...voiceFor(form), opening };
});
function publishRoleVoice(changedId) {
  const pref = voiceFor(win ? currentForm : launcherCfg.form);
  if (launcherWin && !launcherWin.isDestroyed()) {
    const launcherPref = PETS[changedId] ? voiceFor(PETS[changedId].forms[0]) : pref;
    launcherWin.webContents.send('pet:role-voice', launcherPref);
  }
  if (changedId && pref.id !== changedId) return;
  if (win && !win.isDestroyed()) win.webContents.send('pet:role-voice', pref);
}
function setRoleVoice(form, enabled) {
  if (!FORM_KEYS_ALL.includes(form) || typeof enabled !== 'boolean') return;
  const file = path.join(voiceDir, roleByForm[form] + '.json');
  fs.mkdirSync(voiceDir, { recursive: true });
  const temp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(enabled));
  fs.renameSync(temp, file);
  publishRoleVoice(roleByForm[form]);
  refreshTrayMenu();
}
ipcMain.on('pet:set-role-voice', (_event, form, enabled) => setRoleVoice(form, enabled));
function roleVoiceItem() {
  const form = win ? currentForm : launcherCfg.form;
  const pref = voiceFor(form);
  return { label: '播放' + pref.name + '角色语音', type: 'checkbox', checked: pref.enabled,
    click: item => setRoleVoice(form, item.checked) };
}
function petQueryFromCfg(cfg) {
  const q = new URLSearchParams();
  // form 永远显式携带（包括 red）：渲染层在没有 form 参数时会回退到 localStorage 的
  // 上次记录，切回默认形态时若不带参数会加载成旧形态。
  if (cfg.form && FORM_KEYS_ALL.includes(cfg.form)) q.set('form', cfg.form);
  // pet 参数告诉渲染层'我是哪个角色实例'（决定它的兜底默认形态与表情白名单）
  q.set('pet', PET_ID);
  q.set('view', 'bust');
  if (cfg.dpr && cfg.dpr !== 2) q.set('dpr', String(cfg.dpr));
  if (cfg.phys && cfg.phys !== 'off') q.set('phys', cfg.phys);
  return q.toString();
}

function showLauncher() {
  if (launcherWin && !launcherWin.isDestroyed()) {
    if (!launcherWin.isVisible()) launcherWin.webContents.reload();
    launcherWin.show();
    launcherWin.focus();
    return;
  }
  const { width, height } = screen.getPrimaryDisplay().workArea;
  launcherWin = new BrowserWindow({
    width: Math.min(760, width),
    height: Math.min(708, height),
    minWidth: Math.min(420, width),
    minHeight: Math.min(380, height),
    title: PET.name + ' · 启动器',
    icon: path.join(ROOT, 'assets', 'icon.ico'),
    autoHideMenuBar: true,
    resizable: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  launcherWin.once('ready-to-show', () => { launcherWin.show(); launcherWin.focus(); });
  launcherWin.on('closed', () => { launcherWin = null; });
  launcherWin.loadURL(`${SCHEME}://app/launcher.html`);
}

ipcMain.handle('pet:launcher-state', () => {
  const area = win ? workAreaForBounds(win.getBounds()) : screen.getPrimaryDisplay().workArea;
  const groups = [];
  for (const [key, [width, height]] of Object.entries(LAUNCHER_SIZES)) {
    const { w, h } = fitToScreen(width, height, area);
    const previous = groups.at(-1);
    if (previous && Math.abs(previous.w - w) < 8 && Math.abs(previous.h - h) < 8) {
      previous.keys.push(key);
    } else {
      groups.push({ w, h, keys: [key] });
    }
  }
  const sizes = groups.map(group => group.keys.includes(launcherCfg.size) ? launcherCfg.size : group.keys.at(-1));
  const sizeHints = Object.fromEntries(sizes.map(key => {
    const [width, height] = LAUNCHER_SIZES[key];
    const { w, h } = fitToScreen(width, height, area);
    return [key, w + ' × ' + h];
  }));
  return { voiceByForm: Object.fromEntries(FORM_KEYS_ALL.map(form => [form, voiceFor(form)])), voiceForm: win ? currentForm : launcherCfg.form, petName: PET.name, cfg: launcherCfg, forms: LAUNCHER_FORMS.filter(f => FORM_KEYS.includes(f.key) || f.key === launcherCfg.form), sizes, sizeHints,
    dprs: LAUNCHER_DPRS, phys: LAUNCHER_PHYS, running: !!win };
});

ipcMain.on('pet:launcher-launch', (_e, raw) => {
  const previous = launcherCfg;
  const { roleVoice: selectedVoice, ...options } = raw || {};
  launcherCfg = normalizeLauncherCfg({ ...launcherCfg, ...options });
  if (typeof selectedVoice === 'boolean') setRoleVoice(launcherCfg.form, selectedVoice);
  writeLauncherCfg(launcherCfg);
  const query = petQueryFromCfg(launcherCfg);
  const size = LAUNCHER_SIZES[launcherCfg.size] || LAUNCHER_SIZES[DEFAULT_LAUNCHER_SIZE];
  if (win) {
    // 桌宠运行时优先原地换装；其他渲染配置变更仍重新初始化页面。
    // 2026-11-16：这里原来直接 win.setSize(size)，绕过了屏幕比例上限；改为和创建/缩放
    // 同一条 fitToScreen，并按右下角（脚底）为锚点夹回工作区，避免"点一次启动就变大"。

    if (previous.size !== launcherCfg.size) {
      try {
        const b = win.getBounds();
        const area = workAreaForBounds(b);
        const extra = sitTallExtra > 0 ? Math.round((size[0] / 660) * 200) : 0;
        const { w, h } = fitToScreen(size[0], size[1] + extra, area);
        sitTallExtra = extra > 0 ? Math.max(0, Math.min(extra, h - Math.min(size[1], h))) : 0;
        setPetBounds(clampBoundsToArea(area, {
          x: b.x + b.width - w,
          y: b.y + b.height - h,
          width: w,
          height: h,
        }));
        anchorY = win.getPosition()[1] - poseWindowDy;
      } catch { /* 窗口正在关闭/被系统改动时忽略这一帧 */ }
    }
    if (petQueryFromCfg({ ...previous, form: launcherCfg.form }) !== query || raw?.backendEdited === true) {
      win.loadURL(`${SCHEME}://app/index.html?${query}`).catch(() => {});
    } else if (launcherCfg.form !== currentForm) {
      const next = launcherCfg.form;
      launcherCfg.form = currentForm;
      writeLauncherCfg(launcherCfg);
      win.webContents.send('pet:command', 'model:' + next);
    }
    refreshTrayMenu();
  } else {
    createWindow({ size: launcherCfg.size, query });
  }
  // 下次打开时重新读取当前桌宠的运行状态与装扮。
  launcherWin?.hide?.();
});

ipcMain.on('pet:relaunch', () => {
  // 完整重启整个应用（启动器「🔄 重启」）：配置已在磁盘，重启后按记忆走
  app.relaunch();
  app.quit();
});

// ── 大脑（对话后端）预设（2026-10-25）：启动器/右键可直接查看与切换 ──────────
// 三套 bot 预设对桌宠来说协议相同（5 接口桥接），区别只是后端是谁、装法是什么；
// 独立模式则完全不走桥接。此处只管"选择 + 桥接参数 + 状态"，bot 侧装法见 docs/接入预设-*.md。
ipcMain.handle('pet:backend-state', async () => ({
  backend: currentBackend,
  backends: BACKEND_KEYS.map((k) => ({ key: k, label: BACKEND_LABELS[k] })),
  bridge: {
    consoleToken: String(localCfg.consoleToken || ''),
    ownerQQ: String(localCfg.ownerQQ || ''),
    bridgePort: Number(localCfg.bridgePort) || 3100,
    sshHost: String(localCfg.sshHost || ''),
  },
  standaloneEnabled: !!STANDALONE.enabled,
  bridgeOk: currentBackend === 'unified' ? false : await pingBridge(1200),
}));

ipcMain.on('pet:backend-save', (_e, raw) => {
  try {
    const backend = BACKEND_KEYS.includes(raw?.backend) ? raw.backend : 'standalone';
    localCfg.backend = backend;
    if (raw?.consoleToken !== undefined) localCfg.consoleToken = String(raw.consoleToken || '').trim();
    if (raw?.ownerQQ !== undefined) localCfg.ownerQQ = String(raw.ownerQQ || '').trim();
    if (raw?.bridgePort !== undefined && Number(raw.bridgePort) > 0) localCfg.bridgePort = Number(raw.bridgePort) || 3100;
    if (raw?.sshHost !== undefined) localCfg.sshHost = String(raw.sshHost || '').trim();
    // 独立模式开关与 backend 保持同向（pet:say 等按 STANDALONE.enabled 分流）
    localCfg.standalone = (localCfg.standalone && typeof localCfg.standalone === 'object') ? localCfg.standalone : {};
    localCfg.standalone.enabled = backend === 'standalone';
    STANDALONE.enabled = localCfg.standalone.enabled;
    fs.writeFileSync(localCfgPath(), JSON.stringify(localCfg, null, 2) + '\n');
    applyLocalCfgVars();
    stopLocalWatch();
    configureConnectionsForBackend();
    // 换了地址/密钥后旧隧道作废，逼出一次重连
    try { if (tunnelProc && !tunnelProc.killed) tunnelProc.kill(); } catch { /* 忽略 */ }
    tunnelProc = null;
    tunnelReady = false;
    refreshTrayMenu();
  } catch { /* 配置写不进就算了，本次会话沿用旧值 */ }
});

ipcMain.on('pet:open-settings', () => showLauncher());

// ── 窗口尺寸保险丝（2026-11-16）──────────────────────────────────────
// 鼠标拖到透明窗口边缘、Win+方向键、Aero Snap、换显示器/改缩放比例，都可能让
// BrowserWindow 被系统改大。所有"用户/系统改尺寸"都过一遍这个守卫：超限就按
// 右下角锚点等比压回工作区。程序内主动 setBounds（托盘缩放等）本来就在上限内，
// 不会被这里反复修正。
// Windows 分数 DPI 下，Electron 的 setPosition 会把边界的取整误差累加到尺寸。
// 记录最近一次有意设置的尺寸，所有动画移动都复用它。
let petSize = null;
function setPetBounds(bounds) {
  win.setBounds(bounds);
  petSize = { width: bounds.width, height: bounds.height };
}
function movePetWindow(x, y) {
  if (petSize && !sizeAnchor) win.setBounds({ x, y, ...petSize });
}

let petBoundsGuardTimer = null;
let petBoundsGuardBusy = false;

function schedulePetBoundsGuard() {
  if (petBoundsGuardTimer) return;
  petBoundsGuardTimer = setTimeout(() => {
    petBoundsGuardTimer = null;
    enforcePetBounds();
  }, 120);
}

function enforcePetBounds() {
  if (!win || petBoundsGuardBusy) return;
  try {
    if (win.isDestroyed()) return;
    if (win.isMaximized()) { win.unmaximize(); return; }
    if (win.isFullScreen()) { win.setFullScreen(false); return; }
    const b = win.getBounds();
    const area = workAreaForBounds(b);
    const fitted = fitToScreen(b.width, b.height, area);
    // 外框在 125% 等分数缩放下读回值可能比请求值大 1–2 DIP。
    if (Math.abs(fitted.w - b.width) <= 2 && Math.abs(fitted.h - b.height) <= 2) return;
    const restore = fitToScreen(petSize.width, petSize.height, area);
    petBoundsGuardBusy = true;
    try {
      // 坐姿留白跟着窗口一起缩，别让下一次 scaleWindow 继续按旧值加高
      if (sitTallExtra > 0) {
        sitTallExtra = Math.max(0, Math.round(sitTallExtra * (restore.h / Math.max(1, petSize.height))));
      }
      setPetBounds(clampBoundsToArea(area, {
        x: b.x + b.width - restore.w,
        y: b.y + b.height - restore.h,
        width: restore.w,
        height: restore.h,
      }));
    } finally {
      petBoundsGuardBusy = false;
    }
    anchorY = win.getPosition()[1] - poseWindowDy;
  } catch { /* 窗口关闭中/系统正在改尺寸，忽略这一帧 */ }
}

// 关掉页面缩放（Ctrl+滚轮 / 触控板捏合）。Electron 默认会把 zoomFactor 按 origin
// 记进会话，误触一次后每次启动都保持放大，看起来就像"窗口又占满屏幕"。
function lockVisualZoom(wc) {
  if (!wc) return;
  try {
    const pending = wc.setVisualZoomLevelLimits(1, 1);
    if (pending && typeof pending.catch === 'function') pending.catch(() => {});
  } catch { /* 旧版/测试桩没有 */ }
  try { wc.setZoomFactor(1); } catch { /* 同上 */ }
  try {
    wc.on('zoom-changed', (event) => {
      try { event.preventDefault(); } catch { /* 忽略 */ }
      try { wc.setZoomFactor(1); } catch { /* 忽略 */ }
    });
  } catch { /* 忽略 */ }
  try {
    wc.on('did-finish-load', () => { try { wc.setZoomFactor(1); } catch { /* 忽略 */ } });
  } catch { /* 忽略 */ }
  try {
    wc.on('before-input-event', (event, input) => {
      if (!input || !input.control) return;
      const key = String(input.key || '').toLowerCase();
      if (key === '+' || key === '=' || key === '-' || key === '0') event.preventDefault();
    });
  } catch { /* 忽略 */ }
}

function createWindow(opts = {}) {
  const { workArea } = screen.getPrimaryDisplay();
  sitTallExtra = 0;               // 新窗口从站姿基准开始，别继承上一扇窗的坐姿留白
  // 窗口尺寸：历史上 660×860 是标准档；2026-11-16 起默认 pocket（360×480），
  // 并且所有档位都受 fitToScreen 的工作区比例上限约束。日常使用半身取景。
  const sizeKey = LAUNCHER_SIZES[opts.size] ? opts.size : launcherCfg.size;
  const size = LAUNCHER_SIZES[sizeKey] || LAUNCHER_SIZES[DEFAULT_LAUNCHER_SIZE];
  const { w: width, h: height } = fitToScreen(size[0], size[1], workArea);
  // 多实例错位：多个角色同时跑时别完全叠在一起（娅娅原位，其余按角色序往左上错开）
  const petShift = Object.keys(PETS).indexOf(PET_ID) * 44;
  const corner = cornerBounds(workArea, width, height);
  corner.x -= petShift;
  corner.y -= Math.round(petShift / 2);
  const start = clampBoundsToArea(workArea, corner);

  win = new BrowserWindow({
    width,
    height,
    minWidth: Math.min(200, width),
    minHeight: Math.min(260, height),
    x: start.x,
    y: start.y,    // 右下角：右 20px、底 10px，全身都在工作区内
    transparent: true,
    backgroundColor: '#00000000',
    frame: false,
    resizable: true,
    movable: true,
    hasShadow: false,
    skipTaskbar: true,
    fullscreenable: false,
    maximizable: false,       // Win+↑ / 双击标题栏不允许把桌宠最大化
    alwaysOnTop,
    show: false,
    title: PET.name,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  win.setAlwaysOnTop(alwaysOnTop, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setIgnoreMouseEvents(true, { forward: true });
  petSize = { width, height };
  lockVisualZoom(win.webContents);
  interactive = false;
  anchorY = win.getPosition()[1];

  win.once('ready-to-show', () => {
    win.showInactive();
    if (DEV) win.webContents.openDevTools({ mode: 'detach' });
  });

  // 系统/用户改尺寸的兜底：先拦超过上限的拖拽，再在 resize 后异步夹一次
  // （Aero Snap / 跨屏 DPI 变化不一定走 will-resize）。
  win.on('will-resize', (event, newBounds) => {
    if (!newBounds) return;
    const fitted = fitToScreen(newBounds.width, newBounds.height, workAreaForBounds(newBounds));
    if (fitted.w !== newBounds.width || fitted.h !== newBounds.height) {
      event.preventDefault();
    } else {
      petSize = { width: newBounds.width, height: newBounds.height };
    }
  });
  win.on('resize', schedulePetBoundsGuard);
  win.on('move', schedulePetBoundsGuard);
  win.on('maximize', () => { try { win.unmaximize(); } catch { /* 忽略 */ } schedulePetBoundsGuard(); });
  win.on('enter-full-screen', () => { try { win.setFullScreen(false); } catch { /* 忽略 */ } schedulePetBoundsGuard(); });

  win.loadURL(`${SCHEME}://app/index.html${opts.query ? '?' + opts.query : ''}`);
  win.webContents.on('did-start-navigation', (_event, _url, _inPlace, isMainFrame) => { if (isMainFrame) { modelState = 'loading'; stateSyncHitRect = null; hitRect = null; sizeAnchor = null; rendererCaptureLock = false; lastCursorInWin = null; } });
  win.on('blur', () => { rendererCaptureLock = false; });
  win.on('closed', () => { win = null; stateSyncHitRect = null; rendererCaptureLock = false; lastCursorInWin = null; });
}

function containsRect(rect, x, y) {
  return !!rect && x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
}

let sizeAnchor = null;
let rendererCaptureLock = false;
let lastCursorInWin = null;
function applyHitTest() {
  if (!win || win.isDestroyed?.() || dragging) return;
  if (sizeAnchor || rendererCaptureLock) {
    if (interactive !== true) {
      interactive = true;
      win.setIgnoreMouseEvents(false);
    }
    return;
  }
  const cursor = screen.getCursorScreenPoint();
  const bounds = win.getBounds();
  const lx = Math.round(cursor.x - bounds.x);
  const ly = Math.round(cursor.y - bounds.y);
  const inWindow = lx >= 0 && ly >= 0 && lx < bounds.width && ly < bounds.height;
  if (!inWindow) {
    if (lastCursorInWin !== null) {
      lastCursorInWin = null;
      win.webContents.send('pet:cursor', null);
    }
    if (interactive !== false) {
      interactive = false;
      win.setIgnoreMouseEvents(true, { forward: true });
    }
    return;
  }
  if (!lastCursorInWin || lastCursorInWin.x !== lx || lastCursorInWin.y !== ly) {
    lastCursorInWin = { x: lx, y: ly };
    win.webContents.send('pet:cursor', lastCursorInWin);
  }
  if (containsRect(stateSyncHitRect, lx, ly) && interactive !== true) {
    interactive = true;
    win.setIgnoreMouseEvents(false);
  }
}

function buildTrayIcon() {
  const iconPath = path.join(ROOT, 'assets', 'tray.png');
  if (fs.existsSync(iconPath)) {
    const img = nativeImage.createFromPath(iconPath);
    if (!img.isEmpty()) return img.resize({ width: 16, height: 16 });
  }
  return nativeImage.createEmpty();
}

function modelMenu() {
  return { label: '切换模型（外观）', submenu: Object.values(PETS).map(role => ({
    label: role.name,
    submenu: role.forms.map(key => ({
      label: FORM_LABELS[key], type: 'radio', checked: currentForm === key,
      click: () => win?.webContents.send('pet:command', 'model:' + key),
    })),
  })) };
}
function refreshTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    { label: (win && win.isVisible() ? '藏起来' : '出来吧') + hotkeyMenuSuffix(), click: toggleVisible },
    { label: '置顶', type: 'checkbox', checked: alwaysOnTop, click: (item) => setAlwaysOnTop(item.checked) },
    { type: 'separator' },
    ...faceMenu(),
    ...timerMenu(),
    { label: '恢复默认大小', click: resetSize },
    { label: '回到右下角', click: moveToCorner },
    modelMenu(),
    roleVoiceItem(),
    { label: '锁定位置（防误拖）', type: 'checkbox', checked: posLocked, click: () => { if (win) win.webContents.send('pet:command', 'lock:toggle'); } },
    { type: 'separator' },
    { label: '桌宠总管理器…', click: () => launchInstance(app, ['--pet-manager']).catch(() => {}) },
    { label: '桌宠设置…', click: showLauncher },
    { type: 'separator' },
    {
      label: '开机自动出现',
      type: 'checkbox',
      checked: (() => {
        const opts = loginItemOptions();
        return Boolean(app.getLoginItemSettings({ path: opts.path, args: opts.args }).openAtLogin);
      })(),
      click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked, ...loginItemOptions() }),
    },
    { type: 'separator' },
    { label: '退出', click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip(PET.name);
}

function toggleVisible() {
  if (!win) return;
  if (win.isVisible()) {
    win.hide();
    maybeShowHideHint();
  } else {
    win.showInactive();
  }
  refreshTrayMenu();
}

// 藏起来之后"找不着"的兜底（2026-10-25）：Win11 默认把托盘图标收进溢出区，
// 第一次藏起来时用系统通知把三条恢复路径都告诉她。
function maybeShowHideHint() {
  if (launcherCfg.hideHintShown) return;
  launcherCfg = { ...launcherCfg, hideHintShown: true };
  writeLauncherCfg(launcherCfg);
  try {
    if (Notification.isSupported()) {
      const hotkeyTip = hotkeyRegistered ? `按 ${ROLE_HOTKEY}，` : '';
      new Notification({
        title: PET.name + '藏起来了',
        body: `叫她出来：${hotkeyTip}再双击一次启动程序，或点任务栏托盘（可能收在 ^ 溢出区）。`,
      }).show();
    }
  } catch { /* 通知发不出就算了，还有热键和再启动两条路 */ }
}

function setAlwaysOnTop(value) {
  alwaysOnTop = value;
  if (win) win.setAlwaysOnTop(value, 'screen-saver');
  refreshTrayMenu();
}

function scaleWindow(factor) {
  if (!win) return;
  const b = win.getBounds();
  const area = workAreaForBounds(b);
  let w = Math.round(b.width * factor);
  let h = Math.round(b.height * factor);
  w = Math.max(200, Math.min(2400, w));
  // 坐姿的头顶留白（sitTallExtra）不跟着一起缩放：先按"减掉补偿的原高"缩放，
  // 再按新宽度重算留白 —— 否则坐着反复缩放会把留白越缩越小 / 越放越大（头顶被切或空一大块）。
  // 2026-11-16 修正：留白基准固定为标准档宽 660。原来拿 baseWidth() 当分母，pocket 档
  // 下 109px 会被算成 200px，坐着点几次"大一点"就越垫越高。
  let bodyH = null;
  if (sitTallExtra > 0) {
    const baseH = Math.max(1, b.height - sitTallExtra);
    bodyH = Math.round(baseH * factor);
    sitTallExtra = Math.max(0, Math.round((w / 660) * 200));
    h = bodyH + sitTallExtra;
  }
  h = Math.max(260, Math.min(3200, h));
  ({ w, h } = fitToScreen(w, h, area));   // 工作区比例上限：点多少次"大一点"都不会占满屏
  if (bodyH !== null) {
    // 上限可能把高度压回去：留白按最终高度收敛，避免下次缩放继续虚高
    const wanted = Math.max(0, Math.round((w / 660) * 200));
    sitTallExtra = Math.max(0, Math.min(wanted, h - Math.min(bodyH, h)));
  }
  setPetBounds(clampBoundsToArea(area, {
    x: Math.round(b.x + (b.width - w) / 2),
    y: Math.round(b.y + (b.height - h)),   // 底边（脚底）保持不动
    width: w,
    height: h,
  }));
  anchorY = win.getPosition()[1] - poseWindowDy;
}

// 恢复当前档位的默认大小，贴右下角（2026-10-11 用户点单；2026-11-15 改为按所选档位，
// 原来硬编码 660×860，选 pocket/mini 档时"恢复默认"会把她放大回标准档）
function resetSize() {
  if (!win) return;
  const area = workAreaForBounds(win.getBounds());
  const base = LAUNCHER_SIZES[launcherCfg.size] || LAUNCHER_SIZES[DEFAULT_LAUNCHER_SIZE];
  // 坐着的时候保留头顶留白（和 setSitTall 约定一致：按标准档宽 660 折算）
  const extra = sitTallExtra > 0 ? Math.round((base[0] / 660) * 200) : 0;
  const { w: bw, h: bh } = fitToScreen(base[0], base[1] + extra, area);
  setPetBounds(cornerBounds(area, bw, bh));
  sitTallExtra = Math.max(0, Math.min(extra, bh - base[1]));
  anchorY = win.getPosition()[1] - poseWindowDy;
}

// 「看看屏幕」时：缩小到 70%（只缩不放）并挪去右下角，别挡你看（2026-10-11 用户点单）
function peekCorner() {
  if (!win) return;
  const b = win.getBounds();
  const area = workAreaForBounds(b);
  const targetW = Math.round(baseWidth() * 0.7);
  let w = b.width;
  let h = b.height;
  let bodyH = null;
  if (w > targetW) {
    const k = targetW / w;
    w = targetW;
    // 同样：缩放的是"原高"，头顶留白按标准档宽 660 重算
    const baseH = sitTallExtra > 0 ? Math.max(1, b.height - sitTallExtra) : b.height;
    bodyH = Math.round(baseH * k);
    if (sitTallExtra > 0) sitTallExtra = Math.max(0, Math.round((w / 660) * 200));
    h = bodyH + (sitTallExtra > 0 ? sitTallExtra : 0);
  }
  ({ w, h } = fitToScreen(w, h, area));   // 工作区比例上限（含未缩小但原本就超限的旧窗口）
  if (bodyH !== null) {
    sitTallExtra = Math.max(0, Math.min(sitTallExtra, h - Math.min(bodyH, h)));
  }
  setPetBounds(cornerBounds(area, w, h));
  anchorY = win.getPosition()[1] - poseWindowDy;
}

// 坐姿窗口加高（2026-10-11 用户点单：透明框拉高一点，给头顶留空间）——底边保持不动，往上长
let sitTallExtra = 0;
function setSitTall(on) {
  if (!win) return;
  const b = win.getBounds();
  const area = workAreaForBounds(b);
  if (on && !sitTallExtra) {
    const wanted = Math.round((baseWidth() / 660) * 200);
    const { h: cappedH } = fitToScreen(b.width, b.height + wanted, area);
    const add = Math.max(0, cappedH - b.height);   // 加高后也受工作区比例上限约束
    if (!add) return;                              // 已经到上限：不再往上长
    sitTallExtra = add;
    const target = clampBoundsToArea(area, {
      x: b.x,
      y: b.y - add,
      width: b.width,
      height: b.height + add,
    });
    setPetBounds(target);
    anchorY = target.y - poseWindowDy;
  } else if (!on && sitTallExtra) {
    const d = sitTallExtra;
    sitTallExtra = 0;
    const target = clampBoundsToArea(area, {
      x: b.x,
      y: b.y + d,
      width: b.width,
      height: Math.max(260, b.height - d),
    });
    setPetBounds(target);
    anchorY = target.y - poseWindowDy;
  }
}
ipcMain.on('pet:sit-tall', (_e, on) => setSitTall(!!on));

// 以按下时的底边中心为缩放锚点，靠近屏幕边缘时再夹回工作区。
function currentSizeRange() {
  const b = win.getBounds();
  const area = workAreaForBounds(b);
  const ratio = baseHeight() / baseWidth() + (sitTallExtra > 0 ? 200 / 660 : 0);
  const max = Math.max(1, Math.floor(Math.min(area.width * MAX_WORKAREA_WIDTH_RATIO, area.height * MAX_WORKAREA_HEIGHT_RATIO / ratio)));
  const min = Math.min(max, Math.max(200, Math.ceil(260 / ratio)));
  return { min, max, value: Math.min(max, Math.max(min, b.width)), ratio };
}
ipcMain.handle('pet:size-range', (event) => event.sender === win?.webContents ? currentSizeRange() : null);
ipcMain.on('pet:sizing', (event, active) => {
  if (event.sender !== win?.webContents) return;
  if (active === true) {
    if (sizeAnchor) return;
    if (walkTimer) clearInterval(walkTimer);
    walkTimer = null;
    dragging = false;
    const b = win.getBounds();
    sizeAnchor = { centerX: b.x + b.width / 2, bottom: b.y + b.height, area: workAreaForBounds(b) };
    interactive = true;
    win.setIgnoreMouseEvents(false);
  } else {
    sizeAnchor = null;
    lastCursorInWin = null;
  }
});
ipcMain.on('pet:size-width', (event, value) => {
  if (event.sender !== win?.webContents || !Number.isFinite(value)) return;
  const { min, max, ratio } = currentSizeRange();
  const width = Math.max(min, Math.min(max, Math.round(value)));
  const height = Math.round(width * ratio);
  const b = win.getBounds();
  if (sitTallExtra > 0) sitTallExtra = height - Math.round(width * baseHeight() / baseWidth());
  const anchor = sizeAnchor || { centerX: b.x + b.width / 2, bottom: b.y + b.height, area: workAreaForBounds(b) };
  setPetBounds(clampBoundsToArea(anchor.area, {
    x: Math.round(anchor.centerX - width / 2), y: anchor.bottom - height, width, height,
  }));
  anchorY = win.getPosition()[1] - poseWindowDy;
});

ipcMain.on('pet:scale', (_e, factor) => {
  const f = Number(factor);
  if (Number.isFinite(f) && f >= 0.5 && f <= 2) scaleWindow(f);
});
ipcMain.on('pet:peek', () => peekCorner());
// 陪看两档（2026-10-11 用户点单：话痨 / 安静）——走控制台接口给陪看换参数（她那边零改动）
const WATCH_PRESETS = {
  quiet: { minGapMs: 25000, maxGapMs: 45000, changeThreshold: 8, sameWindowCooldownMs: 420000, speakMinGapMs: 240000, quietAfterOwnerMs: 120000, maxInjectsPerHour: 6 },
  chatty: { minGapMs: 5000, maxGapMs: 9000, changeThreshold: 1.5, sameWindowCooldownMs: 30000, speakMinGapMs: 20000, quietAfterOwnerMs: 5000, maxInjectsPerHour: 60 },
};
ipcMain.on('pet:watch-preset', async (_e, mode) => {
  if (currentBackend === 'unified') return;
  if (currentBackend === 'standalone' || STANDALONE.enabled) {
    // 无bot·本地陪看：起停/换档都在本地（截屏 + 你的视觉模型）
    if (mode === 'quiet' || mode === 'chatty') startLocalWatch(mode);
    else stopLocalWatch();
    return;
  }
  const preset = WATCH_PRESETS[mode === 'chatty' ? 'chatty' : 'quiet'];
  if (!(await ensureTunnel())) return;
  try {
    await bridgePost('/api/socialV2/screen-permission', { watch: true, minutes: 30, ...preset });
  } catch { /* 换档失败就沿用默认档 */ }
});
ipcMain.on('pet:ui-state', (_e, st) => {
  if (!st) return;
  let dirtyTray = false;
  if (typeof st.locked === 'boolean') posLocked = st.locked;
  if (st.voiceMode === 'hold' || st.voiceMode === 'hands') voiceMode = st.voiceMode;
  if (typeof st.cheekMode === 'string' && st.cheekMode !== cheekMode) {
    cheekMode = st.cheekMode;
    dirtyTray = true;
  }
  if (typeof st.cheekMuted === 'boolean' && st.cheekMuted !== cheekMuted) {
    cheekMuted = st.cheekMuted;
    dirtyTray = true;
  }
  if (typeof st.form === 'string' && FORM_KEYS_ALL.includes(st.form) && st.form !== currentForm) {
    currentForm = st.form;
    publishRoleVoice();
    launcherCfg.form = currentForm;
    writeLauncherCfg(launcherCfg);
    dirtyTray = true;
  }
  const nextCheekSupported = typeof st.cheekSupported === 'boolean'
    ? st.cheekSupported
    : CHEEK_SUPPORTED_FORMS.has(currentForm);
  if (nextCheekSupported !== cheekSupported) {
    cheekSupported = nextCheekSupported;
    if (!cheekSupported) cheekMode = 'off';
    dirtyTray = true;
  }
  if (typeof st.freeRoam === 'boolean') freeRoam = st.freeRoam;
  if (typeof st.timerPhase === 'string' && st.timerPhase !== timerPhase) {
    timerPhase = st.timerPhase;
    dirtyTray = true;
  }
  if (typeof st.timerPaused === 'boolean' && st.timerPaused !== timerPaused) {
    timerPaused = st.timerPaused;
    dirtyTray = true;
  }
  if (typeof st.timerRemainingText === 'string') {
    timerRemainingText = st.timerRemainingText;
  }
  if (typeof st.careIntervalMin === 'number' && st.careIntervalMin !== careIntervalMin) {
    careIntervalMin = st.careIntervalMin;
    dirtyTray = true;
  }
  if (dirtyTray) refreshTrayMenu();   // 换装与脸颊互动/提醒单选勾选同步
});

function moveToCorner() {
  if (!win) return;
  const b = win.getBounds();
  const area = workAreaForBounds(b);
  // 2026-11-16：原实现把窗口再往下推 120px；改成真正的右下角落点（全身都在工作区内）。
  // 旧窗口若因为旧版本/外部改尺寸超出上限，这里也顺手压回比例内。
  const { w, h } = fitToScreen(b.width, b.height, area);
  setPetBounds(cornerBounds(area, w, h));
  anchorY = win.getPosition()[1] - poseWindowDy;
}

function createTray() {
  tray = new Tray(buildTrayIcon());
  refreshTrayMenu();
  tray.on('click', toggleVisible);
}

function listMotions() {
  try {
    return fs.readdirSync(path.join(ROOT, 'motions'))
      .filter((f) => f.toLowerCase().endsWith('.vmd'))
      .sort();
  } catch {
    return [];
  }
}

// 投喂：把光标位置换算成窗口内坐标，交给渲染层做"食物飞过去"的动画
function feedHer(kind) {
  if (!win) return;
  const c = screen.getCursorScreenPoint();
  const b = win.getBounds();
  win.webContents.send('pet:feed', {
    kind,
    x: Math.round(c.x - b.x),
    y: Math.round(c.y - b.y),
  });
}

ipcMain.on('pet:hit-rect', (_e, rect) => { hitRect = rect; });
ipcMain.on('pet:set-interactive', (_e, payload) => {
  const value = typeof payload === 'object' && payload !== null ? !!payload.interactive : !!payload;
  if (typeof payload === 'object' && payload !== null && typeof payload.lock === 'boolean') {
    rendererCaptureLock = payload.lock;
  }
  if (dragging || sizeAnchor) return;
  if (interactive === value) return;
  interactive = value;
  if (win && !win.isDestroyed?.()) {
    if (value) win.setIgnoreMouseEvents(false);
    else win.setIgnoreMouseEvents(true, { forward: true });
  }
});
ipcMain.on('pet:context-menu', () => {
  if (!win) return;
  Menu.buildFromTemplate([
    ...faceMenu(),
    modelMenu(),
    { label: '跟她说句话…', click: () => { if (win) { win.focus(); win.webContents.send('pet:command', 'chat'); } } },
    {
      label: '语音模式',
      submenu: [
        { label: '按住说话（默认）', type: 'radio', checked: voiceMode === 'hold', click: () => { if (win) win.webContents.send('pet:command', 'voice:mode:hold'); } },
        { label: '免提对话（点🎤开关，直接说）', type: 'radio', checked: voiceMode === 'hands', click: () => { if (win) win.webContents.send('pet:command', 'voice:mode:hands'); } },
      ],
    },
    // 2026-10-11 用户点单：看屏幕接入（复用 pet-chat：桥接会现拍全分辨率桌面挂给她）
    {
      label: '看屏幕',
      submenu: [
        { label: '看看屏幕', click: () => { if (win) win.webContents.send('pet:command', 'screen:look'); } },
        { label: '陪我看会儿·安静版（30 分钟）', click: () => { if (win) win.webContents.send('pet:command', 'screen:watch:quiet'); } },
        { label: '陪我看会儿·话痨版（30 分钟）', click: () => { if (win) win.webContents.send('pet:command', 'screen:watch:chatty'); } },
        { label: '别看了（停陪看）', click: () => { if (win) win.webContents.send('pet:command', 'screen:stop'); } },
        { type: 'separator' },
        { label: '允许她看 30 分钟', click: () => { if (win) win.webContents.send('pet:command', 'screen:allow30'); } },
      ],
    },
    // 2026-10-11 用户点单：投喂（食物从鼠标处飞到她嘴边 → 嚼一嚼 → 告诉她）
    {
      label: '投喂',
      submenu: [
        { label: '🍰 小蛋糕', click: () => feedHer('cake') },
        { label: '🍓 草莓', click: () => feedHer('strawberry') },
        { label: '🥣 温汤', click: () => feedHer('soup') },
        { type: 'separator' },
        { label: '随便来一口（随机）', click: () => feedHer('random') },
      ],
    },
    roleVoiceItem(),
    { label: '锁定位置（防误拖）', type: 'checkbox', checked: posLocked, click: () => { if (win) win.webContents.send('pet:command', 'lock:toggle'); } },
    { type: 'separator' },
    {
      label: '换个姿势',
      submenu: [
        { label: '站着', click: () => win.webContents.send('pet:command', 'pose:stand') },
        { label: '坐着', click: () => win.webContents.send('pet:command', 'pose:sit') },
        { label: '侧身倚靠', click: () => win.webContents.send('pet:command', 'pose:lie') },
        // 2026-10-10 用户点单：趴着 → 「困」（站着打瞌睡，没动静自动触发）；蹲着删除
        { label: '困', click: () => win.webContents.send('pet:command', 'pose:drowsy') },
        { label: '靠着', click: () => win.webContents.send('pet:command', 'pose:lean') },
      ],
    },
    {
      label: '动作',
      submenu: (() => {
        const items = [];
        try {
          const motions = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'procedural-motions.json'), 'utf8'));
          for (const motion of motions) items.push({ label: motion.label, click: () => win.webContents.send('pet:command', 'pmotion:' + motion.key) });
        } catch { /* 仍可显示 VMD 动作 */ }
        const files = listMotions();
        if (files.length) items.push({ label: '更多动作', submenu: files.map(file => ({
          label: file.replace(/\.vmd$/i, ''), click: () => win.webContents.send('pet:command', 'motion:' + file),
        })) });
        return items;
      })(),
    },
    {
      label: '自由活动',
      type: 'checkbox',
      checked: freeRoam,
      click: (item) => { if (win) win.webContents.send('pet:command', 'free:toggle'); freeRoam = item.checked; },
    },
    ...timerMenu(),
    { label: '桌宠设置…', click: showLauncher },
    {
      label: '衣服头发飘动',
      submenu: [
        { label: '裙摆 + 头发（推荐）', click: () => win.webContents.send('pet:command', 'phys:safe') },
        { label: '只裙摆（头发就不飘了）', click: () => win.webContents.send('pet:command', 'phys:skirt') },
        { label: '全部都飘（容易穿模）', click: () => win.webContents.send('pet:command', 'phys:full') },
        { label: '关掉', click: () => win.webContents.send('pet:command', 'phys:off') },
        { type: 'separator' },
        { label: '飘动力度：轻（35%）', click: () => win.webContents.send('pet:command', 'phys:blend0.35') },
        { label: '飘动力度：中（55%）', click: () => win.webContents.send('pet:command', 'phys:blend0.55') },
        { label: '飘动力度：足（80%）', click: () => win.webContents.send('pet:command', 'phys:blend0.8') },
      ],
    },
    { type: 'separator' },
    { label: '藏起来' + hotkeyMenuSuffix(), click: toggleVisible },
    { label: '退出', click: () => app.quit() },
  ]).popup({ window: win });
});

ipcMain.handle('pet:standalone-get', () => ({ ...STANDALONE }));
ipcMain.handle('pet:standalone-save', (_e, cfg) => {
  try {
    const vin = (cfg?.voice && typeof cfg.voice === 'object') ? cfg.voice : {};
    const s = (x, n) => String(x || '').trim().slice(0, n);
    const voice = {
      engine: ['sapi', 'sovits', 'fish', 'openai', 'volcano', 'volcano3', 'minimax'].includes(s(vin.engine, 20)) ? s(vin.engine, 20) : 'sapi',
      sapiVoice: s(vin.sapiVoice, 120) || STANDALONE_VOICE_DEFAULTS.sapiVoice,
      sovitsUrl: s(vin.sovitsUrl, 300) || STANDALONE_VOICE_DEFAULTS.sovitsUrl,
      sovitsRef: s(vin.sovitsRef, 500),
      sovitsPrompt: s(vin.sovitsPrompt, 500),
      sovitsPromptLang: s(vin.sovitsPromptLang, 10) || 'zh',
      sovitsLang: s(vin.sovitsLang, 10) || 'auto',
      sovitsGptWeights: s(vin.sovitsGptWeights, 500),
      sovitsSovitsWeights: s(vin.sovitsSovitsWeights, 500),
      sovitsSpeed: Math.min(3, Math.max(0.3, Number(vin.sovitsSpeed) || 1)),
      fishUrl: s(vin.fishUrl, 300) || STANDALONE_VOICE_DEFAULTS.fishUrl,
      fishKey: s(vin.fishKey, 300),
      fishRefId: s(vin.fishRefId, 300),
      fishModel: s(vin.fishModel, 60) || 's1',
      oaiUrl: s(vin.oaiUrl, 300) || STANDALONE_VOICE_DEFAULTS.oaiUrl,
      oaiKey: s(vin.oaiKey, 300),
      oaiModel: s(vin.oaiModel, 200),
      oaiVoice: s(vin.oaiVoice, 200) || 'alloy',
      volcanoUrl: s(vin.volcanoUrl, 300) || STANDALONE_VOICE_DEFAULTS.volcanoUrl,
      volcanoAppId: s(vin.volcanoAppId, 80),
      volcanoToken: s(vin.volcanoToken, 300),
      volcanoCluster: s(vin.volcanoCluster, 60) || 'volcano_icl',
      volcanoVoiceId: s(vin.volcanoVoiceId, 120),
      volcanoSpeed: Math.min(3, Math.max(0.2, Number(vin.volcanoSpeed) || 1)),
      volcano3Url: s(vin.volcano3Url, 300) || STANDALONE_VOICE_DEFAULTS.volcano3Url,
      volcano3ApiKey: s(vin.volcano3ApiKey, 300),
      volcano3AppId: s(vin.volcano3AppId, 80),
      volcano3AccessKey: s(vin.volcano3AccessKey, 300),
      volcano3Resource: s(vin.volcano3Resource, 60) || 'seed-icl-2.0',
      volcano3Speaker: s(vin.volcano3Speaker, 120),
      volcano3SpeechRate: Math.min(100, Math.max(-50, Number(vin.volcano3SpeechRate) || 0)),
      minimaxUrl: s(vin.minimaxUrl, 300) || STANDALONE_VOICE_DEFAULTS.minimaxUrl,
      minimaxKey: s(vin.minimaxKey, 300),
      minimaxVoiceId: s(vin.minimaxVoiceId, 120),
      minimaxModel: s(vin.minimaxModel, 80) || 'speech-2.8-hd',
      minimaxSpeed: Math.min(3, Math.max(0.2, Number(vin.minimaxSpeed) || 1)),
    };
    const enableStandalone = currentBackend === 'standalone';
    const next = {
      enabled: enableStandalone,
      baseUrl: String(cfg?.baseUrl || '').trim() || 'https://discovery-api.intern-ai.org.cn/v1',
      apiKey: String(cfg?.apiKey || '').trim(),
      model: String(cfg?.model || '').trim() || 'deepseek-v4-flash-0731',
      persona: String(cfg?.persona || '').trim(),
      ttsVoice: voice.sapiVoice,     // 老字段，保留同步
      voice,
      historyLimit: Math.min(200, Math.max(2, Number(cfg?.historyLimit) || 40)),
      maxTokens: Math.min(16384, Math.max(64, Number(cfg?.maxTokens) || 2048)),
      // 生成参数：空/非数 = null（不发送）；范围夹紧
      temperature: (() => { const n = Number(cfg?.temperature); return (cfg?.temperature === null || cfg?.temperature === undefined || cfg?.temperature === '' || !Number.isFinite(n)) ? null : Math.min(2, Math.max(0, n)); })(),
      topP: (() => { const n = Number(cfg?.topP); return (cfg?.topP === null || cfg?.topP === undefined || cfg?.topP === '' || !Number.isFinite(n)) ? null : Math.min(1, Math.max(0.01, n)); })(),
      timeoutSec: Math.min(300, Math.max(10, Number(cfg?.timeoutSec) || 120)),
    };
    const cur = loadLocalConfig();
    if (enableStandalone) {
      cur.backend = cur.backend || 'standalone';
      localCfg.backend = cur.backend;
    }
    cur.standalone = next;
    fs.writeFileSync(localCfgPath(), JSON.stringify(cur, null, 2) + '\n');
    Object.assign(STANDALONE, next);
    localCfg.standalone = next;
    try { refreshTrayMenu(); } catch { /* 忽略 */ }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
});
ipcMain.on('pet:drag-start', () => {
  if (!win) return;
  dragging = true;
  dragOrigin = { cursor: screen.getCursorScreenPoint(), window: win.getPosition() };
  const p = win.getPosition();
  dragOrigin.window = { x: p[0], y: p[1] };
});
ipcMain.on('pet:drag-end', () => {
  dragging = false;
  lastCursorInWin = null;
  if (win) anchorY = win.getPosition()[1] - poseWindowDy;   // 拖动后重新记锚点
});
// 坐/趴/蹲 时把窗口整体下移（下半身落到任务栏下面），坐标以"站姿锚点"为基准
ipcMain.on('pet:window-offset', (_e, dy) => {
  if (!win || dragging) return;
  const offset = Number(dy) || 0;
  if (Math.abs(offset - poseWindowDy) < 2) return;
  poseWindowDy = offset;
  const p = win.getPosition();
  const ny = Math.round(anchorY + offset);
  if (Number.isFinite(ny) && Math.abs(ny) <= 0x7fffffff && Number.isFinite(p[0])) {
    try { movePetWindow(p[0], ny); } catch { /* 忽略这一帧 */ }
  }
});

// ── 屏幕信息 / 走位 ────────────────────────────────────────────────
let walkTimer = null;

ipcMain.handle('pet:cursor-point', () => screen.getCursorScreenPoint());
ipcMain.handle('pet:get-screen', () => {
  const d = win ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay();
  return { workArea: d.workArea, bounds: win ? win.getBounds() : null, walking: !!walkTimer };
});

// ── 环境：鼠标 + 前台窗口（她"看见"你在忙什么就看这个）────────────────
let fgCache = { at: 0, value: null };

function readForeground() {
  return new Promise((resolve) => {
    const exe = path.join(ROOT, 'tools', 'foreground.exe');
    if (!fs.existsSync(exe)) return resolve(null);
    const p = spawn(exe, [], { windowsHide: true });
    let out = '';
    let done = false;
    // ⚠️ 超时必杀（2026-10-11）：这个子进程在"没有控制台窗口"的情况下会用 Console API 卡住，
    //    老代码没有超时 ⇒ 每次轮询（约 9 秒一次）漏一个僵尸进程，几分钟就攒十几个。
    //    现在 4 秒还没退出就杀掉，宁可这一轮拿不到前台信息。
    const finish = (v) => { if (!done) { done = true; clearTimeout(killTimer); resolve(v); } };
    const killTimer = setTimeout(() => { try { p.kill(); } catch { /* 忽略 */ } finish(null); }, 4000);
    p.stdout.on('data', (d) => { out += d.toString('utf8'); });
    p.on('error', () => finish(null));
    p.on('exit', () => {
      try { finish(JSON.parse(out.trim())); } catch { finish(null); }
    });
  });
}

ipcMain.handle('pet:env', async () => {
  const d = win ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay();
  const mouse = screen.getCursorScreenPoint();
  if (Date.now() - fgCache.at > 15000) {
    fgCache = { at: Date.now(), value: await readForeground() };
  }
  return {
    mouse,
    workArea: d.workArea,
    bounds: win ? win.getBounds() : null,
    fg: fgCache.value,
    walking: !!walkTimer,
    // 调试/自检：全局热键是否注册成功（按角色独立热键 藏/显）
    hotkey: (() => { try { return Boolean(ROLE_HOTKEY) && globalShortcut.isRegistered(ROLE_HOTKEY); } catch { return false; } })(),
    hotkeyAccelerator: ROLE_HOTKEY,
    hotkeyRegistered,
  };
});

ipcMain.on('pet:walk-to', (_e, payload) => {
  if (!win || sizeAnchor) return;
  // 坐标保险丝（2026-10-11）：NaN / ±Infinity / 超出 int32 的值一律不放行。
  // 之前只挡了 NaN（`|| 0`）；一旦野值进来，setPosition 会抛
  // "conversion failure …" 把主进程打断弹框（桌宠看起来就"卡死"）。
  const finInt = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && Math.abs(n) <= 0x7fffffff ? Math.round(n) : null;
  };
  const to = { x: finInt(payload?.x), y: finInt(payload?.y) };
  if (to.x === null || to.y === null) return;   // 坏坐标：这趟就不走
  const duration = Math.max(150, Number(payload?.durationMs) || 900);
  const from = win.getBounds();
  const t0 = Date.now();
  if (walkTimer) clearInterval(walkTimer);
  walkTimer = setInterval(() => {
    if (!win) { clearInterval(walkTimer); walkTimer = null; return; }
    const t = Math.min(1, (Date.now() - t0) / duration);
    const nx = Math.round(from.x + (to.x - from.x) * t);
    const ny = Math.round(from.y + (to.y - from.y) * t);
    if (!Number.isFinite(nx) || !Number.isFinite(ny) || Math.abs(nx) > 0x7fffffff || Math.abs(ny) > 0x7fffffff) {
      clearInterval(walkTimer); walkTimer = null;   // 帧内算坏：停下，不喂给 setPosition
      return;
    }
    try { movePetWindow(nx, ny); } catch { clearInterval(walkTimer); walkTimer = null; }
    if (t >= 1) {
      clearInterval(walkTimer);
      walkTimer = null;
      anchorY = win.getPosition()[1];
    }
  }, 16);
});

ipcMain.on('pet:walk-stop', () => {
  if (walkTimer) { clearInterval(walkTimer); walkTimer = null; }
  if (win) anchorY = win.getPosition()[1];
});

ipcMain.on('pet:quit', () => app.quit());
// 鼠标/键盘"没动静"的秒数（整个系统，Windows 走 GetLastInputInfo）：
// 渲染层每秒问一次，用来看她要不要开始打瞌睡（见 app/main.js 的 tickDrowsy）
ipcMain.handle('pet:idle', () => {
  try { return powerMonitor.getSystemIdleTime(); } catch { return null; }
});
ipcMain.handle('pet:info', () => ({
  bounds: win ? win.getBounds() : null,
  interactive,
  alwaysOnTop,
  dev: DEV,
}));

// 跟她说话：走桥接的 pet-chat（QQ 私聊同一条对话）或独立 AI 流式/看图
ipcMain.handle('pet:say', async (e, rawPayload) => {
  const norm = normalizeChatInput(rawPayload);
  if (currentBackend === 'unified') {
    if (norm.images.length > 0) {
      return {
        mode: 'unified',
        ok: false,
        kind: 'unsupported_attachment',
        error: '当前陪伴设备模式暂仅支持文字，发图请切换到独立 AI 模式。',
        pending: false,
      };
    }
    // 统一聊天只走陪伴设备 v3（QQ 同一条逻辑会话）；未配对时明确提示去配对。
    if (companionV3?.client?.getState?.().hasCredential) {
      try {
        const result = await companionV3.client.send(norm.text);
        return unifiedShapeForV3(result);
      } catch (err) {
        return { mode: 'unified', ok: false, error: String(err?.message || err), pending: false };
      }
    }
    return unifiedShapeForV3({ kind: 'disabled' });
  }
  const msg = norm.text;
  if (!msg && !norm.images.length) return { ok: false, error: '空消息' };
  if (currentBackend === 'standalone' || STANDALONE.enabled) return standaloneReply(norm, { streamId: norm.streamId, sender: e.sender });
  if (norm.images.length > 0) {
    return { ok: false, error: '当前桥接模式暂不支持直接发图，请切换到独立 AI 模式或用「看屏幕」。' };
  }
  if (!(await ensureTunnel())) return { ok: false, error: '连不上她（SSH 隧道没通）' };
  try {
    const data = await bridgePost('/api/socialV2/pet-chat', { key: CHAT_KEY, text: msg });
    return data;
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
});

ipcMain.handle('pet:say-abort', (_e, streamId) => {
  if (activeStandaloneStream && (!streamId || activeStandaloneStream.streamId === streamId)) {
    activeStandaloneStream.userCancelled = true;
    try { activeStandaloneStream.ctl.abort(); } catch { /* 忽略 */ }
    return { ok: true };
  }
  return { ok: false };
});

ipcMain.handle('pet:clear-history', () => {
  STANDALONE_HISTORY.length = 0;
  return { ok: true };
});

// 拉她在 QQ 私聊里的最新消息（她主动找你时就从这里冒泡）
ipcMain.handle('pet:recent', async () => {
  if (currentBackend === 'unified') return {ok:true,mode:'unified',messages:[],eventsAvailable:false};
  if (currentBackend === 'standalone' || STANDALONE.enabled) {
    // 她主动说的话（本地陪看的点评）：renderer 每 4 秒轮询，取走并冒泡
    const out = STANDALONE_INBOX.splice(0, 20).map((m) => ({ ts: m.ts, text: m.text, self: true }));
    return { ok: true, messages: out };
  }
  if (!(await ensureTunnel())) return { ok: false, error: '隧道没通' };
  try {
    return await bridgeGet(`/api/socialV2/recent?key=${encodeURIComponent(CHAT_KEY)}&limit=20`);
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
});

ipcMain.handle('pet:bridge-status', async () => {
  if (currentBackend === 'unified') {
    // v3 已配对 → 报 v3 状态；未配对时报未连接，让启动器去引导配对
    const v3 = companionV3?.client?.getState?.();
    if (v3 && v3.hasCredential) return { ok: true, mode: 'companion-v3', state: v3, textOnly: true };
    return { ok: false, mode: 'unified' };
  }
  if (currentBackend === 'standalone' || STANDALONE.enabled) return { ok: true, mode: 'standalone' };
  const ready = await ensureTunnel();
  if (!ready) return { ok: false };
  try {
    const st = await bridgeGet('/api/status');
    return { ok: true, mode: st.mode, role: st.role, dshReady: st.dshReady };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
});

// 她的声音：让桥接用她自己的音色合成，再取回本机播放
const VOICE_DIR = path.join(ROOT, 'voice');
function pruneVoiceDir(keep = 40) {
  try {
    const files = fs.readdirSync(VOICE_DIR)
      .filter((f) => f.endsWith('.mp3') || f.endsWith('.wav'))
      .map((f) => ({ f, t: fs.statSync(path.join(VOICE_DIR, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    for (const { f } of files.slice(keep)) fs.unlinkSync(path.join(VOICE_DIR, f));
  } catch { /* 目录不存在就算了 */ }
}

function copyFromHost(remote, local) {
  return new Promise((resolve, reject) => {
    const p = spawn('scp', ['-q', '-o', 'BatchMode=yes', `${SSH_HOST}:${remote}`, local], { windowsHide: true });
    let settled = false;
    // 同样要超时：scp 卡住时这个 Promise 永远不落地 ⇒ 那次"她说话"会一直转圈，
    // 后面排队的语音也全堵住（2026-10-11 统一给所有一次性子进程补超时）。
    const done = (fn, v) => { if (!settled) { settled = true; clearTimeout(killTimer); fn(v); } };
    const killTimer = setTimeout(() => { try { p.kill(); } catch { /* 忽略 */ } done(reject, new Error('取音频超时（scp 30 秒没回来）')); }, 30000);
    p.on('error', (e) => done(reject, e));
    p.on('exit', (code) => (code === 0 ? done(resolve, true) : done(reject, new Error('取音频失败（scp ' + code + '）'))));
  });
}

function synthSapi(text, outWav, voice) {
  return new Promise((resolve, reject) => {
    const script = [
      'Add-Type -AssemblyName System.Speech;',
      '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer;',
      'try { $s.SelectVoice($env:PET_VOICE) } catch {};',
      '$s.SetOutputToWaveFile($env:PET_OUT);',
      '$s.Speak($env:PET_TEXT);',
      '$s.Dispose();',
    ].join(' ');
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      env: { ...process.env, PET_TEXT: text, PET_OUT: outWav, PET_VOICE: voice || '' },
    });
    let settled = false;
    // ⚠️ 超时必须**在这里就 settle**，光 kill 是不够的（2026-10-15 修）：
    //    杀掉之后 `exit` 事件不一定来（进程树残留 / 权限不足都可能卡住），
    //    只 kill 不 reject ⇒ 这个 Promise 永远挂着 ⇒ 那一次「她说话」永远转圈。
    //    这个教训本文件在 copyFromHost（下面）里已经总结过一次，这里当时漏了。
    const killTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { p.kill(); } catch { /* 忽略 */ }
      reject(new Error('本地语音合成超时（30 秒没返回，已终止）'));
    }, 30000);
    p.on('error', (e) => { if (settled) return; settled = true; clearTimeout(killTimer); reject(e); });
    p.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      if (code === 0 && fs.existsSync(outWav)) resolve(outWav);
      else reject(new Error('本地语音合成失败（code=' + code + '）'));
    });
  });
}

// ── 复刻声线接口（GPT-SoVITS / Fish Audio / OpenAI 兼容语音）──────────────
// 目的：没有 bot 的朋友也能用"像娅娅的声音"——在复刻网站上传一段音频拿到音色，
// 或本机跑 GPT-SoVITS（和主机那边同款引擎），把地址/参数填进设置页即可。
let sovitsLoadedWeights = '';

async function synthVoiceApi(text) {
  const v = STANDALONE.voice || STANDALONE_VOICE_DEFAULTS;
  const engine = String(v.engine || 'sapi');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 150000);
  try {
    if (engine === 'sovits') {
      const base = String(v.sovitsUrl || '').trim().replace(/\/+$/, '');
      if (!base) throw new Error('还没填 GPT-SoVITS 服务地址');
      const q = (x) => encodeURIComponent(String(x));
      const wanted = `${v.sovitsGptWeights || ''}|${v.sovitsSovitsWeights || ''}`;
      if (wanted !== '|' && sovitsLoadedWeights !== wanted) {
        if (v.sovitsGptWeights) {
          const r = await fetch(`${base}/set_gpt_weights?weights_path=${q(v.sovitsGptWeights)}`, { signal: ctl.signal });
          if (!r.ok) throw new Error(`GPT-SoVITS 加载 GPT 权重失败 HTTP ${r.status}：${(await r.text().catch(() => '')).slice(0, 120)}`);
        }
        if (v.sovitsSovitsWeights) {
          const r = await fetch(`${base}/set_sovits_weights?weights_path=${q(v.sovitsSovitsWeights)}`, { signal: ctl.signal });
          if (!r.ok) throw new Error(`GPT-SoVITS 加载 SoVITS 权重失败 HTTP ${r.status}：${(await r.text().catch(() => '')).slice(0, 120)}`);
        }
        sovitsLoadedWeights = wanted;
      }
      // 和主机那边同一条规则：含假名按日语念（不少模型是日语素材训练的）
      const hasKana = /[\u3040-\u309F\u30A0-\u30FF]/.test(text);
      const lang = String(v.sovitsLang || 'auto') === 'auto' ? (hasKana ? 'ja' : 'zh') : String(v.sovitsLang);
      const res = await fetch(`${base}/tts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text,
          text_lang: lang,
          ref_audio_path: String(v.sovitsRef || ''),
          prompt_text: String(v.sovitsPrompt || ''),
          prompt_lang: String(v.sovitsPromptLang || 'zh'),
          text_split_method: 'cut5',
          speed_factor: Number(v.sovitsSpeed) || 1,
          media_type: 'wav',
          streaming_mode: false,
        }),
        signal: ctl.signal,
      });
      if (!res.ok) throw new Error(`GPT-SoVITS 合成失败 HTTP ${res.status}：${(await res.text().catch(() => '')).slice(0, 200)}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 2000) throw new Error(`GPT-SoVITS 返回音频过小（${buf.length} 字节），检查参考音频/文本/语言参数`);
      return { buf, ext: 'wav', engine: 'sovits' };
    }
    if (engine === 'fish') {
      const base = String(v.fishUrl || '').trim().replace(/\/+$/, '');
      if (!v.fishKey) throw new Error('还没填 Fish Audio 的 API Key');
      const res = await fetch(`${base}/v1/tts`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${String(v.fishKey).trim()}`,
          model: String(v.fishModel || 's1'),
        },
        body: JSON.stringify({
          text,
          format: 'mp3',
          mp3_bitrate: 128,
          chunk_length: 200,
          normalize: true,
          reference_id: String(v.fishRefId || '') || undefined,
        }),
        signal: ctl.signal,
      });
      if (!res.ok) throw new Error(`Fish Audio 合成失败 HTTP ${res.status}：${(await res.text().catch(() => '')).slice(0, 200)}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 1000) throw new Error(`Fish Audio 返回音频过小（${buf.length} 字节）`);
      return { buf, ext: 'mp3', engine: 'fish' };
    }
    if (engine === 'openai') {
      const base = String(v.oaiUrl || '').trim().replace(/\/+$/, '');
      if (!v.oaiKey) throw new Error('还没填语音接口的 API Key');
      const res = await fetch(`${base}/audio/speech`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${String(v.oaiKey).trim()}` },
        body: JSON.stringify({
          model: String(v.oaiModel || ''),
          input: text,
          voice: String(v.oaiVoice || 'alloy'),
          response_format: 'mp3',
        }),
        signal: ctl.signal,
      });
      if (!res.ok) throw new Error(`语音接口合成失败 HTTP ${res.status}：${(await res.text().catch(() => '')).slice(0, 200)}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 1000) throw new Error(`语音接口返回音频过小（${buf.length} 字节）`);
      return { buf, ext: 'mp3', engine: 'openai' };
    }
    if (engine === 'volcano') {
      // 火山引擎（豆包）语音合成 HTTP 接口：请求格式已对真实端点核过（假凭证返回 code 3001 属正常）
      const url = String(v.volcanoUrl || '').trim() || 'https://openspeech.bytedance.com/api/v1/tts';
      if (!v.volcanoAppId || !v.volcanoToken) throw new Error('还没填火山引擎的 AppID / Access Token（语音技术 → 应用管理里拿）');
      if (!v.volcanoVoiceId) throw new Error('还没填火山引擎的「声音 ID」');
      const token = String(v.volcanoToken).trim();
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer;${token}` },
        body: JSON.stringify({
          app: { appid: String(v.volcanoAppId).trim(), token, cluster: String(v.volcanoCluster || 'volcano_icl') },
          user: { uid: 'denia-desktop' },
          audio: { voice_type: String(v.volcanoVoiceId).trim(), encoding: 'mp3', speed_ratio: Number(v.volcanoSpeed) || 1 },
          request: { reqid: crypto.randomUUID(), text, operation: 'query' },
        }),
        signal: ctl.signal,
      });
      const j = await res.json().catch(() => null);
      if (!j || Number(j.code) !== 3000 || !j.data) {
        throw new Error(`火山引擎合成失败（code ${j?.code ?? res.status}）：${String(j?.message || '').slice(0, 200)}`);
      }
      const buf = Buffer.from(String(j.data), 'base64');
      if (buf.length < 1000) throw new Error(`火山引擎返回音频过小（${buf.length} 字节）`);
      return { buf, ext: 'mp3', engine: 'volcano' };
    }
    if (engine === 'volcano3') {
      // 火山引擎·新版控制台（豆包语音大模型 V3 单向流式 SSE）：X-Api-Key 直连；支持声音复刻 2.0
      const url = String(v.volcano3Url || '').trim() || 'https://openspeech.bytedance.com/api/v3/tts/unidirectional/sse';
      const headers = { 'content-type': 'application/json', 'X-Api-Request-Id': crypto.randomUUID() };
      if (v.volcano3ApiKey) {
        headers['X-Api-Key'] = String(v.volcano3ApiKey).trim();
      } else if (v.volcano3AppId && v.volcano3AccessKey) {
        headers['X-Api-App-Id'] = String(v.volcano3AppId).trim();
        headers['X-Api-Access-Key'] = String(v.volcano3AccessKey).trim();
      } else {
        throw new Error('还没填火山引擎的 API Key（新版控制台），或 AppID + Access Key（旧版控制台）');
      }
      headers['X-Api-Resource-Id'] = String(v.volcano3Resource || 'seed-icl-2.0').trim();
      if (!v.volcano3Speaker) throw new Error('还没填火山引擎的「音色 ID」（speaker）');
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          user: { uid: 'denia-desktop' },
          req_params: {
            text,
            speaker: String(v.volcano3Speaker).trim(),
            audio_params: { format: 'mp3', sample_rate: 24000, speech_rate: Number(v.volcano3SpeechRate) || 0 },
          },
        }),
        signal: ctl.signal,
      });
      if (!res.ok) {
        const t = await res.text().catch(() => '');
        throw new Error(`火山V3 HTTP ${res.status}：${String(t).slice(0, 200)}`);
      }
      // 解析 SSE：data: {"code":0,"data":"<base64 音频块>"}，拼接各块
      const reader = res.body.getReader();
      let sse = '';
      const chunks = [];
      let lastErr = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        sse += Buffer.from(value).toString('utf8');
        let idx;
        while ((idx = sse.indexOf('\n')) >= 0) {
          const line = sse.slice(0, idx).trim();
          sse = sse.slice(idx + 1);
          if (!line.startsWith('data:')) continue;
          try {
            const j = JSON.parse(line.slice(5).trim());
            if (Number(j?.code) === 0 && j?.data) chunks.push(Buffer.from(String(j.data), 'base64'));
            else if (j?.code && Number(j.code) !== 0 && Number(j.code) !== 20000000) lastErr = `code ${j.code}: ${j.message || ''}`;
          } catch { /* 非 JSON 行忽略 */ }
        }
      }
      const buf = Buffer.concat(chunks);
      if (buf.length < 1000) throw new Error(`火山V3 没拿到音频${lastErr ? '——' + lastErr : ''}`);
      return { buf, ext: 'mp3', engine: 'volcano3' };
    }
    if (engine === 'minimax') {
      // MiniMax（海螺）t2a_v2：Bearer 直连（无需 GroupId）；音频为 hex；错误走 200 + base_resp
      const url = String(v.minimaxUrl || '').trim() || 'https://api.minimax.cn/v1/t2a_v2';
      if (!v.minimaxKey) throw new Error('还没填 MiniMax 的 API Key');
      if (!v.minimaxVoiceId) throw new Error('还没填 MiniMax 的「音色 ID」（Voice ID）');
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${String(v.minimaxKey).trim()}` },
        body: JSON.stringify({
          model: String(v.minimaxModel || 'speech-2.8-hd'),
          text,
          stream: false,
          voice_setting: { voice_id: String(v.minimaxVoiceId).trim(), speed: Number(v.minimaxSpeed) || 1, vol: 1, pitch: 0 },
          audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 },
        }),
        signal: ctl.signal,
      });
      const j = await res.json().catch(() => null);
      const code = Number(j?.base_resp?.status_code);
      if (!j || (Number.isFinite(code) && code !== 0) || !j?.data?.audio) {
        throw new Error(`MiniMax 合成失败（${j?.base_resp?.status_code ?? res.status}）：${String(j?.base_resp?.status_msg || '').slice(0, 200)}`);
      }
      const buf = Buffer.from(String(j.data.audio), 'hex');
      if (buf.length < 1000) throw new Error(`MiniMax 返回音频过小（${buf.length} 字节）`);
      return { buf, ext: 'mp3', engine: 'minimax' };
    }
    throw new Error('未知语音引擎：' + engine);
  } catch (e) {
    const m = String(e?.message || e);
    if (/ECONNREFUSED|fetch failed|ECONNRESET|aborted|abort/i.test(m)) {
      throw new Error(`连不上语音服务（${engine}）：${m}——确认地址、Key 和服务的启动状态`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// 抽成函数：IPC 和"独立模式自检"共用同一条代码路径（和 petAsr 同理）
async function petVoice(text) {
  if (currentBackend === 'unified') return {ok:false,error:'统一聊天的语音将在媒体阶段接入。',kind:'unsupported'};
  const clean = String(text || '').trim();
  if (!clean) return { ok: false, error: '空文本' };
  if (currentBackend === 'standalone' || STANDALONE.enabled) {
    const engine = String(STANDALONE.voice?.engine || 'sapi');
    try {
      fs.mkdirSync(VOICE_DIR, { recursive: true });
      if (engine !== 'sapi') {
        const { buf, ext, engine: used } = await synthVoiceApi(clean.slice(0, 500));
        const name = `tts-api-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${ext}`;
        fs.writeFileSync(path.join(VOICE_DIR, name), buf);
        pruneVoiceDir();
        return { ok: true, url: `denia://voice/${encodeURIComponent(name)}`, engine: used, kb: Math.round(buf.length / 1024) };
      }
      const name = `tts-standalone-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.wav`;
      const dest = path.join(VOICE_DIR, name);
      await synthSapi(clean.slice(0, 500), dest, STANDALONE.voice?.sapiVoice || STANDALONE.ttsVoice);
      pruneVoiceDir();
      return { ok: true, url: `denia://voice/${encodeURIComponent(name)}`, engine: 'sapi' };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  }
  return petVoiceViaBridge(clean);
}

async function petVoiceViaBridge(clean) {
  if (!(await ensureTunnel())) return { ok: false, error: '隧道没通' };
  try {
    const r = await bridgePost('/api/socialV2/voice-preview', { text: clean }, 180000);
    if (!r?.ok || !r.file) return { ok: false, error: r?.error || '合成失败' };
    fs.mkdirSync(VOICE_DIR, { recursive: true });
    const name = path.basename(r.file);
    const dest = path.join(VOICE_DIR, name);
    await copyFromHost(r.file, dest);
    pruneVoiceDir();
    return { ok: true, url: `denia://voice/${encodeURIComponent(name)}`, ms: r.ms, kb: r.kb, label: r.label };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}
ipcMain.handle('pet:voice', (_e, text) => petVoice(text));

// ── 她的"耳朵"：本地 whisper.cpp 转写（2026-10-11 语音对讲）───────────
// 桌宠把录好的 16k 单声道 WAV 传过来；这里落盘 → whisper-cli 转写 → 读完就删。
// 路径支持"相对本目录"写法（朋友包把 whisper 装进 tools\whisper\ 就能直接用，不必改绝对路径）
function resolveLocalPath(p, fallback) {
  const s = String(p || '').trim();
  if (!s) return fallback;
  return path.isAbsolute(s) ? s : path.join(ROOT, s);
}
const WHISPER_EXE = resolveLocalPath(localCfg.whisperExe, 'E:\\beifen\\whisper\\bin\\Release\\whisper-cli.exe');
const WHISPER_SERVER = resolveLocalPath(localCfg.whisperServerExe, path.join(path.dirname(WHISPER_EXE), 'whisper-server.exe'));
const WHISPER_MODEL = resolveLocalPath(localCfg.whisperModel, 'E:\\beifen\\whisper\\ggml-small.bin');
const WHISPER_PROMPT = String(localCfg.whisperPrompt || '以下是普通话的句子，请用简体中文转写。');
const WHISPER_PORT = Number(localCfg.whisperPort) || 8181;
// 常驻转写服务的空闲释放：最后一次 ASR 结束后空闲满这个时间就退出服务、释放内存，
// 下一句再按需拉起来（0 = 禁用，常驻到应用退出）。只**读**配置里的 whisperIdleMs，
// 不写 config.local.json。默认 5 分钟。
const WHISPER_IDLE_MS = (() => {
  const raw = localCfg.whisperIdleMs;
  if (raw === undefined || raw === null || raw === '') return WHISPER_IDLE_DEFAULT_MS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return WHISPER_IDLE_DEFAULT_MS;
  return Math.floor(n);
})();
const ASR_TMP = path.join(os.tmpdir(), 'denia-asr');
let whisperLogTail = '';
let asrCliStrikes = 0;          // whisper-cli（兜底通道）连着崩了几次
let asrCliCooldownUntil = 0;    // 崩到 2 次就先停用 10 分钟，别一直撞

// 常驻转写服务：模型只加载一次，之后每句只要 1~3 秒（失败就退回 whisper-cli 每句加载）
//
// 生命周期交给 whisper-idle 控制器管（2026-10-22 加的空闲释放）：
//   * 请求进行中 / 排队中 / 服务启动中 —— 一律不杀；
//   * 空闲满 WHISPER_IDLE_MS（默认 5 分钟）→ 退出服务释放内存，下一句再按需拉起；
//   * 只杀**本 app 自己拉起来**的进程（按进程对象杀，不 taskkill /IM），不碰外部服务；
//   * 旧进程迟到的 exit 事件不会清掉新一代的进程 / 就绪状态（generation 令牌）。
const whisperIdle = createWhisperIdleController({
  idleMs: WHISPER_IDLE_MS,
  spawnServer: () => {
    // 注意：whisper 对**模型文件的绝对路径**里有中文时会直接崩（0xC0000409）。
    // 规避：用相对的模型文件名 + 把工作目录设在模型旁边 —— 实测中文目录也能正常加载。
    const p = spawn(WHISPER_SERVER, ['-m', path.basename(WHISPER_MODEL), '-l', 'zh', '-t', '6', '-nt',
      '--prompt', WHISPER_PROMPT, '--port', String(WHISPER_PORT)], { windowsHide: true, cwd: path.dirname(WHISPER_MODEL) });
    const onLine = (b) => { whisperLogTail = (whisperLogTail + b.toString()).slice(-800); };
    try { p.stdout?.on('data', onLine); p.stderr?.on('data', onLine); } catch { /* 忽略 */ }
    return p;
  },
  // 就绪判定：直接轮询端口（不看日志文案 —— 曾经因为它不肯刷那行字白等 60 秒才回退）
  // 单次探测有超时（waitReadyBounded）：不然 fetch 挂住时外层 25 秒期限形同虚设，
  // ensure() 永远不返回 → 整条 ASR 链路卡死。
  waitReady: async (p, ctx) => waitReadyBounded({
    url: `http://127.0.0.1:${WHISPER_PORT}/`,
    totalMs: 25000,
    attemptTimeoutMs: 1500,
    isCurrent: () => ctx.isCurrent(),
    isAlive: () => p.exitCode === null,
  }),
  // 只杀我们自己拉起来的那个进程（按对象杀，绝不 taskkill /IM）
  killOwned: async (p) => { try { p?.kill?.(); } catch { /* 忽略 */ } },
  log: (m) => { whisperLogTail = (whisperLogTail + String(m) + '\n').slice(-800); },
});

// ASR 排队协调：同一时刻只转写一句，后来的排到队里（只留最新一条）。
// 排队等待期间**也算占用**常驻服务（整个请求期间不许释放它）；被挤掉的那条
// 也会把占用还回去（2026-10-22 修：旧实现丢掉队列项的 resolve → 那句永远
// 挂着、占用永远降不下来 → 空闲释放再也不触发）。
const asrCoordinator = createAsrCoordinator(whisperIdle, { queueLimit: 1 });

function ensureWhisperServer() {
  if (!fs.existsSync(WHISPER_SERVER)) return Promise.resolve(false);
  return whisperIdle.ensure();
}

// ── 转写结果的"胡话过滤"（2026-10-11 实测抓到）──────────────────────────
// whisper 在**没人说话 / 只有杂音 / 极短音频**时，会把我们喂给它的提示词**原样吐回来**
// （实测：一段 1.3 秒的静音录成了整句「请用简体中文转写。」），还有几种常见幻觉词。
// 这些都不是人话，必须当"没听清"丢掉 —— 否则她会收到一句莫名其妙的"你说的"话并认真回答，
// 看起来就像"语音坏了"。命中就返回空串，由渲染层统一显示"（没听清你说啥，再来一次？）"。
function isAsrGarbage(rawText) {
  const s = String(rawText || '').trim();
  if (!s) return true;
  const compact = s.replace(/[\s,，。.、！!？?…~～:：;；"'“”()（）\[\]【】-]/g, '');
  if (!compact) return true;
  // 单字只认"确实像在回答"的那几个（"好/嗯/行"…），别的单字多半是噪声切出来的
  if (compact.length === 1 && !'好嗯行对是要来走喂在'.includes(compact)) return true;
  if (/以下是普通话的句子|请用简体中文转写|简体中文转写|请用简体中文/.test(compact)) return true;
  if (/^(谢谢观看|感谢观看|谢谢大家观看|字幕由|字幕组|请不吝点赞|请点赞订阅|订阅转发打赏|明镜与点点栏目|MINGPAOCANADA|请点赞订阅转发打赏支持明镜与点点栏目)/.test(compact)) return true;
  return false;
}

async function asrViaServer(wavBuf) {
  const ok = await ensureWhisperServer();
  if (!ok) return null;
  const fd = new FormData();
  fd.append('file', new Blob([wavBuf]), 'a.wav');
  fd.append('language', 'zh');
  fd.append('response_format', 'json');
  fd.append('prompt', WHISPER_PROMPT);
  // （提示词回声的过滤见 isAsrGarbage：whisper 在"没人说话/只有杂音"时会把上面的
  //   prompt 原样吐回来 —— 实测整句 "请用简体中文转写。" 被她当成主人说的话回过。）
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 60000);
  try {
    const res = await fetch(`http://127.0.0.1:${WHISPER_PORT}/inference`, { method: 'POST', body: fd, signal: ctl.signal });
    if (!res.ok) return null;
    const j = await res.json();
    const text = String(j?.text || '')
      .replace(/\[\d{2}:\d{2}:\d{2}\.\d{3} --> [^\]]*\]/g, '')
      .replace(/\s+/g, ' ').trim();
    if (isAsrGarbage(text)) return { text: '' };   // 提示词回声/幻觉：当没听清
    return { text };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// 转写逻辑拆成函数：IPC 和"独立模式自检"共用同一条代码路径
//
// 排队 + 占用常驻服务都交给 asrCoordinator（见 whisper-idle.cjs）：
//   * 上一句还在认字时，新的一句排队等它（只留最新一条）—— 免提模式连说两句
//     以前第二句会被吞掉，表现就是"语音时好时坏"；
//   * 排队等待期间**也算占用**：整个请求期间不许释放常驻服务；
//   * 队满时挤掉最旧的那条 —— 挤掉的那句会正常收尾（不会再永远挂着）。
async function petAsr(wavBytes) {
  const buf = Buffer.from(wavBytes || []);
  if (!buf.length || buf.length < 1000) return { ok: false, error: '录音太短' };
  if (!fs.existsSync(WHISPER_EXE)) return { ok: false, error: '找不到 whisper-cli：' + WHISPER_EXE };
  if (!fs.existsSync(WHISPER_MODEL)) return { ok: false, error: '找不到 whisper 模型：' + WHISPER_MODEL };
  const outcome = await asrCoordinator.run(() => transcribeWav(buf));
  if (outcome.skipped) {
    return { ok: false, error: '说得太快了，上一句还没听清，请等她听完再说一遍' };
  }
  return outcome.value;
}

// 真正干活的部分：写文件 → 转写 → 清理（不含排队 / 占用）
async function transcribeWav(buf) {
  const stamp = Date.now();
  const wavPath = path.join(ASR_TMP, 'in-' + stamp + '.wav');
  const outBase = path.join(ASR_TMP, 'in-' + stamp);
  try {
    fs.mkdirSync(ASR_TMP, { recursive: true });
    fs.writeFileSync(wavPath, buf);
    const t0 = Date.now();
    let text = '';
    let engine = 'server';
    const srv = await asrViaServer(buf);
    if (srv) {
      text = srv.text;
    } else {
      engine = 'cli';
      // 兜底通道连着崩过就别再撞了：先把常驻服务拉起来（它才是主路），这 10 分钟直接说"耳朵没起来"
      if (Date.now() < asrCliCooldownUntil) {
        ensureWhisperServer().catch(() => {});
        return { ok: false, error: '耳朵正在重启（兜底通道刚才崩过两次），过十秒再说一遍就行' };
      }
      const r = await new Promise((resolve) => {
        const p = spawn(WHISPER_EXE, ['-m', path.basename(WHISPER_MODEL), '-f', wavPath, '-l', 'zh', '-t', '6',
          '-np', '-nt', '-otxt', '-of', outBase, '--prompt', WHISPER_PROMPT], { windowsHide: true, cwd: path.dirname(WHISPER_MODEL) });
        let err = '';
        let settled = false;
        // 同样加超时：whisper-cli 万一卡住（模型加载/磁盘异常），没有超时的话这条
        // 转写会永远不结束 —— 队列和占用都收不回来，等于麦克风从此哑掉。
        const done = (v) => { if (!settled) { settled = true; clearTimeout(killTimer); resolve(v); } };
        const killTimer = setTimeout(() => { try { p.kill(); } catch { /* 忽略 */ } done({ code: -2, err: 'whisper-cli 超过 90 秒没返回，已杀掉' }); }, 90000);
        p.stderr.on('data', (d) => { err += d.toString(); });
        p.on('error', (e) => done({ code: -1, err: String(e?.message || e) }));
        p.on('exit', (code) => done({ code, err }));
      });
      try { text = fs.readFileSync(outBase + '.txt', 'utf8'); } catch { /* 没写出来 */ }
      text = String(text || '')
        .replace(/\[\d{2}:\d{2}:\d{2}\.\d{3} --> [^\]]*\]/g, '')
        .replace(/\r/g, '').split('\n').map((s) => s.trim()).filter(Boolean).join(' ');
      if (!text && r.code !== 0) {
        asrCliStrikes += 1;
        if (asrCliStrikes >= 2) {
          asrCliCooldownUntil = Date.now() + 10 * 60 * 1000;
          asrCliStrikes = 0;
          ensureWhisperServer().catch(() => {});   // 顺手把主路（常驻服务）拉起来
        }
        return { ok: false, error: 'whisper 退出码 ' + r.code + (r.err ? '：' + r.err.slice(-200) : ''), ms: Date.now() - t0 };
      }
      asrCliStrikes = 0;
    }
    if (isAsrGarbage(text)) text = '';   // 提示词回声/幻觉：当没听清（两条通道统一）
    return { ok: true, text, ms: Date.now() - t0, engine };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  } finally {
    // 队列的推进 / 占用的归还由 asrCoordinator 统一管（这里只清临时文件）
    for (const f of [wavPath, outBase + '.txt']) { try { fs.unlinkSync(f); } catch { /* 清不掉就算了 */ } }
  }
}
ipcMain.handle('pet:asr', (_e, wavBytes) => petAsr(wavBytes));

// ── 命中测试 + 拖拽跟随轮询 ─────────────────────────────────────────
// 2026-10-25：16ms → 32ms。这个常驻定时器是主进程最大的周期性唤醒源（原先 62Hz 永不
// 停）；32ms（约 31Hz）对光标命中判定和窗口拖拽跟手度都无感，主进程唤醒数直接减半。
// 再往上调（如 50ms+）拖拽会开始看出滞后，别贪。
setInterval(() => {
  if (dragging && win) {
    const c = screen.getCursorScreenPoint();
    // ⚠️ 夹住范围：拖拽时至少留 1/3 窗口在屏幕里。
    //    没有这层保护时，如果渲染层漏了 mouseup（鼠标在窗口外松开），
    //    这里会拿着旧偏移每 32ms 钉住窗口 —— 实测把她钉到 y=−784（屏幕外），
    //    表现就是"坐/趴/蹲看着沉下去了"。
    const b = win.getBounds();
    const wa = (screen.getDisplayNearestPoint?.(c) || screen.getPrimaryDisplay()).workArea;
    const nx = dragOrigin.window.x + (c.x - dragOrigin.cursor.x);
    const ny = dragOrigin.window.y + (c.y - dragOrigin.cursor.y);
    const minX = wa.x - b.width * 0.66;
    const maxX = wa.x + wa.width - b.width * 0.34;
    const minY = wa.y - b.height * 0.55;
    const maxY = wa.y + wa.height - b.height * 0.34;
    const rx = Math.round(Math.min(Math.max(nx, minX), maxX));
    const ry = Math.round(Math.min(Math.max(ny, minY), maxY));
    if (Number.isFinite(rx) && Number.isFinite(ry) && Math.abs(rx) <= 0x7fffffff && Math.abs(ry) <= 0x7fffffff) {
      try { movePetWindow(rx, ry); } catch { /* 忽略这一帧 */ }
    }
  } else {
    applyHitTest();
  }
}, 32);

// Windows 通知与自启注册项按角色区分 AppUserModelId（否则 toast 归属和开机自启会互相覆盖）
try { app.setAppUserModelId(ROLE_APP_ID); } catch { /* 忽略 */ }

// 手机状态是独立只读通路；不复用聊天配置、SSH、recent 或语音。
// 可选功能：初始化失败也要落在启动恢复边界里，绝不拦着桌宠本体打开。
function initializeStateSync() {
  const { createPetStateClient } = require('./pet-state-client.cjs');
  const { createPetStateConfigStore } = require('./pet-state-config.cjs');
  const { registerPetStateIpc } = require('./pet-state-ipc.cjs');
  let store;
  try {
    store = createPetStateConfigStore({ filePath: path.join(app.getPath('userData'), `pet-state-connection-${PET_ID}.json`), safeStorage });
  } catch {
    // 配置损坏或加密不可用时拒绝读写：绝不能悄悄覆盖原文件。
    store = {
      getPublic() { throw new Error('state connection unavailable'); },
      getConnection() { return { enabled: false }; },
      save() { throw new Error('state connection unavailable'); },
    };
  }
  stateSyncClient = createPetStateClient({ onState: (state) => stateSyncIpc?.broadcast(state) });
  stateSyncStore = store;
  stateSyncIpc = registerPetStateIpc({
    ipcMain, client: stateSyncClient, store,
    getLauncherWindow: () => launcherWin,
    getPetWindow: () => win,
    onPanelRect: (rect) => { stateSyncHitRect = rect; },
    isSuspended: () => currentBackend === 'unified',
  });
  try {
    const connection = store.getConnection();
    stateSyncClient.configure(currentBackend === 'unified' ? { enabled: false } : connection);
    if (connection.enabled && currentBackend !== 'unified') void stateSyncClient.connect().catch(() => {});
  } catch { /* 凭据不可解密或配置损坏时保持关闭，设置页可读到安全错误 */ }
  stateSyncResume = () => { if (currentBackend !== 'unified') stateSyncClient?.resume(); };
  powerMonitor.on('resume', stateSyncResume);
}

// v3 的结果 → 渲染层已经在用的 unified 形状（app/main.js: presentUnifiedReply 读 reply/turn_id）。
// 不改渲染层：桌宠的对白气泡照旧只消费 validated_reply（v3 返回的 text）。
function unifiedShapeForV3(result) {
  if (result && result.ok === true && typeof result.text === 'string' && result.text.trim()) {
    return {
      mode: 'unified', ok: true, reply: result.text, textOnly: true, turn_id: result.turnId,
      validation: result.validation, degraded: result.degraded === true,
    };
  }
  const kind = (result && typeof result.kind === 'string') ? result.kind : 'unavailable';
  const messages = {
    pending: '这一回合仍在处理，请点“查回上一回合”。',
    uncertain: '这一回合需要管理员检查，请在核心面板确认后继续。',
    failed: '这一回合未完成，请检查核心面板后再发送。',
    conflict: '请先查回尚未结束的回合，再发送新消息。',
    busy: '请先查回尚未结束的回合，再发送新消息。',
    auth: '设备凭据已失效或无权聊天，请重新配对。',
    identity: '设备绑定与服务返回的角色不一致，请重新配对。',
    network: '连接暂时中断，请查回原回合。',
    timeout: '等待超时，请查回原回合；不会另发起一次对话。',
    rateLimit: '请求较频繁，请稍后查回。',
    protocol: '陪伴服务返回不兼容数据。',
    disabled: '请先在启动器配对陪伴设备。',
  };
  return {
    mode: 'unified', ok: false, kind,
    error: messages[kind] || '陪伴连接暂时不可用，请检查连接后查回原回合。',
    pending: kind === 'pending' || kind === 'uncertain',
  };
}

// 陪伴设备 v3（达妮娅核心 /api/pet/v3）：注册 companion:* 通道 + 注入式来源校验。
// 安全边界（2026-10-30 返工）：来源校验**必须**由接线方注入，缺了它模块 fail closed；
// 凭据读写（scope=credentials）只给启动器窗口，聊天（scope=chat）桌宠窗口与启动器都放行。
function initializeCompanionV3() {
  const { registerCompanionIpc } = require('./companion-ipc.cjs');
  const { isLocalWindowFrame } = require('./pet-state-ipc.cjs');
  const isTrustedSender = (event, scope) => {
    const launcher = isLocalWindowFrame(event, launcherWin, '/launcher.html');
    const pet = isLocalWindowFrame(event, win, '/index.html');
    if (scope === 'credentials') return launcher;
    return launcher || pet;
  };
  companionV3 = registerCompanionIpc(ipcMain, {
    configPath: path.join(app.getPath('userData'), `companion-config-${PET_ID}.json`),
    journalPath: path.join(app.getPath('userData'), `companion-pending-${PET_ID}.json`),
    safeStorage,
    isTrustedSender,
    // 配对/断开之后把安全状态视图推给窗口（只有布尔与地址，没有凭据）
    broadcastState: (view) => {
      for (const target of [launcherWin, win]) {
        try { target?.webContents?.send('companion:state', view); } catch { /* 窗口不在就算了 */ }
      }
    },
  });
}

// 大脑切换/改配置后重新接线各连接：统一模式暂停手机状态同步；其余模式恢复它。
function configureConnectionsForBackend() {
  try {
    if (currentBackend === 'unified') {
      stateSyncClient?.configure({ enabled: false });
    } else if (stateSyncClient && stateSyncStore) {
      const connection = stateSyncStore.getConnection();
      stateSyncClient.configure(connection);
      if (connection.enabled) void stateSyncClient.connect().catch(() => {});
    }
  } catch { /* 统一模式绝不回落到其他聊天后端 */ }
}

// 单实例锁按角色区分（additionalData 不同 = 不同的锁）：娅娅和爱弥斯可以同时跑，
// 同一个角色重复启动则只聚焦已有实例。
let modelState = 'loading';
let modelSwitchState = 'idle';
let modelSwitchTarget = '';
let modelSwitchError = '';
ipcMain.on('pet:model-state', (event, value) => {
  if (event.senderFrame !== win?.webContents.mainFrame) return;
  const st = typeof value === 'string' ? value : value?.state;
  const form = typeof value === 'object' && value ? String(value.form || '') : '';
  const errMsg = typeof value === 'object' && value ? String(value.error || '') : '';
  const keepingCurrent = Boolean(typeof value === 'object' && value && value.keepingCurrent);
  if (st === 'running') {
    modelState = 'running';
    modelSwitchState = 'ok';
    modelSwitchError = '';
    if (form && FORM_KEYS_ALL.includes(form)) modelSwitchTarget = form;
  } else if (st === 'error') {
    modelSwitchState = 'error';
    modelSwitchError = errMsg || '模型加载失败';
    if (form && FORM_KEYS_ALL.includes(form)) modelSwitchTarget = form;
    if (!keepingCurrent) modelState = 'error';
  }
});
function managedAction(action) {
  if (action === 'quit') app.quit();
  else if (action === 'settings') showLauncher();
  else if (action === 'start') {
    if (!win) createWindow({ size: launcherCfg.size, query: petQueryFromCfg(launcherCfg) });
    else win.showInactive();
    launcherWin?.hide();
  } else if (typeof action === 'string' && action.startsWith('start:')) {
    const targetForm = action.slice(6);
    if (!FORM_KEYS.includes(targetForm)) return false;
    launcherCfg = { ...launcherCfg, form: targetForm };
    writeLauncherCfg(launcherCfg);
    if (!win) {
      createWindow({ size: launcherCfg.size, query: petQueryFromCfg(launcherCfg) });
    } else {
      win.showInactive();
      win.webContents.send('pet:command', 'model:' + targetForm);
    }
    launcherWin?.hide();
  } else return false;
  return true;
}

function handleManagerCommand(rawCmd) {
  const cmd = validateManagerCommand(rawCmd);
  if (!cmd) return { ok: false, error: '不支持的控制指令' };
  if (cmd === 'start' || cmd === 'show') {
    managedAction('start');
    refreshTrayMenu();
    return { ok: true };
  }
  if (cmd === 'hide') {
    if (win && !win.isDestroyed?.() && win.isVisible()) {
      win.hide();
      refreshTrayMenu();
    }
    return { ok: true };
  }
  if (cmd === 'toggle-visible') {
    toggleVisible();
    return { ok: true };
  }
  if (cmd === 'settings') {
    showLauncher();
    return { ok: true };
  }
  if (cmd === 'quit') {
    setTimeout(() => app.quit(), 40);
    return { ok: true };
  }
  if (cmd === 'chat') {
    if (!win || win.isDestroyed?.()) return { ok: false, error: '桌宠窗口未打开' };
    if (!win.isVisible()) win.showInactive();
    win.focus();
    win.webContents.send('pet:command', 'chat');
    return { ok: true };
  }
  if (cmd === 'top:toggle') {
    setAlwaysOnTop(!alwaysOnTop);
    return { ok: true };
  }
  if (cmd === 'corner') {
    moveToCorner();
    return { ok: true };
  }
  if (cmd === 'voice:toggle') {
    const targetForm = win ? currentForm : launcherCfg.form;
    setRoleVoice(targetForm, !voiceFor(targetForm).enabled);
    return { ok: true };
  }
  if (cmd.startsWith('feed:')) {
    feedHer(cmd.slice(5));
    return { ok: true };
  }
  if (cmd === 'free:toggle') {
    if (!win || win.isDestroyed?.()) return { ok: false, error: '桌宠窗口未打开' };
    freeRoam = !freeRoam;
    win.webContents.send('pet:command', 'free:toggle');
    return { ok: true };
  }
  if (cmd.startsWith('model:')) {
    const nextForm = cmd.slice(6);
    if (!FORM_KEYS.includes(nextForm)) return { ok: false, error: '该形态不属于当前角色' };
    modelSwitchState = (currentForm === nextForm && modelState === 'running') ? 'ok' : 'loading';
    modelSwitchTarget = nextForm;
    modelSwitchError = '';
    if (!win || win.isDestroyed?.()) {
      managedAction('start:' + nextForm);
      return { ok: true };
    }
    if (!win.isVisible()) win.showInactive();
    win.webContents.send('pet:command', cmd);
    return { ok: true };
  }
  if (!win || win.isDestroyed?.()) return { ok: false, error: '桌宠窗口未打开' };
  win.webContents.send('pet:command', cmd);
  return { ok: true };
}
const managerAction = process.argv.find(arg => arg.startsWith('--manager-action='))?.split('=')[1];
if (!app.requestSingleInstanceLock({ pet: PET_ID, managerAction }) || managerAction === 'quit') {
  app.quit();
} else {
  app.on('second-instance', (_event, _argv, _cwd, data) => {
    if (data?.pet === PET_ID && managedAction(data.managerAction)) return;
    // 藏着的她优先叫出来（恢复路径）；她可见时则唤出驻留的启动器（换形态/重启/关闭）
    if (win && !win.isVisible()) { win.showInactive(); return; }
    showLauncher();
  });
  app.on('will-quit', () => {
    try { globalShortcut.unregisterAll(); } catch { /* 忽略 */ }
    try { whisperIdle.dispose(); } catch { /* 忽略 */ }
    try { stateSyncClient?.dispose(); stateSyncIpc?.dispose(); } catch { /* 忽略 */ }
    try { companionV3?.dispose?.(); } catch { /* 忽略 */ }
    try { if (petBoundsGuardTimer) clearTimeout(petBoundsGuardTimer); } catch { /* 忽略 */ }
    if (stateSyncResume) powerMonitor.removeListener('resume', stateSyncResume);
    // 2026-10-25：退出时杀掉自己拉的 SSH 隧道。原先只清 whisper，
    // `ssh -N -L` 隧道没有会话使命也不会自己退，会留孤儿进程占着端口转发。
    try { if (tunnelProc && !tunnelProc.killed) tunnelProc.kill(); } catch { /* 忽略 */ }
  });
  // 上一版遗留的僵尸 foreground.exe（老版本没超时保护，卡住就不再退出）：启动时清一遍。
  // 它是"看你在忙什么"用的小工具，只在需要时按需启动，清掉不会有副作用。
  try { spawn('taskkill', ['/F', '/IM', 'foreground.exe'], { windowsHide: true }); } catch { /* 忽略 */ }
  app.whenReady().then(() => {
    if (SELF_TEST) {
      return;   // 自检模式：不建窗口/托盘
    }
    // 语音对讲（2026-10-11）：只给自己的窗口放行麦克风
    try {
      const ses = session.defaultSession;
      ses.setPermissionRequestHandler((_wc, permission, callback) => callback(permission === 'media'));
      ses.setPermissionCheckHandler((_wc, permission) => permission === 'media');
    } catch { /* 权限接口异常也不该拦启动 */ }
    registerProtocol();
    try {
      fs.mkdirSync(voiceDir, { recursive: true });
      fs.watch(voiceDir, { persistent: false }, (_event, name) => {
        if (!name || !String(name).endsWith('.json')) return;
        publishRoleVoice(path.basename(String(name), '.json'));
        refreshTrayMenu();
      });
    } catch { /* 当前实例仍会在设置和切换角色时更新 */ }
    try { initializeCompanionV3(); }
    catch { companionV3 = null; }
    try { initializeStateSync(); }
    catch {
      // 手机状态是可选通路：初始化失败也绝不能拦着桌宠本体打开。
      try { stateSyncClient?.dispose(); stateSyncIpc?.dispose(); } catch { /* 忽略 */ }
      stateSyncClient = null;
      stateSyncIpc = null;
    }
    createTray();
    // 显示器分辨率/缩放/插拔变化后，旧窗口可能超出新的工作区：重新夹一次
    // （2026-11-16：避免换显示器或改 125%/150% 缩放后桌宠突然"占满屏幕"）。
    try {
      const onDisplayChange = () => {
        if (!win) return;
        try {
          const b = win.getBounds();
          const area = workAreaForBounds(b);
          const clamped = clampBoundsToArea(area, b);
          if (clamped.x !== b.x || clamped.y !== b.y) setPetBounds(clamped);
        } catch { /* 忽略 */ }
        schedulePetBoundsGuard();
      };
      screen.on('display-metrics-changed', onDisplayChange);
      screen.on('display-removed', onDisplayChange);
      screen.on('display-added', onDisplayChange);
    } catch { /* 显示器事件不可用也不影响启动 */ }
    // 全局热键（2026-10-25）：Win11 会把托盘图标收进溢出区，藏起来后没她"入口"。
    // 各角色分配独立热键（支持 config.<id>.json 覆盖）；再启动一次（second-instance）也会把她叫出来。
    try {
      hotkeyRegistered = Boolean(ROLE_HOTKEY && globalShortcut.register(ROLE_HOTKEY, () => toggleVisible()));
    } catch {
      hotkeyRegistered = false;
    }
    refreshTrayMenu();
    // 启动器（2026-10-25）：默认每次启动先选；勾选「下次直接启动」后按记忆直启。
    // 托盘的「桌宠设置…」随时能再打开它改选择。
    const statusSnapshot = () => {
      const activeForm = currentForm || launcherCfg.form || DEFAULT_FORM;
      return {
        state: win ? (win.isVisible() ? modelState : 'hidden') : 'options',
        form: activeForm,
        modelSwitchState,
        modelSwitchTarget,
        modelSwitchError,
        settings: !!launcherWin?.isVisible(),
        hotkey: ROLE_HOTKEY,
        hotkeyOk: hotkeyRegistered,
        alwaysOnTop,
        posLocked,
        freeRoam,
        cheekMode,
        cheekSupported,
        cheekMuted,
        roleVoice: voiceFor(activeForm).enabled,
        backend: currentBackend || 'standalone',
        timerPhase,
        timerPaused,
        timerRemainingText,
        careIntervalMin,
      };
    };
    const statusServer = announce(app.getPath('userData'), statusSnapshot, handleManagerCommand);
    app.once('will-quit', () => statusServer.close());
    if (managedAction(managerAction)) return;
    if (launcherCfg.skip) {
      createWindow({ size: launcherCfg.size, query: petQueryFromCfg(launcherCfg) });
    } else {
      showLauncher();
    }
  });
  app.on('window-all-closed', () => app.quit());
}

// 独立模式自检（PET_STANDALONE_SELFTEST=1 时跑完即退出；正常使用不会触发）
if (SELF_TEST) {
  app.whenReady().then(async () => {
    const out = [];
    try {
      const r1 = await standaloneReply('只回复两个字：可用');
      out.push('CHAT1: ' + JSON.stringify(r1));
      const r2 = await standaloneReply('你叫什么名字？简短一点');
      out.push('CHAT2: ' + JSON.stringify(r2));
      const voice = await petVoice('你好呀，我是娅娅。');
      out.push('VOICE: ' + JSON.stringify(voice));
      if (voice.ok && String(voice.url || '').endsWith('.wav')) {
        const dest = path.join(VOICE_DIR, decodeURIComponent(String(voice.url).split('/').pop()));
        const asr = await petAsr(new Uint8Array(fs.readFileSync(dest)));
        out.push('ASR: ' + JSON.stringify(asr));
      }
      // 无bot·本地看屏幕 / 陪看
      const look = await standaloneReply('看看屏幕');
      out.push('SCREEN: ' + JSON.stringify(look));
      startLocalWatch('chatty');
      const tick = await localWatchTick(true);
      stopLocalWatch();
      out.push('WATCH: ' + JSON.stringify(tick));
      out.push('INBOX: ' + JSON.stringify(STANDALONE_INBOX.splice(0).map((m) => m.text)));
    } catch (e) {
      out.push('FAIL: ' + String(e?.message || e));
    }
    try { fs.writeFileSync(path.join(ROOT, 'selftest-result.txt'), out.join('\n'), 'utf8'); } catch {}
    setTimeout(() => process.exit(0), 500);
  });
}
