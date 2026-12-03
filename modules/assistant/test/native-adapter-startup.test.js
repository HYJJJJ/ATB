import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';

for(const mode of ['atb','dsh'])test(`native ${mode} adapter registration precedes asynchronous profile initialization`,async()=>{
  const source=(await readFile(new URL('../server/native/plugin.js',import.meta.url),'utf8')).replace(/^import .*;\r?$/gm,'').replace(/^export /gm,'');
  const registrations=[],module={exports:{}};
  const context={systemPrompt:{section(){},getSectionOrder:()=>0},llm:{registerAdapter:providers=>registrations.push(Array.from(providers))}};
  runInNewContext(source+'\nmodule.exports=apply;',{
    module,process:{env:{ATB_DSH_MODEL_SOURCE:mode}},confineWorkspaceFiles(){},imagePresentationInstructions:'fixture',
    installModelDefault:()=>({ready:new Promise(()=>{})}),LlmAdapter:class{},fetch(){throw Error('Registration must not call a provider');},
  });
  // Keep profile initialization pending: an SDK-selected model must already
  // have its adapter, even while settings or workspace loading is delayed.
  module.exports(context).catch(()=>{});
  assert.deepEqual(registrations,mode==='atb'?[['atb']]:[]);
});
