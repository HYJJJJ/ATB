import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {nativeProfilePatch} from '../server/native/profile.js';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {chromium} from 'playwright';
import {createAssistantRoutes} from '../server/assistant-routes.js';
import {SESSION_COOKIE} from '../../../server/accounts.js';
import {WorkspaceFiles} from '@deepseek-ai/dsh-api-workspace-files';

test('native profile connects file cards and image previews without directory launch RPCs',()=>{
  const patch=nativeProfilePatch();
  for(const id of ['workspace-files','ui-sidebar-documentpreview'])assert.notEqual(patch.find(r=>r.id===id)?.disabled,true,id);
  assert.equal(patch.find(r=>r.id==='open-in-app')?.disabled,true);
});

test('real DSH displays inline image and opens a delivered image in its preview', {timeout:100000},async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'atb-file-ui-'));
  const image=path.join(directory,'assistant','native',createHash('sha256').update('alice').digest('hex'),'workspace','fixture image.png');
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j8V8AAAAASUVORK5CYII=','base64');
  let browser,server,routes;
  t.after(async()=>{await browser?.close();server?.closeAllConnections();if(server)await new Promise(r=>server.close(r));await routes?.close();await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
  routes=await createAssistantRoutes({dataDir:directory,native:{enabled:true,modelSource:'atb'},accounts:{session:token=>token==='alice'?{user:{username:'alice'}}:null},request:async(_url,{body})=>{
    const payload=JSON.parse(body),used=payload.messages.some(m=>m.role==='tool');
    const message=used?{content:`![Fixture image](<${image}>)`}:{content:null,tool_calls:[{id:'deliver-fixture',type:'function',function:{name:'present',arguments:JSON.stringify({files:[{path:image,description:'Fixture image'}]})}}]};
    return new Response(JSON.stringify({choices:[{message}]}),{headers:{'Content-Type':'application/json'}});
  }});
  server=http.createServer((req,res)=>void routes(req,res,new URL(req.url,'http://local').pathname));
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+server.address().port;
  const api=(name,body)=>fetch(origin+'/api/assistant/'+name,{method:body?'POST':'GET',headers:{Cookie:SESSION_COOKIE+'=alice','Content-Type':'application/json',Origin:origin.replace('http:','https:')},...(body?{body:JSON.stringify(body)}:{})});
  const saved=await api('settings',{provider:'custom',baseUrl:'https://fixture.invalid/v1',apiKey:'synthetic',model:'fixture',name:'Fixture',prompt:'自然聊天',memory:'',memoryMode:'off'});assert.equal(saved.status,200,await saved.text());
  const info=await (await api('native/info')).json();assert.ok(info.url,'native session is ready');
  await writeFile(image,png);
  const reply=await api('chat',{messages:[{role:'user',content:'Show fixture image'}]});const result=await reply.json();assert.equal(reply.status,200,JSON.stringify(result));assert.ok(result.reply?.includes('Fixture image'),JSON.stringify(result));
  browser=await chromium.launch();const page=await browser.newPage();
  await page.goto(info.url);
  await page.getByRole('button',{name:/^(继续|Continue)$/}).click();
  await page.getByText('Show fixture image',{exact:true}).first().click();
  await page.locator('[data-presented-file]').waitFor({timeout:12000}).catch(async error=>{console.log((await page.locator('body').innerText()).slice(-3500));throw error;});
  const host=await page.evaluate(()=>fetch('api/present.host').then(r=>r.json()));assert.equal(typeof host.available,'boolean');assert.equal(typeof host.name,'string');
  assert.equal(await page.getByText('无法读取主机桌面信息',{exact:true}).count(),0);
  await page.waitForFunction(()=>[...document.images].some(img=>img.alt==='Fixture image'&&img.complete&&img.naturalWidth===1));
  await page.locator('[data-presented-file] button').first().click();
  await page.waitForFunction(()=>[...document.images].filter(img=>img.complete&&img.naturalWidth===1).length>=2);
  assert.equal(await page.getByText('无法打开',{exact:true}).count(),0);
});

test('file preview gate permits workspace image bytes and refuses private files and junction escapes',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'atb-preview-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const workspace=path.join(root,'workspace'),privateDir=path.join(root,'private');
  await Promise.all([mkdir(workspace),mkdir(privateDir)]);
  await writeFile(path.join(workspace,'image.png'),Buffer.from([137,80,78,71]));
  await writeFile(path.join(privateDir,'secret.txt'),'fixture-only');
  await symlink(privateDir,path.join(workspace,'escape'),process.platform==='win32'?'junction':'dir');
  const {confineWorkspaceFiles}=await import('../server/native/workspace-files.js');
  const fs=await import('node:fs/promises');
  // Exercise upstream relativePath/locateFile/readBytes; only the filesystem
  // adapter is supplied here, backed by real files and Windows junctions.
  const service=Object.create(WorkspaceFiles.prototype);
  Object.defineProperty(service,'ctx',{value:{fs:{
    resolve:async(file,{cwd=workspace}={})=>({path:await fs.realpath(path.resolve(cwd,file))}),
    lstat:async(file,{cwd})=>{const stat=await fs.lstat(path.resolve(cwd,file));return {type:stat.isFile()?'file':stat.isSymbolicLink()?'symlink':'directory'};},
    stat:async target=>{const stat=await fs.stat(target.path);return {type:stat.isFile()?'file':'directory',size:stat.size,version:'fixture'};},
    processPath:target=>target.path,
    readBytes:target=>fs.readFile(target.path),
  }}});
  service.config={maxFileBytes:1024};
  confineWorkspaceFiles(service,workspace);
  const scope={workspaceRoot:workspace},signal=new AbortController().signal;
  assert.deepEqual((await service.readBytes(scope,'image.png',{},signal)).data,Buffer.from([137,80,78,71]));
  for(const file of ['../private/secret.txt',path.join(privateDir,'secret.txt'),'escape/secret.txt']){
    await assert.rejects(service.readBytes(scope,file,{},signal),/workspace/i);
    await assert.rejects(service.stat(scope,file,signal),/workspace/i);
    await assert.rejects(service.read(scope,file,{},signal),/workspace/i);
    await assert.rejects(async()=>{for await(const item of service.changes(scope,file,signal))void item;},/workspace/i);
  }
  await assert.rejects(service.readBytes(scope,'secret.txt',{baseFile:'../private/base.md'},signal),/workspace/i);
  await assert.rejects(service.search({workspaceRoot:privateDir},{query:'secret'},signal),/workspace/i);
  await mkdir(path.join(workspace,'dir'));
  await writeFile(path.join(workspace,'base.md'),'fixture');
  await writeFile(path.join(workspace,'dir','secret.txt'),'decoy');
  await writeFile(path.join(root,'secret.txt'),'private fixture');
  await symlink(workspace,path.join(workspace,'dir','back'),process.platform==='win32'?'junction':'dir');
  assert.deepEqual((await service.readBytes(scope,'image.png',{baseFile:'dir/back/base.md'},signal)).data,Buffer.from([137,80,78,71]));
  await assert.rejects(service.readBytes(scope,'../secret.txt',{baseFile:'dir/back/base.md'},signal),/workspace/i);
});
