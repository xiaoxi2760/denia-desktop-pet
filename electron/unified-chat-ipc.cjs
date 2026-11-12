'use strict';

const { isLocalWindowFrame } = require('./pet-state-ipc.cjs');

function registerUnifiedChatIpc({ipcMain, client, store, getLauncherWindow, getPetWindow, isSelected}) {
  const channels = [];
  const delivered = new Set();
  const launcher = event => isLocalWindowFrame(event, getLauncherWindow(), '/launcher.html');
  const pet = event => isLocalWindowFrame(event, getPetWindow(), '/index.html');
  const readable = event => launcher(event) || pet(event);
  const error = (message, kind='unavailable') => ({ok:false, mode:'unified', kind, error:message});
  const unavailable = () => error('统一聊天连接不可用，请在启动器检查配对。');
  function resultForRenderer(result) {
    if (!result || typeof result !== 'object') return unavailable();
    const text = result.text ?? result.validated_reply;
    const turn = result.turnId ?? result.turn_id;
    if (result.ok === true && typeof text === 'string' && text.trim() && text.length <= 8000
      && typeof turn === 'string' && /^turn_[a-f0-9]{32}$/.test(turn)) {
      if (delivered.has(turn)) return {ok:true,mode:'unified',duplicate:true,turn_id:turn};
      delivered.add(turn);
      while (delivered.size > 128) delivered.delete(delivered.values().next().value);
      return {ok:true,mode:'unified',reply:text,textOnly:true,turn_id:turn,
        validation:result.validation,degraded:result.degraded===true};
    }
    const kind = typeof result.kind === 'string' ? result.kind : (result.pending ? 'pending' : 'unavailable');
    const messages = {
      pending:'这一回合仍在处理，请点击“查回上一回合”。',
      timeout:'等待超时，请查回原回合；不会另发起一次对话。',
      network:'连接暂时中断，请查回原回合。',
      auth:'设备凭据已失效或无权聊天，请重新配对。',
      identity:'设备绑定与服务返回的角色不一致，请重新配对。',
      uncertain:'这一回合需要管理员检查，请在日记的核心页确认后继续。',
      conflict:'请先查回尚未结束的回合，再发送新消息。',
      busy:'请先查回尚未结束的回合，再发送新消息。',
      failed:'这一回合未完成，请检查核心管理页后再发送。',
      disabled:'请先启用并保存统一聊天配对。',
      incomplete:'统一聊天配对资料不完整。',
      rateLimit:'请求较频繁，请稍后查回。',
      protocol:'统一聊天服务返回不兼容数据。',
      server:'核心暂时不可用，配对资料已保留。',
    };
    return {...error(messages[kind] || '统一聊天暂时不可用，请检查连接后查回原回合。',kind),
      pending:!!client.getState().pendingRequestId};
  }
  function handle(name, allowed, action) {
    const channel = `pet:unified-${name}`;
    channels.push(channel);
    ipcMain.handle(channel, async(event,raw) => {
      if (!allowed(event)) return error('此窗口无权操作统一聊天。','forbidden');
      try { return await action(raw); } catch { return unavailable(); }
    });
  }
  handle('config',launcher,()=>store.getPublic());
  handle('save',launcher,raw=>{
    try {
      const config=store.save(raw);
      client.configure(config.enabled ? store.getConnection() : {enabled:false});
      return {ok:true,config};
    } catch (failure) { client.disconnect();throw failure; }
  });
  handle('connect',launcher,async()=>{
    client.configure(store.getConnection());
    const result=await client.capabilities();
    const ok=result?.ok===true && result.capabilities?.chat===true;
    return {ok,state:client.getState(),error:ok?'':'连接未通过，请检查服务地址、角色绑定与权限。'};
  });
  handle('state',readable,()=>({...client.getState(),selected:isSelected()}));
  handle('disconnect',launcher,()=>{client.disconnect();return {ok:true,state:client.getState()};});
  handle('resume',readable,async()=>isSelected()?resultForRenderer(await client.resume()):error('请先应用统一聊天后端。','disabled'));
  return {
    async say(event,text) {
      if (!pet(event)) return error('此窗口无权发送统一聊天。','forbidden');
      if (!isSelected()) return error('请先应用统一聊天后端。','disabled');
      if (typeof text!=='string' || !text.trim() || [...text].length>4000) return error('请输入 1 到 4000 个字。','invalid');
      try { return resultForRenderer(await client.send(text)); } catch { return unavailable(); }
    },
    async status() {
      try { const caps=await client.capabilities();return {ok:caps?.ok===true && caps.capabilities?.chat===true,mode:'unified',state:client.getState(),textOnly:true}; }
      catch { return unavailable(); }
    },
    dispose() { channels.forEach(channel=>ipcMain.removeHandler(channel));client.disconnect(); },
  };
}
module.exports={registerUnifiedChatIpc};
