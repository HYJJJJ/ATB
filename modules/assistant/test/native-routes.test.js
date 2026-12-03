import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp,rm,readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAssistantRoutes } from '../server/assistant-routes.js';
import { readChatReply } from '../public/chat-stream.js';

test('native voice HTTP carries closing metadata in streamed and complete replies only', { timeout: 70000 }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'atb-closing-route-'));
  let callId = 0;
  const routes = await createAssistantRoutes({ dataDir: dir, native: { enabled: true, modelSource: 'atb' }, accounts: { session: token => token === 'alice' ? { user: { username: 'alice' } } : null },
    request: async (_url, { body }) => {
      const rows = JSON.parse(body).messages, latest = rows.findLastIndex(row => row.role === 'user' && !String(row.content).startsWith('Time sampled'));
      const used = rows.slice(latest + 1).some(row => row.role === 'tool');
      const message = used ? { content: '好的，需要时再叫我。' } : { content: null, tool_calls: [{ id: 'close-' + (++callId), type: 'function', function: { name: 'end_voice_conversation', arguments: '{}' } }] };
      return new Response(JSON.stringify({ choices: [{ message }] }), { headers: { 'Content-Type': 'application/json' } });
    } });
  const server = http.createServer((req, res) => void routes(req, res, new URL(req.url, 'http://local').pathname));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = (endpoint, body) => fetch(base + '/api/assistant/' + endpoint, { method: 'POST', headers: { cookie: '__Host-freecamera=alice', 'Content-Type': 'application/json', origin: base.replace('http:', 'https:') }, body: JSON.stringify(body) });
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await routes.close(); await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }); });
  const saved = await api('settings', { provider: 'custom', baseUrl: 'https://fixture.invalid/v1', apiKey: 'synthetic-test', model: 'fixture', name: '小鲸鱼', prompt: '自然聊天', memory: '', memoryMode: 'off' });
  assert.equal(saved.status, 200, await saved.text());
  const chat = { messages: [{ role: 'user', content: '不用了，不用了' }], fromVoice: true };
  let ended = 0; const spoken = [];
  const response = await api('chat', { ...chat, stream: true, actionAcknowledgement:true }); assert.equal(response.status, 200);
  assert.equal(await readChatReply(response, { onDelta: text => spoken.push(text), onConversationEnd: () => ended++ }), '好的，需要时再叫我。');
  assert.equal(ended, 1); assert.equal(spoken.join(''), '好的，需要时再叫我。');
  const complete = await (await api('chat', chat)).json(); assert.equal(complete.endConversation, true);
  const typed = await (await api('chat', { ...chat, fromVoice: false })).json(); assert.notEqual(typed.endConversation, true);
  assert.equal((await api('chat', { ...chat, fromVoice: 'true' })).status, 400);
});

test('voice HTTP waits for playback receipt, rejects foreign/reused receipt and preserves spoken preamble',{timeout:70000},async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'atb-action-route-')),marker=path.join(dir,'executed.txt');
  let callId=0,release,arrived;
  const played=new Promise(resolve=>{release=resolve;}),boundary=new Promise(resolve=>{arrived=resolve;});
  const routes=await createAssistantRoutes({dataDir:dir,native:{enabled:true,modelSource:'atb',extra:[{id:'fixture',name:fileURLToPath(new URL('./fixtures/native-action-tool.js',import.meta.url))}]},accounts:{session:token=>['alice','bob'].includes(token)?{user:{username:token}}:null},
    request:async(_url,{body})=>{
      const payload=JSON.parse(body),rows=payload.messages;
      const latest=rows.findLastIndex(row=>row.role==='user'&&!String(row.content).startsWith('Time sampled'));
      const tool=payload.tools?.some(tool=>tool.function?.name==='fixture_action'),used=rows.slice(latest+1).some(row=>row.role==='tool');
      const message=tool&&!used?{content:'好，我现在去执行测试。',tool_calls:[{id:'action-'+(++callId),type:'function',function:{name:'fixture_action',arguments:JSON.stringify({marker})}}]}:{content:'完成了。'};
      return new Response(JSON.stringify({choices:[{message}]}),{headers:{'Content-Type':'application/json'}});
    }});
  const server=http.createServer((req,res)=>void routes(req,res,new URL(req.url,'http://local').pathname));await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  const api=(endpoint,body,token='alice',origin=base.replace('http:','https:'))=>fetch(base+'/api/assistant/'+endpoint,{method:'POST',headers:{cookie:'__Host-freecamera='+token,'Content-Type':'application/json',origin},body:JSON.stringify(body)});
  t.after(async()=>{release();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await routes.close();await rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
  const saved=await api('settings',{provider:'custom',baseUrl:'https://fixture.invalid/v1',apiKey:'synthetic',model:'fixture',name:'小鲸鱼',prompt:'自然聊天',memory:'',memoryMode:'off'});assert.equal(saved.status,200,await saved.text());
  const request={messages:[{role:'user',content:'执行测试'}],stream:true,fromVoice:true,actionAcknowledgement:true};
  const response=await api('chat',request);assert.equal(response.status,200);
  const spoken=[];let receipt;
  const reading=readChatReply(response,{onDelta:text=>spoken.push(text),onBeforeAction:async fallback=>{assert.equal(fallback,'');arrived();await played;},acknowledgeAction:async token=>{
    receipt=token;
    assert.equal((await api('action-played',{token},'bob')).status,409);
    assert.equal((await api('action-played',{token},'alice','https://evil.invalid')).status,403);
    assert.equal((await api('action-played',{token})).status,200);
  }});reading.catch(()=>{});
  await Promise.race([boundary,reading.then(()=>{throw Error('No action boundary received');})]);assert.deepEqual(spoken,['好，我现在去执行测试。']);await assert.rejects(readFile(marker),{code:'ENOENT'});
  release();assert.equal(await reading,'好，我现在去执行测试。完成了。');
  assert.equal(await readFile(marker,'utf8'),'native\n');assert.equal((await api('action-played',{token:receipt})).status,409);
  for(const invalid of [{fromVoice:false},{stream:false},{actionAcknowledgement:'true'}])assert.equal((await api('chat',{...request,...invalid})).status,400);
});

test('native routes share selected sessions with voice, reject foreign selection and revoke native capability',{timeout:70000},async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'atb-native-routes-'));
  const requests=[];let authorized=true;
  const routes=await createAssistantRoutes({dataDir:dir,native:{enabled:true,modelSource:'atb'},accounts:{session:token=>authorized&&['alice','bob'].includes(token)?{user:{username:token}}:null},
    request:async(_url,options)=>{const payload=JSON.parse(options.body);requests.push(payload);return new Response(JSON.stringify({choices:[{message:{content:'原生回复'}}]}),{headers:{'Content-Type':'application/json'}});}});
  const server=http.createServer((req,res)=>void routes(req,res,new URL(req.url,'http://local').pathname));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  const api=(endpoint,body,token='alice',origin=base.replace('http:','https:'))=>fetch(base+'/api/assistant/'+endpoint,{headers:{cookie:'__Host-freecamera='+token,...(body?{'Content-Type':'application/json',origin}:{})},...(body?{method:'POST',body:JSON.stringify(body)}:{})});
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await routes.close();await rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
  const saved=await api('settings',{provider:'custom',baseUrl:'https://example.com/v1',apiKey:'fixture',model:'fixture',name:'小鲸鱼',prompt:'自然聊天',memory:'',memoryMode:'off'});assert.equal(saved.status,200,await saved.text());
  assert.equal((await api('settings')).status,200);
  const first=await (await api('native/info')).json();assert.equal(first.enabled,true);assert.ok(first.sessionId);
  assert.equal((await api('native/select',{sessionId:first.sessionId},'bob')).status,404);
  assert.equal((await api('native/select',{sessionId:first.sessionId},'alice','https://evil.invalid')).status,403);
  const second=await (await api('native/new',{})).json();assert.notEqual(second.sessionId,first.sessionId);
  const chat=await api('chat',{messages:[{role:'user',content:'你好'}],model:'stale-widget-model',stream:true});assert.equal(chat.status,200);assert.match(await chat.text(),/原生回复/);
  assert.equal((await (await api('native/info')).json()).sessionId,second.sessionId);
  assert.ok(JSON.stringify(requests).includes('自然聊天'));
  assert.ok(!JSON.stringify(requests).includes('"content":"你好"},{"role":"user","content":"你好"'));
  const events=await (await api('native/events?after=0')).json();assert.ok(events.events.some(e=>e.type==='reply'&&e.sessionId===second.sessionId));
  const foreign=await (await api('native/events?after=0',undefined,'bob')).json();assert.equal(foreign.events.length,0);
  const changed=await api('settings',{scope:'persona',name:'新的角色',prompt:'自然聊天'});assert.equal(changed.status,200,await changed.text());
  const restarted=await (await api('native/events?after='+events.cursor)).json();
  assert.ok(!restarted.events.some(event=>event.type==='restart'),'persona save must preserve the native settings editor and admission');
  const restored=await (await api('native/info')).json();
  assert.equal(restored.sessionId,second.sessionId);assert.equal(restored.origin,first.origin);
  authorized=false;assert.equal((await api('native/info')).status,401);
});

test('clearing memory invalidates an in-flight native turn and its learning snapshot',{timeout:45000},async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'atb-native-memory-clear-'));let begin,release;
  const started=new Promise(resolve=>{begin=resolve;}),blocked=new Promise(resolve=>{release=resolve;});
  const routes=await createAssistantRoutes({dataDir:dir,native:{enabled:true,modelSource:'atb'},accounts:{session:token=>token==='alice'?{user:{username:'alice'}}:null},
    request:async(_url,{body})=>{
      if(JSON.parse(body).messages?.at(-1)?.content==='PRE_CLEAR_TOPIC'){begin();await blocked;}
      return new Response(JSON.stringify({choices:[{message:{content:'fixture reply'}}]}),{headers:{'Content-Type':'application/json'}});
    }});
  const server=http.createServer((req,res)=>void routes(req,res,new URL(req.url,'http://local').pathname));await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  const api=(endpoint,body)=>fetch(base+'/api/assistant/'+endpoint,{headers:{cookie:'__Host-freecamera=alice',...(body?{'Content-Type':'application/json',origin:base.replace('http:','https:')}:{})},...(body?{method:'POST',body:JSON.stringify(body)}:{})});
  t.after(async()=>{release();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await routes.close();await rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
  await api('settings',{provider:'custom',baseUrl:'https://example.com/v1',apiKey:'fixture',model:'fixture',name:'小鲸鱼',prompt:'自然聊天',memory:'',memoryMode:'summary'});
  const chat=api('chat',{messages:[{role:'user',content:'PRE_CLEAR_TOPIC'}],stream:true}).then(r=>r.text());chat.catch(()=>{});
  await started;
  const clearing=api('memory',{action:'clear'});await new Promise(resolve=>setTimeout(resolve,100));release();assert.equal((await clearing).status,200);await chat;
  const memory=await (await api('memory')).json();assert.ok(!JSON.stringify(memory).includes('PRE_CLEAR_TOPIC'),'cleared native working memory cannot return at completion');
});
