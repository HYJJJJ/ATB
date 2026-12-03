import test from 'node:test';
import assert from 'node:assert/strict';
import {createPetRelay} from '../public/pet-relay.js';

test('clearing a failed stream is a barrier before newer reply text and phase',async()=>{
  const writes=[];let release;
  const relay=createPetRelay({api:async(_url,body)=>{writes.push(body);if(writes.length===1)await new Promise(resolve=>release=resolve);},onCommand:()=>{},onSpeech:()=>{}});
  relay.setEnabled(true);relay.event({type:'state',phase:'off'});
  relay.event({type:'delta',text:'旧片段'});relay.event({type:'state',phase:'thinking'});
  relay.event({type:'reset'});relay.event({type:'reply',text:'新回复'});relay.event({type:'state',phase:'speaking'});
  release();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(writes.map(row=>row.type),['state','reset','reply','state'],'new reply and phase must be delivered after the clear');
  assert.equal(writes[2].text,'新回复');assert.equal(writes[3].phase,'speaking');
});

test('pet relay drops obsolete account replies and coalesces pending text without duplicate playback',async()=>{
  let release;const replies=[],commands=[],writes=[];
  const relay=createPetRelay({api:async(url,body)=>{if(body){writes.push(body);return{};}return new Promise(resolve=>release=resolve);},onCommand:label=>commands.push(label),onSpeech:text=>replies.push(text)});
  relay.setEnabled(true);const old=relay.poll();relay.setEnabled(false);release({speech:[{text:'旧账户'}],events:[{label:'旧命令'}]});await old;
  assert.deepEqual(replies,[]);assert.deepEqual(commands,[]);
  relay.setEnabled(true);const current=relay.poll();release({speech:[{text:'新回复'}],events:[{label:'打开 ATB 主界面'}]});await current;
  assert.deepEqual(replies,['新回复']);assert.equal(commands.length,1);
  relay.event({type:'delta',text:'一'});relay.event({type:'delta',text:'一二'});relay.event({type:'delta',text:'一二三'});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(writes.at(-1).text,'一二三');assert.equal(writes.length,2);
});

test('second pet click can stop voice while the first click is still preparing',async()=>{
  const calls=[],spoken=[];let finish;
  const relay=createPetRelay({api:async()=>({events:[{label:'开启／停止语音对话'}],speech:[{text:'不能在停止后开始朗读'}]}),onCommand:label=>{calls.push(label);if(calls.length===1)return new Promise(resolve=>finish=resolve);},onSpeech:text=>spoken.push(text)});
  relay.setEnabled(true);await relay.poll();await new Promise(resolve=>setImmediate(resolve));
  try{await relay.poll();await new Promise(resolve=>setImmediate(resolve));assert.equal(calls.length,2);assert.deepEqual(spoken,[]);}
  finally{finish();relay.setEnabled(false);}
});

test('pet menu remains responsive while a reply is being spoken',async()=>{
  let finishSpeech;const commands=[];let reads=0;
  const relay=createPetRelay({api:async()=>++reads===1?{speech:[{text:'一段长回复'}]}:{events:[{label:'开启／停止语音对话'}]},onCommand:label=>commands.push(label),onSpeech:()=>new Promise(resolve=>finishSpeech=resolve)});
  relay.setEnabled(true);const first=relay.poll();
  await new Promise(resolve=>setImmediate(resolve));
  try{await relay.poll();assert.deepEqual(commands,['开启／停止语音对话']);}
  finally{finishSpeech();await first;}
});

test('pet availability stops speech before consuming stale commands or queued speech',async()=>{
  const availability=[],commands=[],spoken=[];let available=true,signal;
  const relay=createPetRelay({api:async()=>({installed:available,visible:available,desktopRunning:available,events:[{label:'old menu'}],speech:[{text:'reply'}]}),onAvailability:value=>availability.push(value),onCommand:label=>commands.push(label),onSpeech:(_text,current)=>{spoken.push(_text);signal=current;return new Promise(()=>{});}});
  relay.setEnabled(true);await relay.poll();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(availability,[true]);assert.equal(signal.aborted,false);
  available=false;await relay.poll();
  assert.deepEqual(availability,[true,false]);assert.equal(signal.aborted,true);
  assert.deepEqual(commands,['old menu']);assert.deepEqual(spoken,['reply']);
});

test('switching accounts during a menu action drops the remaining old actions',async()=>{
  const commands=[];let relay;
  relay=createPetRelay({api:async()=>({events:[{label:'first'},{label:'old-account'}]}),onCommand:label=>{commands.push(label);relay.setEnabled(false);},onSpeech:()=>{}});
  relay.setEnabled(true);await relay.poll();assert.deepEqual(commands,['first']);
});

test('pending final text replaces old deltas and new account events survive an old failed write',async()=>{
  const writes=[];let fail;
  const relay=createPetRelay({api:async(_url,body)=>{writes.push(body);if(writes.length===1)await new Promise((_resolve,reject)=>fail=reject);},onCommand:()=>{},onSpeech:()=>{}});
  relay.setEnabled(true);relay.event({type:'state',phase:'speaking'});
  relay.event({type:'delta',text:'半句'});relay.event({type:'reply',text:'完整回复'});
  relay.setEnabled(false);relay.setEnabled(true);relay.event({type:'reply',text:'新账户回复'});fail(Error('old disconnected'));
  await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(writes.map(row=>row.text).filter(Boolean),['新账户回复']);
  let release;writes.length=0;
  const queued=createPetRelay({api:async(_url,body)=>{writes.push(body);if(writes.length===1)await new Promise(resolve=>release=resolve);},onCommand:()=>{},onSpeech:()=>{}});
  queued.setEnabled(true);queued.event({type:'state',phase:'thinking'});queued.event({type:'reply',text:'最终回复'});queued.event({type:'delta',text:'新的一轮'});queued.event({type:'reply',text:'新的一轮完整回复'});release();
  await new Promise(resolve=>setImmediate(resolve));assert.equal(writes.length,2);assert.equal(writes[1].text,'新的一轮完整回复');
});
