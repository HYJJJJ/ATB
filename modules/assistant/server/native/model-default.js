// Deployment policy: only the Models settings action changes the global default.
// Keep DSH's own validation, serialized session selections and durable config editor.
import {AsyncLocalStorage} from 'node:async_hooks';

export function installModelDefault(ctx){
 const defaults=ctx.agentDefaultModel,save=defaults.saveSelection,allowed=new AsyncLocalStorage();
 const wrappers=new Map(),selections=new WeakMap();
 defaults.saveSelection=function(value){return allowed.getStore()?save.call(this,value):Promise.resolve();};
 async function attach(agent){
  if(wrappers.has(agent)||!agent.session)return;
  const snapshot=await ctx.sessionQuery.readSession(agent.session.id);
  const state={explicit:snapshot.events.some(event=>event.type==='model/selection')};
  selections.set(agent,state);
  const current=agent.model.current,select=agent.model.select;
  agent.model.current=function(){return state.explicit?current.call(this):{...defaults.currentSelection()};};
  agent.model.select=function(value){
   // Native select elides a choice equal to the last request. Persist the first
   // explicit choice even in that case so it stays an override after restart.
   if(!state.explicit){agent.session.append('model/selection',{...value});state.explicit=true;return;}
   return select.call(this,value);
  };
  wrappers.set(agent,()=>{agent.model.current=current;agent.model.select=select;});
 }
 ctx.on('agent/created',({agent})=>attach(agent));
 ctx.on('agent/disposed',({agent})=>{wrappers.get(agent)?.();wrappers.delete(agent);});
 ctx.effect(()=>()=>{defaults.saveSelection=save;for(const restore of wrappers.values())restore();wrappers.clear();});
 const ready=Promise.all(ctx.agents.list().map(attach));
 const set=async value=>{
  await ready;
  if(typeof value?.provider!=='string'||typeof value?.model!=='string')throw Error('请选择默认模型');
  const catalog=await ctx.sessionController.modelCatalog();
  if(!catalog.groups.some(group=>group.id===value.provider&&group.models.some(model=>model.id===value.model)))throw Error('默认模型当前不可用');
  const selection={provider:value.provider,model:value.model};
  await ctx.llm.resolveCallConfig(selection);
  await allowed.run(true,()=>defaults.saveSelection(selection));
  return {default:{...defaults.currentSelection()}};
 };
 return {ready,set,catalog:()=>ctx.sessionController.modelCatalog(),inherited:async sessionId=>{
  const resolved=await ctx.sessionController.resolveAgent(sessionId);
  if('error' in resolved)throw resolved.error;
  return !selections.get(resolved.agent)?.explicit;
 }};
}

export function registerModelDefaultRoute(ctx,policy){
 ctx.webServer.register({kind:'exact',path:'/atb-native/models/default',handler:async(req,res)=>{
  const reply=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
  const admission=await ctx.connection.admit(req);
  if(admission.rejection){reply(admission.rejection,{error:'登录已失效'});return;}
  if(!['GET','POST'].includes(req.method)){reply(405,{});return;}
  if(req.method==='POST'&&req.headers.origin!==ctx.webServer.getOrigin()){reply(403,{});return;}
  try{
   if(req.method==='GET'){reply(200,await policy.catalog());return;}
   let bytes=0;const parts=[];for await(const part of req){bytes+=part.length;if(bytes>4096)throw Error('请求过大');parts.push(part);}
   reply(200,await policy.set(JSON.parse(Buffer.concat(parts).toString())));
  }catch(error){reply(400,{error:error.message});}
 }});
}
