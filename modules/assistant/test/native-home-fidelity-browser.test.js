import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright';
import {startServers} from '../../../server/index.js';
import {SESSION_COOKIE} from '../../../server/accounts.js';

test('native planet home matches original available canvas and preserves motion and navigation', {timeout:90000}, async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'atb-native-home-fidelity-'));
  const evidence=path.resolve('test-results/dsh-native/home-fidelity');
  let server,browser;const errors=[],sizes=[];
  try{
    await mkdir(evidence,{recursive:true});
    server=await startServers({lanIp:'127.0.0.1',httpsPort:0,httpPort:0,relayPort:0,publicOrigin:null,dataDir:path.join(directory,'data'),certDir:path.join(directory,'certs'),nativeAssistant:{enabled:true,modelSource:'atb'}});
    await server.accounts.setup('home-fixture','isolated-home-fixture');
    const login=await server.accounts.login('home-fixture','isolated-home-fixture');
    const origin='https://127.0.0.1:'+server.secure.address().port;
    browser=await chromium.launch({args:['--explicitly-allowed-ports='+server.secure.address().port]});
    const context=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:1500,height:960},reducedMotion:'reduce'});
    await context.addCookies([{name:SESSION_COOKIE,value:login.token,domain:'127.0.0.1',path:'/',secure:true,httpOnly:true,sameSite:'Strict'}]);
    await context.addInitScript(()=>{
      if(window!==window.top||location.pathname!=='/modules/assistant/native.html')return;
      let incomingStopped=true;
      window.atbDesktop={hasModule:module=>module==='rustdesk',async invokeModule(_module,action,options){
        if(action==='status')return {installed:true,portable:true,version:'fixture'};
        if(action==='localConfiguration')return {idServer:'rd.example:21116',relayServer:'relay.example:21117',publicKey:'A'.repeat(43)+'=',incomingStopped};
        if(action==='copyConfiguration'){window.copiedRustDesk=options.text;return true;}
        if(action==='open'){incomingStopped=false;return {launched:true,installed:true,reopened:true,incomingEnabled:true};}
        throw Error('Unexpected RustDesk action');
      }};
    });
    const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));
    await page.goto(origin+'/modules/assistant/native.html');
    const frame=page.frameLocator('#native-frame');
    await frame.getByRole('button',{name:/^(继续|Continue)$/}).click({timeout:55000});
    const close=frame.getByRole('dialog').getByRole('button',{name:/^(关闭|Close)$/});
    if(await close.isVisible())await close.click();
    await frame.getByText('ATB',{exact:true}).click();
    const home=frame.locator('.atb-home');
    await home.getByRole('button',{name:'选择VPN 订阅',exact:true}).waitFor({timeout:5000});
    assert.equal(await home.locator('.orbit-node').count(),5);
    assert.equal(await home.getByRole('button',{name:'下一组模块'}).count(),0);
    await home.getByRole('button',{name:'选择VPN 订阅',exact:true}).dblclick();
    const vpn=frame.frameLocator('iframe[title="VPN 订阅"]');
    await vpn.getByRole('heading',{name:'VPN 订阅',exact:true}).waitFor();
    await frame.locator('.atb-workspace-nav').getByRole('button',{name:'工作区',exact:true}).click();
    await home.getByRole('button',{name:'选择VPN 订阅',exact:true}).press('Home');
    const old=await context.newPage();await old.goto(origin+'/platform');await old.locator('#workspace:not([hidden])').waitFor();
    // Compare equal usable right-pane canvases, excluding both shells. These
    // fixture-only rules hide the original shell, never reuse it in the product.
    await old.evaluate(()=>document.querySelectorAll('.platform-header,.overview-heading,.platform-footer').forEach(node=>{node.style.display='none';}));
    const measure=root=>{
      const box=root.getBoundingClientRect(),rect=selector=>{const r=root.querySelector(selector).getBoundingClientRect();return {width:r.width,height:r.height,left:r.left-box.left,top:r.top-box.top};};
      return {width:box.width,height:box.height,stage:rect('.orbit-stage'),core:rect('.orbit-core'),node:rect('.node-symbol'),title:parseFloat(getComputedStyle(root.querySelector('.module-copy h2')).fontSize),overflow:root.scrollWidth>root.clientWidth+1};
    };
    for(const [width,height] of [[1500,960],[1100,800],[650,960],[950,450]]){
      await page.setViewportSize({width,height});
      const sidebar=frame.getByRole('button',{name:/^(关闭侧边栏|Close sidebar)$/});if(await sidebar.isVisible())await sidebar.click();
      await page.mouse.move(width-5,5);
      await home.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      const actual=await home.evaluate(measure);await old.setViewportSize({width:Math.round(actual.width),height:Math.round(actual.height)});
      const expected=await old.locator('.orbit-workspace').evaluate(measure);sizes.push({width,height,actual,expected});
      assert.equal(actual.overflow,false,'no horizontal overflow at '+width);
      assert.ok(Math.abs(actual.stage.width-expected.stage.width)<2,'original scene width at '+width);
      assert.ok(Math.abs(actual.core.width-expected.core.width)<2,'original earth diameter at '+width);
      assert.ok(Math.abs(actual.node.width-expected.node.width)<2,'original planet icon diameter at '+width);
      await home.screenshot({path:path.join(evidence,'native-'+width+'.png')});
      await old.locator('.orbit-workspace').screenshot({path:path.join(evidence,'original-'+width+'.png')});
    }
    await page.setViewportSize({width:1500,height:960});await page.emulateMedia({reducedMotion:'no-preference'});
    const node=home.locator('.orbit-node').first(),initial=await node.getAttribute('style');
    await page.waitForTimeout(180);assert.notEqual(await node.getAttribute('style'),initial,'planet moves');
    await home.getByRole('button',{name:'暂停轨道动画'}).click();
    const paused=await node.getAttribute('style');await page.waitForTimeout(180);assert.equal(await node.getAttribute('style'),paused,'pause freezes orbit');
    await home.getByRole('button',{name:'继续轨道动画'}).click();
    await node.focus();await node.press('ArrowRight');
    assert.equal(await home.locator('.orbit-node[aria-pressed=true]').count(),1);
    const selected=await home.locator('.orbit-node[aria-pressed=true]').getAttribute('aria-label');
    await frame.locator('.atb-workspace-nav').getByRole('button',{name:'工作区',exact:true}).isDisabled().then(value=>assert.equal(value,true));
    await home.getByRole('button',{name:'进入模块 ↗',exact:true}).click();
    await frame.locator('.atb-workspace-nav').getByRole('button',{name:'工作区',exact:true}).click();
    assert.equal(await home.locator('.orbit-node[aria-pressed=true]').getAttribute('aria-label'),selected,'return preserves selection');
    await home.getByRole('button',{name:'选择RustDesk 远程桌面',exact:true}).dblclick();
    const remote=frame.locator('.atb-rustdesk');await remote.locator('.hero').waitFor();
    await remote.getByText('本机 RustDesk 配置',{exact:true}).waitFor();
    await remote.getByText('本机接收远控已停止',{exact:false}).waitFor();
    await page.setViewportSize({width:650,height:900});
    const copyRelay=remote.getByRole('button',{name:'复制中继服务器',exact:true});
    assert.ok(await copyRelay.evaluate(button=>{
      const range=document.createRange();range.selectNodeContents(button);
      return range.getClientRects().length===1&&button.getBoundingClientRect().width>=56;
    }));
    await copyRelay.click();
    await page.waitForFunction(()=>window.copiedRustDesk==='relay.example:21117');
    await remote.getByRole('button',{name:'复制全部字段',exact:true}).click();
    const expected={host:'rd.example:21116',relay:'relay.example:21117',api:'',key:'A'.repeat(43)+'='};
    await page.waitForFunction(copy=>window.copiedRustDesk===copy,JSON.stringify(expected));
    await remote.getByRole('button',{name:'打开 RustDesk 客户端 ↗',exact:true}).click();
    await remote.getByText('已打开 RustDesk 窗口，接收远控已开启',{exact:true}).waitFor();
    await remote.getByText('本机接收远控已停止',{exact:false}).waitFor({state:'hidden'});
    await page.setViewportSize({width:1500,height:960});
    await remote.getByText('管理 RustDesk 公网端口与公钥',{exact:true}).click();
    // The hero/form shell renders before the async configuration arrives.
    // Wait for the saved defaults before editing, otherwise its initial load
    // can overwrite the fixture input and leave no unsaved change to guard.
    await remote.locator('.port-grid input:not([value=""])').first().waitFor();
    await remote.getByLabel('ID 服务端口',{exact:true}).fill('21126');
    await frame.locator('.atb-workspace-nav').getByRole('button',{name:'工作区',exact:true}).click();
    const unsaved=frame.getByRole('dialog',{name:'未保存的设置'});await unsaved.waitFor();
    await unsaved.getByRole('button',{name:'继续编辑',exact:true}).click();
    assert.equal(await remote.getByLabel('ID 服务端口',{exact:true}).inputValue(),'21126','remote draft survives cancelled navigation');
    await remote.getByLabel('服务器公钥',{exact:true}).fill(Buffer.alloc(32,1).toString('base64'));
    await remote.getByRole('button',{name:'保存连接配置',exact:true}).click();
    await remote.getByText('连接配置已保存，请同步更新两端官方客户端。',{exact:true}).waitFor();
    assert.equal((await page.evaluate(()=>fetch('/api/rustdesk/config').then(response=>response.json()))).idPort,21126);
    const top=await frame.locator('.atb-workspace-nav').evaluate(node=>node.getBoundingClientRect().top);
    await remote.evaluate(node=>{node.scrollTop=node.scrollHeight;});
    assert.equal(await frame.locator('.atb-workspace-nav').evaluate(node=>node.getBoundingClientRect().top),top);
    await remote.evaluate(node=>{node.scrollTop=0;});await remote.screenshot({path:path.join(evidence,'native-rustdesk.png')});
    assert.equal(await frame.locator('iframe').count(),0);
    assert.deepEqual(errors,[]);
  }finally{
    await writeFile(path.join(evidence,'geometry.json'),JSON.stringify({sizes,errors},null,2));
    await browser?.close();await server?.close();await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});
  }
});
