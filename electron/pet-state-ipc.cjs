// Only known top-level local windows may operate the device state connection.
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

function containsRect(rect, x, y) {
  return !!rect && x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
}

function validatePanelRect(rect, bounds) {
  if (rect === null) return null;
  if (!rect || !['x', 'y', 'w', 'h'].every((key) => Number.isFinite(rect[key]))) return null;
  const { x, y, w, h } = rect;
  if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > bounds.width + 1 || y + h > bounds.height + 1) return null;
  return { x, y, w, h };
}

function registerPetStateIpc({ ipcMain, client, store, getLauncherWindow, getPetWindow, onPanelRect = () => {}, isSuspended = () => false }) {
  const channels = [];
  const launcher = (e) => isLocalWindowFrame(e, getLauncherWindow(), '/launcher.html');
  const pet = (e) => isLocalWindowFrame(e, getPetWindow(), '/index.html');
  const readable = (e) => launcher(e) || pet(e);
  const denied = () => ({ ok: false, error: '此窗口无权操作手机状态连接' });
  const handle = (name, allowed, action) => {
    const channel = `pet:state-sync-${name}`;
    channels.push(channel);
    ipcMain.handle(channel, async (event, raw) => {
      if (!allowed(event)) return denied();
      try { return await action(raw); }
      catch { return { ok: false, error: '手机状态连接配置不可用，请检查绑定与受保护存储' }; }
    });
  };
  handle('config', launcher, () => store.getPublic());
  handle('state', readable, () => client.getState());
  handle('save', launcher, (raw) => {
    // Device configuration has its own file; it never changes the chat backend.
    const config = store.save(raw);
    if (!config.enabled || isSuspended()) client.configure({ enabled: false });
    else {
      try { client.configure(store.getConnection()); }
      catch (error) { client.disconnect(); throw error; }
    }
    return { ok: true, config };
  });
  handle('connect', launcher, async () => isSuspended() ? {ok:false,error:'统一聊天模式下暂停旧版状态同步。'} : ({ ok: true, state: await client.connect() }));
  handle('disconnect', launcher, () => {
    client.disconnect();
    return { ok: true, state: client.getState() };
  });
  handle('refresh', readable, async () => isSuspended() ? {ok:false,error:'统一聊天模式下暂停旧版状态同步。'} : ({ ok: true, state: await client.refresh() }));
  const onHit = (event, rect) => {
    if (!pet(event)) return;
    const window = getPetWindow();
    onPanelRect(validatePanelRect(rect, window.getContentBounds()));
  };
  ipcMain.on('pet:state-sync-hit-rect', onHit);
  return {
    broadcast(state) {
      for (const [window, pathname] of [[getLauncherWindow(), '/launcher.html'], [getPetWindow(), '/index.html']]) {
        if (!window || window.isDestroyed()) continue;
        const wc = window.webContents;
        if (isLocalWindowFrame({ sender: wc, senderFrame: wc.mainFrame }, window, pathname)) {
          try { wc.send('pet:state-sync', state); } catch { /* window closed during notification */ }
        }
      }
    },
    dispose() {
      channels.forEach((channel) => ipcMain.removeHandler(channel));
      ipcMain.removeListener('pet:state-sync-hit-rect', onHit);
    },
  };
}

module.exports = { registerPetStateIpc, isLocalWindowFrame, validatePanelRect, containsRect };
