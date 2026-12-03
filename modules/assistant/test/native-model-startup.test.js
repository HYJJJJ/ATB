import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {parseDocument} from 'yaml';
import {prepareNativeProfile} from '../server/native/profile.js';
import {createNativeRuntime} from '../server/native/runtime.js';

test('a saved legacy imported model can start and rename through native settings without a loader deadlock',{timeout:60000},async()=>{
  const home=await mkdtemp(path.join(tmpdir(),'atb-legacy-model-startup-'));
  const {directory}=await prepareNativeProfile(home);
  const patch=path.join(directory,'cordis.patch.yml');
  const document=parseDocument(await readFile(patch,'utf8'));
  const imported={displayName:'ATB 已有模型',api:'openai-completions',apiKeyEnv:'SYNTHETIC_IMPORT_KEY',baseURL:'https://api.deepseek.com',models:[{id:'synthetic-model',name:'Fixture',contextWindow:65536,maxTokens:8192}]};
  const other={...imported,displayName:'Keep custom name',baseURL:'https://fixture.invalid/v1'};
  document.add({id:'llm-pi-ai',config:{providers:{'atb-imported':imported,fixture:other}}});
  await writeFile(patch,String(document));
  let runtime=createNativeRuntime({home,modelSource:'dsh'});
  try{
    await runtime.start();
    const saved=parseDocument(await readFile(patch,'utf8')).toJSON().find(row=>row.id==='llm-pi-ai').config.providers;
    assert.equal(saved['atb-imported'].displayName,'DeepSeek 官方（ATB 导入）');
    for(const key of ['api','apiKeyEnv','baseURL'])assert.equal(saved['atb-imported'][key],imported[key]);
    assert.equal(saved['atb-imported'].models.length,imported.models.length);
    for(const [key,value]of Object.entries(imported.models[0]))assert.deepEqual(saved['atb-imported'].models[0][key],value);
    assert.deepEqual(saved.fixture,other);
    const session=await runtime.control('create');
    assert.ok(session.sessionId,'native controls are ready after migration');
    await runtime.close();
    runtime=createNativeRuntime({home,modelSource:'dsh'});
    await runtime.start();
    assert.ok((await runtime.control('list')).items.some(row=>row.sessionId===session.sessionId),'restart preserves the same conversation');
  }finally{
    await runtime.close();
    await rm(home,{recursive:true,force:true,maxRetries:8,retryDelay:100});
  }
});
