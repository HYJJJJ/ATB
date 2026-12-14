import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {EventEmitter} from 'node:events';
import {assertPublicSourcePath,assertPublicBinary} from '../../../scripts/release-atb.js';
const require=createRequire(import.meta.url),release=require('../desktop/client-release.cjs');
const filename='modules/rustdesk/runtime/ATB-RustDesk.exe';

test('source checkout carries the pinned ATB client bytes for offline startup',async()=>{
  const bytes=await readFile(new URL('../runtime/ATB-RustDesk.exe',import.meta.url));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),release.sha256);
  assert.ok(bytes.length>1000000);
  assert.doesNotThrow(()=>assertPublicSourcePath(filename));
  assert.doesNotThrow(()=>assertPublicBinary(bytes,filename));
  assert.throws(()=>assertPublicBinary(Buffer.from('unverified executable'),filename),/校验|checksum/i);
  assert.throws(()=>assertPublicSourcePath('modules/rustdesk/runtime/arbitrary.exe'),/rejected|not explicitly/);
});

test('normal source launch selects the actual bundled client without downloads or service setup',async t=>{
  if(process.platform!=='win32'){t.skip('Windows client');return;}
  const childProcess=require('node:child_process'),calls=[];
  t.mock.method(childProcess,'execFile',(file,args,options,callback)=>{
    calls.push({file,args,options});const child=new EventEmitter();child.unref=()=>{};
    queueMicrotask(()=>{child.emit('spawn');callback(null,'','');});return child;
  });
  const {createDesktopModule}=require('../desktop/index.cjs');
  const instance=createDesktopModule({restoreWindow:async()=>false,prepareClient:()=>{throw Error('offline launch must not download');}});
  t.after(()=>instance.close());
  const status=await instance.handlers.status();
  assert.equal(status.portable,true);assert.equal(status.version,release.bundledVersion);
  const result=await instance.handlers.open();assert.equal(result.launched,true);assert.equal(result.version,release.bundledVersion);
  assert.equal(calls.length,1);assert.match(calls[0].file,/runtime[\\/]ATB-RustDesk\.exe$/);
  assert.equal(calls[0].options.shell,false);assert.deepEqual(calls[0].args,[]);
});
