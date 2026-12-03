import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {createNativeRuntime} from '../server/native/runtime.js';
import {createNativeHost} from '../server/native/host.js';

test('DSH global default persists independently of session choices and used inherited sessions follow it',{timeout:90000},async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'atb-model-default-'));
 const server=http.createServer(async(req,res)=>{for await(const part of req){}res.writeHead(200,{'Content-Type':'text/event-stream'});res.end('data: '+JSON.stringify({choices:[{delta:{content:'ok'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const options={home,modelSource:'dsh'};
 let runtime=createNativeRuntime(options);
 try{
  await runtime.start();
  await runtime.control('credential-set',{ref:'ATB_DEFAULT_FIXTURE',value:'synthetic'});
  await runtime.control('settings-update',{namespace:'llm-pi-ai',patch:{providers:{fixture:{api:'openai-completions',apiKeyEnv:'ATB_DEFAULT_FIXTURE',baseURL:'http://127.0.0.1:'+server.address().port+'/v1',models:['configured-model','second','third'].map(id=>({id,name:id,contextWindow:65536,maxTokens:8192}))}}}});
  await runtime.control('model-default',{provider:'fixture',model:'second'});
  const a=await runtime.control('create'),b=await runtime.control('create');
  assert.equal((await runtime.control('model-status',a)).modelSelection.model,'second');
  await runtime.control('prompt',{...a,content:[{type:'text',text:'fixture'}]});
  assert.equal((await runtime.control('wait',{...a,timeoutMs:15000})).reason,'idle');
  await runtime.control('model',{...b,provider:'fixture',model:'third'});
  assert.equal((await runtime.control('model-catalog')).default.model,'second','conversation picker must not change global default');
  await runtime.control('model-default',{provider:'fixture',model:'configured-model'});
  assert.equal((await runtime.control('model-status',a)).modelSelection.model,'configured-model','a used conversation without override still inherits');
  assert.equal((await runtime.control('model-status',b)).modelSelection.model,'third','explicit override survives global change');
  const c=await runtime.control('create');
  await runtime.control('prompt',{...c,content:[{type:'text',text:'same-route fixture'}]});
  assert.equal((await runtime.control('wait',{...c,timeoutMs:15000})).reason,'idle');
  await runtime.control('model',{...c,provider:'fixture',model:'configured-model'});
  await assert.rejects(runtime.control('model-default',{provider:'fixture',model:'missing'}),/模型|model/i);
  assert.equal((await runtime.control('model-catalog')).default.model,'configured-model');
  await runtime.close();runtime=createNativeRuntime(options);await runtime.start();
  assert.equal((await runtime.control('model-catalog')).default.model,'configured-model');
  assert.equal((await runtime.control('model-status',a)).modelSelection.model,'configured-model');
  assert.equal((await runtime.control('model-status',b)).modelSelection.model,'third');
  await runtime.control('model-default',{provider:'fixture',model:'second'});
  assert.equal((await runtime.control('model-status',c)).modelSelection.model,'configured-model','choosing the last-used model explicitly survives restart');
 }finally{await runtime.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(home,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});

test('clearing an inherited conversation keeps following the global default',{timeout:90000},async()=>{
 const directory=await mkdtemp(path.join(tmpdir(),'atb-default-clear-'));let runtime;
 const host=createNativeHost({directory,getSettings:()=>({}),registry:async()=>({definitions:[]}),runtimeFactory:options=>(runtime=createNativeRuntime(options))});
 try{
  await host.info('fixture');
  await runtime.control('credential-set',{ref:'ATB_DEFAULT_CLEAR',value:'synthetic'});
  await runtime.control('settings-update',{namespace:'llm-pi-ai',patch:{providers:{fixture:{api:'openai-completions',apiKeyEnv:'ATB_DEFAULT_CLEAR',baseURL:'https://fixture.invalid/v1',models:['one','two'].map(id=>({id,name:id,contextWindow:65536,maxTokens:8192}))}}}});
  await runtime.control('model-default',{provider:'fixture',model:'one'});
  await host.clearConversation('fixture');
  await runtime.control('model-default',{provider:'fixture',model:'two'});
  assert.equal((await host.modelStatus('fixture')).modelSelection.model,'two');
 }finally{await host.close();await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});
