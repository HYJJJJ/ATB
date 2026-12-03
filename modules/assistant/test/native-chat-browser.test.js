import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { startServers } from '../../../server/index.js';
import { SESSION_COOKIE } from '../../../server/accounts.js';
import { createNativeRuntime } from '../server/native/runtime.js';

for (const legacy of [false, true]) test(legacy ? 'earlier ungrouped blank DSH conversation remains writable after restart' : 'native DSH blank conversation accepts text before any voice turn', { timeout: 100000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'atb-native-chat-ui-'));
  const evidence = path.resolve('test-results/dsh-native/chat-browser', legacy ? 'legacy' : 'fresh');
  const requests = [], errors = [];
  let server, browser, runtime, runtimeHome;
  const provider = http.createServer(async (req, res) => {
    const parts = []; for await (const part of req) parts.push(part);
    const body = JSON.parse(Buffer.concat(parts).toString()); requests.push(body);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const chunk = (delta, finish_reason = null) => res.write('data: ' + JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
    const prompt = body.messages.map(row => typeof row.content === 'string' ? row.content : (row.content || []).map(block => block.text || '').join('')).findLast(text => /^(首次原生文字消息|新会话文字消息|从ATB返回后继续|重载后继续)$/.test(text));
    chunk({ role: 'assistant', content: prompt ? '回复：' + prompt : '测试会话' }); chunk({}, 'stop'); res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  try {
    await mkdir(evidence, { recursive: true });
    const options = { lanIp: '127.0.0.1', httpsPort: 0, httpPort: 0, relayPort: 0, publicOrigin: null, dataDir: path.join(directory, 'data'), certDir: path.join(directory, 'certs'),
      nativeAssistant: { enabled: true, runtimeFactory: options => { runtimeHome = options.home; return (runtime = createNativeRuntime(options)); } },
      assistantRequest: async () => { throw Error('Legacy model adapter must not run'); } };
    server = await startServers(options);
    await server.accounts.setup('chat-fixture', 'isolated-fixture-only');
    const session = await server.accounts.login('chat-fixture', 'isolated-fixture-only');
    browser = await chromium.launch({ args: ['--explicitly-allowed-ports=' + server.secure.address().port] });
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    await context.addCookies([{ name: SESSION_COOKIE, value: session.token, domain: '127.0.0.1', path: '/', secure: true, httpOnly: true, sameSite: 'Strict' }]);
    let origin = 'https://127.0.0.1:' + server.secure.address().port;
    let initial = await (await context.request.get(origin + '/api/assistant/native/info')).json();
    await runtime.control('credential-set', { ref: 'ATB_SYNTHETIC_UI_KEY', value: 'synthetic-only' });
    await runtime.control('settings-update', { namespace: 'llm-pi-ai', patch: { providers: { fixture: { api: 'openai-completions', apiKeyEnv: 'ATB_SYNTHETIC_UI_KEY', baseURL: `http://127.0.0.1:${provider.address().port}/v1`, models: [{ id: 'selected', name: 'Selected', contextWindow: 65536, maxTokens: 1024 }], retryPolicy: { mode: 'normal', maxRetries: 0 } } } } });
    await runtime.control('model-default', { provider: 'fixture', model: 'selected' });
    await runtime.control('model', { sessionId: initial.sessionId, provider: 'fixture', model: 'selected' });
    if (legacy) {
      // Previous builds created a blank session in the runtime home, then saved
      // its selection without adding it to the official workspace registry.
      const old = await runtime.control('create', { cwd: runtimeHome });
      await runtime.control('model', { sessionId: old.sessionId, provider: 'fixture', model: 'selected' });
      await server.close();
      await writeFile(path.join(runtimeHome, 'atb-session.json'), JSON.stringify({ sessionId: old.sessionId, rejected: [], inFlight: [] }));
      server = await startServers(options); origin = 'https://127.0.0.1:' + server.secure.address().port;
      const login = await server.accounts.login('chat-fixture', 'isolated-fixture-only');
      await context.addCookies([{ name: SESSION_COOKIE, value: login.token, domain: '127.0.0.1', path: '/', secure: true, httpOnly: true, sameSite: 'Strict' }]);
      initial = await (await context.request.get(origin + '/api/assistant/native/info')).json();
      assert.equal(initial.sessionId, old.sessionId, 'retain the original session identity');
      assert.equal(initial.modelSelection.model, 'selected', 'retain the selected model');
    }
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
    const open = async () => {
      await page.goto(origin + '/modules/assistant/native.html');
      const native = page.frameLocator('#native-frame');
      await native.getByText('ATB', { exact: true }).waitFor({ timeout: 55000 });
      return native;
    };
    let native = await open();
    const notice = native.getByRole('button', { name: /^(继续|Continue)$/ });
    await notice.waitFor({ timeout: 15000 }); await notice.click();
    const send = async (text, reply) => {
      const composer = native.locator('[contenteditable="true"],textarea').first();
      await composer.waitFor({ timeout: 10000 });
      await composer.fill(text); await composer.press('Enter');
      await native.getByText(text, { exact: true }).first().waitFor();
      await native.getByText(reply, { exact: true }).first().waitFor({ timeout: 15000 });
    };
    await send('首次原生文字消息', '回复：首次原生文字消息');
    assert.equal(requests[0].model, 'selected');
    await page.screenshot({ path: path.join(evidence, 'first-reply.png') });
    // Creating an empty conversation must retain a usable workspace and model.
    await native.getByText(/^(新会话|New Session)$/, { exact: true }).first().click();
    // Native creation navigates asynchronously. Do not type into the preceding
    // session's still-mounted composer while that transition is in flight.
    await native.getByText('首次原生文字消息', { exact: true }).first().waitFor({ state: 'hidden' });
    await page.waitForFunction(async initialId => {
      const info = await (await fetch('/api/assistant/native/info')).json();
      return info.sessionId && info.sessionId !== initialId;
    }, initial.sessionId);
    await send('新会话文字消息', '回复：新会话文字消息');
    const selected = await (await context.request.get(origin + '/api/assistant/native/info')).json();
    assert.notEqual(selected.sessionId, initial.sessionId);
    await native.getByText('ATB', { exact: true }).click();
    await native.getByRole('region', { name: 'ATB 行星主页' }).waitFor();
    // The native sidebar returns from ATB to the same conversation.
    await native.getByText('测试会话', { exact: true }).first().click();
    await send('从ATB返回后继续', '回复：从ATB返回后继续');
    native = await open();
    await send('重载后继续', '回复：重载后继续');
    const conversation = await (await context.request.get(origin + '/api/assistant/native/conversation')).json();
    assert.ok(conversation.messages.some(row => row.content === '重载后继续'));
    assert.ok(conversation.messages.some(row => row.content === '回复：重载后继续'));
    assert.deepEqual(errors, []);
    await page.screenshot({ path: path.join(evidence, 'restored-reply.png') });
    await writeFile(path.join(evidence, 'result.json'), JSON.stringify({ passed: true, requests: requests.length, errors }, null, 2));
  } finally {
    if (browser) {
      const page = browser.contexts()[0]?.pages()[0];
      if (page) {
        await page.screenshot({ path: path.join(evidence, 'last-state.png') });
        await writeFile(path.join(evidence, 'last-dom.txt'), (await Promise.all(page.frames().map(frame => frame.locator('body').innerText().catch(() => '')))).join('\n'));
      }
    }
    await browser?.close(); await server?.close();
    provider.closeAllConnections(); await new Promise(resolve => provider.close(resolve));
    await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  }
});
