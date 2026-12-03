// Synthetic fixture-only probe for upstream archival/search state. Never loaded
// by the production profile.
export const inject=['webServer','connection','workspaceRegistry','sessionController','sessionQuery'];
export function apply(ctx){
  ctx.webServer.register({kind:'exact',path:'/fixture/session-trash',handler:async(req,res)=>{
    const admission=await ctx.connection.admit(req);if(admission.rejection){res.writeHead(admission.rejection);res.end();return;}
    const url=new URL(req.url,'http://fixture');
    try{
      // Enable the real optional SQLite search only after synthetic runtime
      // initialization; the SDK fixture defaults to header-only indexing.
      if(url.searchParams.get('action')==='enable-search')ctx.sessionQuery.config.openAt='first-search';
      if(url.searchParams.get('action')==='archive')await ctx.workspaceRegistry.archiveSession(url.searchParams.get('id'));
      if(url.searchParams.get('action')==='unarchive')await ctx.workspaceRegistry.unarchiveSession(url.searchParams.get('id'));
      const search=await ctx.sessionController.search({query:'隔离删除测试'},AbortSignal.timeout(10000));
      res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({archived:ctx.workspaceRegistry.archivedSessionIds,search}));
    }catch(error){res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:error.message}));}
  }});
}
