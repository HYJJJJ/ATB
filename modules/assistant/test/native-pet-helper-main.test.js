import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

test('embedded pet creates no separate tray and keeps helper windows off the taskbar',async()=>{
  const calls=[],listeners={};
  const app={setAppUserModelId:id=>calls.push(['appId',id]),on:(name,handler)=>listeners[name]=handler};
  const trayModule={createTray:()=>{calls.push(['tray']);return {};}};
  const require=name=>{
    if(name==='electron')return {app};
    if(name==='./main/tray.js')return trayModule;
    if(name==='./main.js'){const tray=trayModule.createTray({});tray.start();app.setAppUserModelId('com.dsh.pet.helper');return {};}
    throw Error(name);
  };
  vm.runInNewContext(await readFile(new URL('../server/native/pet-helper-main.cjs',import.meta.url),'utf8'),{require,process:{platform:'win32'}});
  const windowEvents={},win={setSkipTaskbar:value=>calls.push(['skip',value]),on:(name,handler)=>windowEvents[name]=handler,isDestroyed:()=>false};
  listeners['browser-window-created']({},win);windowEvents.show();windowEvents.focus();
  assert.equal(calls.some(row=>row[0]==='tray'),false,'the main ATB tray must be the only tray');
  assert.deepEqual(calls.filter(row=>row[0]==='appId').at(-1),['appId','local.atb.desktop']);
  assert.ok(calls.filter(row=>row[0]==='skip'&&row[1]===true).length>=3,'showing and focusing must preserve taskbar exclusion');
});
