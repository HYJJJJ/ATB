import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium} from 'playwright';

test('companion trusts native model readiness for wake and voice without an ATB model or key', {timeout:30000}, async t=>{
  const root=path.resolve(import.meta.dirname,'..'),manifest=JSON.parse(await readFile(path.join(root,'module.json'),'utf8'));
  const server=http.createServer(async(req,res)=>{
    const asset=manifest.assets[new URL(req.url,'http://local').pathname];
    if(!asset){res.writeHead(404).end();return;}
    res.setHeader('Content-Type',asset.endsWith('.js')?'text/javascript':asset.endsWith('.css')?'text/css':'text/html');
    let source=await readFile(path.join(root,asset),'utf8');
    if(asset==='public/companion.js')source+='\nwindow.testCompanion={voice,sendMessage,stop,poll,syncWake,petRelay,ready:()=>!pollBusy&&account===\'alice\'};';
    res.end(source);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const browser=await chromium.launch();
  t.after(async()=>{await page.unrouteAll({behavior:'ignoreErrors'});await browser.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  const page=await browser.newPage({viewport:{width:560,height:520}}),requests=[],errors=[],petEvents=[];let failStream=false;page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>{
    window.events=[];window.calls=[];window.config={nativeEnabled:true,nativeModelReady:false,nativeModelSelection:{provider:'fixture',model:'native-selected'},name:'鲸鱼',hasApiKey:true,model:'stale-atb-model'};
    Object.defineProperty(navigator,'mediaDevices',{value:{async getUserMedia(){return{getTracks:()=>[{stop(){}}]};}}});
    window.AudioContext=class{sampleRate=16000;destination={};audioWorklet={async addModule(){}};async resume(){}async close(){}createMediaStreamSource(){return{connect(){},disconnect(){}};}createMediaElementSource(){return{connect(){}};}};
    window.AudioWorkletNode=class{constructor(){window.capture=this;this.port={close(){}};}connect(){}disconnect(){}};
    window.Audio=class{play(){this.onplaying?.();setTimeout(()=>this.onended?.(),20);return Promise.resolve();}pause(){}removeAttribute(){}load(){}};
    window.atbCompanion={onEvent:fn=>window.events.push(fn),call:async(action,options)=>{
      window.calls.push({action,options});if(action==='settings')return{enabled:true,showText:true,reminders:false,controllerOnly:true};
      if(action==='voice'){
        if(options.action==='prepare')return{prepared:true};if(options.action==='wakeSettings')return{enabled:true,wakeEnabled:true,wakePhrases:[]};
        if(['wakeOpen','open'].includes(options.action))return{leaseId:options.leaseId};
        if(options.action==='status')return{available:true,synthesisAvailable:true,settings:{enabled:true,provider:'qwen3tts',autoListen:true,silenceMs:600}};
      }return{};
    }};
  });
  await page.route('**/api/**',async route=>{
    const pathname=new URL(route.request().url()).pathname;
    if(pathname==='/api/assistant/native/pet/event'){petEvents.push(route.request().postDataJSON());await route.fulfill({json:{ok:true}});return;}
    if(pathname==='/api/assistant/native/pet/poll'){await route.fulfill({json:await page.evaluate(()=>({installed:window.petInstalled!==false,visible:window.petInstalled!==false,desktopRunning:window.petInstalled!==false,events:window.petCommands?.splice(0)||[]}))});return;}
    if(pathname==='/api/assistant/chat'){requests.push(route.request().postDataJSON());if(failStream){await route.fulfill({contentType:'application/x-ndjson',body:JSON.stringify({type:'delta',text:'未完成的片段'})+'\n'+JSON.stringify({type:'error',error:'夹具失败'})+'\n'});return;}await route.fulfill({json:{reply:'原生回复'}});return;}
    const value=await page.evaluate(p=>p==='/api/auth/session'?{user:{username:'alice'}}:p==='/api/assistant/settings'?window.config:p==='/api/assistant/wake-replies'?{replies:['我在','你说']}:{enabled:false,quietEnabled:false},pathname);
    await route.fulfill({json:value});
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/modules/assistant/companion.html`);
  await page.waitForFunction(()=>window.testCompanion?.ready(),null,{timeout:5000}).catch(async error=>{throw Error(error.message+'; page errors: '+JSON.stringify(errors)+'; state: '+await page.evaluate(()=>JSON.stringify({account:document.documentElement.dataset.account,test:Boolean(window.testCompanion),notice:document.querySelector('#notice-text')?.textContent})));});
  await page.waitForTimeout(1300);await page.evaluate(()=>window.testCompanion.syncWake());assert.notEqual(await page.locator('#companion').getAttribute('data-wake'),'true','stale ATB configuration must not authorize a native model');
  await page.evaluate(async()=>{window.config={...window.config,nativeModelReady:true,hasApiKey:false,model:''};await window.testCompanion.poll();});
  await page.waitForFunction(()=>document.querySelector('#companion').dataset.wake==='true');
  await page.evaluate(async()=>{window.petInstalled=false;await window.testCompanion.petRelay.poll();await window.testCompanion.syncWake();});
  assert.notEqual(await page.locator('#companion').getAttribute('data-wake'),'true','disabled pet must release its hidden microphone listener');
  await page.evaluate(async()=>{window.petInstalled=true;await window.testCompanion.petRelay.poll();});
  await page.waitForFunction(()=>document.querySelector('#companion').dataset.wake==='true');
  await page.evaluate(async()=>{window.petCommands=[{label:'开启／停止语音对话'}];await window.testCompanion.petRelay.poll();});
  await page.waitForFunction(()=>document.querySelector('#companion').dataset.phase==='listening');
  assert.equal(await page.locator('#avatar').getAttribute('aria-pressed'),'true');
  await page.evaluate(async()=>{window.petCommands=[{label:'开启／停止语音对话'}];await window.testCompanion.petRelay.poll();});
  await page.waitForFunction(()=>document.querySelector('#companion').dataset.phase==='off');
  assert.equal(await page.locator('#avatar').getAttribute('aria-pressed'),'false');
  await page.evaluate(async()=>{window.petCommands=[{label:'开启／停止语音对话'},{label:'开启／停止语音对话'}];await window.testCompanion.petRelay.poll();});
  await page.waitForTimeout(150);assert.equal(await page.locator('#avatar').getAttribute('aria-pressed'),'false','two rapid clicks cancel pending voice preparation');
  const stopped=page.waitForResponse(response=>response.url().endsWith('/api/assistant/native/pet/event')&&response.request().postDataJSON()?.type==='state'&&response.request().postDataJSON()?.phase==='off');
  await page.evaluate(async()=>{await window.testCompanion.sendMessage('你好');await window.testCompanion.stop();});await stopped;
  assert.equal(requests.length,1);assert.equal(Object.hasOwn(requests[0],'model'),false,'native chat must not submit the stale ATB model');
  petEvents.length=0;
  await page.evaluate(async()=>{for(const receive of window.events)receive({type:'delta',account:'alice',text:'正在等搜索工具返回'});await window.testCompanion.poll();});
  await page.waitForTimeout(100);
  assert.ok(petEvents.some(row=>row.type==='delta'));
  assert.ok(!petEvents.some(row=>row.type==='state'&&row.phase==='off'),'idle settings repaint must not terminate an in-flight text-only reply');
  petEvents.length=0;failStream=true;
  await page.evaluate(()=>window.testCompanion.sendMessage('模拟中断',{onDelta:()=>{}}).catch(()=>{}));
  await page.waitForTimeout(100);
  assert.equal(petEvents.at(-1)?.type,'reset','failed streaming text must explicitly clear the pet bubble and release its hold');
  assert.deepEqual(errors,[]);
});
