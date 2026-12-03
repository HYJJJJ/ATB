import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {createNativeHost} from '../server/native/host.js';
import {createNativeRuntime} from '../server/native/runtime.js';

const settings={baseUrl:'https://fixture.invalid/v1',apiKey:'fixture',model:'fixture',protocol:'chat'};
const json=message=>new Response(JSON.stringify({choices:[{message}]}),{headers:{'Content-Type':'application/json'}});
const latch=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};

test('reset and restart exclude interrupted native work before another provider request',{timeout:45000},async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'atb-native-reset-')),started=latch(),inputs=[];
  const options={directory,modelSource:'atb',getSettings:()=>settings,registry:async()=>({definitions:[]}),request:async(_url,{body})=>{
    const payload=JSON.parse(body);inputs.push(payload);
    if(payload.messages.at(-1).content==='RESET_FAILED_TURN'){
      started.resolve();return new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('data: '+JSON.stringify({choices:[{delta:{content:'partial-reset-answer'}}]})+'\n\n'));}}),{headers:{'Content-Type':'text/event-stream'}});
    }
    return json({content:'success'});
  }};
  let host=createNativeHost(options);
  try{
    const pending=host.run('alice',{text:'RESET_FAILED_TURN'});pending.catch(()=>{});await started.promise;
    // In-flight identities must already be durable, including a crash before turn/end.
    const file=path.join(directory,createHash('sha256').update('alice').digest('hex'),'atb-session.json');
    const saved=JSON.parse(await readFile(file,'utf8'));
    assert.ok(saved.inFlight?.length,'journal in-flight IDs before calling provider');
    await host.reset('alice');await assert.rejects(pending);
    await host.close();host=createNativeHost(options);
    await host.run('alice',{text:'NEXT_TURN'});
    assert.ok(!JSON.stringify(inputs.at(-1)).includes('RESET_FAILED_TURN'));
    assert.ok(!JSON.stringify(inputs.at(-1)).includes('partial-reset-answer'));
  }finally{await host.close();await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});

for(const kind of ['atb','native','atb-batch','native-batch','desktop'])test(`native ${kind} tools share a total budget and reserve the answer round`,{timeout:45000},async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'atb-native-budget-'));let executed=0,round=0;const inputs=[];
  const nativeTool=kind.startsWith('native'),batch=kind.endsWith('batch'),expected=kind==='desktop'?12:batch?4:6;
  const name=nativeTool?'fixture_add':'fixture_atb';
  const host=createNativeHost({directory,modelSource:'atb',getSettings:()=>settings,
    extra:nativeTool?[{id:'fixture',name:fileURLToPath(new URL('./fixtures/native-tool.js',import.meta.url))}]:[],
    registry:async()=>({definitions:nativeTool?[]:[{name,description:'fixture',parameters:{type:'object',properties:{}}},...(kind==='desktop'?[{name:'desktop_interact',description:'fixture desktop',parameters:{type:'object',properties:{}}}]:[])],execute:async()=>{executed++;return {ok:true};}}),
    request:async(_url,{body})=>{
      const payload=JSON.parse(body);
      if(!payload.messages.some(m=>m.role==='user'&&m.content==='执行多次'))return json({content:'fixture title'});
      inputs.push(payload);round++;
      if(round<=8&&payload.tools?.length)return json({content:null,tool_calls:Array.from({length:batch?4:2},(_,i)=>({id:`call-${round}-${i}`,type:'function',function:{name,arguments:JSON.stringify(nativeTool?{a:20,b:22}:{})}}))});
      return json({content:'final answer'});
    }});
  try{
    const answer=await host.run('alice',{text:'执行多次'});
    assert.equal(answer.answer,'final answer');
    if(!nativeTool)assert.equal(executed,expected);
    else assert.equal(inputs.at(-1).messages.filter(m=>m.role==='tool'&&m.content==='42').length,expected,'third-party executions use same budget');
    assert.equal(inputs.at(-1).tools,undefined,'final answer receives no tool catalogue');
    assert.equal(round,kind==='desktop'?7:batch?3:4,'reserve the final answer and reject whole over-budget batches');
  }finally{await host.close();await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});

test('abort before prompt admission settles and the same owner can ask again',{timeout:20000},async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'atb-native-early-abort-')),entered=latch(),released=latch(),controller=new AbortController();let intercepted=false;
  const host=createNativeHost({directory,modelSource:'atb',getSettings:()=>settings,registry:async()=>({definitions:[]}),
    runtimeFactory:options=>{
      const runtime=createNativeRuntime(options),control=runtime.control;
      runtime.control=async(method,params,opts)=>{
        if(method==='prompt'&&!intercepted){intercepted=true;entered.resolve();await released.promise;throw new DOMException('not admitted','AbortError');}
        return control(method,params,opts);
      };return runtime;
    },request:async()=>json({content:'success'})});
  try{
    const pending=host.run('alice',{text:'not admitted',signal:controller.signal});pending.catch(()=>{});
    await Promise.race([entered.promise,new Promise((_,reject)=>setTimeout(()=>reject(Error('prompt interception not reached')),10000))]);
    controller.abort();released.resolve();
    await assert.rejects(Promise.race([pending,new Promise((_,reject)=>setTimeout(()=>reject(Error('early cancellation hung waiting for a nonexistent turn/end')),3000))]),error=>error.name==='AbortError');
    assert.equal((await host.run('alice',{text:'ask again'})).answer,'success');
  }finally{controller.abort();released.resolve();await host.close();await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});

test('native scheduled reminders get a fresh tool budget without becoming owner memories',{timeout:25000},async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'atb-native-reminder-')),reminded=latch(),learned=[];let operations=0;
  const tool=name=>({name,description:'fixture operation',parameters:{type:'object',properties:{}}});
  const host=createNativeHost({directory,modelSource:'atb',getSettings:()=>settings,registry:async()=>({definitions:[tool('fixture_atb')],execute:async()=>{operations++;return {ok:true};}}),onTurn:async(_owner,turn)=>learned.push(turn),
    request:async(_url,{body})=>{
      const payload=JSON.parse(body),rows=payload.messages,latest=rows.findLast(m=>m.role==='user')?.content||'';
      if(latest.includes('SCHEDULED_REMINDER')){
        const lastUser=rows.findLastIndex(m=>m.role==='user');
        if(!rows.slice(lastUser).some(m=>m.role==='tool'))return json({content:null,tool_calls:[{id:'reminder-operation',type:'function',function:{name:'fixture_atb',arguments:'{}'}}]});
        return json({content:'提醒已送达'});
      }
      if(!rows.some(m=>m.role==='user'&&m.content==='设置测试提醒'))return json({content:'fixture title'});
      const results=rows.filter(m=>m.role==='tool');
      if(!results.length)return json({content:null,tool_calls:Array.from({length:5},(_,i)=>({id:'initial-'+i,type:'function',function:{name:'fixture_atb',arguments:'{}'}}))});
      if(results.length===5){const at=new Date(Date.now()+2500).toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z');return json({content:null,tool_calls:[{id:'create-reminder',type:'function',function:{name:'schedule_create',arguments:JSON.stringify({title:'Fixture reminder',prompt:'SCHEDULED_REMINDER',rrule:'DTSTART:'+at+'\nRRULE:FREQ=DAILY;COUNT=1',target:'this_session'})}}]});}
      return json({content:'提醒已设置'});
    }});
  host.on('event',event=>{if(event.type==='reply'&&event.reply==='提醒已送达')reminded.resolve();});
  try{
    await host.run('alice',{text:'设置测试提醒'});
    await Promise.race([reminded.promise,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('scheduled reminder did not receive a fresh native turn')),8000);timer.unref();})]);
    assert.equal(operations,6,'five initial operations plus one reminder operation');
    assert.equal(learned.length,1,'scheduled instructions are not user statements to remember');
  }finally{await host.close();await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});
