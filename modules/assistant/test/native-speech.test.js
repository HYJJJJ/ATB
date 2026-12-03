import test from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import SpeechToText from '@deepseek-ai/dsh-experimental-speech-to-text';

const bridge=await import('../server/native/speech.js').catch(()=>({}));
const pcm=Buffer.alloc(32000).toString('base64');
async function fixture(t){
  assert.equal(typeof bridge.nativeSpeech,'function','native speech bridge exists');
  const ctx=new Context();
  new SpeechToText(ctx,{defaultProvider:{get:()=> 'test-local'},language:{get:()=> 'zh'}});
  t.after(()=>ctx.fiber.dispose());
  const seen=[];let pending=false;
  const dispose=ctx.speechToText.register({info:{id:'test-local',name:'Test local',location:'host-local',languages:['zh']},
    async transcribe(input,signal){seen.push(input);if(pending)await new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));return {text:' 小金鱼，今天24度吗？ ',audioSeconds:1,inferenceSeconds:.01};}});
  return {ctx,seen,dispose,set pending(value){pending=value;}};
}
test('DSH speech bridge uses the selected real service, canonical WAV and no agent messages',async t=>{
  const h=await fixture(t),signal=new AbortController().signal;
  assert.equal((await bridge.nativeSpeech(h.ctx,'status',{},signal)).selection.providerId,'test-local');
  assert.equal((await bridge.nativeSpeech(h.ctx,'prepare',{},signal)).prepared,true);
  const result=await bridge.nativeSpeech(h.ctx,'transcribe',{pcm},signal);
  assert.equal(result.text,'小金鱼，今天24度吗？');assert.equal(h.seen.length,1);
  const wav=Buffer.from(h.seen[0].audio);assert.equal(wav.toString('ascii',0,4),'RIFF');assert.equal(wav.readUInt32LE(24),16000);assert.equal(wav.readUInt16LE(22),1);assert.equal(wav.readUInt32LE(40),32000);assert.equal(h.seen[0].language,'zh');
});
test('DSH speech bridge rejects malformed and oversized audio before provider invocation',async t=>{
  const h=await fixture(t);
  for(const invalid of ['', '!'.repeat(1600), Buffer.alloc(3201).toString('base64'),Buffer.alloc(960002).toString('base64')])await assert.rejects(bridge.nativeSpeech(h.ctx,'transcribe',{pcm:invalid},new AbortController().signal));
  assert.equal(h.seen.length,0);
});
test('DSH speech cancellation drains the old job and later transcription recovers',async t=>{
  const h=await fixture(t),controller=new AbortController();h.pending=true;
  const running=bridge.nativeSpeech(h.ctx,'transcribe',{pcm},controller.signal);running.catch(()=>{});
  while(!h.seen.length)await new Promise(resolve=>setImmediate(resolve));
  controller.abort();await assert.rejects(running,{name:'AbortError'});h.pending=false;
  assert.equal((await bridge.nativeSpeech(h.ctx,'transcribe',{pcm},new AbortController().signal)).text,'小金鱼，今天24度吗？');
  await h.dispose();await assert.rejects(bridge.nativeSpeech(h.ctx,'transcribe',{pcm},new AbortController().signal),/提供方|不可用/);
});

for(const inspectedPhase of ['standby','unprepared'])test('DSH preparation starts loading after activation inspection ends in '+inspectedPhase,async t=>{
  const h=await fixture(t),listeners=new Set();let state={phase:'checking'},preparing=true,calls=0;
  const inspected=Promise.withResolvers(),loaded=Promise.withResolvers();
  const publish=phase=>{state={phase};for(const listener of listeners)listener();};
  h.ctx.speechToText.register({info:{id:'inspect-local',name:'Inspection local',location:'host-local',languages:['zh']},
    preparation:{snapshot:()=>state,subscribe:listener=>{listeners.add(listener);return()=>listeners.delete(listener);},prepare(){calls++;if(preparing)return;preparing=true;publish('loading');loaded.promise.then(()=>publish('ready')).finally(()=>{preparing=false;});}},
    async transcribe(){return {text:'测试'};}});
  h.ctx.speechToText.config.defaultProvider={get:()=> 'inspect-local'};
  // Official SenseVoice publishes the inspection result before clearing its shared task.
  inspected.promise.then(()=>publish(inspectedPhase)).finally(()=>{preparing=false;});
  const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),1000);t.after(()=>clearTimeout(timeout));
  const pending=bridge.nativeSpeech(h.ctx,'prepare',{},controller.signal);pending.catch(()=>{});
  inspected.resolve();
  for(let i=0;i<20&&state.phase!=='loading';i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(state.phase,'loading','inspection must be followed by actual model loading');assert.equal(calls,2);
  loaded.resolve();assert.equal((await pending).prepared,true);
});

test('closing one preparation observer keeps shared model loading and failed state does not retry',async t=>{
  const h=await fixture(t),listeners=new Set();let state={phase:'loading'},calls=0;
  const publish=phase=>{state={phase};for(const listener of listeners)listener();};
  h.ctx.speechToText.register({info:{id:'shared-local',name:'Shared local',location:'host-local',languages:['zh']},
    preparation:{snapshot:()=>state,subscribe:listener=>{listeners.add(listener);return()=>listeners.delete(listener);},prepare(){calls++;}},async transcribe(){return {text:'测试'};}});
  h.ctx.speechToText.config.defaultProvider={get:()=> 'shared-local'};
  const cancelled=new AbortController(),first=bridge.nativeSpeech(h.ctx,'prepare',{},cancelled.signal);first.catch(()=>{});
  cancelled.abort();await assert.rejects(first,{name:'AbortError'});assert.equal(state.phase,'loading');
  const second=bridge.nativeSpeech(h.ctx,'prepare',{},new AbortController().signal);publish('ready');assert.equal((await second).prepared,true);
  publish('loading');const third=bridge.nativeSpeech(h.ctx,'prepare',{},new AbortController().signal);publish('failed');await assert.rejects(third,/准备失败/);assert.equal(calls,3);
});
