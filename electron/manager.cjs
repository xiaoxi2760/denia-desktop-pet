const { app, BrowserWindow, ipcMain, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { PETS, readStatus, sendCommand, launchInstance } = require('./role-registry.cjs');
const {
  ROLE_THEMES,
  FORM_CATALOG_BY_KEY,
  resolveModelRoot,
  isFormInstalled,
  scanModelCatalog,
  validateManagerCommand,
} = require('./model-catalog.cjs');

const ROOT = path.join(__dirname, '..');
const base = app.getPath('userData');
app.setPath('userData', path.join(base, 'manager'));
const profile = id => (id === 'yaya' ? base : path.join(base, id));
const busy = new Set();
let win;

function readSavedLauncherForm(id) {
  try {
    const raw = fs.readFileSync(path.join(profile(id), 'launcher.json'), 'utf8');
    const cfg = JSON.parse(raw);
    return typeof cfg?.form === 'string' ? cfg.form : '';
  } catch {
    return '';
  }
}

function saveLauncherForm(id, formKey) {
  try {
    const dir = profile(id);
    fs.mkdirSync(dir, { recursive: true });
    const cfgFile = path.join(dir, 'launcher.json');
    let cur = {};
    try { cur = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch { cur = {}; }
    fs.writeFileSync(cfgFile, JSON.stringify({ ...cur, form: formKey }, null, 2));
  } catch { /* 忽略写配置异常 */ }
}

async function waitForStatus(id, predicate, attempts = 52, intervalMs = 150) {
  let last = { state: 'unknown' };
  for (let i = 0; i < attempts; i++) {
    await new Promise(resolve => setTimeout(resolve, intervalMs));
    last = await readStatus(profile(id));
    if (predicate(last)) return { matched: true, status: last };
  }
  return { matched: false, status: last };
}

async function waitUntil(id, predicate, attempts = 52, intervalMs = 150) {
  const res = await waitForStatus(id, predicate, attempts, intervalMs);
  return res.matched;
}

async function performRoleAction(id, action) {
  if (!Object.hasOwn(PETS, id) || !['start', 'show', 'hide', 'toggle-visible', 'settings', 'quit'].includes(action)) {
    return false;
  }
  if (busy.has(id)) return false;
  busy.add(id);
  try {
    const pipeRes = await sendCommand(profile(id), action);
    if (pipeRes.ok) {
      if (action === 'quit') {
        return await waitUntil(id, st => st.state === 'off', 18, 120);
      }
      return true;
    }
    if (!pipeRes.offline) return false;

    if (action === 'quit' || action === 'hide') return true;
    const cliAction = action === 'show' || action === 'toggle-visible' ? 'start' : action;
    await launchInstance(app, ['--pet=' + id, '--manager-action=' + cliAction]);
    if (cliAction === 'settings') {
      return await waitUntil(id, st => !!st.settings);
    }
    const waited = await waitForStatus(id, st => ['running', 'error'].includes(st.state), 80, 150);
    return waited.matched && waited.status.state === 'running';
  } finally {
    busy.delete(id);
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });

  ipcMain.handle('manager:list', async event => {
    if (event.senderFrame !== win?.webContents.mainFrame) return [];
    return Promise.all(Object.entries(PETS).map(async ([id, pet]) => {
      const status = await readStatus(profile(id));
      const savedForm = readSavedLauncherForm(id);
      const form = pet.forms.includes(status.form)
        ? status.form
        : (pet.forms.includes(savedForm) ? savedForm : pet.forms[0]);
      const state = status.state || 'off';
      return {
        id,
        name: pet.name,
        forms: pet.forms,
        formCount: pet.forms.length,
        form,
        formLabel: FORM_CATALOG_BY_KEY[form]?.label || form,
        portrait: form,
        theme: ROLE_THEMES[id] || ROLE_THEMES.yaya,
        state,
        settings: !!status.settings,
        hotkey: status.hotkey || pet.hotkey,
        hotkeyOk: state === 'off' ? null : (typeof status.hotkeyOk === 'boolean' ? status.hotkeyOk : null),
        alwaysOnTop: status.alwaysOnTop !== false,
        posLocked: !!status.posLocked,
        freeRoam: status.freeRoam !== false,
        cheekMode: status.cheekMode || 'off',
        cheekSupported: status.cheekSupported !== false,
        cheekMuted: !!status.cheekMuted,
        roleVoice: status.roleVoice !== false,
        backend: status.backend || 'standalone',
        timerPhase: status.timerPhase || 'idle',
        timerPaused: !!status.timerPaused,
        timerRemainingText: status.timerRemainingText || '00:00',
        careIntervalMin: Number(status.careIntervalMin) || 0,
      };
    }));
  });

  ipcMain.handle('manager:models', event => {
    if (event.senderFrame !== win?.webContents.mainFrame) return { forms: [], extras: [], summary: { totalForms: 0, installedForms: 0, totalBytes: 0, extraCount: 0 } };
    return scanModelCatalog(ROOT);
  });

  ipcMain.handle('manager:action', async (event, id, action) => {
    if (event.senderFrame !== win?.webContents.mainFrame) return false;
    return performRoleAction(id, action);
  });

  ipcMain.handle('manager:command', async (event, id, rawCmd) => {
    if (event.senderFrame !== win?.webContents.mainFrame || !Object.hasOwn(PETS, id)) {
      return { ok: false, error: '非法角色参数' };
    }
    const cmd = validateManagerCommand(rawCmd);
    if (!cmd) return { ok: false, error: '不支持的控制指令' };

    if (cmd.startsWith('model:')) {
      const formKey = cmd.slice(6);
      if (!PETS[id].forms.includes(formKey)) {
        return { ok: false, error: '该模型不属于当前角色' };
      }
      if (!isFormInstalled(ROOT, formKey)) {
        return { ok: false, error: '本地未安装该模型文件，请先放入 model 目录' };
      }
    }

    const res = await sendCommand(profile(id), cmd);
    if (res.ok) {
      if (cmd.startsWith('model:')) {
        const formKey = cmd.slice(6);
        const stNow = res.status || {};
        if (stNow.state === 'running' && stNow.form === formKey && stNow.modelSwitchState !== 'loading') {
          return { ok: true, status: stNow };
        }
        const waited = await waitForStatus(
          id,
          st => (st.state === 'running' && st.form === formKey && st.modelSwitchState !== 'loading')
            || (st.modelSwitchState === 'error' && (!st.modelSwitchTarget || st.modelSwitchTarget === formKey))
            || st.state === 'error',
          80,
          150,
        );
        if (!waited.matched) {
          return { ok: false, error: '换装等待超时，尚未确认模型加载完成', status: waited.status };
        }
        if (waited.status.modelSwitchState === 'error' || waited.status.state === 'error') {
          return { ok: false, error: waited.status.modelSwitchError || '模型加载失败，请检查模型文件', status: waited.status };
        }
        return { ok: true, status: waited.status };
      }
      return { ok: true, status: res.status };
    }

    if (res.offline && cmd.startsWith('model:')) {
      const formKey = cmd.slice(6);
      if (busy.has(id)) return { ok: false, error: '当前角色正在操作中，请稍候' };
      busy.add(id);
      try {
        saveLauncherForm(id, formKey);
        await launchInstance(app, ['--pet=' + id, '--manager-action=start:' + formKey]);
        const waited = await waitForStatus(
          id,
          st => (st.state === 'running' && st.form === formKey) || st.state === 'error' || st.modelSwitchState === 'error',
          100,
          150,
        );
        if (!waited.matched) {
          return { ok: false, launched: true, error: '启动加载超时，尚未确认换装成功' };
        }
        if (waited.status.state === 'error' || waited.status.modelSwitchState === 'error') {
          return { ok: false, launched: true, error: waited.status.modelSwitchError || '模型加载失败，请检查模型文件' };
        }
        return { ok: true, launched: true, status: waited.status };
      } finally {
        busy.delete(id);
      }
    }

    return {
      ok: false,
      offline: Boolean(res.offline),
      error: res.error || (res.offline ? '请先启动该角色再进行实时遥控' : '指令发送失败'),
    };
  });

  ipcMain.handle('manager:batch', async (event, kind) => {
    if (event.senderFrame !== win?.webContents.mainFrame) return { ok: false };
    const map = { 'start-all': 'start', 'show-all': 'show', 'hide-all': 'hide', 'quit-all': 'quit' };
    const action = map[kind];
    if (!action) return { ok: false };

    const ids = Object.keys(PETS);
    const results = await Promise.all(ids.map(async id => {
      if (action === 'show' || action === 'hide' || action === 'quit') {
        const st = await readStatus(profile(id));
        if (st.state === 'off') return { id, skipped: true, ok: true };
      }
      const ok = await performRoleAction(id, action);
      return { id, ok };
    }));
    return { ok: results.every(r => r.ok), results };
  });

  ipcMain.handle('manager:open-path', async (event, kind) => {
    if (event.senderFrame !== win?.webContents.mainFrame || typeof kind !== 'string') return { ok: false };
    const modelRoot = resolveModelRoot(ROOT);
    if (kind === 'models') {
      if (!fs.existsSync(modelRoot)) return { ok: false, error: 'model 目录不存在' };
      await shell.openPath(modelRoot);
      return { ok: true };
    }
    if (kind.startsWith('model:')) {
      const entry = FORM_CATALOG_BY_KEY[kind.slice(6)];
      if (!entry) return { ok: false };
      const target = path.join(modelRoot, entry.relParts[0]);
      if (!fs.existsSync(target)) return { ok: false, error: '模型目录尚未安装' };
      await shell.openPath(target);
      return { ok: true };
    }
    if (kind.startsWith('extra:')) {
      const folderName = kind.slice(6);
      if (!folderName || folderName.includes('/') || folderName.includes('\\') || folderName.includes('..')) {
        return { ok: false };
      }
      const target = path.join(modelRoot, folderName);
      if (!fs.existsSync(target)) return { ok: false };
      await shell.openPath(target);
      return { ok: true };
    }
    if (kind.startsWith('config:')) {
      const id = kind.slice(7);
      if (!Object.hasOwn(PETS, id)) return { ok: false };
      const file = path.join(ROOT, id === 'yaya' ? 'config.local.json' : `config.${id}.json`);
      if (fs.existsSync(file)) shell.showItemInFolder(file);
      else await shell.openPath(ROOT);
      return { ok: true };
    }
    return { ok: false };
  });

  app.whenReady().then(() => {
    win = new BrowserWindow({
      width: 1080,
      height: 740,
      minWidth: 780,
      minHeight: 560,
      backgroundColor: '#0e0b16',
      title: '桌宠总控台 · Denia Studio',
      icon: path.join(__dirname, '../assets/icon.ico'),
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, 'manager-preload.cjs'),
        sandbox: true,
        contextIsolation: true,
      },
    });
    win.loadFile(path.join(__dirname, '../app/manager.html'));
  });

  app.on('window-all-closed', () => app.quit());
}
