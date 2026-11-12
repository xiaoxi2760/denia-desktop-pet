'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const MESSAGE='未完成回合的受保护记录不可用，请保留原文件并检查。';
function createPendingTurnStore({filePath,safeStorage,fsImpl=fs}) {
  if (!path.isAbsolute(filePath)) throw Error(MESSAGE);
  const encryptionReady=()=>{
    try {return safeStorage?.isEncryptionAvailable()===true;} catch {return false;}
  };
  function validate(value) {
    if (!value || Array.isArray(value) || Object.keys(value).sort().join(',')!=='connectionKey,requestId,text'
      || typeof value.connectionKey!=='string' || !/^[a-f0-9]{64}$/.test(value.connectionKey)
      || typeof value.requestId!=='string' || !/^[A-Za-z0-9_-]{8,80}$/.test(value.requestId)
      || typeof value.text!=='string' || !value.text.trim() || [...value.text].length>4000) throw Error(MESSAGE);
    return {...value};
  }
  function records() {
    let raw;
    try {
      const stat=fsImpl.lstatSync(filePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size>65536) throw Error(MESSAGE);
      raw=fsImpl.readFileSync(filePath,'utf8');
    } catch (error) {if(error.code==='ENOENT')return [];throw Error(MESSAGE);}
    try {
      const envelope=JSON.parse(raw);
      if (!envelope || Object.keys(envelope).sort().join(',')!=='payloadCiphertext,version' || envelope.version!==1) throw Error();
      if (envelope.payloadCiphertext===null) return [];
      if (!encryptionReady() || typeof envelope.payloadCiphertext!=='string') throw Error();
      const bytes=Buffer.from(envelope.payloadCiphertext,'base64');
      if (!bytes.length || bytes.toString('base64')!==envelope.payloadCiphertext) throw Error();
      const values=JSON.parse(safeStorage.decryptString(bytes));
      if (!Array.isArray(values)||values.length>16) throw Error();
      const checked=values.map(validate);
      if(new Set(checked.map(value=>value.connectionKey)).size!==checked.length)throw Error();
      return checked;
    } catch {throw Error(MESSAGE);}
  }
  function write(record,clearKey) {
    // Reading first prevents a corrupt or undecryptable journal from being overwritten.
    const previous=records(),value=record===null?null:validate(record);
    const values=previous.filter(item=>item.connectionKey!==(value?value.connectionKey:clearKey));
    if(value)values.push(value);
    if(values.length>16)throw Error(MESSAGE);
    let payloadCiphertext=null;
    try {
      if (values.length) {
        if (!encryptionReady()) throw Error();
        payloadCiphertext=Buffer.from(safeStorage.encryptString(JSON.stringify(values))).toString('base64');
        if (!payloadCiphertext) throw Error();
      }
      const raw=JSON.stringify({version:1,payloadCiphertext})+'\n';
      if (Buffer.byteLength(raw)>65536) throw Error();
      fsImpl.mkdirSync(path.dirname(filePath),{recursive:true,mode:0o700});
      const temp=path.join(path.dirname(filePath),'.'+path.basename(filePath)+'.'+crypto.randomBytes(8).toString('hex')+'.tmp');
      let created=false;
      try {
        fsImpl.writeFileSync(temp,raw,{encoding:'utf8',mode:0o600,flag:'wx'});created=true;
        const fd=fsImpl.openSync(temp,'r+');try{fsImpl.fsyncSync(fd);}finally{fsImpl.closeSync(fd);}
        fsImpl.renameSync(temp,filePath);created=false;
      } finally {if(created)try{fsImpl.unlinkSync(temp);}catch{/* preserve original */}}
    } catch {throw Error(MESSAGE);}
  }
  return {load:key=>records().find(value=>value.connectionKey===key)||null,save:write,clear:key=>write(null,key)};
}
module.exports={createPendingTurnStore};
