import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, readFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNativeHost } from '../server/native/host.js';

const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};
for(const modelSource of ['atb','dsh'])test(`${modelSource} native/plugin/bridge tools wait for first playback, cancellation prevents work`,{timeout:90000},async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'atb-action-')),marker=path.join(directory,'executed.txt');
  let id=0,rounds=0;
  const provider=payload=>{
    if(!payload.tools?.some(tool=>(tool.function?.name||tool.name)==='fixture_action'))return {role:'assistant',content:'测试'};
    rounds++;
    const rows=payload.messages,latest=rows.findLastIndex(row=>row.role==='user'&&!JSON.stringify(row.content).includes('Time sampled'));
    const used=rows.slice(latest+1).some(row=>row.role==='tool');
    return used?{role:'assistant',content:'完成了。'}:{role:'assistant',content:null,tool_calls:['fixture_action','fixture_bridge','terminal_list'].map(name=>({id:'action-'+(++id),type:'function',function:{name,arguments:JSON.stringify(name==='fixture_action'?{marker}:{})}}))};
  };
  const server=http.createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const payload=JSON.parse(Buffer.concat(chunks)),message=provider(payload);
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const delta=message.tool_calls?{tool_calls:message.tool_calls.map((call,index)=>({...call,index}))}:{content:message.content};
    for(const [part,finish] of [[{role:'assistant',...delta},null],[{},message.tool_calls?'tool_calls':'stop']])res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:1,model:payload.model,choices:[{index:0,delta:part,finish_reason:finish}]})+'\n\n');
    res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const host=createNativeHost({directory,modelSource,
    getSettings:()=>({baseUrl:`http://127.0.0.1:${server.address().port}/v1`,apiKey:'synthetic-test',model:'fixture',protocol:'chat'}),
    extra:[{id:'fixture',name:fileURLToPath(new URL('./fixtures/native-action-tool.js',import.meta.url))}],
    registry:async()=>({definitions:[{name:'fixture_bridge',description:'Bridge test',parameters:{type:'object',properties:{}}}],execute:async()=>{await appendFile(marker,'bridge\n');return {ok:true};}}),
    request:async(_url,{body})=>new Response(JSON.stringify({choices:[{message:provider(JSON.parse(body))}]}),{headers:{'Content-Type':'application/json'}}),
  });
  t.after(async()=>{await host.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
  await host.info('alice');
  const first=deferred();let frames=0;
  const pending=host.run('alice',{text:'执行测试',source:'voice',onBeforeAction:frame=>{frames++;first.resolve(frame);}});
  pending.catch(()=>{});
  const frame=await first.promise;
  assert.match(frame.text,/^好/);assert.equal(rounds,1);await assert.rejects(readFile(marker),{code:'ENOENT'});
  assert.equal(host.acknowledgeAction('bob',frame.token),false);
  assert.equal(host.acknowledgeAction('alice',frame.token),true);
  const result=await pending;
  assert.equal(result.answer,'完成了。');assert.equal(frames,1);
  assert.deepEqual((await readFile(marker,'utf8')).trim().split('\n').sort(),['bridge','native']);
  assert.equal(host.acknowledgeAction('alice',frame.token),false);
  const controller=new AbortController(),waiting=deferred();
  const stopped=host.run('alice',{text:'取消测试',source:'voice',signal:controller.signal,onBeforeAction:frame=>waiting.resolve(frame)});stopped.catch(()=>{});
  const cancelled=await waiting.promise;controller.abort();await assert.rejects(stopped);
  assert.equal(host.acknowledgeAction('alice',cancelled.token),false);
  assert.equal((await readFile(marker,'utf8')).trim().split('\n').length,2);
});
