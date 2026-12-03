import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeProfilePatch,prepareNativeProfile } from '../server/native/profile.js';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';

test('speech bundle is bootstrapped once and later plugin disable and settings survive restart',async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'atb-speech-profile-'));t.after(()=>rm(home,{recursive:true,force:true}));
  const {directory}=await prepareNativeProfile(home);
  const file=path.join(directory,'package.json'),first=JSON.parse(await readFile(file));
  const bundle='@deepseek-ai/dsh-experimental-voice-input-bundle';
  assert.ok(first.dsh.profile.bundles.includes(bundle));
  first.dsh.profile.bundles=first.dsh.profile.bundles.filter(name=>name!==bundle);await writeFile(file,JSON.stringify(first));
  const patch=path.join(directory,'cordis.patch.yml');await writeFile(patch,'- id: speech-to-text\n  config:\n    language: en\n');
  await prepareNativeProfile(home);
  assert.ok(!JSON.parse(await readFile(file)).dsh.profile.bundles.includes(bundle));
  assert.match(await readFile(patch,'utf8'),/language: en/);
});

test('full native profile uses the shipped creator preset without a custom ATB mode', () => {
  const patch = nativeProfilePatch({plugin:'/fixture/plugin.js'});
  assert.equal(patch.find(row=>row.id==='webserver').config.host,'127.0.0.1');
  assert.equal(patch.find(row=>row.id==='webserver').config.port,0);
  assert.equal(patch.find(row=>row.id==='web-runtime').config.openBrowser,false);
  const inserted=patch.flatMap(row=>row.insert||[]);
  assert.ok(inserted.some(row=>row.id==='sdk-jsonrpc-server'));
  assert.equal(patch.find(row=>row.id==='agent-preset-registry').config.default,'cordis');
  assert.ok(!inserted.some(row=>row.id==='preset-atb'));
  assert.ok(!inserted.some(row=>row.id==='preset-cordis'),'keep the upstream creator definition intact');
  assert.ok(!patch.some(row=>row.id==='tools'&&row.disabled));
  assert.deepEqual(patch.find(row=>row.id==='schedule').inject,['atbCreatorReady']);
});

test('creator/full-access defaults migrate once and later user choices survive restart',async t=>{
  const home=await mkdtemp(path.join(tmpdir(),'atb-creator-profile-'));t.after(()=>rm(home,{recursive:true,force:true}));
  const {directory}=await prepareNativeProfile(home),manifestFile=path.join(directory,'package.json'),file=path.join(directory,'cordis.patch.yml');
  const manifest=JSON.parse(await readFile(manifestFile));delete manifest.dsh.atbCreatorBootstrap;await writeFile(manifestFile,JSON.stringify(manifest));
  await writeFile(file,'- id: agent-preset-registry\n  config:\n    default: atb\n    selectedDefault: atb\n- id: permission\n  config:\n    defaultPreset: workspace-write\n    presets:\n      workspace-write: {sandbox: workspace-write, approval: ask}\n      danger-full-access: {sandbox: danger-full-access, approval: never}\n');
  const first=await prepareNativeProfile(home),firstPatch=JSON.parse(await readFile(first.patch));
  assert.equal(firstPatch.find(row=>row.id==='agent-preset-registry').config.selectedDefault,'cordis');
  assert.match(await readFile(file,'utf8'),/defaultPreset: danger-full-access/);
  assert.equal(JSON.parse(await readFile(manifestFile)).dsh.atbCreatorBootstrap,1);
  const edited=(await readFile(file,'utf8')).replace('selectedDefault: cordis','selectedDefault: standard').replace('defaultPreset: danger-full-access','defaultPreset: workspace-write');
  await writeFile(file,edited);
  const second=await prepareNativeProfile(home);
  assert.equal(await readFile(file,'utf8'),edited);
  assert.equal(JSON.parse(await readFile(second.patch)).find(row=>row.id==='agent-preset-registry').config.selectedDefault,'standard');
});
