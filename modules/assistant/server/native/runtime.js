import http from 'node:http';
import https from 'node:https';
import { fork,spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { EventEmitter,once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareNativeProfile } from './profile.js';

const require=createRequire(import.meta.url);
const privateNode=()=>path.join(path.dirname(require.resolve('node/package.json')),'bin',process.platform==='win32'?'node.exe':'node');
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});promise.catch(()=>{});return {promise,resolve,reject};};

export function createNativeRuntime({home,workspace=path.join(home,'workspace'),tls,ca,models=async()=>[],tools=async()=>[],execute,model,context=async()=>({prompt:''}),observe=async()=>{},petChat,petHistory,petBalance,petImage,extra=[],surfaceOrigin,marketPath,petPath,petElectronPath,modelSource='dsh',speechModelDir}){
  const emitter=new EventEmitter(),ready=deferred(),initialized=deferred(),token=randomBytes(32).toString('hex');
  let child,server,startTask,closeTask,closing=false,url,origin;
  const controllers=new Set();
  const fail=error=>{ready.reject(error);initialized.reject(error);emitter.emit('failure',error);};
  async function start(){
    if(closing)throw Error('Native runtime closed');
    return startTask??=(async()=>{
      await mkdir(workspace,{recursive:true,mode:0o700});
      const {patch}=await prepareNativeProfile(home,{tls,extra,surfaceOrigin,marketPath,petPath,modelSource,speechModelDir});
      if(closing)throw Error('Native runtime closed');
      server=http.createServer(async(req,res)=>{
        const reply=(status,value)=>{if(!res.destroyed){res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));}};
        const controller=new AbortController();controllers.add(controller);
        res.once('close',()=>{if(!res.writableFinished)controller.abort();});
        try{
          if(closing||req.method!=='POST'||req.headers.origin||req.headers.authorization!=='Bearer '+token){reply(403,{error:'Forbidden'});return;}
          let bytes=0;const parts=[];for await(const part of req){bytes+=part.length;if(bytes>4*1024*1024)throw Error('Native request too large');parts.push(part);}
          const body=JSON.parse(Buffer.concat(parts).toString());
          if(req.url==='/ready'){
            const checked=new URL(body.origin);if(!['http:','https:'].includes(checked.protocol)||checked.hostname!=='127.0.0.1'||!checked.port)throw Error('Invalid native address');
            if(new URL(body.url).origin!==checked.origin)throw Error('Invalid native URL');
            url=body.url;origin=checked.origin;reply(200,{ok:true});ready.resolve();return;
          }
          if(req.url==='/models'){reply(200,{models:await models()});return;}
          if(req.url==='/ui'){await models();reply(200,{surfaceOrigin});return;}
          if(req.url==='/tools'){reply(200,{tools:await tools()});return;}
          if(req.url==='/tool'){reply(200,await execute(body,{signal:controller.signal}));return;}
          if(req.url==='/context'){reply(200,await context(body,{signal:controller.signal}));return;}
          if(req.url==='/observe'){reply(200,await observe(body,{signal:controller.signal})||{ok:true});return;}
          if(req.url==='/pet-chat'&&petChat){reply(200,await petChat(body,{signal:controller.signal}));return;}
          if(req.url==='/pet-history'&&petHistory){reply(200,await petHistory());return;}
          if(req.url==='/pet-balance'&&petBalance){reply(200,await petBalance(body,{signal:controller.signal}));return;}
          if(req.url==='/pet-image'&&petImage){reply(200,await petImage(body,{signal:controller.signal}));return;}
          if(req.url!=='/model'){reply(404,{});return;}
          res.writeHead(200,{'Content-Type':'application/x-ndjson','Cache-Control':'no-store'});
          for await(const chunk of model(body,{signal:controller.signal})){
            controller.signal.throwIfAborted();
            if(!res.write(JSON.stringify(chunk)+'\n'))await once(res,'drain',{signal:controller.signal});
          }
          res.end();
        }catch(error){
          if(!res.destroyed){if(res.headersSent)res.end(JSON.stringify({type:'bridge-error',error:error.message})+'\n');else reply(500,{error:error.message});}
        }finally{controllers.delete(controller);}
      });
      await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
      if(closing){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));throw Error('Native runtime closed');}
      const environment=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/(?:KEY|TOKEN|SECRET|PASSWORD|DSH_|NODE_OPTIONS|ELECTRON_RUN_AS_NODE)/i.test(key)));
      if(petPath){
        if(petElectronPath)environment.DSH_PET_ELECTRON_PATH=petElectronPath;
        else environment.DSH_PET_IN_PROCESS='1'; // Tests/headless hosts never download another Electron.
        environment.DSH_PET_GPU_SANDBOX='1';
      }
      if(marketPath){const key=Object.keys(environment).find(key=>key.toLowerCase()==='path')||'PATH';environment[key]=path.join(path.dirname(marketPath),'.bin')+path.delimiter+(environment[key]||'');}
      child=fork(fileURLToPath(new URL('./runner.js',import.meta.url)),[],{execPath:privateNode(),execArgv:[],windowsHide:true,stdio:['ignore','ignore','pipe','ipc'],env:environment});
      child.stderr.resume(); // Plugin diagnostics may contain user data; never forward them to the UI.
      child.on('error',fail);
      child.on('exit',()=>{if(!closing)fail(Error('DSH 原生运行时已退出'));});
      child.on('message',message=>{
        if(message.type==='initialized')initialized.resolve();
        if(message.type==='failure')fail(Error(message.error));
        if(message.type==='notification')emitter.emit('notification',message.notification);
      });
      child.send({type:'start',home,workspace,patch,bridge:`http://127.0.0.1:${server.address().port}`,token,modelSource});
      let timer;
      try{
        await Promise.race([Promise.all([ready.promise,initialized.promise]),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('DSH 原生运行时启动超时')),40000);})]);
        await requestControl('creator-status',{});
      }
      catch(error){await close();throw error;}finally{clearTimeout(timer);}
      return {url,origin};
    })();
  }
  async function control(method,params={}, {signal}={}){
    await start();if(closing)throw Error('Native runtime closed');
    return requestControl(method,params,signal);
  }
  function requestControl(method,params,signal){
    const body=JSON.stringify({method,params}),target=new URL('/atb-native/control',origin);
    return new Promise((resolve,reject)=>{
      const request=(target.protocol==='https:'?https:http).request(target,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,'Content-Length':Buffer.byteLength(body)},...(ca?{ca}:{}),signal:signal||AbortSignal.timeout(70000)},response=>{
        const parts=[];let bytes=0;response.on('data',part=>{bytes+=part.length;if(bytes>8*1024*1024){request.destroy(Error('Native response too large'));return;}parts.push(part);});response.on('error',reject);
        response.on('end',()=>{try{const result=JSON.parse(Buffer.concat(parts).toString());if(response.statusCode!==200)throw Error(result.error||'Native request failed');resolve(result);}catch(error){reject(error);}});
      });request.on('error',reject);request.end(body);
    });
  }
  function close(){return closeTask??=(async()=>{
    closing=true;ready.reject(Error('Native runtime closed'));initialized.reject(Error('Native runtime closed'));
    for(const controller of controllers)controller.abort();
    if(child&&child.exitCode===null&&child.signalCode===null){
      child.send({type:'stop'},()=>{});let timer;
      const exited=await Promise.race([once(child,'exit').then(()=>true),new Promise(resolve=>{timer=setTimeout(()=>resolve(false),9000);})]);clearTimeout(timer);
      if(!exited){
        if(process.platform==='win32')await new Promise(resolve=>{const killer=spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});killer.on('error',resolve);killer.on('exit',resolve);});else child.kill('SIGKILL');
      }
    }
    if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  })();}
  Object.assign(emitter,{start,control,close});
  return Object.defineProperties(emitter,{url:{get:()=>url},origin:{get:()=>origin},pid:{get:()=>child?.pid}});
}
