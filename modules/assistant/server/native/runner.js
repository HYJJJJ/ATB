// Private Node entry. The SDK and full web UI share one native DSH process.
import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client';
let harness,subscription,closing=false;
async function close(){if(closing)return;closing=true;subscription?.close();try{await harness?.close();}finally{process.disconnect?.();}}
process.on('disconnect',()=>void close());
process.on('message',async message=>{
  if(message.type==='stop'){await close();return;}
  if(message.type!=='start'||harness)return;
  try{
    harness=new DeepSeekHarness({profile:'atb-native',dshHome:message.home,patches:[message.patch],cwd:message.workspace,processCwd:message.workspace,
      env:{...process.env,ATB_DSH_HOME:message.home,ATB_DSH_BRIDGE:message.bridge,ATB_DSH_TOKEN:message.token,ATB_DSH_MODEL_SOURCE:message.modelSource||'dsh'},...(message.modelSource==='atb'?{provider:'atb',model:'configured-model'}:{}),initializeTimeoutMs:30000,shutdownTimeoutMs:3000,disposeEofGraceMs:3000,disposeGraceMs:1500});
    await harness.start();
    process.send?.({type:'initialized'});
    subscription=harness.client.subscribe();
    for await(const notification of subscription){if(!closing)process.send?.({type:'notification',notification});}
  }catch(error){if(!closing)process.send?.({type:'failure',error:error.message});await close();}
});
