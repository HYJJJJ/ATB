import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright';
import {startServers} from '../../../server/index.js';
import {SESSION_COOKIE} from '../../../server/accounts.js';
import {createNativeRuntime} from '../server/native/runtime.js';

test('native Models rows offer a default action before Edit and preserve native session picker',{timeout:100000},async()=>{
 const directory=await mkdtemp(path.join(tmpdir(),'atb-default-ui-'));let server,browser,runtime;const errors=[];
 try{
  server=await startServers({lanIp:'127.0.0.1',httpsPort:0,httpPort:0,relayPort:0,publicOrigin:null,dataDir:path.join(directory,'data'),certDir:path.join(directory,'certs'),nativeAssistant:{enabled:true,runtimeFactory:options=>(runtime=createNativeRuntime(options))}});
  await server.accounts.setup('model-test','synthetic-only');const session=await server.accounts.login('model-test','synthetic-only');
  browser=await chromium.launch({args:['--explicitly-allowed-ports='+server.secure.address().port]});const context=await browser.newContext({ignoreHTTPSErrors:true});
  await context.addCookies([{name:SESSION_COOKIE,value:session.token,domain:'127.0.0.1',path:'/',secure:true,httpOnly:true,sameSite:'Strict'}]);
  const origin='https://127.0.0.1:'+server.secure.address().port;await context.request.get(origin+'/api/assistant/native/info');
  await runtime.control('credential-set',{ref:'ATB_DEFAULT_UI',value:'synthetic'});
  const providerName='DeepSeek 官方（ATB 导入）';
  await runtime.control('settings-update',{namespace:'llm-pi-ai',patch:{providers:{fixture:{displayName:providerName,api:'openai-completions',apiKeyEnv:'ATB_DEFAULT_UI',baseURL:'https://fixture.invalid/v1',models:['one','two'].map(id=>({id,name:'deepseek-'+id+'-long-model-name',contextWindow:65536,maxTokens:8192}))}}}});
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(origin+'/modules/assistant/native.html');const frame=page.frameLocator('#native-frame');
  await frame.getByRole('button',{name:/^(继续|Continue)$/}).waitFor({timeout:55000});await frame.getByRole('button',{name:/^(继续|Continue)$/}).click();
  await frame.getByRole('button',{name:/^(账户菜单|Account menu)$/,exact:true}).click();await frame.getByRole('menuitem',{name:/^(设置|Settings)$/}).click();
  await frame.getByRole('button',{name:/^(模型|Models)$/,exact:true}).click();
  const row=frame.locator('li').filter({has:frame.getByText(providerName,{exact:true})});
  await row.getByRole('button',{name:'设为默认模型',exact:true}).waitFor({timeout:15000});
  assert.equal(await row.locator('button').evaluateAll(nodes=>nodes.findIndex(n=>n.textContent==='设为默认模型')<nodes.findIndex(n=>/^(编辑|Edit)$/.test(n.textContent))),true);
  await row.getByRole('combobox',{name:providerName+'的默认模型'}).selectOption('two');await row.getByRole('button',{name:'设为默认模型',exact:true}).click();
  await row.getByRole('button',{name:'已是默认模型',exact:true}).waitFor();assert.equal(await row.getByRole('button',{name:'已是默认模型',exact:true}).isDisabled(),true);
  assert.equal((await runtime.control('model-catalog')).default.model,'two');
  await mkdir('test-results/dsh-model-music',{recursive:true});await page.screenshot({path:'test-results/dsh-model-music/default-settings.png'});
  for(const width of [1280,1024,800,390]){
   await page.setViewportSize({width,height:900});
   await row.scrollIntoViewIfNeeded();
   await page.screenshot({path:'test-results/dsh-model-music/default-layout-'+width+'.png'});
   const layout=await row.evaluate(node=>{
    const actions=node.querySelector('[class*="rowActions"]');
    const bounds=actions.getBoundingClientRect(),card=node.getBoundingClientRect();
    return {width:innerWidth,card:{x:card.x,right:card.right,width:card.width},actions:{x:bounds.x,right:bounds.right,width:bounds.width,direction:getComputedStyle(actions).flexDirection},
     controls:[...actions.querySelectorAll('button,select')].map(control=>{
      const rect=control.getBoundingClientRect(),range=document.createRange();range.selectNodeContents(control);
      return {text:control.tagName==='SELECT'?'model':control.textContent,x:rect.x,y:rect.y,width:rect.width,height:rect.height,lines:control.tagName==='SELECT'?1:new Set([...range.getClientRects()].filter(r=>r.width>0).map(r=>Math.round(r.top))).size};
     })};
   });
   assert.ok(layout.controls.every(control=>control.lines<=1),'model action labels must stay horizontal at '+width+': '+JSON.stringify(layout));
   assert.ok(Math.max(...layout.controls.map(c=>c.y))-Math.min(...layout.controls.map(c=>c.y))<=2,'model actions must share one row at '+width+': '+JSON.stringify(layout));
   assert.ok(layout.actions.x>=layout.card.x-1&&layout.actions.right<=layout.card.right+1,'actions must fit inside the provider card at '+width+': '+JSON.stringify(layout));
  }
  await page.setViewportSize({width:1280,height:900});
  await page.reload();await frame.getByText('ATB',{exact:true}).waitFor({timeout:30000});
  assert.equal((await runtime.control('model-catalog')).default.model,'two');assert.deepEqual(errors,[]);
  await mkdir('test-results/dsh-model-music',{recursive:true});await page.screenshot({path:'test-results/dsh-model-music/default-reload.png'});
 }finally{await browser?.close();await server?.close();await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});
