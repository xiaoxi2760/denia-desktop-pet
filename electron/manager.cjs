const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');
const { PETS, readStatus, launchInstance } = require('./role-registry.cjs');
const base = app.getPath('userData');
app.setPath('userData', path.join(base, 'manager'));
const profile = id => id === 'yaya' ? base : path.join(base, id);
const busy = new Set();
let win;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
  });
  ipcMain.handle('manager:list', async event => {
    if (event.senderFrame !== win?.webContents.mainFrame) return [];
    return Promise.all(Object.entries(PETS).map(async ([id, pet]) => {
      const status = await readStatus(profile(id));
      return { id, name: pet.name, forms: pet.forms.length, portrait: pet.forms.includes(status.form) ? status.form : pet.forms[0],
        state: status.state, settings: !!status.settings };
    }));
  });
  ipcMain.handle('manager:action', async (event, id, action) => {
    if (event.senderFrame !== win?.webContents.mainFrame || !Object.hasOwn(PETS, id)
      || !['start','settings','quit'].includes(action) || busy.has(id)) return false;
    busy.add(id);
    try {
      const initial = await readStatus(profile(id));
      if (action === 'quit' && initial.state === 'off') return true;
      await launchInstance(app, ['--pet=' + id, '--manager-action=' + action]);
      for (let i = 0; i < 64; i++) {
        await new Promise(resolve => setTimeout(resolve, 200));
        const status = await readStatus(profile(id));
        if (action === 'quit' ? status.state === 'off' : action === 'settings' ? status.settings :
          ['loading','running','error'].includes(status.state)) return true;
      }
      return false;
    } finally { busy.delete(id); }
  });
  app.whenReady().then(() => {
    win = new BrowserWindow({ width: 790, height: 600, minWidth: 420, minHeight: 420, title: '桌宠总管理器',
      icon: path.join(__dirname,'../assets/icon.ico'), autoHideMenuBar: true,
      webPreferences: { preload: path.join(__dirname,'manager-preload.cjs'), sandbox: true, contextIsolation: true } });
    win.loadFile(path.join(__dirname,'../app/manager.html'));
  });
  app.on('window-all-closed', () => app.quit());
}
