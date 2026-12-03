import { EventEmitter } from 'node:events';
import { createHash,randomUUID } from 'node:crypto';
import { mkdir,readFile,writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createNativeRuntime } from './runtime.js';
import { nativeModelStream } from './model-adapter.js';
import { replaceFile } from './persistence.js';
import { AiError } from '../../../../server/ai-settings.js';
import { dshToolLimits } from '../dsh-agent.js';
import {imageTarget,readRaster} from '../companion-feed.js';
import {readPetLocalImage} from './pet-image.js';
import { closingTool, closingInstructions, closeVoiceTurn } from './conversation-closing.js';
import { ActionAcknowledgements, actionInstructions, actionFallback } from './action-acknowledgement.js';

const textOf=m=>(m?.content||[]).filter(b=>b.type==='text').map(b=>b.text).join('');
const realUser=m=>m.role==='user'&&m.source?.kind==='user';
const turnInput=m=>m.role==='user'&&['user','schedule'].includes(m.source?.kind);
const sourcesOf=result=>{
  const data=result?.data;
  return (data?.items||(data?[data]:[])).slice(0,6).map(item=>Object.fromEntries(Object.entries({title:item.title,source:item.source,url:item.url||item.sourceUrl,checkedAt:item.checkedAt,publishedAt:item.publishedAt}).filter(([,v])=>typeof v==='string')));
};
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});promise.catch(()=>{});return {promise,resolve,reject};};
async function bounded(promise,ms,signal){
  signal?.throwIfAborted();let timer,aborted;
  const stop=new Promise((_,reject)=>{timer=setTimeout(()=>reject(new AiError('原生助手未完成停止，正在重连。',502)),ms);if(signal){aborted=()=>reject(signal.reason);signal.addEventListener('abort',aborted,{once:true});}});
  try{return await Promise.race([promise,stop]);}finally{clearTimeout(timer);if(aborted)signal.removeEventListener('abort',aborted);}
}
// Keep failed turns visible in the native journal, but never replay their work.
export function usableHistory(messages,rejected){
  let skipping=false;
  return messages.filter(message=>{
    if(turnInput(message))skipping=rejected.includes(message.id);
    return !skipping;
  });
}

export function createNativeHost({directory,getSettings,registry,request,readBalance=async()=>({kind:'unavailable'}),readImage=async()=>{throw Error('图片暂时不可用');},instructions=async()=>'',isAuthorized=()=>true,onTurn=async()=>{},onBusy=()=>{},tls,ca,extra=[],surfaceOrigin,marketPath,petPath,petElectronPath,modelSource='dsh',runtimeFactory=createNativeRuntime}){
  const emitter=new EventEmitter(),owners=new Map(),actionAcknowledgements=new ActionAcknowledgements();let closing=false;
  const voiceCommand=(entry,sessionId)=>{const command=entry.commands.get(sessionId);return command?.requestId===entry.turns.get(sessionId)?.requestId?command:null;};
  const promptFor=(entry,state)=>[typeof state.context==='string'?state.context:state.context?.prompt,voiceCommand(entry,state.sessionId)?.source==='voice'?[actionInstructions,closingInstructions].join('\n\n'):''].filter(Boolean).join('\n\n');
  const emit=(entry,event)=>{if(!closing&&isAuthorized(entry.owner))emitter.emit('event',{owner:entry.owner,source:voiceCommand(entry,event.sessionId)?.source||'native',...event});};
  function guard(entry){if(closing||entry.closed||!isAuthorized(entry.owner))throw new AiError('登录已过期，请重新登录',401);}
  async function persist(entry){
    const value=JSON.stringify({sessionId:entry.selected,rejected:entry.rejected,inFlight:[...entry.inFlight]});
    const task=entry.writes.catch(()=>{}).then(async()=>{await writeFile(entry.file+'.tmp',value,{mode:0o600});await replaceFile(entry.file+'.tmp',entry.file);});
    entry.writes=task;await task;
  }
  function startTurn(entry,sessionId,turn){
    let state=entry.turns.get(sessionId);
    if(!state||state.ended){state={sessionId,turn,answer:'',rounds:0,calls:0,callIds:new Set(),toolsUsed:[],user:'',userId:null,ended:false,done:null};entry.turns.set(sessionId,state);onBusy(entry.owner,true);}
    if(turn!==undefined)state.turn=turn;
    return state;
  }
  async function entryFor(owner){
    if(closing||!isAuthorized(owner))throw new AiError('登录已过期，请重新登录',401);
    const existing=owners.get(owner);
    if(existing){
      if(existing.recovery){await existing.recovery;return entryFor(owner);}
      return existing;
    }
    const task=(async()=>{
      const home=path.join(directory,createHash('sha256').update(owner).digest('hex'));
      await mkdir(home,{recursive:true,mode:0o700});
      if(task.closed||closing||!isAuthorized(owner))throw new AiError('登录已过期，请重新登录',401);
      const entry={owner,home,file:path.join(home,'atb-session.json'),writes:Promise.resolve(),turns:new Map(),commands:new Map(),selected:null,rejected:[],inFlight:new Set(),closed:false};
      task.entry=entry;
      try{const saved=JSON.parse(await readFile(entry.file,'utf8'));entry.selected=saved.sessionId;entry.rejected=[...new Set([...(Array.isArray(saved.rejected)?saved.rejected:[]),...(Array.isArray(saved.inFlight)?saved.inFlight:[])].filter(id=>typeof id==='string'))];}catch(error){if(error.code!=='ENOENT')throw error;}
      const prepareTurn=async(input,signal)=>{
        guard(entry);const state=startTurn(entry,input.sessionId),latest=input.messages.findLast(turnInput);
        state.user=textOf(latest);state.userId=latest?.id;state.requestId=latest?.source?.rpcId;state.personal=realUser(latest||{});
        if(state.userId&&!entry.inFlight.has(state.userId)){entry.inFlight.add(state.userId);await persist(entry);guard(entry);}
        state.context??=await instructions(owner,{messages:usableHistory(input.messages,entry.rejected).filter(realUser).map(m=>({role:'user',content:textOf(m)})),signal,check:()=>guard(entry)});
        if(state.context?.memoryAllowed&&!state.context.memoryAllowed())throw new AiError('记忆已清空，请重新提问。',409);
        return state;
      };
      const runtime=runtimeFactory({home,tls,ca,extra,modelSource,speechModelDir:path.resolve(directory,'..','models','sensevoice-int8'),surfaceOrigin:typeof surfaceOrigin==='function'?surfaceOrigin():surfaceOrigin,marketPath,petPath,petElectronPath,
        petChat:async(body,{signal})=>{
          guard(entry);if(typeof body.text!=='string'||!body.text.trim()||body.text.length>2000)throw new AiError('桌宠消息无效',400);
          const result=await run(owner,{text:body.text,signal,check:()=>guard(entry),source:'pet'});guard(entry);
          if(result.sessionId!==entry.selected)throw new AiError('当前会话已切换，旧回复已停止。',409);
          return {reply:result.answer,sessionId:result.sessionId};
        },
        petHistory:async()=>{guard(entry);return conversation(owner);},
        petImage:async(body,{signal})=>{
          guard(entry);const sessionId=entry.selected;signal.throwIfAborted();
          let image;
          if (/^https:/i.test(body.url)) { const target=imageTarget(body.url),raw=await readImage(target.href);image=readRaster(raw.bytes,raw.mime); }
          else image=await readPetLocalImage(body.url,path.join(home,'workspace'),signal);
          guard(entry);signal.throwIfAborted();
          if(sessionId!==entry.selected)throw new AiError('当前会话已切换。',409);
          return {dataUrl:'data:'+image.mime+';base64,'+image.bytes.toString('base64')};
        },
        petBalance:async(body,{signal})=>{
          guard(entry);const sessionId=entry.selected,current=await balanceSettings(owner);signal.throwIfAborted();
          const result=await readBalance(current,{force:body.force===true}),latest=await balanceSettings(owner);guard(entry);signal.throwIfAborted();
          if(sessionId!==entry.selected||current.baseUrl!==latest.baseUrl||current.apiKey!==latest.apiKey)return {kind:'unavailable',reason:'configuration-changed'};
          return result;
        },
        models:async()=>{guard(entry);const current=getSettings();return [...new Set([current.model,...(current.selectedModels||[])].filter(Boolean))].map(id=>({id,name:id}));},
        tools:async()=>{guard(entry);const tools=await registry(owner);guard(entry);entry.registry=tools;return [...tools.definitions,closingTool];},
        execute:async(call,{signal})=>{
          signal?.throwIfAborted();
          if(call.name===closingTool.name){guard(entry);return closeVoiceTurn(call,entry.turns.get(call.sessionId),voiceCommand(entry,call.sessionId),entry.selected);}
          guard(entry);const result=await entry.registry.execute(call,{signal,check:()=>guard(entry)});guard(entry);
          const used={name:call.name,ok:result?.ok!==false,...(result?.error?{error:result.error}:{}),sources:sourcesOf(result)};
          // ATB tools are registered once globally; native sessionId is supplied by the plugin.
          const state=entry.turns.get(call.sessionId);state?.toolsUsed.push(used);emit(entry,{type:'tool',sessionId:call.sessionId,...used});return result;
        },
        context:async(input,{signal})=>{
          const state=await prepareTurn(input,signal);
          return {prompt:promptFor(entry,state),rejected:entry.rejected};
        },
        observe:async(input,{signal})=>{
          if(input.type==='session-trash'){
            guard(entry);
            if(entry.selected===input.sessionId){
              // A remaining row may be archived. A fresh blank is always a
              // writable replacement and never resumes unrelated work.
              const next=await entry.runtime.control('create',{});
              entry.selected=next.sessionId;await persist(entry);guard(entry);emit(entry,{type:'selection',sessionId:entry.selected});
            }
            return {sessionId:entry.selected};
          }
          const state=input.type==='start'?await prepareTurn(input,signal):entry.turns.get(input.sessionId);
          guard(entry);
          if(input.type==='before-action'){
            const command=entry.commands.get(input.sessionId);
            if(command?.onBeforeAction && command.source==='voice' && input.name!==closingTool.name){
              if(!state||state.ended||state.requestId!==command.requestId||input.requestId!==command.requestId||entry.selected!==input.sessionId)throw new AiError('操作回合已失效。',409);
              if(state.context?.memoryAllowed&&!state.context.memoryAllowed())throw new AiError('记忆已清空，请重新提问。',409);
              command.actionReady??=actionAcknowledgements.wait(owner,{signal:AbortSignal.any([command.signal,signal]),announce:({token})=>command.onBeforeAction({token,text:state.answer.trim()?'':actionFallback(input.name)})});
              await command.actionReady;guard(entry);command.signal.throwIfAborted();
              if(state.ended||entry.selected!==input.sessionId)throw new AiError('操作回合已结束。',409);
            }
            return;
          }
          if(!state||state.ended)throw new AiError('本轮对话已结束。',409);
          if(state.context?.memoryAllowed&&!state.context.memoryAllowed())throw new AiError('记忆已清空，请重新提问。',409);
          if(input.type==='delta'){state.answer+=input.text;emit(entry,{type:'delta',sessionId:input.sessionId,text:input.text});await voiceCommand(entry,input.sessionId)?.onDelta?.(input.text);}
        },
        async *model(input,{signal}){
          guard(entry);
          // Titles/compaction are native auxiliary calls, never a spoken turn.
          if(input.purpose){yield* nativeModelStream({...input,messages:usableHistory(input.messages,[...entry.rejected,...entry.inFlight])},{request,current:getSettings(),instructions:'',signal});return;}
          const state=startTurn(entry,input.sessionId);
          state.fingerprint??=JSON.stringify(getSettings());
          if(state.fingerprint!==JSON.stringify(getSettings()))throw new AiError('助手配置已更改，请重新提问。',409);
          const messages=usableHistory(input.messages,entry.rejected),latest=messages.findLast(turnInput);
          state.user=textOf(latest);state.userId=latest?.id;state.requestId=latest?.source?.rpcId;state.personal=realUser(latest||{});
          // Write ahead of provider/tool work, not at turn/end. A forced reset or
          // process crash may prevent the native end notification from reaching us.
          if(state.userId&&!entry.inFlight.has(state.userId)){entry.inFlight.add(state.userId);await persist(entry);guard(entry);}
          state.limits??=dshToolLimits({definitions:input.tools||[]});
          state.calls=Math.max(state.calls,Number.isSafeInteger(input.atbToolCount)?input.atbToolCount:0);
          if(++state.rounds>state.limits.rounds+1)throw new AiError('模型工具调用达到限制，本轮已停止。',502);
          state.context??=await instructions(owner,{messages:messages.filter(realUser).map(m=>({role:'user',content:textOf(m)})),signal,check:()=>guard(entry)});
          if(state.context?.memoryAllowed&&!state.context.memoryAllowed())throw new AiError('记忆已清空，请重新提问。',409);
          for await(const chunk of nativeModelStream({...input,messages},{request,current:getSettings(),instructions:promptFor(entry,state),signal,
            final:state.rounds===state.limits.rounds+1||state.budgetClosed||state.calls>=state.limits.calls,
            onCalls:calls=>{
              if(calls.some(call=>state.callIds.has(call.id)))throw new AiError('模型重复工具标识，未执行。',502);
              const allowed=state.calls+calls.length<=state.limits.calls&&!state.budgetClosed?calls:[];
              if(allowed.length!==calls.length)state.budgetClosed=true;
              state.calls+=allowed.length;for(const call of calls)state.callIds.add(call.id);
              return {type:'atb-tool-policy',sessionId:input.sessionId,limit:state.limits.calls,allowed:allowed.map(({id,name})=>({id,name}))};
            },onDelta:text=>{
            guard(entry);state.answer+=text;emit(entry,{type:'delta',sessionId:input.sessionId,text});return voiceCommand(entry,input.sessionId)?.onDelta?.(text);
          }}))yield chunk;
        },
      });entry.runtime=runtime;
      if(task.closed)entry.closed=true;
      runtime.on('notification',notification=>{
        if(notification.method!=='session.event')return;
        const {sessionId,event}=notification.params;
        if(entry.closed||closing||!isAuthorized(owner))return;
        if(event.type==='turn/start')startTurn(entry,sessionId,event.data.turn);
        if(event.type==='user/message'&&['user','schedule'].includes(event.data.source?.kind)){
          const state=startTurn(entry,sessionId);state.user=textOf(event.data);state.userId=event.data.id;state.requestId=event.data.source?.rpcId;state.personal=realUser(event.data);
          emit(entry,{type:'user',sessionId,text:state.user,id:state.userId});
        }
        if(event.type!=='turn/end')return;
        const state=entry.turns.get(sessionId);if(!state||state.ended)return;
        state.ended=true;onBusy(owner,false);
        const reason=event.data.reason,success=reason.kind==='completed';
        state.error=success?null:new AiError(reason.error?.message||`本轮对话已停止（${reason.kind}）`,502);
        state.done=(async()=>{
          if(state.userId){if(!success&&!entry.rejected.includes(state.userId))entry.rejected.push(state.userId);entry.inFlight.delete(state.userId);await persist(entry);}
          if(success&&state.personal&&state.user&&state.answer){
            guard(entry);await onTurn(owner,{id:state.userId||randomUUID(),user:state.user,assistant:state.answer},{check:()=>guard(entry),memoryAllowed:state.context?.memoryAllowed});
          }
          emit(entry,{type:success?'reply':'error',sessionId,...(success?{reply:state.answer}:{error:state.error.message})});
        })().catch(error=>{state.error??=error;});
        const command=voiceCommand(entry,sessionId);
        void state.done.then(()=>command?.finished.resolve(state));
      });
      runtime.on('failure',error=>{
        if(task.closed||task.recovery||closing)return;
        for(const command of entry.commands.values())command.finished.reject(error);
        emit(entry,{type:'error',error:'DSH 原生运行时已退出，正在重新连接。'});
        // Keep the old owner reserved until its writes and child have drained.
        // The new runtime binds a fresh origin, so its outer CSP must reload too.
        task.recovery=reset(owner).catch(()=>{}).then(()=>emit(entry,{type:'restart'}));
      });
      try{
        guard(entry);
        await runtime.start();guard(entry);
        const items=(await runtime.control('list')).items;
        if(!items.some(item=>item.sessionId===entry.selected)){
          const created=await runtime.control('create',{});entry.selected=created.sessionId;await persist(entry);
        }
        if(modelSource==='dsh'){
          const settings=getSettings(),marker=path.join(home,'atb-imported-model.json');let imported=false;
          try{await readFile(marker);imported=true;}catch(error){if(error.code!=='ENOENT')throw error;}
          if(!imported&&[settings.baseUrl,settings.apiKey,settings.model].every(value=>typeof value==='string'&&value.trim())){
            try{
              const result=await runtime.control('bootstrap-atb-model',{sessionId:entry.selected,baseUrl:settings.baseUrl,apiKey:settings.apiKey,model:settings.model,selectedModels:settings.selectedModels,protocol:settings.protocol});guard(entry);
              if(result.imported||result.reason==='native-configured'){
                await writeFile(marker+'.tmp',JSON.stringify({version:1,status:result.imported?'imported':'native-configured'}),{mode:0o600});
                await replaceFile(marker+'.tmp',marker);
              }
            }catch{guard(entry);entry.modelImportError='已有模型配置未能导入，请在 DSH 模型设置中检查。';}
          }
        }
        return entry;
      }catch(error){await runtime.close();throw error;}
    })();owners.set(owner,task);
    try{return await task;}catch(error){if(owners.get(owner)===task)owners.delete(owner);throw error;}
  }
  async function select(owner,sessionId,{expected}={}){
    const entry=await entryFor(owner);guard(entry);
    if(typeof sessionId!=='string'||!(await entry.runtime.control('list')).items.some(item=>item.sessionId===sessionId))throw new AiError('该会话不存在或不属于当前账户',404);
    guard(entry);
    if(expected!==undefined&&entry.selected!==expected)throw new AiError('当前会话已切换，未清空新会话。',409);
    entry.selected=sessionId;await persist(entry);emit(entry,{type:'selection',sessionId});return {sessionId};
  }
  async function run(owner,{text,model,signal=AbortSignal.timeout(60000),onDelta,onBeforeAction,check=()=>{},source='voice'}){
    if(typeof text!=='string'||!text.trim()||text.length>4000)throw new AiError('对话内容无效或过长',400);
    const entry=await entryFor(owner);guard(entry);check();signal.throwIfAborted();
    const sessionId=entry.selected;
    if(entry.commands.has(sessionId))throw new AiError('上一条请求仍在处理中，请稍后再试',429);
    const command={onDelta,onBeforeAction,signal,source,requestId:randomUUID(),finished:deferred()};entry.commands.set(sessionId,command);
    let cancelTask,admission,submitted=false,admitted=false;
    const cancelled=()=>{if(submitted)cancelTask??=(async()=>{
      // Cancellation can arrive before native prompt admission. Settle that
      // acknowledgement first; a nonexistent turn has no turn/end to await.
      await admission;
      await entry.runtime.control('cancel',{sessionId},{signal:AbortSignal.timeout(5000)});
      await bounded(command.finished.promise,5000);
    })().catch(()=>reset(owner));};
    signal.addEventListener('abort',cancelled,{once:true});
    try{
      if((await entry.runtime.control('state',{sessionId})).running)throw new AiError('上一条请求仍在处理中，请稍后再试',429);
      if(modelSource==='atb'){const current=getSettings();await entry.runtime.control('model',{sessionId,provider:'atb',model:model||current.model||'configured-model'});}
      guard(entry);check();signal.throwIfAborted();
      submitted=true;
      admission=entry.runtime.control('prompt',{sessionId,requestId:command.requestId,content:[{type:'text',text}]},{signal:AbortSignal.timeout(10000)});
      await admission;admitted=true;signal.throwIfAborted();
      // Passive waits are native; no second agent loop or transcript injection.
      let result;do{result=await entry.runtime.control('wait',{sessionId,timeoutMs:10000},{signal});guard(entry);check();signal.throwIfAborted();}while(result.reason==='timeout');
      if(result.reason==='input-required')throw new AiError('此操作需要在主界面确认，请打开助手。',409);
      const state=await bounded(command.finished.promise,10000,signal);
      guard(entry);check();signal.throwIfAborted();if(state.error)throw state.error;
      return {answer:state.answer,toolsUsed:state.toolsUsed,sessionId,...(state.endConversation?{endConversation:true}:{})};
    }finally{
      signal.removeEventListener('abort',cancelled);
      if(signal.aborted&&submitted){cancelled();await cancelTask;
      }else if(submitted&&!admitted)await reset(owner);
      if(entry.commands.get(sessionId)===command)entry.commands.delete(sessionId);
    }
  }
  const modelStatus=async owner=>{const entry=await entryFor(owner);guard(entry);return {modelSource,...await entry.runtime.control('model-status',{sessionId:entry.selected})};};
  const modelState=async owner=>{
    const entry=await entryFor(owner);guard(entry);const sessionId=entry.selected;
    const catalog=await entry.runtime.control('model-catalog'),status=await modelStatus(owner);guard(entry);
    if(entry.selected!==sessionId)throw new AiError('当前会话已切换，请重试。',409);
    return {model:status.modelSelection?JSON.stringify(status.modelSelection):'',models:(catalog.groups||[]).flatMap(group=>(group.models||[]).map(model=>({id:JSON.stringify({provider:group.id,model:model.id}),name:`${group.name||group.id} · ${model.name||model.id}`})))};
  };
  const selectModel=async(owner,value)=>{
    let selection;try{selection=JSON.parse(value);}catch{throw new AiError('模型选择无效',400);}
    if(!selection||Object.keys(selection).sort().join(',')!=='model,provider'||typeof selection.provider!=='string'||typeof selection.model!=='string')throw new AiError('模型选择无效',400);
    const entry=await entryFor(owner);guard(entry);const sessionId=entry.selected;
    const catalog=await entry.runtime.control('model-catalog');guard(entry);
    if(!(catalog.groups||[]).some(group=>group.id===selection.provider&&group.models.some(model=>model.id===selection.model)))throw new AiError('请从当前可用模型中选择',400);
    if(entry.selected!==sessionId||(await entry.runtime.control('state',{sessionId})).running||entry.commands.has(sessionId))throw new AiError('请在当前对话结束后切换模型',409);
    await entry.runtime.control('model',{sessionId,...selection});guard(entry);emit(entry,{type:'model',sessionId});return modelState(owner);
  };
  const configureModel=async(owner,settings,{clearKey=false}={})=>{
    if(modelSource!=='dsh')return modelStatus(owner);
    const entry=await entryFor(owner);guard(entry);const sessionId=entry.selected;
    if((await entry.runtime.control('state',{sessionId})).running||entry.commands.has(sessionId))throw new AiError('请在对话结束后保存模型配置',409);
    guard(entry);if(entry.selected!==sessionId)throw new AiError('当前会话已切换，请重试。',409);
    const suffix=createHash('sha256').update(JSON.stringify([settings.apiSource,settings.provider,settings.baseUrl,settings.protocol])).digest('hex').slice(0,16);
    if(!settings.apiKey){
      if(clearKey)await entry.runtime.control('clear-atb-key',{provider:'atb-profile-'+suffix,baseUrl:settings.baseUrl});
      guard(entry);emit(entry,{type:'model',sessionId});return modelStatus(owner);
    }
    await entry.runtime.control('configure-atb-model',{sessionId,provider:'atb-profile-'+suffix,ref:'ATB_PROFILE_'+suffix.toUpperCase(),baseUrl:settings.baseUrl,apiKey:settings.apiKey,model:settings.model,selectedModels:settings.selectedModels,protocol:settings.protocol});
    guard(entry);delete entry.modelImportError;emit(entry,{type:'model',sessionId});return modelStatus(owner);
  };
  const balanceSettings=async owner=>{
    if(modelSource!=='dsh')return getSettings();
    const entry=await entryFor(owner);guard(entry);const sessionId=entry.selected;
    const value=await entry.runtime.control('balance-settings',{sessionId});guard(entry);
    if(entry.selected!==sessionId)throw new AiError('当前会话已切换，请重试。',409);
    return value;
  };
  const conversation=async owner=>{
    const entry=await entryFor(owner);guard(entry);const sessionId=entry.selected;
    const page=await entry.runtime.control('events',{address:{kind:'session',sessionId},maxMessages:100});
    const current=await entry.runtime.control('state',{sessionId});guard(entry);
    if(entry.selected!==sessionId)throw new AiError('当前会话已切换，请重新读取。',409);
    const messages=[];let visible=false,turn=[];
    for(const {event} of page.records||[]){
      if(event?.type==='turn/start'){visible=false;turn=[];}
      if(event?.type==='user/message'){
        const source=event.data.source?.kind;
        if(source==='user'){visible=true;turn=[];}
        else {if(source==='schedule'){visible=false;turn=[];}continue;}
      }
      if(visible&&['user/message','assistant/message'].includes(event?.type)){
        const message=event.type==='assistant/message'?event.data.message:event.data;
        const content=textOf(message).slice(0,16000);if(!content.trim())continue;
        const row={id:message.id||String(event.seq),role:event.type==='user/message'?'user':'assistant',content,status:'complete'};
        if(entry.rejected.includes(message.id))row.status='failed';
        messages.push(row);turn.push(row);
      }
      if(event?.type==='turn/end'){
        if(visible&&event.data.reason?.kind!=='completed')for(const row of turn)row.status='failed';
        visible=false;
      }
    }
    const active=entry.turns.get(sessionId);
    if(current.running&&active?.personal&&!active.ended){
      for(const row of turn)row.status='streaming';
      if(active.answer&&!turn.some(row=>row.role==='assistant'&&row.content===active.answer))messages.push({id:'active-'+active.userId,role:'assistant',content:active.answer.slice(0,16000),status:'streaming'});
    }
    return {sessionId,messages:messages.slice(-40),running:current.running===true};
  };
  const cancel=async owner=>{
    const entry=await entryFor(owner);guard(entry);const sessionId=entry.selected;
    if(!(await entry.runtime.control('state',{sessionId})).running)return {sessionId,cancelled:false};
    await entry.runtime.control('cancel',{sessionId});
    const signal=AbortSignal.timeout(10000);
    let result;do{result=await entry.runtime.control('wait',{sessionId,timeoutMs:1000},{signal});guard(entry);}while(result.reason==='timeout');
    await entry.turns.get(sessionId)?.done;guard(entry);
    return {sessionId,cancelled:true};
  };
  const info=async owner=>{const entry=await entryFor(owner);guard(entry);return {url:entry.runtime.url,origin:entry.runtime.origin,sessionId:entry.selected,...(entry.modelImportError?{modelImportError:entry.modelImportError}:{}),...await modelStatus(owner)};};
  const generate=async(owner,{messages,instructions,maxTokens,tools,signal,check=()=>{}})=>{
    const entry=await entryFor(owner);guard(entry);check();signal?.throwIfAborted();
    const result=await entry.runtime.control('generate',{sessionId:entry.selected,messages,instructions,maxTokens,tools},{signal});
    guard(entry);check();signal?.throwIfAborted();return result;
  };
  const createSession=async owner=>{const entry=await entryFor(owner);guard(entry);return entry.runtime.control('create',{});};
  const clearConversation=async owner=>{
    const entry=await entryFor(owner);guard(entry);const previous=entry.selected;
    await cancel(owner);guard(entry);
    if(entry.selected!==previous)throw new AiError('当前会话已切换，未清空新会话。',409);
    const {modelSelection,modelInherited}=await modelStatus(owner),created=await createSession(owner);guard(entry);
    if(entry.selected!==previous)throw new AiError('当前会话已切换，未清空新会话。',409);
    if(modelSelection&&!modelInherited)await entry.runtime.control('model',{sessionId:created.sessionId,...modelSelection});
    await select(owner,created.sessionId,{expected:previous});return {sessionId:created.sessionId,previousRetained:true};
  };
  const reset=async owner=>{
    const task=owners.get(owner);if(!task)return;task.closed=true;
    try{
      if(task.entry){
        const entry=task.entry;entry.closed=true;
        for(const state of entry.turns.values())if(!state.ended&&state.userId)entry.inFlight.add(state.userId);
        for(const command of entry.commands.values())command.finished.reject(new AiError('助手已重启，请重新提问',409));
        await persist(entry);
      }
    }finally{
      try{
        await task.entry?.runtime?.close();
        const entry=await task.catch(()=>null);
        if(entry){entry.closed=true;await entry.runtime.close();}
      }finally{
        const entry=task.entry;
        await entry?.writes.catch(()=>{});
        if(entry)for(const state of entry.turns.values())if(!state.ended){state.ended=true;onBusy(owner,false);}
        if(owners.get(owner)===task)owners.delete(owner);
      }
    }
  };
  const speech=async(owner,action,params,{signal}={})=>{
    const entry=await entryFor(owner);guard(entry);signal?.throwIfAborted();
    try{const result=await entry.runtime.control('speech-'+action,params,{signal});guard(entry);signal?.throwIfAborted();return result;}
    catch(error){guard(entry);signal?.throwIfAborted();throw new AiError(/^(DSH语音识别|所选DSH语音识别|音频格式)/.test(error.message)?error.message:'DSH语音识别失败，请检查DSH语音输入的模型准备状态后重试。',502);}
  };
  const pet=async(owner,action,value={})=>{const entry=await entryFor(owner);guard(entry);const sessionId=entry.selected;const result=await entry.runtime.control('pet',{action,value,sessionId});guard(entry);if(action==='poll'&&entry.selected!==sessionId)return {...result,events:[],speech:[]};return result;};
  const musicStatus=async(owner,after=0)=>{const entry=await entryFor(owner);guard(entry);const result=await entry.runtime.control('music-status',{after});guard(entry);return result;};
  Object.assign(emitter,{acknowledgeAction:(owner,token)=>actionAcknowledgements.acknowledge(owner,token),info,modelStatus,modelState,selectModel,configureModel,balanceSettings,clearConversation,generate,conversation,cancel,select,run,createSession,speech,pet,musicStatus,
    refresh:async owner=>{const task=owners.get(owner);if(task){const entry=await task;guard(entry);await entry.runtime.control('refresh');}},reset,
    close:async()=>{closing=true;await Promise.all([...owners.keys()].map(reset));},
  });return emitter;
}
