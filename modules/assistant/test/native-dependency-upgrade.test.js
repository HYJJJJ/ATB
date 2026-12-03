import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,symlink,realpath,readdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {prepareNativeProfile} from '../server/native/profile.js';
import {composeEntries} from '@deepseek-ai/dsh-app-boot';
import {compactionBundle} from '../server/native/compaction-profile.js';
import {createNativeRuntime} from '../server/native/runtime.js';

for(const linked of [false,true])test(`installed older core bundles cannot shadow the host after upgrade (${linked?'junction':'directory'})`,{timeout:55000},async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'atb-installed-core-'));
  let runtime;
  t.after(async()=>{await runtime?.close();await rm(home,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
  const profile=path.join(home,'profiles','atb-native'),require=createRequire(import.meta.url);
  for(const name of ['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app']){
    const target=path.join(profile,'node_modules',name),old=linked?path.join(home,'old',name):target;
    await mkdir(old,{recursive:true});
    await writeFile(path.join(old,'package.json'),JSON.stringify({name,version:'0.0.0-old-fixture',dsh:{bundle:{patch:'./cordis.patch.yml'}}}));
    await writeFile(path.join(old,'cordis.patch.yml'),'[]\n');
    if(linked){await mkdir(path.dirname(target),{recursive:true});await symlink(old,target,process.platform==='win32'?'junction':'dir');}
  }
  const custom=path.join(profile,'node_modules','user-plugin');await mkdir(custom,{recursive:true});await writeFile(path.join(custom,'keep.txt'),'user-plugin-stays');
  await prepareNativeProfile(home);
  for(const name of ['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app'])assert.equal(await realpath(path.join(profile,'node_modules',name)),await realpath(path.dirname(require.resolve(name+'/package.json'))),'runtime must load the compatible installed host bundle');
  assert.equal(await readFile(path.join(custom,'keep.txt'),'utf8'),'user-plugin-stays');
  const backups=path.join(profile,'.atb-managed-backups'),saved=await readdir(backups);
  assert.equal(saved.length,2,'both previous bundle entries remain available for rollback');
  for(const entry of saved)assert.equal(JSON.parse(await readFile(path.join(backups,entry,'package.json'),'utf8')).version,'0.0.0-old-fixture');
  await prepareNativeProfile(home);assert.deepEqual(await readdir(backups),saved,'repeated startup must not accumulate backups');
  runtime=createNativeRuntime({home});
  await runtime.start();assert.equal((await fetch(runtime.url,{redirect:'manual'})).status,303,'upgraded assistant actually admits its web client');
});

test('reopening an older profile aligns managed DSH bundles and preserves user plugin settings',async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'atb-dsh-upgrade-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const {directory}=await prepareNativeProfile(home);
  const manifestFile=path.join(directory,'package.json');
  const manifest=JSON.parse(await readFile(manifestFile,'utf8'));
  manifest.dependencies['@deepseek-ai/dsh-base']='0.1.7-rc.2';
  manifest.dependencies['@deepseek-ai/dsh-web-app']='0.1.7-rc.2';
  manifest.dependencies['example-user-plugin']='1.2.3';
  manifest.dsh.profile.bundles.push('example-user-plugin');
  await writeFile(manifestFile,JSON.stringify(manifest));
  const patchFile=path.join(directory,'cordis.patch.yml');
  const patch=await readFile(patchFile,'utf8');
  const modulePackage=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
  await prepareNativeProfile(home);
  const updated=JSON.parse(await readFile(manifestFile,'utf8'));
  for(const name of ['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app']) {
    assert.equal(updated.dependencies[name],modulePackage.dependencies['@deepseek-ai/dsh-sdk-client']);
  }
  assert.equal(updated.dependencies['example-user-plugin'],'1.2.3');
  assert.deepEqual(updated.dsh,manifest.dsh);
  assert.equal(await readFile(patchFile,'utf8'),patch);
  await prepareNativeProfile(home);
  assert.deepEqual(JSON.parse(await readFile(manifestFile,'utf8')),updated);
});

test('older profiles receive compaction budgets for 64K models and preserve later user policies',async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'atb-dsh-budget-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const {directory}=await prepareNativeProfile(home);
  const file=path.join(directory,'cordis.patch.yml');
  await writeFile(file,'- id: speech-to-text\n  config: {language: en}\n');
  await prepareNativeProfile(home);
  const rows=JSON.parse(await readFile(path.join(directory,'node_modules',compactionBundle,'cordis.patch.json'),'utf8'));
  const preset=structuredClone(rows.find(row=>row.id==='preset-cordis'));
  const policy=preset.config.plugins.find(row=>row.id==='compaction').config.find(row=>row.id==='compaction-basic');
  assert.ok(policy,'existing accounts need a compatible default budget');
  assert.ok(65536-8192-policy.config.headroomTokens>65536*.16);
  assert.ok(policy.config.maxTokens>0&&policy.config.maxTokens<=8192);
  assert.notEqual(policy.config.auto,false,'automatic context compaction remains enabled');
  policy.config={headroomTokens:8192,maxTokens:2048,modelPolicies:[{provider:'local',model:'small',headroomTokens:512,maxTokens:512}]};
  policy.disabled=true;
  const edited=JSON.stringify([preset]);
  await writeFile(file,edited);
  await prepareNativeProfile(home);
  assert.equal(await readFile(file,'utf8'),edited,'explicit user enable and budget policies must remain unchanged');
  const effective=composeEntries([[{insert:rows}],[JSON.parse(edited)[0]]]);
  assert.deepEqual(effective.find(row=>row.id==='preset-cordis').config,preset.config,'editable profile policies override deployment defaults');
  const manifest=JSON.parse(await readFile(path.join(directory,'package.json'),'utf8'));
  assert.ok(manifest.dsh.profile.bundles.indexOf(compactionBundle)>manifest.dsh.profile.bundles.indexOf('@deepseek-ai/dsh-web-app'));
  assert.equal(preset.config.plugins.find(row=>row.id==='tool-pwsh').disabled.__jsExpr,"process.platform !== 'win32'");
});
