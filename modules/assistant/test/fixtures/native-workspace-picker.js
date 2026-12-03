// Synthetic OS-chooser result used only by the isolated workspace UI test.
import path from 'node:path';
export const inject=['directoryPicker','webServer','connection','workspaceRegistry'];
export function apply(ctx){
  const original=ctx.directoryPicker.capability;
  ctx.directoryPicker.capability=()=>({kind:'native',pick:async()=>path.join(process.env.ATB_DSH_HOME,'..','fixture-project')});
  ctx.effect(()=>()=>{ctx.directoryPicker.capability=original;});
  ctx.webServer.register({kind:'exact',path:'/fixture/workspaces',handler:async(req,res)=>{
    const admission=await ctx.connection.admit(req);
    if(admission.rejection){res.writeHead(admission.rejection);res.end();return;}
    try{
      const url=new URL(req.url,'http://fixture');
      if(url.searchParams.has('delete'))await ctx.workspaceRegistry.delete(url.searchParams.get('delete'));
      const items=ctx.workspaceRegistry.list().map(row=>({id:row.id,path:row.path,title:row.title,sessionIds:row.sessionIds}));
      res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({items}));
    }catch(error){res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:error.message}));}
  }});
}
