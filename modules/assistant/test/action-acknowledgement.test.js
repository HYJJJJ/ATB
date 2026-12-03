import test from 'node:test';
import assert from 'node:assert/strict';
import { ActionAcknowledgements } from '../server/native/action-acknowledgement.js';

test('action waits for its account playback acknowledgement and consumes it once', async () => {
  const gates = new ActionAcknowledgements(); let frame, executed = false;
  const pending = gates.wait('alice', { signal: new AbortController().signal, announce: event => { frame = event; } }).then(() => { executed = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(executed, false);
  assert.equal(gates.acknowledge('bob', frame.token), false);
  assert.equal(gates.acknowledge('alice', 'unknown'), false);
  assert.equal(executed, false);
  assert.equal(gates.acknowledge('alice', frame.token), true);
  await pending; assert.equal(executed, true);
  assert.equal(gates.acknowledge('alice', frame.token), false);
});

test('stopping or timing out removes playback gate without running the action', async () => {
  for (const timeout of [false, true]) {
    const gates = new ActionAcknowledgements(), controller = new AbortController(); let frame;
    const pending = gates.wait('alice', { signal: controller.signal, timeoutMs: timeout ? 10 : 1000, announce: event => { frame = event; } });
    if (!timeout) controller.abort();
    await assert.rejects(pending);
    assert.equal(gates.acknowledge('alice', frame.token), false);
  }
});

test('a blocked announcement still times out and a failed announcement cannot leave a usable receipt',async()=>{
  for(const blocked of [true,false]){
    const gates=new ActionAcknowledgements();let frame;
    await assert.rejects(gates.wait('alice',{signal:new AbortController().signal,timeoutMs:10,announce:event=>{frame=event;return blocked?new Promise(()=>{}):Promise.reject(Error('disconnected'));}}));
    assert.equal(gates.acknowledge('alice',frame.token),false);
  }
});
