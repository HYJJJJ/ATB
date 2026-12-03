import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,mkdir,writeFile,readFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNativeRuntime } from '../server/native/runtime.js';
import {compactionBundle} from '../server/native/compaction-profile.js';

test('real native package manager installs a bundle, market toggles it and Skills enter model context',{timeout:150000},async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'atb-native-market-')),bundle=path.join(home,'fixture-bundle'),inputs=[];
  const marketPath=fileURLToPath(new URL('../../../native-preview/native-packages/node_modules/dshmarket',import.meta.url));
  await mkdir(bundle,{recursive:true});
  await writeFile(path.join(bundle,'package.json'),JSON.stringify({name:'atb-fixture-bundle',version:'1.0.0',type:'module',main:'index.js',dsh:{bundle:{patch:'./cordis.patch.yml'}}}));
  await writeFile(path.join(bundle,'cordis.patch.yml'),'- insert:\n    - id: atb-fixture-bundle\n      name: atb-fixture-bundle\n');
  await writeFile(path.join(bundle,'index.js'),"export const name='atb-fixture-bundle';export const inject=['tools'];export function apply(ctx){ctx.tools.register({name:'fixture_installed',description:'Installed fixture',parameters:{type:'object',properties:{}},output:{schema:{},render:(_a,r)=>[{type:'text',text:r}]},execute:async()=> 'installed-result'});}");
  const skillDir=path.join(home,'skills','fixture-skill');await mkdir(skillDir,{recursive:true});
  await writeFile(path.join(skillDir,'SKILL.md'),'---\nname: fixture-skill\ndescription: A synthetic installed skill for verification\n---\nUse the installed fixture tool when requested.');
  const runtime=createNativeRuntime({home,modelSource:'atb',marketPath,models:async()=>[{id:'configured-model',name:'Fixture'}],tools:async()=>[],extra:[{id:'fixture-manager',name:fileURLToPath(new URL('./fixtures/native-manager.js',import.meta.url))}],
    async *model(input){
      inputs.push(input);const called=input.messages.some(m=>m.role==='tool'),available=input.tools.some(tool=>tool.name==='fixture_installed');
      const block=available&&!called?{type:'tool-call',id:'fixture-call',name:'fixture_installed',arguments:'{}'}:{type:'text',text:called?'installed-result':'no-installed-tool'};
      yield {type:'block-start',index:0,blockType:block.type};yield {type:'block-end',index:0,block};yield {type:'finish',reason:{kind:block.type==='tool-call'?'tool-calls':'stop'}};
    }});
  try{
    await runtime.start();
    const admission=await fetch(runtime.url,{redirect:'manual'}),cookie=admission.headers.getSetCookie().map(row=>row.split(';')[0]).join('; ');
    const post=async(endpoint,value)=>{const response=await fetch(runtime.origin+endpoint,{method:'POST',headers:{cookie,origin:runtime.origin,'Content-Type':'application/json'},body:JSON.stringify(value),signal:AbortSignal.timeout(90000)});const result=await response.json();assert.equal(response.status,200,JSON.stringify(result));return result;};
    // The host supplies its pinned base/web packages. This fixture installs only
    // its local package, so testing never downloads/reinstalls the host tree.
    const manifestFile=path.join(home,'profiles','atb-native','package.json'),manifest=JSON.parse(await readFile(manifestFile,'utf8'));manifest.dependencies={};await writeFile(manifestFile,JSON.stringify(manifest));
    const installed=await post('/fixture-manager',{method:'installBundle',args:[bundle]});
    assert.equal(installed.application,'applied',JSON.stringify(installed));
    const compatible=JSON.parse(await readFile(path.join(home,'profiles','atb-native','node_modules',compactionBundle,'cordis.patch.json'),'utf8'));
    assert.ok(compatible.some(row=>row.id==='preset-cordis'),'package installation must retain deployment compaction defaults');
    const {sessionId}=await runtime.control('create',{});
    const prompt=async()=>{await runtime.control('prompt',{sessionId,content:[{type:'text',text:'验证已安装工具和技能'}]});assert.equal((await runtime.control('wait',{sessionId,timeoutMs:20000})).reason,'idle');};
    await prompt();assert.ok(inputs.some(input=>input.tools.some(tool=>tool.name==='fixture_installed')));assert.ok(inputs.some(input=>JSON.stringify(input.messages).includes('installed-result')));
    assert.ok(inputs.some(input=>JSON.stringify(input.messages).includes('fixture-skill')),'native Skill catalog reaches model context');
    await post('/dsh-market/toggle',{name:'atb-fixture-bundle',enabled:false});
    inputs.length=0;await prompt();assert.ok(inputs.every(input=>!input.tools.some(tool=>tool.name==='fixture_installed')));
    await post('/dsh-market/toggle',{name:'atb-fixture-bundle',enabled:true});inputs.length=0;await prompt();assert.ok(inputs.some(input=>input.tools.some(tool=>tool.name==='fixture_installed')));
    const removed=await post('/dsh-market/uninstall',{name:'atb-fixture-bundle'});assert.equal(removed.ok,true,JSON.stringify(removed));
    inputs.length=0;await prompt();assert.ok(inputs.every(input=>!input.tools.some(tool=>tool.name==='fixture_installed')));
  }finally{await runtime.close();await rm(home,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});
