import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp,mkdir,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import createModule from '../server/index.js';
import { loadModules } from '../../../server/modules.js';

async function fixture(t){
  const calls=[];const controller={status:async()=>({monitors:[],cableDetectionAvailable:false}),switchInput:async args=>{calls.push(args);return {accepted:true};},close:async()=>{}};
  const accounts={record:{username:'owner'},session:token=>token==='valid'?{user:{username:'owner',role:'admin'}}:null};
  const instance=await createModule({accounts,hardwareController:controller});
  const server=http.createServer(async(req,res)=>{if(!await instance.handle(req,res,new URL(req.url,'http://localhost').pathname)){res.writeHead(404);res.end();}});
  server.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
  t.after(async()=>{await instance.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  return {calls,instance,origin:`http://127.0.0.1:${server.address().port}`};
}
test('hardware APIs enforce login and same-origin JSON writes',async t=>{
  const f=await fixture(t),url=f.origin+'/api/hardware/monitors';
  assert.equal((await fetch(url)).status,401);
  const headers={Cookie:'__Host-freecamera=valid'};
  assert.equal((await fetch(url,{headers})).status,200);
  assert.equal((await fetch(f.origin+'/api/hardware/input',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:'{"target":"xbox"}'})).status,403);
  const response=await fetch(f.origin+'/api/hardware/input',{method:'POST',headers:{...headers,Origin:f.origin,'Content-Type':'application/json'},body:'{"target":"xbox"}'});
  assert.equal(response.status,200);assert.deepEqual(f.calls,[{target:'xbox'}]);
});
test('module tools use the same controller and validate arguments and ownership',async t=>{
  const f=await fixture(t),tools=f.instance.assistantTools('owner');
  assert.deepEqual(tools.definitions.map(d=>d.name),['monitor_status','monitor_input']);
  const result=await tools.execute({name:'monitor_input',arguments:'{"target":"xbox"}'});
  assert.equal(result.ok,true);assert.deepEqual(f.calls,[{target:'xbox'}]);
  assert.equal((await tools.execute({name:'monitor_input',arguments:'{"target":"xbox","monitor":"secondary"}'})).ok,false);
  assert.equal((await tools.execute({name:'monitor_input',arguments:'{"target":"xbox","command":"reset"}'})).ok,false);
  assert.equal(f.calls.length,1);assert.equal(f.instance.assistantTools('other').definitions.length,0);
});
test('core exposes tools only from discovered modules and removes them on close',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'atb-module-tools-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const moduleDir=path.join(dir,'example');await mkdir(path.join(moduleDir,'public'),{recursive:true});
  await writeFile(path.join(moduleDir,'module.json'),JSON.stringify({id:'example',apiVersion:1,name:'Example',description:'test',version:'1',entry:'/modules/example/',server:'index.mjs',assets:{'/modules/example/':'public/index.html'}}));
  await writeFile(path.join(moduleDir,'public/index.html'),'test');
  await writeFile(path.join(moduleDir,'index.mjs'),`export default async()=>({assistantTools:owner=>({definitions:[{name:'example_tool',parameters:{type:'object'}}],execute:async()=>({owner})})});`);
  const modules=await loadModules({modulesDir:dir,context:{}});t.after(()=>modules.close());
  const tools=await modules.tools('owner');assert.equal(tools.definitions[0].name,'example_tool');assert.equal((await tools.execute({name:'example_tool'})).owner,'owner');
  await modules.close();assert.equal((await modules.tools('owner')).definitions.length,0);
  assert.equal((await tools.execute({name:'example_tool'})).ok,false);
});
