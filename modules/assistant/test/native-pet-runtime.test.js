import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,access,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createNativeHost} from '../server/native/host.js';

test('real dsh-pet chats through native tools and shared history without duplicate memory',{timeout:90000},async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'atb-pet-runtime-'));
  const petPath=fileURLToPath(new URL('../../../native-preview/native-packages/node_modules/dsh-pet',import.meta.url));
  let executions=0,holdReply=false,replyEntered,releaseReply;const events=[];
  const host=createNativeHost({directory,petPath,readBalance:async settings=>{assert.equal(settings.apiKey,'fixture');return {kind:'balance',scope:'account',amounts:[{currency:'CNY',amount:'1.22'}]};},extra:[{id:'fixture-manager',name:fileURLToPath(new URL('./fixtures/native-manager.js',import.meta.url))}],modelSource:'atb',getSettings:()=>({baseUrl:'https://fixture.invalid/v1',apiKey:'fixture',model:'fixture',protocol:'chat'}),
    readImage:async url=>{assert.equal(url,'https://images.example.com/fixture.gif');return {mime:'image/gif',bytes:Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64')};},
    registry:async()=>({definitions:[{name:'fixture_pet',description:'Pet fixture',parameters:{type:'object',properties:{}}}],execute:async()=>{executions++;return {ok:true,result:'工具成功'};}}),
    request:async(_url,{body})=>{const rows=JSON.parse(body).messages;if(holdReply){replyEntered();await new Promise(resolve=>releaseReply=resolve);holdReply=false;}return new Response(JSON.stringify({choices:[{message:rows.some(m=>m.role==='tool')?{content:'已查询：工具成功'}:{content:null,tool_calls:[{id:'pet-fixture-call',type:'function',function:{name:'fixture_pet',arguments:'{}'}}]}}]}),{headers:{'Content-Type':'application/json'}});},
  });host.on('event',event=>events.push(event));
  try{
    const info=await host.info('fixture');
    const admission=await fetch(info.url,{redirect:'manual'}),cookie=admission.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');
    const post=async(url,body)=>{const res=await fetch(info.origin+url,{method:'POST',headers:{cookie,origin:info.origin,'Content-Type':'application/json'},body:JSON.stringify(body)});assert.equal(res.status,200);return res.json();};
    const poll=await host.pet('fixture','poll');assert.equal(poll.installed,true);assert.equal(poll.visible,true);assert.deepEqual(poll.events,[]);
    const image=await post('/dsh-pet-7340/atb/image',{pet:'main',url:'https://images.example.com/fixture.gif'});
    assert.match(image.dataUrl,/^data:image\/gif;base64,R0lG/,'images pass through the authenticated bounded raster reader');
    const workspace=path.join(directory,createHash('sha256').update('fixture').digest('hex'),'workspace');
    const local=path.join(workspace,'fixture image.gif');
    await writeFile(local,Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64'));
    const localImage=await post('/dsh-pet-7340/atb/image',{pet:'main',url:local});
    assert.equal(localImage.dataUrl,image.dataUrl,'local workspace images pass through the same real authenticated pet route');
    const privateImage=path.join(directory,'outside.gif');await writeFile(privateImage,'private');
    const outside=await fetch(info.origin+'/dsh-pet-7340/atb/image',{method:'POST',headers:{cookie,origin:info.origin,'Content-Type':'application/json'},body:JSON.stringify({pet:'main',url:privateImage})});
    assert.equal(outside.status,502,'the route rejects files outside this account workspace');
    assert.equal((await post('/dsh-pet-7340/atb/voice-toggle',{pet:'main'})).ok,true);
    assert.deepEqual((await host.pet('fixture','poll')).events,[{label:'开启／停止语音对话',pet:'main'}]);
    assert.deepEqual((await host.pet('fixture','poll')).events,[],'one click is consumed once');
    await post('/dsh-pet-7340/balance?pet=main&surface=desktop',{});
    const wallet=await fetch(info.origin+'/dsh-pet-7340/state',{headers:{cookie}}).then(r=>r.json());
    assert.match(JSON.stringify(wallet),/1\.22/,'balance menu must use the current ATB/DSH provider balance reader');
    await post('/dsh-pet-7340/menu/click',{owner:'atb-voice',label:'开启／停止语音对话',pet:'main'});
    assert.deepEqual((await host.pet('fixture','poll')).events,[{label:'开启／停止语音对话',pet:'main'}]);
    const answer=await post('/dsh-pet-7340/chat?pet=main&surface=desktop',{text:'测试工具与共享记录'});
    assert.equal(answer.ok,true,JSON.stringify(answer));assert.equal(answer.text,'已查询：工具成功');assert.equal(executions,1);
    const history=await host.conversation('fixture');assert.equal(history.sessionId,info.sessionId);assert.equal(history.messages.at(-2).content,'测试工具与共享记录');assert.equal(history.messages.at(-1).content,answer.text);
    const petHistory=await fetch(info.origin+'/dsh-pet-7340/chat?pet=main',{headers:{cookie}}).then(r=>r.json());assert.equal(petHistory.messages.at(-1).content,answer.text);
    assert.ok(events.some(event=>event.type==='reply'&&event.source==='pet'),'shell must not read pet reply a second time');
    const speech=await host.pet('fixture','poll');assert.equal(speech.speech.length,1);assert.equal((await host.pet('fixture','poll')).speech.length,0);
    await host.pet('fixture','event',{type:'reply',text:'固定测试气泡'});
    const state=await fetch(info.origin+'/dsh-pet-7340/state',{headers:{cookie}}).then(r=>r.json());
    assert.ok(JSON.stringify(state).includes('固定测试气泡'));
    const entries=await import('node:fs/promises').then(fs=>fs.readdir(directory));
    for(const item of entries)await assert.rejects(access(path.join(directory,item,'dsh-pet','memory.json')),{code:'ENOENT'});
    const denied=await fetch(info.origin+'/dsh-pet-7340/chat?pet=main');assert.equal(denied.status,401,'pet endpoints retain DSH authentication');
    const forbidden=await fetch(info.origin+'/dsh-pet-7340/chat?pet=main',{method:'POST',headers:{cookie,origin:'https://other.invalid','Content-Type':'application/json'},body:JSON.stringify({text:'must not run'})});assert.equal(forbidden.status,403);
    await post('/fixture-manager',{method:'setBundleEnabled',args:['dsh-pet',false]});
    assert.equal((await host.pet('fixture','poll')).installed,false,'native plugin disable must remove the adapter service');
    await post('/fixture-manager',{method:'setBundleEnabled',args:['dsh-pet',true]});
    assert.equal((await host.pet('fixture','poll')).installed,true,'native plugin re-enable restores the pet');
    const other=await host.createSession('fixture');
    holdReply=true;const entered=new Promise(resolve=>replyEntered=resolve);
    const late=post('/dsh-pet-7340/chat?pet=main&surface=desktop',{text:'切换前的旧问题'});
    await entered;await host.select('fixture',other.sessionId);releaseReply();
    assert.equal((await late).ok,false,'a reply from the previous session must not appear or play in the newly selected session');
    assert.deepEqual((await host.pet('fixture','poll')).speech,[]);
    await host.select('fixture',info.sessionId);
    assert.equal((await post('/dsh-pet-7340/chat?pet=main&surface=desktop',{text:'已完成待朗读'})).ok,true);
    await host.select('fixture',other.sessionId);
    assert.deepEqual((await host.pet('fixture','poll')).speech,[],'completed speech queued for a previous session must be discarded');
    await host.select('fixture',info.sessionId);holdReply=true;
    const enteredBeforeDisable=new Promise(resolve=>replyEntered=resolve);
    const disabledReply=post('/dsh-pet-7340/chat?pet=main&surface=desktop',{text:'停用前的问题'});
    await enteredBeforeDisable;await post('/fixture-manager',{method:'setBundleEnabled',args:['dsh-pet',false]});
    releaseReply();assert.equal((await disabledReply).ok,false,'disposal must invalidate an in-flight chat, not merely empty the current queue');
    await post('/fixture-manager',{method:'setBundleEnabled',args:['dsh-pet',true]});
    assert.deepEqual((await host.pet('fixture','poll')).speech,[],'re-enable must not replay a pre-disable reply');
  }finally{await host.close();await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});
