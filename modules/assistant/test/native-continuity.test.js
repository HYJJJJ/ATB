import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createNativeHost } from '../server/native/host.js';
import { importAtbModel } from '../server/native/model-import.js';

test('ATB model bootstrap preserves native provider configuration and explicit selections', async () => {
  let writes=0;
  for(const configured of ['provider','selection','available']){
    const ctx={
      sessionController:{resolveAgent:async()=>({agent:{model:{current:()=>configured==='available'?{provider:'native',model:'selected'}:null,recordedSelection:()=>configured==='selection'?{provider:'native',model:'selected'}:null}}}),selectModel:async()=>{writes++;}},
      settingsController:{describe:()=>({namespaces:[{ns:'llm-pi-ai',value:{providers:configured==='provider'?{native:{}}:{}}}]}),update:async()=>{writes++;}},
      credentialsController:{set:async()=>{writes++;}},
      llm:{listModels:async()=>[{id:'selected'}]},
    };
    assert.deepEqual(await importAtbModel(ctx,{sessionId:'session',baseUrl:'https://fixture.invalid/v1',apiKey:'synthetic',model:'legacy'}),{imported:false,reason:'native-configured'});
  }
  assert.equal(writes,0);
});

test('native public conversation excludes thought, tool and internal memory content and cancels selected session', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'atb-native-conversation-'));
  const calls = [];
  const text = value => ({ type: 'text', text: value });
  const records = [
    { type: 'user/message', data: { id: 'internal', source: { kind: 'runtime-context' }, content: [text('private memory')] } },
    { type: 'assistant/message', data: { id: 'internal-answer', content: [text('private reflection')] } },
    { type: 'user/message', data: { id: 'public-question', source: { kind: 'user' }, content: [text('你好')] } },
    { type: 'user/message', data: { id: 'context', source: { kind: 'runtime-context' }, content: [text('private injected context')] } },
    { type: 'assistant/message', data: { id: 'tool-call', content: [{ type: 'thinking', text: 'private thought' }, { type: 'tool-call', name: 'diary_read', arguments: '{}' }] } },
    { type: 'tool/result', data: { content: [text('private diary')] } },
    { type: 'assistant/message', data: { id: 'answer', content: [text('你好呀'), { type: 'thinking', text: 'private thought' }] } },
    { type: 'turn/end', data: { reason: { kind: 'completed' } } },
  ].map((event, seq) => ({ type: 'event', event: { ...event, ...(event.type==='assistant/message'?{data:{message:event.data}}:{}), seq } }));
  let running = true;
  const runtime = new EventEmitter(); runtime.origin = runtime.url = 'http://127.0.0.1:12345';
  runtime.start = runtime.close = async () => {};
  runtime.control = async (method, params) => {
    calls.push({ method, params });
    if (method === 'list') return { items: [] };
    if (method === 'create') return { sessionId: 'selected' };
    if (method === 'events') return { records };
    if (method === 'state') return { running };
    if (method === 'cancel') { running = false; return { accepted: true }; }
    if (method === 'wait') return { reason: 'idle' };
    throw Error('unexpected ' + method);
  };
  const host = createNativeHost({ directory, getSettings: () => ({}), registry: async () => ({ definitions: [] }), runtimeFactory: () => runtime });
  try {
    const result = await host.conversation('owner');
    assert.equal(result.sessionId, 'selected');
    assert.deepEqual(result.messages.map(({ role, content }) => ({ role, content })), [{ role: 'user', content: '你好' }, { role: 'assistant', content: '你好呀' }]);
    assert.ok(!JSON.stringify(result).includes('private'));
    assert.deepEqual(calls.find(call => call.method === 'events').params.address, { kind: 'session', sessionId: 'selected' });
    assert.deepEqual(await host.cancel('owner'), { sessionId: 'selected', cancelled: true });
    assert.equal(calls.find(call => call.method === 'cancel').params.sessionId, 'selected');
    assert.equal((await host.cancel('owner')).cancelled, false);
  } finally { await host.close(); await rm(directory, { recursive: true, force: true }); }
});
