import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';
import { EventEmitter } from 'node:events';
const require = createRequire(import.meta.url);
const fs = require('node:fs'); const childProcess = require('node:child_process');
const { createDesktopModule, validateRemoteId, clientCandidates } = require('../desktop/index.cjs');
const { parseLocalConfiguration } = require('../desktop/local-configuration.cjs');
const noRunningWindow = async () => false;

function launcherFixture(t, { serviceResult = { state: 'running', changed: false }, serviceError, deferred = false } = {}) {
  const expectedPath = clientCandidates(process.env)[0], calls = [];
  let finishService;
  t.mock.method(fs, 'existsSync', file => file === expectedPath);
  t.mock.method(childProcess, 'execFile', (file, args, options, callback) => {
    calls.push({ file, args, options });
    const child = new EventEmitter(); child.unref = () => {};
    if (file.toLowerCase().endsWith('powershell.exe')) {
      finishService = () => callback(serviceError, JSON.stringify(serviceResult), '');
      if (!deferred) queueMicrotask(finishService);
    } else queueMicrotask(() => child.emit('spawn'));
    return child;
  });
  return { expectedPath, calls, finish: () => finishService() };
}

test('connection IDs allow only numeric official client IDs and reject command injection', () => {
  assert.equal(validateRemoteId('123 456 789'), '123456789');
  for (const value of ['', '--password', '123;calc', '123\n456', '123&calc', 'rustdesk://123', {}, '1'.repeat(21)]) assert.throws(() => validateRemoteId(value));
});

test('discovery only builds fixed local installation paths', () => {
  assert.deepEqual(clientCandidates({ ProgramFiles: 'C:\\Apps', 'ProgramFiles(x86)': 'C:\\Apps86', LOCALAPPDATA: 'C:\\User\\Local' }), [
    'C:\\Apps\\RustDesk\\rustdesk.exe', 'C:\\Apps86\\RustDesk\\rustdesk.exe', 'C:\\User\\Local\\Programs\\RustDesk\\rustdesk.exe', 'C:\\User\\Local\\RustDesk\\rustdesk.exe'
  ]);
});

test('local connection settings expose only the three network fields and incoming stop flag', () => {
  const publicKey = 'A'.repeat(43) + '=';
  assert.deepEqual(parseLocalConfiguration(`
    key = 'private data outside options'
    [options]
    'unrelated' = 'secret'
    custom-rendezvous-server = "server.example:21116" # ID server
    relay-server = '[2001:db8::1]:21117'
    key = '${publicKey}'
    stop-service = 'Y'
    [proxy]
    relay-server = 'ignored.example'
  `), { idServer: 'server.example:21116', relayServer: '[2001:db8::1]:21117', publicKey, incomingStopped: true });
  assert.deepEqual(parseLocalConfiguration(`
    [options]
    custom-rendezvous-server = 'https://example.com'
    relay-server = 'example.com:70000'
    key = 'invalid'
  `), { idServer: '', relayServer: '', publicKey: '', incomingStopped: false });
});

test('the local RustDesk page and embedded ATB host can read the user configuration and copy connection text', async t => {
  if (process.platform !== 'win32') { t.skip('Windows user configuration'); return; }
  const { mkdtemp, mkdir, writeFile, rm } = fs.promises;
  const appData = await mkdtemp(path.join(tmpdir(), 'atb-rustdesk-'));
  const original = process.env.APPDATA;
  const originalNative = process.env.ATB_NATIVE_ASSISTANT;
  process.env.APPDATA = appData;
  t.after(async () => {
    if (original === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = original;
    if (originalNative === undefined) delete process.env.ATB_NATIVE_ASSISTANT;
    else process.env.ATB_NATIVE_ASSISTANT = originalNative;
    await rm(appData, { recursive: true, force: true });
  });
  const configDir = path.join(appData, 'RustDesk', 'config');
  await mkdir(configDir, { recursive: true });
  await writeFile(path.join(configDir, 'RustDesk2.toml'), "[options]\ncustom-rendezvous-server = 'rd.example'\nstop-service = 'Y'\n");
  const entry = fileURLToPath(new URL('../desktop/index.cjs', import.meta.url));
  const localRequire = createRequire(entry);
  const fixtureModule = { exports: {} };
  const copies = [];
  runInNewContext(fs.readFileSync(entry, 'utf8'), {
    require: name => name === 'electron' ? { clipboard: { writeText: value => copies.push(value) } } : localRequire(name),
    module: fixtureModule, __dirname: path.dirname(entry), process, AbortController, URL,
  });
  const origin = 'https://127.0.0.1:12345';
  const entryUrl = `${origin}/modules/rustdesk/`;
  let url = entryUrl;
  const contents = { id: 42, getURL: () => url, isDestroyed: () => false };
  const instance = fixtureModule.exports.createDesktopModule({
    window: () => ({ webContents: contents }), services: () => ({ local: { origin } }),
  });
  t.after(() => instance.close());
  const { localConfiguration, copyConfiguration, open } = instance.handlers;
  assert.equal((await localConfiguration(42)).idServer, 'rd.example');
  assert.equal(await copyConfiguration(42, { text: 'rd.example' }), true);
  assert.equal(await copyConfiguration(42, { text: 'X'.repeat(1025) }), false);
  assert.equal(await localConfiguration(43), null);
  assert.equal(await copyConfiguration(43, { text: 'denied' }), false);
  const pending = localConfiguration(42);
  url = `${origin}/platform`;
  await assert.rejects(open(42), /ATB 远控页面/);
  assert.equal(await pending, null, 'Discard results when the module is left during the read');
  assert.equal(await localConfiguration(42), null);
  assert.equal(await copyConfiguration(42, { text: 'denied' }), false);
  url = 'https://rd.example/modules/rustdesk/';
  assert.equal(await localConfiguration(42), null);
  assert.equal(await copyConfiguration(42, { text: 'denied' }), false);
  url = `${origin}/modules/assistant/native.html`;
  process.env.ATB_NATIVE_ASSISTANT = '0';
  assert.equal(await localConfiguration(42), null);
  assert.equal(await copyConfiguration(42, { text: 'denied' }), false);
  process.env.ATB_NATIVE_ASSISTANT = '1';
  assert.equal((await localConfiguration(42)).idServer, 'rd.example');
  assert.equal(await copyConfiguration(42, { text: 'embedded' }), true);
  assert.deepEqual(copies, ['rd.example', 'embedded']);
  url = entryUrl;
  await rm(path.join(configDir, 'RustDesk2.toml'));
  assert.equal(await localConfiguration(42), null);
});

test('native open and connect prepare the Windows service before launching the fixed client', async t => {
  if (process.platform !== 'win32') { t.skip('Windows launcher'); return; }
  const { expectedPath, calls } = launcherFixture(t);
  let reads = 0;
  const instance = createDesktopModule({ restoreWindow: noRunningWindow, readConfiguration: async () => {
    reads++;
    return { incomingStopped: false };
  } });
  assert.equal((await instance.handlers.connect(null, { id: '123 456 789', executable: '\\\\evil\\client.exe' })).launched, true);
  assert.match(calls[0].file, /\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i);
  assert.equal(calls[0].options.windowsHide, true);
  assert.equal(calls[0].options.shell, false);
  assert.ok(calls[0].options.timeout > 0, 'Service helper is bounded');
  assert.equal(calls[1].file, expectedPath); assert.deepEqual(calls[1].args, ['--connect', '123456789']);
  assert.equal(calls[1].options.shell, false);
  assert.equal(calls[1].options.timeout, undefined, 'GUI and active session are never time limited');
  assert.equal(reads, 0, 'Connecting to a peer does not request incoming remote control');
  await assert.rejects(instance.handlers.connect(null, { id: '--password' })); assert.equal(calls.length, 2);
  assert.equal((await instance.handlers.open(null, {})).incomingEnabled, true);
  assert.deepEqual(calls[3].args, []);
  instance.close();
});

test('opening waits for a stopped or missing service to finish starting', async t => {
  if (process.platform !== 'win32') { t.skip('Windows launcher'); return; }
  const { expectedPath, calls, finish } = launcherFixture(t, { serviceResult: { state: 'running', changed: true }, deferred: true });
  const instance = createDesktopModule({ restoreWindow: noRunningWindow });
  const result = instance.handlers.open(null, {});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1, 'Do not open an unready GUI');
  assert.notEqual(calls[0].file, expectedPath);
  finish();
  assert.equal((await result).launched, true);
  assert.equal(calls[1].file, expectedPath);
  instance.close();
});

test('service failure or cancelled Windows authorization reports an error instead of false success', async t => {
  if (process.platform !== 'win32') { t.skip('Windows launcher'); return; }
  const { calls } = launcherFixture(t, { serviceError: Object.assign(Error('native failure details must not leak'), { code: 1223 }) });
  const instance = createDesktopModule({ restoreWindow: noRunningWindow });
  await assert.rejects(instance.handlers.open(null, {}), error => /RustDesk.*服务|服务.*RustDesk/.test(error.message) && !error.message.includes('native failure'));
  assert.equal(calls.length, 1);
  instance.close();
});

test('concurrent launches share service startup, and closing a module does not open a late window', async t => {
  if (process.platform !== 'win32') { t.skip('Windows launcher'); return; }
  const { calls, finish } = launcherFixture(t, { deferred: true });
  const instance = createDesktopModule({ restoreWindow: noRunningWindow });
  const first = instance.handlers.open(null, {}), second = instance.handlers.connect(null, { id: '123456789' });
  const outcomes = Promise.allSettled([first, second]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1, 'Only one service preparation may run at a time');
  instance.close(); finish();
  for (const result of await outcomes) { assert.equal(result.status, 'rejected'); assert.match(result.reason.message, /已关闭/); }
  assert.equal(calls.length, 1, 'Do not launch windows after module removal');
});

test('malformed service readiness cannot be mistaken for a started service', async t => {
  if (process.platform !== 'win32') { t.skip('Windows launcher'); return; }
  const { calls } = launcherFixture(t, { serviceResult: { state: 'stopped', changed: false } });
  const instance = createDesktopModule({ restoreWindow: noRunningWindow });
  await assert.rejects(instance.handlers.open(null, {}), /服务/);
  assert.equal(calls.length, 1);
  instance.close();
});

test('open restores an existing RustDesk window before using the bundled launcher or service', async t => {
  if (process.platform !== 'win32') { t.skip('Windows launcher'); return; }
  const calls = [];
  t.mock.method(fs, 'existsSync', () => true);
  t.mock.method(childProcess, 'execFile', (file, args, options, callback) => {
    assert.match(file, /\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i);
    calls.push({ args, options });
    callback(null);
  });
  let stopped = true;
  const instance = createDesktopModule({
    readConfiguration: async () => ({ incomingStopped: stopped }),
    enableIncoming: async () => { stopped = false; return true; },
  });
  t.after(() => instance.close());
  assert.deepEqual(await instance.handlers.open(), { launched: true, installed: true, reopened: true, incomingEnabled: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.windowsHide, true);
  assert.equal(calls[0].options.shell, false);
  const script = Buffer.from(calls[0].args.at(-1), 'base64').toString('utf16le');
  assert.match(script, /ShowWindowAsync/);
  assert.doesNotMatch(script, /Start-Process|Start-Service/);
});

test('a reopened window reports failure if its incoming service remains stopped and can retry', async t => {
  if (process.platform !== 'win32') { t.skip('Windows launcher'); return; }
  let attempts = 0;
  let stopped = true;
  const instance = createDesktopModule({
    restoreWindow: async () => true,
    readConfiguration: async () => ({ incomingStopped: stopped }),
    async enableIncoming() {
      attempts++;
      if (attempts === 1) return false;
      stopped = false;
      return true;
    },
  });
  t.after(() => instance.close());
  await assert.rejects(instance.handlers.open(), /窗口已打开.*未能自动开启/);
  const results = await Promise.all([instance.handlers.open(), instance.handlers.open()]);
  assert.ok(results.every(result => result.reopened && result.incomingEnabled));
  assert.equal(attempts, 2, 'Concurrent clicks share one request to start service');
  assert.equal((await instance.handlers.open()).incomingEnabled, true);
  assert.equal(attempts, 2, 'An already enabled service is left running');
});

test('full build prefers the checksum-verified ATB launcher and connects only after successful preparation',async t=>{
  if(process.platform!=='win32'){t.skip('Windows launcher');return;}
  const release=require('../desktop/client-release.cjs');
  const entry=fileURLToPath(new URL('../desktop/index.cjs',import.meta.url)),localRequire=createRequire(entry);
  const source=fs.readFileSync(entry,'utf8'),fixtureModule={exports:{}};
  let checksum = release.sha256;
  runInNewContext(source,{require:name=>name==='node:crypto'?{createHash:()=>({update:()=>({digest:()=>checksum})})}:localRequire(name),module:fixtureModule,__dirname:path.dirname(entry),process,AbortController});
  const bundledFactory=fixtureModule.exports.createDesktopModule;
  const bundle=path.resolve('modules/rustdesk/runtime',release.file),calls=[];
  let finishLauncher;
  t.mock.method(fs,'readFileSync',()=>Buffer.from('checksum fixture'));
  t.mock.method(fs,'existsSync',()=>true);
  t.mock.method(childProcess,'execFile',(file,args,options,callback)=>{
    calls.push({file,args,options});const child=new EventEmitter();child.unref=()=>{};
    if (file === bundle) finishLauncher = error => callback(error, '', '');
    queueMicrotask(() => child.emit('spawn'));
    return child;
  });
  const instance=bundledFactory({ restoreWindow: noRunningWindow });
  assert.equal((await instance.handlers.status()).portable,true);
  const open = instance.handlers.open();
  const connect = instance.handlers.connect(null, { id: '123456789' });
  const firstAttempt = Promise.allSettled([open, connect]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1, 'Open and connect share the bundled launcher');
  finishLauncher(Object.assign(Error('private diagnostics'), { code: 1 }));
  for (const result of await firstAttempt) {
    assert.equal(result.status, 'rejected');
    assert.match(result.reason.message, /退出码 1/);
    assert.doesNotMatch(result.reason.message, /private diagnostics/);
  }
  calls.length = 0;
  const retry = instance.handlers.connect(null, { id: '123456789' });
  assert.equal(calls.length, 1, 'Connection dispatch waits for the launcher');
  finishLauncher(null);
  assert.equal((await retry).version, release.bundledVersion);
  assert.equal(calls[0].file,bundle);assert.equal(calls[0].args.length,0);
  assert.equal(calls[1].file,path.join(process.env.LOCALAPPDATA,'ATB/RustDesk',release.bundledVersion,'client/rustdesk.exe'));
  assert.deepEqual(Array.from(calls[1].args),['--connect','123456789']);
  assert.ok(calls.every(call=>!call.file.endsWith('powershell.exe')),'portable launcher never installs a service');

  checksum = release.downloadSha256;
  calls.length = 0;
  assert.equal((await instance.handlers.status()).version, release.version);
  const fallback = instance.handlers.connect(null, { id: '123456789' });
  finishLauncher(null);
  assert.equal((await fallback).version, release.version);
  assert.equal(calls[1].file, path.join(process.env.LOCALAPPDATA, 'ATB/RustDesk', release.version, 'client/rustdesk.exe'));
  instance.close();
});

test('a damaged bundled client is rejected without falling back or launching a process',async t=>{
  if(process.platform!=='win32'){t.skip('Windows launcher');return;}
  t.mock.method(fs,'existsSync',()=>true);t.mock.method(fs,'readFileSync',()=>Buffer.from('invalid-client'));
  let launched=false;t.mock.method(childProcess,'execFile',()=>{launched=true;});
  const instance=createDesktopModule({ restoreWindow: noRunningWindow });await assert.rejects(instance.handlers.open(),/校验失败/);assert.equal(launched,false);instance.close();
});

test('source checkout can prepare its ATB client on first click without an installed official client',async t=>{
  if(process.platform!=='win32'){t.skip('Windows launcher');return;}
  const release=require('../desktop/client-release.cjs');
  const entry=fileURLToPath(new URL('../desktop/index.cjs',import.meta.url)),localRequire=createRequire(entry),fixtureModule={exports:{}};
  runInNewContext(fs.readFileSync(entry,'utf8'),{require:name=>name==='node:crypto'?{createHash:()=>({update:()=>({digest:()=>release.sha256})})}:localRequire(name),module:fixtureModule,__dirname:path.dirname(entry),process,AbortController});
  const bundle=path.resolve('modules/rustdesk/runtime',release.file);let ready=false,preparations=0;const calls=[];
  t.mock.method(fs,'existsSync',file=>ready&&file===bundle);t.mock.method(fs,'readFileSync',()=>Buffer.from('fixture'));
  t.mock.method(childProcess,'execFile',(file,args,options,callback)=>{calls.push(file);const child=new EventEmitter();child.unref=()=>{};queueMicrotask(()=>{child.emit('spawn');callback(null,'','');});return child;});
  let incomingStopped = true;
  const instance=fixtureModule.exports.createDesktopModule({restoreWindow: noRunningWindow,prepareClient:async destination=>{assert.equal(destination,bundle);preparations++;await new Promise(resolve=>setImmediate(resolve));ready=true;},
    readConfiguration: async () => ({ incomingStopped }), enableIncoming: async () => {
      assert.deepEqual(calls, [bundle], 'The bundled UI is launched before starting its incoming service');
      incomingStopped = false;
      return true;
    },
  });
  const status=await instance.handlers.status();assert.equal(status.installed,false);assert.equal(status.canPrepare,true);assert.equal(preparations,0,'status does not download or launch');
  const results=await Promise.all([instance.handlers.open(),instance.handlers.open()]);assert.equal(preparations,1);assert.ok(results.every(value=>value.launched&&value.portable&&value.incomingEnabled));assert.deepEqual(calls,[bundle]);assert.equal((await instance.handlers.status()).portable,true);instance.close();
});

test('closing during first-use client preparation prevents any late client launch',async t=>{
  if(process.platform!=='win32'){t.skip('Windows launcher');return;}
  t.mock.method(fs,'existsSync',()=>false);let finish,signal,launches=0;
  t.mock.method(childProcess,'execFile',()=>{launches++;throw Error('must not launch');});
  const instance=createDesktopModule({restoreWindow: noRunningWindow,prepareClient:(_destination,options)=>{signal=options.signal;return new Promise(resolve=>{finish=resolve;});}});
  const pending=instance.handlers.open();await new Promise(resolve=>setImmediate(resolve));instance.close();assert.equal(signal.aborted,true);finish();await assert.rejects(pending,/已关闭/);assert.equal(launches,0);
});
