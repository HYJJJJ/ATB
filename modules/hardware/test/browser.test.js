import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright';
import {startServers} from '../../../server/index.js';
import {SESSION_COOKIE} from '../../../server/accounts.js';

test('installed hardware opens inside native workspace; responsive UI sends correct target and handles failure', {timeout:100000},async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'atb-hardware-browser-')),evidence=path.resolve('test-results/hardware');
  let server,browser;const calls=[],errors=[];
  const snapshot={monitors:[{id:'main',model:'Q27G2G3R4B',role:'main',label:'主屏幕',currentInput:15,inputs:[{code:15,name:'DP1',label:'PC · DP'},{code:17,name:'HDMI1',label:'HDMI1'},{code:18,name:'HDMI2',label:'Xbox · HDMI2'}]},{id:'secondary',model:'GQ27B36H',role:'secondary',label:'副屏幕',currentInput:15,inputs:[{code:15,name:'DP1',label:'PC · DP'},{code:17,name:'HDMI1',label:'HDMI1'}]}]};
  try{
    await mkdir(evidence,{recursive:true});
    server=await startServers({lanIp:'127.0.0.1',httpsPort:0,httpPort:0,relayPort:0,dataDir:path.join(directory,'data'),certDir:path.join(directory,'certs'),nativeAssistant:{enabled:true,modelSource:'atb'}});
    await server.accounts.setup('hardware-fixture','isolated-only-fixture');const login=await server.accounts.login('hardware-fixture','isolated-only-fixture');
    const origin='https://127.0.0.1:'+server.secure.address().port;
    browser=await chromium.launch({args:['--explicitly-allowed-ports='+server.secure.address().port]});
    const context=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:1440,height:950},reducedMotion:'reduce'});
    await context.addCookies([{name:SESSION_COOKIE,value:login.token,domain:'127.0.0.1',path:'/',secure:true,httpOnly:true,sameSite:'Strict'}]);
    let fail=false,release;
    await context.route('**/api/hardware/**',async route=>{
      if(route.request().method()==='GET')return route.fulfill({json:snapshot});
      const args=route.request().postDataJSON();calls.push(args);
      if(fail)return route.fulfill({status:400,json:{error:'I-Menu 连接已断开；结果未确认。'}});
      if(release)await new Promise(resolve=>{release.resolve=resolve;});
      await route.fulfill({json:{accepted:true,monitorId:'main',pictureVerified:false,message:'I-Menu 已接受切换指令，请以实际画面为准。'}});
    });
    const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));
    await page.goto(origin+'/modules/assistant/native.html');const frame=page.frameLocator('#native-frame');
    await frame.getByRole('button',{name:/^(继续|Continue)$/}).click({timeout:60000});
    const close=frame.getByRole('dialog').getByRole('button',{name:/^(关闭|Close)$/});if(await close.isVisible())await close.click();
    await frame.getByText('ATB',{exact:true}).click();
    await frame.getByRole('button',{name:'选择本机硬件',exact:true}).dblclick();
    const hardware=frame.frameLocator('iframe[title="本机硬件"]');
    await hardware.getByRole('heading',{name:'主屏幕',exact:true}).waitFor();
    assert.equal(await hardware.getByRole('heading',{name:'副屏幕',exact:true}).count(),1);
    const secondary=hardware.locator('.monitor').filter({has:hardware.getByRole('heading',{name:'副屏幕',exact:true})});
    assert.equal(await secondary.getByRole('button',{name:/HDMI2/}).count(),0);
    release={};await hardware.getByRole('button',{name:'切到 Xbox HDMI2',exact:true}).click();
    await hardware.getByText('正在切换输入源…',{exact:true}).waitFor();
    assert.equal(await hardware.getByRole('button',{name:'刷新状态',exact:true}).isDisabled(),true);
    for(let n=0;n<50&&!release.resolve;n++)await new Promise(resolve=>setTimeout(resolve,10));release.resolve();release=null;
    await hardware.getByRole('status').filter({hasText:'I-Menu 已接受'}).waitFor();assert.deepEqual(calls,[{target:'xbox'}]);
    fail=true;await hardware.getByRole('button',{name:'切回 PC DP',exact:true}).click();await hardware.getByRole('alert').filter({hasText:'结果未确认'}).waitFor();
    assert.equal(await hardware.getByRole('button',{name:'刷新状态',exact:true}).isEnabled(),true);fail=false;
    await hardware.getByRole('button',{name:'刷新状态',exact:true}).click();await hardware.getByRole('status').filter({hasText:'刚刚更新'}).waitFor();
    for(const [width,height] of [[1440,950],[620,900],[390,844]]){
      await page.setViewportSize({width,height});
      assert.equal(await hardware.locator('body').evaluate(node=>node.scrollWidth>innerWidth+1),false,'no horizontal overflow at '+width);
      await page.screenshot({path:path.join(evidence,'module-'+width+'.png')});
    }
    await page.setViewportSize({width:1440,height:950});await frame.locator('.atb-workspace-nav').getByRole('button',{name:'工作区',exact:true}).click();await frame.getByRole('button',{name:'选择本机硬件',exact:true}).waitFor();
    const tools=await (await context.request.get(origin+'/api/assistant/tools')).json();
    assert.ok(tools.tools.some(tool=>tool.name==='monitor_input'));
    assert.deepEqual(errors,[]);
  }finally{await browser?.close();await server?.close();await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});
