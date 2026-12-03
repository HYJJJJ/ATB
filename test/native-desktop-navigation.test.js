import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

test('native tray, whale menu and agent navigation keep the DSH shell',{timeout:5000},async()=>{
  const source=await readFile(new URL('../desktop/main.cjs',import.meta.url),'utf8');
  const functionSource=source.slice(source.indexOf('async function navigateDesktop('),source.indexOf('async function openWindow('));
  const calls=[],origin='https://127.0.0.1:19443';let current=origin+'/modules/assistant/native.html';
  const context={URL,process:{env:{ATB_NATIVE_ASSISTANT:'1'}},localService:{origin},quitting:false,connectionTask:null,pageMode:'viewer',showMain(){calls.push(['show']);},confirmViewerLeave:async()=>true,finishViewer:async()=>{},window:{isDestroyed:()=>false,webContents:{getURL:()=>current,send:(channel,command)=>calls.push([channel,command])},loadURL:async url=>{current=url;calls.push(['load',url]);}}};
  vm.createContext(context);vm.runInContext(functionSource,context);
  for(const page of ['main','assistant','persona','voice','faces','model','tools','platform'])assert.equal(await context.navigateDesktop(page),true);
  assert.equal(calls.filter(row=>row[0]==='load').length,0,'internal shortcuts may not replace the top-level DSH shell');
  assert.deepEqual(calls.filter(row=>row[0]==='atb:companion-command').map(row=>row[1].page),['main','assistant','persona','voice','faces','model','tools','platform']);
  current=origin+'/platform';await context.navigateDesktop('voice');
  const cold=new URL(current);assert.equal(cold.pathname,'/modules/assistant/native.html');assert.equal(cold.searchParams.get('open'),'voice');
  const controller=new AbortController();controller.abort();await assert.rejects(context.navigateDesktop('voice',{signal:controller.signal}));
});
