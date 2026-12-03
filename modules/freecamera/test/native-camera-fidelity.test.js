import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { chromium } from 'playwright';
import { startServers } from '../../../server/index.js';
import { SESSION_COOKIE } from '../../../server/accounts.js';

test('native camera preserves original viewer geometry, module settings, device remarks and connection controls', { timeout: 90000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'atb-camera-fidelity-'));
  let server, browser;
  try {
    const listener = net.createServer(); await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve)); const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
    server = await startServers({ lanIp: '127.0.0.1', httpsPort: port, httpPort: 0, relayPort: 0, publicOrigin: null, dataDir: path.join(directory, 'data'), certDir: path.join(directory, 'certs'), nativeAssistant: { enabled: true, modelSource: 'dsh' } });
    await server.accounts.setup('fidelity', 'isolated-fidelity-password');
    const login = await server.accounts.login('fidelity', 'isolated-fidelity-password');
    const origin = `https://127.0.0.1:${port}`;
    browser = await chromium.launch({ args: ['--ignore-certificate-errors'] });
    const context = await browser.newContext({ ignoreHTTPSErrors: true, reducedMotion: 'reduce', viewport: { width: 1440, height: 960 } });
    await context.addCookies([{ name: SESSION_COOKIE, value: login.token, domain: '127.0.0.1', path: '/', secure: true, httpOnly: true, sameSite: 'Strict' }]);
    const camera = await context.newPage(); await camera.goto(origin + '/api/config');
    await camera.evaluate(async () => {
      window.signal = new WebSocket(location.origin.replace('https:', 'wss:') + '/signal');
      signal.onmessage = event => { const value = JSON.parse(event.data); if (value.type === 'created') window.cameraIdentity = value; };
      await new Promise(resolve => signal.onopen = resolve); signal.send(JSON.stringify({ type: 'create', name: '合成测试摄像头', microphone: false }));
    });
    await camera.waitForFunction(() => !!window.cameraIdentity);
    await camera.evaluate(async () => { window.extraCameras = await Promise.all(Array.from({ length: 6 }, (_, index) => new Promise(resolve => { const socket = new WebSocket(location.origin.replace('https:', 'wss:') + '/signal'); socket.onopen = () => socket.send(JSON.stringify({ type: 'create', name: '列表测试摄像头 ' + (index + 2), microphone: false })); socket.onmessage = event => { if (JSON.parse(event.data).type === 'created') resolve(socket); }; }))); });
    const page = await context.newPage(), errors = [], diagnostics = []; page.on('pageerror', error => errors.push(error.stack));
    page.on('console', message => { if (message.type() === 'error') diagnostics.push(message.text()); });
    page.on('requestfailed', request => diagnostics.push({ url: request.url(), failure: request.failure() }));
    await page.goto(origin + '/modules/assistant/native.html');
    const frame = page.frameLocator('#native-frame');
    try { await frame.getByRole('button', { name: /^(继续|Continue)$/ }).click({ timeout: 55000 }); }
    catch (error) { console.log({ errors, diagnostics, frames: await Promise.all(page.frames().map(async frame => ({ url: frame.url(), content: (await frame.content()).slice(0, 30000) }))), text: await page.locator('body').innerText() }); throw error; }
    await frame.getByRole('button', { name: 'Add API Key', exact: true }).waitFor();
    await frame.getByRole('dialog').getByRole('button', { name: /^(关闭|Close)$/ }).click();
    await page.evaluate(() => document.querySelector('#native-frame').contentWindow.postMessage({ channel: 'atb-native', type: 'navigate', page: 'freecamera' }, '*'));
    const panel = frame.locator('[data-native-camera]'); await panel.waitFor();
    await panel.getByRole('heading', { name: '家里的此刻，就在眼前。', exact: true }).waitFor({ timeout: 5000 });
    const evidence = path.resolve('test-results/dsh-native/camera-fidelity'); await mkdir(evidence, { recursive: true });
    assert.equal(await panel.locator('iframe').count(), 0);
    assert.equal(await panel.locator('.intro nav').count(), 1);
    await panel.getByRole('heading', { name: '摄像头列表', exact: true }).waitFor();
    await panel.getByText('合成测试摄像头', { exact: true }).waitFor();
    const geometry = await panel.evaluate(element => {
      const stage = element.querySelector('.video-stage').getBoundingClientRect(), column = element.querySelector('.main-column').getBoundingClientRect(), aside = element.querySelector('aside').getBoundingClientRect();
      return { ratio: stage.width / stage.height, aside: aside.width, gap: aside.left - column.right, right: aside.left > column.left, settingsOpen: element.querySelector('.module-settings').open, eventScroll: getComputedStyle(element.querySelector('#event-list')).overflowY, listScroll: getComputedStyle(element.querySelector('#camera-list')).overflowY };
    });
    assert.ok(geometry.right); assert.equal(Math.round(geometry.aside), 312); assert.equal(Math.round(geometry.gap), 18); assert.ok(Math.abs(geometry.ratio - 1.6) < .01); assert.equal(geometry.settingsOpen, false); assert.equal(geometry.eventScroll, 'auto'); assert.equal(geometry.listScroll, 'auto');
    const nested = await panel.evaluate(element => { const list = element.querySelector('#camera-list'), before = element.scrollTop; list.scrollTop = 60; return { listMoved: list.scrollTop > 0, parentStayed: element.scrollTop === before }; });
    assert.equal(nested.listMoved, true); assert.equal(nested.parentStayed, true);
    await panel.evaluate(element => { element.scrollTop = 0; element.querySelector('#camera-list').scrollTop = 0; });
    await page.screenshot({ path: path.join(evidence, 'native-camera-top-light.png') });
    await panel.locator('.module-settings > summary').click();
    await panel.getByText('fidelity · 管理员', { exact: true }).waitFor();
    await panel.getByRole('button', { name: '退出登录', exact: true }).waitFor();
    await panel.getByRole('button', { name: '备注 合成测试摄像头', exact: true }).click();
    await panel.getByRole('textbox', { name: '备注：合成测试摄像头', exact: true }).fill('客厅测试');
    await panel.getByRole('button', { name: '保存备注', exact: true }).click();
    await panel.locator('.device-item strong').filter({ hasText: '客厅测试' }).waitFor();
    await panel.locator('#pairing-options > summary').click();
    await panel.getByRole('textbox', { name: '摄像头配对码', exact: true }).fill('12345678');
    assert.equal(await panel.locator('#code').inputValue(), '12345678');
    await panel.getByLabel('记住设备并自动重连').uncheck();
    await page.screenshot({ path: path.join(evidence, 'native-camera-original-layout.png') });
    const popup = context.waitForEvent('page'); await panel.getByRole('button', { name: '查看证书安装步骤 ↗', exact: true }).click(); const setup = await popup; await setup.waitForLoadState(); assert.equal(setup.url(), origin + '/setup'); await setup.close();
    const openDshSettings = async () => { await frame.getByRole('button', { name: /^(账户菜单|Account menu)$/, exact: true }).click(); await frame.getByRole('menuitem', { name: /^(设置|Settings)$/ }).click(); await frame.getByRole('button', { name: 'General', exact: true }).click(); };
    const panelColor = () => panel.evaluate(element => getComputedStyle(element).backgroundColor);
    const light = await panelColor(); await openDshSettings(); await frame.getByRole('button', { name: 'Dark', exact: true }).click(); await frame.getByRole('button', { name: 'Close', exact: true }).click();
    await panel.evaluate((element, before) => new Promise(resolve => { const check = () => getComputedStyle(element).backgroundColor !== before ? resolve() : requestAnimationFrame(check); check(); }), light);
    await panel.evaluate(element => { element.scrollTop = 0; element.querySelector('#camera-list').scrollTop = 0; element.querySelector('.module-settings').open = false; }); await page.screenshot({ path: path.join(evidence, 'native-camera-top-dark.png') });
    const nativeWidth = await panel.evaluate(element => element.clientWidth);
    const legacy = await context.newPage(); await legacy.setViewportSize({ width: nativeWidth, height: 960 }); await legacy.goto(origin + '/?mode=viewer');
    await legacy.locator('#camera-list .device-item').first().waitFor(); await legacy.waitForFunction(() => getComputedStyle(document.body).opacity === '1'); await legacy.screenshot({ path: path.join(evidence, 'original-camera-reference.png') });
    const referenceGeometry = await legacy.locator('#view-workspace').evaluate(element => ({ aside: element.querySelector('aside').getBoundingClientRect().width, gap: Number.parseFloat(getComputedStyle(element).columnGap), cardPadding: getComputedStyle(element.querySelector('.control-card')).padding, mainPadding: getComputedStyle(element.parentElement).paddingLeft }));
    const nativeGeometry = await panel.evaluate(element => ({ aside: element.querySelector('aside').getBoundingClientRect().width, gap: Number.parseFloat(getComputedStyle(element.querySelector('.workspace')).columnGap), cardPadding: getComputedStyle(element.querySelector('.control-card')).padding, mainPadding: getComputedStyle(element.querySelector('.shell')).paddingLeft }));
    assert.deepEqual(nativeGeometry, referenceGeometry);
    await page.setViewportSize({ width: 650, height: 900 });
    const narrow = await panel.evaluate(element => { const stage = element.querySelector('.video-stage').getBoundingClientRect(), aside = element.querySelector('aside').getBoundingClientRect(), main = element.querySelector('.main-column').getBoundingClientRect(); return { stacked: aside.top > main.top, ratio: stage.width / stage.height, overflow: element.scrollWidth > element.clientWidth }; });
    assert.equal(narrow.stacked, true, JSON.stringify(narrow)); assert.ok(Math.abs(narrow.ratio - 4 / 3) < .01); assert.equal(narrow.overflow, false); await page.screenshot({ path: path.join(evidence, 'native-camera-narrow.png') });
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await server?.close(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
