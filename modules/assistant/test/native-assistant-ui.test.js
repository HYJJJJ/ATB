import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

async function load() {
  const source = await readFile(new URL('../server/native/assistant-ui/client.js', import.meta.url), 'utf8');
  let result;
  const React = { createElement: (type, props, ...children) => ({ type, props: props || {}, children }), Fragment: 'fragment',
    useState: value => [typeof value === 'function' ? value() : value, () => {}], useRef: value => ({ current: value }), useEffect() {}, useMemo: fn => fn() };
  const settings = Object.fromEntries(['Persona', 'Memory', 'Voice', 'Presence', 'Model', 'Capabilities', 'Platform'].map(name => [name + 'Page', name + 'Page']));
  runInNewContext(source, { window: { __ModuleLoader__: { load(module) { result = module.factory(name => name === 'react' ? React : name === '@atb/dsh-settings-ui' ? { createSettings: () => settings } : { Button: 'button' }); } } }, setTimeout, clearTimeout, setInterval, clearInterval, URL, console, document: { createElement: () => ({ remove() {} }), head: { appendChild() {} } } });
  return { source, ...result };
}
const flatten = tree => !tree || typeof tree !== 'object' ? [] : [tree, ...tree.children.flat(Infinity).flatMap(flatten)];
const tick = () => new Promise(resolve => setImmediate(resolve));

test('native assistant microphone readiness follows DSH speech rather than missing Python ASR',async t=>{
 const {createAssistantState}=await load();let latest;
 const controller=createAssistantState({pollMs:0,subscribe:()=>()=>{},onChange:state=>{latest=state;},api:async path=>{
  if(path.endsWith('/settings'))return {nativeEnabled:true};
  if(path.endsWith('/voice/status'))return {available:false,synthesisAvailable:true,settings:{provider:'chattts'}};
  if(path.endsWith('/speech/status'))return {selection:{providerId:'sensevoice-local'},providers:[{id:'sensevoice-local'}]};
  return {};
 }});
 t.after(()=>controller.dispose());await controller.start();await tick();await tick();assert.equal(latest.ready,true);
});

test('assistant keeps original orb, read-only expandable journal, lower documents and fixed module bar', async () => {
  const { AssistantPanel, source } = await load();
  const tree = AssistantPanel({ api: async () => ({}), subscribe: () => () => {}, page: 'assistant', onNavigate() {}, expand() {} });
  const rows = flatten(tree), byId = id => rows.find(row => row.props.id === id);
  assert.ok(byId('voice-orb'));
  assert.equal(byId('voice-orb').props['aria-pressed'], false);
  assert.ok(byId('conversation-stage'));
  assert.equal(byId('toggle-transcript').props['aria-expanded'], false);
  assert.ok(byId('transcript').props.hidden);
  assert.ok(rows.some(row => row.type === 'MemoryPage'));
  assert.ok(rows.some(row => row.type === 'PersonaPage'));
  assert.equal(rows.some(row => row.type === 'textarea' || row.type === 'iframe'), false);
  assert.equal(tree.children[0].props.className, 'module-bar');
  assert.equal(tree.children[1].type, 'main');
  assert.ok(!/innerHTML|dangerouslySetInnerHTML|DOMParser|fetch\([^)]*assistant\.(?:css|js|html)/.test(source));
});

test('balance thresholds and model text filtering retain original semantics', async () => {
  const { balanceView, cleanAssistantText, modelLabel } = await load();
  const balance = amount => balanceView({ kind: 'balance', amounts: [{ currency: 'CNY', amount }] });
  assert.equal(balance('4.99').level, 'low');
  assert.equal(balance('5').level, 'medium');
  assert.equal(balance('15').level, 'medium');
  assert.equal(balance('15.01').level, 'high');
  assert.equal(balanceView({ kind: 'local' }).level, 'free');
  assert.equal(balanceView({ kind: 'balance', amounts: [{ currency: 'USD', amount: '1' }] }).level, 'unknown');
  assert.equal(cleanAssistantText('正文<｜DSML｜function_calls><｜DSML｜invoke name="web_search">secret</｜DSML｜invoke></｜DSML｜function_calls>结束'), '正文结束');
  assert.equal(cleanAssistantText('正文<|DSML|invoke name="web_search">hidden'), '正文');
  assert.equal(cleanAssistantText('1 < 2'), '1 < 2');
  assert.equal(modelLabel('{"provider":"atb","model":"configured-model"}'), '当前 ATB 对话模型');
  assert.equal(modelLabel('{"provider":"custom","model":"named-model"}'), 'named-model');
  assert.equal(modelLabel('plain-model'), 'plain-model');
});

test('selection, stop and disposal isolate late history, voice and errors', async () => {
  const { createAssistantState } = await load();
  let listener, deferred, requests = 0, latest;
  const api = async (path, body) => {
    if (path.endsWith('/conversation') && !body) {
      requests++;
      if (requests === 1) return new Promise(resolve => { deferred = resolve; });
      return { sessionId: 'new', messages: [{ id: 'new', role: 'assistant', content: '新会话', status: 'complete' }], running: false };
    }
    if (path.endsWith('/voice/status')) return { available: true, settings: { provider: 'chattts' } };
    if (path.endsWith('/settings')) return { name: '小鲸鱼' };
    return {};
  };
  const state = createAssistantState({ api, subscribe: fn => { listener = fn; return () => { listener = null; }; }, onChange: value => { latest = value; }, pollMs: 0 });
  state.start(); await tick();
  listener({ type: 'selection', sessionId: 'new' });
  await tick();
  deferred({ sessionId: 'old', messages: [{ content: '旧会话' }], running: true });
  await tick();
  assert.equal(latest.conversation.sessionId, 'new');
  assert.equal(latest.conversation.messages[0].content, '新会话');
  await state.stop();
  listener({ type: 'voice-state', value: { active: true, phase: 'speaking' } });
  assert.equal(latest.voice.active, false);
  await state.toggleVoice();
  listener({ type: 'voice-state', value: { active: true, phase: 'listening' } });
  assert.equal(latest.voice.phase, 'listening');
  const before = latest; state.dispose();
  assert.equal(listener, null);
  await state.refresh();
  assert.equal(latest, before);
});

test('journal clearing and speech use the shared native conversation and filtered text', async () => {
  const { createAssistantState } = await load();
  const calls = []; let latest;
  const api = async (path, body) => { calls.push({ path, body }); return path.endsWith('/conversation') ? { messages: [], running: false } : {}; };
  const state = createAssistantState({ api, subscribe: () => () => {}, onChange: value => { latest = value; }, pollMs: 0 });
  state.start(); await tick();
  await state.speak('你好<|DSML|invoke name="web_search">private</|DSML|invoke>。');
  assert.equal(calls.find(row => row.path.endsWith('/speak')).body.text, '你好。');
  await state.clear();
  assert.ok(calls.some(row => row.path.endsWith('/conversation') && row.body?.action === 'clear'));
  assert.equal(latest.conversation.messages.length, 0);
  state.dispose();
});

test('a pending clear cannot erase the newly selected conversation', async () => {
  const { createAssistantState } = await load();
  let listener, releaseStop, latest, clearCalls = 0;
  const api = async (path, body) => {
    if (path.endsWith('/chat-stop')) return new Promise(resolve => { releaseStop = resolve; });
    if (path.endsWith('/conversation') && body) { clearCalls++; return {}; }
    if (path.endsWith('/conversation')) return { sessionId: 'new', messages: [{ id: 'n', role: 'user', content: '新记录' }] };
    return {};
  };
  const state = createAssistantState({ api, subscribe: fn => { listener = fn; return () => {}; }, onChange: value => { latest = value; }, pollMs: 0 });
  state.start(); await tick();
  const clearing = state.clear();
  listener({ type: 'selection', sessionId: 'new' });
  await tick(); releaseStop({}); await clearing;
  assert.equal(clearCalls, 0, 'old clear must not send destructive work to the new selection');
  assert.equal(latest.conversation.messages[0].content, '新记录');
  state.dispose();
});
