'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
async function fixture() {
  const fields=new Map(),calls=[];
  const document={getElementById(id){if(!fields.has(id))fields.set(id,{value:'',textContent:'',checked:false,listeners:{},addEventListener(name,action){this.listeners[name]=action;}});return fields.get(id);}};
  const config={enabled:true,baseURL:'http://127.0.0.1:6196',hasCredential:true,expectedAgentId:'yaya',scopeId:'official',platformSubjectId:'subject',presetId:'persona'};
  const window={addEventListener(){},pet:{unifiedConfig:async()=>config,unifiedSave:async input=>{calls.push(['save',input]);return {ok:true,config};},
    unifiedConnect:async()=>{calls.push(['connect']);return {ok:true};},unifiedDisconnect:async()=>({ok:true})}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../app/unified-chat-launcher.js'),'utf8'),{window,document});
  await window.DeniaUnifiedLauncher.init();return {field:document.getElementById,window,calls};
}
const bundle={expectedAgentId:'yaya',deviceId:'synthetic',scopeId:'official',platformSubjectId:'subject',presetId:'persona',namespace:'short',credential:'synthetic-one-time'};
test('saved settings display public binding only and one-time input clears before awaiting save',async()=>{
  const f=await fixture();assert.match(f.field('unifiedBinding').textContent,/official/);assert.equal(f.field('unifiedBundle').value,'');
  f.field('unifiedBundle').value=JSON.stringify(bundle);let release;
  f.window.pet.unifiedSave=async value=>{f.calls.push(['save',value]);return new Promise(done=>release=done);};
  const saving=f.field('unifiedSave').listeners.click();assert.equal(f.field('unifiedBundle').value,'');
  assert.equal(f.calls[0][1].credential,bundle.credential);release({ok:true,config:{enabled:true,hasCredential:true,...bundle,credential:undefined}});await saving;
  assert.ok(!f.field('unifiedBinding').textContent.includes('synthetic-one-time'));
});
test('malformed pairing never reaches IPC and raw errors cannot expose credentials',async()=>{
  const f=await fixture();f.field('unifiedBundle').value='{broken';await f.field('unifiedSave').listeners.click();
  assert.equal(f.calls.length,0);assert.equal(f.field('unifiedBundle').value,'');assert.match(f.field('unifiedMessage').textContent,/格式/);
  f.window.pet.unifiedSave=async()=>{throw Error('synthetic-one-time');};await f.field('unifiedSave').listeners.click();
  assert.ok(!f.field('unifiedMessage').textContent.includes('synthetic-one-time'));
});
test('a connection check follows a successful save and does not select a chat backend',async()=>{
  const f=await fixture();await f.field('unifiedConnect').listeners.click();assert.deepEqual(f.calls.map(call=>call[0]),['save','connect']);
  assert.match(f.field('unifiedMessage').textContent,/核验/);
  f.calls.length=0;f.window.pet.unifiedSave=async()=>({ok:false});await f.field('unifiedConnect').listeners.click();assert.equal(f.calls.length,0);
});
test('clearing the saved credential is an explicit disabled save',async()=>{
  const f=await fixture();f.field('unifiedBundle').value=JSON.stringify(bundle);await f.field('unifiedClear').listeners.click();
  assert.equal(f.calls[0][1].clearCredential,true);assert.equal(f.calls[0][1].enabled,false);assert.equal(f.calls[0][1].credential,undefined);
  assert.equal(f.field('unifiedBundle').value,'');
});
