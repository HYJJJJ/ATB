import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createNativeHost } from '../server/native/host.js';

for (const modelSource of ['atb', 'dsh']) test(`${modelSource} closing tool is scoped to the current voice turn`, { timeout: 90000 }, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'atb-closing-')), requests = [];
  let callId = 0;
  const provider = payload => {
    requests.push(payload);
    const rows = payload.messages, latest = rows.findLastIndex(row => row.role === 'user' && !JSON.stringify(row.content).includes('Time sampled'));
    const text = JSON.stringify(rows[latest]?.content), tool = rows.slice(latest + 1).some(row => row.role === 'tool');
    const close = text.includes('不用了') && !text.includes('天气') || text.includes('非语音') || text.includes('无效参数');
    return close && !tool ? { role: 'assistant', content: null, tool_calls: [{ id: 'closing-' + (++callId), type: 'function', function: { name: 'end_voice_conversation', arguments: text.includes('无效参数') ? '{"unexpected":true}' : '{}' } }] } : { role: 'assistant', content: close ? '好的，需要时再叫我。' : '你想查哪个城市的天气？' };
  };
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks)), message = provider(payload);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const delta = message.tool_calls ? { tool_calls: message.tool_calls.map((call, index) => ({ ...call, index })) } : { content: message.content };
    for (const [part, finish] of [[{ role: 'assistant', ...delta }, null], [{}, message.tool_calls ? 'tool_calls' : 'stop']]) res.write('data: ' + JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: payload.model, choices: [{ index: 0, delta: part, finish_reason: finish }] }) + '\n\n');
    res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const host = createNativeHost({ directory, modelSource,
    getSettings: () => ({ baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'synthetic-test-key', model: 'fixture', protocol: 'chat' }),
    registry: async () => ({ definitions: [], execute: async () => { throw Error('Unexpected public tool'); } }),
    request: async (_url, { body }) => new Response(JSON.stringify({ choices: [{ message: provider(JSON.parse(body)) }] }), { headers: { 'Content-Type': 'application/json' } }),
    instructions: async () => ({ prompt: '你是小鲸鱼。', memoryAllowed: () => true }),
  });
  t.after(async () => { await host.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }); });
  const info = await host.info('alice');
  await host.run('alice', { text: '还需要什么吗？', source: 'voice' });
  const ended = await host.run('alice', { text: '不用了，不用了', source: 'voice' });
  assert.equal(ended.endConversation, true);
  assert.equal(ended.answer, '好的，需要时再叫我。');
  assert.ok(requests.some(row => JSON.stringify(row.tools || []).includes('end_voice_conversation')));
  assert.ok(requests.some(row => JSON.stringify(row.messages.filter(m => m.role === 'system')).includes('不用了')));
  const continued = await host.run('alice', { text: '不用了，不过帮我查天气', source: 'voice' });
  assert.notEqual(continued.endConversation, true, 'prior closing does not leak into the next turn');
  assert.equal(continued.answer, '你想查哪个城市的天气？');
  const invalid = await host.run('alice', { text: '无效参数', source: 'voice' });
  assert.notEqual(invalid.endConversation, true);
  const typed = await host.run('alice', { text: '非语音', source: 'chat' });
  assert.notEqual(typed.endConversation, true, 'a text turn cannot close voice');
  assert.ok(!JSON.stringify(requests.at(-1).messages.filter(m => m.role === 'system')).includes('当前是语音对话'), 'voice-only instructions are removed from subsequent text turns');
  assert.ok(!JSON.stringify(requests.at(-1).messages.filter(m => m.role === 'system')).includes('首个工具调用之前'), 'action acknowledgement instructions stay out of typed turns');
  const other = await host.createSession('alice'); await host.select('alice', other.sessionId);
  assert.notEqual((await host.run('alice', { text: '查天气', source: 'voice' })).endConversation, true);
  assert.notEqual(other.sessionId, info.sessionId);
});
