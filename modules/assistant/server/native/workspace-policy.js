import {RemoteError} from '@deepseek-ai/dsh-typert-protocol';

// Match the durable identity, never the display name: other workspaces may
// share a name, and renaming the assistant workspace must not remove its guard.
export function protectAssistantWorkspace(ctx,workspace){
  const registry=ctx.workspaceRegistry,original=registry.delete;
  const guarded=async function(id,...args){
    if(id===workspace.id)throw new RemoteError('workspace/protected','小鲸鱼默认工作区不能删除。',{workspaceId:id});
    return original.call(this,id,...args);
  };
  registry.delete=guarded;
  ctx.effect(()=>()=>{if(registry.delete===guarded)registry.delete=original;});
}

export function registerWorkspacePolicyRoute(ctx,workspace){
  ctx.webServer.register({kind:'exact',path:'/atb-native/workspaces/policy',handler:async(req,res)=>{
    const admission=await ctx.connection.admit(req);
    const status=admission.rejection|| (req.method==='GET'?200:405);
    res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});
    res.end(JSON.stringify(status===200?{protectedWorkspaceId:workspace.id}:{error:'工作区信息不可用'}));
  }});
}
