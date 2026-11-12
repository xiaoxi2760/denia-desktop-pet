// Local acceptance helper. Input is synthetic and supplied by the Python host test.
'use strict';
const {createUnifiedChatClient}=require('../electron/unified-chat-client.cjs');
(async()=>{
  const connection=JSON.parse(process.env.DENIA_SYNTHETIC_CONNECTION);
  const client=createUnifiedChatClient({requestIdFactory:()=> 'request_node_pc_01',requestTimeoutMs:20000});
  client.configure(connection);
  const capabilities=await client.capabilities();
  const first=await client.send('coffee from the PC client');
  const state=client.getState();
  const idle=await client.resume();
  client.disconnect();
  process.stdout.write(JSON.stringify({capabilities,first,state,idle}));
})().catch(()=>{process.stderr.write('synthetic PC probe failed');process.exitCode=1;});
