import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createNativeRuntime} from '../server/native/runtime.js';

test('the native conversation can call music_status through its real tool loop',{timeout:60000},async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'atb-music-tool-')),inputs=[];
 const runtime=createNativeRuntime({home,modelSource:'atb',models:async()=>[{id:'configured-model',name:'Fixture'}],tools:async()=>[],
  async *model(input){
   inputs.push(input);
   const done=input.messages.some(row=>row.role==='tool'&&JSON.stringify(row).includes('music-query'));
   const block=done?{type:'text',text:'music-state-read'}:{type:'tool-call',id:'music-query',name:'music_status',arguments:'{"after":0}'};
   yield {type:'block-start',index:0,blockType:block.type};yield {type:'block-end',index:0,block};
   yield {type:'finish',reason:{kind:done?'stop':'tool-calls'}};
  }});
 try{
  await runtime.start();const session=await runtime.control('create');
  await runtime.control('prompt',{...session,content:[{type:'text',text:'查询当前播放状态'}]});
  assert.equal((await runtime.control('wait',{...session,timeoutMs:20000})).reason,'idle');
  assert.ok(inputs[0].tools.some(tool=>tool.name==='music_status'));
  const result=inputs.flatMap(input=>input.messages).find(row=>row.role==='tool'&&JSON.stringify(row).includes('music-query'));
  assert.ok(result,'real DSH tool output is delivered back to the model');
  assert.match(JSON.stringify(result),/streamId/);assert.match(JSON.stringify(result),/available/);assert.match(JSON.stringify(result),/cursor/);
 }finally{await runtime.close();await rm(home,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});
