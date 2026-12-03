import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {createAssistantRoutes} from '../server/assistant-routes.js';

// Accelerate only the route's two candidate turn budgets. The native child and
// actual HTTP/model adapters still run; no real provider or private data is used.
for(const scenario of ['beyond-old-budget','native-limit','native-stream-limit','legacy-limit'])test(`chat request budget: ${scenario}`,{timeout:30000},async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'atb-chat-budget-'));
 const native=scenario!=='legacy-limit';
 const routes=await createAssistantRoutes({dataDir:dir,...(native?{native:{enabled:true,modelSource:'atb'}}:{}),accounts:{session:token=>token==='alice'?{user:{username:'alice'}}:null},request:async(_url,{signal})=>{
   await delay(scenario.includes('limit')&&native?5000:300,undefined,{signal});
   return new Response(JSON.stringify({choices:[{message:{content:'工具回合完成'}}]}),{headers:{'Content-Type':'application/json'}});
 }});
 const server=http.createServer((req,res)=>void routes(req,res,new URL(req.url,'http://local').pathname));await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base=`http://127.0.0.1:${server.address().port}`;
 const api=(endpoint,body)=>fetch(base+'/api/assistant/'+endpoint,{method:body?'POST':'GET',headers:{cookie:'__Host-freecamera=alice',origin:base.replace('http:','https:'),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await routes.close();await rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
 assert.equal((await api('settings',{provider:'custom',baseUrl:'https://fixture.invalid/v1',apiKey:'synthetic',model:'fixture',name:'测试',prompt:'测试',memory:'',memoryMode:'off'})).status,200);
 if(native)assert.equal((await api('native/info')).status,200);
 const original=AbortSignal.timeout;
 AbortSignal.timeout=ms=>original.call(AbortSignal,ms===60000?100:ms===300000?(scenario.includes('limit')?100:1500):ms);
 t.after(()=>{AbortSignal.timeout=original;});
 const response=await api('chat',{messages:[{role:'user',content:'执行合成测试'}],...(scenario==='native-stream-limit'?{stream:true}:{})});
 if(scenario==='native-stream-limit'){
   assert.equal(response.status,200);const frames=(await response.text()).trim().split('\n').map(row=>JSON.parse(row));
   assert.equal(frames.at(-1).type,'error');assert.match(frames.at(-1).error,/5分钟/);assert.ok(!frames.some(frame=>frame.type==='done'));return;
 }
 const body=await response.json();
 if(scenario==='beyond-old-budget'){
   assert.equal(response.status,200,JSON.stringify(body));assert.equal(body.reply,'工具回合完成');
 }else if(scenario==='native-limit'){
   assert.equal(response.status,504,JSON.stringify(body));assert.match(body.error,/5分钟/);
 }else {assert.equal(response.status,502);assert.match(body.error,/超时/);}
});
