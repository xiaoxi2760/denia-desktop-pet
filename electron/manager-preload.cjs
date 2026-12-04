const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('manager', {
  list: () => ipcRenderer.invoke('manager:list'),
  models: () => ipcRenderer.invoke('manager:models'),
  action: (id, action) => ipcRenderer.invoke('manager:action', id, action),
  command: (id, cmd) => ipcRenderer.invoke('manager:command', id, cmd),
  batch: (kind) => ipcRenderer.invoke('manager:batch', kind),
  openPath: (kind) => ipcRenderer.invoke('manager:open-path', kind),
});
