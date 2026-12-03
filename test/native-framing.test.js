import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {createHandler} from '../server/app.js';

test('embedded framing admits only the authenticated account runtime and preserves ordinary page restrictions',async t=>{
  const runtime='https://127.0.0.1:43123';
  const modules={list:()=>[],config:{},asset(){},async handle(){return false;},modules:[{manifest:{id:'assistant'},instance:{nativeFrameOrigin:async req=>req.headers.cookie==='isolated-fixture'?runtime:null}}]};
  const server=http.createServer(createHandler({secure:true,lanIp:'127.0.0.1',httpsPort:8443,httpPort:8080,modules,nativeAssistant:{enabled:true}}));
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin='http://127.0.0.1:'+server.address().port;
  const request=(url,authenticated=true)=>fetch(origin+url,{headers:authenticated?{cookie:'isolated-fixture'}:{}});
  const ordinary=await request('/platform');await ordinary.text();assert.match(ordinary.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  const anonymous=await request('/platform?embed=dsh',false);await anonymous.text();assert.match(anonymous.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  const embedded=await request('/platform?embed=dsh');await embedded.text();assert.match(embedded.headers.get('content-security-policy'),new RegExp("frame-ancestors 'self' "+runtime));assert.ok(!embedded.headers.get('content-security-policy').includes('*'));
  const shell=await request('/modules/assistant/native.html');await shell.text();assert.match(shell.headers.get('content-security-policy'),new RegExp('frame-src '+runtime));assert.equal(shell.headers.get('permissions-policy'),'camera=(self "'+runtime+'"), microphone=(self "'+runtime+'"), geolocation=()');
});

test('native requests bind the cached runtime to the request account before reading or changing settings',async t=>{
  const origins={first:'https://127.0.0.1:43123',second:'https://127.0.0.1:43124'};
  const reads=[],writes=[];
  const modules={list:()=>[],config:{},asset(){},async handle(req,res){
    const account=req.headers.cookie;
    if(req.method==='POST')writes.push(account);else reads.push(account);
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({memory:account+'-private-fixture'}));return true;
  },modules:[{manifest:{id:'assistant'},instance:{nativeFrameOrigin:async req=>origins[req.headers.cookie]||null}}]};
  const server=http.createServer(createHandler({secure:true,lanIp:'127.0.0.1',httpsPort:8443,httpPort:8080,modules,nativeAssistant:{enabled:true}}));
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin='http://127.0.0.1:'+server.address().port;
  const request=(pathname,account,binding,method='GET')=>fetch(origin+pathname,{method,headers:{cookie:account,'X-ATB-Native-Origin':binding,...(method==='POST'?{'Content-Type':'application/json'}:{})},...(method==='POST'?{body:'{}'}:{})});
  const allowed=await request('/api/assistant/memory','first',origins.first);assert.equal(allowed.status,200);await allowed.text();
  for(const [pathname,method] of [['/api/assistant/memory','GET'],['/api/assistant/native/events?after=0','GET'],['/api/assistant/voice/status','GET'],['/api/platform/billing/volcengine','POST'],['/api/auth/account','POST'],['/api/assistant/presence','POST'],['/api/assistant/native/capabilities','POST'],['/api/assistant/memory','POST']]){
    const rejected=await request(pathname,'second',origins.first,method);const text=await rejected.text();
    assert.equal(rejected.status,401,method+' '+pathname+' rejects the previous frame');assert.ok(!text.includes('private-fixture'));
  }
  const loggedOut=await request('/api/assistant/memory','unknown',origins.first);assert.equal(loggedOut.status,401);await loggedOut.text();
  assert.deepEqual(reads,['first']);assert.deepEqual(writes,[],'old native frame cannot change the new account');
  const next=await request('/api/assistant/native/capabilities','second',origins.second,'POST');assert.equal(next.status,200);await next.text();assert.deepEqual(writes,['second']);
});
