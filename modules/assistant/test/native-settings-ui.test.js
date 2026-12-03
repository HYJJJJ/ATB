import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { startServers } from '../../../server/index.js';
import { SESSION_COOKIE } from '../../../server/accounts.js';

test('native module settings persist real ATB drafts, voice, memory, people and platform configuration', { timeout: 150000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'atb-native-settings-'));
  const evidence = path.resolve('test-results/dsh-native/settings');
  let server, browser, page;
  const errors = [];
  let previews = 0, previewStopped = 0, releasePreview;
  try {
    await mkdir(evidence, { recursive: true });
    server = await startServers({ lanIp: '127.0.0.1', httpsPort: 0, httpPort: 0, relayPort: 0, publicOrigin: null, dataDir: path.join(directory, 'data'), certDir: path.join(directory, 'certs'), nativeAssistant: { enabled: true, modelSource: 'dsh' } });
    await server.accounts.setup('settings-test', 'isolated-settings-fixture');
    const session = await server.accounts.login('settings-test', 'isolated-settings-fixture');
    // Windows may allocate a loopback fixture port Chromium reserves for other
    // protocols. Allow only this isolated server's actual port in the test.
    browser = await chromium.launch({ args: ['--explicitly-allowed-ports=' + server.secure.address().port] });
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    await context.addInitScript(() => {
      if (!location.pathname.endsWith('/modules/assistant/native.html')) return;
      // Only this ATB document receives an isolated local presence/device fixture.
      window.__presenceCommands = [];
      window.atbDesktop = { hasModule: name => ['assistant', 'freecamera'].includes(name), async invokeModule(module, channel, options) {
        if (channel === 'companion' && options.action === 'settings') return { enabled: true, showText: true, reminders: true, balance: true, weather: true, news: true, tips: true, city: null, ...options.settings };
        if (channel !== 'presence') return {};
        window.__presenceCommands.push(options.action);
        if (options.action === 'devices') return { devices: [{ name: '隔离摄像头', deviceId: 'isolated-camera', online: true }] };
        if (options.action === 'status') return { text: '隔离到场服务待机', history: [] };
        return {};
      } };
    });
    await context.addCookies([{ name: SESSION_COOKIE, value: session.token, domain: '127.0.0.1', path: '/', secure: true, httpOnly: true, sameSite: 'Strict' }]);
    page = await context.newPage();
    page.on('pageerror', error => errors.push(error.stack || error.message));
    // Exercise the real outer voice controller and native broker with a local PCM fixture.
    await page.route('**/api/assistant/voice/open', route => { previews++; return route.fulfill({ json: { leaseId: 'native-preview-fixture' } }); });
    await page.route('**/api/assistant/voice/ttsStart', async route => { await new Promise(resolve => { releasePreview = resolve; }); await route.fulfill({ json: { sessionId: 'native-preview-stream' } }).catch(() => {}); });
    await page.route('**/api/assistant/voice/close', route => { previewStopped++; releasePreview?.(); return route.fulfill({ json: {} }); });
    await page.route('**/api/assistant/voice/heartbeat', route => route.fulfill({ json: {} }));
    await page.route('**/api/assistant/voice/status', async route => { const response=await route.fetch();const status=await response.json();await route.fulfill({json:{...status,synthesisAvailable:true}}); });
    const origin = `https://127.0.0.1:${server.secure.address().port}`;
    await context.request.post(origin+'/api/assistant/settings',{headers:{origin},data:{scope:'memory',memory:'隔离测试固定参考'}});
    await page.goto(origin + '/modules/assistant/native.html?open=assistant');
    await page.locator('#native-frame:not([hidden])').waitFor({ timeout: 55000 });
    const frame = page.frameLocator('#native-frame');
    const preview = frame.getByRole('button', { name: /^(继续|Continue)$/ });
    await preview.waitFor({ timeout: 25000 });
    if (await preview.isVisible()) await preview.click();
    await frame.getByRole('button', { name: 'Add API Key', exact: true }).waitFor();
    await frame.getByRole('dialog').getByRole('button', { name: /^(关闭|Close)$/ }).click();
    await writeFile(path.join(evidence, 'initial-dom.txt'), await frame.locator('body').innerText());
    const assistant=frame.locator('.atb-assistant-module'); await assistant.waitFor();
    const nav=name=>assistant.locator('.module-bar nav').getByRole('button',{name,exact:true}).click();
    const persona=assistant.locator('.atb-persona-settings');await persona.locator('summary').first().click();
    await persona.getByLabel('助手名称',{exact:true}).fill('原生测试助手');
    await persona.getByLabel('角色说明',{exact:true}).fill('这是隔离测试角色。');
    const follow=persona.getByRole('checkbox',{name:'适度追问，顺着话题继续聊'}),before=await follow.isChecked();
    await persona.locator('label.check').filter({hasText:'适度追问，顺着话题继续聊'}).click();assert.equal(await follow.isChecked(),!before,'the full checkbox row is a click target');
    await persona.getByRole('button',{name:'保存设定',exact:true}).click();await persona.getByText('助手设定已保存',{exact:true}).waitFor();
    await persona.getByLabel('助手名称',{exact:true}).fill('未保存草稿');await nav('TTS 与语音');
    const unsaved=frame.getByRole('dialog',{name:'未保存的设置'});await unsaved.waitFor();await unsaved.getByRole('button',{name:'继续编辑',exact:true}).click();assert.equal(await persona.getByLabel('助手名称',{exact:true}).inputValue(),'未保存草稿');
    await nav('TTS 与语音');await unsaved.waitFor();await unsaved.getByRole('button',{name:'放弃修改并离开',exact:true}).click();
    const voicePage=assistant.locator('.atb-voice-settings');await voicePage.getByLabel('自定义唤醒短语').fill('小鲸鲸\n你好助手\n');
    assert.equal(await voicePage.getByRole('button',{name:'试听音色',exact:true}).isDisabled(),true,'preview requires saving the voice draft');
    await voicePage.getByRole('button',{name:'自定义',exact:true}).click();await voicePage.getByLabel('回复音色（自定义随机种子）',{exact:true}).fill('4294967295');
    const range=(label,value)=>voicePage.getByLabel(label,{exact:true}).evaluate((node,value)=>{const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(node,String(value));node.dispatchEvent(new Event('input',{bubbles:true}));node.dispatchEvent(new Event('change',{bubbles:true}));},value);
    await range('打断音量阈值',15);
    const saveVoice=async()=>{await voicePage.getByRole('button',{name:'保存全部语音设置',exact:true}).click();await voicePage.getByText('全部语音设置已保存',{exact:true}).waitFor();};await saveVoice();
    let voice=await page.evaluate(()=>fetch('/api/assistant/voice/status').then(r=>r.json()).then(s=>s.settings));assert.deepEqual(voice.wakePhrases,['小鲸鲸','你好助手']);assert.equal(voice.voice,'chattts:4294967295');assert.equal(voice.bargeInThreshold,15);
    const bar=voicePage.locator('.voice-actions');await assistant.locator('main').evaluate(node=>node.scrollTop=0);const barBounds=await bar.boundingBox();assert.ok(barBounds.y+barBounds.height<=900&&barBounds.y>=0,'unified actions stay visible at the start of a long settings page');
    await voicePage.getByRole('button',{name:'试听音色',exact:true}).click();await voicePage.getByRole('button',{name:'停止播放',exact:true}).waitFor();
    for(let wait=0;wait<50&&!releasePreview;wait++)await new Promise(resolve=>setTimeout(resolve,20));assert.equal(previews,1);await voicePage.getByRole('button',{name:'停止播放',exact:true}).click();await voicePage.getByText('试听已停止',{exact:true}).waitFor();assert.ok(previewStopped>=1,'native stop reaches the outer voice controller');
    const provider=voicePage.getByLabel('语音合成服务',{exact:true});await provider.selectOption('qwen3tts');await voicePage.getByRole('button',{name:'回复音色',exact:true}).click();await voicePage.getByRole('option').filter({hasText:'Dylan'}).click();await provider.selectOption('chattts');assert.equal(await voicePage.getByLabel('回复音色（自定义随机种子）',{exact:true}).inputValue(),'4294967295');await provider.selectOption('qwen3tts');assert.match(await voicePage.getByRole('button',{name:'回复音色',exact:true}).innerText(),/Dylan/i);await saveVoice();
    voice=await page.evaluate(()=>fetch('/api/assistant/voice/status').then(r=>r.json()).then(s=>s.settings));assert.equal(voice.provider,'qwen3tts');assert.equal(voice.voice,'qwen3tts:dylan');
    let rejectVoice=true;await page.route('**/api/assistant/voice/settings',async route=>{if(rejectVoice){rejectVoice=false;return route.fulfill({status:400,json:{error:'隔离校验失败'}});}return route.continue();});await range('打断音量阈值',20);await voicePage.getByRole('button',{name:'保存全部语音设置',exact:true}).click();await voicePage.getByRole('alert').waitFor();assert.equal(await voicePage.getByLabel('打断音量阈值',{exact:true}).inputValue(),'20');await voicePage.getByRole('button',{name:'取消修改',exact:true}).click();assert.equal(await voicePage.getByLabel('打断音量阈值',{exact:true}).inputValue(),'15');
    await provider.selectOption('volcengine');await voicePage.getByLabel('语音 API Key',{exact:true}).fill('isolated-fixture-key');await voicePage.getByLabel('音频采样率',{exact:true}).selectOption('48000');await saveVoice();assert.equal(await voicePage.getByLabel('语音 API Key',{exact:true}).inputValue(),'');assert.match(await voicePage.getByLabel('语音 API Key',{exact:true}).getAttribute('placeholder'),/已配置/);
    voice=await page.evaluate(()=>fetch('/api/assistant/voice/status').then(r=>r.json()).then(s=>s.settings));assert.equal(voice.volcengine.hasApiKey,true);assert.equal(voice.volcengine.apiKey,undefined);assert.equal(voice.volcengine.sampleRate,48000);await range('语速',10);await saveVoice();assert.equal(await page.evaluate(()=>fetch('/api/assistant/voice/status').then(r=>r.json()).then(s=>s.settings.volcengine.hasApiKey)),true,'blank secrets preserve credentials');
    await page.setViewportSize({width:390,height:844});await page.mouse.click(380,800);await frame.locator('body').evaluate(()=>Promise.all(document.getAnimations().filter(animation=>animation.effect?.getComputedTiming().iterations!==Infinity).map(animation=>animation.finished.catch(()=>{}))));assert.equal(await frame.locator('html').evaluate(element=>element.scrollWidth<=innerWidth+1),true);await page.screenshot({path:path.join(evidence,'native-voice-narrow.png')});await page.setViewportSize({width:1280,height:900});
    await nav('语音对话');const memoryPage=assistant.locator('.atb-memory-settings');await memoryPage.locator('summary').first().click();await memoryPage.locator('.memory-preferences summary').click();await memoryPage.getByLabel('自动记忆',{exact:true}).selectOption('off');await memoryPage.getByLabel('近期上下文',{exact:true}).selectOption('6');await memoryPage.getByRole('button',{name:'保存偏好',exact:true}).click();await memoryPage.getByText('记忆偏好已保存',{exact:true}).waitFor();
    await persona.getByLabel('每天最多唤醒（1–8）',{exact:true}).fill('3');await persona.getByRole('button',{name:'保存设定',exact:true}).click();await persona.getByText('助手设定已保存',{exact:true}).waitFor();let settings=await page.evaluate(()=>fetch('/api/assistant/settings').then(r=>r.json()));assert.equal(settings.memory,'隔离测试固定参考');assert.equal(settings.memoryMode,'off');assert.equal(settings.contextTurns,6);assert.equal(settings.opportunityDailyLimit,3);assert.equal(await memoryPage.locator('textarea').count(),0,'the original memory document stays read only');
    await memoryPage.getByRole('button',{name:'清空分层记忆',exact:true}).click();const oldNativeUrl=await page.locator('#native-frame').getAttribute('src');await memoryPage.getByRole('button',{name:'确认清空记忆',exact:true}).click();await page.waitForFunction(old=>document.querySelector('#native-frame')?.src&&document.querySelector('#native-frame').src!==old,oldNativeUrl,{timeout:55000});await frame.getByRole('button',{name:'Add API Key',exact:true}).waitFor();await frame.getByRole('dialog').getByRole('button',{name:/^(关闭|Close)$/}).click();await assistant.waitFor();
    const memory=await page.evaluate(()=>fetch('/api/assistant/memory').then(r=>r.json()));assert.deepEqual(memory.core,[]);assert.deepEqual(memory.light,[]);
    await nav('助手能力');const capabilities=assistant.locator('.atb-capabilities-settings');await capabilities.getByRole('button',{name:'启用操作应用',exact:true}).click();await capabilities.getByText('能力已启用',{exact:true}).waitFor();assert.equal(await page.evaluate(()=>fetch('/api/assistant/native/capabilities').then(r=>r.json()).then(s=>s.capabilities.desktop)),true);assert.equal(await capabilities.getByText('MCP Servers',{exact:true}).count(),0);
    await nav('人脸管理');const people=assistant.locator('.atb-faces-settings');assert.equal(await frame.locator('.atb-native-settings iframe').count(),0);await people.getByLabel('姓名 *',{exact:true}).fill('隔离测试人物');await people.getByRole('button',{name:'保存人物资料',exact:true}).click();await people.getByText('人物资料已保存。',{exact:true}).waitFor();
    await people.locator('input[type=file]').setInputFiles({name:'one-sample.png',mimeType:'image/png',buffer:Buffer.from('isolated-not-a-real-face')});await people.getByRole('button',{name:'保存人物资料',exact:true}).click();await people.getByRole('alert').filter({hasText:'请选择3–8张同一人物的清晰照片'}).waitFor();assert.equal(await page.evaluate(()=>fetch('/api/assistant/presence').then(r=>r.json()).then(s=>s.people[0].descriptors.length)),0);await people.getByRole('button',{name:'取消人物修改',exact:true}).click();
    await people.getByLabel('与你的关系',{exact:true}).fill('测试搭档');await people.getByRole('button',{name:'新增人物',exact:true}).click();await people.getByRole('group',{name:'未保存的人物修改'}).waitFor();await people.getByRole('button',{name:'继续编辑',exact:true}).click();assert.equal(await people.getByLabel('与你的关系',{exact:true}).inputValue(),'测试搭档');await people.getByRole('button',{name:'保存人物资料',exact:true}).click();await people.getByText('人物资料已保存。',{exact:true}).waitFor();await people.getByRole('button',{name:'新增人物',exact:true}).click();await people.getByLabel('姓名 *',{exact:true}).fill('第二位隔离人物');await people.getByRole('button',{name:'保存人物资料',exact:true}).click();await people.getByText('人物资料已保存。',{exact:true}).waitFor();await people.getByRole('button',{name:'删除人物',exact:true}).click();await people.getByRole('button',{name:'确认删除人物',exact:true}).click();await people.getByText('人物已删除',{exact:true}).waitFor();assert.equal(await page.evaluate(()=>fetch('/api/assistant/presence').then(r=>r.json()).then(s=>s.people.length)),1);
    await nav('TTS 与语音');await voicePage.getByText(/隔离到场服务待机/).waitFor();await voicePage.getByLabel('统一问候语（人物专属问候优先）',{exact:true}).fill('欢迎回来，{name}。');await voicePage.getByLabel('监控摄像头',{exact:true}).selectOption('isolated-camera');const nativeWrites=[];page.on('request',request=>{if(request.method()==='POST'&&request.url().includes('/api/'))nativeWrites.push(request);});await saveVoice();const nativeOrigin=await frame.locator('body').evaluate(()=>location.origin);for(const request of nativeWrites)assert.equal(request.headers()['x-atb-native-origin'],nativeOrigin);const presence=await page.evaluate(()=>fetch('/api/assistant/presence').then(r=>r.json()));assert.equal(presence.greeting,'欢迎回来，{name}。');assert.equal(presence.cameraId,'isolated-camera');assert.equal(presence.people[0].name,'隔离测试人物');
    await voicePage.getByRole('button',{name:'试听问候',exact:true}).click();await voicePage.getByRole('button',{name:'停止播放',exact:true}).waitFor();await voicePage.getByRole('button',{name:'刷新设备和运行状态',exact:true}).click();await voicePage.getByRole('button',{name:'停止播放',exact:true}).click();await voicePage.getByText('试听已停止',{exact:true}).waitFor();await page.screenshot({path:path.join(evidence,'native-presence.png')});
    await assistant.getByRole('button',{name:'设置余额查询',exact:true}).click();const platformSettings=frame.locator('.atb-platform-module .atb-platform-settings');await platformSettings.getByLabel('服务备注',{exact:true}).waitFor();const geometry=await platformSettings.evaluate(root=>{const group=root.querySelector('.atb-settings-section'),body=group.querySelector('.atb-settings-body'),form=body.querySelector('form');return {pageInset:parseFloat(getComputedStyle(root).paddingLeft),summary:parseFloat(getComputedStyle(group.querySelector('summary')).paddingLeft),body:parseFloat(getComputedStyle(body).paddingLeft),form:parseFloat(getComputedStyle(form).paddingLeft)};});assert.deepEqual(geometry,{pageInset:28,summary:24,body:24,form:0},'platform retains the original page and shared group geometry');assert.equal(await frame.locator('.atb-native-settings iframe').count(),0);await platformSettings.getByRole('checkbox',{name:'显示流式回复文字',exact:true}).uncheck();await platformSettings.getByRole('button',{name:'保存小助手设置',exact:true}).click();await platformSettings.getByText('小助手设置已保存',{exact:true}).waitFor();await platformSettings.getByLabel('服务备注',{exact:true}).fill('原生连接设置测试');await platformSettings.getByRole('button',{name:'保存设置',exact:true}).click();await platformSettings.getByText('服务器设置已保存',{exact:true}).waitFor();assert.equal(await page.evaluate(()=>fetch('/api/platform/settings').then(r=>r.json()).then(s=>s.server.label)),'原生连接设置测试');
    await platformSettings.getByRole('tab',{name:'AI 接口',exact:true}).click();await platformSettings.getByLabel('Access Key ID',{exact:true}).fill('isolated-billing-ak');await platformSettings.getByLabel('Secret Access Key',{exact:true}).fill('isolated-billing-sk');await platformSettings.getByRole('button',{name:'保存查询配置',exact:true}).click();await platformSettings.getByText('余额查询配置已保存',{exact:true}).waitFor();assert.equal(await platformSettings.getByLabel('Access Key ID',{exact:true}).inputValue(),'');assert.equal(await platformSettings.getByLabel('Secret Access Key',{exact:true}).inputValue(),'');assert.deepEqual(await page.evaluate(()=>fetch('/api/platform/billing/volcengine').then(r=>r.json())),{configured:true});await platformSettings.getByRole('tab',{name:'通用',exact:true}).click();
    const platformInput=platformSettings.getByLabel('服务备注',{exact:true});
    const assertTheme=async expected=>{await platformInput.evaluate((input,scheme)=>new Promise((resolve,reject)=>{const until=Date.now()+5000;const check=()=>{const probe=document.createElement('div');probe.style.background='var(--dsw-alias-bg-layer-1)';input.parentNode.appendChild(probe);const background=getComputedStyle(probe).backgroundColor;probe.remove();const channels=background.match(/\d+/g)?.slice(0,3).map(Number)||[255,255,255],dark=channels.reduce((sum,value)=>sum+value,0)<384;if(dark===(scheme==='dark')&&getComputedStyle(input).backgroundColor===background)return resolve();if(Date.now()>until)return reject(Error('Native inputs did not adopt '+scheme+' theme'));requestAnimationFrame(check);};check();}),expected);return platformInput.evaluate(input=>getComputedStyle(input).backgroundColor);};
    const lightInputColor=await assertTheme('light');const openDshSettings=async()=>{await frame.getByRole('button',{name:/^(账户菜单|Account menu)$/,exact:true}).click();await frame.getByRole('menuitem',{name:/^(设置|Settings)$/}).click();};await openDshSettings();await frame.getByRole('button',{name:'General',exact:true}).click();await frame.getByRole('button',{name:'Dark',exact:true}).click();await frame.getByRole('button',{name:'Close',exact:true}).click();const darkInputColor=await assertTheme('dark');assert.notEqual(darkInputColor,lightInputColor);await page.screenshot({path:path.join(evidence,'native-settings-dark.png')});await openDshSettings();await frame.getByRole('button',{name:'General',exact:true}).click();await frame.getByRole('button',{name:'Light',exact:true}).click();await frame.getByRole('button',{name:'Close',exact:true}).click();assert.equal(await assertTheme('light'),lightInputColor);assert.equal(page.url(),origin+'/modules/assistant/native.html?open=assistant');assert.deepEqual(errors,[]);await page.screenshot({path:path.join(evidence,'native-settings.png')});
    const oldRuntimeOrigin = await frame.locator('body').evaluate(() => location.origin);
    await page.close();
    page = await context.newPage();
    await page.goto(origin + '/platform');
    await page.evaluate(runtime => {
      for (const [id, path] of [['stale-platform', '/platform?settings=platform#settings'], ['stale-presence', '/modules/assistant/?settings=presence#faces']]) {
        const target = new URL(path, location.origin); target.searchParams.set('embed', 'dsh'); target.searchParams.set('nativeOrigin', runtime);
        const child = document.createElement('iframe'); child.id = id; child.src = target.href; document.body.append(child);
      }
    }, oldRuntimeOrigin);
    const oldPlatform = page.frameLocator('#stale-platform'), oldPresence = page.frameLocator('#stale-presence');
    await oldPlatform.getByLabel('服务备注', { exact: true }).waitFor();
    await oldPresence.getByLabel('姓名 *', { exact: true }).waitFor();
    const billingBeforeRotation = structuredClone(server.shared.get('billing'));
    const nextSession = await server.accounts.change(session.token, 'isolated-settings-fixture', 'settings-next', undefined);
    await context.addCookies([{ name: SESSION_COOKIE, value: nextSession.token, domain: '127.0.0.1', path: '/', secure: true, httpOnly: true, sameSite: 'Strict' }]);
    const fresh = await context.request.get(origin + '/api/assistant/native/info');
    assert.equal(fresh.status(), 200); assert.notEqual((await fresh.json()).origin, oldRuntimeOrigin);
    for (const [child, endpoint, body] of [[oldPlatform, '/api/platform/billing/volcengine', { accessKeyId: 'old-form-must-not-save', secretAccessKey: 'old-form-must-not-save' }], [oldPresence, '/api/assistant/presence', { greeting: 'old-form-must-not-save' }]]) {
      const response = await child.locator('body').evaluate(async (_element, input) => {
        const request = new Request(location.origin + input.endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input.body) });
        const result = await fetch(request, { signal: new AbortController().signal });
        return { status: result.status, body: await result.json() };
      }, { endpoint, body });
      assert.equal(response.status, 401, 'old embedded form rejects new cookie before any write');
      assert.match(response.body.error, /会话已变化/);
    }
    const billingAfterRotation = await context.request.get(origin + '/api/platform/billing/volcengine');
    assert.deepEqual(await billingAfterRotation.json(), { configured: true });
    assert.deepEqual(server.shared.get('billing'), billingBeforeRotation, 'old platform form cannot overwrite shared billing after account rotation');
    const presenceAfterRotation = await context.request.get(origin + '/api/assistant/presence');
    assert.notEqual((await presenceAfterRotation.json()).greeting, 'old-form-must-not-save');
    await writeFile(path.join(evidence, 'result.json'), JSON.stringify({ passed: true, errors, themeColors: { light: lightInputColor, dark: darkInputColor }, scopes: ['persona', 'cancel', 'switch-hit-target', 'wake', 'seed', 'preview-stop', 'provider-drafts', 'qwen-catalog', 'server-rejection', 'online-secret-preservation', 'narrow-viewport', 'native-context', 'memory', 'proactive', 'clear-reconnect', 'capabilities', 'face-management', 'unified-voice-presence', 'platform-settings', 'billing-settings', 'native-theme-switch', 'no-legacy-iframes', 'native-runtime-bound-requests', 'face-crud', 'invalid-face-input', 'unsaved-person-guard', 'greeting-preview-stop', 'companion-settings', 'server-settings', 'stale-platform-cookie-write-rejected', 'stale-presence-cookie-write-rejected'] }, null, 2));
  } catch (error) {
    if (page) { await writeFile(path.join(evidence, 'failure-dom.txt'), await page.locator('body').innerText()); await writeFile(path.join(evidence, 'failure-frames.json'), JSON.stringify(await Promise.all(page.frames().map(async frame => ({ url: frame.url(), text: await frame.locator('body').innerText().catch(() => '') }))), null, 2)); await page.screenshot({ path: path.join(evidence, 'failure.png') }); }
    throw error;
  } finally {
    await browser?.close(); await server?.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});
