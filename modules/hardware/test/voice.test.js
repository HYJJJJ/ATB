import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createNativeHost} from '../../assistant/server/native/host.js';
import {createAgentTools} from '../../assistant/server/agent-tools.js';
import createModule from '../server/index.js';

test('native voice monitor_input waits for spoken acknowledgement; cancellation and disabled capability prevent writes',{timeout:90000},async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'atb-hardware-voice-')),calls=[];
  const hardware=await createModule({accounts:{record:{username:'owner'}},hardwareController:{switchInput:async args=>{calls.push(args);return {accepted:true,pictureVerified:false};},close:async()=>{}}});
  const tools=settings=>createAgentTools({readOnly:{definitions:[]},settings,extensions:hardware.assistantTools('owner')});
  const disabled=tools({capabilities:{hardware:false}});assert.equal(disabled.definitions.some(tool=>tool.name==='monitor_input'),false);assert.equal((await disabled.execute({name:'monitor_input',arguments:'{"target":"xbox"}'})).ok,false);
  const server=http.createServer(async(req,res)=>{
    const parts=[];for await(const part of req)parts.push(part);const body=JSON.parse(Buffer.concat(parts));
    const latest=body.messages.findLastIndex(row=>row.role==='user');const used=body.messages.slice(latest+1).some(row=>row.role==='tool');
    const message=used?{role:'assistant',content:'切换指令已发送。'}:{role:'assistant',content:null,tool_calls:[{id:'monitor-'+Date.now(),type:'function',function:{name:'monitor_input',arguments:'{"target":"xbox"}'}}]};
    res.writeHead(200,{'Content-Type':'text/event-stream'});const delta=message.tool_calls?{tool_calls:message.tool_calls.map((call,index)=>({...call,index}))}:{content:message.content};
    res.write('data: '+JSON.stringify({choices:[{index:0,delta:{role:'assistant',...delta},finish_reason:null}]})+'\n\n');
    res.write('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:message.tool_calls?'tool_calls':'stop'}]})+'\n\n');res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const host=createNativeHost({directory,registry:async()=>tools({}),getSettings:()=>({baseUrl:`http://127.0.0.1:${server.address().port}/v1`,apiKey:'synthetic',model:'fixture',protocol:'chat'})});
  t.after(async()=>{await host.close();await hardware.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
  await host.info('owner');let announce;const first=new Promise(resolve=>{announce=resolve;});
  const pending=host.run('owner',{text:'把主屏幕切到Xbox',source:'voice',onBeforeAction:announce});pending.catch(()=>{});
  const frame=await first;assert.match(frame.text,/屏幕输入源/);assert.equal(calls.length,0);
  host.acknowledgeAction('owner',frame.token);const result=await pending;assert.match(result.answer,/已发送/);assert.deepEqual(calls,[{target:'xbox'}]);
  let announceCancelled;const waiting=new Promise(resolve=>{announceCancelled=resolve;}),abort=new AbortController();
  const stopped=host.run('owner',{text:'取消切换测试',source:'voice',signal:abort.signal,onBeforeAction:announceCancelled});stopped.catch(()=>{});
  await waiting;abort.abort();await assert.rejects(stopped);assert.equal(calls.length,1);
});
