import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createNativeRuntime} from '../server/native/runtime.js';
import {resamplePcm16} from '../public/voice-audio.js';

test('official local DSH recognizer reuses existing ONNX models across recordings and restart',{
 skip:!process.env.ATB_TEST_DSH_SPEECH_MODELS||!process.env.ATB_TEST_DSH_SPEECH_WAV,timeout:110000,
},async t=>{
 const home=await mkdtemp(path.join(tmpdir(),'atb-real-speech-'));
 const options={home,speechModelDir:process.env.ATB_TEST_DSH_SPEECH_MODELS};let runtime=createNativeRuntime(options);
 t.after(async()=>{await runtime.close();await rm(home,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
 const wav=await readFile(process.env.ATB_TEST_DSH_SPEECH_WAV);assert.equal(wav.toString('ascii',0,4),'RIFF');let rate,bytes;
 for(let offset=12;offset+8<=wav.length;){const name=wav.toString('ascii',offset,offset+4),size=wav.readUInt32LE(offset+4);if(name==='fmt '){assert.equal(wav.readUInt16LE(offset+8),1);assert.equal(wav.readUInt16LE(offset+10),1);rate=wav.readUInt32LE(offset+12);assert.equal(wav.readUInt16LE(offset+22),16);}if(name==='data')bytes=wav.subarray(offset+8,offset+8+size);offset+=8+size+(size%2);}
 const floats=new Float32Array(bytes.length/2);for(let i=0;i<floats.length;i++)floats[i]=bytes.readInt16LE(i*2)/32768;
 const samples=resamplePcm16(floats,rate),pcm=Buffer.from(samples.buffer,samples.byteOffset,samples.byteLength).toString('base64');
 const metrics=[];
 for(let round=0;round<2;round++){
  await runtime.start();const session=await runtime.control('create');
  const start=performance.now();assert.equal((await runtime.control('speech-prepare')).prepared,true);
  const preparedMs=performance.now()-start;
  for(let recording=0;recording<2;recording++){
   const before=performance.now(),result=await runtime.control('speech-transcribe',{pcm});
   assert.match(result.text,/你好/);assert.match(result.text,/助手/);metrics.push({round,recording,preparedMs,transcribeMs:Math.round(performance.now()-before)});
   assert.equal((await runtime.control('speech-status')).providers.find(row=>row.id==='sensevoice-local').preparation.phase,'ready');
  }
  assert.ok(!(JSON.stringify(await runtime.control('events',{address:{kind:'session',sessionId:session.sessionId}}))).includes('你好'));
  await runtime.close();runtime=createNativeRuntime(options);
 }
 t.diagnostic(JSON.stringify(metrics));
});
