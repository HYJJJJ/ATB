import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {EventEmitter} from 'node:events';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {replaceFile} from '../server/native/persistence.js';
import {createNativeHost} from '../server/native/host.js';

test('native journal replacement tolerates a real short Windows reader lock',{skip:process.platform!=='win32',timeout:12000},async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'atb-native-journal-')),target=path.join(directory,'state.json'),source=target+'.tmp';
  await writeFile(target,'old');await writeFile(source,'new');
  const script=`$s=[IO.File]::Open('${target.replace(/'/g,"''")}',[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);[Console]::WriteLine('locked');[Console]::ReadLine() | Out-Null;$s.Dispose()`;
  const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{windowsHide:true,stdio:['pipe','pipe','pipe']});
  try{
    await once(child.stdout,'data');
    const replacing=replaceFile(source,target);replacing.catch(()=>{});
    assert.equal(await readFile(target,'utf8'),'old');
    setTimeout(()=>child.stdin.end('release\n'),180);
    await replacing;assert.equal(await readFile(target,'utf8'),'new');
  }finally{child.stdin.end('release\n');if(child.exitCode===null)await once(child,'exit');await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});

test('native reset closes the runtime and releases busy state when journal persistence fails',{timeout:10000},async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'atb-native-reset-write-')),runtimes=[],busy=[];
  const file=path.join(directory,createHash('sha256').update('alice').digest('hex'),'atb-session.json');
  const host=createNativeHost({directory,modelSource:'atb',getSettings:()=>({}),registry:async()=>({definitions:[]}),onBusy:(_owner,value)=>busy.push(value),
    runtimeFactory:()=>{
      const runtime=new EventEmitter();runtime.closed=false;
      runtime.start=async()=>{};runtime.close=async()=>{runtime.closed=true;};
      runtime.control=async method=>method==='list'?{items:[{sessionId:'fixture'}]}:{sessionId:'fixture'};
      runtimes.push(runtime);return runtime;
    }});
  try{
    await host.info('alice');
    runtimes[0].emit('notification',{method:'session.event',params:{sessionId:'fixture',event:{type:'turn/start',data:{turn:1}}}});
    await rm(file);await mkdir(file);await writeFile(path.join(file,'blocker'),'fixture');
    await assert.rejects(host.reset('alice'));
    assert.equal(runtimes[0].closed,true,'failed persistence must not leave the native child running');
    assert.deepEqual(busy,[true,false]);
    await rm(file,{recursive:true});
    await host.info('alice');assert.equal(runtimes.length,2,'owner entry must be removed even on failure');
  }finally{await rm(file,{recursive:true,force:true});await host.close();await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:100});}
});
