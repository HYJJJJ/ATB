import { createNativeHost } from './host.js';
import { AiError } from '../../../../server/ai-settings.js';
import {speechWave} from './speech.js';

export function createNativeRoutes(options){
  const host=createNativeHost(options),journals=new Map();let sequence=0;
  host.on('event',event=>{
    const rows=journals.get(event.owner)||[];rows.push({...event,cursor:++sequence});
    journals.set(event.owner,rows.slice(-256));
  });
  return {host,
    async handle(req,res,pathname,owner,checkSession=()=>{}){
      if(!pathname.startsWith('/api/assistant/native/'))return false;
      const send=(status,value)=>{if(!res.destroyed){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value));}};
      try{
        const speechAction=pathname.match(/^\/api\/assistant\/native\/speech\/(status|prepare|transcribe)$/)?.[1];
        if(speechAction){
          const controller=new AbortController(),onClose=()=>{if(!res.writableFinished)controller.abort();};res.once('close',onClose);
          const guard=()=>{checkSession();controller.signal.throwIfAborted();};
          const sessionGuard=setInterval(()=>{try{guard();}catch(error){controller.abort(error);}},500);sessionGuard.unref?.();
          try{
          guard();
          if(speechAction==='status'&&req.method==='GET'){const result=await host.speech(owner,'status',{}, {signal:controller.signal});guard();send(200,result);return true;}
          if(req.method!=='POST'||speechAction==='status'){send(405,{error:'请求方法无效'});return true;}
          let sameOrigin=false;try{const origin=new URL(req.headers.origin);sameOrigin=origin.protocol==='https:'&&origin.host===req.headers.host;}catch{}
          if(!sameOrigin||req.headers['content-type']?.split(';')[0]!=='application/json'){send(403,{error:'请求来源无效'});return true;}
          const limit=speechAction==='transcribe'?1300000:4096;
          if(Number(req.headers['content-length'])>limit){req.resume();send(413,{error:'语音请求过长'});return true;}
          let bytes=0;const chunks=[];for await(const chunk of req.iterator({destroyOnReturn:false})){bytes+=chunk.length;if(bytes>limit){req.resume();send(413,{error:'语音请求过长'});return true;}chunks.push(chunk);}
          let body;try{body=JSON.parse(Buffer.concat(chunks).toString());if(!body||Array.isArray(body)||typeof body!=='object'||Object.keys(body).some(key=>speechAction!=='transcribe'||key!=='pcm'))throw Error();if(speechAction==='transcribe')speechWave(body.pcm);}catch{throw new AiError('音频请求格式无效，最长30秒',400);}
          guard();const result=await host.speech(owner,speechAction,body,{signal:controller.signal});guard();send(200,result);return true;
          }finally{clearInterval(sessionGuard);res.removeListener('close',onClose);}
        }
        if(pathname==='/api/assistant/native/capabilities'&&req.method==='GET'){send(200,await options.capabilities(owner));return true;}
        if(pathname==='/api/assistant/native/conversation'&&req.method==='GET'){send(200,await host.conversation(owner));return true;}
        if(pathname==='/api/assistant/native/music/status'&&req.method==='GET'){
          const after=Number(new URL(req.url,'https://local').searchParams.get('after')||0);if(!Number.isSafeInteger(after)||after<0)throw new AiError('音乐事件游标无效',400);
          checkSession();const result=await host.musicStatus(owner,after);checkSession();send(200,result);return true;
        }
        if(pathname==='/api/assistant/native/pet/poll'&&req.method==='GET'){checkSession();const result=await host.pet(owner,'poll');checkSession();send(200,result);return true;}
        if(pathname==='/api/assistant/native/model-state'&&req.method==='GET'){send(200,await host.modelState(owner));return true;}
        if(pathname.endsWith('/info')&&req.method==='GET'){send(200,{enabled:true,...await host.info(owner),cursor:sequence});return true;}
        if(pathname.endsWith('/events')&&req.method==='GET'){
          const cursor=Number(new URL(req.url,'https://local').searchParams.get('after'));
          if(!Number.isSafeInteger(cursor)||cursor<0)throw new AiError('事件游标无效',400);
          send(200,{cursor:sequence,events:(journals.get(owner)||[]).filter(row=>row.cursor>cursor).map(({owner,...row})=>row)});return true;
        }
        if(!['/api/assistant/native/select','/api/assistant/native/new','/api/assistant/native/capabilities','/api/assistant/native/cancel','/api/assistant/native/model-select','/api/assistant/native/model-configure','/api/assistant/native/conversation','/api/assistant/native/pet/event'].includes(pathname)){send(404,{error:'接口不存在'});return true;}
        if(req.method!=='POST'){send(405,{error:'请求方法无效'});return true;}
        let sameOrigin=false;try{const origin=new URL(req.headers.origin);sameOrigin=origin.protocol==='https:'&&origin.host===req.headers.host;}catch{}
        if(!sameOrigin||req.headers['content-type']?.split(';')[0]!=='application/json'){send(403,{error:'请求来源无效'});return true;}
        let bytes=0;const chunks=[];for await(const chunk of req){bytes+=chunk.length;if(bytes>(pathname.endsWith('/pet/event')?70000:4096))throw new AiError('请求过长',413);chunks.push(chunk);}
        let body;try{body=JSON.parse(Buffer.concat(chunks).toString());}catch{throw new AiError('请求格式无效',400);}
        if(pathname.endsWith('/pet/event')){
          if(!body||!['state','delta','reply','proactive','notice','reset','visibility'].includes(body.type)||Object.keys(body).some(key=>!['type','text','phase','enabled'].includes(key))||body.text!==undefined&&(typeof body.text!=='string'||body.text.length>16000)||body.phase!==undefined&&(typeof body.phase!=='string'||body.phase.length>32)||body.type==='visibility'&&typeof body.enabled!=='boolean')throw new AiError('桌宠事件无效',400);
          checkSession();const result=await host.pet(owner,'event',body);checkSession();send(200,result);return true;
        }
        if(pathname==='/api/assistant/native/model-configure'){
          if(!body||Object.keys(body).some(key=>key!=='clearKey')||body.clearKey!==undefined&&typeof body.clearKey!=='boolean')throw new AiError('模型配置参数无效',400);
          const settings=options.getSettings();
          send(200,settings.apiSource==='platform'?await host.configureModel(owner,settings,{clearKey:body.clearKey===true}):{configured:false,reason:'module-custom'});return true;
        }
        if(pathname==='/api/assistant/native/model-select'){if(!body||typeof body.model!=='string'||Object.keys(body).length!==1)throw new AiError('模型选择无效',400);send(200,await host.selectModel(owner,body.model));return true;}
        if(pathname==='/api/assistant/native/conversation'){if(body?.action!=='clear'||Object.keys(body).length!==1)throw new AiError('清空参数无效',400);send(200,await host.clearConversation(owner));return true;}
        if(pathname==='/api/assistant/native/cancel'){if(!body||Object.keys(body).length)throw new AiError('取消参数无效',400);send(200,await host.cancel(owner));return true;}
        if(pathname==='/api/assistant/native/capabilities'){
          if(!body?.capabilities||typeof body.capabilities!=='object'||Array.isArray(body.capabilities)||Object.keys(body).some(key=>key!=='capabilities'))throw new AiError('能力配置无效',400);
          send(200,await options.capabilities(owner,body.capabilities));return true;
        }
        const session=pathname.endsWith('/new')?await host.createSession(owner):body;
        send(200,await host.select(owner,session?.sessionId));
      }catch(error){send(error instanceof AiError?error.status:502,{error:error instanceof AiError?error.message:'原生助手暂时无法连接，请重试。'});}
      return true;
    },
    async reset(owner){
      await host.reset(owner);
      journals.set(owner,[{type:'restart',source:'native',cursor:++sequence}]);
    },
    close:()=>host.close(),
  };
}
