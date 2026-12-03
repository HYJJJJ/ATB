import {existsSync,writeFileSync,renameSync} from 'node:fs';
import path from 'node:path';
import {balanceView} from '../../public/balance-view.js';

// Adapt dsh-pet's host factories; original assets and animation engine are retained.
// All conversation context, tools and durable records belong to the native DSH session.
export function ensureReadablePetFont(setup,readUserConfig){
  try{
  const marker=path.join(setup.userRoot,'atb-readable-font-v1');
  if(existsSync(marker))return;
  const raw=readUserConfig(setup.configPaths);if(!raw)return;
  // Only migrate the absent old default; an explicit global or per-pet font wins.
  if(raw.font===undefined){
    const file=setup.configPaths.userFile,temp=file+'.atb-font.tmp';
    writeFileSync(temp,JSON.stringify({...raw,font:{family:'yahei',size:24,followPet:false}},null,2),{mode:0o600});renameSync(temp,file);
  }
  writeFileSync(marker,'1',{mode:0o600});
  }catch{
    // A cosmetic upgrade must not disable an otherwise working pet. Leave the
    // marker absent so a locked/read-only config can be retried next activation.
    setup.log?.warn('桌宠字体更新暂未完成，将在下次启动重试。');
  }
}

export function nativePetBalancePoll(deps,original,call=petCall){
  const lifecycle=new AbortController();deps.ctx.effect(()=>()=>lifecycle.abort());
  const refreshBalance=async(manual=false,petId)=>{
    let result;
    try{result=await call('/pet-balance',{force:manual},AbortSignal.any([lifecycle.signal,AbortSignal.timeout(15000)]));}
    catch{result={kind:'unavailable'};}
    if(lifecycle.signal.aborted)return;
    const view=balanceView(result);
    deps.state.writeSection('balance',{ok:true,provider:'atb-current',shape:'custom',data:{rows:{tag:'div',children:[{tag:'strong',text:'对话 API · '+view.text},{tag:'div',text:view.title||'当前 DSH 会话使用的接口'}]}},...(manual?{manual:true}:{}),...(petId===undefined?{}:{petId})});
  };
  return {...original(deps),refreshBalance};
}

export function createNativePetRoute(deps,original,call=petCall){
  const controls=[];const value=original(deps),lifecycle=new AbortController();let imagesActive=0;
  deps.ctx.effect(()=>()=>lifecycle.abort());
  const handle=async(rawUrl,method,body,signal)=>{
    const route=new URL(rawUrl,'http://local').pathname;
    if(!['/dsh-pet-7340/atb/voice-toggle','/dsh-pet-7340/atb/image'].includes(route))return value.handlePetRoute(rawUrl,method,body,signal);
    const response=(status,obj)=>({kind:'json',status,obj});
    if(method!=='POST')return response(405,{ok:false});
    let input;try{input=JSON.parse(body);}catch{return response(400,{ok:false});}
    const pet=input?.pet;
    if(typeof pet!=='string'||!Object.values(deps.config()).some(conf=>(conf.pets||[]).some(item=>item.id===pet&&['desktop','both'].includes(item.display))))return response(400,{ok:false});
    if(route.endsWith('/image')){
      if(typeof input.url!=='string'||input.url.length>2048)return response(400,{ok:false});
      if(imagesActive>=3)return response(429,{ok:false});
      imagesActive++;
      try{
        const combined=AbortSignal.any([lifecycle.signal,AbortSignal.timeout(12000),...(signal?[signal]:[])]);
        const result=await call('/pet-image',{url:input.url},combined);combined.throwIfAborted();return response(200,result);
      }catch{return response(502,{ok:false,error:'图片无法加载'});}
      finally{imagesActive--;}
    }
    if(controls.length>=8)return response(429,{ok:false});
    controls.push({label:'开启／停止语音对话',pet});return response(200,{ok:true});
  };
  exposePetControl({...deps,controls},handle);return {handlePetRoute:handle};
}
export async function petCall(route,body={},signal){
  const response=await fetch(process.env.ATB_DSH_BRIDGE+route,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+process.env.ATB_DSH_TOKEN},body:JSON.stringify(body),signal});
  const result=await response.json();if(!response.ok)throw Error(result.error||'桌宠连接失败');return result;
}

export function registerAuthenticatedPetRoute(ctx,register,handle){
  register({effect:ctx.effect.bind(ctx),logger:ctx.logger,webServer:{register:spec=>ctx.webServer.register({...spec,handler:async(req,res)=>{
    const admission=await ctx.connection.admit(req);
    if(admission.rejection){res.writeHead(admission.rejection);res.end();return;}
    if(!['GET','HEAD'].includes(req.method)&&req.headers.origin!==ctx.webServer.getOrigin()){res.writeHead(403);res.end();return;}
    return spec.handler(req,res);
  }})}},handle);
}

export function createPetMemory({ctx,state,config,findPet,call=petCall,queueSpeech=(text,sessionId)=>pendingSpeech.push({text,sessionId,ts:Date.now()})}){
  let activePetId='';const lastWhisperAt=new Map();
  const lifecycle=new AbortController();ctx?.effect(()=>()=>lifecycle.abort());
  const failure=message=>({ok:false,reason:'generate-error',message});
  const chatWithPet=async(petId,text,image)=>{
    if(!findPet(config(),petId))return {ok:false,reason:'unknown-pet',message:'没有这只桌宠'};
    if(image)return failure('请在 DSH 主界面发送图片；桌宠图片附件尚未接入当前会话。');
    try{
      lifecycle.signal.throwIfAborted();
      const result=await call('/pet-chat',{text,petId},AbortSignal.any([AbortSignal.timeout(65000),lifecycle.signal]));
      lifecycle.signal.throwIfAborted();
      if(!result.reply?.trim())return failure('本轮没有文本回复，请在 DSH 查看工具执行情况。');
      state.writePet(petId,'say',{text:result.reply,duration:10000,anim:false});
      queueSpeech(result.reply,result.sessionId);return {ok:true,text:result.reply};
    }catch{return failure('本轮未完成，请在 DSH 对话中查看或确认后重试。');}
  };
  return {lastWhisperAt,memoryPath:'DSH 当前会话（无独立桌宠记忆文件）',memoryRounds:()=>20,
    async readMemory(){
      const {messages=[]}=await call('/pet-history');const result={};
      for(const [entry,conf] of Object.entries(config()))for(const pet of conf.pets||[]){
        result[entry]??={};result[entry][pet.id]={messages:messages.map((m,index)=>({role:m.role,content:m.content,ts:index+1}))};
      }return result;
    },chatWithPet,
    // The randomized ATB opportunity scheduler owns unsolicited model calls.
    publishWhisper:async()=>failure('主动交流由助手的随机机会机制管理，请直接和她聊天。'),
    publishSleepTalk:async()=>failure('自动梦话未启用'),
    deleteHistory:async()=>failure('桌宠共用 DSH 对话记录，请在 DSH 主界面管理或新建对话。'),
    orphanHistory:async()=>({ok:true,orphans:[]}),deleteOrphans:async()=>({ok:true,removed:0}),
    getActivePetId:()=>activePetId,setActivePetId:id=>{activePetId=id;},
  };
}

const pendingSpeech=[];
let desktopProcess;
export function nativePetHelper(Original,defaultLaunch,helperPath){
  return class extends Original{
    constructor(options,log){
      if(helperPath)options={...options,helperPath};
      const port=Number(process.env.ATB_PET_DEBUG_PORT);
      if(Number.isInteger(port)&&port>1024&&port<65536)options={...options,args:['--remote-debugging-port='+port,...defaultLaunch(options).args]};
      super(options,log);
    }
    start(){const child=super.start();if(child){desktopProcess=child;child.once('exit',()=>{if(desktopProcess===child)desktopProcess=undefined;});}return child;}
  };
}
export function exposePetControl(deps,handle){
  const request=async(route,body,method=body===undefined?'GET':'POST')=>{
    const result=await handle('/dsh-pet-7340/'+route,method,body===undefined?undefined:JSON.stringify(body));
    if(result.kind!=='json'||result.status!==200)throw Error('桌宠操作未完成');return result.obj;
  };
  const desktopPets=()=>Object.values(deps.config()).flatMap(conf=>conf.pets||[]).filter(pet=>['desktop','both'].includes(pet.display));
  let registered=false,lastPhase='',streaming=false,lastVoice='';
  const publishVoice=()=>{
    const value={petId:desktopPets()[0]?.id||'',phase:lastPhase||'off',hold:streaming||['loading','thinking','transcribing','synthesizing','speaking'].includes(lastPhase)};
    const key=JSON.stringify(value);if(key===lastVoice)return;
    lastVoice=key;deps.state?.writeSection('atbVoice',value);
  };
  deps.ctx.provide('atbPet',{
    async invoke(action,value={},sessionId){
      if(action==='poll'){
        if(!registered){await request('menu/item',{owner:'atb-voice',target:'desktop',labels:['开启／停止语音对话','打开 ATB 主界面','语音与音色设置']});registered=true;}
        const {events={}}=await request('menu/events?owner=atb-voice');
        const speech=pendingSpeech.splice(0).filter(item=>Date.now()-item.ts<15000&&(!sessionId||item.sessionId===sessionId)).slice(-1);
        return {installed:true,visible:desktopPets().length>0,desktopRunning:Boolean(desktopProcess&&desktopProcess.exitCode===null),events:[...(deps.controls?.splice(0)||[]),...Object.entries(events).filter(([,pet])=>typeof pet==='string').map(([label,pet])=>({label,pet}))],speech};
      }
      if(action==='event'){
        if(value.type==='visibility'){
          const pets=Object.values(deps.config()).flatMap(conf=>conf.pets||[]);
          const pet=pets.find(pet=>pet.id==='main')||pets[0];if(!pet)return {ok:true};
          const display=value.enabled?'desktop':'none';
          if(pet.display!==display)return request('pet-display',{id:pet.id,display});
          return {ok:true};
        }
        if(value.type==='reset'){pendingSpeech.length=0;if(deps.controls)deps.controls.length=0;lastPhase='off';streaming=false;publishVoice();}
        let phaseChanged=false;
        if(value.type==='state'&&typeof value.phase==='string'){
          phaseChanged=value.phase!==lastPhase;lastPhase=value.phase;
          if(['off','listening'].includes(lastPhase))streaming=false;
          publishVoice();
        }
        const pet=desktopPets()[0];if(!pet)return {ok:true};
        const suffix='?pet='+encodeURIComponent(pet.id)+'&surface=desktop';
        if(value.type==='reset')return request('bubble/clear'+suffix,{});
        if(['delta','reply','proactive','notice'].includes(value.type)&&typeof value.text==='string'&&value.text.trim()){
          streaming=value.type==='delta';publishVoice();
          return request('broadcast'+suffix,{text:value.text.slice(0,16000),duration:5000,anim:false,speak:false});
        }
        if(value.type==='state'&&phaseChanged){
          const name={listening:'待机呼吸休闲',thinking:'工作状态-思考冒泡',transcribing:'工作状态-思考冒泡',synthesizing:'工作状态-忙碌点按',speaking:'深度思考碎碎念',off:'待机呼吸休闲'}[value.phase];
          if(name)await request('anim'+suffix,{name});
        }
        return {ok:true};
      }
      throw Error('桌宠操作无效');
    },
  });
  deps.ctx.effect(()=>()=>{pendingSpeech.length=0;if(deps.controls)deps.controls.length=0;});
}
