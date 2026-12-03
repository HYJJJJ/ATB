import {randomUUID} from 'node:crypto';
const text=value=>typeof value==='string'?value.slice(0,512):'';
const track=value=>value&&typeof value==='object'?{id:text(value.id),title:text(value.title),artist:text(value.artist),provider:text(value.provider)}:null;
const seconds=value=>typeof value==='number'&&Number.isFinite(value)?Math.max(0,Math.min(value,604800)):0;

export function createMusicState({now=Date.now,onEnded=()=>{}}={}){
 const streamId=randomUUID(),events=[],seen=new Set();let state={available:false,playing:false,track:null},source,sequence=0,updatedAt=0,cursor=0;
 function query(after=0){
  if(!Number.isSafeInteger(after)||after<0)throw Error('音乐事件游标无效');
  const available=state.available&&now()-updatedAt<8000;
  return structuredClone({...state,available,playing:available&&state.playing,updatedAt,streamId,cursor,missed:after>0&&events.length>0&&after<events[0].cursor-1,lastEnded:events.at(-1)||null,events:events.filter(event=>event.cursor>after)});
 }
 function update(value){
  if(typeof value?.source!=='string'||value.source.length>100||!value.source||!Number.isSafeInteger(value.sequence)||value.sequence<1)throw Error('音乐状态无效');
  if(!Array.isArray(value.ended||[])||(value.ended||[]).length>16)throw Error('音乐事件过多');
  const ended=(value.ended||[]).map(item=>{
   if(!item||typeof item.id!=='string'||!item.id||item.id.length>150||!['natural','crossfade'].includes(item.reason)||!item.track?.id)throw Error('音乐结束事件无效');
   return {id:item.id,track:track(item.track),reason:item.reason};
  });
  if(source===value.source&&value.sequence<=sequence)return query();
  if(source&&source!==value.source&&now()-updatedAt<8000&&!value.available)return query();
  if(source&&source!==value.source&&now()-updatedAt<8000&&state.playing&&!value.playing)return query();
  source=value.source;sequence=value.sequence;updatedAt=now();
  state={available:value.available===true,playing:value.available===true&&value.playing===true,track:track(value.track),position:seconds(value.position),duration:seconds(value.duration),completionSupported:value.completionSupported===true};
  for(const item of ended){if(seen.has(item.id))continue;seen.add(item.id);const event={...item,cursor:++cursor,endedAt:now()};events.push(event);if(events.length>64){seen.delete(events.shift().id);}onEnded(structuredClone({...event,streamId}));}
  return query();
 }
 return {query,update};
}

export function installMusicState(ctx){
 const state=createMusicState({onEnded:event=>ctx.emit('atb/music-ended',event)});
 ctx.provide('atbMusic',state);
 ctx.effect(()=>ctx.tools.register({name:'music_status',description:'查询音乐插件当前播放状态、歌曲、进度及自然播放结束事件。after 为上次 cursor；streamId 改变表示运行时重启。暂停、手动切歌、失败不算自然结束；missed 表示部分旧事件已过期。该工具只查询，不启动新对话。',parameters:{type:'object',properties:{after:{type:'integer',minimum:0}},additionalProperties:false},output:{schema:{},render:(_args,value)=>[{type:'text',text:JSON.stringify(value)}]},execute:async args=>state.query(args?.after||0)}));
 for(const kind of ['state','status'])ctx.webServer.register({kind:'exact',path:'/atb-native/music/'+kind,handler:async(req,res)=>{
  const reply=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
  const admission=await ctx.connection.admit(req);if(admission.rejection){reply(admission.rejection,{});return;}
  if(req.method!==(kind==='state'?'POST':'GET')){reply(405,{});return;}
  if(kind==='state'&&req.headers.origin!==ctx.webServer.getOrigin()){reply(403,{});return;}
  try{
   if(kind==='status'){reply(200,state.query(Number(new URL(req.url,'http://local').searchParams.get('after')||0)));return;}
   let bytes=0;const parts=[];for await(const part of req){bytes+=part.length;if(bytes>20000)throw Error('音乐状态过长');parts.push(part);}
   reply(200,state.update(JSON.parse(Buffer.concat(parts).toString())));
  }catch(error){reply(400,{error:error.message});}
 }});
 return state;
}
