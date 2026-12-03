import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNativeHost } from '../server/native/host.js';
import { createNativeRuntime } from '../server/native/runtime.js';

test('existing ATB model is imported once into native DSH and native changes survive restart',{timeout:90000},async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'atb-native-import-')),requests=[];
  const server=http.createServer(async(req,res)=>{
    const parts=[];for await(const part of req)parts.push(part);
    const body=JSON.parse(Buffer.concat(parts).toString());requests.push({body,authorization:req.headers.authorization});
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:1,model:body.model,choices:[{index:0,delta:{role:'assistant',content:'迁移后的原生回复'},finish_reason:null}]})+'\n\n');
    res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:1,model:body.model,choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1,total_tokens:2}})+'\n\n');res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let runtime,settings={baseUrl:`http://127.0.0.1:${server.address().port}/v1`,apiKey:'synthetic-import-only',model:'first',selectedModels:['first','second'],protocol:'chat'};
  const options={directory,getSettings:()=>settings,registry:async()=>({definitions:[]}),runtimeFactory:config=>(runtime=createNativeRuntime(config)),request:async()=>{throw Error('Legacy adapter must not run');}};
  let host=createNativeHost(options);
  try{
    const info=await host.info('owner');
    assert.equal(info.modelImportError,undefined);
    assert.equal(info.modelSource,'dsh');assert.equal(info.modelReady,true);
    assert.deepEqual(info.modelSelection,{provider:'atb-imported',model:'first'});
    assert.equal((await host.run('owner',{text:'原生配置迁移测试'})).answer,'迁移后的原生回复');
    const catalog=await host.modelState('owner');
    assert.ok(catalog.models.some(item=>JSON.parse(item.id).model==='second'));
    await assert.rejects(host.selectModel('owner',JSON.stringify({provider:'missing',model:'second'})));
    await host.selectModel('owner',JSON.stringify({provider:'atb-imported',model:'second'}));
    assert.equal((await host.modelStatus('owner')).modelSelection.model,'second');
    assert.ok(requests.some(request=>request.authorization==='Bearer synthetic-import-only'));
    const conversation=await host.conversation('owner');
    assert.deepEqual(conversation.messages.map(message=>message.content),['原生配置迁移测试','迁移后的原生回复']);
    await runtime.control('model',{sessionId:info.sessionId,provider:'atb-imported',model:'second'});
    await host.close();settings={...settings,apiKey:'synthetic-new-legacy-value',model:'unwanted'};host=createNativeHost(options);
    const restored=await host.info('owner');
    assert.equal(restored.modelSelection.model,'second');
    await host.run('owner',{text:'继续'});
    assert.equal(requests.at(-1).body.model,'second');assert.equal(requests.at(-1).authorization,'Bearer synthetic-import-only');
    assert.equal((await host.balanceSettings('owner')).apiKey,'synthetic-import-only','balance uses official selected-provider credential rather than changed compatibility key');
    await host.configureModel('owner',{...settings,model:'third',selectedModels:['third'],apiKey:'synthetic-explicit-save'});
    assert.equal((await host.modelStatus('owner')).modelSelection.model,'third');
    assert.ok((await host.modelState('owner')).models.some(item=>JSON.parse(item.id).provider==='atb-imported'),'explicit save preserves unrelated official provider');
    await host.run('owner',{text:'显式保存配置后'});
    assert.equal(requests.at(-1).authorization,'Bearer synthetic-explicit-save');
    assert.equal(requests.at(-1).body.model,'third');
    const blank=await host.clearConversation('owner');
    assert.notEqual(blank.sessionId,restored.sessionId);
    assert.deepEqual((await host.conversation('owner')).messages,[]);
    assert.equal((await host.modelStatus('owner')).modelSelection.model,'third','fresh conversation retains selected model');
    await host.configureModel('owner',{...settings,model:'third',apiKey:''},{clearKey:true});
    assert.equal((await host.balanceSettings('owner')).apiKey,undefined,'deleting a saved module key also revokes its native credential');
    assert.equal((await host.modelStatus('owner')).modelReady,false,'deleted credentials cannot leave an apparently connected native model');
  }finally{await host.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});

test('native Models settings own whale selection, streaming, plugins and restart without ATB key',{timeout:90000},async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'atb-native-selected-')),requests=[],events=[],learned=[];
  const server=http.createServer(async(req,res)=>{
    const parts=[];for await(const part of req)parts.push(part);
    const body=JSON.parse(Buffer.concat(parts).toString());requests.push(body);
    const direct=body.messages.filter(row=>row.role==='user'&&!JSON.stringify(row.content).includes('Time sampled')).at(-1);
    if(JSON.stringify(direct?.content).includes('失败问题')){res.writeHead(500,{'Content-Type':'application/json'});res.end('{"error":{"message":"synthetic-native-failure"}}');return;}
    const tool=body.messages.some(row=>row.role==='user'&&JSON.stringify(row.content).includes('计算'))&&!body.messages.some(row=>row.role==='tool');
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const chunk=delta=>res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:1,model:body.model,choices:[{index:0,delta,finish_reason:null}]})+'\n\n');
    chunk({role:'assistant'});
    if(tool)chunk({tool_calls:[{index:0,id:'native-add',type:'function',function:{name:'fixture_add',arguments:'{"a":20,"b":22}'}}]});
    else {chunk({content:'原生'+body.model+'：'});chunk({content:'结果42'});}
    res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:1,model:body.model,choices:[{index:0,delta:{},finish_reason:tool?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15}})+'\n\n');res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let runtime,prompt='你是小鲸鱼。核心记忆：他说自然就好。';
  const options={directory,getSettings:()=>({apiKey:'',model:'',contextTurns:3}),
    registry:async()=>({definitions:[],execute:async()=>{throw Error('unused');}}),
    instructions:async()=>({prompt,memoryAllowed:()=>true}),
    onTurn:async(_owner,turn)=>learned.push(turn),
    extra:[{id:'fixture-tool',name:fileURLToPath(new URL('./fixtures/native-tool.js',import.meta.url))}],
    request:async()=>{throw Error('Legacy ATB model must never run');},
    runtimeFactory:config=>(runtime=createNativeRuntime(config)),
  };
  let host=createNativeHost(options);host.on('event',event=>events.push(event));
  try{
    const initial=await host.info('alice');assert.equal(initial.modelSource,'dsh');
    assert.equal(initial.modelReady,false,'fresh native credentials start blank');
    await runtime.control('credential-set',{ref:'ATB_SYNTHETIC_NATIVE_KEY',value:'synthetic-only'});
    await runtime.control('settings-update',{namespace:'llm-pi-ai',patch:{providers:{fixture:{api:'openai-completions',apiKeyEnv:'ATB_SYNTHETIC_NATIVE_KEY',baseURL:`http://127.0.0.1:${server.address().port}/v1`,models:[{id:'first',name:'First',contextWindow:65536,maxTokens:1024},{id:'second',name:'Second',contextWindow:65536,maxTokens:1024}],retryPolicy:{mode:'normal',maxRetries:0}}}}});
    await runtime.control('model',{sessionId:initial.sessionId,provider:'fixture',model:'first'});
    const ready=await host.modelStatus('alice');assert.equal(ready.modelReady,true);assert.equal(ready.modelSelection.model,'first');
    const deltas=[];const first=await host.run('alice',{text:'计算',onDelta:text=>deltas.push(text)});
    assert.equal(first.answer,'原生first：结果42');assert.equal(deltas.join(''),first.answer);
    assert.ok(requests.some(row=>row.messages.some(message=>message.role==='tool'&&JSON.stringify(message).includes('42'))));
    assert.ok(requests.some(row=>JSON.stringify(row).includes('你是小鲸鱼')));
    assert.ok(requests.some(row=>JSON.stringify(row).includes('核心记忆')));
    assert.ok(learned.some(row=>row.user==='计算'&&row.assistant===first.answer));
    await runtime.control('model',{sessionId:initial.sessionId,provider:'fixture',model:'second'});
    assert.equal((await host.run('alice',{text:'继续'})).answer,'原生second：结果42');
    const before=requests.length;assert.equal((await host.generate('alice',{messages:[{role:'user',content:'应答'}],instructions:'只说在呢',maxTokens:64})).answer,'原生second：结果42');
    assert.equal(requests.length,before+1);assert.equal(learned.length,2,'auxiliary must not become conversation/memory');
    assert.ok(events.some(row=>row.type==='delta'&&row.source==='voice'));
    await assert.rejects(host.run('alice',{text:'失败问题'}));
    await host.run('alice',{text:'恢复普通聊天'});
    assert.ok(!JSON.stringify(requests.at(-1)).includes('失败问题'),'native failed tool/query work cannot poison following turns');
    await host.close();host=createNativeHost(options);
    const restored=await host.info('alice');assert.equal(restored.sessionId,initial.sessionId);assert.equal(restored.modelSelection.model,'second');
    assert.equal((await host.run('alice',{text:'重启继续'})).answer,'原生second：结果42');
    assert.ok(JSON.stringify(requests.at(-1)).includes('继续'));
    prompt='你是小鲸鱼。记忆已清空。';await host.reset('alice');
    await host.run('alice',{text:'清空后普通聊天'});
    assert.ok(!JSON.stringify(requests.at(-1)).includes('他说自然就好'),'cleared core prompt cannot survive native persisted headers');
  }finally{await host.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});
