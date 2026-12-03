import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { chromium } from 'playwright';
import { startServers } from '../../../server/index.js';
import { SESSION_COOKIE } from '../../../server/accounts.js';
const require = createRequire(import.meta.url);

test('native DSH camera renders actual WebRTC video, snapshot, recording and talkback through its authenticated gateway', { timeout: 90000 }, async () => {
  const { createNativeCameraGateway } = require('../desktop/native-camera.cjs');
  const directory = await mkdtemp(path.join(tmpdir(), 'atb-camera-viewer-'));
  let server, gateway, browser, desktopModule;
  const errors = [];
  try {
    const listener = net.createServer(); await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve)); const httpsPort = listener.address().port; await new Promise(resolve => listener.close(resolve));
    server = await startServers({ lanIp: '127.0.0.1', httpsPort, httpPort: 0, relayPort: 0, publicOrigin: null, dataDir: path.join(directory, 'data'), certDir: path.join(directory, 'certs'), nativeAssistant: { enabled: true, modelSource: 'dsh' } });
    await server.accounts.setup('camera-viewer', 'isolated-camera-fixture');
    const session = await server.accounts.login('camera-viewer', 'isolated-camera-fixture');
    const origin = `https://127.0.0.1:${server.secure.address().port}`, ca = await readFile(path.join(directory, 'certs', 'ca.crt'), 'utf8');
    gateway = createNativeCameraGateway({ services: () => ({ camera: { origin, ca } }), session: () => ({ cookies: { get: async () => [{ name: SESSION_COOKIE, value: session.token }] } }), valid: owner => owner === 7 });
    browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--ignore-certificate-errors'] });
    const context = await browser.newContext({ ignoreHTTPSErrors: true, permissions: ['camera', 'microphone'] });
    await context.addCookies([{ name: SESSION_COOKIE, value: session.token, domain: '127.0.0.1', path: '/', secure: true, httpOnly: true, sameSite: 'Strict' }]);
    const camera = await context.newPage(), viewer = await context.newPage();
    camera.on('pageerror', error => errors.push(error.message)); viewer.on('pageerror', error => errors.push(error.message));
    await camera.goto(origin + '/api/config');
    await camera.setContent('<!doctype html><video autoplay muted playsinline></video>');
    await camera.evaluate(async () => {
      const { CameraPeers } = await import('/camera-peer.js');
      window.stream = await navigator.mediaDevices.getUserMedia({ video: { width: 320, height: 240 }, audio: true });
      window.ws = new WebSocket(location.origin.replace(/^https:/, 'wss:') + '/signal');
      window.peers = new CameraPeers({ send: message => ws.send(JSON.stringify(message)), diagnostic() {}, state() {} });
      ws.onmessage = event => { const message = JSON.parse(event.data);
        if (message.type === 'created') window.deviceId = message.deviceId;
        if (message.type === 'peer-ready') void peers.offer(message.peerId, stream);
        if (message.type === 'answer') void peers.answer(message.peerId, message.sdp);
        if (message.type === 'candidate') void peers.candidate(message.peerId, message.candidate);
        if (message.type === 'peer-left') peers.close(message.peerId);
      };
      await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
      ws.send(JSON.stringify({ type: 'create', name: 'Synthetic camera', microphone: true }));
    });
    await camera.waitForFunction(() => !!window.deviceId);
    const deviceId = await camera.evaluate(() => window.deviceId);
    await viewer.exposeFunction('cameraRequest', body => gateway.request(7, body));
    await viewer.goto(origin + '/api/config');
    await viewer.setContent('<!doctype html><video autoplay muted playsinline></video>');
    await viewer.evaluate(() => { window.__ModuleLoader__ = { load(value) { window.cameraModule = value.factory(name => name === 'react' ? { createElement() {} } : {}); } }; });
    await viewer.route('**/native-camera-fixture.js', route => route.fulfill({ contentType: 'text/javascript', path: path.resolve('modules/assistant/server/native/camera-ui/client.js') }));
    await viewer.addScriptTag({ url: origin + '/native-camera-fixture.js' });
    await viewer.evaluate(async () => {
      window.cameraState = {};
      window.controller = new cameraModule.CameraSession({ api: (_path, body) => window.cameraRequest(body), update: value => Object.assign(cameraState, value), media: stream => { document.querySelector('video').srcObject = stream; } });
      await controller.init();
    });
    await viewer.waitForFunction(id => window.cameraState.devices?.some(device => device.deviceId === id), deviceId);
    await viewer.evaluate(id => controller.connect({ deviceId: id }), deviceId);
    try { await viewer.waitForFunction(() => document.querySelector('video').videoWidth === 320 && controller.pc?.connectionState === 'connected', null, { timeout: 10000 }); }
    catch (error) { console.log(await viewer.evaluate(() => ({ state: cameraState, pc: controller.pc?.connectionState, width: document.querySelector('video').videoWidth }))); throw error; }
    assert.equal(await viewer.evaluate(() => cameraState.playing), true);
    assert.equal(await viewer.evaluate(() => document.querySelectorAll('iframe').length), 0);
    await viewer.evaluate(() => controller.startTalk());
    await viewer.waitForFunction(() => cameraState.talking === true);
    assert.equal(await viewer.evaluate(() => controller.audioSender.track?.readyState), 'live');
    await viewer.evaluate(() => controller.stopTalk());
    assert.equal(await viewer.evaluate(() => controller.audioSender.track), null);
    await viewer.evaluate(() => controller.disconnect());
    assert.equal(await viewer.evaluate(() => document.querySelector('video').srcObject), null);
    await viewer.evaluate(id => controller.connect({ deviceId: id }), deviceId);
    await viewer.waitForFunction(() => document.querySelector('video').videoWidth === 320 && controller.pc?.connectionState === 'connected');
    await viewer.evaluate(() => controller.close());
    for (let index = 0; gateway.size && index < 50; index++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(gateway.size, 0);
    // Also mount the exported React component in the actual DSH right pane,
    // exercising its broker and trusted-shell media chunks, not only the peer.
    const { createDesktopModule } = require('../desktop/index.cjs');
    const mediaFiles = [];
    desktopModule = createDesktopModule({ app: { getPath: () => directory }, window: () => ({ isDestroyed: () => false, webContents: { id: 7, session: { cookies: { get: async () => [{ name: SESSION_COOKIE, value: session.token }] } } } }), services: () => ({ camera: { origin, ca } }), chooseFile: async (_owner, options) => { mediaFiles.push(options.defaultPath); return { filePath: options.defaultPath, canceled: false }; } });
    const nativePage = await context.newPage(); nativePage.on('pageerror', error => errors.push(error.message));
    await nativePage.exposeFunction('isolatedCameraDesktop', (channel, body) => {
      if (body.data) body.data = Uint8Array.from(Object.values(body.data));
      return desktopModule.handlers[channel](7, body);
    });
    await nativePage.addInitScript(() => {
      if (!location.pathname.endsWith('/modules/assistant/native.html')) return;
      window.atbDesktop = { hasModule: name => name === 'freecamera', invokeModule: (_module, channel, body) => window.isolatedCameraDesktop(channel, body) };
    });
    await nativePage.goto(origin + '/modules/assistant/native.html');
    const frame = nativePage.frameLocator('#native-frame');
    await frame.getByRole('button', { name: /^(继续|Continue)$/ }).click({ timeout: 55000 });
    await frame.getByRole('button', { name: 'Add API Key', exact: true }).waitFor();
    await frame.getByRole('dialog').getByRole('button', { name: /^(关闭|Close)$/ }).click();
    await frame.getByText('ATB', { exact: true }).click();
    await frame.getByRole('button', { name: /^(选择)?(摄像头|FreeCamera)$/, exact: true }).click();
    await frame.getByRole('button', { name: /^进入模块(?: ↗)?$/, exact: true }).click();
    await frame.locator('[data-native-camera]').waitFor();
    await frame.getByRole('button', { name: '查看画面', exact: true }).click();
    await frame.locator('[data-native-camera] video').evaluate(video => new Promise((resolve, reject) => { const timer = setTimeout(() => reject(Error('native React video timeout')), 12000); const check = () => { if (video.videoWidth === 320) { clearTimeout(timer); resolve(); } else setTimeout(check, 30); }; check(); }));
    assert.equal(await frame.locator('iframe').count(), 0, 'no legacy document is mounted inside DSH');
    const evidence = path.resolve('test-results/dsh-native/camera'); await mkdir(evidence, { recursive: true });
    await nativePage.screenshot({ path: path.join(evidence, 'native-camera-light.png') });
    await frame.getByRole('button', { name: '截图', exact: true }).click();
    for (let index = 0; index < 100; index++) { try { if (mediaFiles[0] && (await readFile(mediaFiles[0])).length > 8) break; } catch {} await new Promise(resolve => setTimeout(resolve, 20)); }
    assert.equal((await readFile(mediaFiles[0])).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    await frame.getByRole('button', { name: '录像', exact: true }).click();
    await frame.getByRole('button', { name: '停止录像', exact: true }).waitFor();
    await new Promise(resolve => setTimeout(resolve, 1200));
    await frame.getByRole('button', { name: '停止录像', exact: true }).click();
    await frame.getByRole('button', { name: '录像', exact: true }).waitFor();
    for (let index = 0; index < 100; index++) { try { if ((await readFile(mediaFiles[1])).length > 500) break; } catch {} await new Promise(resolve => setTimeout(resolve, 20)); }
    assert.ok((await readFile(mediaFiles[1])).length > 500);
    await frame.getByRole('button', { name: '对讲', exact: true }).click();
    await frame.getByRole('button', { name: '结束对讲', exact: true }).waitFor();
    await frame.getByRole('button', { name: '结束对讲', exact: true }).click();
    await frame.getByRole('button', { name: '对讲', exact: true }).waitFor();
    await frame.getByRole('button', { name: '工作区', exact: true }).click();
    await frame.locator('[data-native-camera]').waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
    await camera.evaluate(() => { ws.close(); peers.closeAll(); stream.getTracks().forEach(track => track.stop()); });
  } finally { await browser?.close(); await desktopModule?.close(); await gateway?.close(); await server?.close(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
