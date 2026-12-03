import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {VoiceRuntime} from '../server/voice-runtime.js';
import {openVolcengineTts} from '../server/volcengine-stream.js';
import {once} from 'node:events';
import {WebSocket,WebSocketServer} from 'ws';
import {decodeTtsFrame} from '../server/volcengine-protocol.js';

const config={apiKey:'fixture-only',method:'http-chunked',sampleRate:48000};
const options={voice:'zh_female_wanwanxiaohe_moon_bigtts',config};
const record=value=>new TextEncoder().encode(JSON.stringify(value)+'\n');
const audio=record({code:0,data:Buffer.alloc(65536,19).toString('base64')});
async function fixture(t,request,timeout=150){
  const keepAlive=setTimeout(()=>{},7000);t.after(()=>clearTimeout(keepAlive));
  const dir=await mkdtemp(path.join(tmpdir(),'atb-speech-progress-'));
  const runtime=new VoiceRuntime({dataDir:dir,ttsRequest:request,requestTimeoutMs:timeout});
  t.after(async()=>{await runtime.dispose();await rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
  await runtime.configure({provider:'volcengine',volcengine:config});
  const {leaseId}=await runtime.open('fixture',{mode:'synthesis'});
  const {streamId}=await runtime.ttsStart('fixture',{leaseId});
  const args={leaseId,streamId};
  await runtime.ttsText('fixture',{...args,text:'持续说话的长回复需要在播放过程中完整地继续读取。'});
  return {runtime,args};
}
async function drain(runtime,args){let bytes=0;for(;;){const part=await runtime.ttsRead('fixture',args);bytes+=Buffer.from(part.audio,'base64').length;if(part.done)return bytes;}}

test('active synthesis continues beyond the request deadline while PCM keeps arriving', {timeout:8000},async t=>{
  const {runtime,args}=await fixture(t,async()=>new Response(new ReadableStream({async start(controller){
    for(let i=0;i<8;i++){await delay(45);controller.enqueue(audio);}
    controller.enqueue(record({code:20000000}));controller.close();
  }})));
  const reading=drain(runtime,args);
  await runtime.ttsFinish('fixture',args);
  assert.equal(await reading,8*65536);
});

test('playback backpressure is not counted as a stalled provider', {timeout:8000},async t=>{
  const {runtime,args}=await fixture(t,async()=>new Response(Buffer.concat([...Array(40).fill(Buffer.from(audio)),Buffer.from(record({code:20000000}))])));
  let settled=false;
  const reading=(async()=>{await delay(400);return drain(runtime,args);})();
  const completion=reading.then(bytes=>{settled=true;return bytes;});
  await runtime.ttsFinish('fixture',args);
  assert.equal(await completion,40*65536);assert.equal(settled,true);
});

test('a stalled provider times out, aborts its request and lets a new lease recover', {timeout:8000},async t=>{
  let signal,calls=0;
  const {runtime,args}=await fixture(t,async(_url,init)=>{
    calls++;signal=init.signal;
    if(calls>1)return new Response(Buffer.concat([Buffer.from(audio),Buffer.from(record({code:20000000}))]));
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
  });
  const reading=assert.rejects(drain(runtime,args),/超时/);
  await runtime.ttsFinish('fixture',args);await reading;
  assert.equal(signal.aborted,true);
  await runtime.close('fixture',args.leaseId);
  const {leaseId}=await runtime.open('fixture',{mode:'synthesis'});
  const {streamId}=await runtime.ttsStart('fixture',{leaseId});
  const next={leaseId,streamId};
  await runtime.ttsText('fixture',{...next,text:'恢复。'});
  const recovered=drain(runtime,next);await runtime.ttsFinish('fixture',next);
  assert.equal(await recovered,65536);assert.equal(calls,2,'one new turn, no automatic paid retry');
});

for(const method of ['http-chunked','http-sse'])test(`${method} accepts long PCM past both legacy whole-response limits`,async()=>{
  const count=140,wrap=value=>method==='http-sse'?`data: ${JSON.stringify(value)}\n\n`:`${JSON.stringify(value)}\n`;
  let bytes=0,requests=0;
  const session=await openVolcengineTts({...options,config:{...config,method},request:async()=>{
    requests++;
    return new Response(wrap({code:0,data:Buffer.alloc(65536,19).toString('base64')}).repeat(count)+wrap({code:20000000}));
  },onAudio:async chunk=>{assert.ok(chunk.every(value=>value===19));bytes+=chunk.length;}});
  try{
    await session.write('长回复要完整读完，流式播放不应受到整份文件大小的限制。'.repeat(20));
    await session.finish();await session.done;
    assert.equal(bytes,count*65536);assert.equal(requests,1);
  }finally{session.cancel();}
});

test('a huge unterminated HTTP record remains bounded',async()=>{
  const session=await openVolcengineTts({...options,request:async()=>new Response(' '.repeat(2*1024*1024))});
  await session.write('测试');await session.finish();
  await assert.rejects(session.done,/响应过大|格式/);
});

test('bidirectional audio and later input survive a slow playback consumer', {timeout:8000},async t=>{
  const server=new WebSocketServer({host:'127.0.0.1',port:0});await once(server,'listening');
  t.after(async()=>{for(const socket of server.clients)socket.terminate();await new Promise(resolve=>server.close(resolve));});
  const frame=(event,payload={},session='')=>{
    const bytes=event===352?payload:Buffer.from(JSON.stringify(payload)),id=Buffer.from([50,52].includes(event)?'fixture':session);
    const integer=n=>{const value=Buffer.alloc(4);value.writeUInt32BE(n);return value;};
    return Buffer.concat([Buffer.from([0x11,event===352?0xb4:0x94,event===352?0:0x10,0]),integer(event),integer(id.length),id,integer(bytes.length),bytes]);
  };
  server.on('connection',socket=>socket.on('message',bytes=>{
    const message=decodeTtsFrame(bytes);
    if(message.event===1)socket.send(frame(50));
    if(message.event===100)socket.send(frame(150,{},message.sessionId));
    if(message.event===200)socket.send(frame(352,Buffer.from([1,2]),message.sessionId));
    if(message.event===102)socket.send(frame(152,{},message.sessionId));
    if(message.event===2)socket.close();
  }));
  let receiving,release,packets=0;
  const entered=new Promise(resolve=>{receiving=resolve;});
  const blocked=new Promise(resolve=>{release=resolve;});
  const session=await openVolcengineTts({...options,config:{...config,method:'ws-bidirectional'},timeoutMs:150,
    connect:(_url,settings)=>new WebSocket(`ws://127.0.0.1:${server.address().port}`,settings),
    onAudio:async()=>{packets++;if(packets===1){receiving();await blocked;}}});
  t.after(()=>session.cancel());
  await session.write('第一句。');await entered;
  await session.write('后续输入不会使播放排队重新启动超时。');
  await session.finish();await delay(350);release();
  await session.done;assert.equal(packets,2);
});
