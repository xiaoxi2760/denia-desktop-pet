// Boot the real application main in a VM; all OS/config/service boundaries are fake.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { EventEmitter } = require('node:events');
const main = path.resolve(__dirname, '../electron/main.cjs');
const fromApp = createRequire(main);

async function boot({ brokenStateClient = false, brokenModule = false, petId = 'yaya', backend = 'standalone', v3Paired = true } = {}) {
  const app = new EventEmitter(), ipcMain = new EventEmitter(), powerMonitor = new EventEmitter();
  const handlers = new Map(), windows = [], paths = [], configReads = [], blocked = [], v3Calls = [];
  Object.assign(app, {
    commandLine: { appendSwitch() {} }, requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(), quit() {}, setAppUserModelId() {},
    getPath: () => 'D:/fixture/userdata', setPath() {}, getLoginItemSettings: () => ({ openAtLogin: false }),
  });
  ipcMain.handle = (name, fn) => handlers.set(name, fn);
  ipcMain.removeHandler = (name) => handlers.delete(name);
  class FakeWindow extends EventEmitter {
    constructor(options) {
      super(); this.options = options; this.webContents = new EventEmitter();
      this.webContents.mainFrame = { url: '' }; this.webContents.send = () => {};
      windows.push(this);
    }
    loadURL(url) { this.webContents.mainFrame.url = url; return Promise.resolve(); }
    isDestroyed() { return false; }
    show() {} focus() {} isVisible() { return false; }
    setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} setIgnoreMouseEvents() {} getPosition() {return [0,0];}
  }
  class FakeTray extends EventEmitter { setToolTip() {} setContextMenu() {} }
  const electron = {
    app, BrowserWindow: FakeWindow, Tray: FakeTray, ipcMain, powerMonitor,
    Menu: { buildFromTemplate: () => ({}) }, nativeImage: { createEmpty: () => ({}) },
    protocol: { registerSchemesAsPrivileged() {}, handle() {} },
    session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} } },
    globalShortcut: { register() {}, unregisterAll() {} }, safeStorage: {},
    screen: {getPrimaryDisplay:()=>({workArea:{x:0,y:0,width:1920,height:1080}})},
  };
  const fakeFs = {
    readFileSync(file) {
      configReads.push(path.basename(String(file)));
      if (path.basename(String(file)) === (petId === 'yaya' ? 'config.local.json' : `config.${petId}.json`)) return JSON.stringify({backend});
      throw new Error('no fixture file');
    }, existsSync: () => false, mkdirSync() {}, writeFileSync() {},
  };
  const context = {
    require(name) {
      if (name === 'electron') return electron;
      if (name === './role-registry.cjs') return { ...fromApp(name), announce: () => ({ close() {} }) };
      if (name === 'node:fs') return fakeFs;
      if (name === 'node:child_process') return { spawn: (...args) => { blocked.push(args[0]); return new EventEmitter(); } };
      if (name === './companion-ipc.cjs') return { registerCompanionIpc: () => ({
        client: {
          getState: () => ({ hasCredential: v3Paired, enabled: v3Paired, pendingRequestId: null }),
          send: async (text) => { v3Calls.push(text); return { ok: true, text: '我还在这里。', turnId: 'turn_' + 'a'.repeat(32), validation: 'accepted', degraded: false }; },
          resume: async () => ({ kind: 'idle' }),
        },
        dispose() {},
      }) };
      if (name === './pet-state-config.cjs') return { createPetStateConfigStore: ({ filePath }) => {
        paths.push(filePath);
        return { getPublic: () => ({ enabled: false, hasCredential: false }), getConnection: () => ({ enabled: false }), save() { throw new Error('not used'); } };
      } };
      if (name === './pet-state-client.cjs') {
        if (brokenModule) throw new Error('optional module unavailable');
        return { createPetStateClient: (options) => {
        if (brokenStateClient) throw new Error('isolated state module failure');
        return fromApp(name).createPetStateClient({ ...options, fetchImpl: async () => { throw new Error('network forbidden'); } });
        } };
      }
      return fromApp(name);
    },
    __dirname: path.dirname(main), __filename: main,
    process: { env: {}, argv: ['fixture-electron', '--pet=' + petId], execPath: 'fixture-electron.exe' },
    Buffer, URL, URLSearchParams, FormData, Blob, AbortController, Uint8Array, Response, console,
    setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {},
    fetch: async () => { throw new Error('business network forbidden'); },
  };
  vm.runInNewContext(fs.readFileSync(main, 'utf8'), context, { filename: main });
  for (let i = 0; i < 4; i++) await new Promise(setImmediate);
  return { app, ipcMain, handlers, windows, paths, configReads, blocked, powerMonitor, v3Calls };
}

test('actual main wires independent state IPC and role-specific protected-store path', async () => {
  const s = await boot({ petId: 'aimisi' });
  try {
    assert.equal(s.windows.length, 1);
    assert.equal(s.windows[0].webContents.mainFrame.url, 'denia://app/launcher.html');
    assert.ok(s.paths[0].endsWith('pet-state-connection-aimisi.json'));
    assert.ok(s.configReads.includes('config.aimisi.json'));
    assert.equal(s.configReads.includes('config.local.json'), false);
    assert.ok(s.handlers.has('pet:say') && s.handlers.has('pet:recent') && s.handlers.has('pet:asr'));
    const launcher = s.windows[0];
    const publicConfig = await s.handlers.get('pet:state-sync-config')({ sender: launcher.webContents, senderFrame: launcher.webContents.mainFrame });
    assert.equal(publicConfig.hasCredential, false);
    assert.equal(s.powerMonitor.listenerCount('resume'), 1);
  } finally { s.app.emit('will-quit'); }
  assert.equal(s.powerMonitor.listenerCount('resume'), 0);
  assert.equal(s.handlers.has('pet:state-sync-state'), false);
});

test('optional state-client initialization failure still opens the original launcher', async () => {
  const s = await boot({ brokenStateClient: true });
  try {
    assert.equal(s.windows.length, 1);
    assert.equal(s.windows[0].webContents.mainFrame.url, 'denia://app/launcher.html');
    assert.ok(s.handlers.has('pet:say') && s.handlers.has('pet:recent') && s.handlers.has('pet:asr'));
  } finally { s.app.emit('will-quit'); }
});

test('optional state module load failure does not prevent the original launcher', async () => {
  const s = await boot({ brokenModule: true });
  try {
    assert.equal(s.windows.length, 1);
    assert.equal(s.windows[0].webContents.mainFrame.url, 'denia://app/launcher.html');
    assert.ok(s.handlers.has('pet:asr'));
  } finally { s.app.emit('will-quit'); }
});

test('actual main routes unified chat through companion v3 and suspends old state and voice',async()=>{
  const s=await boot({backend:'unified'});
  try {
    const launcher=s.windows[0],event=win=>({sender:win.webContents,senderFrame:win.webContents.mainFrame});
    s.ipcMain.emit('pet:launcher-launch',event(launcher),{});const pet=s.windows[1];assert.ok(pet);
    const reply=await s.handlers.get('pet:say')(event(pet),'synthetic hello');assert.equal(reply.reply,'我还在这里。');assert.equal(reply.textOnly,true);
    assert.deepEqual(s.v3Calls,['synthetic hello']);
    assert.equal((await s.handlers.get('pet:recent')()).eventsAvailable,false);
    assert.equal((await s.handlers.get('pet:voice')(event(pet),'hello')).kind,'unsupported');
    assert.equal((await s.handlers.get('pet:state-sync-connect')(event(launcher))).ok,false);
    assert.equal(s.blocked.includes('ssh'),false);assert.equal(s.blocked.includes('scp'),false);
  } finally{s.app.emit('will-quit');}
});

test('actual main reports a clear pairing prompt when companion v3 is unpaired',async()=>{
  const s=await boot({backend:'unified',v3Paired:false});
  try {
    const launcher=s.windows[0],event=win=>({sender:win.webContents,senderFrame:win.webContents.mainFrame});
    s.ipcMain.emit('pet:launcher-launch',event(launcher),{});const pet=s.windows[1];assert.ok(pet);
    const reply=await s.handlers.get('pet:say')(event(pet),'synthetic hello');
    assert.equal(reply.ok,false);assert.equal(reply.pending,false);
    assert.equal(reply.error,'请先在启动器配对陪伴设备。');
    assert.deepEqual(s.v3Calls,[]);
    assert.equal((await s.handlers.get('pet:bridge-status')(event(pet))).mode,'unified');
  } finally{s.app.emit('will-quit');}
});
