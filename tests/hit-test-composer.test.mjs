import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';

import {
  DEFAULT_ALPHA_THRESHOLD,
  isPointInRect,
  cssToFramebufferSampleBox,
  maxAlphaInBuffer,
  evaluateHitTest,
  createHoverControlController,
} from '../app/lib/HitTest.js';
import {
  FORM_UI_THEMES,
  getRoleUiMeta,
  classifyComposerKeydown,
  createChatStore,
} from '../app/lib/ComposerState.js';

const require = createRequire(import.meta.url);
const mainPath = path.resolve(import.meta.dirname, '../electron/main.cjs');

test('cssToFramebufferSampleBox maps across 1x/1.25x/1.5x/2x DPR and clamps boundaries', () => {
  assert.deepEqual(
    cssToFramebufferSampleBox({ x: 0, y: 0, viewportWidth: 360, viewportHeight: 480, bufferWidth: 360, bufferHeight: 480 }),
    { x: 0, y: 478, width: 2, height: 2 },
  );
  assert.deepEqual(
    cssToFramebufferSampleBox({ x: 180, y: 240, viewportWidth: 360, viewportHeight: 480, bufferWidth: 450, bufferHeight: 600 }),
    { x: 224, y: 299, width: 3, height: 3 },
  );
  assert.deepEqual(
    cssToFramebufferSampleBox({ x: 100, y: 100, viewportWidth: 360, viewportHeight: 480, bufferWidth: 540, bufferHeight: 720 }),
    { x: 149, y: 569, width: 3, height: 3 },
  );
  assert.deepEqual(
    cssToFramebufferSampleBox({ x: 359, y: 479, viewportWidth: 360, viewportHeight: 480, bufferWidth: 720, bufferHeight: 960 }),
    { x: 717, y: 1, width: 3, height: 3 },
  );
  assert.equal(
    cssToFramebufferSampleBox({ x: -1, y: 10, viewportWidth: 360, viewportHeight: 480, bufferWidth: 720, bufferHeight: 960 }),
    null,
  );
  assert.equal(
    cssToFramebufferSampleBox({ x: 360, y: 10, viewportWidth: 360, viewportHeight: 480, bufferWidth: 720, bufferHeight: 960 }),
    null,
  );
});

test('maxAlphaInBuffer extracts peak alpha from 3x3 RGBA buffer', () => {
  const buf = new Uint8Array(36);
  buf[3] = 5;
  buf[19] = 140;
  buf[35] = 40;
  assert.equal(maxAlphaInBuffer(buf, 9), 140);
  assert.equal(maxAlphaInBuffer(buf, 0), 0);
});

test('evaluateHitTest separates transparent pixels, visible DOM, and capture lock', () => {
  assert.equal(isPointInRect({ x: 10, y: 10 }, { x: 10, y: 10, w: 0, h: 10 }), false);

  const empty = evaluateHitTest({
    cursor: { x: 20, y: 20 },
    domRects: [{ kind: 'composer', rect: { x: 10, y: 400, w: 340, h: 70 } }],
    sampleAlpha: () => DEFAULT_ALPHA_THRESHOLD,
  });
  assert.deepEqual(empty, {
    interactive: false,
    lock: false,
    hitKind: 'empty',
    hitPet: false,
    hitControl: false,
    maxAlpha: DEFAULT_ALPHA_THRESHOLD,
  });

  const pet = evaluateHitTest({
    cursor: { x: 180, y: 200 },
    domRects: [{ kind: 'composer', rect: { x: 10, y: 400, w: 340, h: 70 } }],
    sampleAlpha: () => DEFAULT_ALPHA_THRESHOLD + 1,
  });
  assert.deepEqual(pet, {
    interactive: true,
    lock: false,
    hitKind: 'pet',
    hitPet: true,
    hitControl: false,
    maxAlpha: DEFAULT_ALPHA_THRESHOLD + 1,
  });

  const comp = evaluateHitTest({
    cursor: { x: 50, y: 430 },
    domRects: [{ kind: 'composer', rect: { x: 10, y: 400, w: 340, h: 70 } }],
    sampleAlpha: () => 0,
  });
  assert.equal(comp.interactive, true);
  assert.equal(comp.hitKind, 'composer');
  assert.equal(comp.hitControl, false);

  const locked = evaluateHitTest({
    cursor: null,
    captureLock: true,
    domRects: [],
    sampleAlpha: () => 0,
  });
  assert.deepEqual(locked, {
    interactive: true,
    lock: true,
    hitKind: 'capture',
    hitPet: false,
    hitControl: false,
    maxAlpha: 0,
  });
});

test('createHoverControlController keeps slider hidden on empty canvas and hides after grace delay', () => {
  const ctl = createHoverControlController({ hideDelayMs: 260 });
  assert.deepEqual(ctl.update({ hitPet: false, hitControl: false, inWindow: true, now: 100 }), { visible: false, scheduleInMs: 0 });
  assert.deepEqual(ctl.update({ hitPet: true, hitControl: false, inWindow: true, now: 200 }), { visible: true, scheduleInMs: 0 });

  const grace = ctl.update({ hitPet: false, hitControl: false, inWindow: true, now: 300 });
  assert.equal(grace.visible, true);
  assert.equal(grace.scheduleInMs, 260);

  assert.deepEqual(ctl.update({ hitPet: false, hitControl: true, inWindow: true, now: 420 }), { visible: true, scheduleInMs: 0 });
  ctl.update({ hitPet: false, hitControl: false, inWindow: true, now: 500 });
  assert.deepEqual(ctl.update({ hitPet: false, hitControl: false, inWindow: true, now: 760 }), { visible: false, scheduleInMs: 0 });

  ctl.update({ hitPet: true, hitControl: false, inWindow: true, now: 800 });
  assert.deepEqual(ctl.update({ hitPet: false, hitControl: false, inWindow: true, composerOpen: true, now: 810 }), { visible: false, scheduleInMs: 0 });
  ctl.force(true);
  assert.equal(ctl.isVisible(), true);
  assert.deepEqual(ctl.update({ hitPet: false, hitControl: false, inWindow: false, now: 820 }), { visible: false, scheduleInMs: 0 });
});

test('ComposerState covers all 9 role themes, IME/Enter/Shift+Enter/ArrowUp/Down, and chat history', () => {
  for (const key of ['red', 'blue', 'solar5', 'white', 'aimisi', 'sigrid', 'lily', 'lily_nurse', 'lily_tights']) {
    const meta = getRoleUiMeta(key);
    assert.ok(FORM_UI_THEMES[key]);
    assert.ok(meta.roleName && meta.accent && meta.accentBtn);
  }
  assert.equal(getRoleUiMeta('unknown', 'lily').roleName, '莉莉');

  assert.equal(classifyComposerKeydown({ key: 'Enter', isComposing: true }), 'ignore');
  assert.equal(classifyComposerKeydown({ key: 'Enter', keyCode: 229 }), 'ignore');
  assert.equal(classifyComposerKeydown({ key: 'Enter', shiftKey: false }), 'send');
  assert.equal(classifyComposerKeydown({ key: 'Enter', shiftKey: true }), 'newline');
  assert.equal(classifyComposerKeydown({ key: 'Escape' }), 'close');
  assert.equal(classifyComposerKeydown({ key: 'ArrowUp', value: '', selectionStart: 0, selectionEnd: 0 }), 'history-prev');
  assert.equal(classifyComposerKeydown({ key: 'ArrowUp', value: 'abc', selectionStart: 2, selectionEnd: 2 }), 'noop');
  assert.equal(classifyComposerKeydown({ key: 'ArrowDown', value: 'abc', selectionStart: 3, selectionEnd: 3 }), 'history-next');

  const backing = new Map();
  const storage = {
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    setItem: (k, v) => backing.set(k, String(v)),
  };
  const store = createChatStore({ storage, storageKey: 'test.chat', maxItems: 3, maxSent: 2 });
  store.append({ role: 'user', text: 'first' });
  store.recordSent('first');
  store.append({ role: 'pet', text: 'reply 1' });
  store.append({ role: 'user', text: 'second' });
  store.recordSent('second');
  store.append({ role: 'pet', text: 'reply 2' });
  assert.equal(store.getItems().length, 3);
  assert.equal(store.getItems()[0].text, 'reply 1');

  assert.equal(store.recallPrev('draft'), 'second');
  assert.equal(store.recallPrev('second'), 'first');
  assert.equal(store.recallNext(), 'second');
  assert.equal(store.recallNext(), 'draft');

  const reloaded = createChatStore({ storage, storageKey: 'test.chat', maxItems: 3, maxSent: 2 });
  assert.equal(reloaded.getItems().length, 3);
  assert.equal(reloaded.recallPrev(''), 'second');
  reloaded.clear();
  assert.equal(reloaded.getItems().length, 0);
});

test('main.cjs applyHitTest ignores coarse hitRect/control, forwards local cursor, and honors captureLock', async () => {
  const app = new EventEmitter();
  const ipcMain = new EventEmitter();
  const powerMonitor = new EventEmitter();
  const intervals = [];
  const windows = [];
  const ignoreCalls = [];
  const sentCursor = [];
  let cursorPoint = { x: 150, y: 150 };

  Object.assign(app, {
    commandLine: { appendSwitch() {} },
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    quit() {},
    setAppUserModelId() {},
    getPath: () => 'D:/fixture/userdata',
    setPath() {},
    getLoginItemSettings: () => ({ openAtLogin: false }),
  });
  ipcMain.handle = () => {};
  ipcMain.removeHandler = () => {};

  class FakeWindow extends EventEmitter {
    constructor() {
      super();
      this.webContents = new EventEmitter();
      this.webContents.mainFrame = { url: '' };
      this.webContents.send = (channel, payload) => {
        if (channel === 'pet:cursor') sentCursor.push(structuredClone(payload));
      };
      windows.push(this);
    }
    loadURL(url) { this.webContents.mainFrame.url = url; return Promise.resolve(); }
    isDestroyed() { return false; }
    show() {}
    showInactive() {}
    focus() {}
    isVisible() { return true; }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setIgnoreMouseEvents(ignore, opts) { ignoreCalls.push({ ignore, opts: structuredClone(opts || null) }); }
    getPosition() { return [100, 100]; }
    getBounds() { return { x: 100, y: 100, width: 360, height: 480 }; }
  }
  class FakeTray extends EventEmitter { setToolTip() {} setContextMenu() {} }

  const electron = {
    app,
    BrowserWindow: FakeWindow,
    Tray: FakeTray,
    ipcMain,
    powerMonitor,
    Menu: { buildFromTemplate: () => ({}) },
    nativeImage: { createEmpty: () => ({}) },
    protocol: { registerSchemesAsPrivileged() {}, handle() {} },
    session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
    globalShortcut: { register() {}, unregisterAll() {} },
    safeStorage: {},
    screen: {
      on() {},
      getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
      getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
      getCursorScreenPoint: () => cursorPoint,
    },
  };
  const fakeFs = {
    readFileSync: () => { throw new Error('missing'); },
    existsSync: () => false,
    mkdirSync() {},
    writeFileSync() {},
  };

  const context = {
    require(name) {
      if (name === 'electron') return electron;
      if (name === './role-registry.cjs') return { ...require(path.join(path.dirname(mainPath), 'role-registry.cjs')), announce: () => ({ close() {} }) };
      if (name === 'node:fs') return fakeFs;
      if (name === 'node:child_process') return { spawn: () => new EventEmitter() };
      return require(name.startsWith('.') ? path.join(path.dirname(mainPath), name) : name);
    },
    __dirname: path.dirname(mainPath),
    __filename: mainPath,
    process: { env: {}, argv: ['fixture-electron', '--pet=yaya'], execPath: 'fixture-electron.exe' },
    Buffer, URL, URLSearchParams, FormData, Blob, AbortController, Uint8Array, Response, console,
    setTimeout, clearTimeout,
    setInterval(fn, ms) {
      intervals.push({ fn, ms });
      return intervals.length;
    },
    clearInterval() {},
    fetch: async () => ({ ok: false, json: async () => ({}) }),
  };

  vm.runInNewContext(fs.readFileSync(mainPath, 'utf8'), context, { filename: mainPath });
  for (let i = 0; i < 4; i++) await new Promise(setImmediate);

  const launcher = windows[0];
  ipcMain.emit('pet:launcher-launch', { sender: launcher.webContents, senderFrame: launcher.webContents.mainFrame }, {});
  const hitLoop = intervals.find((x) => x.ms === 32);
  assert.ok(hitLoop, '32ms hit-test loop registered');

  // Coarse bounding rect covering the whole window must NOT override pixel transparency.
  ignoreCalls.length = 0;
  ipcMain.emit('pet:hit-rect', {}, {
    x: 0, y: 0, w: 360, h: 480,
    control: { x: 0, y: 0, w: 360, h: 480 },
  });
  hitLoop.fn();
  assert.equal(ignoreCalls.length, 0);
  assert.deepEqual(sentCursor.at(-1), { x: 50, y: 50 });

  ipcMain.emit('pet:set-interactive', {}, { interactive: true, lock: false });
  assert.deepEqual(ignoreCalls.at(-1), { ignore: false, opts: null });
  ipcMain.emit('pet:set-interactive', {}, { interactive: false, lock: false });
  assert.deepEqual(ignoreCalls.at(-1), { ignore: true, opts: { forward: true } });

  // Stays transparent on subsequent 32ms ticks even inside coarse hitRect.
  ignoreCalls.length = 0;
  hitLoop.fn();
  assert.equal(ignoreCalls.length, 0);

  // Leaving window resets cursor to null.
  cursorPoint = { x: 20, y: 20 };
  hitLoop.fn();
  assert.equal(sentCursor.at(-1), null);

  // Capture lock keeps window interactive even outside bounds until released.
  ipcMain.emit('pet:set-interactive', {}, { interactive: true, lock: true });
  hitLoop.fn();
  assert.deepEqual(ignoreCalls.at(-1), { ignore: false, opts: null });
  ipcMain.emit('pet:set-interactive', {}, { interactive: false, lock: false });
  hitLoop.fn();
  assert.deepEqual(ignoreCalls.at(-1), { ignore: true, opts: { forward: true } });

  app.emit('will-quit');
});
