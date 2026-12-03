import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

async function fixture(api = async () => ({})) {
  const timers = new Map(); let next = 0, exports;
  const context = { window: { __ModuleLoader__: { load({ factory }) { exports = factory(() => ({})); } } }, MediaStream: class { getTracks() { return []; } }, setTimeout(fn, delay) { const id = ++next; timers.set(id, { fn, delay }); return id; }, clearTimeout(id) { timers.delete(id); }, setInterval(fn, delay) { const id = ++next; timers.set(id, { fn, delay }); return id; }, clearInterval(id) { timers.delete(id); } };
  vm.runInNewContext(await readFile(new URL('../../assistant/server/native/camera-ui/client.js', import.meta.url), 'utf8'), context);
  const calls = [], updates = [];
  const session = new exports.CameraSession({ api: async (_path, body) => { calls.push(body); return api(body); }, update: patch => updates.push(patch), media() {} });
  return { session, calls, updates, timers };
}

test('late viewer acquisition is closed after a deliberate disconnect', async () => {
  let resolveOpen;
  const { session, calls } = await fixture(body => body.action === 'open' ? new Promise(resolve => { resolveOpen = resolve; }) : Promise.resolve({}));
  const pending = session.open('viewer', { deviceId: 'fixture-device' });
  while (!resolveOpen) await Promise.resolve();
  await session.disconnect(); resolveOpen({ id: 'late-viewer' }); await pending;
  assert.equal(session.slots.has('viewer'), false);
  assert.ok(calls.some(body => body.action === 'close' && body.id === 'late-viewer'));
  session.close();
});

test('login loss releases provider lease and cancels catalog retries', async () => {
  const { session, calls, timers } = await fixture();
  session.computeLease = 'owned-lease'; session.slots.set('provider', { id: 'provider' });
  session.slots.set('catalog', { id: 'catalog' });
  session.retryTimers = new Set([37]); timers.set(37, { fn() {}, delay: 1500 });
  await session.handle('catalog', { type: 'error', code: 'login-required' });
  assert.equal(session.slots.size, 0);
  assert.equal(session.computeLease, null);
  assert.equal(timers.has(37), false);
  assert.ok(calls.some(body => body.action === 'compute-close' && body.leaseId === 'owned-lease'));
  session.close();
});

test('provider ignores unknown commands and reports a failed owned detector', async () => {
  const { session, calls, timers } = await fixture(async body => {
    if (body.action === 'compute-open') return { available: true, leaseId: 'owned-lease' };
    if (body.action === 'open') return { id: 'provider' };
    if (body.action === 'poll') return { cursor: 0, events: [] };
    if (body.action === 'compute-heartbeat') return { status: 'error' };
    return {};
  });
  session.desktopMedia = true; session.config = { acceptsComputeProvider: true };
  await session.startProvider();
  await session.handle('provider', { type: 'detection-command', action: 'unknown', id: 'ignored' });
  assert.equal(calls.some(body => body.action === 'compute-configure'), false);
  await session.handle('provider', { type: 'detection-command', action: 'enable', id: 'control' });
  await [...timers.values()].find(timer => timer.delay === 3000).fn();
  assert.ok(calls.some(body => body.action === 'send' && body.message?.type === 'detection-provider-fault' && body.message.controlId === 'control'));
  session.close();
});

test('failed provider signaling releases its compute lease and retries without interrupting viewing', async () => {
  const { session, calls, timers } = await fixture(async body => {
    if (body.action === 'compute-open') return { available: true, leaseId: 'owned-lease' };
    if (body.action === 'open') throw Error('fixture signaling failed');
    return {};
  });
  session.desktopMedia = true; session.config = { acceptsComputeProvider: true };
  await session.startProvider().catch(() => {});
  assert.equal(session.computeLease, null);
  assert.ok(calls.some(body => body.action === 'compute-close' && body.leaseId === 'owned-lease'));
  assert.ok([...timers.values()].some(timer => timer.delay === 1500));
  session.close();
});

test('temporary compute acquisition failure schedules another attempt', async () => {
  const { session, timers } = await fixture(async body => { if (body.action === 'compute-open') throw Error('fixture compute unavailable'); return {}; });
  session.desktopMedia = true; session.config = { acceptsComputeProvider: true };
  await session.startProvider().catch(() => {});
  assert.ok([...timers.values()].some(timer => timer.delay === 5000));
  session.close();
});
