const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('manager', {
  list: () => ipcRenderer.invoke('manager:list'),
  action: (id, action) => ipcRenderer.invoke('manager:action', id, action),
});
