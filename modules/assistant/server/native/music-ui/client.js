window.__ModuleLoader__.load({id:'@atb/dsh-music-ui',factory:()=>({
 async apply(ctx){
  const config=await (await fetch('/atb-native/ui-config')).json(),origin=new URL(config.surfaceOrigin).origin;
  const source=crypto.randomUUID(),controller=new AbortController(),ended=new Map();
  let sequence=0,player,unsubscribe=[],disposed=false,inFlight=false,dirty=true,lastSent=0,lastDesktop='',lastDesktopSent=0,wasAvailable=false;
  const send=value=>{if(window.parent!==window)window.parent.postMessage({channel:'atb-native',type:'music-state',value},origin);};
  const read=()=>{
   const active=player&&player.atbActive&&player.isLeader?.(),state=active?player.getSnapshot():{},item=state.queue?.[state.index];
   return {available:Boolean(active),playing:Boolean(active&&state.playing),completionSupported:typeof player?.subscribeEnded==='function',track:item?{id:item.onlineId||item.path,title:item.title||'',artist:item.artist||'',provider:item.onlineProvider||'local'}:null,position:state.currentTime||0,duration:state.duration||item?.durationSec||0};
  };
  async function tick(){
   if(disposed)return;
   const next=window.__dshMusicPlayer;
   if(next!==player){for(const off of unsubscribe)off();unsubscribe=[];player=next;dirty=true;
    if(player){unsubscribe.push(player.subscribe(()=>{dirty=true;void tick();}));if(player.subscribeEnded)unsubscribe.push(player.subscribeEnded(event=>{ended.set(event.id,event);while(ended.size>16)ended.delete(ended.keys().next().value);dirty=true;void tick();}));}
   }
   const value=read(),desktop=JSON.stringify({available:value.available,playing:value.playing,track:value.track});
   if(desktop!==lastDesktop||Date.now()-lastDesktopSent>=2000){lastDesktop=desktop;lastDesktopSent=Date.now();send(JSON.parse(desktop));}
   if(inFlight||!dirty&&Date.now()-lastSent<2000||!value.available&&!wasAvailable&&lastSent)return;
   const events=[...ended.values()];dirty=false;inFlight=true;
   try{
    const response=await fetch('/atb-native/music/state',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...value,source,sequence:++sequence,ended:events}),signal:controller.signal});
    if(!response.ok)throw Error('Music status unavailable');lastSent=Date.now();wasAvailable=value.available;
    for(const event of events)ended.delete(event.id);
   }catch{dirty=true;}finally{inFlight=false;}
  }
  const receive=event=>{
   if(event.source!==window.parent||event.origin!==origin||event.data?.channel!=='atb-native'||event.data.type!=='music-control')return;
   if(!read().available)return;
   const action=event.data.action;
   if(action==='previous')player.prev();else if(action==='next')player.next();else if(action==='toggle')player.toggle();else return;
   dirty=true;void tick();
  };
  window.addEventListener('message',receive);const timer=setInterval(()=>{void tick();},1000);void tick();
  ctx.effect(()=>()=>{disposed=true;clearInterval(timer);controller.abort();for(const off of unsubscribe)off();window.removeEventListener('message',receive);send({available:false,playing:false,track:null});});
 }
})});
