import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createAssistantRoutes} from '../server/assistant-routes.js';

for(const modelSource of ['atb','dsh'])test(`${modelSource} sends the saved active persona and refreshes it in the same native session`,{timeout:90000},async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'atb-persona-')),requests=[];
  const answer=payload=>{
    requests.push(payload);
    return {content:'Synthetic persona reply'};
  };
  const provider=http.createServer(async(req,res)=>{
    const parts=[];for await(const part of req)parts.push(part);
    const message=answer(JSON.parse(Buffer.concat(parts)));
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',created:1,model:'fixture',choices:[{index:0,delta:{role:'assistant',content:message.content},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
  });
  await new Promise(resolve=>provider.listen(0,'127.0.0.1',resolve));
  let routes,server;
  t.after(async()=>{
    server?.closeAllConnections();if(server)await new Promise(resolve=>server.close(resolve));
    await routes?.close();provider.closeAllConnections();await new Promise(resolve=>provider.close(resolve));
    await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});
  });
  // The public model-settings form requires a public HTTPS endpoint. Seed only
  // this isolated fixture's model address so native providers use our local stub.
  await mkdir(path.join(directory,'assistant'));
  await writeFile(path.join(directory,'assistant','settings.json'),JSON.stringify({provider:'custom',baseUrl:'http://127.0.0.1:'+provider.address().port+'/v1',apiKey:'synthetic',model:'fixture',protocol:'chat',memory:'',memoryMode:'off'}));
  routes=await createAssistantRoutes({dataDir:directory,native:{enabled:true,modelSource},accounts:{session:token=>token==='fixture'?{user:{username:'fixture'}}:null},
    request:async(_url,{body})=>new Response(JSON.stringify({choices:[{message:answer(JSON.parse(body))}]}),{headers:{'Content-Type':'application/json'}})});
  server=http.createServer((req,res)=>void routes(req,res,new URL(req.url,'http://localhost').pathname));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  const api=async(endpoint,body)=>{
    const response=await fetch(base+'/api/assistant/'+endpoint,{method:body?'POST':'GET',headers:{cookie:'__Host-freecamera=fixture',origin:base.replace('http:','https:'),'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
    const value=await response.json();assert.equal(response.status,200,JSON.stringify(value));return value;
  };
  await api('settings',{scope:'persona',name:'Role A',prompt:'PERSONA_A_MARKER\nUse short sentences. {{literal_persona}}'});
  const roleA=(await api('settings')).activePersonaPresetId;
  const session=(await api('native/info')).sessionId;
  const speak=async(marker,expected,absent)=>{
    const result=await api('chat',{messages:[{role:'user',content:marker}],fromVoice:true});
    assert.equal(result.reply,'Synthetic persona reply');
    const input=requests.findLast(payload=>payload.messages.some(m=>m.role==='user'&&JSON.stringify(m.content).includes(marker)));
    assert.ok(input,'provider received current user message');
    const system=input.messages.filter(m=>m.role==='system').map(m=>typeof m.content==='string'?m.content:JSON.stringify(m.content)).join('\n');
    assert.ok(system.includes(expected),'complete active persona is in actual provider system input');
    assert.ok(!system.includes(absent),'previous persona is absent from effective system input');
    assert.equal((await api('native/info')).sessionId,session,'role changes keep the existing conversation');
  };
  await speak('PERSONA_FIRST','PERSONA_A_MARKER\nUse short sentences. {{literal_persona}}','PERSONA_B_MARKER');
  await api('settings',{scope:'persona',name:'Role B',prompt:'PERSONA_B_MARKER'});
  await speak('PERSONA_SECOND','PERSONA_B_MARKER','PERSONA_A_MARKER');
  await api('settings',{scope:'personaPreset',action:'select',id:roleA});
  await speak('PERSONA_SWITCH_BACK','PERSONA_A_MARKER\nUse short sentences. {{literal_persona}}','PERSONA_B_MARKER');
  await api('settings',{scope:'persona',name:'Role A',prompt:'PERSONA_A_EDITED_MARKER'});
  await speak('PERSONA_EDITED','PERSONA_A_EDITED_MARKER','PERSONA_A_MARKER');
});
