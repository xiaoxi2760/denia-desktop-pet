const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pet', {
  modelState: value => ipcRenderer.send('pet:model-state', value),
  hitRect: (rect) => ipcRenderer.send('pet:hit-rect', rect),
  setInteractive: (v) => ipcRenderer.send('pet:set-interactive', v),
  setWindowOffset: (dy) => ipcRenderer.send('pet:window-offset', dy),
  getScreen: () => ipcRenderer.invoke('pet:get-screen'),
  cursorPoint: () => ipcRenderer.invoke('pet:cursor-point'),
  env: () => ipcRenderer.invoke('pet:env'),
  walkTo: (x, y, durationMs) => ipcRenderer.send('pet:walk-to', { x, y, durationMs }),
  walkStop: () => ipcRenderer.send('pet:walk-stop'),
  contextMenu: () => ipcRenderer.send('pet:context-menu'),
  dragStart: () => ipcRenderer.send('pet:drag-start'),
  dragEnd: () => ipcRenderer.send('pet:drag-end'),
  quit: () => ipcRenderer.send('pet:quit'),
  relaunch: () => ipcRenderer.send('pet:relaunch'),
  info: () => ipcRenderer.invoke('pet:info'),
  idleTime: () => ipcRenderer.invoke('pet:idle'),
  say: (payload) => ipcRenderer.invoke('pet:say', payload),
  abortSay: (streamId) => ipcRenderer.invoke('pet:say-abort', streamId),
  onSayStream: (fn) => {
    if (typeof fn !== 'function') return () => {};
    const listener = (_e, payload) => fn(payload);
    ipcRenderer.on('pet:say-stream', listener);
    return () => ipcRenderer.removeListener('pet:say-stream', listener);
  },
  clearHistory: () => ipcRenderer.invoke('pet:clear-history'),
  voice: (text) => ipcRenderer.invoke('pet:voice', text),
  asr: (wav) => ipcRenderer.invoke('pet:asr', wav),
  sizeRange: () => ipcRenderer.invoke('pet:size-range'),
  sizeWidth: (width) => ipcRenderer.send('pet:size-width', width),
  sizing: (active) => ipcRenderer.send('pet:sizing', active),
  scale: (f) => ipcRenderer.send('pet:scale', f),
  peek: () => ipcRenderer.send('pet:peek'),
  sitTall: (on) => ipcRenderer.send('pet:sit-tall', !!on),
  watchPreset: (mode) => ipcRenderer.send('pet:watch-preset', mode),
  uiState: (st) => ipcRenderer.send('pet:ui-state', st),
  recent: () => ipcRenderer.invoke('pet:recent'),
  bridgeStatus: () => ipcRenderer.invoke('pet:bridge-status'),
  standaloneGet: () => ipcRenderer.invoke('pet:standalone-get'),
  standaloneSave: (cfg) => ipcRenderer.invoke('pet:standalone-save', cfg),
  claimOpeningVoice: form => ipcRenderer.invoke('pet:opening-voice', form),
  setRoleVoice: (form, enabled) => ipcRenderer.send('pet:set-role-voice', form, enabled),
  onRoleVoice: fn => ipcRenderer.on('pet:role-voice', (_event, enabled) => fn(enabled)),
  launcherState: () => ipcRenderer.invoke('pet:launcher-state'),
  launcherLaunch: (opts) => ipcRenderer.send('pet:launcher-launch', opts),
  backendState: () => ipcRenderer.invoke('pet:backend-state'),
  backendSave: (opts) => ipcRenderer.send('pet:backend-save', opts),
  // 陪伴设备 v3（达妮娅核心 /api/pet/v3）：统一聊天的唯一出口；
  // 凭据只在主进程，渲染层只见布尔值
  companionState: () => ipcRenderer.invoke('companion:state'),
  companionSave: (patch) => ipcRenderer.invoke('companion:save', patch),
  companionCapabilities: () => ipcRenderer.invoke('companion:capabilities'),
  companionSend: (text) => ipcRenderer.invoke('companion:send', text),
  companionResume: () => ipcRenderer.invoke('companion:resume'),
  companionStateSnapshot: () => ipcRenderer.invoke('companion:state:snapshot'),
  companionDisconnect: () => ipcRenderer.invoke('companion:disconnect'),
  onCompanionState: (fn) => {
    if (typeof fn !== 'function') return () => {};
    const listener = (_event, view) => fn(view);
    ipcRenderer.on('companion:state', listener);
    return () => ipcRenderer.removeListener('companion:state', listener);
  },
  stateSyncConfig: () => ipcRenderer.invoke('pet:state-sync-config'),
  stateSyncSave: (opts) => ipcRenderer.invoke('pet:state-sync-save', opts),
  stateSyncConnect: () => ipcRenderer.invoke('pet:state-sync-connect'),
  stateSyncDisconnect: () => ipcRenderer.invoke('pet:state-sync-disconnect'),
  stateSyncRefresh: () => ipcRenderer.invoke('pet:state-sync-refresh'),
  stateSyncState: () => ipcRenderer.invoke('pet:state-sync-state'),
  stateSyncHitRect: (rect) => ipcRenderer.send('pet:state-sync-hit-rect', rect),
  onStateSync: (fn) => {
    if (typeof fn !== 'function') return () => {};
    const listener = (_event, state) => fn(state);
    ipcRenderer.on('pet:state-sync', listener);
    return () => ipcRenderer.removeListener('pet:state-sync', listener);
  },
  openSettings: () => ipcRenderer.send('pet:open-settings'),
  onCommand: (fn) => ipcRenderer.on('pet:command', (_e, cmd) => fn(cmd)),
  onCursor: (fn) => {
    if (typeof fn !== 'function') return () => {};
    const listener = (_e, pos) => fn(pos);
    ipcRenderer.on('pet:cursor', listener);
    return () => ipcRenderer.removeListener('pet:cursor', listener);
  },
  onFeed: (fn) => ipcRenderer.on('pet:feed', (_e, payload) => fn(payload)),
});
