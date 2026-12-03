import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

test('ATB workspace renders inside the DSH React tree without an old document frame', async () => {
  const source = await readFile(new URL('../server/native/ui/client.js', import.meta.url), 'utf8');
  const registrations = [], listeners = new Map(); let plugin;
  const React = {
    createElement(type, props, ...children) { return { type, props: props || {}, children }; },
    useState(value) { return [typeof value === 'function' ? value() : value, () => {}]; },
    useRef(value) { return { current: value }; }, useEffect() {}, useId() { return 'fixture'; },
    useSyncExternalStore(_subscribe, snapshot) { return snapshot(); }, Fragment: 'fragment',
  };
  const node = { getPropertyValue() { return '#fff'; } };
  const document = { querySelectorAll:()=>[], body: { hasAttribute() { return false; } }, head: { appendChild() {} }, documentElement: { hasAttribute() { return false; } }, createElement() { return { dataset: {}, remove() {} }; } };
  const window = { parent: { postMessage() {} }, addEventListener(name, fn) { listeners.set(name, fn); }, removeEventListener() {}, __ModuleLoader__: { load(value) { plugin = value.factory(name => name === 'react' ? React : name === '@deepseek-ai/dsh-client-ui-primitives' ? { Button: 'button', Switch: 'switch' } : name==='@atb/dsh-settings-ui'?{createSettings:()=>({PlatformPage:'platform-page'})}:name==='@atb/dsh-assistant-ui'?{AssistantPanel:'assistant-panel'}:{ NativeCameraPanel: 'camera-panel' }); } } };
  runInNewContext(source, { window, document, location: { origin: 'https://127.0.0.1:3333' }, getComputedStyle: () => node, MutationObserver: class { observe() {} disconnect() {} }, fetch: async () => ({ ok: true, json: async () => ({ surfaceOrigin: 'https://127.0.0.1:4444' }) }), URL, setTimeout, clearTimeout, console });
  await plugin.apply({ slots: { inject(_name, fn) { fn(); }, register(meta, Component) { registrations.push({ meta, Component }); }, entries() { return []; } }, sessions: { list: { getSnapshot: () => ({ byId: {} }), subscribe: () => () => {} } }, on() {}, layout: {}, uiWorkspace: {} });
  const Panel = registrations.find(item => item.meta.name === 'main').Component;
  const tree = Panel();
  const types = []; function visit(element) { if (!element || typeof element !== 'object') return; types.push(element.type); for (const child of element.children || []) for (const item of Array.isArray(child) ? child : [child]) visit(item); }
  visit(tree);
  assert.ok(!types.includes('iframe'), 'ATB must be React content in DSH, never an embedded legacy document');
  assert.ok(types.includes('nav'), 'native workspace owns its breadcrumb');
  const serialized = JSON.stringify(tree);
  assert.ok(serialized.includes('工作区'));
  assert.ok(serialized.includes('"disabled":true'), 'home breadcrumb cannot navigate while already home');
});
