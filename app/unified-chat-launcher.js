(function (global) {
  'use strict';
  const field = id => document.getElementById(id);
  let config = null, busy = false;
  function message(text) { field('unifiedMessage').textContent = text; }
  function showConfig(value) {
    config = value;
    field('unifiedEnabled').checked = value?.enabled === true;
    field('unifiedBaseURL').value = value?.baseURL || '';
    field('unifiedBinding').textContent = value?.hasCredential
      ? `已保存配对 · 角色 ${value.expectedAgentId} · 实例 ${value.scopeId} · 用户 ${value.platformSubjectId} · 预设 ${value.presetId}`
      : '尚未保存统一聊天配对。';
  }
  async function save(clearCredential=false) {
    if (busy || typeof global.pet?.unifiedSave !== 'function') return false;
    const area=field('unifiedBundle'), raw=area.value;
    area.value=''; // The submitted one-time credential is never retained by this page.
    let input={enabled:field('unifiedEnabled').checked,baseURL:field('unifiedBaseURL').value.trim()};
    try {
      if (clearCredential) { input.clearCredential=true;input.enabled=false; }
      else if (raw.trim()) {
        if (raw.length>10000) throw new Error();
        const bundle=JSON.parse(raw);
        const keys=['expectedAgentId','deviceId','scopeId','platformSubjectId','presetId','namespace','credential'];
        if (!bundle || Array.isArray(bundle) || Object.keys(bundle).length!==keys.length
          || keys.some(key=>typeof bundle[key]!=='string'||!bundle[key])) throw new Error();
        input={...input,...bundle};
      }
    } catch { message('配对资料格式不正确，请重新复制完整资料。');return false; }
    busy=true;
    try {
      const result=await global.pet.unifiedSave(input);
      if (!result?.ok) {message('配对未保存，请检查服务地址、完整绑定和受保护存储。');return false;}
      showConfig(result.config);
      message(clearCredential?'已清除统一聊天凭据。':'配对已保存。选择“日记＋核心统一聊天”并点击启动或应用。');
      return true;
    } catch { message('统一聊天配对未保存，请检查受保护存储。');return false; }
    finally { busy=false; }
  }
  async function init() {
    if (!field('unifiedBox')) return;
    field('unifiedSave').addEventListener('click',()=>save());
    field('unifiedClear').addEventListener('click',()=>save(true));
    field('unifiedConnect').addEventListener('click',async()=>{
      if (busy || !await save()) return;
      busy=true;
      try {
        const result=await global.pet.unifiedConnect();
        message(result?.ok?'连接与绑定已核验，当前支持文本聊天。':'连接未通过，请检查服务地址、两个插件与授权范围。');
      } catch { message('连接暂时不可用，已保存的配对资料仍保留。'); }
      finally {busy=false;}
    });
    field('unifiedDisconnect').addEventListener('click',async()=>{
      if (busy) return;
      try {await global.pet.unifiedDisconnect();message('已暂停连接，已保存的配对资料仍保留。');}
      catch {message('暂停连接失败，请重启后检查。');}
    });
    global.addEventListener('beforeunload',()=>{field('unifiedBundle').value='';config=null;},{once:true});
    try {
      const value=await global.pet?.unifiedConfig?.();
      if (!value || value.ok===false) throw new Error();
      showConfig(value);
    } catch {message('统一聊天设置不可用，请检查客户端版本或受保护存储。');}
  }
  global.DeniaUnifiedLauncher={init};
})(window);
