import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNativeRuntime } from '../server/native/runtime.js';

test('closing during profile preparation never starts a native child',{timeout:6000},async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'atb-native-start-close-'));
  const runtime=createNativeRuntime({home});
  try{
    const started=runtime.start();started.catch(()=>{});
    await runtime.close();await assert.rejects(started,/closed/);
    assert.equal(runtime.pid,undefined);
  }finally{await runtime.close();await rm(home,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});

test('native browser RPC cannot read local private files through an owned session',{timeout:25000},async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'atb-native-private-')),privateFile=path.join(home,'private-diary.md');
  await writeFile(privateFile,'SYNTHETIC_PRIVATE_DIARY_NOT_FOR_NATIVE_UI');
  const runtime=createNativeRuntime({home,models:async()=>[{id:'configured-model',name:'Fixture'}],tools:async()=>[]});
  try{
    await runtime.start();const {sessionId}=await runtime.control('create');
    const admission=await fetch(runtime.url,{redirect:'manual'}),cookie=admission.headers.getSetCookie().map(row=>row.split(';')[0]).join('; ');
    const response=await fetch(runtime.origin+'/api/workspaceFiles/read',{method:'POST',headers:{cookie,origin:runtime.origin,'Content-Type':'application/json'},body:JSON.stringify({type:'client-request',rpcId:'fixture-read',method:'workspaceFiles/read',payload:{args:{workspaceFileScopeId:sessionId,path:privateFile,range:{offset:1}}}})});
    const value=await response.text();assert.ok(!value.includes('SYNTHETIC_PRIVATE_DIARY_NOT_FOR_NATIVE_UI'),'local private file must never reach native browser RPC');
    assert.ok(response.status>=400||JSON.parse(value).ok!==true);
  }finally{await runtime.close();await rm(home,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});

test('full DSH web and native plugin share persistent sessions across turns and restart', {timeout:110000}, async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'atb-native-test-'));
  const calls=[],events=[];
  const options={home,modelSource:'atb',extra:[{id:'fixture-native-tool',name:fileURLToPath(new URL('./fixtures/native-tool.js',import.meta.url))}],
    models:async()=>[{id:'configured-model',name:'Fixture'}],tools:async()=>[],
    async *model(input){
      calls.push(input);
      const toolResult=input.messages.filter(m=>m.role==='tool').at(-1);
      const lastUser=input.messages.filter(m=>m.role==='user'&&m.source?.kind==='user').at(-1)?.content?.map(b=>b.text||'').join('');
      const callTool=lastUser==='计算'&&!toolResult;
      const block=callTool?{type:'tool-call',id:'fixture-call',name:'fixture_add',arguments:'{"a":20,"b":22}'}:{type:'text',text:toolResult?'原生插件结果 42':'收到：'+lastUser};
      yield {type:'block-start',index:0,blockType:block.type};
      yield callTool?{type:'tool-call-delta',index:0,id:block.id,name:block.name,argumentsDelta:block.arguments}:{type:'text-delta',index:0,text:block.text};
      yield {type:'block-end',index:0,block};
      yield {type:'finish',reason:{kind:callTool?'tool-calls':'stop'}};
    },
  };
  let runtime=createNativeRuntime(options);
  try{
    runtime.on('notification',n=>events.push(n));
    await runtime.start();const initialPid=runtime.pid;
    const admission=await fetch(runtime.url,{redirect:'manual'});assert.equal(admission.status,303);
    const page=await fetch(runtime.origin,{headers:{cookie:admission.headers.getSetCookie().map(row=>row.split(';')[0]).join('; ')}});assert.equal(page.status,200);const html=await page.text();assert.match(html,/__DSH_BOOT__|type="module"/);
    const {sessionId}=await runtime.control('create',{});
    await runtime.control('model',{sessionId,provider:'atb',model:'configured-model'});
    await runtime.control('prompt',{sessionId,content:[{type:'text',text:'计算'}]});
    const wait=await runtime.control('wait',{sessionId,timeoutMs:20000});
    assert.equal(wait.reason,'idle');
    assert.ok(calls.some(call=>call.tools.some(tool=>tool.name==='fixture_add')),'native plugin must reach model catalogue');
    assert.ok(calls.some(call=>call.messages.some(m=>m.role==='tool'&&JSON.stringify(m).includes('42'))),'native plugin must execute');
    const listing=await runtime.control('list',{});assert.ok(listing.items.some(item=>item.sessionId===sessionId));
    await runtime.control('prompt',{sessionId,content:[{type:'text',text:'继续'}]});await runtime.control('wait',{sessionId,timeoutMs:20000});
    assert.equal(runtime.pid,initialPid,'runtime persists across turns');
    assert.ok(events.some(n=>n.method==='session.event'&&n.params.sessionId===sessionId));
    await runtime.close();runtime=createNativeRuntime(options);await runtime.start();
    assert.ok((await runtime.control('list',{})).items.some(item=>item.sessionId===sessionId));
    await runtime.control('prompt',{sessionId,content:[{type:'text',text:'重启后'}]});
    assert.equal((await runtime.control('wait',{sessionId,timeoutMs:20000})).reason,'idle');
    assert.ok(calls.at(-1).messages.some(m=>JSON.stringify(m).includes('继续')),'native persisted history restored');
  }finally{await runtime.close();await rm(home,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});
