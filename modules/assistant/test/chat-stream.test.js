import test from 'node:test';
import assert from 'node:assert/strict';

test('action boundary awaits playback before acknowledging and before subsequent deltas', async () => {
  const { readChatReply } = await import('../public/chat-stream.js');
  const order = []; let release;
  const played = new Promise(resolve => { release = resolve; });
  const pending = readChatReply(new Response([
    {type:'before-action',token:'test-token',text:'好，我现在去查询。'},
    {type:'delta',text:'查好了。'}, {type:'done',reply:'查好了。'},
  ].map(row=>JSON.stringify(row)+'\n').join('')), {
    onBeforeAction: async text => { order.push(text); await played; },
    acknowledgeAction: token => { order.push(token); }, onDelta: text => order.push(text),
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(order, ['好，我现在去查询。']);
  release(); await pending;
  assert.deepEqual(order, ['好，我现在去查询。','test-token','查好了。']);
});

test('closing metadata is delivered only for a complete successful reply and is never spoken', async () => {
  const { readChatReply } = await import('../public/chat-stream.js');
  const spoken = [], ended = [];
  const read = text => readChatReply(new Response(text), { onDelta: part => spoken.push(part), onConversationEnd: () => ended.push(true) });
  assert.equal(await read('{"type":"delta","text":"好的。"}\n{"type":"done","reply":"好的。","endConversation":true}\n'), '好的。');
  assert.deepEqual(spoken, ['好的。']); assert.deepEqual(ended, [true]);
  await read('{"type":"done","reply":"继续聊。","endConversation":"true"}\n');
  assert.deepEqual(ended, [true], 'only a boolean true is a closing signal');
  await assert.rejects(read('{"type":"done","reply":"好的。","endConversation":true}\n{"type":"error","error":"failed"}\n'), /failed/);
  assert.deepEqual(ended, [true], 'a failed stream cannot apply an earlier done signal');
  const controller = new AbortController();
  await assert.rejects(readChatReply(new Response('{"type":"delta","text":"好的。"}\n{"type":"done","reply":"好的。","endConversation":true}\n'), {
    signal: controller.signal, onDelta: () => controller.abort(), onConversationEnd: () => ended.push(true),
  }), { name: 'AbortError' });
  assert.deepEqual(ended, [true], 'a cancelled turn cannot close a new conversation');
});

test('browser chat reader forwards split NDJSON text immediately and requires a final reply', async () => {
  const { readChatReply } = await import('../public/chat-stream.js');
  let source; const chunks = [];
  const response = new Response(new ReadableStream({ start(controller) { source = controller; } }));
  const reading = readChatReply(response, { onDelta: text => chunks.push(text) });
  const frame = new TextEncoder().encode('{"type":"delta","text":"第一句。"}\n');
  source.enqueue(frame.slice(0, 25)); source.enqueue(frame.slice(25));
  await new Promise(resolve => setImmediate(resolve)); assert.deepEqual(chunks, ['第一句。']);
  source.enqueue(new TextEncoder().encode('{"type":"done","reply":"第一句。"}\n')); source.close();
  assert.equal(await reading, '第一句。');
  await assert.rejects(readChatReply(new Response('{"type":"delta","text":"不完整"}\n')), /不完整/);
  await assert.rejects(readChatReply(new Response('{"type":"error","error":"接口不可用"}\n')), /接口不可用/);
});
test('tool result metadata is separate from spoken deltas',async()=>{
  const {readChatReply}=await import('../public/chat-stream.js'),spoken=[],tools=[];
  const result=await readChatReply(new Response([
    {type:'tool',name:'weather',ok:true,sources:[{source:'Open-Meteo',url:'https://open-meteo.com/'}]},
    {type:'tool',name:'web_search',ok:true,sources:[]},
    {type:'tool',name:'mcp__browser__browser_snapshot',ok:true,sources:[]},
    {type:'tool',name:'<script>',ok:true,sources:[]},
    {type:'delta',text:'上海多云'},
    {type:'done',reply:'上海多云'},
  ].map(e=>JSON.stringify(e)+'\n').join('')),{onDelta:text=>spoken.push(text),onTool:tool=>tools.push(tool)});
  assert.equal(result,'上海多云');assert.deepEqual(spoken,['上海多云']);assert.deepEqual(tools.map(t=>t.name),['weather','web_search','mcp__browser__browser_snapshot']);
});
