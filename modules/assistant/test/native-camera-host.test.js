import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativeCameraHost } from '../public/native-camera.js';

test('trusted camera host bounds media chunks and exposes no saved filesystem path', async () => {
  const calls = [];
  const desktop = { hasModule: () => true, async invokeModule(_module, channel, body) { calls.push({ channel, body }); if (channel === 'native-camera') return { origin: 'https://127.0.0.1:8443' }; if (channel === 'recording-begin') return { id: 'fixture-recording' }; return { path: 'private-fixture-path', canceled: false }; } };
  const host = createNativeCameraHost({ desktop });
  assert.equal((await host.request({ action: 'state' })).desktopMedia, true);
  const { id } = await host.request({ action: 'snapshot-begin' });
  const data = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  await host.request({ action: 'snapshot-write', id, data: data.toString('base64') });
  await assert.rejects(host.request({ action: 'snapshot-write', id, data: Buffer.alloc(32769).toString('base64') }), /过大|无效/);
  assert.deepEqual(await host.request({ action: 'snapshot-end', id }), { canceled: false });
  assert.deepEqual(Buffer.from(calls.find(call => call.channel === 'snapshot').body.data), data);
  await assert.rejects(host.request({ action: 'snapshot-end', id }), /过期/);
  const recording = await host.request({ action: 'recording-begin', mimeType: 'video/webm' });
  await host.request({ action: 'recording-write', id: recording.id, data: 'AQID' });
  assert.deepEqual(await host.request({ action: 'recording-end', id: recording.id }), { ok: true });
  assert.deepEqual([...calls.find(call => call.channel === 'recording-write').body.data], [1, 2, 3]);
  host.close();
  assert.ok(calls.some(call => call.channel === 'native-camera' && call.body.action === 'close'));
  await assert.rejects(host.request({ action: 'state' }), /过期/);
});

test('camera host rejects late responses and closes a recording accepted after its identity has expired', async () => {
  let release, current = true;
  const closed = [];
  const desktop = { hasModule: () => true, async invokeModule(_module, channel, body) {
    if (channel === 'recording-begin') return new Promise(resolve => { release = resolve; });
    if (channel === 'recording-end') { closed.push(body.id); return {}; }
    return {};
  } };
  const host = createNativeCameraHost({ desktop, check: () => current });
  const pending = host.request({ action: 'recording-begin', mimeType: 'video/webm' });
  current = false; release({ id: 'late-recording' });
  await assert.rejects(pending, /过期/);
  assert.deepEqual(closed, ['late-recording']);
  host.close();
});
