import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativeCameraHost } from '../../assistant/public/native-camera.js';

test('native camera compute leases stay owned, close on disposal and reject late acquisition', async () => {
  let release, valid = true; const calls = [];
  const desktop = { hasModule: () => true, async invokeModule(_module, action, body) { calls.push({ action, body }); if (action === 'compute-open') return new Promise(resolve => { release = resolve; }); return { status: 'off' }; } };
  const host = createNativeCameraHost({ desktop, check: () => valid });
  const pending = host.request({ action: 'compute-open' });
  assert.equal(typeof release, 'function', 'compute-open must acquire an owned desktop lease');
  valid = false; release({ available: true, leaseId: 'late-lease' });
  await assert.rejects(pending, /过期/); assert.ok(calls.some(call => call.action === 'compute-close' && call.body.leaseId === 'late-lease'));
  host.close();
});

test('native camera fixed desktop controls bound notification content and never accept an arbitrary setup URL', async () => {
  const calls = [];
  const desktop = { hasModule: () => true, async invokeModule(_module, action, body) { calls.push({ action, body }); return {}; }, async openConnectionSettings() { calls.push({ action: 'connection-settings' }); return { ok: true }; }, async notify(body) { calls.push({ action: 'notify', body }); return {}; } };
  const host = createNativeCameraHost({ desktop });
  await host.request({ action: 'connection-settings' });
  await host.request({ action: 'notify', title: '测试人物动态', body: '有人出现' });
  assert.ok(calls.some(call => call.action === 'connection-settings'));
  assert.ok(calls.some(call => call.action === 'notify' && call.body.body === '有人出现'));
  await assert.rejects(host.request({ action: 'notify', title: 'x'.repeat(201), body: 'test' }), /通知/);
  await assert.rejects(host.request({ action: 'compute-frame', leaseId: 'unowned', jpeg: 'AQID' }), /过期/);
  host.close();
});
