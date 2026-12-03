import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {RemoteError} from '@deepseek-ai/dsh-typert-protocol';
import {replaceFile} from './persistence.js';

// DSH exposes archive but no durable delete API. Keep journals intact and
// use an account-local tombstone together with its supported archive gate.
export async function installSessionTrash(ctx,{home=process.env.ATB_DSH_HOME,changed=async()=>({})}={}){
  const file=path.join(home,'atb-session-trash.json');let items=[],queue=Promise.resolve();
  try{const saved=JSON.parse(await readFile(file,'utf8'));if(saved.version!==1||!Array.isArray(saved.items))throw Error('会话回收站记录无效');items=saved.items;}catch(error){if(error.code!=='ENOENT')throw error;}
  const has=id=>items.some(row=>row.sessionId===id);
  const check=id=>{if(has(id))throw new RemoteError('session/trashed','该会话已移入回收站，请先恢复。',{sessionId:id});};
  const save=async next=>{await writeFile(file+'.tmp',JSON.stringify({version:1,items:next}),{mode:0o600});await replaceFile(file+'.tmp',file);items=next;};
  const serial=fn=>{const task=queue.catch(()=>{}).then(fn);queue=task;return task;};
  const controller=ctx.sessionController,originals=new Map();
  const wrap=(name,fn)=>{const original=controller[name];if(typeof original!=='function')return;originals.set(name,original);controller[name]=fn(original.bind(controller));};
  const rawList=controller.list.bind(controller),unarchive=ctx.workspaceRegistry.unarchiveSession;
  wrap('list',original=>async(...args)=>{const value=await original(...args);return {...value,items:value.items.filter(row=>!has(row.sessionId))};});
  wrap('search',original=>async(...args)=>{const value=await original(...args);return {...value,items:value.items.filter(row=>!has(row.sessionId))};});
  for(const name of ['resolveAgent','selectModel','rename','fork','prompt','updateQueue','state','wait','page','events','projections','create']){
    wrap(name,original=>(request,...args)=>{check(typeof request==='string'?request:request?.sessionId||request?.address?.sessionId);return original(request,...args);});
  }
  for(const name of ['follow','observeEvent','observeProjections','observeState']){
    wrap(name,original=>async function*(request,...args){check(request?.sessionId||request?.address?.sessionId);for await(const value of original(request,...args)){check(request?.sessionId||request?.address?.sessionId);yield value;}});
  }
  ctx.workspaceRegistry.unarchiveSession=function(id,...args){check(id);return unarchive.call(this,id,...args);};
  ctx.tools.guard(exec=>has(exec.sessionId||exec.agent?.session?.id)?'该会话已移入回收站，请先恢复。':undefined);
  ctx.effect(()=>()=>{for(const [name,original] of originals)controller[name]=original;ctx.workspaceRegistry.unarchiveSession=unarchive;});
  const list=()=>({items:items.map(row=>({...row}))});
  const trash=sessionId=>serial(async()=>{
    if(typeof sessionId!=='string'||!sessionId)throw Error('会话无效');
    if(!has(sessionId)){
      const row=(await rawList({},AbortSignal.timeout(10000))).items.find(row=>row.sessionId===sessionId);
      if(!row)throw Error('该会话不存在或不属于当前账户');
      const wasArchived=ctx.workspaceRegistry.archivedSessionIds.includes(sessionId);
      await ctx.workspaceRegistry.archiveSession(sessionId,{stopActivity:true});
      await save([...items,{sessionId,title:typeof row.projections?.values?.title==='string'?row.projections.values.title:'未命名会话',deletedAt:new Date().toISOString(),wasArchived}]);
    }
    // Removal updates the existing list model; durable list/search filtering
    // prevents a page reload or reconnect from resurrecting the same row.
    ctx.emit('api-session/removed',sessionId);
    return {...list(),...await changed(sessionId)};
  });
  const restore=sessionId=>serial(async()=>{
    const row=items.find(item=>item.sessionId===sessionId);if(!row)throw Error('该会话不在回收站');
    // Persist removal first: a crash before unarchive leaves a normal archived
    // row recoverable through the original UI, never an unguarded hidden writer.
    await save(items.filter(item=>item!==row));
    if(!row.wasArchived)await unarchive.call(ctx.workspaceRegistry,sessionId);
    const summary=(await rawList({},AbortSignal.timeout(10000))).items.find(item=>item.sessionId===sessionId);
    if(summary)ctx.emit('api-session/added',summary);
    return list();
  });
  return {list,trash,restore,check};
}

export function registerSessionTrashRoute(ctx,policy){
  ctx.webServer.register({kind:'exact',path:'/atb-native/sessions/trash',handler:async(req,res)=>{
    const reply=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
    const admission=await ctx.connection.admit(req);
    if(admission.rejection){reply(admission.rejection,{error:'登录已失效'});return;}
    if(!['GET','POST'].includes(req.method)){reply(405,{});return;}
    if(req.method==='POST'&&req.headers.origin!==ctx.webServer.getOrigin()){reply(403,{});return;}
    try{
      if(req.method==='GET'){reply(200,policy.list());return;}
      let bytes=0;const parts=[];for await(const part of req){bytes+=part.length;if(bytes>4096)throw Error('请求过大');parts.push(part);}
      const body=JSON.parse(Buffer.concat(parts).toString());
      if(!['delete','restore'].includes(body.action))throw Error('操作无效');
      reply(200,await policy[body.action==='delete'?'trash':'restore'](body.sessionId));
    }catch(error){reply(400,{error:error.message});}
  }});
}
