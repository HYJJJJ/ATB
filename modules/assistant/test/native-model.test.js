import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeModelStream,nativeMessages } from '../server/native/model-adapter.js';
const messages=[{role:'user',id:'u',source:{kind:'user'},content:[{type:'text',text:'查新闻'}]}];
for(const protocol of ['chat','responses'])test(`native ${protocol} streams and keeps arbitrary plugin tool schemas`,async()=>{
  const sent=[],deltas=[];
  const request=async(url,options)=>{
    sent.push({url,payload:JSON.parse(options.body)});
    return new Response(protocol==='chat'?JSON.stringify({choices:[{message:{content:'查到了'}}]}):JSON.stringify({output_text:'查到了'}),{headers:{'Content-Type':'application/json'}});
  };
  for await(const chunk of nativeModelStream({messages,tools:[{name:'custom_market_tool',description:'Fixture',parameters:{type:'object'}}],model:'configured-model'}, {request,current:{baseUrl:'https://fixture.invalid/v1',apiKey:'fixture-only',model:'fixture',protocol},instructions:'角色与记忆',signal:AbortSignal.timeout(1000)}))deltas.push(chunk);
  assert.ok(deltas.some(chunk=>chunk.type==='text-delta'&&chunk.text==='查到了'));
  assert.equal(sent[0].payload.tools[0][protocol==='chat'?'function':'name']?.name||sent[0].payload.tools[0].name,'custom_market_tool');
  assert.ok(JSON.stringify(sent[0].payload).includes('角色与记忆'));
  assert.ok(!JSON.stringify(sent[0].payload).includes('fixture-only'));
});
test('native provider replay retains reasoning and encrypted Responses output',()=>{
  const call={type:'tool-call',id:'c',name:'custom_market_tool',arguments:'{}'};
  const source={kind:'model',replayState:{response:{protocol:'chat',reasoning:'reason'}}};
  assert.equal(nativeMessages([{role:'assistant',source,content:[call]}],'chat')[0].reasoning_content,'reason');
  const output=[{type:'reasoning',id:'r',encrypted_content:'fixture-encrypted'},{type:'function_call',call_id:'c',name:call.name,arguments:'{}'}];
  assert.deepEqual(nativeMessages([{role:'assistant',source:{kind:'model',replayState:{response:{protocol:'responses',output}}},content:[call]}],'responses'),output);
});

for(const protocol of ['chat','responses'])test(`native ${protocol} closes a partial stream when its consumer stops`,{timeout:3000},async()=>{
  let aborted=false,cancelled=false;
  const controller=new AbortController();
  const stream=nativeModelStream({messages,tools:[]},{current:{baseUrl:'https://fixture.invalid/v1',apiKey:'fixture',model:'fixture',protocol},signal:controller.signal,
    request:async(_url,{signal})=>{
      signal.addEventListener('abort',()=>{aborted=true;},{once:true});
      return new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('data: '+JSON.stringify(protocol==='chat'?{choices:[{delta:{content:'这是还没有完成的一句话。'}}]}:{type:'response.output_text.delta',delta:'这是还没有完成的一句话。'})+'\n\n'));},cancel(){cancelled=true;}}),{headers:{'Content-Type':'text/event-stream'}});
    }});
  try{
    await stream.next();
    await Promise.race([stream.return(),new Promise((_,reject)=>setTimeout(()=>reject(Error('consumer return left upstream running')),300))]);
    assert.equal(aborted,true);assert.equal(cancelled,true);
    assert.equal(controller.signal.aborted,false,'cancellation belongs to this stream, not the caller');
  }finally{controller.abort();}
});

for(const protocol of ['chat','responses'])test(`native ${protocol} honors the saved recent conversation limit`,async()=>{
  const history=[];for(let i=0;i<5;i++)history.push({role:'user',id:'u'+i,source:{kind:'user'},content:[{type:'text',text:'question-'+i}]},{role:'assistant',content:[{type:'text',text:'answer-'+i}]});
  history.push({role:'user',id:'latest',source:{kind:'user'},content:[{type:'text',text:'current question'}]});let payload;
  for await(const _ of nativeModelStream({messages:history,tools:[]},{current:{baseUrl:'https://fixture.invalid',apiKey:'fixture',model:'fixture',contextTurns:2,protocol},instructions:'persona',
    request:async(_url,{body})=>{payload=JSON.parse(body);return new Response(JSON.stringify(protocol==='chat'?{choices:[{message:{content:'reply'}}]}:{output_text:'reply'}),{headers:{'Content-Type':'application/json'}});}})){}
  const rows=protocol==='chat'?payload.messages:payload.input;
  assert.deepEqual(rows.filter(m=>m.role==='user').map(m=>m.content),['question-3','question-4','current question']);
});
