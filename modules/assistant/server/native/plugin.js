// Native DSH host plugin. No separate agent loop and no whitelist of plugin tools.
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { LlmAdapter, resolveRetryPolicy,createUserMessage } from '@deepseek-ai/dsh-llm';
import { auxiliaryMessages } from './auxiliary.js';
import { importAtbModel, configureAtbModel,clarifyImportedProvider } from './model-import.js';
import {nativeSpeech} from './speech.js';
import {migrateCreatorSessions} from './creator-migration.js';
import {installModelDefault,registerModelDefaultRoute} from './model-default.js';
import {installMusicState} from './music-state.js';
import {confineWorkspaceFiles,imagePresentationInstructions} from './workspace-files.js';
import {installSessionTrash,registerSessionTrashRoute} from './session-trash.js';
import {protectAssistantWorkspace,registerWorkspacePolicyRoute} from './workspace-policy.js';
import { credentialKey, isCredentialKeySegment } from '@deepseek-ai/dsh-credentials';

export const name='atb-native';
export const inject=['llm','tools','webServer','connection','sessionController','systemPrompt','settingsController','credentialsController','sessionQuery','workspaceRegistry','agentPresets','sessionPersistence','sessions','agentDefaultModel','agents','workspaceFiles'];
export async function apply(ctx){
  // The SDK can resolve its initial model while the plugin awaits settings or
  // workspace migration. Register the selected legacy provider before yielding.
  const endpoint=process.env.ATB_DSH_BRIDGE,token=process.env.ATB_DSH_TOKEN;
  const budgets=new Map(),legacy=process.env.ATB_DSH_MODEL_SOURCE==='atb';
  const call=async(route,body,signal)=>{
    const response=await fetch(endpoint+route,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(body),signal});
    if(!response.ok)throw Error((await response.json().catch(()=>({}))).error||'ATB 服务连接失败');
    return response;
  };
  class Adapter extends LlmAdapter{
    providerInfo(provider){return {id:provider,name:'ATB 对话模型'};}
    providerRetryPolicy(){return resolveRetryPolicy({mode:'normal',maxRetries:0},'ATB');}
    async listModels(provider){const response=await call('/models',{});return (await response.json()).models.map(model=>({provider,...model}));}
    async resolveModel(provider,id,signal){const models=await this.listModels(provider);return {...(models.find(model=>model.id===id)||{provider,id,name:id}),context:{contextWindow:65536}};}
    async *stream(options){
      const latest=options.messages?.findLast(message=>message.role==='user'&&['user','schedule'].includes(message.source?.kind));
      let budget=budgets.get(options.sessionId);
      if(!options.purpose&&(!budget||budget.userId!==latest?.id)){budget={userId:latest?.id,used:0,limit:options.tools?.some(tool=>tool.name==='desktop_interact')?12:6,allowed:new Map(),seen:new Set()};budgets.set(options.sessionId,budget);}
      let hostPolicy=false;if(budget&&!options.purpose)budget.allowed=new Map();
      const response=await call('/model',{...options,signal:undefined,atbToolCount:budget?.used||0},options.signal);
      const decoder=new TextDecoder();let buffer='';
      for await(const part of response.body){
        buffer+=decoder.decode(part,{stream:true});
        let line;while((line=buffer.indexOf('\n'))>=0){const row=buffer.slice(0,line);buffer=buffer.slice(line+1);if(!row)continue;const chunk=JSON.parse(row);if(chunk.type==='bridge-error')throw Error(chunk.error);
          if(chunk.type==='atb-tool-policy'){hostPolicy=true;if(budget){budget.limit=chunk.limit;budget.allowed=new Map(chunk.allowed.map(call=>[call.id,call.name]));}continue;}
          if(!hostPolicy&&budget&&chunk.type==='block-end'&&chunk.block.type==='tool-call')budget.allowed.set(chunk.block.id,chunk.block.name);
          yield chunk;
        }
      }
      buffer+=decoder.decode();if(buffer.trim())throw Error('ATB 模型响应不完整');
    }
  }
  if(legacy)ctx.llm.registerAdapter(['atb'],new Adapter());
  confineWorkspaceFiles(ctx.workspaceFiles,process.cwd(),{registeredRoots:()=>ctx.workspaceRegistry.list().map(row=>row.path)});
  ctx.systemPrompt.section({name:'atb:image-presentation',order:ctx.systemPrompt.getSectionOrder('DELIVERABLE_FILE_REFERENCES')+1,text:imagePresentationInstructions});
  const modelDefault=installModelDefault(ctx);await modelDefault.ready;
  registerModelDefaultRoute(ctx,modelDefault);
  const musicState=installMusicState(ctx);
  // Do not resolve the creator preset here: its schedule tools depend on the
  // scheduler that is deliberately waiting for this plugin's ready service.
  const creatorMigration=await migrateCreatorSessions(ctx);
  // DSH deliberately disables a blank conversation's composer without a
  // registered workspace. SDK cwd alone does not register or attach one.
  const workspace=await ctx.workspaceRegistry.create(process.cwd(),'小鲸鱼');
  protectAssistantWorkspace(ctx,workspace);
  registerWorkspacePolicyRoute(ctx,workspace);
  const previousHome=process.env.ATB_DSH_HOME;
  for(const row of (await ctx.sessionController.list({},AbortSignal.timeout(10000))).items){
    if(!row.cwd||ctx.workspaceRegistry.list().some(item=>item.sessionIds.includes(row.sessionId)))continue;
    if(path.relative(process.cwd(),row.cwd)==='')await workspace.attachSession(row.sessionId);
    else if(previousHome&&path.relative(previousHome,row.cwd)===''){
      // Earlier builds created sessions in the runtime home. Keep their ids,
      // models and journals; only restore their missing workspace membership.
      const historical=await ctx.workspaceRegistry.create(previousHome,'小鲸鱼（历史会话）');
      await historical.attachSession(row.sessionId);
    }
  }
  // SDK provides transport here; the web SessionController owns agents. Its
  // scheduler must resume through that same owner rather than SDK-owned copies.
  ctx.on('schedule/resolve-agent',async sessionId=>{
    const resolved=await ctx.sessionController.resolveAgent(sessionId);
    if('error' in resolved)throw resolved.error;
    return resolved.agent;
  },{prepend:true});
  // A native guard covers ATB tools and dynamically installed plugin tools alike.
  // Nested native dispatches share their root call's admission and the same counter.
  ctx.tools.guard(exec=>{
    if(!legacy)return;
    const budget=budgets.get(exec.agent?.session?.id||exec.agent?.id),root=budget?.allowed.get(exec.rootCallId||exec.callId);
    if(!budget||!root||(!exec.parent&&root!==exec.name)||budget.seen.has(exec.callId)||budget.used>=budget.limit)return '本轮查询预算已用完，此批额外工具未执行。请根据已有结果回答。';
    budget.seen.add(exec.callId);budget.used++;
  });
  const sessionTrash=await installSessionTrash(ctx,{changed:async sessionId=>(await call('/observe',{type:'session-trash',sessionId})).json()});
  registerSessionTrashRoute(ctx,sessionTrash);
  ctx.on('tools/execute',async(exec,next)=>{
    exec.signal.throwIfAborted();
    if(!exec.parent && exec.name!=='end_voice_conversation' && exec.agent?.session){
      const session=exec.agent.session,latest=session.deriveMessages().findLast(message=>message.role==='user'&&['user','schedule'].includes(message.source?.kind));
      await call('/observe',{type:'before-action',sessionId:session.id,name:exec.name,requestId:latest?.source?.rpcId},exec.signal);
    }
    exec.signal.throwIfAborted();return next();
  });
  if(!legacy){
    const claimed=new WeakMap();
    ctx.on('agent/inbox/claimed',({agent,message,turn})=>{if(message.role==='user'&&['user','schedule'].includes(message.source?.kind))claimed.set(agent,{message,turn});});
    // Assemble persona and memory through DSH's durable prompt channel. Requests
    // remain immutable; native providers, retries and tool dispatch own their work.
    ctx.on('system-prompt/assemble',async(assembly,context,next)=>{
      const result=await next(),agent=context.agent;
      if(!agent?.session)return result;
      const messages=agent.session.deriveMessages(),pending=claimed.get(agent)?.message;
      if(pending&&!messages.some(message=>message.id===pending.id))messages.push(pending);
      const value=await (await call('/context',{sessionId:agent.session.id,messages},context.signal)).json();
      if(value.rejected?.some(id=>messages.some(message=>message.id===id))){
        // Keep the visible journal while durably excluding failed work from
        // future provider input, using DSH's supported surface replacements.
        const snapshot=await ctx.sessionQuery.readSurface(agent.session.id),ranges=[];let range;
        for(const event of snapshot.events){
          if(event.type==='user/message'&&['user','schedule'].includes(event.data.source?.kind)){
            if(range)ranges.push(range);range=value.rejected.includes(event.data.id)?[]:null;
          }
          if(range)range.push(event.seq);
        }
        if(range)ranges.push(range);
        for(const seqs of ranges)if(seqs.length){
          agent.session.append('user/message',createUserMessage({content:[{type:'text',text:'此前未完成的回合已隔离，不重放其请求。'}],source:{kind:'runtime-context'}}),{surfaceOp:{op:'replace',startSeq:seqs[0],endSeq:seqs.at(-1)},sourceEventSeqs:seqs});
        }
      }
      if(value.prompt){
        result.sections=result.sections.filter(section=>section.name!=='deployment:persona-prefix');
        result.sections.push({name:'atb:persona-memory',text:value.prompt,interpolate:false});
      }
      return result;
    });
    ctx.on('llm/stream',async function*(options,next){
      if(options.purpose||!options.sessionId){yield* next();return;}
      await call('/observe',{type:'start',sessionId:options.sessionId,messages:options.messages},options.signal);
      for await(const chunk of next()){
        if(chunk.type==='text-delta'&&chunk.text)await call('/observe',{type:'delta',sessionId:options.sessionId,text:chunk.text},options.signal);
        yield chunk;
      }
    });
  }
  let toolDisposers=[];
  const refresh=async()=>{
    const definitions=await (await call('/tools',{})).json();
    for(const dispose of toolDisposers)dispose();toolDisposers=[];
    for(const tool of definitions.tools)toolDisposers.push(ctx.tools.register({...tool,
      output:{schema:{},render:(_args,result)=>[{type:'text',text:JSON.stringify(result)}]},
      execute:async(args,exec)=>{
        exec.signal.throwIfAborted();
        const requestId=tool.name==='end_voice_conversation'?exec.agent?.session?.deriveMessages().findLast(message=>message.role==='user'&&['user','schedule'].includes(message.source?.kind))?.source?.rpcId:undefined;
        return (await call('/tool',{name:tool.name,arguments:JSON.stringify(args),id:exec.callId,sessionId:exec.sessionId||exec.agent?.session?.id,...(requestId?{requestId}:{})},exec.signal)).json();
      },
    }));
  };
  await refresh();ctx.on('dispose',()=>{for(const dispose of toolDisposers)dispose();});
  ctx.webServer.register({kind:'exact',path:'/atb-native/ui-config',handler:async(req,res)=>{
    const admission=await ctx.connection.admit(req);
    if(req.method!=='GET'||admission.rejection){res.writeHead(admission.rejection||405);res.end();return;}
    try{const value=await (await call('/ui',{})).json();res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));}
    catch{res.writeHead(401);res.end();}
  }});
  ctx.webServer.register({kind:'exact',path:'/atb-native/control',handler:async(req,res)=>{
    const send=(status,value)=>{if(res.destroyed)return;res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
    if(req.method!=='POST'||req.headers.origin||req.headers.authorization!=='Bearer '+token){send(403,{error:'Forbidden'});return;}
    try{
      let bytes=0;const parts=[];for await(const part of req){bytes+=part.length;if(bytes>1300000)throw Error('Request too large');parts.push(part);}
      const {method,params={}}=JSON.parse(Buffer.concat(parts).toString());
      const cancelled=new AbortController();
      res.once('close',()=>{if(!res.writableFinished)cancelled.abort();});
      const signal=AbortSignal.any([cancelled.signal,AbortSignal.timeout(65000)]);
      if(method==='pet'){
        const pet=ctx.get('atbPet',false);
        send(200,pet?await pet.invoke(params.action,params.value,params.sessionId):{installed:false,visible:false,events:[],speech:[]});return;
      }
      if(['speech-status','speech-prepare','speech-transcribe'].includes(method)){send(200,await nativeSpeech(ctx,method.slice(7),params,signal));return;}
      const selected=async()=>{
        const result=await ctx.sessionController.resolveAgent(params.sessionId);
        if('error' in result)throw result.error;
        return result.agent.model.current();
      };
      const methods={
        'creator-status':async()=>{
          // Settings writes reconcile the Loader. Run this migration only after
          // SDK initialization has awaited it, never from this plugin's apply().
          await clarifyImportedProvider(ctx);
          const creator=await ctx.agentPresets.resolve('cordis');
          if(creator.broken)throw Error('DSH 创造模式加载失败：'+creator.broken);
          return creatorMigration;
        },
        create:()=>ctx.sessionController.create({...(!params.workspaceId&&!params.cwd?{workspaceId:workspace.id}:{}),...params}),list:()=>ctx.sessionController.list({},signal),
        model:()=>ctx.sessionController.selectModel(params),state:()=>ctx.sessionController.state(params,signal),
        prompt:()=>ctx.sessionController.prompt({...params,requestId:params.requestId||randomUUID(),mode:'queue'},signal),
        wait:()=>ctx.sessionController.wait(params,signal),cancel:()=>ctx.sessionController.cancel(params,signal),
        events:()=>ctx.sessionController.events(params,signal),refresh:async()=>{await refresh();return {ok:true};},
        'model-status':async()=>{
          const modelSelection=await selected();let modelReady=false;
          if(modelSelection)try{modelReady=(await ctx.llm.listModels(modelSelection.provider)).some(model=>model.id===modelSelection.model);}catch{}
          return {modelSelection,modelReady,modelInherited:await modelDefault.inherited(params.sessionId)};
        },
        'model-catalog':()=>ctx.sessionController.modelCatalog(),
        'model-default':()=>modelDefault.set(params),
        'music-status':()=>musicState.query(params.after||0),
        'session-trash':()=>sessionTrash.list(),
        'trash-session':()=>sessionTrash.trash(params.sessionId),
        'restore-session':()=>sessionTrash.restore(params.sessionId),
        'balance-settings':async()=>{
          const selection=await selected();if(!selection)return {};
          const profile=ctx.settingsController.describe().namespaces.find(item=>item.ns==='llm-pi-ai')?.value?.providers?.[selection.provider];
          // Read the same credential seam as the installed Pi adapter. Never
          // substitute the old ATB account when a native provider is selected.
          const credentials=ctx.get('credentials');
          let apiKey;
          if(profile?.apiKeyEnv)apiKey=(await credentials?.resolve(profile.apiKeyEnv))?.value;
          else if(isCredentialKeySegment(selection.provider)){
            const record=await credentials?.readRecord(credentialKey('llm-pi-ai',selection.provider));
            if(record?.kind==='api-key')apiKey=record.key;
          }
          const baseUrl=profile?.baseURL||(selection.provider==='deepseek'?'https://api.deepseek.com':undefined);
          // OAuth, provider-specific headers and unknown ambient authentication
          // cannot safely be treated as a bearer token for balance endpoints.
          return typeof baseUrl==='string'&&typeof apiKey==='string'&&apiKey?{baseUrl,apiKey}:{};
        },
        'settings-update':()=>ctx.settingsController.update(params.namespace,params.patch,params.revision),
        'credential-set':async()=>{await ctx.credentialsController.set(params.ref,params.value);return {ok:true};},
        'bootstrap-atb-model':async()=>{const result=await importAtbModel(ctx,params);if(result.imported)await modelDefault.set({provider:'atb-imported',model:params.model});return result;},
        'configure-atb-model':()=>configureAtbModel(ctx,params),
        'clear-atb-key':async()=>{
          if(!/^atb-profile-[a-f0-9]{16}$/.test(params.provider))throw Error('Invalid ATB provider');
          const profiles=ctx.settingsController.describe().namespaces.find(item=>item.ns==='llm-pi-ai')?.value?.providers||{};
          for(const id of [params.provider,'atb-imported']){
            const profile=profiles[id],ref=profile?.apiKeyEnv;
            if(profile?.baseURL===params.baseUrl&&typeof ref==='string'&&/^ATB_(?:PROFILE_|IMPORTED_MODEL_)/.test(ref))await ctx.credentialsController.unset(ref);
          }
          return {cleared:true};
        },
        generate:async()=>{
          const selection=await selected();if(!selection)throw Error('请先在 DSH 模型设置中选择可用模型。');
          let answer='';const calls=[];
          for await(const chunk of ctx.llm.stream({...selection,system:params.instructions||'',messages:auxiliaryMessages(params.messages||[],selection),tools:params.tools,maxTokens:params.maxTokens||512,purpose:'atb-auxiliary',signal})){
            if(chunk.type==='text-delta')answer+=chunk.text;
            if(chunk.type==='block-end'&&chunk.block.type==='tool-call')calls.push(chunk.block);
            if(answer.length>16000||calls.length>12)throw Error('原生辅助回复超过限制。');
            if(chunk.type==='finish'&&['error','aborted'].includes(chunk.reason.kind))throw Error(chunk.reason.failure?.message||'原生模型请求未完成。');
          }
          return {answer,calls};
        },
      };
      if(!Object.hasOwn(methods,method)){send(400,{error:'Unknown method'});return;}
      send(200,await methods[method]());
    }catch(error){send(500,{error:error.message});}
  }});
  await call('/ready',{url:ctx.connection.authenticatedUrl(ctx.webServer.getOrigin()),origin:ctx.webServer.getOrigin()});
  ctx.provide('atbCreatorReady',creatorMigration);
}
