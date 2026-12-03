import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startServers } from '../../../server/index.js';
const require = createRequire(import.meta.url);

test('native camera gateway keeps the selected service cookie and refuses arbitrary requests or camera creation', { timeout: 30000 }, async () => {
  const { createNativeCameraGateway } = require('../desktop/native-camera.cjs');
  const dir = await mkdtemp(path.join(tmpdir(), 'atb-native-camera-'));
  let server, gateway;
  try {
    server = await startServers({ lanIp: '127.0.0.1', httpsPort: 0, httpPort: 0, relayPort: 0, publicOrigin: null, dataDir: path.join(dir, 'data'), certDir: path.join(dir, 'certs') });
    await server.accounts.setup('camera-test', 'isolated-fixture');
    const origin = `https://127.0.0.1:${server.secure.address().port}`, ca = await readFile(path.join(dir, 'certs', 'ca.crt'), 'utf8');
    let cookie;
    const cookies = { async get() { return cookie ? [cookie] : []; }, async set(value) { cookie = value.expirationDate === 0 ? undefined : value; } };
    let service = { origin, ca, remote: true };
    gateway = createNativeCameraGateway({ services: () => ({ camera: service }), session: () => ({ cookies }), valid: owner => owner === 7 });
    const first = await gateway.request(7, { action: 'request', path: '/api/auth/session' });
    assert.equal(first.user, null);
    await assert.rejects(gateway.request(7, { action: 'request', path: 'https://example.com/api/auth/login', body: {} }), /允许|无效/);
    await gateway.request(7, { action: 'request', path: '/api/auth/login', body: { username: 'camera-test', password: 'isolated-fixture' } });
    assert.ok(cookie?.value);
    assert.equal((await gateway.request(7, { action: 'request', path: '/api/auth/session' })).user.username, 'camera-test');
    const catalog = await gateway.request(7, { action: 'open', slot: 'catalog' });
    let events;
    for (let n = 0; n < 80; n++) {
      events = await gateway.request(7, { action: 'poll', id: catalog.id, after: 0 });
      if (events.events.some(event => event.message?.type === 'devices')) break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.ok(events.events.some(event => event.message?.type === 'devices'));
    await assert.rejects(gateway.request(7, { action: 'send', id: catalog.id, message: { type: 'create' } }), /允许|无效/);
    await assert.rejects(gateway.request(8, { action: 'poll', id: catalog.id }), /无效|过期/);
    await gateway.suspend(7);
    await assert.rejects(gateway.request(7, { action: 'poll', id: catalog.id }), /过期/);
    assert.equal(gateway.size, 0);
    const replacement = await gateway.request(7, { action: 'open', slot: 'catalog' });
    service = { ...service, origin: 'https://127.0.0.1:1' };
    await assert.rejects(gateway.request(7, { action: 'poll', id: replacement.id }), /过期/);
    assert.equal(gateway.size, 0, 'changing the selected service invalidates and releases the old socket');
  } finally { await gateway?.close(); await server?.close(); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
