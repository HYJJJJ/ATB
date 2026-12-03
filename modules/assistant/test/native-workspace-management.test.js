import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {nativeProfilePatch} from '../server/native/profile.js';
import {createNativeRuntime} from '../server/native/runtime.js';
import {chromium} from 'playwright';
import {fileURLToPath} from 'node:url';

test('native profile keeps directory picking available for user-created workspaces',()=>{
  assert.notEqual(nativeProfilePatch().find(row=>row.id==='directory-picker')?.disabled,true);
});

test('default assistant workspace is protected by identity while ordinary registrations remain removable',async t=>{
  const {protectAssistantWorkspace}=await import('../server/native/workspace-policy.js');
  const rows=new Map([['assistant',{id:'assistant',title:'小鲸鱼'}],['custom',{id:'custom',title:'小鲸鱼'}]]),disposers=[];
  const registry={get:id=>rows.get(id),delete:async id=>rows.delete(id)};
  const original=registry.delete;
  protectAssistantWorkspace({workspaceRegistry:registry,effect:fn=>disposers.push(fn())},rows.get('assistant'));
  rows.get('assistant').title='renamed';
  await assert.rejects(registry.delete('assistant'),/默认.*不能删除/);
  assert.equal(await registry.delete('custom'),true);
  assert.ok(rows.has('assistant'));
  for(const dispose of disposers.reverse())dispose();
  assert.equal(registry.delete,original);
});

test('file previews follow registered workspace roots without exposing siblings or junction targets',async t=>{
  const {confineWorkspaceFiles}=await import('../server/native/workspace-files.js');
  const root=await mkdtemp(path.join(tmpdir(),'atb-workspace-roots-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:5}));
  const home=path.join(root,'assistant'),custom=path.join(root,'project'),privateRoot=path.join(root,'private');
  await Promise.all([home,custom,privateRoot].map(dir=>mkdir(dir)));
  await writeFile(path.join(custom,'example.txt'),'registered project');
  await writeFile(path.join(privateRoot,'private.txt'),'not registered');
  let registered=[{path:home},{path:custom}];
  const service={};
  for(const method of ['read','readBytes','stat','list','search'])service[method]=async(scope,file)=>readFile(path.resolve(scope.workspaceRoot,file),'utf8');
  service.changes=async function*(){};
  confineWorkspaceFiles(service,home,{registeredRoots:()=>registered.map(row=>row.path)});
  const signal=new AbortController().signal;
  assert.equal(await service.read({workspaceRoot:custom},'example.txt',{},signal),'registered project');
  await assert.rejects(service.read({workspaceRoot:custom},'../private/private.txt',{},signal),/workspace/i);
  await assert.rejects(service.read({workspaceRoot:privateRoot},'private.txt',{},signal),/workspace/i);
  registered=[{path:home}];
  await assert.rejects(service.read({workspaceRoot:custom},'example.txt',{},signal),/workspace/i);
});

test('real DSH creates and removes ordinary workspaces, protects the assistant and persists registrations',{timeout:100000},async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'atb-workspaces-ui-')),home=path.join(root,'home'),project=path.join(root,'fixture-project');
  await mkdir(project);await writeFile(path.join(project,'keep.txt'),'workspace files survive removal');
  const options={home,modelSource:'atb',surfaceOrigin:'http://127.0.0.1:12345',models:async()=>[{id:'fixture',name:'fixture'}],tools:async()=>[],execute:async()=>({}),model:async function*(){},
    extra:[{id:'fixture-workspace-picker',name:fileURLToPath(new URL('./fixtures/native-workspace-picker.js',import.meta.url))}]};
  let runtime=createNativeRuntime(options),browser;
  t.after(async()=>{await browser?.close();await runtime.close();await rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
  await runtime.start();
  browser=await chromium.launch();let page=await browser.newPage();page.setDefaultTimeout(12000);
  await page.goto(runtime.url);await page.getByRole('button',{name:/^(继续|Continue)$/}).click();
  const probe=()=>page.evaluate(async()=>{const response=await fetch('/fixture/workspaces');return response.json();});
  const initial=await probe(),assistant=initial.items.find(row=>row.title==='小鲸鱼');assert.ok(assistant);
  assert.equal((await fetch(runtime.origin+'/atb-native/workspaces/policy')).status,401);
  const protectedResult=await page.evaluate(async id=>{const response=await fetch('/fixture/workspaces?delete='+encodeURIComponent(id));return {status:response.status,...await response.json()};},assistant.id);
  assert.equal(protectedResult.status,400);assert.match(protectedResult.error,/不能删除/);
  await page.getByRole('button',{name:/^(添加工作区|Add workspace)$/}).click().catch(async error=>{console.log((await page.locator('body').innerText()).slice(-5000));console.log(await page.getByRole('button').evaluateAll(rows=>rows.map(row=>({text:row.textContent,label:row.getAttribute('aria-label'),title:row.title}))));throw error;});
  const custom=page.locator('[data-row-key^="workspace:"]').filter({hasText:'fixture-project'});
  await custom.waitFor();
  let created=(await probe()).items.find(row=>row.title==='fixture-project');assert.ok(created);
  const session=await runtime.control('create',{workspaceId:created.id});
  assert.equal(path.resolve((await runtime.control('list')).items.find(row=>row.sessionId===session.sessionId).cwd),path.resolve(project));
  const assistantRow=page.locator('[data-row-key="workspace:'+assistant.id+'"]');
  await assistantRow.click({button:'right'});
  await page.getByText(/^(重命名|Rename)$/).first().waitFor();
  assert.equal(await page.getByText(/^(删除工作区|Delete workspace)$/).isVisible(),false);
  await page.keyboard.press('Escape');
  await page.close();await runtime.close();runtime=createNativeRuntime(options);await runtime.start();
  page=await browser.newPage();page.setDefaultTimeout(12000);await page.goto(runtime.url);
  const continueButton=page.getByRole('button',{name:/^(继续|Continue)$/});if(await continueButton.isVisible())await continueButton.click();
  const restored=page.locator('[data-row-key="workspace:'+created.id+'"]');await restored.waitFor();
  assert.ok((await probe()).items.some(row=>row.id===assistant.id));
  await restored.click({button:'right'});await page.getByText(/^(删除工作区|Delete workspace)$/).click();
  const dialog=page.getByRole('dialog',{name:/^(删除工作区|Delete workspace)$/});await dialog.waitFor();
  await dialog.getByRole('button',{name:/^(删除工作区|Delete workspace)$/,exact:true}).click();await restored.waitFor({state:'hidden'});
  assert.ok(!(await probe()).items.some(row=>row.id===created.id));
  assert.equal(await readFile(path.join(project,'keep.txt'),'utf8'),'workspace files survive removal');
  assert.ok((await runtime.control('list')).items.some(row=>row.sessionId===session.sessionId),'session journal remains after removing its workspace');
});
