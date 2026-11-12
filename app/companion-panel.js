'use strict';
/* 陪伴设备（v3）配对面板：渲染进程侧的最小 UI 片段。
   经 window.pet（denia-desktop 的 preload 桥接）的 companion:* IPC 通道与主进程通信；
   凭据只在签发响应里出现一次，输入后立刻交给主进程加密保存，界面不缓存。
   （主进程按来源窗口 + 主 frame 校验：凭据读写只给启动器窗口，聊天两个窗口都放行。） */
(function () {
  'use strict';

  function resolveApi(explicit) {
    if (explicit && typeof explicit.companionState === 'function') return explicit;
    if (typeof window === 'undefined') return null;
    if (window.pet && typeof window.pet.companionState === 'function') return window.pet;
    if (window.electronAPI && typeof window.electronAPI.companionState === 'function') return window.electronAPI;
    return null;
  }

  async function paint(api, els) {
    let state = null;
    try { state = await api.companionState(); } catch { state = null; }
    if (!state || state.ok !== true) els.state.textContent = '陪伴设备模块不可用';
    else if (state.storageError) els.state.textContent = '配置文件不可读（已停止写入）';
    else if (state.enabled) els.state.textContent = '已配对：' + (state.baseURL || '');
    else if (state.storedEnabled) els.state.textContent = '已保存配对，当前未连接';
    else els.state.textContent = '未配对';
    if (els.save) els.save.disabled = false;
  }

  function bind(api, els) {
    if (els.save) els.save.addEventListener('click', async () => {
      els.save.disabled = true;
      els.message.textContent = '';
      const baseURL = els.base.value.trim();
      const credential = els.credential.value.trim();
      if (!baseURL || !credential) {
        els.message.textContent = '请填写服务地址与一次性设备凭据。';
        els.save.disabled = false;
        return;
      }
      // 凭据立刻交给主进程加密（safeStorage），输入框清空、界面不缓存
      els.credential.value = '';
      let result = null;
      try { result = await api.companionSave({ baseURL, credential, enabled: true }); }
      catch { result = null; }
      if (result && result.ok) {
        els.message.textContent = '已配对。凭据已用 safeStorage 加密保存。';
        await paint(api, els);
      } else if (result && result.saved === true) {
        // 配置确实存下了，但**连接没应用起来**（例如待查回账本不可读）：
        // 如实说"已保存、未生效"，不谎称成功，也不清掉已保存的凭据。
        els.message.textContent = String(result.message || '配置已保存，但连接还没用起来，请检查本机账本后重试。');
        await paint(api, els);
      } else {
        els.message.textContent = String((result && (result.message || result.error)) || '配对未成功，请检查地址与凭据。');
      }
      els.save.disabled = false;
    });

    if (els.resume) els.resume.addEventListener('click', async () => {
      let result = null;
      try { result = await api.companionResume(); } catch { result = null; }
      els.message.textContent = result && result.ok
        ? '已恢复上一回合：' + String(result.text || '').slice(0, 60)
        : String((result && (result.message || result.error)) || '没有待恢复的回合。');
    });

    if (els.revoke) els.revoke.addEventListener('click', async () => {
      try { await api.companionSave({ clearCredential: true, enabled: false }); } catch { /* 界面照样提示 */ }
      els.message.textContent = '已清除本机凭据（如需撤销服务端绑定，请在面板「连接」页撤销设备）。';
      await paint(api, els);
    });

    if (els.disconnect) els.disconnect.addEventListener('click', async () => {
      try { await api.companionDisconnect(); } catch { /* 界面照样提示 */ }
      els.message.textContent = '已断开陪伴设备连接。';
      await paint(api, els);
    });
  }

  function mountCompanionPanel(root, explicitApi) {
    if (!root) return null;
    const api = resolveApi(explicitApi);
    if (!api) return null;
    const els = {
      state: root.querySelector('[data-companion="state"]'),
      base: root.querySelector('[data-companion="base"]'),
      credential: root.querySelector('[data-companion="credential"]'),
      save: root.querySelector('[data-companion="save"]'),
      resume: root.querySelector('[data-companion="resume"]'),
      revoke: root.querySelector('[data-companion="revoke"]'),
      disconnect: root.querySelector('[data-companion="disconnect"]'),
      message: root.querySelector('[data-companion="message"]'),
    };
    if (!els.state || !els.base || !els.credential) return null;
    bind(api, els);
    paint(api, els);
    // 主进程在配对/断开之后广播状态：面板跟着刷新，不必手动重开。
    // 只订阅一次（每个面板挂载点一个监听），退订函数随面板一起丢弃。
    try { api.onCompanionState?.(() => { paint(api, els); }); } catch { /* 没有订阅接口就算了 */ }
    return { api, els, paint: () => paint(api, els) };
  }

  if (typeof window !== 'undefined') window.mountCompanionPanel = mountCompanionPanel;

  // 自挂载：启动器里放一个 id="companionBox" 的区块就能用（不动既有布局）。
  if (typeof document !== 'undefined') {
    const autoMount = () => {
      const root = document.getElementById('companionBox');
      if (root) mountCompanionPanel(root);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', autoMount);
    else autoMount();
  }
})();
