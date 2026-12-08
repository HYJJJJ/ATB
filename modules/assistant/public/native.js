import { activate } from './presence-provider.js';
import { createAssistantVoice } from './assistant-voice.js';
import { readChatReply } from './chat-stream.js';
import { createNativeCameraHost } from './native-camera.js';
import { withFaceModel, describeFaces } from './presence-face.js';
import { validateEnrollment } from './presence-state.js';
import { cleanModelText } from '/model-content.js';
const $=id=>document.getElementById(id),frame=$('native-frame');
let user,needsSetup=false,info,cursor=0,polling=false,connecting=false,provider,closed=false,version=0,lastIdentityCheck=0,nativeReady=false,pendingNavigation;
let foregroundReady=Promise.resolve(),foregroundActive=false,foregroundVersion=0;
let voiceState={active:false,phase:'off'},chatController,cameraHost,faceController;
let chatGeneration=0,voiceGeneration=0;
function stopVoice(){voiceGeneration++;voice.setOutputDevice?.('');return voice.stop();}
function cancelChat(){chatGeneration++;chatController?.abort();}
async function api(url,body,signal){
  if(url==='/api/assistant/voice/open'){
    const epoch=version,origin=info?.origin,stateVersion=foregroundVersion;
    let ready;do{ready=foregroundReady;await ready;}while(ready!==foregroundReady);
    signal?.throwIfAborted();
    if(epoch!==version||origin!==info?.origin||!foregroundActive||stateVersion!==foregroundVersion)throw new DOMException('语音已停止','AbortError');
  }
  if(!info&&!url.startsWith('/api/auth/')&&url!=='/api/assistant/native/info')throw Error('助手连接已关闭');
  const headers={...(body!==undefined?{'Content-Type':'application/json'}:{}),...(info&&!['/api/auth/session','/api/assistant/native/info'].includes(url)?{'X-ATB-Native-Origin':info.origin}:{})};
  const response=await fetch(url,{headers,signal:signal||AbortSignal.timeout(70000),...(body!==undefined?{method:'POST',body:JSON.stringify(body)}:{})});
  const result=await response.json();if(!response.ok)throw Error(result.error||'请求失败');return result;
}
const companion=(type,value={})=>window.atbDesktop?.hasModule('assistant')?window.atbDesktop.invokeModule('assistant','companion',{action:'event',event:{type,account:user?.username||'',...value}}).catch(()=>{}):Promise.resolve();
async function sendChat(text,{signal,onDelta,fromVoice=false,onConversationEnd,onBeforeAction}={}){
  if(typeof text!=='string'||!text.trim()||text.length>4000)throw Error('请输入1–4000字的消息');
  const epoch=version,origin=info?.origin,sessionId=info?.sessionId,turn=++chatGeneration;if(!origin)throw Error('助手连接已关闭');
  const controller=new AbortController();chatController?.abort();chatController=controller;
  const aborted=()=>controller.abort();signal?.addEventListener('abort',aborted,{once:true});if(signal?.aborted)controller.abort();
  try{
    const response=await fetch('/api/assistant/chat',{method:'POST',headers:{'Content-Type':'application/json','X-ATB-Native-Origin':origin},signal:controller.signal,body:JSON.stringify({messages:[{role:'user',content:text.trim()}],fromVoice,stream:true,...(fromVoice&&onBeforeAction?{actionAcknowledgement:true}:{})})});
    if(!response.ok){const result=await response.json();throw Error(result.error||'对话请求失败');}
    const current=()=>epoch===version&&origin===info?.origin&&sessionId===info?.sessionId&&turn===chatGeneration;
    const reply=await readChatReply(response,{signal:controller.signal,onBeforeAction,acknowledgeAction:token=>{if(!current())throw new DOMException('对话已停止','AbortError');return api('/api/assistant/action-played',{token},controller.signal);},onConversationEnd:()=>{if(current()&&fromVoice)return onConversationEnd?.();},onDelta:part=>{if(!current())throw new DOMException('对话已停止','AbortError');return onDelta?.(part);}});
    if(!current())throw new DOMException('对话已停止','AbortError');return reply;
  }finally{signal?.removeEventListener('abort',aborted);if(chatController===controller)chatController=null;}
}
const voice=createAssistantVoice({api,useNativeRecognition:()=>Boolean(info),native:null,sendMessage:sendChat,canChat:()=>Boolean(user&&info),onLevel:level=>post({type:'workspace-event',event:{type:'voice-level',level}}),onMetrics:value=>post({type:'workspace-event',event:{type:'voice-metrics',value}}),onState:value=>{voiceState=value;post({type:'workspace-event',event:{type:'voice-state',value}});if(foregroundActive!==Boolean(value.active))foregroundVersion++;foregroundActive=Boolean(value.active);foregroundReady=companion('state',{...value,nativeForeground:true});},onError:showError});
const removeCompanionCommand=window.atbDesktop?.onCompanionCommand?.(command=>{
  if(command.action==='toggleVoice'&&voice.active)return stopVoice();
  if(command.action==='navigate'||command.action==='persona')navigateNative(command.page||'persona');
});
function showError(error){if(error?.name==='AbortError')return;const text=typeof error==='string'?error:error.message;$('native-error').textContent=text;$('native-error').hidden=false;post({type:'workspace-event',event:{type:'error',error:text}});}
function post(body){if(info)frame.contentWindow?.postMessage({channel:'atb-native',...body},info.origin);}
// A shell served while the runtime was unavailable has no permission to embed
// its later origin. Obtain a new authenticated document instead of broadening CSP.
window.addEventListener('securitypolicyviolation',event=>{
  if(closed||!info||event.disposition!=='enforce'||event.effectiveDirective!=='frame-src')return;
  try{
    if(new URL(event.blockedURI).origin!==info.origin)return;
    const key='atb.native.framing-recovery';
    if(sessionStorage.getItem(key)===info.origin){showError('助手界面加载被阻止，请重新打开窗口。');return;}
    sessionStorage.setItem(key,info.origin);
    location.reload();
  }catch{showError('助手界面加载被阻止，请重新打开窗口。');}
});
const removeMusicControl=window.atbDesktop?.onMusicControl?.(action=>{if(info&&['previous','toggle','next'].includes(action))post({type:'music-control',action});});
window.atbOpenNativeConversation=()=>post({type:'conversation'});
const navigationPages=new Set(['main','assistant','freecamera','rustdesk','servers','model','persona','voice','faces','platform','tools']);
pendingNavigation=new URLSearchParams(location.search).get('open');
if(!navigationPages.has(pendingNavigation))pendingNavigation=undefined;
function navigateNative(page){
  if(!navigationPages.has(page))return;
  pendingNavigation=page;
  if(info&&nativeReady){post({type:'navigate',page});pendingNavigation=undefined;}
}
function sync(){if(info)post({type:'session',sessionId:info.sessionId});}
async function connect(){
  if(connecting||closed)return;
  connecting=true;
  try{
  const epoch=++version;$('native-error').hidden=true;
  const session=await api('/api/auth/session');if(closed||epoch!==version)return;
  user=session.user;needsSetup=session.needsSetup;document.documentElement.classList.toggle('native-connected',Boolean(user));$('native-auth').hidden=Boolean(user);$('native-logout').hidden=!user;
  if(!user){frame.hidden=true;frame.removeAttribute('src');$('native-status').textContent='请登录';$('native-auth-title').textContent=needsSetup?'创建 ATB 管理员':'登录 ATB';$('native-submit').textContent=needsSetup?'创建并登录':'登录';return;}
  $('native-status').textContent='正在加载原生助手';
  const next=window.atbDesktop?.nativeAssistant?await window.atbDesktop.nativeAssistant():await api('/api/assistant/native/info');
  if(closed||epoch!==version)return;
  if(!next.enabled)throw Error('请使用原生助手启动入口');
  const target=new URL(next.origin);if(target.protocol!=='https:'||target.hostname!=='127.0.0.1')throw Error('助手地址无效');
  info=next;cursor=next.cursor;nativeReady=false;frame.src=next.url;frame.hidden=false;
  sessionStorage.setItem('atb.native','1');$('native-status').textContent='服务已连接 · '+user.username;
  provider??=await activate({api});
  if(next.modelImportError)showError(next.modelImportError);
  }finally{connecting=false;}
}
async function releaseConnection(){
  void window.atbDesktop?.updateMusic?.({available:false,playing:false,track:null}).catch(()=>{});
  version++;cursor=0;nativeReady=false;frame.hidden=true;frame.removeAttribute('src');
  cancelChat();faceController?.abort();cameraHost?.close();cameraHost=null;
  provider?.close();provider=null;companion('state',{phase:'idle',active:false,text:'',nativeForeground:true});
  try{await stopVoice();}finally{info=null;}
}
$('native-login').addEventListener('submit',event=>{event.preventDefault();const form=event.currentTarget,fields=new FormData(form);void api('/api/auth/'+(needsSetup?'setup':'login'),{username:fields.get('username'),password:fields.get('password')}).then(()=>{form.reset();location.reload();}).catch(showError);});
$('native-logout').addEventListener('click',()=>void api('/api/auth/logout',{}).then(async()=>{await releaseConnection();return connect();}).catch(showError));
// The unprivileged native surface receives only these authenticated settings APIs.
const apiPaths={
  GET:new Set(['/api/assistant/settings','/api/assistant/voice/status','/api/assistant/memory','/api/assistant/native/capabilities','/api/assistant/presence','/api/platform/settings','/api/platform/modules','/api/auth/session','/api/platform/billing/volcengine/balance?refresh=1','/api/assistant/native/voice-state','/api/assistant/native/conversation','/api/rustdesk/config','/api/rustdesk/status']),
  POST:new Set(['/api/assistant/settings','/api/assistant/voice/settings','/api/assistant/voice/catalog','/api/assistant/memory','/api/assistant/native/capabilities','/api/assistant/presence','/api/assistant/native/preview','/api/assistant/native/preview-stop','/api/platform/settings','/api/platform/billing/volcengine','/api/auth/account','/api/assistant/native/desktop','/api/assistant/native/cities','/api/assistant/native/faces-extract','/api/assistant/native/camera','/api/assistant/native/voice-toggle','/api/assistant/native/voice-stop','/api/assistant/native/chat','/api/assistant/native/chat-stop','/api/assistant/native/rustdesk'])
};
for(const path of ['/api/assistant/balance','/api/assistant/balance?refresh=1','/api/assistant/opportunity','/api/assistant/native/model-state','/api/assistant/native/speech/status','/api/platform/ai'])apiPaths.GET.add(path);
for(const path of ['/api/assistant/models','/api/assistant/test','/api/platform/ai','/api/platform/ai/models','/api/platform/ai/test','/api/rustdesk/config','/api/assistant/native/model-select','/api/assistant/native/conversation','/api/assistant/native/speak','/api/assistant/native/voice-interrupt'])apiPaths.POST.add(path);
async function extractFaces(body,check){
  if(!Array.isArray(body?.images)||body.images.length<3||body.images.length>8)throw Error('请提供3–8张人脸照片');
  faceController?.abort();const controller=new AbortController();faceController=controller;const seen=new Set();let total=0;
  try{return await withFaceModel(async()=>{
    const descriptors=[];
    for(const image of body.images){
      controller.signal.throwIfAborted();check();
      if(image?.type!=='image/jpeg'||typeof image.data!=='string'||image.data.length>1400000||!/^[A-Za-z0-9+/]*={0,2}$/.test(image.data))throw Error('照片格式无效');
      const bytes=Uint8Array.from(atob(image.data),value=>value.charCodeAt(0));total+=bytes.byteLength;
      if(bytes.byteLength>1048576||total>4194304)throw Error('照片大小超过限制');
      const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).join(',');if(seen.has(digest))throw Error('请使用不同角度的照片');seen.add(digest);
      const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/jpeg'}));
      try{
        if(bitmap.width>1024||bitmap.height>1024||bitmap.width<80||bitmap.height<80)throw Error('照片尺寸无效');
        const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;canvas.getContext('2d').drawImage(bitmap,0,0);
        const faces=await describeFaces(canvas);controller.signal.throwIfAborted();check();
        if(faces.length!==1||!faces[0])throw Error('每张照片必须有一张清晰的单人人脸');descriptors.push(faces[0]);canvas.width=canvas.height=0;
      }finally{bitmap.close();}
    }
    return {descriptors:validateEnrollment(descriptors)};
  },controller.signal);}finally{if(faceController===controller)faceController=null;}
}
async function virtualRequest(value,check){
  const body=value.body||{};
  if(value.path==='/api/platform/ai'&&value.body){const result=await api(value.path,body);check();await api('/api/assistant/native/model-configure',body.clearKey===true?{clearKey:true}:{});return result;}
  if(value.path==='/api/assistant/native/speak'){
    if(typeof body.text!=='string'||!body.text.trim()||body.text.length>16000)throw Error('朗读内容无效');
    const cleaned=cleanModelText(body.text);if(cleaned.removed||!cleaned.content.trim())throw Error('朗读内容含无效工具标记');
    await voice.read(cleaned.content);check();return {ok:true};
  }
  if(value.path==='/api/assistant/native/voice-interrupt'){if(voice.active)await voice.interrupt();return {ok:true};}
  if(value.path==='/api/assistant/native/conversation'&&value.body){
    if(body.action!=='clear'||Object.keys(body).length!==1)throw Error('操作无效');
    cancelChat();await stopVoice();check();return api(value.path,body);
  }
  if(value.path==='/api/assistant/native/voice-state')return voiceState;
  if(value.path==='/api/assistant/native/voice-toggle'){if(voice.active)await stopVoice();else await voice.start();return {ok:true};}
  if(value.path==='/api/assistant/native/voice-stop'){await stopVoice();return {ok:true};}
  if(value.path==='/api/assistant/native/chat-stop'){cancelChat();await stopVoice();await api('/api/assistant/native/cancel',{});return {ok:true};}
  if(value.path==='/api/assistant/native/chat'){
    const speaking=voiceGeneration,sessionId=info.sessionId,pending=sendChat(body.text),turn=chatGeneration,reply=await pending;check();
    const status=await voice.status();check();
    if(turn!==chatGeneration||speaking!==voiceGeneration||sessionId!==info?.sessionId)throw new DOMException('对话已停止','AbortError');
    if(status.settings?.enabled)void voice.read(reply).catch(showError);return {ok:true};
  }
  if(value.path==='/api/assistant/native/camera'){if(!cameraHost){const epoch=version,origin=info?.origin;cameraHost=createNativeCameraHost({desktop:window.atbDesktop,check:()=>Boolean(info&&!closed&&epoch===version&&origin===info.origin)});}return cameraHost.request(body);}
  if(value.path==='/api/assistant/native/cities'){if(typeof body.query!=='string'||body.query.length>100)throw Error('城市查询无效');return api('/api/assistant/companion/cities?q='+encodeURIComponent(body.query));}
  if(value.path==='/api/assistant/native/faces-extract')return extractFaces(body,check);
  if(value.path==='/api/assistant/native/desktop'){
    if(body.module!=='assistant'||!window.atbDesktop?.hasModule('assistant'))return {supported:false};
    if(body.action==='companion-settings')return window.atbDesktop.invokeModule('assistant','companion',{action:'settings',...(body.settings?{settings:body.settings}:{})});
    const actions={'presence-status':'status','presence-devices':'devices','presence-pause':'pause','presence-restart':'start'};
    if(!actions[body.action])throw Error('操作不受支持');
    if(body.action==='presence-restart')await window.atbDesktop.invokeModule('assistant','presence',{action:'stop'});
    return window.atbDesktop.invokeModule('assistant','presence',{action:actions[body.action]});
  }
  if(value.path==='/api/assistant/native/rustdesk'){
    if(!['status','open','connect','localConfiguration','copyConfiguration'].includes(body.action)||!window.atbDesktop?.hasModule('rustdesk'))throw Error('请使用桌面版打开远控');
    if(body.action==='connect'&&(typeof body.id!=='string'||!/^\d[\d -]{4,30}$/.test(body.id)))throw Error('设备ID无效');
    if(body.action==='copyConfiguration')return window.atbDesktop.invokeModule('rustdesk',body.action,{text:body.text});
    return window.atbDesktop.invokeModule('rustdesk',body.action,body.action==='connect'?{id:body.id}:{});
  }
  return api(value.path,value.body);
}
async function broker(value){
  const requestId=value.requestId,epoch=version,boundOrigin=info?.origin;
  if(typeof requestId!=='string'||!/^atb-ui-[0-9]{1,12}$/.test(requestId))return;
  const respond=body=>{if(epoch===version&&info)post({type:'api-result',requestId,...body});};
  const method=Object.hasOwn(value,'body')?'POST':'GET';
  if(!user||!apiPaths[method].has(value.path)){respond({error:'Settings request is not allowed'});return;}
  let size;try{size=new TextEncoder().encode(JSON.stringify(value)).byteLength;}catch{respond({error:'Invalid settings request'});return;}
  if(size>(value.path==='/api/assistant/native/faces-extract'?5700000:65536)){respond({error:'Settings request is too large'});return;}
  try{
    const identity=await api('/api/assistant/native/info');
    if(epoch!==version||closed||identity.origin!==boundOrigin){respond({error:'Settings connection has changed'});return;}
    if(value.path==='/api/assistant/native/preview'){
      const text=value.body?.text,outputId=value.body?.outputId;
      if(typeof text!=='string'||!text.trim()||text.length>600){respond({error:'Preview text must contain 1–600 characters'});return;}
      if(outputId!==undefined&&(typeof outputId!=='string'||outputId.length>512)){respond({error:'输出设备无效'});return;}
      const speaking=++voiceGeneration;
      voice.setOutputDevice?.(outputId||'');
      try{
        await voice.read(text);
        const current=await api('/api/assistant/native/info');
        if(epoch!==version||closed||current.origin!==boundOrigin||speaking!==voiceGeneration)return;
        respond({value:{ok:true}});
      }finally{if(speaking===voiceGeneration)voice.setOutputDevice?.('');}
      return;
    }
    if(value.path==='/api/assistant/native/preview-stop'){await stopVoice();respond({value:{ok:true}});return;}
    const check=()=>{if(epoch!==version||closed||info?.origin!==boundOrigin)throw new DOMException('连接已关闭','AbortError');};
    const result=await virtualRequest(value,check);
    // A cookie can rotate while a settings request is in flight. Never deliver
    // the late result to a frame that belongs to the previous runtime identity.
    const current=await api('/api/assistant/native/info');
    if(epoch!==version||closed||current.origin!==boundOrigin)return;
    respond({value:result});
  }catch{respond({error:'Unable to complete settings request'});}
}
window.addEventListener('message',event=>{
  if(!info||event.source!==frame.contentWindow||event.origin!==info.origin||event.data?.channel!=='atb-native')return;
  const value=event.data;
  if(value.type==='music-state'){void window.atbDesktop?.updateMusic?.(value.value).catch(()=>{});return;}
  if(value.type==='theme'){
    document.documentElement.style.colorScheme=value.dark?'dark':'light';
    for(const key of ['bg','text','hover']){const color=value.colors?.[key];if(typeof color==='string'&&color.length<128&&CSS.supports('color',color))document.documentElement.style.setProperty('--native-caption-'+key,color);}
    return;
  }
  if(value.type==='error'){showError(String(value.message||'助手界面加载失败'));return;}
  if(value.type==='ready'){nativeReady=true;sync();if(pendingNavigation)navigateNative(pendingNavigation);return;}
  if(value.type==='api'){void broker(value);return;}
  if(value.type==='select'&&typeof value.sessionId==='string'&&value.sessionId!==info.sessionId){
    void api('/api/assistant/native/select',{sessionId:value.sessionId}).then(result=>{if(info)info.sessionId=result.sessionId;}).catch(showError);
  }
});
frame.addEventListener('load',sync);
async function poll(){
  if(polling||closed)return;polling=true;const epoch=version;
  try{
    if(Date.now()-lastIdentityCheck>=2000){
      lastIdentityCheck=Date.now();
      const session=await api('/api/auth/session');
      if(epoch!==version||closed)return;
      if((session.user?.username||'')!==(user?.username||'')){
        await releaseConnection();
        if(session.user){location.reload();return;}
        await connect();return;
      }
      if(session.user&&!info){await connect();return;}
      // Account changes rotate the cookie even if the username stays the same.
      // Re-read the authenticated runtime identity before using an old frame.
      if(info&&session.user){
        const next=await api('/api/assistant/native/info');
        if(epoch!==version||closed)return;
        if(next.origin!==info.origin){await releaseConnection();location.reload();return;}
      }
    }
    if(!info)return;
    const result=await api('/api/assistant/native/events?after='+cursor);
    if(epoch!==version||closed)return;cursor=result.cursor;
    for(const event of result.events){
      if(epoch!==version||closed||!info)return;
      if(event.type==='restart'){cancelChat();await stopVoice();location.reload();break;}
      if(event.type==='selection'){cancelChat();info.sessionId=event.sessionId;await stopVoice();if(epoch!==version||closed||!info)return;sync();}
      if(event.sessionId===info.sessionId||event.type==='selection')post({type:'workspace-event',event});
      if(event.source!=='native'||event.sessionId!==info.sessionId)continue;
      if(event.type==='user'){await stopVoice();companion('state',{phase:'thinking',active:true,text:'让我想一想'});}
      if(event.type==='delta')companion('delta',{text:event.text});
      if(event.type==='reply'){
        companion('reply',{text:event.reply});companion('state',{phase:'idle',active:false,text:''});
        const speaking=voiceGeneration,status=await voice.status();if(epoch===version&&speaking===voiceGeneration&&event.sessionId===info?.sessionId&&status.settings?.enabled)void voice.read(event.reply).catch(showError);
      }
      if(event.type==='error'){showError(event.error);companion('state',{phase:'idle',active:false,text:event.error});}
    }
  }catch(error){if(epoch===version)showError(error);}finally{polling=false;}
}
const timer=setInterval(()=>void poll(),350);
window.addEventListener('pagehide',()=>{closed=true;version++;clearInterval(timer);cancelChat();faceController?.abort();cameraHost?.close();removeCompanionCommand?.();removeMusicControl?.();void window.atbDesktop?.updateMusic?.({available:false,playing:false,track:null}).catch(()=>{});delete window.atbOpenNativeConversation;provider?.close();void stopVoice();});
void connect().catch(showError);
