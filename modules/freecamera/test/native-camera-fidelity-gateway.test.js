import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { startServers } from '../../../server/index.js';

test('camera setup and compute provider use only the owned service and fixed signaling commands', { timeout: 30000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'atb-camera-fixed-bridge-'));
  let server, gateway;
  try {
    server = await startServers({ lanIp: '127.0.0.1', httpsPort: 0, httpPort: 0, relayPort: 0, detector: null, publicOrigin: null, dataDir: path.join(directory, 'data'), certDir: path.join(directory, 'certs') });
    await server.accounts.setup('fixture', 'isolated-camera-fixture');
    const origin = `https://127.0.0.1:${server.secure.address().port}`, ca = await readFile(path.join(directory, 'certs/ca.crt'), 'utf8');
    const source = new URL('../desktop/native-camera.cjs', import.meta.url), require = createRequire(source), module = { exports: {} }, opened = [];
    vm.runInNewContext(await readFile(source, 'utf8'), { require: name => name === 'electron' ? { shell: { async openExternal(url) { opened.push(url); } } } : require(name), module, Buffer, URL, setInterval, clearInterval });
    let cookie;
    const cookies = { async get() { return cookie ? [cookie] : []; }, async set(value) { cookie = value; } };
    gateway = module.exports.createNativeCameraGateway({ services: () => ({ camera: { origin, ca } }), session: () => ({ cookies }), valid: owner => owner === 71 });
    await gateway.request(71, { action: 'request', path: '/api/auth/login', body: { username: 'fixture', password: 'isolated-camera-fixture' } });
    const qr = await gateway.request(71, { action: 'setup-qr', url: 'https://example.invalid/private' });
    assert.ok(qr.data.startsWith('data:image/svg+xml;base64,'));
    assert.match(Buffer.from(qr.data.split(',')[1], 'base64').toString(), /<svg/);
    await gateway.request(71, { action: 'setup-open', url: 'https://example.invalid/private' });
    assert.deepEqual(opened, [origin + '/setup']);
    const provider = await gateway.request(71, { action: 'open', slot: 'provider' });
    let ready = false;
    for (let index = 0; index < 60; index++) { const messages = await gateway.request(71, { action: 'poll', id: provider.id, after: 0 }); if (messages.events.some(event => event.message?.type === 'detection-provider-ready')) { ready = true; break; } await new Promise(resolve => setTimeout(resolve, 20)); }
    assert.equal(ready, true);
    await assert.rejects(gateway.request(71, { action: 'send', id: provider.id, message: { type: 'create' } }), /允许/);
    await assert.rejects(gateway.request(72, { action: 'send', id: provider.id, message: { type: 'detection-response', id: 'foreign' } }), /过期/);
    await gateway.suspend(71);
    await assert.rejects(gateway.request(71, { action: 'poll', id: provider.id }), /过期/);
    assert.equal(gateway.size, 0);
  } finally { await gateway?.close(); await server?.close(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
