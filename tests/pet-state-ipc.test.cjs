const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { registerPetStateIpc, isLocalWindowFrame, validatePanelRect, containsRect } = require('../electron/pet-state-ipc.cjs');

function windowAt(url) {
  const sent = [];
  const wc = { mainFrame: { url }, send: (...args) => sent.push(args) };
  return { webContents: wc, sent, isDestroyed: () => false, getContentBounds: () => ({ width: 660, height: 860 }) };
}
function setup() {
  const ipcMain = new EventEmitter();
  const handlers = new Map();
  ipcMain.handle = (name, fn) => handlers.set(name, fn);
  ipcMain.removeHandler = (name) => handlers.delete(name);
  const launcher = windowAt('denia://app/launcher.html');
  const pet = windowAt('denia://app/index.html?pet=yaya');
  const state = { connection: 'connected', snapshot: null };
  let saves = 0, connects = 0, rect;
  const client = {
    getState: () => structuredClone(state),
    configure: () => {}, connect: async () => { connects++; return state; },
    disconnect: () => {}, refresh: async () => state,
  };
  const store = {
    getPublic: () => ({ enabled: true, hasCredential: true }),
    getConnection: () => ({ enabled: true, credential: 'fake-device-secret' }),
    save: () => { saves++; return store.getPublic(); },
  };
  const api = registerPetStateIpc({ ipcMain, client, store, getLauncherWindow: () => launcher, getPetWindow: () => pet, onPanelRect: (r) => { rect = r; } });
  const event = (win) => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
  return { api, ipcMain, handlers, launcher, pet, store, client, event, state, get saves() { return saves; }, get connects() { return connects; }, get rect() { return rect; } };
}

test('only the known launcher top frame can read or save device configuration', async () => {
  const s = setup();
  const save = s.handlers.get('pet:state-sync-save');
  assert.equal((await save(s.event(s.pet), {})).ok, false);
  assert.equal((await save({ ...s.event(s.launcher), senderFrame: { url: 'denia://app/launcher.html' } }, {})).ok, false);
  const other = windowAt('denia://app/launcher.html');
  assert.equal((await save(s.event(other), {})).ok, false);
  assert.equal(s.saves, 0);
  assert.equal((await save(s.event(s.launcher), {})).ok, true);
  assert.equal(s.saves, 1);
  assert.equal(s.connects, 0, 'saving must not start a second connection behind the Connect button');
  const config = await s.handlers.get('pet:state-sync-config')(s.event(s.launcher));
  assert.equal(config.hasCredential, true);
  assert.ok(!JSON.stringify(config).includes('fake-device-secret'));
});

test('navigated, malformed and remote frames cannot use the connection', async () => {
  const s = setup();
  const state = s.handlers.get('pet:state-sync-state');
  for (const url of ['https://app/launcher.html', 'denia://else/launcher.html', 'denia://app:99/launcher.html', 'denia://app/settings.html', 'denia://user@app/launcher.html']) {
    s.launcher.webContents.mainFrame.url = url;
    assert.equal((await state(s.event(s.launcher))).ok, false, url);
  }
  assert.equal(isLocalWindowFrame({}, s.launcher, '/launcher.html'), false);
});

test('pet can read/refresh state but cannot reconnect after authentication failure', async () => {
  const s = setup();
  assert.equal((await s.handlers.get('pet:state-sync-state')(s.event(s.pet))).connection, 'connected');
  assert.equal((await s.handlers.get('pet:state-sync-refresh')(s.event(s.pet))).ok, true);
  assert.equal((await s.handlers.get('pet:state-sync-connect')(s.event(s.pet))).ok, false);
  assert.equal(s.connects, 0);
});

test('configuration errors are redacted and never reflected into the renderer', async () => {
  const s = setup();
  s.store.save = () => { throw new Error('fake-device-secret /private/path'); };
  const result = await s.handlers.get('pet:state-sync-save')(s.event(s.launcher), {});
  assert.equal(result.ok, false);
  assert.ok(!JSON.stringify(result).includes('fake-device-secret'));
  assert.ok(!JSON.stringify(result).includes('/private/path'));
});

test('saved disable never needs decryption; unreadable replacement stops the old connection', async () => {
  const s = setup();
  let disconnected = 0, configured;
  s.client.configure = (config) => { configured = config; };
  s.client.disconnect = () => { disconnected++; };
  s.store.getConnection = () => { throw new Error('cannot decrypt fake secret'); };
  s.store.save = () => ({ enabled: false, hasCredential: true });
  const save = s.handlers.get('pet:state-sync-save');
  assert.equal((await save(s.event(s.launcher), {})).ok, true);
  assert.deepEqual(configured, { enabled: false });
  s.store.save = () => ({ enabled: true, hasCredential: true });
  assert.equal((await save(s.event(s.launcher), {})).ok, false);
  assert.equal(disconnected, 1);
});

test('broadcast only targets the known local pages; dispose removes handlers', () => {
  const s = setup();
  s.api.broadcast(s.state);
  assert.equal(s.launcher.sent.length, 1);
  assert.equal(s.pet.sent.length, 1);
  s.pet.webContents.mainFrame.url = 'https://example.invalid/';
  s.api.broadcast(s.state);
  assert.equal(s.pet.sent.length, 1);
  assert.equal(s.launcher.sent.length, 2);
  s.api.dispose();
  assert.equal(s.handlers.size, 0);
  assert.equal(s.ipcMain.listenerCount('pet:state-sync-hit-rect'), 0);
});

test('panel hit rectangles are separate, bounded and accepted only from pet top frame', () => {
  const s = setup(), rect = { x: 8, y: 8, w: 200, h: 120 };
  s.ipcMain.emit('pet:state-sync-hit-rect', s.event(s.launcher), rect);
  assert.equal(s.rect, undefined);
  s.ipcMain.emit('pet:state-sync-hit-rect', s.event(s.pet), rect);
  assert.deepEqual(s.rect, rect);
  assert.equal(containsRect(s.rect, 20, 20), true);
  assert.equal(containsRect(s.rect, 400, 20), false);
  for (const invalid of [{ ...rect, w: Infinity }, { ...rect, x: -1 }, { ...rect, h: 2000 }, {}]) assert.equal(validatePanelRect(invalid, { width: 660, height: 860 }), null);
  s.ipcMain.emit('pet:state-sync-hit-rect', s.event(s.pet), null);
  assert.equal(s.rect, null);
});
