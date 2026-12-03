import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createAssistantRoutes} from '../server/assistant-routes.js';
import {createNativeRuntime} from '../server/native/runtime.js';
import {ToolSettings} from '../server/tool-settings.js';
import {LayeredMemory} from '../server/layered-memory.js';

test('module model HTTP saves apply official credentials and clearing revokes them',{timeout:70000},async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'atb-native-model-save-')),runtimes=[];
  const routes=await createAssistantRoutes({dataDir:directory,native:{enabled:true,runtimeFactory:options=>{const runtime=createNativeRuntime(options);runtimes.push(runtime);return runtime;}},
    accounts:{session:token=>token==='alice'?{user:{username:'alice'}}:null},request:async()=>{throw Error('Saving settings must not call a provider');}});
  const server=http.createServer((req,res)=>void routes(req,res,new URL(req.url,'http://local').pathname));await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`,api=(route,body)=>fetch(base+'/api/assistant/'+route,{headers:{cookie:'__Host-freecamera=alice',...(body?{'Content-Type':'application/json',origin:base.replace('http:','https:')}:{})},...(body?{method:'POST',body:JSON.stringify(body)}:{})});
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await routes.close();await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
  const initial=await(await api('native/info')).json();
  for(const protocol of ['chat','responses']){
    const response=await api('settings',{scope:'model',apiSource:'custom',provider:'custom',baseUrl:'https://example.com/v1',protocol,model:protocol+'-fixture',selectedModels:[protocol+'-fixture','alternate'],apiKey:'synthetic-'+protocol+'-only'});
    assert.equal(response.status,200,await response.clone().text());
    const saved=await response.json();assert.equal(saved.nativeModelReady,true);assert.equal(saved.apiKey,undefined);assert.equal(saved.protocol,protocol);
    const state=await(await api('native/model-state')).json();
    assert.ok(state.models.some(model=>JSON.parse(model.id).model==='alternate'),'form selection is available to the actual native model picker');
    const info=await(await api('native/info')).json();assert.equal(info.sessionId,initial.sessionId);assert.equal(info.origin,initial.origin);assert.equal(info.modelSelection.model,protocol+'-fixture');
    const official=await runtimes[0].control('balance-settings',{sessionId:info.sessionId});
    assert.equal(official.apiKey,'synthetic-'+protocol+'-only');assert.equal(official.baseUrl,'https://example.com/v1');
  }
  const cleared=await api('settings',{scope:'model',apiSource:'custom',clearKey:true});assert.equal(cleared.status,200,await cleared.clone().text());
  const state=await cleared.json();assert.equal(state.hasApiKey,false);assert.equal(state.nativeModelReady,false);
  assert.equal((await runtimes[0].control('balance-settings',{sessionId:initial.sessionId})).apiKey,undefined);
});

test('native capability controls change actual tools without exposing or clearing MCP connections',{timeout:15000},async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'atb-native-capabilities-'));
  const routes=await createAssistantRoutes({dataDir:directory,native:{enabled:true},accounts:{session:token=>token==='alice'?{user:{username:'alice'}}:null}});
  const server=http.createServer((req,res)=>void routes(req,res,new URL(req.url,'http://local').pathname));await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`,api=(route,body,origin=base.replace('http:','https:'))=>fetch(base+'/api/assistant/'+route,{headers:{cookie:'__Host-freecamera=alice',...(body?{'Content-Type':'application/json',origin}:{})},...(body?{method:'POST',body:JSON.stringify(body)}:{})});
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await routes.close();await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
  const saved=await api('tools',{action:'save',settings:{servers:[{id:'fixture',enabled:false,transport:'stdio',command:'not-executed',args:[],env:{FIXTURE_SECRET:'synthetic-only'}}]}});assert.equal(saved.status,200);
  const initial=await(await api('native/capabilities')).json();assert.equal(initial.capabilities.desktop,false);assert.equal(initial.capabilities.news,true);assert.ok(initial.catalog.some(item=>item.id==='hardware'));assert.equal(initial.catalog.length,9);assert.equal(initial.servers,undefined);
  const changed=await api('native/capabilities',{capabilities:{news:false,desktop:true}});assert.equal(changed.status,200);assert.equal((await changed.json()).capabilities.news,false);
  const actual=await(await api('tools')).json();assert.ok(!actual.tools.some(tool=>tool.name==='news'));assert.ok(actual.tools.some(tool=>tool.name==='desktop_snapshot'));assert.equal(actual.settings.servers.length,1);
  const disk=new ToolSettings(path.join(directory,'assistant'));await disk.load();await disk.ensure('alice');assert.equal(disk.get('alice').servers[0].env.FIXTURE_SECRET,'synthetic-only');
  assert.equal((await api('native/capabilities',{capabilities:{news:true}},'https://evil.invalid')).status,403);
  assert.equal((await api('native/capabilities',{capabilities:{unknown:true}})).status,400);
  assert.equal((await api('native/capabilities',{capabilities:{news:true},servers:[]})).status,400);
});

test('HTTP whale chat, wake, arrival and opportunity use native selection with blank ATB credentials',{timeout:70000},async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'atb-native-model-routes-')),runtimes=[],requests=[],balanceRequests=[];let at=Date.parse('2026-11-15T04:00:00Z');
  const memory=new LayeredMemory({dataDir:path.join(directory,'assistant')});
  const seed=await memory.tool('alice','memory_core_append',{content:'他希望被认真倾听',emotion:'感动'},{allowWrite:true,turn:{id:'fixture-memory',user:'谢谢你一直认真听我说，我很感动。',assistant:'我记着呢'},event:{related:true,intensity:5,emotion:'感动',sourceRole:'user',quote:'谢谢你一直认真听我说，我很感动。'}});
  assert.equal(seed.ok,true);await memory.close();
  const provider=http.createServer(async(req,res)=>{
    const parts=[];for await(const part of req)parts.push(part);const body=JSON.parse(Buffer.concat(parts).toString());requests.push(body);
    const prompt=JSON.stringify(body),answer=prompt.includes('JSON字符串数组')?'["我在","你说"]':prompt.includes('opportunity_decide')?'{"action":"chat","text":"今天过得怎么样"}':prompt.includes('主动开场')?'欢迎回来':'原生'+body.model+'回复';
    const balanceCall=body.tools?.some(tool=>tool.function?.name==='api_balance')&&JSON.stringify(body.messages.filter(m=>m.role==='user').at(-1)?.content).includes('查询余额测试')&&!body.messages.some(m=>m.role==='tool');
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:1,model:body.model,choices:[{index:0,delta:balanceCall?{tool_calls:[{index:0,id:'balance-fixture',type:'function',function:{name:'api_balance',arguments:'{}'}}]}:{role:'assistant',content:answer},finish_reason:null}]})+'\n\n');
    res.end('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:1,model:body.model,choices:[{index:0,delta:{},finish_reason:balanceCall?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
  });
  await new Promise(resolve=>provider.listen(0,'127.0.0.1',resolve));
  const routes=await createAssistantRoutes({dataDir:directory,native:{enabled:true,runtimeFactory:options=>{const runtime=createNativeRuntime(options);runtimes.push(runtime);return runtime;}},
    accounts:{session:token=>token==='alice'?{user:{username:'alice'}}:null},opportunity:{now:()=>at,random:()=>0},request:async(url,options)=>{
      balanceRequests.push({url,authorization:options.headers.Authorization});
      if(url.endsWith('/api/usage/token'))return Response.json({code:true,data:{object:'token_usage',user_quota:{total_available:610000}}});
      if(url.endsWith('/api/status'))return Response.json({success:true,data:{quota_display_type:'CNY',quota_per_unit:500000,usd_exchange_rate:1}});
      throw Error('Legacy ATB provider must not run');
    }});
  const server=http.createServer((req,res)=>void routes(req,res,new URL(req.url,'http://local').pathname));await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`,api=(route,body)=>fetch(base+'/api/assistant/'+route,{headers:{cookie:'__Host-freecamera=alice',...(body?{'Content-Type':'application/json',origin:base.replace('http:','https:')}:{})},...(body?{method:'POST',body:JSON.stringify(body)}:{})});
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await routes.close();provider.closeAllConnections();await new Promise(resolve=>provider.close(resolve));await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
  const initial=await(await api('settings')).json();assert.equal(initial.nativeEnabled,true);assert.equal(initial.nativeModelReady,false);assert.equal(initial.hasApiKey,false);
  const info=await(await api('native/info')).json(),runtime=runtimes[0];
  await runtime.control('credential-set',{ref:'ATB_SYNTHETIC_ROUTE_KEY',value:'synthetic-only'});
  await runtime.control('settings-update',{namespace:'llm-pi-ai',patch:{providers:{fixture:{api:'openai-completions',apiKeyEnv:'ATB_SYNTHETIC_ROUTE_KEY',baseURL:`http://127.0.0.1:${provider.address().port}/v1`,models:[{id:'selected',name:'Selected',contextWindow:65536,maxTokens:1024}],retryPolicy:{mode:'normal',maxRetries:0}}}}});
  await runtime.control('model',{sessionId:info.sessionId,provider:'fixture',model:'selected'});
  await runtime.control('model-default',{provider:'fixture',model:'selected'});
  const settings=await(await api('settings')).json();assert.equal(settings.nativeModelReady,true);assert.equal(settings.nativeModelSelection.model,'selected');assert.equal(settings.hasApiKey,false);
  assert.equal((await(await api('memory')).json()).core.length,1,'seeded account memory is available before the first native turn');
  const chat=await api('chat',{messages:[{role:'user',content:'你好'}],model:'stale-atb-model',stream:true});assert.equal(chat.status,200,await chat.clone().text());assert.match(await chat.text(),/原生selected回复/);
  const wake=await api('wake-replies',{});assert.equal(wake.status,200,await wake.clone().text());assert.deepEqual(await wake.json(),{replies:['我在','你说']});
  const count=requests.length;await api('wake-replies',{});assert.equal(requests.length,count,'wake preparation is cached');
  assert.equal((await(await api('native/info')).json()).sessionId,info.sessionId,'wake acknowledgement preparation must not create/select a conversation');
  assert.equal((await runtime.control('list')).items.length,1,'repeated wake preparation must not create extra sessions');
  assert.ok(requests.some(body=>JSON.stringify(body).includes('他希望被认真倾听')),'account core memory must be injected into the actual native provider request');
  const recall=await api('chat',{messages:[{role:'user',content:'你还记得以前吗？'}]});assert.equal(recall.status,200,await recall.clone().text());
  assert.ok(requests.some(body=>JSON.stringify(body).includes('当前任务仅为内部查找往事')),'private recall must use the selected native model');
  const saved=await api('settings',{scope:'persona',name:'小鲸鱼',prompt:'自然聊天',proactiveChat:true});assert.equal(saved.status,200,await saved.clone().text());
  assert.equal((await(await api('native/info')).json()).origin,info.origin,'save must preserve native editor origin');
  const descriptors=[0,.001,-.001].map(offset=>Array.from({length:128},(_,i)=>Math.sin(i)/10+offset));
  await api('presence',{action:'enroll',name:'本人',descriptors});await api('presence',{action:'settings',enabled:true,cameraId:'fixture',quietEnabled:false,aiOpening:true});
  const presence=await(await api('presence')).json(),claim=await(await api('presence',{action:'claim',revision:presence.revision})).json();assert.equal(claim.claimed,true);
  const opening=await api('chat',{opening:{claimId:claim.claimId,revision:presence.revision}});assert.equal(opening.status,200,await opening.clone().text());assert.equal((await opening.json()).reply,'欢迎回来');
  await api('opportunity',{});at+=91*60000;
  const opportunity=await api('opportunity',{});assert.equal(opportunity.status,200);assert.equal((await opportunity.json()).reply,'今天过得怎么样');
  assert.ok(requests.length>=4);assert.ok(requests.every(body=>body.model==='selected'));
  assert.equal((await(await api('native/events?after=0')).json()).events.filter(event=>event.type==='user').length,2,'auxiliary generation must not become a user chat');
  const balanceChat=await api('chat',{messages:[{role:'user',content:'查询余额测试'}]});assert.equal(balanceChat.status,200,await balanceChat.clone().text());
  assert.ok(requests.some(body=>body.messages.some(m=>m.role==='tool'&&JSON.stringify(m).includes('1.22'))),'spoken balance tool uses the selected provider, even when old ATB credentials are blank');
  assert.ok(balanceRequests.some(item=>item.url===`http://127.0.0.1:${provider.address().port}/api/usage/token`&&item.authorization==='Bearer synthetic-only'));
  const fresh=await(await api('native/new',{})).json();assert.notEqual(fresh.sessionId,info.sessionId);
  const newChat=await api('chat',{messages:[{role:'user',content:'换个新话题'}]});assert.equal(newChat.status,200,await newChat.clone().text());
  assert.ok(JSON.stringify(requests.at(-1)).includes('他希望被认真倾听'),'a genuinely new DSH session still receives the same account core memory');
});
