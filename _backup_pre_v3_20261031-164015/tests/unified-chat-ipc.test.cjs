'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {registerUnifiedChatIpc}=require('../electron/unified-chat-ipc.cjs');
function fixture() {
  const windowAt=url=>({isDestroyed:()=>false,webContents:{mainFrame:{url}}});
  const launcher=windowAt('denia://app/launcher.html'), pet=windowAt('denia://app/index.html');
  const handlers=new Map(), calls=[];
  const ipcMain={handle:(key,action)=>handlers.set(key,action),removeHandler:key=>handlers.delete(key)};
  const client={configure:()=>{},disconnect:()=>{},getState:()=>({connection:'connected'}),capabilities:async()=>({ok:true}),
    send:async text=>{calls.push(text);return {ok:true,text:'那你把窗边的位置留给我。',turnId:'turn_'+ 'a'.repeat(32),validation:'accepted',degraded:false};},
    resume:async()=>client.send('resume')};
  const store={getPublic:()=>({hasCredential:true}),save:()=>({hasCredential:true}),getConnection:()=>({enabled:true,credential:'synthetic'})};
  const api=registerUnifiedChatIpc({ipcMain,client,store,getLauncherWindow:()=>launcher,getPetWindow:()=>pet,isSelected:()=>true});
  const event=win=>({sender:win.webContents,senderFrame:win.webContents.mainFrame});
  return {handlers,client,store,api,event,launcher,pet,calls};
}
test('configuration is launcher-only and sending is restricted to the known pet main frame',async()=>{
  const f=fixture();
  assert.equal((await f.handlers.get('pet:unified-config')(f.event(f.pet))).ok,false);
  assert.equal((await f.api.say(f.event(f.launcher),'test')).ok,false);
  assert.equal((await f.api.say({...f.event(f.pet),senderFrame:{url:'denia://app/index.html'}},'test')).ok,false);
  f.pet.webContents.mainFrame.url='https://host/index.html';assert.equal((await f.api.say(f.event(f.pet),'test')).ok,false);
  assert.equal(f.calls.length,0);f.api.dispose();assert.equal(f.handlers.size,0);
});
test('only validated completed text is forwarded and the same turn is displayed once',async()=>{
  const f=fixture(),first=await f.api.say(f.event(f.pet),'test');
  assert.equal(first.reply,'那你把窗边的位置留给我。');assert.equal(first.textOnly,true);
  const again=await f.handlers.get('pet:unified-resume')(f.event(f.pet));
  assert.equal(again.duplicate,true);assert.equal(again.reply,undefined);
});
test('pending and uncertain results contain no raw model output or secrets',async()=>{
  const f=fixture();
  for(const kind of ['pending','uncertain','server','auth']) {
    f.client.send=async()=>({ok:false,kind,error:'synthetic-secret /server/path',body:'raw-draft'});
    const result=await f.api.say(f.event(f.pet),'test');assert.equal(result.ok,false);assert.equal(result.kind,kind);
    assert.ok(!JSON.stringify(result).includes('synthetic-secret'));assert.ok(!JSON.stringify(result).includes('raw-draft'));
  }
  f.store.save=()=>{throw Error('synthetic-secret');};
  assert.ok(!JSON.stringify(await f.handlers.get('pet:unified-save')(f.event(f.launcher),{})).includes('synthetic-secret'));
});
test('a damaged replacement configuration disconnects the previous client',async()=>{
  const f=fixture();let disconnected=0;f.client.disconnect=()=>disconnected++;
  f.store.save=()=>({enabled:true,hasCredential:true});
  f.store.getConnection=()=>{throw Error('unreadable');};
  const result=await f.handlers.get('pet:unified-save')(f.event(f.launcher),{});
  assert.equal(result.ok,false);assert.equal(disconnected,1);
});
