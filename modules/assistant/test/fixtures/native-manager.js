// Test-only native service driver. Never part of the application profile.
export const name='fixture-manager';
export const inject=['webServer','connection','pluginManager'];
export function apply(ctx){
  ctx.webServer.register({kind:'exact',path:'/fixture-manager',handler:async(req,res)=>{
    const admission=await ctx.connection.admit(req);if(admission.rejection){res.writeHead(admission.rejection);res.end();return;}
    try{
      let body='';for await(const part of req)body+=part;
      const {method,args=[]}=JSON.parse(body);
      if(!['installBundle','setBundleEnabled','removeBundle','listBundles'].includes(method))throw Error('Unknown fixture operation');
      const result=await ctx.pluginManager[method](...args);
      res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(result));
    }catch(error){res.writeHead(500);res.end(JSON.stringify({error:error.message}));}
  }});
}
