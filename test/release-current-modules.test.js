import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {copyRuntimeTree,runtimePackage} from '../scripts/package-atb.js';
import {assertPublicSourcePath,verifyFirstPartyRuntime} from '../scripts/release-atb.js';

test('current full release accepts hardware source and preserves native session UI manifest',async t=>{
  assert.doesNotThrow(()=>assertPublicSourcePath('modules/hardware/server/index.js'));
  const dir=await mkdtemp(path.join(tmpdir(),'atb-session-stage-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const from=path.join(dir,'from'),to=path.join(dir,'to');
  const name='server/native/session-ui/package.json';
  await mkdir(path.dirname(path.join(from,name)),{recursive:true});await writeFile(path.join(from,name),'{}\n');
  await copyRuntimeTree(from,to);assert.equal(await readFile(path.join(to,name),'utf8'),'{}\n');
});

test('hardware runtime participates in same-commit release provenance',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'atb-hardware-release-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const source=new Map([['package.json','{"name":"atb","version":"0.9.0","type":"module"}'],['modules/hardware/module.json','{"id":"hardware"}'],['modules/hardware/server/index.js','export const test=1;\n']]);
  for(const [name,data]of source){await mkdir(path.dirname(path.join(dir,name)),{recursive:true});await writeFile(path.join(dir,name),data);}
  await writeFile(path.join(dir,'package.json'),JSON.stringify(runtimePackage(JSON.parse(source.get('package.json')))));
  await verifyFirstPartyRuntime(dir,{variant:'full',sourceFiles:[...source.keys()],readSource:name=>source.get(name)});
});
