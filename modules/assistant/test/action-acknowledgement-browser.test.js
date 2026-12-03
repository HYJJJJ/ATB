import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';

test('desktop voice sender advertises playback gate, receipts after callback and cancels stale playback',{timeout:20000},async t=>{
  const root=path.resolve(import.meta.dirname,'..'),manifest=JSON.parse(await readFile(path.join(root,'module.json'),'utf8'));
  const server=http.createServer(async(req,res)=>{
    const asset=manifest.assets[new URL(req.url,'http://local').pathname];if(!asset){res.writeHead(404).end();return;}
    res.setHeader('Content-Type',asset.endsWith('.js')?'text/javascript; charset=utf-8':asset.endsWith('.css')?'text/css; charset=utf-8':'text/html; charset=utf-8');
    res.end(await readFile(path.join(root,asset),'utf8')+(asset.endsWith('/companion.js')?'\nwindow.testSendMessage=sendMessage;window.testReady=()=>Boolean(account&&config.nativeEnabled);':''));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const browser=await chromium.launch();
  t.after(async()=>{await browser.close();await new Promise(resolve=>server.close(resolve));});
  const page=await browser.newPage(),chats=[],receipts=[],errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>{window.atbCompanion={onEvent(){},call:async action=>action==='settings'?{enabled:true,showText:true,reminders:false}:{enabled:false,wakeEnabled:false,settings:{enabled:false}}};});
  await page.route('**/api/**',async route=>{
    const pathname=new URL(route.request().url()).pathname;
    if(pathname==='/api/assistant/chat'){
      chats.push(route.request().postDataJSON());
      await route.fulfill({contentType:'application/x-ndjson',body:[{type:'before-action',token:'receipt-'+chats.length,text:'好，我现在去查询。'},{type:'delta',text:'查到了。'},{type:'done',reply:'查到了。'}].map(event=>JSON.stringify(event)+'\n').join('')});return;
    }
    if(pathname==='/api/assistant/action-played'){receipts.push(route.request().postDataJSON());await route.fulfill({json:{ok:true}});return;}
    await route.fulfill({json:pathname==='/api/auth/session'?{user:{username:'action-fixture'}}:pathname==='/api/assistant/settings'?{name:'测试助手',nativeEnabled:true,nativeModelReady:true,model:'fixture'}:{enabled:false,quietEnabled:false}});
  });
  await page.goto('http://127.0.0.1:'+server.address().port+'/modules/assistant/companion.html');await page.waitForFunction(()=>window.testReady?.());
  const start=()=>page.evaluate(()=>{
    window.replyDone=false;window.spoken=[];window.releaseAction=null;window.actionController=new AbortController();
    window.testSendMessage('查天气',{fromVoice:true,signal:window.actionController.signal,onDelta:text=>window.spoken.push(text),onBeforeAction:text=>{window.actionText=text;return new Promise(resolve=>{window.releaseAction=resolve;});}}).then(reply=>{window.result=reply;window.replyDone=true;},error=>{window.failure=error.name;window.replyDone=true;});
  });
  await start();await page.waitForFunction(()=>Boolean(window.releaseAction));
  assert.equal(chats[0].fromVoice,true);assert.equal(chats[0].stream,true);assert.equal(chats[0].actionAcknowledgement,true);assert.deepEqual(receipts,[]);
  assert.equal(await page.evaluate(()=>window.actionText),'好，我现在去查询。');
  await page.evaluate(()=>window.releaseAction());await page.waitForFunction(()=>window.replyDone);
  assert.deepEqual(receipts,[{token:'receipt-1'}]);assert.equal(await page.evaluate(()=>window.result),'查到了。');assert.deepEqual(await page.evaluate(()=>window.spoken),['查到了。']);
  await start();await page.waitForFunction(()=>Boolean(window.releaseAction));
  await page.evaluate(()=>{window.actionController.abort();window.releaseAction();});await page.waitForFunction(()=>window.replyDone);
  assert.equal(await page.evaluate(()=>window.failure),'AbortError');assert.equal(receipts.length,1);assert.deepEqual(errors,[]);
});
