import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {fileURLToPath} from 'node:url';
import {parse} from 'yaml';
import {prepareNativeProfile} from '../server/native/profile.js';
import {createNativeRuntime} from '../server/native/runtime.js';

const bundle='@deepseek-ai/dsh-experimental-plugin-market-bundle';
const catalog='https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json';

test('market discovery bootstraps once and later disabled service and index edits survive restart',async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'atb-market-profile-'));
  t.after(()=>rm(home,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const {directory}=await prepareNativeProfile(home),manifestFile=path.join(directory,'package.json'),patchFile=path.join(directory,'cordis.patch.yml');
  const manifest=JSON.parse(await readFile(manifestFile,'utf8'));
  assert.ok(manifest.dsh.profile.bundles.includes(bundle),'official market service bundle must be available');
  assert.deepEqual(parse(await readFile(patchFile,'utf8')).find(row=>row.id==='plugin-market').config.indexes,[catalog]);
  manifest.dsh.profile.bundles=manifest.dsh.profile.bundles.filter(name=>name!==bundle);
  await writeFile(manifestFile,JSON.stringify(manifest));
  const edited='- id: plugin-market\n  disabled: true\n  config:\n    indexes: []\n    fetchTimeoutMs: 2345\n';
  await writeFile(patchFile,edited);
  await prepareNativeProfile(home);
  assert.equal(await readFile(patchFile,'utf8'),edited);
  assert.ok(!JSON.parse(await readFile(manifestFile,'utf8')).dsh.profile.bundles.includes(bundle));
});

test('market bootstrap preserves an existing service row and custom index configuration',async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'atb-market-existing-'));
  t.after(()=>rm(home,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const {directory}=await prepareNativeProfile(home),manifestFile=path.join(directory,'package.json'),patchFile=path.join(directory,'cordis.patch.yml');
  const manifest=JSON.parse(await readFile(manifestFile,'utf8'));delete manifest.dsh.atbMarketBootstrap;
  await writeFile(manifestFile,JSON.stringify(manifest));
  const edited='- insert:\n    - id: plugin-market\n      name: "@deepseek-ai/dsh-plugin-market"\n      disabled: true\n      config:\n        indexes: ["https://example.invalid/custom.json"]\n        fetchTimeoutMs: 2345\n';
  await writeFile(patchFile,edited);
  await prepareNativeProfile(home);
  assert.equal(await readFile(patchFile,'utf8'),edited);
});

test('creator conversation discovers a capability and respects an explicitly chosen approval policy',{timeout:100000},async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'atb-market-discovery-')),inputs=[],events=[];
  let fetches=0;
  const server=http.createServer((req,res)=>{
    fetches++;assert.equal(req.url,'/catalog.json');
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({format:1,title:'Fixture capability catalog',plugins:[{name:'atb-fixture-translation',title:'Translation tool',description:'Translate requested text',metadata:{keywords:['translation','翻译']},versions:[{version:'1.2.3',publishTimestamp:1700000000,source:{type:'npm'},engines:{dsh:'>=0.2.2-rc.1'}}]}]}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const index=`http://127.0.0.1:${server.address().port}/catalog.json`;
  const {directory}=await prepareNativeProfile(home);
  // The user has already chosen a catalog. Starting a conversation must retain it.
  await writeFile(path.join(directory,'cordis.patch.yml'),`- id: plugin-market\n  config:\n    indexes: [${JSON.stringify(index)}]\n`);
  const runtime=createNativeRuntime({home,modelSource:'atb',models:async()=>[{id:'configured-model',name:'Fixture'}],tools:async()=>[],
    extra:[{id:'fixture-market-approval',name:fileURLToPath(new URL('./fixtures/native-market-approval.js',import.meta.url))}],
    async *model(input){
      inputs.push(input);
      const results=input.messages.filter(message=>message.role==='tool');
      const lastUser=input.messages.findLast(message=>message.role==='user'&&message.source?.kind==='user')?.content?.map(block=>block.text||'').join('');
      const writes=lastUser==='停用时间插件';
      const already=results.some(message=>JSON.stringify(message).includes(writes?'manager-write':'market-search'));
      let block;
      if(!input.tools?.some(tool=>tool.name==='plugin_market'))block={type:'text',text:'missing-market'};
      else if(writes&&!already)block={type:'tool-call',id:'manager-write',name:'plugin_manager',arguments:JSON.stringify({action:'set_plugin',target:'time-context',enabled:false})};
      else if(writes)block={type:'text',text:'manager-approval-result'};
      else if(!results.some(message=>JSON.stringify(message).includes('market-indexes')))block={type:'tool-call',id:'market-indexes',name:'plugin_market',arguments:JSON.stringify({action:'list_indexes'})};
      else if(!already)block={type:'tool-call',id:'market-search',name:'plugin_market',arguments:JSON.stringify({action:'list_plugins',target:index,query:'translation'})};
      else block={type:'text',text:'market-capability-found'};
      yield {type:'block-start',index:0,blockType:block.type};
      yield {type:'block-end',index:0,block};
      yield {type:'finish',reason:{kind:block.type==='tool-call'?'tool-calls':'stop'}};
    }});
  try{
    runtime.on('notification',event=>events.push(event));
    await runtime.start();
    await runtime.control('settings-update',{namespace:'permission',patch:{defaultPreset:'workspace-write'}});
    const {sessionId}=await runtime.control('create',{});
    const prompt=async text=>{await runtime.control('prompt',{sessionId,content:[{type:'text',text}]});assert.equal((await runtime.control('wait',{sessionId,timeoutMs:20000})).reason,'idle');};
    await prompt('寻找能够翻译文字的插件');
    assert.ok(inputs.some(input=>input.tools?.some(tool=>tool.name==='plugin_market')),'market tool must reach this atb conversation');
    assert.ok(inputs.some(input=>input.tools?.some(tool=>tool.name==='plugin_manager')),'native manager tool must reach the same conversation');
    assert.ok(inputs.some(input=>JSON.stringify(input.messages).includes('atb-fixture-translation@1.2.3')),'native search result must return the matching capability and exact install target');
    assert.equal(fetches,1,'market tools fetch only the configured local catalog');
    await prompt('停用时间插件');
    const audit=JSON.stringify(events);
    assert.match(audit,/approval\/asked/);assert.match(audit,/approval\/decided/);assert.match(audit,/rejected/);
    const file=await readFile(path.join(directory,'cordis.patch.yml'),'utf8');
    assert.ok(!parse(file).some(row=>row.id==='time-context'&&row.disabled),'rejected native manager writes must not change the profile');
  }finally{
    await runtime.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
    await rm(home,{recursive:true,force:true,maxRetries:8,retryDelay:100});
  }
});
