import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,symlink,lstat,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

test('package installation detaches peer junction without deleting host dependencies',async t=>{
  const {detachNativePeers}=await import('../scripts/setup-native-market.js');
  const root=await mkdtemp(path.join(tmpdir(),'atb-peer-link-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const host=path.join(root,'host'),packages=path.join(root,'packages'),link=path.join(packages,'@deepseek-ai');
  await mkdir(host);await mkdir(packages);await writeFile(path.join(host,'keep.txt'),'pinned-host');await symlink(host,link,process.platform==='win32'?'junction':'dir');
  await detachNativePeers(link);assert.equal(await readFile(path.join(host,'keep.txt'),'utf8'),'pinned-host');await assert.rejects(lstat(link),{code:'ENOENT'});
  await detachNativePeers(link);
  await mkdir(link);await writeFile(path.join(link,'keep.txt'),'ordinary-directory');await assert.rejects(detachNativePeers(link),/链接/);
  assert.equal(await readFile(path.join(link,'keep.txt'),'utf8'),'ordinary-directory');
});
