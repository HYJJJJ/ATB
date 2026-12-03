import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright';
import {startServers} from '../../../server/index.js';
import {SESSION_COOKIE} from '../../../server/accounts.js';
import {createNativeRuntime} from '../server/native/runtime.js';

test('native player telemetry reaches account API and desktop controls stay alive across unchanged playback',{timeout:60000},async()=>{
 const directory=await mkdtemp(path.join(tmpdir(),'atb-music-browser-'));let server,browser,runtime;const errors=[];
 try{
  server=await startServers({lanIp:'127.0.0.1',httpsPort:0,httpPort:0,relayPort:0,publicOrigin:null,dataDir:path.join(directory,'data'),certDir:path.join(directory,'certs'),nativeAssistant:{enabled:true,runtimeFactory:options=>(runtime=createNativeRuntime(options))}});
  await server.accounts.setup('music-fixture','synthetic-only');const session=await server.accounts.login('music-fixture','synthetic-only');
  browser=await chromium.launch({args:['--explicitly-allowed-ports='+server.secure.address().port]});const context=await browser.newContext({ignoreHTTPSErrors:true});
  await context.addInitScript(()=>{window.__desktopMusic=[];window.atbDesktop={hasModule:()=>false,updateMusic:async value=>{window.__desktopMusic.push({value,at:Date.now()});},onMusicControl:callback=>{window.__musicControl=callback;return()=>{};}};});
  await context.addCookies([{name:SESSION_COOKIE,value:session.token,domain:'127.0.0.1',path:'/',secure:true,httpOnly:true,sameSite:'Strict'}]);
  const origin='https://127.0.0.1:'+server.secure.address().port,page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(origin+'/modules/assistant/native.html');
  await page.frameLocator('#native-frame').getByRole('button',{name:/^(继续|Continue)$/}).waitFor({timeout:40000});
  const frame=await page.locator('#native-frame').elementHandle().then(el=>el.contentFrame());
  await frame.evaluate(()=>{
   const listeners=[],finished=[],calls=[];let state={queue:[{path:'fixture',title:'Fixture song',artist:'Fixture artist',durationSec:60}],index:0,playing:true,currentTime:5,duration:60};
   window.__dshMusicPlayer={atbActive:true,isLeader:()=>true,getSnapshot:()=>state,subscribe:fn=>{listeners.push(fn);return()=>{};},subscribeEnded:fn=>{finished.push(fn);return()=>{};},prev:()=>calls.push('previous'),next:()=>calls.push('next'),toggle:()=>{calls.push('toggle');state={...state,playing:!state.playing};listeners.forEach(fn=>fn());},__calls:calls,__finish:()=>finished.forEach(fn=>fn({id:'fixture-run-1',track:{id:'fixture',title:'Fixture song'},reason:'natural'}))};
  });
  await page.waitForFunction(()=>window.__desktopMusic.some(row=>row.value.playing===true));
  const status=async()=>JSON.parse(await (await context.request.get(origin+'/api/assistant/native/music/status')).text());
  for(let i=0;i<25&&(await status()).track?.title!=='Fixture song';i++)await new Promise(resolve=>setTimeout(resolve,100));
  assert.equal((await status()).playing,true);
  await page.evaluate(()=>window.__musicControl('toggle'));await frame.waitForFunction(()=>window.__dshMusicPlayer.__calls.includes('toggle'));
  await page.waitForFunction(()=>window.__desktopMusic.at(-1).value.playing===false);
  await frame.evaluate(()=>window.__dshMusicPlayer.__finish());
  for(let i=0;i<30&&!(await status()).lastEnded;i++)await new Promise(resolve=>setTimeout(resolve,100));
  const ended=await status();assert.equal(ended.lastEnded.track.title,'Fixture song');assert.equal(ended.events.length,1);
  assert.deepEqual((await (await context.request.get(origin+'/api/assistant/native/music/status?after='+ended.cursor)).json()).events,[]);
  // An unchanged paused player must still refresh the desktop lease, so Resume stays usable.
  const before=await page.evaluate(()=>window.__desktopMusic.length);await page.waitForFunction(before=>window.__desktopMusic.length>=before+4,before,{timeout:20000});
  const times=await page.evaluate(()=>window.__desktopMusic.slice(-4).map(row=>row.at));assert.ok(times.slice(1).every((time,index)=>time-times[index]<8000));
  await frame.evaluate(()=>window.__dshMusicPlayer.atbActive=false);await page.waitForFunction(()=>window.__desktopMusic.at(-1).value.available===false);
  assert.deepEqual(errors,[]);
  const anonymous=await browser.newContext({ignoreHTTPSErrors:true});const unauthorized=await anonymous.request.get(runtime.origin+'/atb-native/music/status');assert.equal(unauthorized.status(),401);await anonymous.close();
 }finally{await browser?.close();await server?.close();await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});
