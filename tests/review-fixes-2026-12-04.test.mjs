import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { createChatStore } from '../app/lib/ComposerState.js';
import { compressImageFile } from '../app/lib/ImageAttach.js';
import { createCompanionTimer } from '../app/lib/CompanionTimer.js';
import { readChatCompletionResponse } from '../electron/standalone-stream.cjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { resolveModelRoot, isFormInstalled, FORM_CATALOG_BY_KEY } = require('../electron/model-catalog.cjs');

async function bootMain({ petId = 'yaya', initialLocalCfg = null, fetchImpl } = {}) {
  const mainPath = path.join(ROOT, 'electron', 'main.cjs');
  const fromApp = createRequire(mainPath);
  const app = new EventEmitter();
  const ipcMain = new EventEmitter();
  const powerMonitor = new EventEmitter();
  const handlers = new Map();
  const windows = [];
  const trayMenus = [];
  const appUserModelIds = [];
  const loginItemGetCalls = [];
  const loginItemSetCalls = [];
  const spawnCalls = [];
  const v3Sent = [];
  const files = new Map();

  const cfgFileName = petId === 'yaya' ? 'config.local.json' : `config.${petId}.json`;
  if (initialLocalCfg !== null) {
    files.set(path.resolve(ROOT, cfgFileName), JSON.stringify(initialLocalCfg));
  }

  Object.assign(app, {
    isPackaged: false,
    commandLine: { appendSwitch() {} },
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    quit() {},
    getAppPath: () => ROOT,
    getPath: () => path.join(ROOT, '.tmp-fixture-userdata'),
    setPath() {},
    setAppUserModelId(id) { appUserModelIds.push(id); },
    getLoginItemSettings(opts) {
      loginItemGetCalls.push(opts);
      return { openAtLogin: false };
    },
    setLoginItemSettings(opts) {
      loginItemSetCalls.push(opts);
    },
  });

  ipcMain.handle = (name, fn) => handlers.set(name, fn);
  ipcMain.removeHandler = (name) => handlers.delete(name);

  class FakeWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.webContents = new EventEmitter();
      this.webContents.mainFrame = { url: '' };
      this.webContents.sent = [];
      this.webContents.send = (ch, payload) => { this.webContents.sent.push({ ch, payload }); };
      windows.push(this);
    }
    loadURL(url) { this.webContents.mainFrame.url = url; return Promise.resolve(); }
    isDestroyed() { return false; }
    show() {}
    showInactive() {}
    focus() {}
    isVisible() { return false; }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setIgnoreMouseEvents() {}
    getPosition() { return [0, 0]; }
    getBounds() { return { x: 0, y: 0, width: 320, height: 420 }; }
  }

  class FakeTray extends EventEmitter {
    setToolTip() {}
    setContextMenu(menu) { trayMenus.push(menu); }
  }

  const electron = {
    app,
    BrowserWindow: FakeWindow,
    Tray: FakeTray,
    ipcMain,
    powerMonitor,
    Menu: { buildFromTemplate: (tpl) => tpl },
    nativeImage: {
      createEmpty: () => ({}),
      createFromPath: () => ({ isEmpty: () => false, resize: () => ({}) }),
    },
    protocol: { registerSchemesAsPrivileged() {}, handle() {} },
    session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
    globalShortcut: { register() { return true; }, unregisterAll() {} },
    safeStorage: {},
    screen: {
      getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
      getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
      on() {},
    },
    Notification: { isSupported: () => false },
  };

  const fakeFs = {
    readFileSync(file, enc) {
      const resolved = path.resolve(String(file));
      if (files.has(resolved)) return files.get(resolved);
      const base = path.basename(resolved);
      if (base === cfgFileName || base === 'launcher.json') throw new Error('ENOENT');
      return fs.readFileSync(file, enc);
    },
    existsSync(file) {
      const resolved = path.resolve(String(file));
      if (files.has(resolved)) return true;
      return fs.existsSync(file);
    },
    mkdirSync() {},
    writeFileSync(file, content) {
      files.set(path.resolve(String(file)), String(content));
    },
    watch() { return { close() {} }; },
    readdirSync: () => [],
  };

  const context = {
    require(name) {
      if (name === 'electron') return electron;
      if (name === './role-registry.cjs') return { ...fromApp(name), announce: () => ({ close() {} }) };
      if (name === 'node:fs') return fakeFs;
      if (name === 'node:child_process') {
        return {
          spawn(cmd, args) {
            spawnCalls.push({ cmd, args });
            const proc = new EventEmitter();
            proc.kill = () => {};
            proc.killed = false;
            return proc;
          },
        };
      }
      if (name === './companion-ipc.cjs') {
        return {
          registerCompanionIpc: () => ({
            client: {
              getState: () => ({ hasCredential: true, enabled: true, pendingRequestId: null }),
              send: async (text) => {
                v3Sent.push(text);
                return { ok: true, text: '陪伴收到文字了', turnId: 'turn_' + 'b'.repeat(32), validation: 'accepted', degraded: false };
              },
              resume: async () => ({ kind: 'idle' }),
            },
            dispose() {},
          }),
        };
      }
      if (name === './pet-state-config.cjs') {
        return {
          createPetStateConfigStore: () => ({
            getPublic: () => ({ enabled: false, hasCredential: false }),
            getConnection: () => ({ enabled: false }),
            save() {},
          }),
        };
      }
      if (name === './pet-state-client.cjs') {
        return {
          createPetStateClient: (options) => fromApp(name).createPetStateClient({
            ...options,
            fetchImpl: async () => { throw new Error('network disabled'); },
          }),
        };
      }
      return fromApp(name);
    },
    __dirname: path.dirname(mainPath),
    __filename: mainPath,
    process: {
      env: {},
      argv: ['fixture-electron', ...(petId === 'yaya' ? [] : [`--pet=${petId}`])],
      execPath: 'C:\\Fixture\\electron.exe',
    },
    Buffer, URL, URLSearchParams, FormData, Blob, AbortController, Uint8Array, Response, TextDecoder, console,
    setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {},
    fetch: fetchImpl || globalThis.fetch,
  };

  vm.runInNewContext(fs.readFileSync(mainPath, 'utf8'), context, { filename: mainPath });
  for (let i = 0; i < 6; i++) await new Promise(setImmediate);

  return {
    app,
    ipcMain,
    handlers,
    windows,
    trayMenus,
    appUserModelIds,
    loginItemGetCalls,
    loginItemSetCalls,
    spawnCalls,
    v3Sent,
    files,
  };
}

test('P1 #1: 外测打包脚本包含 4 个运行模块存在性自检与磁盘源码齐全', () => {
  const makeExeSrc = fs.readFileSync(path.join(ROOT, 'tools', 'make-exe.mjs'), 'utf8');
  for (const rel of [
    'electron/standalone-stream.cjs',
    'electron/model-catalog.cjs',
    'app/lib/ImageAttach.js',
    'app/lib/CompanionTimer.js',
  ]) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `缺少文件: ${rel}`);
    assert.ok(makeExeSrc.includes(rel), `make-exe.mjs --share 校验清单应包含 ${rel}`);
  }
  assert.match(makeExeSrc, /missingRuntime\.length > 0/);
});

test('P1 #2: 空配置首次保存独立 AI 立即生效且不走 SSH；已有桥接配置保持原后端', async () => {
  const aiRequests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      aiRequests.push({ url: req.url, body: JSON.parse(body || '{}') });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '直连成功' } }] }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    // 1) 空配置启动（无 config.local.json）
    const s = await bootMain({ petId: 'yaya', initialLocalCfg: null });
    const launcher = s.windows[0];
    const event = { sender: launcher.webContents, senderFrame: launcher.webContents.mainFrame };

    const stBefore = await s.handlers.get('pet:backend-state')(event);
    assert.equal(stBefore.backend, 'standalone');
    assert.equal(stBefore.standaloneEnabled, true);

    const saveRes = await s.handlers.get('pet:standalone-save')(event, {
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: 'fake-key-123',
      model: 'mock-model',
    });
    assert.equal(saveRes.ok, true);

    const stAfter = await s.handlers.get('pet:backend-state')(event);
    assert.equal(stAfter.backend, 'standalone');
    assert.equal(stAfter.standaloneEnabled, true);

    const spawnCountBeforeSay = s.spawnCalls.filter((c) => /ssh/i.test(String(c.cmd))).length;
    const sayRes = await s.handlers.get('pet:say')(event, { text: '你好呀', streamId: 's-first' });
    const spawnCountAfterSay = s.spawnCalls.filter((c) => /ssh/i.test(String(c.cmd))).length;

    assert.equal(sayRes.ok, true);
    assert.equal(sayRes.reply, '直连成功');
    assert.equal(aiRequests.length, 1);
    assert.equal(spawnCountAfterSay - spawnCountBeforeSay, 0, '独立模式下不应拉起任何 ssh 进程');

    // 2) 已有 consoleToken 的老桥接配置，即使保存 standalone 字段也不应把 dsh 劫持成 standalone
    const bridgeBoot = await bootMain({
      petId: 'yaya',
      initialLocalCfg: { consoleToken: 'legacy-console-token', backend: 'dsh' },
    });
    const stBridge = await bridgeBoot.handlers.get('pet:backend-state')({
      sender: bridgeBoot.windows[0].webContents,
      senderFrame: bridgeBoot.windows[0].webContents.mainFrame,
    });
    assert.equal(stBridge.backend, 'dsh');
    assert.equal(stBridge.standaloneEnabled, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('P2 #3: 陪伴设备模式拦截纯图与图文，纯文字正常送达，且前端先拦截不丢草稿', async () => {
  const s = await bootMain({
    petId: 'yaya',
    initialLocalCfg: { backend: 'unified' },
  });
  const launcher = s.windows[0];
  const event = { sender: launcher.webContents, senderFrame: launcher.webContents.mainFrame };
  const fakeImg = [{ dataUrl: 'data:image/png;base64,iVBORw0KGgo=', name: 'a.png' }];

  const pureImg = await s.handlers.get('pet:say')(event, { text: '', images: fakeImg });
  assert.equal(pureImg.ok, false);
  assert.equal(s.v3Sent.length, 0);

  const imgAndText = await s.handlers.get('pet:say')(event, { text: '这张图里有什么？', images: fakeImg });
  assert.equal(imgAndText.ok, false);
  assert.match(imgAndText.error, /文字|独立 AI/);
  assert.equal(s.v3Sent.length, 0, '图文时不应悄悄丢弃图片而只把文字发到陪伴设备');

  const pureText = await s.handlers.get('pet:say')(event, { text: '纯文字消息', images: [] });
  assert.equal(pureText.ok, true);
  assert.deepEqual(s.v3Sent, ['纯文字消息']);

  const rendererSrc = fs.readFileSync(path.join(ROOT, 'app', 'main.js'), 'utf8');
  assert.match(rendererSrc, /if \(imgs\.length > 0 && currentBackendMode && currentBackendMode !== 'standalone'\)/);
});

test('P2 #4: 同一条流式先吐正文后报错，无论单块或多块分片结果一致且不写入完整成功历史', async () => {
  const payload =
    'data: {"choices":[{"delta":{"content":"先说一半正文"}}]}\n\n' +
    'data: {"error":{"message":"upstream quota exceeded"}}\n\n';

  function makeResponseFromChunks(chunks) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        for (const c of chunks) controller.enqueue(encoder.encode(c));
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
  }

  const deltasSingle = [];
  const resSingle = await readChatCompletionResponse(makeResponseFromChunks([payload]), {
    onDelta: (d) => deltasSingle.push(d),
  });

  const splitAt = payload.indexOf('\n\ndata: {"error"');
  const deltasSplit = [];
  const resSplit = await readChatCompletionResponse(
    makeResponseFromChunks([payload.slice(0, splitAt + 2), payload.slice(splitAt + 2)]),
    { onDelta: (d) => deltasSplit.push(d) },
  );

  assert.deepEqual(resSingle, resSplit);
  assert.equal(resSingle.ok, false);
  assert.equal(resSingle.reply, '先说一半正文');
  assert.match(resSingle.error, /upstream quota exceeded/);
  assert.deepEqual(deltasSingle, ['先说一半正文']);
  assert.deepEqual(deltasSplit, ['先说一半正文']);

  // 验证主进程 standaloneReply 在流式报错时不将半截内容当作成功回合写入历史
  const mainCjs = fs.readFileSync(path.join(ROOT, 'electron', 'main.cjs'), 'utf8');
  assert.match(mainCjs, /if \(!parsed\.ok\) \{\s*STANDALONE_HISTORY\.pop\(\)/);
  assert.match(mainCjs, /partialReply/);
});

test('P2 #5: 兼容接口返回 text/plain 包装的合法 JSON 时与 application/json 返回一致正文', async () => {
  const jsonBody = JSON.stringify({ choices: [{ message: { content: '兼容文本类型JSON成功' } }] });
  let mode = 'json';
  const server = http.createServer((_req, res) => {
    if (mode === 'sse') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.end('data: {"choices":[{"delta":{"content":"标准SSE流"}}]}\n\ndata: [DONE]\n\n');
      return;
    }
    if (mode === 'json') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(jsonBody);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(jsonBody);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    mode = 'sse';
    const rSse = await readChatCompletionResponse(await fetch(`http://127.0.0.1:${port}/`, { method: 'POST' }));
    assert.equal(rSse.ok, true);
    assert.equal(rSse.streamed, true);
    assert.equal(rSse.reply, '标准SSE流');

    mode = 'json';
    const rJson = await readChatCompletionResponse(await fetch(`http://127.0.0.1:${port}/`, { method: 'POST' }));
    mode = 'text_json';
    const rTextJson = await readChatCompletionResponse(await fetch(`http://127.0.0.1:${port}/`, { method: 'POST' }));

    assert.equal(rJson.ok, true);
    assert.equal(rJson.streamed, false);
    assert.equal(rJson.reply, '兼容文本类型JSON成功');
    assert.deepEqual(rTextJson, rJson);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('P2 #6: 失败图片淘汰释放缓存，大图缩放前不再全量转 Base64，纯图支持重试', async () => {
  // 1) 历史淘汰触发 onEvict 清理 retryPayloads
  const retryMap = new Map();
  const store = createChatStore({
    maxItems: 30,
    onEvict(evicted) {
      for (const item of evicted) retryMap.delete(item.id);
    },
  });
  const errEntry = store.append({ role: 'error', text: '发送图片失败', retryText: '' });
  retryMap.set(errEntry.id, { text: '', images: [{ dataUrl: 'data:image/jpeg;base64,abc' }] });
  assert.equal(retryMap.size, 1);

  for (let i = 0; i < 30; i++) {
    store.append({ role: 'user', text: `后续消息-${i}` });
  }
  assert.equal(retryMap.size, 0, '旧错误行被 30 条上限淘汰后，关联图片缓存应随之释放');

  // 2) 大图在 createImageBitmap 下先缩放再导出 JPEG，0 次预读原图 DataURL
  let readDataUrlCalls = 0;
  let closed = false;
  let drawnDims = null;
  const jpegResult = await compressImageFile(
    { size: 5 * 1024 * 1024, type: 'image/png', name: '4k.png' },
    {
      createImageBitmap: async () => ({
        width: 3840,
        height: 2160,
        close() { closed = true; },
      }),
      readFileAsDataUrl: async () => {
        readDataUrlCalls += 1;
        return 'data:image/png;base64,FULL';
      },
      createCanvas: () => {
        const c = {
          width: 0,
          height: 0,
          getContext: () => ({
            drawImage(_src, _x, _y, w, h) { drawnDims = { w, h }; },
          }),
          toDataURL: (mime) => `data:${mime};base64,SCALED`,
        };
        return c;
      },
    },
  );
  assert.equal(readDataUrlCalls, 0, '大图缩放路径不应预读原图 Base64');
  assert.equal(closed, true);
  assert.deepEqual(drawnDims, { w: 1280, h: 720 });
  assert.equal(jpegResult, 'data:image/jpeg;base64,SCALED');

  // 3) 小图仍直接保留原始 DataURL
  readDataUrlCalls = 0;
  const smallResult = await compressImageFile(
    { size: 50 * 1024, type: 'image/png', name: 'small.png' },
    {
      createImageBitmap: async () => ({ width: 300, height: 200, close() {} }),
      readFileAsDataUrl: async () => {
        readDataUrlCalls += 1;
        return 'data:image/png;base64,SMALL';
      },
    },
  );
  assert.equal(readDataUrlCalls, 1);
  assert.equal(smallResult, 'data:image/png;base64,SMALL');

  // 4) app/main.js 允许仅有 retryPayloads 的错误行触发重发
  const rendererSrc = fs.readFileSync(path.join(ROOT, 'app', 'main.js'), 'utf8');
  assert.match(rendererSrc, /const hasRetryPayload = retryPayloads\.has\(item\.id\);\s*if \(item\.role === 'error' && \(item\.retryText \|\| hasRetryPayload\)\)/);
});

test('P2 #7 & #8: 管理器不覆写 launcher.skip、识别缺失模型、真实等待换装与退出确认', () => {
  const managerCjs = fs.readFileSync(path.join(ROOT, 'electron', 'manager.cjs'), 'utf8');
  const managerJs = fs.readFileSync(path.join(ROOT, 'app', 'manager.js'), 'utf8');

  assert.equal(/skip:\s*true/.test(managerCjs), false, 'saveLauncherForm 不应强写 skip: true');
  assert.match(managerCjs, /isFormInstalled\(ROOT,\s*formKey\)/);
  assert.match(managerCjs, /if \(action === 'quit'\)\s*\{\s*return await waitUntil\(id,\s*st => st\.state === 'off'/);
  assert.equal(/\['loading',\s*'running',\s*'error'\]\.includes\(st\.state\)/.test(managerCjs), false, '离线启动/换装不应把 loading 或 error 当作成功');
  assert.match(managerJs, /function isFormInstalled\(/);
  assert.match(managerJs, /disabled:\s*isBusy \|\| !installed/);

  // 使用只放了 1 套 PMX 的临时 model 目录验证 isFormInstalled 精确识别
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-catalog-partial-'));
  try {
    const redParts = FORM_CATALOG_BY_KEY.red.relParts;
    const redPath = path.join(tmpRoot, 'model', ...redParts);
    fs.mkdirSync(path.dirname(redPath), { recursive: true });
    fs.writeFileSync(redPath, 'dummy-pmx');

    assert.equal(isFormInstalled(tmpRoot, 'red'), true);
    for (const key of Object.keys(FORM_CATALOG_BY_KEY)) {
      if (key === 'red') continue;
      assert.equal(isFormInstalled(tmpRoot, key), false, `未放置 PMX 的 ${key} 应返回 false`);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('P2 #9: 四角色实例拥有各自独立的 AppUserModelId 与 Windows 自启注册表项 name', async () => {
  const seenAppIds = new Set();
  const seenNames = new Set();
  for (const [petId, expectedId] of [
    ['yaya', 'denia.yaya.pet'],
    ['aimisi', 'denia.aimisi.pet'],
    ['sigrid', 'denia.sigrid.pet'],
    ['lily', 'denia.lily.pet'],
  ]) {
    const s = await bootMain({ petId });
    assert.ok(s.appUserModelIds.includes(expectedId), `${petId} 应设置 AppUserModelId=${expectedId}`);
    seenAppIds.add(expectedId);

    const lastTray = s.trayMenus[s.trayMenus.length - 1] || [];
    const startupItem = lastTray.find((item) => item && item.label === '开机自动出现');
    assert.ok(startupItem, `${petId} 托盘菜单应有开机自动出现选项`);
    startupItem.click({ checked: true });

    const setCall = s.loginItemSetCalls[s.loginItemSetCalls.length - 1];
    assert.equal(setCall.openAtLogin, true);
    assert.equal(setCall.name, expectedId, `${petId} 应传递独立 name 以防互相覆盖`);
    seenNames.add(setCall.name);
    assert.ok(setCall.args.includes(`--pet=${petId}`), `${petId} 开机自启应显式携带 --pet=${petId} 以避免误开总控台`);
  }
  assert.equal(seenAppIds.size, 4);
  assert.equal(seenNames.size, 4);
});

test('P2 #10: 休眠跨过专注与休息两阶段时按原截止时间补算，手动暂停不受影响', () => {
  const timer = createCompanionTimer();
  const t0 = 1_000_000;
  timer.startFocus({ focusMin: 25, breakMin: 5, now: t0, formKey: 'red' });

  // 1) 睡过专注结尾但仍在休息期：第 26 分钟唤醒 → 休息剩余 4 分钟
  const r26 = timer.tick(t0 + 26 * 60000, 'red');
  assert.equal(r26.state.phase, 'break');
  assert.equal(r26.state.remainingMs, 4 * 60000);
  assert.equal(r26.state.remainingText, '04:00');
  assert.equal(r26.events.map((e) => e.type).join(','), 'focus_done');

  // 2) 重新开始 25+5，第 31 分钟唤醒（跨越两阶段）→ 应直接回到 idle 且不重开 05:00 休息
  const timer2 = createCompanionTimer();
  timer2.startFocus({ focusMin: 25, breakMin: 5, now: t0, formKey: 'red' });
  const r31 = timer2.tick(t0 + 31 * 60000, 'red');
  assert.equal(r31.state.phase, 'idle');
  assert.equal(r31.state.remainingMs, 0);
  assert.equal(r31.state.completedCycles, 1);
  assert.deepEqual(r31.events.map((e) => e.type), ['focus_done', 'break_done']);

  // 3) 手动暂停仍保留剩余时间，跨越长时间后再继续不会误结束
  const timer3 = createCompanionTimer();
  timer3.startFocus({ focusMin: 25, breakMin: 5, now: t0, formKey: 'red' });
  timer3.togglePause(t0 + 10 * 60000); // 剩 15:00
  const pausedTick = timer3.tick(t0 + 90 * 60000, 'red');
  assert.equal(pausedTick.state.phase, 'focus');
  assert.equal(pausedTick.state.paused, true);
  assert.equal(pausedTick.state.remainingText, '15:00');
  const resumed = timer3.togglePause(t0 + 90 * 60000);
  assert.equal(resumed.phase, 'focus');
  assert.equal(resumed.paused, false);
  assert.equal(resumed.remainingText, '15:00');
});

test('洁净目录布局：entry.cjs 默认进总控台，resolveModelRoot 兼容开发目录与 runtime/resources/app 外置 model/', () => {
  const entryPath = path.join(ROOT, 'electron', 'entry.cjs');
  const entryCode = fs.readFileSync(entryPath, 'utf8');
  const routeFor = (argv, env = {}) => {
    let target = '';
    vm.runInNewContext(entryCode, {
      process: { argv: ['denia-runtime.exe', ...argv], env },
      require(id) { target = id; return {}; },
    }, { filename: entryPath });
    return target;
  };
  assert.equal(routeFor([]), './manager.cjs');
  assert.equal(routeFor(['--pet-manager']), './manager.cjs');
  assert.equal(routeFor(['--pet=yaya']), './main.cjs');
  assert.equal(routeFor(['--pet=aimisi']), './main.cjs');
  assert.equal(routeFor(['--manager-action=start']), './main.cjs');
  assert.equal(routeFor([], { PET_STANDALONE_SELFTEST: '1' }), './main.cjs');

  const tmpBundle = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-clean-bundle-'));
  try {
    const cleanApp = path.join(tmpBundle, 'runtime', 'resources', 'app');
    const bundleModel = path.join(tmpBundle, 'model');
    fs.mkdirSync(cleanApp, { recursive: true });
    fs.mkdirSync(bundleModel, { recursive: true });
    assert.equal(resolveModelRoot(cleanApp), bundleModel);

    const devApp = path.join(tmpBundle, 'dev');
    const devModel = path.join(devApp, 'model');
    fs.mkdirSync(devModel, { recursive: true });
    assert.equal(resolveModelRoot(devApp), devModel);
  } finally {
    fs.rmSync(tmpBundle, { recursive: true, force: true });
  }
});
