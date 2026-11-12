'use strict';
/* B1 回归（2026-10-30 返工）：
 *   1) IPC 包装器必须把 event 与全部业务参数**透传**给 handler；
 *   2) 每个 handler 必须校验来源窗口 + **主 frame**；来源不合法时零副作用；
 *   3) 未注入 isTrustedSender 时必须 fail closed（默认拒绝一切）。
 * 全部用合成凭据 / 临时目录，不联网、不读用户真实配置。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { registerCompanionIpc } = require('../electron/companion-ipc.cjs');

// 与 denia-desktop/electron/pet-state-ipc.cjs 的 isLocalWindowFrame 同一套规则：
// sender 必须是窗口本身、senderFrame 必须是主 frame、URL 形如 denia://app/<pathname>。
function isLocalWindowFrame(event, window, pathname) {
  if (!window || window.isDestroyed() || !event || event.sender !== window.webContents) return false;
  const frame = event.senderFrame;
  if (!frame || frame !== window.webContents.mainFrame) return false;
  try {
    const url = new URL(frame.url);
    return url.protocol === 'denia:' && url.hostname === 'app' && !url.port
      && !url.username && !url.password && url.pathname === pathname;
  } catch { return false; }
}

function windowAt(url) {
  const webContents = { mainFrame: { url }, send() {} };
  return { isDestroyed: () => false, webContents };
}

function stubSafeStorage() {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(`enc:${value}`, 'utf8'),
    decryptString: (buffer) => {
      const text = Buffer.from(buffer).toString('utf8');
      if (!text.startsWith('enc:')) throw new Error('not ours');
      return text.slice(4);
    },
  };
}

const CREDENTIAL = 'denia3.' + crypto.randomBytes(32).toString('base64url');
const BASE_URL = 'http://127.0.0.1:6196';

function fixture(t, { omitTrust = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'companion-ipc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const configPath = path.join(dir, 'companion-config.json');
  const journalPath = path.join(dir, 'companion-pending.json');
  const handlers = new Map();
  const ipcMain = { handle: (name, fn) => handlers.set(name, fn), removeHandler: (name) => handlers.delete(name) };
  const launcher = windowAt('denia://app/launcher.html');
  const pet = windowAt('denia://app/index.html');
  const trusted = (event, scope) => (scope === 'credentials'
    ? isLocalWindowFrame(event, launcher, '/launcher.html')
    : (isLocalWindowFrame(event, launcher, '/launcher.html') || isLocalWindowFrame(event, pet, '/index.html')));
  const options = { configPath, journalPath, safeStorage: stubSafeStorage() };
  if (!omitTrust) options.isTrustedSender = trusted;
  const api = registerCompanionIpc(ipcMain, options);
  const eventOf = (win) => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
  return { api, handlers, launcher, pet, eventOf, configPath, journalPath };
}
test('B1: the registered companion:send handler receives the original text', async (t) => {
  const f = fixture(t);
  const seen = [];
  f.api.client.send = async (text) => { seen.push(text); return { ok: true, text }; };
  const result = await f.handlers.get('companion:send')(f.eventOf(f.pet), '合成验收输入');
  assert.deepEqual(seen, ['合成验收输入'], '文本原样到达客户端');
  assert.equal(result.ok, true);
  assert.equal(result.text, '合成验收输入');
});

test('B1: the registered companion:save handler receives the patch', async (t) => {
  const f = fixture(t);
  const seen = [];
  f.api.store.save = (patch) => {
    seen.push(patch);
    return { version: 3, enabled: true, baseURL: patch.baseURL, hasCredential: true };
  };
  f.api.store.getConnection = () => ({ enabled: false });
  const patch = { baseURL: BASE_URL, credential: CREDENTIAL, enabled: true };
  const result = await f.handlers.get('companion:save')(f.eventOf(f.launcher), patch);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0], patch, 'patch 原样到达配置存储');
  assert.equal(result.ok, true);
  assert.equal(result.hasCredential, true);
});

test('B1: forged senders are rejected and leave no side effect at all', async (t) => {
  const f = fixture(t);
  const sent = [];
  f.api.client.send = async (text) => { sent.push(text); return { ok: true, text }; };
  const stranger = windowAt('denia://app/index.html');
  // 每种伪造场景在**调用当下**构造事件（URL 是活的，改了会立刻生效）。
  const cases = [
    { label: 'foreign window', make: () => ({ sender: stranger.webContents, senderFrame: stranger.webContents.mainFrame }) },
    { label: 'not the main frame', make: () => ({ sender: f.pet.webContents, senderFrame: { url: 'denia://app/index.html' } }) },
    {
      label: 'foreign origin',
      make: () => {
        f.pet.webContents.mainFrame.url = 'https://evil.example/index.html';
        return f.eventOf(f.pet);
      },
    },
    {
      label: 'wrong pathname',
      make: () => {
        f.pet.webContents.mainFrame.url = 'denia://app/settings.html';
        return f.eventOf(f.pet);
      },
    },
  ];

  for (const item of cases) {
    const event = item.make();
    const result = await f.handlers.get('companion:send')(event, '不该被发送的文本');
    assert.equal(result.ok, false, item.label);
    assert.equal(result.kind, 'forbidden', item.label);
    const saved = await f.handlers.get('companion:save')(event, { baseURL: BASE_URL, credential: CREDENTIAL, enabled: true });
    assert.equal(saved.ok, false, item.label);
    assert.equal(saved.kind, 'forbidden', item.label);
  }
  f.pet.webContents.mainFrame.url = 'denia://app/index.html';
  assert.deepEqual(sent, [], '没有发出任何请求');
  assert.equal(fs.existsSync(f.configPath), false, '配置没被写');
  assert.equal(fs.existsSync(f.journalPath), false, '账本没被写');
});

test('B1: credential channels are launcher-only while the pet window may chat', async (t) => {
  const f = fixture(t);
  const fromPet = await f.handlers.get('companion:save')(f.eventOf(f.pet), { enabled: false });
  assert.equal(fromPet.ok, false);
  assert.equal(fromPet.kind, 'forbidden');
  assert.equal(fs.existsSync(f.configPath), false, '被拒的保存没有落盘');

  const fromLauncher = await f.handlers.get('companion:save')(f.eventOf(f.launcher), {
    baseURL: BASE_URL, credential: CREDENTIAL, enabled: true,
  });
  assert.equal(fromLauncher.ok, true);
  assert.equal(fromLauncher.enabled, true);
  assert.equal(fromLauncher.hasCredential, true);
  const raw = fs.readFileSync(f.configPath, 'utf8');
  assert.ok(!raw.includes(CREDENTIAL), '凭据只以密文落盘');

  const state = await f.handlers.get('companion:state')(f.eventOf(f.launcher));
  assert.equal(state.ok, true);
  assert.equal(state.enabled, true);
  assert.equal(state.baseURL, BASE_URL);
  assert.equal(state.hasCredential, true);
  assert.equal(state.pendingRequestId, null);
});

test('B1: the pet window may send but may not touch the credentials', async (t) => {
  const f = fixture(t);
  const seen = [];
  f.api.client.send = async (text) => { seen.push(text); return { ok: true, text }; };
  const result = await f.handlers.get('companion:send')(f.eventOf(f.pet), '来自桌宠窗口');
  assert.equal(result.ok, true);
  assert.deepEqual(seen, ['来自桌宠窗口']);
  const denied = await f.handlers.get('companion:save')(f.eventOf(f.pet), { enabled: false });
  assert.equal(denied.kind, 'forbidden');
});

test('B1: without an isTrustedSender every channel denies (fail closed)', async (t) => {
  const f = fixture(t, { omitTrust: true });
  const channels = [...f.handlers.keys()];
  assert.ok(channels.length >= 7, '所有通道都注册了');
  for (const channel of channels) {
    const result = await f.handlers.get(channel)(f.eventOf(f.launcher), '不应被接受');
    assert.equal(result.ok, false, channel);
    assert.equal(result.kind, 'forbidden', channel);
  }
  assert.equal(fs.existsSync(f.configPath), false, '缺校验时连配置都不许写');
  assert.equal(fs.existsSync(f.journalPath), false, '缺校验时连账本都不许写');
});

/* 二轮返工（2026-10-30）：
 *   - 配对/断开之后要把**安全状态**广播给窗口（桌宠窗口据此显示陪伴按钮）；
 *   - 配对保存后**应用失败**必须说清楚，不能谎报成功。 */

test('round2: saving broadcasts a credential-free state to the windows', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'companion-broadcast-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const configPath = path.join(dir, 'companion-config.json');
  const journalPath = path.join(dir, 'companion-pending.json');
  const handlers = new Map();
  const broadcast = [];
  const ipcMain = { handle: (name, fn) => handlers.set(name, fn), removeHandler: (name) => handlers.delete(name) };
  registerCompanionIpc(ipcMain, {
    configPath, journalPath, safeStorage: stubSafeStorage(),
    isTrustedSender: () => true,
    broadcastState: (state) => { broadcast.push(state); },
  });
  const event = { sender: {}, senderFrame: {} };

  const saved = await handlers.get('companion:save')(event, {
    baseURL: BASE_URL, credential: CREDENTIAL, enabled: true,
  });
  assert.equal(saved.ok, true);
  assert.ok(broadcast.length >= 1, '保存之后广播了一次状态');
  const view = broadcast[broadcast.length - 1];
  assert.equal(view.enabled, true);
  assert.equal(view.hasCredential, true);
  assert.equal(view.baseURL, BASE_URL);
  // 广播里绝不能出现凭据原文
  assert.ok(!JSON.stringify(view).includes(CREDENTIAL), '广播里没有凭据');

  await handlers.get('companion:disconnect')(event);
  assert.ok(broadcast.length >= 2, '断开之后又广播了一次');
  const after = broadcast[broadcast.length - 1];
  assert.equal(after.enabled, false, '断开后状态是未连接');
  assert.ok(!JSON.stringify(after).includes(CREDENTIAL), '断开广播里也没有凭据');
});

test('round2: a save that cannot be applied reports the failure instead of success', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'companion-apply-fail-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const configPath = path.join(dir, 'companion-config.json');
  const journalPath = path.join(dir, 'companion-pending.json');
  // 账本文件损坏：保存凭据没问题，但连接**应用不起来**
  fs.writeFileSync(journalPath, '{synthetic-invalid-json', 'utf8');
  const handlers = new Map();
  const ipcMain = { handle: (name, fn) => handlers.set(name, fn), removeHandler: (name) => handlers.delete(name) };
  const api = registerCompanionIpc(ipcMain, {
    configPath, journalPath, safeStorage: stubSafeStorage(),
    isTrustedSender: () => true,
  });
  const event = { sender: {}, senderFrame: {} };

  const result = await handlers.get('companion:save')(event, {
    baseURL: BASE_URL, credential: CREDENTIAL, enabled: true,
  });
  assert.equal(result.ok, false, '应用失败不得报成功');
  assert.equal(result.saved, true, '但配置确实存下了');
  assert.match(String(result.message || ''), /配置已保存/, '说清楚是"已保存、应用失败"');
  assert.ok(String(result.message || '').length > 8, '给了可操作的原因');
  // 凭据仍然保存着（不因一次失败被清掉），客户端确实没配上
  assert.equal(api.store.getPublic().hasCredential, true, '已保存的凭据没有被清掉');
  assert.equal(api.client.getState().configured, false, '连接确实没应用起来');
  // 损坏的账本原样保留：不覆盖、不重建
  assert.equal(fs.readFileSync(journalPath, 'utf8'), '{synthetic-invalid-json', '账本文件没有被改写');
});
