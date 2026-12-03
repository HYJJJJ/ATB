const path=require('node:path');
const ACTIONS=['previous','toggle','next'];
function musicActionFromArgs(args){const values=args.filter(value=>typeof value==='string'&&value.startsWith('--atb-music='));return values.length===1&&ACTIONS.includes(values[0].slice(12))?values[0].slice(12):undefined;}
function createMusicControls({app,window,nativeImage,dispatch,onMenu=()=>{},now=Date.now}){
 let state={available:false,playing:false,track:null},updatedAt=0,last='',closed=false;
 const active=()=>!closed&&state.available&&Boolean(state.track)&&now()-updatedAt<8000;
 const action=value=>{if(!ACTIONS.includes(value)||!active())return false;dispatch(value);return true;};
 function refresh(){
  const enabled=active(),labels=['上一首',state.playing?'暂停':'继续播放','下一首'],key=JSON.stringify([enabled,enabled&&state.playing]);
  if(key===last)return;last=key;
  const entries=enabled?ACTIONS.map((id,index)=>({id,label:labels[index],click:()=>action(id)})):[];
  // Windows taskbar right-click tasks launch a second instance; its validated
  // fixed argument is delivered to the running single-instance application.
  const prefix=app.isPackaged?'':'"'+app.getAppPath()+'" ';
  try{app.setUserTasks(entries.map(item=>({program:process.execPath,arguments:prefix+'--atb-music='+item.id,title:item.label,description:item.label+'当前音乐'})));}catch{}
  const target=window();if(target&&!target.isDestroyed())try{
   target.setThumbarButtons(entries.map(item=>({tooltip:item.label,icon:nativeImage.createFromPath(path.join(__dirname,'media-'+(item.id==='toggle'?(state.playing?'pause':'play'):item.id)+'.png')),click:item.click})));
  }catch{}
  onMenu(entries.map(({label,click})=>({label,click})));
 }
 const timer=setInterval(refresh,1000);timer.unref?.();
 return {
  update(value){
   if(closed)return {supported:false};
   state={available:value?.available===true,playing:value?.playing===true,track:value?.track&&typeof value.track==='object'?{title:typeof value.track.title==='string'?value.track.title.slice(0,512):''}:null};
   updatedAt=now();refresh();return {supported:true};
  },refresh,
  fromArgs(args){const value=musicActionFromArgs(args);return value?action(value):false;},
  close(){if(closed)return;closed=true;clearInterval(timer);refresh();},
 };
}
module.exports={createMusicControls,musicActionFromArgs};
