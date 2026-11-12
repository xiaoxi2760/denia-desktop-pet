'use strict';

/**
 * 陪伴设备 v3 的 IPC 注册（主进程）。
 *
 * 用法（electron/main.cjs 内）：
 *   const { registerCompanionIpc } = require('./companion-ipc.cjs');
 *   registerCompanionIpc(ipcMain, {
 *     configPath,          // userData 下受保护配置文件绝对路径
 *     journalPath,         // userData 下待查回回合账本绝对路径
 *     safeStorage,         // Electron 的 safeStorage 模块
 *     isTrustedSender,     // (event, scope) => boolean，由接线方提供
 *     broadcastState,      // (stateView) => void，把安全状态推给各窗口（可省）
 *   });
 *
 * 安全边界（2026-10-30 返工）：
 * - **来源校验是注入式的**：本模块不认识任何窗口，只认接线方给的 isTrustedSender。
 *   接线方（electron/main.cjs）用现成的 isLocalWindowFrame 实现它：
 *   要求 event.sender === window.webContents、event.senderFrame === window.webContents.mainFrame、
 *   且 URL 形如 denia://app/<pathname>。
 * - **未提供 isTrustedSender 时默认拒绝一切**（fail closed）：模块绝不在缺校验时裸奔，
 *   任何渲染进程都调不动 companion:save / companion:send。
 * - scope 两档：
 *     'credentials' —— 读写凭据 / 配对 / 断开，只允许 launcher（设置）窗口；
 *     'chat'        —— 发送 / 查回 / 只读状态，桌宠窗口与 launcher 都允许。
 *
 * 只经这里存取凭据；渲染进程永远拿不到明文凭据（返回 hasCredential 布尔）。
 *
 * 状态广播（2026-10-30 二轮返工）：配对/断开之后把**安全状态视图**推给窗口，
 * 桌宠窗口据此显示/隐藏陪伴按钮——不必刷新页面。广播里只有布尔值与地址，
 * **不含凭据、不含旧角色文本**。
 */

const path = require('node:path');
const { createCompanionConfigStore } = require('./companion-config.cjs');
const { createCompanionPendingTurnStore } = require('./companion-journal.cjs');
const { createCompanionClient } = require('./companion-client.cjs');

/** 来源校验的权限档位（接线方按窗口决定放行哪些档）。 */
const COMPANION_IPC_SCOPES = Object.freeze({
  credentials: 'credentials',
  chat: 'chat',
});

const FORBIDDEN = Object.freeze({
  ok: false,
  kind: 'forbidden',
  message: '此窗口无权操作陪伴设备连接。',
});

function registerCompanionIpc(ipcMain, { configPath, journalPath, safeStorage, isTrustedSender, broadcastState } = {}) {
  if (!ipcMain || typeof ipcMain.handle !== 'function') throw new TypeError('ipcMain.handle is required');
  if (typeof configPath !== 'string' || !path.isAbsolute(configPath)) throw new TypeError('configPath must be absolute');
  if (typeof journalPath !== 'string' || !path.isAbsolute(journalPath)) throw new TypeError('journalPath must be absolute');

  const store = createCompanionConfigStore({ filePath: configPath, safeStorage });
  const pendingStore = createCompanionPendingTurnStore({ filePath: journalPath, safeStorage });
  const client = createCompanionClient({ pendingStore });

  // 未提供校验器 → 一律拒绝（fail closed）。校验器自己抛错也当拒绝。
  const trust = typeof isTrustedSender === 'function' ? isTrustedSender : () => false;
  function trusted(event, scope) {
    try { return trust(event, scope) === true; } catch { return false; }
  }

  // 状态广播：接线方给什么就调什么；不给就静默跳过（不影响主流程）。
  const broadcast = typeof broadcastState === 'function' ? broadcastState : () => {};

  function applyStored() {
    try {
      const connection = store.getConnection();
      if (connection.enabled && connection.credential) {
        return client.configure({ enabled: true, baseURL: connection.baseURL, credential: connection.credential });
      }
      return client.configure({ enabled: false });
    } catch (error) {
      return { ok: false, kind: 'storage', message: String(error?.message || error) };
    }
  }

  /** 当前状态视图：只暴露布尔与地址，绝不暴露凭据。 */
  function stateView() {
    const live = client.getState();
    let stored = null;
    try { stored = store.getPublic(); } catch { stored = null; }
    return {
      ...live,
      storedEnabled: stored?.enabled === true,
      storedBaseURL: stored?.baseURL || null,
      hasCredential: live.hasCredential === true || stored?.hasCredential === true,
      storageError: stored === null,
    };
  }

  /** 把安全状态推给窗口（配对/断开之后）。广播失败不影响主流程。 */
  function publishState() {
    const view = stateView();
    // 广播的形状与 companion:state 的返回一致（渲染进程一套判定）
    try { broadcast({ ok: true, ...view }); } catch { /* 广播失败不阻断配对流程 */ }
    return view;
  }

  /**
   * 包装器：**透传 event 与全部业务参数**给 handler（2026-10-30 返工：
   * 旧版返回无参函数并执行 fn()，companion:send 收到空串、companion:save 丢掉 patch）。
   * 校验在业务逻辑之前：来源不合法时**不产生任何副作用**。
   */
  const wrap = (scope, fn) => async (event, ...args) => {
    if (!trusted(event, scope)) return { ...FORBIDDEN };
    try { return { ok: true, ...(await fn(event, ...args)) }; }
    catch (error) { return { ok: false, kind: 'error', message: String(error?.message || error) }; }
  };

  const channels = [
    'companion:state',
    'companion:capabilities',
    'companion:send',
    'companion:resume',
    'companion:state:snapshot',
    'companion:save',
    'companion:disconnect',
  ];

  ipcMain.handle('companion:state', wrap(COMPANION_IPC_SCOPES.chat, async () => stateView()));
  ipcMain.handle('companion:capabilities', wrap(COMPANION_IPC_SCOPES.chat, async () => client.capabilities()));
  ipcMain.handle('companion:send', wrap(COMPANION_IPC_SCOPES.chat, async (_event, text) => client.send(String(text ?? ''))));
  ipcMain.handle('companion:resume', wrap(COMPANION_IPC_SCOPES.chat, async () => client.resume()));
  ipcMain.handle('companion:state:snapshot', wrap(COMPANION_IPC_SCOPES.chat, async () => client.fetchState()));
  ipcMain.handle('companion:save', wrap(COMPANION_IPC_SCOPES.credentials, async (_event, patch) => {
    // patch 只允许 {baseURL?, credential?, enabled?, clearCredential?}——身份字段不存在。
    const view = store.save(patch || {});
    const applied = applyStored();
    publishState();
    // **应用失败必须说清楚**：配置已存下，但连接没能用起来（例如待查回账本不可读）。
    // 这里返回 ok:false + saved:true，界面据此提示"已保存、未生效"，绝不谎称成功，
    // 也绝不因此清掉/重建已保存的凭据。
    if (applied && applied.ok === false) {
      const reason = String(applied.message || '未知原因');
      return {
        ...view,
        ok: false,
        saved: true,
        applied: false,
        kind: applied.kind || 'error',
        message: `配置已保存、连接应用失败：${reason}`,
        error: `配置已保存、连接应用失败：${reason}`,
      };
    }
    return { ...view, saved: true, applied: true };
  }));
  ipcMain.handle('companion:disconnect', wrap(COMPANION_IPC_SCOPES.credentials, async () => {
    const result = await client.disconnect();
    publishState();
    return result;
  }));

  // 启动即按已保存的配对连接（凭据换了 → 新绑定键 → 不会沿用上一绑定的待恢复回合）。
  applyStored();

  return {
    client,
    store,
    channels,
    dispose() {
      if (typeof ipcMain.removeHandler === 'function') channels.forEach((channel) => ipcMain.removeHandler(channel));
      try { client.disconnect(); } catch { /* 退出路径，忽略 */ }
    },
  };
}

module.exports = { registerCompanionIpc, COMPANION_IPC_SCOPES };
