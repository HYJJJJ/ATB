import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright';
import {startServers} from '../../../server/index.js';
import {SESSION_COOKIE} from '../../../server/accounts.js';

test('assistant web surface recovers from its first failed admission in the same page',{timeout:65000},async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'atb-startup-reconnect-ui-'));
  let server,browser;
  try{
    server=await startServers({lanIp:'127.0.0.1',httpsPort:0,httpPort:0,relayPort:0,publicOrigin:null,dataDir:path.join(root,'data'),certDir:path.join(root,'certs'),nativeAssistant:{enabled:true}});
    await server.accounts.setup('reconnect-fixture','synthetic-only');
    const session=await server.accounts.login('reconnect-fixture','synthetic-only');
    browser=await chromium.launch({args:['--explicitly-allowed-ports='+server.secure.address().port]});
    const context=await browser.newContext({ignoreHTTPSErrors:true});
    await context.addCookies([{name:SESSION_COOKIE,value:session.token,domain:'127.0.0.1',path:'/',secure:true,httpOnly:true,sameSite:'Strict'}]);
    const origin='https://127.0.0.1:'+server.secure.address().port;
    const initial=await (await context.request.get(origin+'/api/assistant/native/info')).json();
    const page=await context.newPage();let attempts=0,navigations=0;
    page.on('framenavigated',frame=>{if(frame===page.mainFrame())navigations++;});
    await page.route('**/api/assistant/native/info',route=>{
      if(++attempts===1)return route.fulfill({status:502,contentType:'application/json',body:JSON.stringify({error:'synthetic startup delay'})});
      return route.continue();
    });
    await page.goto(origin+'/modules/assistant/native.html');
    await page.locator('#native-error').waitFor({state:'visible',timeout:10000});
    await page.frameLocator('#native-frame').getByText('ATB',{exact:true}).first().waitFor({timeout:25000});
    assert.equal(await page.locator('#native-error').isVisible(),false);
    assert.ok(attempts>=2);assert.equal(navigations,1,'recovery happens without page reload');
    const recovered=await (await context.request.get(origin+'/api/assistant/native/info')).json();
    assert.equal(recovered.sessionId,initial.sessionId);assert.equal(recovered.origin,initial.origin);
  }finally{await browser?.close();await server?.close();await rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});

test('assistant refreshes stale document framing permission after startup recovery',{timeout:65000},async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'atb-startup-frame-recovery-'));
  let server,browser;
  try{
    server=await startServers({lanIp:'127.0.0.1',httpsPort:0,httpPort:0,relayPort:0,publicOrigin:null,dataDir:path.join(root,'data'),certDir:path.join(root,'certs'),nativeAssistant:{enabled:true}});
    await server.accounts.setup('framing-fixture','synthetic-only');
    const session=await server.accounts.login('framing-fixture','synthetic-only');
    browser=await chromium.launch({args:['--explicitly-allowed-ports='+server.secure.address().port]});
    const context=await browser.newContext({ignoreHTTPSErrors:true});
    await context.addCookies([{name:SESSION_COOKIE,value:session.token,domain:'127.0.0.1',path:'/',secure:true,httpOnly:true,sameSite:'Strict'}]);
    const origin='https://127.0.0.1:'+server.secure.address().port;
    const initial=await (await context.request.get(origin+'/api/assistant/native/info')).json();
    const page=await context.newPage();let documents=0;
    await page.route('**/modules/assistant/native.html',async route=>{
      if(++documents!==1)return route.continue();
      const response=await route.fetch();
      return route.fulfill({response,headers:{...response.headers(),'content-security-policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'"}});
    });
    await page.goto(origin+'/modules/assistant/native.html');
    await page.frameLocator('#native-frame').getByText('ATB',{exact:true}).first().waitFor({timeout:12000});
    assert.equal(documents,2,'reload once to receive the authenticated runtime framing permission');
    const recovered=await (await context.request.get(origin+'/api/assistant/native/info')).json();
    assert.equal(recovered.sessionId,initial.sessionId);
    assert.equal(recovered.origin,initial.origin);
  }finally{await browser?.close();await server?.close();await rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});
