'use strict';
const crypto=require('node:crypto');
const {validateUnifiedBaseURL,CREDENTIAL_PATTERN}=require('./unified-chat-config.cjs');
const MAX_BYTES=65536;
const REQUEST_ID=/^[A-Za-z0-9_-]{8,80}$/;
const TURN_ID=/^turn_[a-f0-9]{32}$/;
const MESSAGES={
  invalid:'统一聊天请求无效',disabled:'请先启用并保存统一聊天配对',busy:'请先查回上一回合',
  timeout:'等待超时，请查回原回合',network:'聊天服务暂时无法连接',auth:'聊天授权被拒绝，请检查设备凭据或角色授权',
  forbidden:'当前角色无权使用该聊天能力',server:'聊天服务暂不可用，凭据已保留',
  protocol:'聊天服务返回的数据不兼容',identity:'角色或设备绑定不匹配',
  failed:'聊天回合未能完成',uncertain:'该回合状态待管理员确认，暂不能继续发送',idle:'没有待恢复的聊天回合',
  storage:'未完成回合的受保护记录不可用，请保留原文件并检查',rateLimit:'请求较频繁，请稍后查回',
  cancelled:'连接已切换，这次响应已作废',capability:'当前角色不支持该聊天能力',conflict:'原请求需要查回或管理员检查',
};
class ChatError extends Error {constructor(kind){super(MESSAGES[kind]||MESSAGES.protocol);this.kind=kind;}}
const object=value=>!!value && typeof value==='object' && !Array.isArray(value);
const identifier=(value,max=256)=>typeof value==='string' && value===value.trim() && [...value].length>=1
  && [...value].length<=max && !/[\u0000-\u001f\u007f-\u009f]/.test(value);
const textValid=(value,max)=>typeof value==='string' && !!value.trim() && [...value].length<=max
  && !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(value)
  && (typeof value.isWellFormed!=='function'||value.isWellFormed());

function createUnifiedChatClient({fetchImpl=globalThis.fetch,requestIdFactory=()=>`req_${crypto.randomBytes(16).toString('hex')}`,
  requestTimeoutMs=55000,setTimeoutImpl=setTimeout,clearTimeoutImpl=clearTimeout,pendingStore=null}={}) {
  let connection=null,key=null,generation=0,pending=null,capabilitiesCache=null,lastError=null,blocked=false,busy=false;
  const controllers=new Set(), memory=new Map();
  function check(epoch) {if(epoch!==generation)throw new ChatError('cancelled');}
  function requireConnection() {if(!connection?.enabled)throw new ChatError('disabled');return connection;}
  function getState() {return {configured:!!connection,enabled:connection?.enabled===true,
    baseURL:connection?.baseURL||null,expectedAgentId:connection?.expectedAgentId||null,deviceId:connection?.deviceId||null,
    scopeId:connection?.scopeId||null,platformSubjectId:connection?.platformSubjectId||null,presetId:connection?.presetId||null,
    namespace:connection?.namespace||null,hasCredential:!!connection?.credential,pendingRequestId:pending?.requestId||null,
    blocked,capabilities:capabilitiesCache?{...capabilitiesCache}:null,lastError:lastError?{...lastError}:null};}
  function cancel() {generation++;for(const ctl of controllers)ctl.abort();controllers.clear();busy=false;}
  function configure(next) {
    cancel();connection=null;pending=null;key=null;capabilitiesCache=null;lastError=null;blocked=false;
    if(next?.enabled===false)return {ok:true,state:getState()};
    if(!object(next)||!validateUnifiedBaseURL(next.baseURL)||!CREDENTIAL_PATTERN.test(next.credential||'')
      ||!identifier(next.expectedAgentId,64)||['deviceId','scopeId','platformSubjectId','presetId','namespace'].some(name=>!identifier(next[name])))throw new ChatError('invalid');
    const url=new URL(next.baseURL),base=url.origin+url.pathname.replace(/\/+$/,'');
    connection={...next,base,enabled:true};
    key=crypto.createHash('sha256').update(JSON.stringify([base,...['expectedAgentId','deviceId','scopeId','platformSubjectId','presetId','namespace'].map(name=>next[name])])).digest('hex');
    try {pending=pendingStore?pendingStore.load(key):memory.get(key)||null;}catch {connection=null;throw new ChatError('storage');}
    if(pending && (pending.connectionKey!==key||!REQUEST_ID.test(pending.requestId)||!textValid(pending.text,4000))) {
      connection=null;throw new ChatError('storage');
    }
    return {ok:true,state:getState()};
  }
  function disconnect() {cancel();connection=null;pending=null;key=null;capabilitiesCache=null;lastError=null;blocked=false;return {ok:true,state:getState()};}
  function savePending(value) {
    try {if(pendingStore)pendingStore.save(value);else {if(memory.size>=16&&!memory.has(key))throw Error();memory.set(key,value);}}
    catch {throw new ChatError('storage');}
    pending=value;
  }
  function clearPending() {
    try {if(pendingStore)pendingStore.clear(key);else memory.delete(key);}catch {throw new ChatError('storage');}
    pending=null;blocked=false;
  }
  function failure(error,epoch=generation) {
    const kind=epoch!==generation?'cancelled':(error instanceof ChatError?error.kind:'protocol');
    const value={ok:false,kind,message:MESSAGES[kind]||MESSAGES.protocol};
    if(epoch===generation){lastError={kind,message:value.message};value.requestId=pending?.requestId||null;}
    return value;
  }
  async function readBody(response,ctl) {
    const length=response.headers?.get?.('content-length');
    if(length!==null&&length!==undefined&&(!/^\d+$/.test(String(length))||Number(length)>MAX_BYTES))throw new ChatError('protocol');
    const type=response.headers?.get?.('content-type');
    if(type && !/^application\/json(?:\s*;|$)/i.test(type))throw new ChatError('protocol');
    let bytes;
    if(response.body?.getReader) {
      const reader=response.body.getReader(),parts=[];let total=0;
      try {while(true){const {value,done}=await reader.read();if(done)break;total+=value.byteLength;
        if(total>MAX_BYTES){void reader.cancel().catch(()=>{});throw new ChatError('protocol');}parts.push(value);}
      }finally{reader.releaseLock();}
      bytes=Buffer.concat(parts.map(part=>Buffer.from(part)),total);
    } else {bytes=new Uint8Array(await response.arrayBuffer());if(bytes.byteLength>MAX_BYTES)throw new ChatError('protocol');}
    let payload;try{payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch {throw new ChatError('protocol');}
    if(!object(payload))throw new ChatError('protocol');return payload;
  }
  async function request(path,{method='GET',body,epoch}={}) {
    const active=requireConnection(),ctl=new AbortController();controllers.add(ctl);
    let timer,timedOut=false;
    const abort=new Promise((_,reject)=>ctl.signal.addEventListener('abort',()=>reject(new ChatError(timedOut?'timeout':'cancelled')),{once:true}));
    timer=setTimeoutImpl(()=>{timedOut=true;ctl.abort();},Math.max(10,Math.min(requestTimeoutMs,120000)));
    const operation=(async()=>{
      const options={method,redirect:'error',cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:ctl.signal,
        headers:{accept:'application/json',authorization:`Bearer ${active.credential}`}};
      if(body!==undefined){options.headers['content-type']='application/json';options.body=JSON.stringify(body);}
      const response=await fetchImpl(active.base+path,options);check(epoch);
      if(response.redirected)throw new ChatError('protocol');
      const status=response.status;
      if(status===401)throw new ChatError('auth');if(status===403)throw new ChatError('forbidden');
      if(status===429)throw new ChatError('rateLimit');if(status>=500)throw new ChatError('server');
      const payload=await readBody(response,ctl);check(epoch);
      if(payload.protocol_version!==2)throw new ChatError('protocol');
      return {status,payload};
    })();
    try{return await Promise.race([operation,abort]);}
    catch(error){check(epoch);if(error instanceof ChatError)throw error;throw new ChatError(timedOut?'timeout':'network');}
    finally{clearTimeoutImpl(timer);controllers.delete(ctl);ctl.abort();}
  }
  function matches(payload,name,expected,aliases=[]) {
    const names=[name,...aliases],values=names.filter(n=>Object.hasOwn(payload,n)).map(n=>payload[n]);
    if(!values.length || values.some(value=>value!==expected))throw new ChatError('identity');
  }
  async function capabilities() {
    const epoch=generation;
    try {
      const active=requireConnection(),{status,payload}=await request('/api/pet/v2/capabilities',{epoch});
      check(epoch);
      if(status!==200||payload.ok!==true||!object(payload.capabilities))throw new ChatError('protocol');
      matches(payload,'agent_id',active.expectedAgentId);matches(payload,'device_id',active.deviceId);
      matches(payload,'bot_scope_id',active.scopeId,['scope_id']);matches(payload,'subject_id',active.platformSubjectId,['platform_subject_id']);
      matches(payload,'preset_id',active.presetId);matches(payload,'namespace',active.namespace);
      const flags=payload.capabilities,chat=flags['chat:write']??flags.chat,turnQuery=flags['turn:read']??flags.turn_query;
      if(typeof chat!=='boolean'||typeof turnQuery!=='boolean')throw new ChatError('protocol');
      capabilitiesCache={chat,turnQuery,bindingCurrent:payload.binding_current===true};lastError=null;
      return {ok:true,capabilities:{...capabilitiesCache}};
    }catch(error){return failure(error,epoch);}
  }
  function parseTurn(status,payload,requestId) {
    if(payload.error_code==='request_conflict')throw new ChatError('conflict');
    if(payload.request_id!==requestId||!TURN_ID.test(payload.turn_id||''))throw new ChatError('protocol');
    matches(payload,'device_id',connection.deviceId);
    if(['accepted','generating','settling'].includes(payload.status)&&status===202&&payload.ok===true)return {kind:'pending',payload};
    if(['failed','uncertain'].includes(payload.status)&&status===409&&payload.ok===false)return {kind:payload.status,payload};
    if(status!==200||payload.status!=='completed'||payload.ok!==true)throw new ChatError('protocol');
    matches(payload,'agent_id',connection.expectedAgentId);
    if(!textValid(payload.validated_reply,8000)||!['accepted','repaired','fallback'].includes(payload.validation)
      ||typeof payload.degraded!=='boolean'||payload.delivery_status!=='ready')throw new ChatError('protocol');
    return {kind:'completed',payload};
  }
  function finish(turn) {
    if(turn.kind==='pending')return {ok:false,kind:'pending',message:MESSAGES.busy,requestId:pending.requestId};
    if(turn.kind==='uncertain'){blocked=true;return {ok:false,kind:'uncertain',message:MESSAGES.uncertain,requestId:pending.requestId};}
    if(turn.kind==='failed'){const requestId=pending.requestId;clearPending();return {ok:false,kind:'failed',message:MESSAGES.failed,requestId};}
    const value=turn.payload;clearPending();lastError=null;
    return {ok:true,text:value.validated_reply,turnId:value.turn_id,requestId:value.request_id,
      validation:value.validation,degraded:value.degraded,delivery_status:'ready'};
  }
  async function run(epoch,queryFirst) {
    const record=pending;
    if(queryFirst) {
      const result=await request('/api/pet/v2/turns/'+encodeURIComponent(record.requestId),{epoch});
      check(epoch);
      if(result.status!==404)return finish(parseTurn(result.status,result.payload,record.requestId));
      if(result.payload.ok!==false||result.payload.error_code!=='turn_not_found')throw new ChatError('protocol');
    }
    const result=await request('/api/pet/v2/chat',{method:'POST',body:{request_id:record.requestId,text:record.text},epoch});
    check(epoch);
    return finish(parseTurn(result.status,result.payload,record.requestId));
  }
  async function send(text) {
    const epoch=generation;
    if(busy)return failure(new ChatError('busy'),epoch);
    busy=true;
    try {
      requireConnection();if(!textValid(text,4000)||Buffer.byteLength(text)>16000)throw new ChatError('invalid');
      if(blocked)throw new ChatError('uncertain');if(capabilitiesCache?.chat===false)throw new ChatError('capability');
      const existing=!!pending;
      if(pending && pending.text!==text)throw new ChatError('busy');
      if(!pending){const requestId=requestIdFactory();if(typeof requestId!=='string'||!REQUEST_ID.test(requestId))throw new ChatError('invalid');
        savePending({connectionKey:key,requestId,text});}
      return await run(epoch,existing);
    }catch(error){return failure(error,epoch);}finally{if(epoch===generation)busy=false;}
  }
  async function resume() {
    const epoch=generation;
    if(busy)return failure(new ChatError('busy'),epoch);
    busy=true;
    try{requireConnection();if(!pending)throw new ChatError('idle');return await run(epoch,true);}
    catch(error){return failure(error,epoch);}finally{if(epoch===generation)busy=false;}
  }
  return {configure,disconnect,dispose:disconnect,capabilities,send,resume,getState};
}
module.exports={createUnifiedChatClient};
