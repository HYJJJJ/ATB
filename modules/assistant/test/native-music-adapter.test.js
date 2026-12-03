import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {patchMusicClient,prepareMusicClient} from '../server/native/music-adapter.js';

const installed=process.env.ATB_MUSIC_TEST_PACKAGE;

test('queued QQ controls run without rendering the music page, only on leader and stop on disposal',{skip:!installed},async()=>{
 const {chromium}=await import('playwright'),browser=await chromium.launch();
 try {
  const page=await browser.newPage();await page.goto('about:blank');
  await page.evaluate(()=>{window.__ModuleLoader__={load(entry){window.__music=entry.factory(name=>name==='react'?{Component:class{},createElement(){},createContext(){return{};},memo:v=>v,forwardRef:v=>v}:{});}};});
  await page.addScriptTag({content:patchMusicClient(await readFile(path.join(installed,'client.js'),'utf8'))});
  const result=await page.evaluate(async()=>{
   const p=window.__music.__internals.player,dispose=[],timers=[],requests=[];let actions=[{action:'play',query:'fixture',source:'qq'}];
   const audio=new class extends EventTarget{constructor(){super();this.volume=1;this.currentTime=0;this.duration=1;this.paused=true;this.readyState=4;this.buffered={length:0};this.ended=false;}load(){}pause(){this.paused=true;}play(){this.paused=false;this.dispatchEvent(new Event('play'));return Promise.resolve();}removeAttribute(){}canPlayType(){return 'probably';}};
   p.attachAudio(audio);
   window.setInterval=fn=>{timers.push(fn);return timers.length;};window.clearInterval=id=>{timers[id-1]=null;};
   window.fetch=async url=>{const target=String(url);requests.push(target);
    if(target.includes('control/pending'))return new Response(JSON.stringify({ok:true,actions:actions.splice(0)}),{headers:{'content-type':'application/json'}});
    if(target.includes('online/search'))return new Response(JSON.stringify({ok:true,results:[{id:'fixture-1',title:'Fixture song',artist:'Fixture artist',provider:'qq',durationSec:5}]}),{headers:{'content-type':'application/json'}});
    if(target.includes('/stream'))return new Response(new Blob([new Uint8Array(48)],{type:'audio/wav'}));
    return new Response(JSON.stringify({ok:true,results:[],tracks:[],providers:[],actions:[]}),{headers:{'content-type':'application/json'}});};
   window.__music.apply({effect(fn){const d=fn();if(typeof d==='function')dispose.push(d);},slots:{inject(){return()=>{};}}});
   p.setLeader(false);await Promise.all(timers.filter(Boolean).map(fn=>fn()));await new Promise(r=>setTimeout(r,30));
   const follower=requests.filter(u=>u.includes('control/pending')).length;
   p.setLeader(true);await Promise.all(timers.filter(Boolean).map(fn=>fn()));await new Promise(r=>setTimeout(r,120));
   const polled=requests.some(u=>u.includes('control/pending')),searched=requests.some(u=>u.includes('online/search?provider=qq&q=fixture'));
   const snapshot=p.getSnapshot(),played={title:snapshot.queue?.[0]?.title||'',playing:snapshot.playing===true};
   dispose.reverse().forEach(fn=>fn());return {follower,polled,searched,played,remaining:timers.filter(Boolean).length};
  });
  assert.equal(result.follower,0);assert.equal(result.polled,true);assert.equal(result.searched,true);
  assert.equal(result.played.title,'Fixture song');assert.equal(result.played.playing,true);assert.equal(result.remaining,0);
 }finally{await browser.close();}
});

test('crossfade completion reports the outgoing song including timer fallback, while abort does not',{skip:!installed},async()=>{
 const source=patchMusicClient(await readFile(path.join(installed,'client.js'),'utf8')).replace('atbActive: false,',`atbActive: false,
  __fixtureFade: function(incoming, mode) {
   audioB=incoming; xfadeToken+=1; var token=xfadeToken;
   xfadeActive=true; xfadeAdopted=false; xfadePrepared={nextAt:1,duration:1,blob:currentBlob};
   if(mode!=='fallback') adoptIncoming(token);
   if(mode==='abort') abortCrossfade(); else { finishCrossfade(token); finishCrossfade(token); }
  },`);
 const {chromium}=await import('playwright'),browser=await chromium.launch();
 try{
  for(const mode of ['normal','fallback','abort']){
   const page=await browser.newPage();await page.goto('about:blank');
   await page.evaluate(()=>{window.__ModuleLoader__={load(entry){window.__music=entry.factory(name=>name==='react'?{Component:class{},createElement(){},createContext(){return{};},memo:v=>v,forwardRef:v=>v}:{});}};});
   await page.addScriptTag({content:source});
   const events=await page.evaluate(async mode=>{
    const p=window.__music.__internals.player,events=[];p.subscribeEnded(e=>events.push(e));
    const audio=()=>new class extends EventTarget{constructor(){super();this.volume=1;this.currentTime=0;this.duration=1;this.paused=true;this.readyState=4;this.buffered={length:0};}load(){}pause(){this.paused=true;}play(){this.paused=false;return Promise.resolve();}removeAttribute(){}canPlayType(){return 'probably';}};
    p.attachAudio(audio());window.fetch=async()=>new Response(new Blob([new Uint8Array(48)],{type:'audio/wav'}));
    p.playList([{path:'a.wav',title:'A',durationSec:1},{path:'b.wav',title:'B',durationSec:1}],0);
    await new Promise(resolve=>setTimeout(resolve,20));p.__fixtureFade(audio(),mode);return events;
   },mode);
   if(mode==='abort')assert.deepEqual(events,[]);else{assert.equal(events.length,1,mode);assert.equal(events[0].track.title,'A');assert.equal(events[0].reason,'crossfade');}
   await page.close();
  }
 }finally{await browser.close();}
});

test('music adapter observes actual player natural completion once and does not count pause or skip',{skip:!installed},async()=>{
 const source=await readFile(path.join(installed,'client.js'),'utf8');
 const {chromium}=await import('playwright');const browser=await chromium.launch();
 try{
  const errors=[],page=await browser.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto('about:blank');
  // Execute the real distributed player without mounting its visual panels.
  await page.evaluate(()=>{window.__ModuleLoader__={load(entry){window.__music=entry.factory(name=>name==='react'?{Component:class{},createElement(){},createContext(){return{};},memo:value=>value,forwardRef:value=>value}:{});}};});
  await page.addScriptTag({content:patchMusicClient(source)});
  const result=await page.evaluate(async()=>{
   const p=window.__music.__internals.player,events=[];p.subscribeEnded(e=>events.push(e));
   const audio=new class extends EventTarget{constructor(){super();this.volume=1;this.currentTime=0;this.duration=1;this.paused=true;this.readyState=4;this.buffered={length:0};this.ended=false;}load(){}pause(){this.paused=true;this.dispatchEvent(new Event('pause'));}play(){this.paused=false;this.dispatchEvent(new Event('play'));return Promise.resolve();}removeAttribute(){}canPlayType(){return 'probably';}};p.attachAudio(audio);
   // Real player load is fed a tiny public fixture blob; no media service or account.
   window.fetch=async url=>new Response(new Blob([new Uint8Array(48)],{type:'audio/wav'}));
   p.playList([{path:'fixture-a.wav',title:'A',durationSec:1},{path:'fixture-b.wav',title:'B',durationSec:1}],0);
   await new Promise(r=>setTimeout(r,20));p.pause();const paused=events.length;p.next();const skipped=events.length;
   await new Promise(r=>setTimeout(r,20));audio.ended=true;audio.dispatchEvent(new Event('ended'));audio.dispatchEvent(new Event('ended'));
   return {paused,skipped,events};
  });
  assert.equal(result.paused,0);assert.equal(result.skipped,0);assert.equal(result.events.length,1);assert.equal(result.events[0].track.title,'B');assert.equal(result.events[0].reason,'natural');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('music client preparation keeps original client and fails safely for changed upstream seams',{skip:!installed},async()=>{
 const directory=await mkdtemp(path.join(tmpdir(),'atb-music-adapter-')),target=path.join(directory,'node_modules','dsh-music-panel');
 try{
  await mkdir(target,{recursive:true});const source=await readFile(path.join(installed,'client.js'),'utf8');
  await writeFile(path.join(target,'client.js'),source);await writeFile(path.join(target,'package.json'),JSON.stringify({name:'dsh-music-panel',version:'0.35.0',exports:{'./client':'./client.js'}}));
  assert.equal((await prepareMusicClient(directory)).adapted,true);assert.equal(await readFile(path.join(target,'client.js'),'utf8'),source);
  assert.equal(JSON.parse(await readFile(path.join(target,'package.json'),'utf8')).exports['./client'],'./atb-client.js');
  assert.equal((await prepareMusicClient(directory)).adapted,true);
  await writeFile(path.join(target,'client.js'),'upstream changed');assert.equal((await prepareMusicClient(directory)).adapted,false);
  assert.equal(JSON.parse(await readFile(path.join(target,'package.json'),'utf8')).exports['./client'],'./client.js','incompatible update keeps original plugin usable');
 }finally{await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});
