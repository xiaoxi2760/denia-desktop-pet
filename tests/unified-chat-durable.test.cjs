'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createPendingTurnStore}=require('../electron/unified-chat-journal.cjs');
const {createUnifiedChatClient}=require('../electron/unified-chat-client.cjs');
const connection={enabled:true,baseURL:'http://127.0.0.1:6196',expectedAgentId:'yaya',deviceId:'dv2_'+ 'b'.repeat(32),scopeId:'official',platformSubjectId:'subject',presetId:'persona',namespace:'short',credential:'denia2.'+'a'.repeat(43)};
const pending={protocol_version:2,ok:true,status:'generating',request_id:'request_synthetic',turn_id:'turn_'+'a'.repeat(32),device_id:connection.deviceId};
const completed={...pending,ok:true,status:'completed',agent_id:'yaya',validated_reply:'我还在这里。\n窗边的位置留给你。',validation:'accepted',degraded:false,delivery_status:'ready'};
const json=(status,value)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
function fixture(t) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'denia-v2-pending-'));
  t.after(()=>{const resolved=path.resolve(directory);assert.ok(resolved.startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(resolved,{recursive:true,force:true});});
  const key=crypto.randomBytes(32),iv=crypto.randomBytes(16);
  const safeStorage={isEncryptionAvailable:()=>true,encryptString(text){const cipher=crypto.createCipheriv('aes-256-cbc',key,iv);return Buffer.concat([cipher.update(text,'utf8'),cipher.final()]);},
    decryptString(bytes){const cipher=crypto.createDecipheriv('aes-256-cbc',key,iv);return Buffer.concat([cipher.update(bytes),cipher.final()]).toString('utf8');}};
  const filePath=path.join(directory,'pending.json');return {filePath,safeStorage,store:()=>createPendingTurnStore({filePath,safeStorage})};
}
test('a new client after restart queries the durable original ID and never posts a second turn',async t=>{
  const f=fixture(t),calls=[];
  let client=createUnifiedChatClient({pendingStore:f.store(),requestIdFactory:()=>pending.request_id,fetchImpl:async(url,options)=>{calls.push(options.method);return json(202,pending);}});
  client.configure(connection);assert.equal((await client.send('synthetic-private-input')).kind,'pending');client.disconnect();
  assert.ok(!fs.readFileSync(f.filePath,'utf8').includes('synthetic-private-input'));
  client=createUnifiedChatClient({pendingStore:f.store(),requestIdFactory:()=>{throw Error('must not allocate');},fetchImpl:async(url,options)=>{calls.push(options.method);assert.ok(url.endsWith('/turns/'+pending.request_id));return json(200,completed);}});
  client.configure(connection);assert.equal(client.getState().pendingRequestId,pending.request_id);
  const reply=await client.resume();assert.equal(reply.text,completed.validated_reply);assert.deepEqual(calls,['POST','GET']);
  assert.equal(client.getState().pendingRequestId,null);assert.ok(!JSON.stringify(client.getState()).includes('synthetic-private-input'));
});
test('reconfiguring or switching roles preserves each binding pending request separately',async t=>{
  const f=fixture(t),client=createUnifiedChatClient({pendingStore:f.store(),requestIdFactory:()=>pending.request_id,fetchImpl:async()=>json(202,pending)});
  client.configure(connection);await client.send('synthetic-private-input');client.configure(connection);
  assert.equal(client.getState().pendingRequestId,pending.request_id);
  client.configure({...connection,scopeId:'other'});assert.equal(client.getState().pendingRequestId,null);
  client.configure(connection);assert.equal(client.getState().pendingRequestId,pending.request_id);
});
test('an unreadable journal or write failure prevents any new network call',async t=>{
  const f=fixture(t);fs.writeFileSync(f.filePath,'broken');let calls=0;
  const client=createUnifiedChatClient({pendingStore:f.store(),fetchImpl:async()=>{calls++;throw Error();}});
  assert.throws(()=>client.configure(connection),/受保护记录/);assert.equal(calls,0);assert.equal(fs.readFileSync(f.filePath,'utf8'),'broken');
  const denied=createUnifiedChatClient({pendingStore:{load:()=>null,save(){throw Error();},clear(){}},fetchImpl:async()=>{calls++;throw Error();}});
  denied.configure(connection);assert.equal((await denied.send('hello')).kind,'storage');assert.equal(calls,0);
});
test('body reads are bounded and cannot update a new connection after headers arrive',async()=>{
  let release;const client=createUnifiedChatClient({fetchImpl:async()=>({status:200,headers:new Headers(),arrayBuffer:()=>new Promise(done=>release=done)})});
  client.configure(connection);const old=client.send('hello');await new Promise(setImmediate);
  client.configure({...connection,scopeId:'other'});release(Buffer.from(JSON.stringify(completed)));
  assert.equal((await old).kind,'cancelled');assert.equal(client.getState().scopeId,'other');assert.equal(client.getState().lastError,null);
  const timeout=createUnifiedChatClient({requestTimeoutMs:15,fetchImpl:async()=>({status:200,headers:new Headers(),arrayBuffer:()=>new Promise(()=>{})})});
  timeout.configure(connection);assert.equal((await timeout.send('hello')).kind,'timeout');
});
test('missing protocol or identity, invalid turn IDs and oversized streams never become approved dialogue',async()=>{
  for(const change of [{protocol_version:undefined},{device_id:undefined},{agent_id:undefined},{request_id:undefined},{turn_id:'wrong'}]) {
    const client=createUnifiedChatClient({requestIdFactory:()=>pending.request_id,fetchImpl:async()=>json(200,{...completed,...change})});
    client.configure(connection);const result=await client.send('hello');assert.equal(result.ok,false);assert.equal(result.text,undefined);
  }
  const client=createUnifiedChatClient({fetchImpl:async()=>new Response(new ReadableStream({start(ctl){ctl.enqueue(new Uint8Array(65537));ctl.close();}}),{headers:{'Content-Type':'application/json'}})});
  client.configure(connection);assert.equal((await client.send('hello')).kind,'protocol');
});
test('failed turns and administrator acknowledgments release pending state; uncertain turns keep it',async()=>{
  let status='uncertain';const client=createUnifiedChatClient({requestIdFactory:()=>pending.request_id,fetchImpl:async()=>json(409,{...pending,ok:false,status})});
  client.configure(connection);assert.equal((await client.send('hello')).kind,'uncertain');assert.equal(client.getState().blocked,true);
  status='failed';assert.equal((await client.resume()).kind,'failed');assert.equal(client.getState().pendingRequestId,null);assert.equal(client.getState().blocked,false);
});
