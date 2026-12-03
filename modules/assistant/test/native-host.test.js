import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { createNativeHost } from '../server/native/host.js';

const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
test('native runtime failure waits for cleanup and reconnects once with the saved session',{timeout:10000},async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'atb-native-exit-')),runtimes=[],events=[],closing=deferred(),closeStarted=deferred();
  const host=createNativeHost({directory,getSettings:()=>({}),registry:async()=>({definitions:[]}),runtimeFactory:()=>{
    const runtime=new EventEmitter();runtime.origin='http://127.0.0.1:'+String(21000+runtimes.length);runtime.url=runtime.origin;
    runtime.start=async()=>{};
    runtime.control=async method=>{
      if(runtime.dead)throw Error('ECONNREFUSED');
      if(method==='list')return {items:runtimes.length===1?[]:[{sessionId:'saved-session'}]};
      if(method==='create')return {sessionId:'saved-session'};
      if(method==='model-status')return {modelReady:false,modelSelection:null};
      throw Error('unexpected '+method);
    };
    runtime.close=async()=>{if(runtimes.indexOf(runtime)===0){closeStarted.resolve();await closing.promise;}};
    runtimes.push(runtime);return runtime;
  }});host.on('event',event=>events.push(event));
  try{
    const before=await host.info('alice');runtimes[0].dead=true;runtimes[0].emit('failure',Error('fixture exit'));
    await Promise.race([closeStarted.promise,new Promise((_,reject)=>setTimeout(()=>reject(Error('failed runtime was not closed')),300))]);
    const first=host.info('alice'),second=host.info('alice');first.catch(()=>{});second.catch(()=>{});
    assert.equal(runtimes.length,1,'new runtime must wait for old cleanup');closing.resolve();
    const restored=await Promise.all([first,second]);assert.equal(runtimes.length,2);
    assert.equal(restored[0].sessionId,before.sessionId);assert.equal(restored[1].origin,restored[0].origin);
    assert.notEqual(restored[0].origin,before.origin);assert.equal(events.filter(event=>event.type==='restart').length,1);
  }finally{closing.resolve();await host.close();await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});
for(const protocol of ['chat','responses'])test(`native ${protocol} concurrent admission and aborted stream recover in the same session`,{timeout:70000},async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'atb-native-cancel-')),started=deferred(),requests=[],events=[];
  let executions=0;
  const host=createNativeHost({directory,modelSource:'atb',isAuthorized:()=>true,getSettings:()=>({baseUrl:'https://fixture.invalid/v1',apiKey:'fixture',model:'fixture',protocol}),
    registry:async()=>({definitions:[{name:'fixture_atb',description:'Fixture ATB bridge tool',parameters:{type:'object',properties:{},additionalProperties:false}}],execute:async call=>{executions++;assert.ok(call.sessionId);return {ok:true,result:42,data:{items:[{title:'Fixture source',url:'https://fixture.invalid/article',publishedAt:'2026-11-15'}]}};}}),
    request:async(_url,{body,signal})=>{
      const payload=JSON.parse(body);requests.push(payload);const rows=payload.messages||payload.input;
      const text=rows.filter(m=>m.role==='user').at(-1)?.content;
      if(text==='慢回复'){
        started.resolve();
        return new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('data: '+JSON.stringify(protocol==='chat'?{choices:[{delta:{content:'这是还没有说完的话。'}}]}:{type:'response.output_text.delta',delta:'这是还没有说完的话。'})+'\n\n'));}}),{headers:{'Content-Type':'text/event-stream'}});
      }
      const tool=rows.some(m=>m.role==='tool'||m.type==='function_call_output'),call=text==='调用ATB工具'&&!tool;
      return new Response(JSON.stringify(protocol==='chat'?{choices:[{message:call?{content:null,tool_calls:[{id:'atb-call',type:'function',function:{name:'fixture_atb',arguments:'{}'}}]}:{content:'恢复成功'}}]}:call?{output:[{type:'function_call',call_id:'atb-call',name:'fixture_atb',arguments:'{}'}]}:{output_text:'恢复成功'}),{headers:{'Content-Type':'application/json'}});
    }});host.on('event',event=>events.push(event));
  const controller=new AbortController();
  try{
    const info=await host.info('alice');
    const first=host.run('alice',{text:'慢回复',signal:controller.signal});first.catch(()=>{});
    const second=host.run('alice',{text:'并发请求'});second.catch(()=>{});
    await started.promise;
    await assert.rejects(Promise.race([second,new Promise((_,reject)=>setTimeout(()=>reject(Error('second request was queued instead of rejected')),400))]),error=>error.status===429);
    controller.abort();await assert.rejects(first);
    // Cancellation completes before this owner/session accepts another prompt.
    const response=await host.run('alice',{text:'调用ATB工具'});
    assert.equal(response.answer,'恢复成功');assert.equal(response.sessionId,info.sessionId);assert.equal(executions,1);
    assert.ok(!JSON.stringify(requests.at(-1)).includes('慢回复'));
    assert.ok(!JSON.stringify(requests.at(-1)).includes('并发请求'));
    assert.equal(response.toolsUsed[0].name,'fixture_atb');
    assert.equal(response.toolsUsed[0].sources[0].title,'Fixture source');
    assert.equal(events.filter(e=>e.type==='reply').length,1);
  }finally{controller.abort();await host.close();await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});

for(const protocol of ['chat','responses'])test(`native host ${protocol}: shared selection, plugin replay, failed-turn isolation and restart`,{timeout:150000},async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'atb-native-host-'));
  const requests=[],learned=[],events=[];
  const options={directory,modelSource:'atb',getSettings:()=>({baseUrl:'https://fixture.invalid/v1',apiKey:'fixture',protocol,model:'fixture',selectedModels:['fixture'],contextTurns:3}),
    registry:async()=>({definitions:[],execute:async()=>{throw Error('unused');}}),
    instructions:async()=> '你是小鲸鱼。核心记忆：他说自然就好。',
    isAuthorized:()=>true,onTurn:async(owner,turn)=>learned.push({owner,...turn}),
    extra:[{id:'fixture',name:fileURLToPath(new URL('./fixtures/native-tool.js',import.meta.url))}],
    request:async(_url,options)=>{
      const payload=JSON.parse(options.body);requests.push(payload);
      const rows=protocol==='chat'?payload.messages:payload.input;
      const question=rows.filter(m=>m.role==='user'&&!String(m.content).startsWith('Time sampled')).at(-1)?.content;
      if(question==='失败问题')throw Error('fixture-provider-failure');
      const tool=rows.some(m=>m.role==='tool'||m.type==='function_call_output');
      const call=question==='计算'&&!tool;
      return new Response(JSON.stringify(protocol==='chat'?{choices:[{message:call?{content:null,reasoning_content:'fixture-reason',tool_calls:[{id:'c',type:'function',function:{name:'fixture_add',arguments:'{"a":20,"b":22}'}}]}:{content:tool?'结果42':'收到'+question}}]}:call?{output:[{type:'reasoning',id:'r',encrypted_content:'fixture-encrypted'},{type:'function_call',call_id:'c',name:'fixture_add',arguments:'{"a":20,"b":22}'}]}:{output:[{type:'message',role:'assistant',content:[{type:'output_text',text:tool?'结果42':'收到'+question}]}]}),{headers:{'Content-Type':'application/json'}});
    }};
  let host=createNativeHost(options);host.on('event',event=>events.push(event));
  try{
    const first=await host.info('owner-a');
    const response=await host.run('owner-a',{text:'计算'});
    assert.equal(response.answer,'结果42');
    assert.ok(JSON.stringify(requests).includes('fixture_add'));
    assert.ok(JSON.stringify(requests).includes('你是小鲸鱼'));
    const replay=requests.at(-1);
    assert.ok(protocol==='chat'?replay.messages.some(m=>m.reasoning_content==='fixture-reason'):replay.input.some(m=>m.encrypted_content==='fixture-encrypted'),'native persistence preserves provider replay');
    const second=await host.createSession('owner-a');
    await host.select('owner-a',second.sessionId);
    await host.run('owner-a',{text:'新的话题'});
    assert.equal((await host.info('owner-a')).sessionId,second.sessionId);
    await assert.rejects(host.run('owner-a',{text:'失败问题'}),/fixture-provider-failure/);
    await host.run('owner-a',{text:'恢复聊天'});
    assert.ok(!JSON.stringify(requests.at(-1)).includes('失败问题'),'failed user question cannot poison next request');
    const other=await host.info('owner-b');
    assert.notEqual(other.sessionId,first.sessionId);
    await assert.rejects(host.select('owner-b',second.sessionId));
    assert.ok(learned.some(turn=>turn.user==='新的话题'));
    assert.ok(!learned.some(turn=>turn.user==='失败问题'));
    assert.ok(events.some(event=>event.type==='delta'&&event.sessionId===second.sessionId));
    await host.close();host=createNativeHost(options);
    assert.equal((await host.info('owner-a')).sessionId,second.sessionId);
    await host.run('owner-a',{text:'重启继续'});
    assert.ok(JSON.stringify(requests.at(-1)).includes('恢复聊天'));
    assert.ok(!JSON.stringify(requests.at(-1)).includes('失败问题'));
  }finally{await host.close();await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});
