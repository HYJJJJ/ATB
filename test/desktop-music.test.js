import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {createMusicControls,musicActionFromArgs}=require('../desktop/music.cjs');

test('taskbar right click and thumbnails use current music state, route actions and clear on expiry',()=>{
 const tasks=[],thumbs=[],commands=[],tray=[];let clock=1000;
 const app={isPackaged:false,getAppPath:()=> 'C:\\ATB Demo',setUserTasks:value=>tasks.push(value)};
 const window={isDestroyed:()=>false,setThumbarButtons:value=>{thumbs.push(value);return true;}};
 const controls=createMusicControls({app,window:()=>window,nativeImage:{createFromPath:value=>value},dispatch:action=>commands.push(action),onMenu:value=>tray.push(value),now:()=>clock});
 try{
  controls.update({available:true,playing:true,track:{title:'Song'}});
  assert.deepEqual(tasks.at(-1).map(x=>x.title),['上一首','暂停','下一首']);
  assert.ok(tasks.at(-1).every(x=>x.arguments.includes('"C:\\ATB Demo"')));
  thumbs.at(-1)[0].click();thumbs.at(-1)[1].click();assert.deepEqual(commands,['previous','toggle']);
  assert.equal(controls.fromArgs(['app','--atb-music=next']),true);assert.equal(commands.at(-1),'next');
  controls.update({available:true,playing:false,track:{title:'Song'}});assert.equal(tasks.at(-1)[1].title,'继续播放');
  clock+=9000;controls.refresh();assert.deepEqual(tasks.at(-1),[]);assert.deepEqual(thumbs.at(-1),[]);assert.equal(controls.fromArgs(['--atb-music=next']),false);
  assert.deepEqual(tray.at(-1),[]);
 }finally{controls.close();}
});
test('taskbar media argument accepts only the three fixed controls',()=>{
 assert.equal(musicActionFromArgs(['--atb-music=previous']),'previous');
 for(const args of [['--atb-music=quit'],['--atb-music=next','--atb-music=toggle'],['--atb-music=next;evil']])assert.equal(musicActionFromArgs(args),undefined);
});
