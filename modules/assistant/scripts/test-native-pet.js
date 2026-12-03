import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {chromium,_electron as electron} from 'playwright';
import {startServers} from '../../../server/index.js';
import {SESSION_COOKIE} from '../../../server/accounts.js';

const root=path.resolve(fileURLToPath(new URL('../../../',import.meta.url))),require=createRequire(import.meta.url);
const directory=await mkdtemp(path.join(tmpdir(),'atb-pet-desktop-')),evidence=path.join(root,'test-results','dsh-pet',process.env.ATB_PET_EVIDENCE||'desktop-presentation');
const probe=net.createServer();await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));const debugPort=probe.address().port;await new Promise(resolve=>probe.close(resolve));
const previousDebug=process.env.ATB_PET_DEBUG_PORT;process.env.ATB_PET_DEBUG_PORT=String(debugPort);
let server,app,helper;const errors=[];
let fixtureImage={mime:'image/gif',bytes:Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64')};
try{
  await mkdir(evidence,{recursive:true});await mkdir(path.join(directory,'data','assistant'),{recursive:true});
  await writeFile(path.join(directory,'data','assistant','voice-settings.json'),JSON.stringify({enabled:false,wakeEnabled:false}));
  server=await startServers({lanIp:'127.0.0.1',httpsPort:0,httpPort:0,relayPort:0,publicOrigin:null,dataDir:path.join(directory,'data'),certDir:path.join(directory,'certs'),nativeAssistant:{enabled:true,modelSource:'atb',petPath:path.join(root,'native-preview','native-packages','node_modules','dsh-pet'),petElectronPath:require('electron'),readImage:async()=>fixtureImage},
    assistantRequest:async(url)=>Response.json(url.endsWith('/api/usage/token')?{code:true,data:{object:'token_usage',user_quota:{total_available:610000}}}:url.endsWith('/api/status')?{success:true,data:{quota_display_type:'CNY',quota_per_unit:500000,usd_exchange_rate:1}}:{choices:[{message:{content:'桌宠会话测试回复'}}]})});
  await server.accounts.setup('pet-fixture','isolated-fixture-only');const session=await server.accounts.login('pet-fixture','isolated-fixture-only');
  const env={...process.env,ATB_NATIVE_ASSISTANT:'1',ATB_DATA_DIR:directory,HTTPS_PORT:String(server.secure.address().port),HTTP_PORT:String(server.plain.address().port)};delete env.ELECTRON_RUN_AS_NODE;
  app=await electron.launch({executablePath:require('electron'),args:[root,'--use-fake-device-for-media-stream'],env});
  const main=await app.firstWindow();await main.waitForURL('**/modules/assistant/native.html',{timeout:20000});
  await main.context().addCookies([{name:SESSION_COOKIE,value:session.token,domain:'127.0.0.1',path:'/',secure:true,httpOnly:true,sameSite:'Strict'}]);
  await main.reload();
  await main.waitForFunction(()=>!document.getElementById('native-frame').hidden,null,{timeout:55000});
  let last;
  for(let i=0;i<90&&!helper;i++){
    try{helper=await chromium.connectOverCDP('http://127.0.0.1:'+debugPort,{timeout:500});}catch(error){last=error;await new Promise(resolve=>setTimeout(resolve,300));}
  }
  if(!helper)throw last;
  const page=helper.contexts()[0].pages()[0];assert.ok(page,'official helper has a renderer');page.on('pageerror',error=>errors.push(error.message));
  await page.waitForFunction(()=>[...document.querySelectorAll('video')].some(video=>video.readyState>=2&&video.videoWidth>0),null,{timeout:20000});
  const windows=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().map(win=>({title:win.getTitle(),visible:win.isVisible(),url:win.webContents.getURL().split('?')[0]})));
  const controller=windows.find(win=>win.url.endsWith('/companion.html'));assert.ok(controller);assert.equal(controller.visible,false,'old companion must never appear beside dsh-pet');
  const initial=await main.evaluate(()=>fetch('/api/assistant/native/pet/poll').then(r=>r.json()));assert.equal(initial.installed,true);assert.equal(initial.desktopRunning,true);
  const controllerPage=app.windows().find(win=>win.url().includes('/companion.html'));assert.ok(controllerPage);
  // Pause only this isolated controller's consumer while checking the real
  // helper DOM -> helper pipe -> host queue; the browser regression tests the
  // same queue's start/stop handling with simulated audio devices separately.
  await controllerPage.evaluate(()=>{const real=window.fetch;window.__resumePetPoll=()=>{window.fetch=real;};window.fetch=(url,...args)=>String(url).endsWith('/api/assistant/native/pet/poll')?Promise.resolve(Response.json({installed:true,visible:true,desktopRunning:true,events:[],speech:[]})):real(url,...args);});
  await new Promise(resolve=>setTimeout(resolve,1000));
  await page.locator('.pet-hit').dispatchEvent('click',{button:0});
  await page.locator('.pet-hit').dispatchEvent('click',{button:0});
  await main.waitForFunction(async()=>{const result=await fetch('/api/assistant/native/pet/poll').then(r=>r.json());window.__petClickEvents=[...(window.__petClickEvents||[]),...(result.events||[])];return window.__petClickEvents.length>=2;});
  assert.deepEqual(await main.evaluate(()=>window.__petClickEvents.map(item=>item.label)),['开启／停止语音对话','开启／停止语音对话']);
  await controllerPage.evaluate(()=>window.__resumePetPoll());
  await main.evaluate(()=>fetch('/api/assistant/settings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({scope:'model',apiSource:'custom',provider:'custom',baseUrl:'https://example.com/v1',model:'fixture',apiKey:'fixture'})}).then(r=>r.json()));
  await page.screenshot({path:path.join(evidence,'pet-visible.png')});
  // The helper talks through its own pipe, not an ATB HTML overlay.
  const reply=await page.evaluate(()=>fetch('dsh-pet-bridge://local/dsh-pet-7340/chat?pet=main&surface=desktop',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:'桌宠共享会话测试'})}).then(r=>r.json()));
  assert.equal(reply.ok,true,JSON.stringify(reply));
  const history=await main.evaluate(()=>fetch('/api/assistant/native/conversation').then(r=>r.json()));assert.equal(history.messages.at(-2).content,'桌宠共享会话测试');assert.equal(history.messages.at(-1).content,reply.text);
  await writeFile(path.join(evidence,'pet-dom.txt'),await page.locator('body').innerText());
  await writeFile(path.join(evidence,'pet-state.json'),JSON.stringify(await page.evaluate(()=>fetch('dsh-pet-bridge://local/dsh-pet-7340/state').then(r=>r.json())),null,2));
  await page.waitForFunction(()=>document.body.innerText.includes('桌宠会话测试回复'),null,{timeout:8000});
  const font=await page.locator('.pet-bubble').evaluate(element=>({family:getComputedStyle(element).fontFamily,size:parseFloat(getComputedStyle(element).fontSize)}));
  assert.match(font.family,/Microsoft YaHei/);assert.ok(font.size>=17,'spoken text should be readable even after the upstream whisper scaling');
  await page.screenshot({path:path.join(evidence,'pet-chat.png')});
  // Feed lifecycle events through the real authenticated bridge and existing
  // helper long-poll; this is a presentation test, not physical microphone I/O.
  await controllerPage.evaluate(()=>{const real=window.fetch;window.__resumePetEvents=()=>{window.fetch=real;};window.fetch=(url,...args)=>String(url).endsWith('/api/assistant/native/pet/event')?Promise.resolve(Response.json({ok:true})):real(url,...args);});
  const petEvent=event=>main.evaluate(event=>fetch('/api/assistant/native/pet/event',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(event)}).then(r=>r.json()),event);
  await petEvent({type:'state',phase:'listening'});
  await page.locator('.atb-pet-voice-status[data-phase="listening"]').waitFor({state:'visible'});
  await page.waitForTimeout(5500);
  assert.equal(await page.locator('.atb-pet-voice-status').isVisible(),true,'listening stays visible beyond the old three-second hint');
  await page.screenshot({path:path.join(evidence,'pet-listening.png')});
  await petEvent({type:'state',phase:'thinking'});
  await page.locator('.atb-pet-voice-status[data-phase="thinking"]').waitFor({state:'visible'});
  await page.screenshot({path:path.join(evidence,'pet-thinking.png')});
  await petEvent({type:'reply',text:'这是一段尚未朗读完的回复，文字应一直保留。'});
  await petEvent({type:'state',phase:'speaking'});
  await page.locator('.atb-pet-voice-status[data-phase="speaking"]').waitFor({state:'visible'});
  await page.waitForTimeout(5500);
  assert.equal(await page.locator('.pet-bubble').evaluate(el=>el.classList.contains('is-on')),true,'actual helper holds reply past the old five-second expiry');
  await page.screenshot({path:path.join(evidence,'pet-speaking.png')});
  await petEvent({type:'state',phase:'listening'});
  await page.locator('.atb-pet-voice-status[data-phase="listening"]').waitFor({state:'visible'});
  assert.match(await page.locator('.atb-pet-text').innerText(),/尚未朗读完/,'listening status never replaces the spoken text');
  await page.waitForFunction(()=>!document.querySelector('.pet-bubble')?.classList.contains('is-on'),null,{timeout:8000});
  await petEvent({type:'reset'});
  await page.locator('.atb-pet-voice-status').waitFor({state:'hidden'});
  await controllerPage.evaluate(()=>window.__resumePetEvents());
  await page.evaluate(()=>fetch('dsh-pet-bridge://local/dsh-pet-7340/balance?pet=main&surface=desktop',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(r=>r.json()));
  await page.waitForFunction(()=>document.body.innerText.includes('1.22'),null,{timeout:10000});
  await page.screenshot({path:path.join(evidence,'pet-balance.png')});
  const raster=await page.evaluate(()=>{const canvas=document.createElement('canvas');canvas.width=300;canvas.height=180;const ctx=canvas.getContext('2d');ctx.fillStyle='#b9ddff';ctx.fillRect(0,0,300,180);ctx.fillStyle='#184c86';ctx.font='42px sans-serif';ctx.fillText('Hello 😊',48,104);return canvas.toDataURL().split(',')[1];});
  fixtureImage={mime:'image/png',bytes:Buffer.from(raster,'base64')};
  const longReply='第一段必须保留😊。\n'+('这是长回复的测试文字，文字应在气泡内换行，不应超出范围。\n'.repeat(18))+'https://example.com/'+('a'.repeat(250))+'\n最后一段也要能读到。\n![表情图](https://images.example.com/fixture.gif)';
  await main.evaluate(text=>fetch('/api/assistant/native/pet/event',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'reply',text})}).then(r=>r.json()),longReply);
  await page.waitForFunction(()=>document.querySelector('.atb-pet-text')?.textContent.includes('最后一段也要能读到'));
  await page.waitForFunction(()=>document.querySelector('.atb-pet-media img')?.naturalWidth>0);
  const replyBounds=await page.locator('.pet-bubble').evaluate(element=>{const r=element.getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:element.clientWidth,scrollWidth:element.scrollWidth,viewport:{width:innerWidth,height:innerHeight},content:element.querySelector('.atb-pet-text').textContent};});
  assert.ok(replyBounds.scrollWidth<=replyBounds.width+1,'actual helper wraps long tokens');
  assert.ok(replyBounds.left>=0&&replyBounds.top>=0&&replyBounds.right<=replyBounds.viewport.width+1&&replyBounds.bottom<=replyBounds.viewport.height+1,'actual helper canvas expands around the whole bubble');
  assert.ok(replyBounds.content.includes('第一段必须保留')&&replyBounds.content.includes('最后一段也要能读到'));
  await page.screenshot({path:path.join(evidence,'pet-long-reply.png')});
  await main.evaluate(()=>fetch('/api/assistant/native/pet/event',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({type:'reply',text:'这是一张表情图 😊\n![表情图](https://images.example.com/fixture.gif)'})}).then(r=>r.json()));
  await page.waitForFunction(()=>document.querySelector('.atb-pet-text')?.textContent.startsWith('这是一张表情图'));
  await page.waitForFunction(()=>document.querySelector('.atb-pet-media img')?.naturalWidth===300);
  await page.screenshot({path:path.join(evidence,'pet-image-thumbnail.png')});
  // Actual helper image clicks stay inside the bubble, without toggling voice.
  await page.locator('.atb-pet-media button').dispatchEvent('click');
  assert.equal(await page.locator('.pet-bubble').evaluate(el=>el.classList.contains('atb-image-expanded')),true);
  await page.screenshot({path:path.join(evidence,'pet-image.png')});
  const native=main.frameLocator('#native-frame');
  const preview=native.getByRole('button',{name:/^(继续|Continue)$/});if(await preview.isVisible())await preview.click();
  const menu=label=>page.evaluate(label=>fetch('dsh-pet-bridge://local/dsh-pet-7340/menu/click',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({owner:'atb-voice',label,pet:'main'})}).then(r=>r.json()),label);
  await menu('语音与音色设置');await native.locator('.atb-voice-settings .voice-actions').waitFor({timeout:15000});
  await menu('打开 ATB 主界面');await native.locator('.orbit-core').waitFor({timeout:15000});
  await server.close();server=undefined;
  let helperClosed=false;
  for(let i=0;i<40;i++){
    try{await fetch('http://127.0.0.1:'+debugPort+'/json/version',{signal:AbortSignal.timeout(500)});}catch{helperClosed=true;break;}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.equal(helperClosed,true,'closing the native runtime must close the actual desktop helper');
  assert.deepEqual(errors,[]);
  await writeFile(path.join(evidence,'result.json'),JSON.stringify({passed:true,windows,desktopRunning:initial.desktopRunning,sharedHistory:true,helperClickDelivery:true,font,balanceDisplay:true,persistentListening:true,thinkingState:true,replyHeldDuringPlayback:true,replyExpiresAfterPlayback:true,longReplyContained:true,mediaDisplay:true,imageZoom:true,menuNavigation:true,helperClosed,errors},null,2));
  console.log('DSH pet desktop: PASS');
}catch(error){await writeFile(path.join(evidence,'failure.txt'),error.stack||String(error));throw error;}
finally{
  await helper?.close().catch(()=>{});await app?.close().catch(()=>{});await server?.close();
  if(previousDebug===undefined)delete process.env.ATB_PET_DEBUG_PORT;else process.env.ATB_PET_DEBUG_PORT=previousDebug;
  await rm(directory,{recursive:true,force:true,maxRetries:10,retryDelay:200});
}
