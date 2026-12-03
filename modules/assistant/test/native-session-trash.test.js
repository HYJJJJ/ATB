import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createNativeRuntime} from '../server/native/runtime.js';
import {createNativeHost} from '../server/native/host.js';
import {chromium} from 'playwright';
import {fileURLToPath} from 'node:url';

test('real DSH recoverable deletion hides a session, refuses stale use, and survives restart',{timeout:100000},async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'atb-session-trash-'));
  const options={home,modelSource:'atb',models:async()=>[{id:'fixture',name:'fixture'}],tools:async()=>[],execute:async()=>({}),model:async function*(){}};
  let runtime=createNativeRuntime(options);
  try{
    await runtime.start();
    const first=await runtime.control('create',{}),second=await runtime.control('create',{});
    await runtime.control('trash-session',{sessionId:first.sessionId});
    assert.ok(!(await runtime.control('list')).items.some(row=>row.sessionId===first.sessionId));
    assert.ok((await runtime.control('list')).items.some(row=>row.sessionId===second.sessionId));
    const trash=await runtime.control('session-trash');
    assert.equal(trash.items[0].sessionId,first.sessionId);
    await assert.rejects(runtime.control('prompt',{sessionId:first.sessionId,text:'stale fixture'}),/回收站/);
    await assert.rejects(runtime.control('state',{sessionId:first.sessionId}),/回收站/);
    await runtime.close();runtime=createNativeRuntime(options);await runtime.start();
    assert.ok(!(await runtime.control('list')).items.some(row=>row.sessionId===first.sessionId),'restart must not resurrect the row');
    assert.equal((await runtime.control('session-trash')).items.length,1);
    await runtime.control('restore-session',{sessionId:first.sessionId});
    assert.ok((await runtime.control('list')).items.some(row=>row.sessionId===first.sessionId));
    assert.equal((await runtime.control('session-trash')).items.length,0);
    assert.equal((await runtime.control('state',{sessionId:first.sessionId})).running,false);
    assert.equal(JSON.parse(await readFile(path.join(home,'atb-session-trash.json'),'utf8')).items.length,0);
  }finally{await runtime.close();await rm(home,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});

test('real native menu deletes the selected fixture session and recovers it from the sidebar',{timeout:100000},async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'atb-trash-ui-'));let runtime,browser;
  const host=createNativeHost({directory,modelSource:'atb',surfaceOrigin:'http://127.0.0.1:12345',getSettings:()=>({model:'fixture',baseUrl:'https://fixture.invalid/v1',apiKey:'synthetic'}),registry:async()=>({definitions:[]}),
    extra:[{id:'fixture-trash-probe',name:fileURLToPath(new URL('./fixtures/native-session-trash.js',import.meta.url))}],
    runtimeFactory:options=>(runtime=createNativeRuntime(options)),
    request:async()=>new Response(JSON.stringify({choices:[{message:{content:'合成回收站测试'}}]}),{headers:{'Content-Type':'application/json'}})});
  try{
    const initial=await host.info('fixture');await host.run('fixture',{text:'隔离删除测试'});
    browser=await chromium.launch();const page=await browser.newPage();const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.goto(initial.url);await page.getByRole('button',{name:/^(继续|Continue)$/}).click();
    const probe=action=>page.evaluate(async action=>{const response=await fetch('/fixture/session-trash'+action);return {status:response.status,...await response.json()};},action);
    const searchable=await probe('?action=enable-search');assert.equal(searchable.status,200,JSON.stringify(searchable));assert.ok(searchable.search.items.some(row=>row.sessionId===initial.sessionId));
    assert.equal((await fetch(runtime.origin+'/atb-native/sessions/trash')).status,401,'unauthenticated callers cannot list trashed metadata');
    const forbidden=await page.context().request.post(runtime.origin+'/atb-native/sessions/trash',{headers:{Origin:'https://cross-origin.invalid'},data:{action:'delete',sessionId:initial.sessionId}});
    assert.equal(forbidden.status(),403,'cross-origin mutations must fail');
    const row=page.locator('[data-row-key="session:'+initial.sessionId+'"]');await row.waitFor();await row.click();
    await row.click({button:'right'});await page.getByText('删除会话',{exact:true}).click({timeout:8000}).catch(async error=>{console.log((await page.locator('body').innerText()).slice(-5000));throw error;});
    const dialog=page.getByRole('dialog',{name:'删除会话'});await dialog.waitFor();
    assert.ok((await dialog.innerText()).includes('工作区文件会保留'));
    await dialog.getByRole('button',{name:'移入回收站',exact:true}).click();
    await dialog.waitFor({state:'hidden'});await row.waitFor({state:'hidden'});
    const after=await host.info('fixture');assert.notEqual(after.sessionId,initial.sessionId,'host selection must advance before returning delete success');
    await assert.rejects(host.select('fixture',initial.sessionId),/不存在/);
    assert.equal((await runtime.control('session-trash')).items.length,1);
    assert.equal((await probe('')).search.items.length,0,'content search must hide deleted sessions');
    assert.equal((await probe('?action=unarchive&id='+initial.sessionId)).status,400,'old archive controls cannot bypass the trash guard');
    await page.getByRole('button',{name:'会话回收站',exact:true}).click();
    const trash=page.getByRole('dialog',{name:'会话回收站'});await trash.getByRole('button',{name:'恢复',exact:true}).click();
    await trash.getByText('回收站为空。',{exact:true}).waitFor();await trash.getByRole('button',{name:'关闭',exact:true}).click();
    await row.waitFor();await host.select('fixture',initial.sessionId);
    const history=await host.conversation('fixture');assert.ok(history.messages.some(row=>row.content==='隔离删除测试'),'the journal remains intact');
    assert.ok((await probe('')).search.items.some(row=>row.sessionId===initial.sessionId));
    await probe('?action=archive&id='+initial.sessionId);
    await runtime.control('trash-session',{sessionId:initial.sessionId});
    await runtime.control('restore-session',{sessionId:initial.sessionId});
    assert.ok((await probe('')).archived.includes(initial.sessionId),'restoring a previously archived session preserves its archive state');
    const blank=(await page.locator('[data-row-key^="session:"][aria-selected="true"]').getAttribute('data-row-key')).slice('session:'.length);
    await host.select('fixture',blank);
    await page.getByRole('button',{name:'删除当前会话',exact:true}).click();
    await page.getByRole('dialog',{name:'删除会话'}).getByRole('button',{name:'移入回收站',exact:true}).click();
    await page.getByRole('dialog',{name:'删除会话'}).waitFor({state:'hidden'});
    assert.ok((await runtime.control('session-trash')).items.some(row=>row.sessionId===blank),'blank conversations also have an explicit delete entry');
    assert.notEqual((await host.info('fixture')).sessionId,initial.sessionId,'replacement must not select a still-archived session');
    assert.deepEqual(errors,[]);
  }finally{await browser?.close();await host.close();await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});

test('deleting a running synthetic session stops its active turn and advances host selection',{timeout:70000},async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'atb-trash-running-'));let runtime,started;
  const began=new Promise(resolve=>{started=resolve;});
  const host=createNativeHost({directory,modelSource:'atb',getSettings:()=>({model:'fixture',baseUrl:'https://fixture.invalid/v1',apiKey:'synthetic'}),registry:async()=>({definitions:[]}),runtimeFactory:options=>(runtime=createNativeRuntime(options)),
    request:async(_url,{signal})=>{started();return new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('data: '+JSON.stringify({choices:[{delta:{content:'合成未完成回复'}}]})+'\n\n'));signal.addEventListener('abort',()=>{try{controller.error(signal.reason);}catch{}},{once:true});}}),{headers:{'Content-Type':'text/event-stream'}});}});
  try{
    const before=await host.info('fixture'),turn=host.run('fixture',{text:'运行中删除夹具'});turn.catch(()=>{});await began;
    await runtime.control('trash-session',{sessionId:before.sessionId});
    await assert.rejects(turn);
    assert.notEqual((await host.info('fixture')).sessionId,before.sessionId);
    assert.equal((await runtime.control('session-trash')).items[0].sessionId,before.sessionId);
    await runtime.control('restore-session',{sessionId:before.sessionId});
    assert.equal((await runtime.control('state',{sessionId:before.sessionId})).running,false);
  }finally{await host.close();await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});
