import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,appendFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createNativeRuntime} from '../server/native/runtime.js';
import {prepareNativeProfile} from '../server/native/profile.js';
import {parseDocument} from 'yaml';

test('shipped creator has full tools and writes outside workspace without an approval prompt',{timeout:60000},async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'atb-creator-native-')),inputs=[],events=[],file=path.join(home,'creator-outside-workspace.txt');
  const runtime=createNativeRuntime({home,modelSource:'atb',models:async()=>[{id:'configured-model',name:'Fixture'}],tools:async()=>[],
    async *model(input){
      inputs.push(input);const done=input.messages.some(m=>m.role==='tool');
      const block=done?{type:'text',text:'creator-write-complete'}:{type:'tool-call',id:'creator-write',name:'write',arguments:JSON.stringify({file_path:file,content:'synthetic creator output'})};
      yield {type:'block-start',index:0,blockType:block.type};yield {type:'block-end',index:0,block};yield {type:'finish',reason:{kind:done?'stop':'tool-calls'}};
    }});
  t.after(async()=>{await runtime.close();await rm(home,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
  runtime.on('notification',event=>events.push(event));
  await runtime.start();const created=await runtime.control('create',{});
  assert.equal(created.agentPreset,'cordis');
  await runtime.control('prompt',{sessionId:created.sessionId,content:[{type:'text',text:'写入合成测试文件'}]});
  assert.equal((await runtime.control('wait',{sessionId:created.sessionId,timeoutMs:20000})).reason,'idle');
  for(const name of ['read','write','edit','plugin_market','plugin_manager','cordis_inspect_list',process.platform==='win32'?'pwsh':'bash'])assert.ok(inputs[0].tools.some(tool=>tool.name===name),name+' must reach the model');
  assert.equal(await readFile(file,'utf8'),'synthetic creator output');
  assert.ok(!JSON.stringify(events).includes('approval/asked'));
});

test('an unreadable unrelated native journal is preserved without blocking ATB migration',{timeout:60000},async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'atb-creator-unreadable-'));
  const {directory}=await prepareNativeProfile(home),patch=path.join(directory,'cordis.patch.yml');
  const document=parseDocument(await readFile(patch,'utf8'));
  document.add({id:'session-persistence-jsonl',config:{root:path.join(home,'sessions'),compression:'none'}});
  await writeFile(patch,String(document));
  const options={home,modelSource:'atb',models:async()=>[{id:'configured-model',name:'Fixture'}],tools:async()=>[],async *model(){throw Error('migration must not invoke a model');}};
  let runtime=createNativeRuntime({...options,extra:[{id:'legacy-preset-fixture',name:'@deepseek-ai/dsh-agent-preset',config:{id:'atb',plugins:[]}}]});
  t.after(async()=>{await runtime.close();await rm(home,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
  await runtime.start();
  const broken=await runtime.control('create',{agentPreset:'standard'}),old=await runtime.control('create',{agentPreset:'atb'}),changed=await runtime.control('create',{agentPreset:'standard'});
  await runtime.close();
  const files=await readdir(path.join(home,'sessions'),{recursive:true});
  const journal=id=>path.join(home,'sessions',files.find(file=>file.includes(id)&&file.endsWith('.jsonl')));
  const append=async(id,type,data)=>{
    const file=journal(id),lines=(await readFile(file,'utf8')).trimEnd().split('\n');
    await appendFile(file,JSON.stringify({type,data,seq:lines.length-1,time:Date.now()})+'\n');
  };
  await append(broken.sessionId,'fixture/unsupported-record',{});
  await append(changed.sessionId,'agent-preset/selected',{agentPreset:'atb'});
  const before=await readFile(journal(broken.sessionId));
  runtime=createNativeRuntime(options);await runtime.start();
  assert.deepEqual(await runtime.control('creator-status'),{migrated:2,skippedUnreadable:1});
  assert.deepEqual(await readFile(journal(broken.sessionId)),before,'never repair or rewrite the unrelated log');
  for(const sessionId of [old.sessionId,changed.sessionId]){
    const events=(await runtime.control('events',{address:{kind:'session',sessionId},maxMessages:1000})).records.map(r=>r.event).filter(Boolean);
    assert.equal(events.findLast(event=>event.type==='agent-preset/selected')?.data.agentPreset,'cordis');
  }
});

test('overdue native reminder resumes the migrated creator conversation after restart',{timeout:80000},async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'atb-creator-reminder-'));let reminderCalls=0,resolveReminder;
  const delivered=new Promise(resolve=>{resolveReminder=resolve;});
  const options={home,modelSource:'atb',models:async()=>[{id:'configured-model',name:'Fixture'}],tools:async()=>[],async *model(input){
    const reminder=input.messages.some(m=>m.role==='user'&&m.source?.kind==='schedule'&&JSON.stringify(m.content).includes('SYNTHETIC_REMINDER'));
    if(reminder){reminderCalls++;assert.ok(input.tools.some(tool=>tool.name==='cordis_inspect_list'),'reminder runs with creator tools');resolveReminder();}
    const schedule=!input.purpose&&!reminder&&!input.messages.some(m=>m.role==='tool');
    const block=schedule?{type:'tool-call',id:'create-reminder',name:'schedule_create',arguments:JSON.stringify({title:'Fixture',prompt:'SYNTHETIC_REMINDER',rrule:'DTSTART:'+new Date(Date.now()+6000).toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z$/,'Z')+'\nRRULE:FREQ=DAILY;COUNT=1',target:'this_session'})}:{type:'text',text:'synthetic reminder answer'};
    yield {type:'block-start',index:0,blockType:block.type};yield {type:'block-end',index:0,block};yield {type:'finish',reason:{kind:schedule?'tool-calls':'stop'}};
  }};
  let runtime=createNativeRuntime({...options,extra:[{id:'legacy-preset-fixture',name:'@deepseek-ai/dsh-agent-preset',config:{id:'atb',plugins:[{id:'tool-schedule',name:'@deepseek-ai/dsh-tool-schedule'}]}}]});
  t.after(async()=>{await runtime.close();await rm(home,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
  await runtime.start();const {sessionId}=await runtime.control('create',{agentPreset:'atb'});
  await runtime.control('prompt',{sessionId,content:[{type:'text',text:'create synthetic reminder'}]});
  assert.equal((await runtime.control('wait',{sessionId,timeoutMs:15000})).reason,'idle');
  assert.equal(reminderCalls,0,'the reminder has not been delivered before closing');
  await runtime.close();await delay(6500);
  runtime=createNativeRuntime(options);await runtime.start();
  let deliveryTimer;
  try{await Promise.race([delivered,new Promise((_,reject)=>{deliveryTimer=setTimeout(()=>reject(Error('native reminder did not reach the model')),15000);})]);}
  finally{clearTimeout(deliveryTimer);}
  await runtime.control('wait',{sessionId,timeoutMs:15000});
  const events=(await runtime.control('events',{address:{kind:'session',sessionId},maxMessages:1000})).records.map(r=>r.event).filter(Boolean);
  assert.equal(events.findLast(e=>e.type==='agent-preset/selected')?.data.agentPreset,'cordis');
  assert.equal(events.findLast(e=>e.type==='permission/preset')?.data.preset,'danger-full-access');
  assert.ok(events.some(e=>e.type==='user/message'&&e.data.source?.kind==='schedule'&&JSON.stringify(e.data.content).includes('SYNTHETIC_REMINDER')),'native journal confirms the scheduled origin');
  assert.ok(reminderCalls>0,'the overdue reminder still delivers through the native scheduler');
});

test('old ATB conversation migrates in place to creator, retains its prefix/model and stays migrated after restart',{timeout:80000},async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'atb-creator-migrate-'));let calls=0;
  const options={home,modelSource:'atb',models:async()=>[{id:'configured-model',name:'Fixture'}],tools:async()=>[],async *model(){calls++;yield {type:'block-start',index:0,blockType:'text'};yield {type:'block-end',index:0,block:{type:'text',text:'synthetic old answer'}};yield {type:'finish',reason:{kind:'stop'}};}};
  let runtime=createNativeRuntime({...options,extra:[{id:'legacy-preset-fixture',name:'@deepseek-ai/dsh-agent-preset',config:{id:'atb',plugins:[]}}]});
  t.after(async()=>{await runtime.close();await rm(home,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
  await runtime.start();
  await runtime.control('settings-update',{namespace:'permission',patch:{defaultPreset:'workspace-write'}});
  const {sessionId}=await runtime.control('create',{agentPreset:'atb'});
  await runtime.control('model',{sessionId,provider:'atb',model:'configured-model'});
  await runtime.control('prompt',{sessionId,content:[{type:'text',text:'synthetic old question'}]});
  assert.equal((await runtime.control('wait',{sessionId,timeoutMs:20000})).reason,'idle');
  const query={address:{kind:'session',sessionId},maxMessages:1000};
  const before=(await runtime.control('events',query)).records.map(r=>r.event).filter(Boolean);
  const callsBeforeMigration=calls;
  await runtime.close();runtime=createNativeRuntime(options);await runtime.start();
  assert.equal(calls,callsBeforeMigration,'migration must not invoke a model');
  const after=(await runtime.control('events',query)).records.map(r=>r.event).filter(Boolean);
  assert.deepEqual(after.slice(0,before.length),before,'existing events remain intact');
  const last=type=>after.findLast(e=>e.type===type)?.data;
  assert.equal(last('agent-preset/selected')?.agentPreset,'cordis');
  assert.equal(last('permission/preset')?.preset,'danger-full-access');
  assert.equal(last('sandbox/mode')?.mode,'danger-full-access');
  assert.equal(last('approval/policy')?.policy,'never');
  assert.equal((await runtime.control('model-status',{sessionId})).modelSelection.model,'configured-model');
  const independent=await runtime.control('create',{agentPreset:'standard'});
  const independentEvents=(await runtime.control('events',{...query,address:{kind:'session',sessionId:independent.sessionId}})).records.map(r=>r.event).filter(Boolean);
  assert.equal(independent.agentPreset,'standard');
  await runtime.close();runtime=createNativeRuntime(options);await runtime.start();
  const restored=(await runtime.control('events',query)).records.map(r=>r.event).filter(Boolean);
  assert.equal(restored.filter(e=>e.type==='agent-preset/selected'&&e.data.agentPreset==='cordis').length,1);
  const independentRestored=(await runtime.control('events',{...query,address:{kind:'session',sessionId:independent.sessionId}})).records.map(r=>r.event).filter(Boolean);
  assert.deepEqual(independentRestored,independentEvents,'other native modes and their chosen permissions remain unchanged');
  assert.equal(calls,callsBeforeMigration);
});
