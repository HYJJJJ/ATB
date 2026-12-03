import { sessionToken } from '../../../server/accounts.js';
import { HardwareController,validateSwitch } from './controller.js';

const properties={target:{type:'string',enum:['pc','xbox'],description:'pc 默认切主屏 DP；xbox 切主屏 HDMI2'},monitor:{type:'string',enum:['main','secondary'],description:'主屏或副屏；副屏必须用户明确指定'},input:{type:'string',enum:['DP1','HDMI1','HDMI2']}};
const definitions=[
  {name:'monitor_status',description:'查询本机显示器当前输入源。主屏Q27G2G3R4B有DP/HDMI1/HDMI2，副屏GQ27B36H有DP/HDMI1；接口不能判断所有端口是否接线。',parameters:{type:'object',properties:{},additionalProperties:false}},
  {name:'monitor_input',description:'按用户明确要求切换屏幕输入源。DP接PC，Xbox接主屏HDMI2。“切到Xbox”用target=xbox，“切回电脑”用target=pc，默认只切主屏；只有明确要求副屏才指定monitor=secondary。也可用monitor与input指定接口，不与target混用input。结果仅代表I-Menu接受指令，不能声称已看到Xbox画面；失败不重复调用。',parameters:{type:'object',properties,additionalProperties:false}},
];
const localAddress=value=>['127.0.0.1','::1','::ffff:127.0.0.1'].includes(value);
const empty={definitions:[],execute:async()=>({ok:false,error:'hardware-unavailable'})};
export default async function createModule({accounts,hardwareController}={}){
  const controller=hardwareController||new HardwareController();let closed=false;
  const supported=()=>!closed&&(Boolean(hardwareController)||process.platform==='win32');
  const execute=async(call,context={})=>{
    try{
      context.signal?.throwIfAborted();context.check?.();
      if(!supported())throw Error('本机硬件模块仅支持 Windows，且需要运行 I-Menu');
      if(!definitions.some(tool=>tool.name===call.name))throw Error('不支持此硬件操作');
      if(typeof call.arguments!=='string'||call.arguments.length>1024)throw Error('参数格式无效');
      const args=JSON.parse(call.arguments);
      if(!args||typeof args!=='object'||Array.isArray(args))throw Error('参数格式无效');
      if(call.name==='monitor_status'&&Object.keys(args).length)throw Error('查询屏幕不接受额外参数');
      if(call.name==='monitor_input')validateSwitch(args);
      const data=await (call.name==='monitor_status'?controller.status(context):controller.switchInput(args,context));
      return {ok:true,data};
    }catch(error){context.signal?.throwIfAborted();context.check?.();return {ok:false,error:'hardware-failed',message:error.message};}
  };
  return {
    assistantTools(owner){return supported()&&accounts?.record?.username===owner?{definitions,execute}:empty;},
    async handle(req,res,pathname){
      if(!pathname.startsWith('/api/hardware/'))return false;
      const reply=(status,body)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(req.method==='HEAD'?undefined:JSON.stringify(body));};
      const session=accounts.session(sessionToken(req));
      if(!session){reply(401,{error:'请先登录 ATB'});return true;}
      if(!localAddress(req.socket.remoteAddress)||session.user.role!=='admin'){reply(403,{error:'请在本机 ATB 中调整硬件'});return true;}
      if(!supported()){reply(503,{error:'本机硬件模块仅支持 Windows，且需要运行 I-Menu'});return true;}
      const controllerAbort=new AbortController();res.once('close',()=>{if(!res.writableFinished)controllerAbort.abort();});
      const context={signal:controllerAbort.signal,check:()=>{if(!accounts.session(sessionToken(req)))throw Error('登录已过期');}};
      try{
        if(pathname==='/api/hardware/monitors'&&['GET','HEAD'].includes(req.method)){reply(200,await controller.status(context));return true;}
        if(pathname!=='/api/hardware/input'){reply(404,{error:'接口不存在'});return true;}
        if(req.method!=='POST'){reply(405,{error:'请使用 POST 切换输入源'});return true;}
        let sameOrigin=false;try{const origin=new URL(req.headers.origin);sameOrigin=origin.protocol===(req.socket.encrypted?'https:':'http:')&&origin.host===req.headers.host;}catch{}
        if(!sameOrigin){reply(403,{error:'请从本平台页面提交切换'});return true;}
        if(req.headers['content-type']?.split(';')[0]!=='application/json'){reply(400,{error:'请提交 JSON 参数'});return true;}
        let body='';for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>1024){reply(413,{error:'参数过大'});return true;}}
        const args=JSON.parse(body);validateSwitch(args);reply(200,await controller.switchInput(args,context));
      }catch(error){if(!res.destroyed)reply(400,{error:error instanceof SyntaxError?'参数 JSON 无效':error.message});}
      return true;
    },
    async close(){if(closed)return;closed=true;await controller.close();},
  };
}
