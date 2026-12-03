import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

test('voice phases publish durable presentation state without replacing the reply with a short listening notice',async()=>{
  const {exposePetControl}=await import('../server/native/pet-bridge.js');
  const calls=[],sections=[];let control;
  exposePetControl({config:()=>({main:{pets:[{id:'main',display:'desktop'}]}}),state:{writeSection:(...args)=>sections.push(args)},ctx:{provide:(_key,value)=>control=value,effect:()=>{}}},async(...args)=>{calls.push(args);return {kind:'json',status:200,obj:{}};});
  for(const phase of ['listening','thinking','synthesizing','speaking','listening','off'])await control.invoke('event',{type:'state',phase});
  assert.deepEqual(sections.map(row=>row[1].phase),['listening','thinking','synthesizing','speaking','listening','off']);
  assert.deepEqual(sections.map(row=>row[1].hold),[false,true,true,true,false,false]);
  assert.equal(calls.some(row=>row[0].includes('broadcast')),false,'state labels must not overwrite spoken reply text');
  await control.invoke('event',{type:'delta',text:'正在输出'});
  assert.equal(sections.at(-1)[1].hold,true,'streaming text stays until the final text or voice ends');
  await control.invoke('event',{type:'reply',text:'完整输出'});
  assert.equal(sections.at(-1)[1].hold,false);
  await control.invoke('event',{type:'state',phase:'speaking'});
  await control.invoke('event',{type:'reset'});
  assert.equal(sections.at(-1)[1].phase,'off');assert.equal(sections.at(-1)[1].hold,false);
});

test('repeated stop states and hiding the pet release streaming holds before the next activation',async()=>{
  const {exposePetControl}=await import('../server/native/pet-bridge.js');
  let control;const sections=[],pet={id:'main',display:'desktop'};
  exposePetControl({config:()=>({main:{pets:[pet]}}),state:{writeSection:(_key,value)=>sections.push(value)},ctx:{provide:(_key,value)=>control=value,effect:()=>{}}},async()=>({kind:'json',status:200,obj:{}}));
  await control.invoke('event',{type:'state',phase:'off'});
  await control.invoke('event',{type:'delta',text:'未完成片段'});
  await control.invoke('event',{type:'state',phase:'off'});
  assert.equal(sections.at(-1).hold,false,'same-phase off still terminates a text stream');
  await control.invoke('event',{type:'state',phase:'speaking'});pet.display='none';
  await control.invoke('event',{type:'state',phase:'off'});
  assert.equal(sections.at(-1).phase,'off','hidden pet state must not retain the old speaking phase');
});

test('desktop body click toggles once and preserves drag, right-click and Ctrl shortcuts',async()=>{
  const calls=[];class PetSprite{}
  PetSprite.prototype.onClick=()=>calls.push('original');
  const scope={PetSprite,isOpenShortcut:event=>event.ctrlKey,S:{postAction:async(url,body)=>calls.push({url,body})},BASE:'bridge'};
  vm.runInNewContext(await readFile(new URL('../server/native/pet-desktop.js',import.meta.url),'utf8'),scope);
  const pet=Object.assign(new PetSprite(),{dragState:{},pet:{id:'main'},stopThrow(){},stopMove(){}});
  pet.onClick({button:0});pet.onClick({button:0,ctrlKey:true});pet.onClick({button:2});
  pet.justDragged=true;pet.onClick({button:0});pet.justDragged=false;pet.dragState.active=true;pet.onClick({button:0});
  assert.equal(calls.length,2);assert.equal(calls[0].url,'bridge/atb/voice-toggle');assert.equal(calls[0].body.pet,'main');assert.equal(calls[1],'original');
});

test('old default font migrates once, preserving explicit fonts and other pet settings',async t=>{
  const {ensureReadablePetFont}=await import('../server/native/pet-bridge.js');
  const directory=await mkdtemp(path.join(tmpdir(),'atb-pet-font-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  for(const explicit of [false,true]){
    const userRoot=path.join(directory,String(explicit));await mkdir(userRoot);
    const configPaths={userFile:path.join(userRoot,'main-config.jsonc')};let data={pets:[{id:'main',display:'desktop',font:{family:'system',size:30,followPet:false}}],advanced:'preserve',...(explicit?{font:{family:'kaiti',size:27,followPet:true}}:{})};
    await writeFile(configPaths.userFile,JSON.stringify(data));
    ensureReadablePetFont({userRoot,configPaths},()=>data);
    const saved=JSON.parse(await readFile(configPaths.userFile));assert.equal(saved.advanced,'preserve');assert.deepEqual(saved.pets,data.pets);
    assert.deepEqual(saved.font,explicit?data.font:{family:'yahei',size:24,followPet:false});
    data={...saved,font:{family:'system',size:28,followPet:false}};await writeFile(configPaths.userFile,JSON.stringify(data));
    ensureReadablePetFont({userRoot,configPaths},()=>data);assert.deepEqual(JSON.parse(await readFile(configPaths.userFile)),data);
  }
});

test('optional font migration failure keeps the pet usable and retries next activation',async t=>{
  const {ensureReadablePetFont}=await import('../server/native/pet-bridge.js');
  const userRoot=await mkdtemp(path.join(tmpdir(),'atb-pet-font-retry-'));t.after(()=>rm(userRoot,{recursive:true,force:true}));
  const configPaths={userFile:path.join(userRoot,'main-config.jsonc')},data={pets:[{id:'main',display:'desktop'}]},warnings=[];
  await writeFile(configPaths.userFile,JSON.stringify(data));
  const blocked=configPaths.userFile+'.atb-font.tmp';await mkdir(blocked);
  const setup={userRoot,configPaths,log:{warn:message=>warnings.push(message)}};
  assert.doesNotThrow(()=>ensureReadablePetFont(setup,()=>data));
  assert.deepEqual(JSON.parse(await readFile(configPaths.userFile)),data,'failed update must preserve readable settings');
  await assert.rejects(readFile(path.join(userRoot,'atb-readable-font-v1')),{code:'ENOENT'});
  assert.equal(warnings.length,1);
  await rm(blocked,{recursive:true});
  ensureReadablePetFont(setup,()=>data);
  assert.equal(JSON.parse(await readFile(configPaths.userFile)).font.size,24);
  assert.equal(await readFile(path.join(userRoot,'atb-readable-font-v1'),'utf8'),'1');
});

test('reset clears queued speech even when the pet is hidden',async()=>{
  const {createPetMemory,exposePetControl}=await import('../server/native/pet-bridge.js');
  const config={main:{pets:[{id:'main',display:'desktop'}]}};let control;
  exposePetControl({config:()=>config,ctx:{provide:(_key,value)=>control=value,effect:()=>{}}},async()=>({kind:'json',status:200,obj:{events:{}}}));
  const memory=createPetMemory({state:{writePet(){}},config:()=>config,findPet:()=>({}),call:async()=>({reply:'旧回复'})});
  await memory.chatWithPet('main','测试');config.main.pets[0].display='none';
  await control.invoke('event',{type:'reset'});
  assert.deepEqual((await control.invoke('poll')).speech,[]);
});

test('pet chat uses exact user input and shared native journal without its own memory file',async()=>{
  const {createPetMemory}=await import('../server/native/pet-bridge.js');
  const calls=[],states=[],speech=[];
  const memory=createPetMemory({state:{writePet:(...args)=>states.push(args)},config:()=>({main:{pets:[{id:'main',display:'desktop'}]}}),findPet:(_cfg,id)=>id==='main'?{entry:'main',pet:{id},conf:{}}:null,
    call:async(route,body)=>{calls.push({route,body});if(route==='/pet-chat')return {reply:'已通过工具查到'};if(route==='/pet-history')return {messages:[{role:'user',content:'测试'},{role:'assistant',content:'已通过工具查到'}]};},queueSpeech:text=>speech.push(text)});
  assert.deepEqual(await memory.chatWithPet('main','查一查 [动作] 原文'),{ok:true,text:'已通过工具查到'});
  assert.equal(calls[0].route,'/pet-chat');assert.equal(calls[0].body.text,'查一查 [动作] 原文');
  assert.equal((await memory.readMemory()).main.main.messages.length,2);
  assert.deepEqual(speech,['已通过工具查到']);assert.ok(states.some(row=>row[1]==='say'));
  const before=calls.length;assert.equal((await memory.chatWithPet('main','看图',{attachmentId:'fixture'})).ok,false);
  assert.equal(calls.length,before,'unsupported attachments must not turn into a fake image answer');
  assert.equal((await memory.deleteHistory('main')).ok,false,'pet must not silently delete the shared DSH journal');
});
