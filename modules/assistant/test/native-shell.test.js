import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';

test('native framing recovery reloads only its current enforced origin and never loops',async()=>{
  const source=(await readFile(new URL('../public/native.js',import.meta.url),'utf8')).replace(/^import .*;\r?$/gm,'');
  const nodes=new Map(),listeners=new Map(),storage=new Map();let reloads=0;
  const info={enabled:true,origin:'https://127.0.0.1:4433',url:'https://127.0.0.1:4433/',sessionId:'fixture',cursor:0};
  const document={documentElement:{classList:{toggle(){}}},getElementById:id=>{if(!nodes.has(id))nodes.set(id,{hidden:true,addEventListener(){},removeAttribute(){},contentWindow:{postMessage(){}}});return nodes.get(id);}};
  runInNewContext(source,{window:{addEventListener:(name,fn)=>listeners.set(name,fn)},document,fetch:async url=>({ok:true,json:async()=>url==='/api/auth/session'?{user:{username:'fixture'}}:info}),createAssistantVoice:()=>({stop:async()=>{}}),activate:async()=>null,AbortSignal,URL,URLSearchParams,setInterval:()=>1,clearInterval(){},sessionStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)},location:{search:'',reload(){reloads++;}},console});
  await new Promise(resolve=>setImmediate(resolve));
  const violation=listeners.get('securitypolicyviolation');
  const event={disposition:'enforce',effectiveDirective:'frame-src',blockedURI:info.origin};
  violation({...event,blockedURI:'https://127.0.0.1:4444'});
  violation({...event,disposition:'report'});
  violation({...event,effectiveDirective:'connect-src'});
  assert.equal(reloads,0);
  violation(event);assert.equal(reloads,1);
  violation(event);assert.equal(reloads,1,'a persistent policy failure does not cause an endless reload');
  assert.equal(nodes.get('native-error').hidden,false);
});

test('native shell reconnects after its first runtime connection fails without refreshing',async()=>{
  const source=(await readFile(new URL('../public/native.js',import.meta.url),'utf8')).replace(/^import .*;\r?$/gm,'');
  for(const desktop of [false,true]){
    const nodes=new Map();let tick,now=0,calls=0,release,reloads=0;
    const info={enabled:true,origin:'https://127.0.0.1:4433',url:'https://127.0.0.1:4433/',sessionId:'retained',cursor:0};
    const connect=async()=>{calls++;if(calls===1)throw Error('runtime starting');await new Promise(resolve=>{release=resolve;});return info;};
    const document={documentElement:{classList:{toggle(){}}},getElementById:id=>{if(!nodes.has(id))nodes.set(id,{hidden:true,addEventListener(){},removeAttribute(){},contentWindow:{postMessage(){}}});return nodes.get(id);}};
    const fetch=async url=>({ok:true,json:async()=>url==='/api/auth/session'?{user:{username:'fixture'}}:url==='/api/assistant/native/info'?await connect():{events:[],cursor:0}});
    runInNewContext(source,{window:{addEventListener(){},...(desktop?{atbDesktop:{nativeAssistant:connect}}:{})},document,fetch,createAssistantVoice:()=>({stop:async()=>{}}),activate:async()=>null,AbortSignal,URL,URLSearchParams,Date:{now:()=>now},setInterval:fn=>{tick=fn;return 1;},clearInterval(){},sessionStorage:{setItem(){}},location:{search:'',reload(){reloads++;}},console});
    const flush=()=>new Promise(resolve=>setImmediate(resolve));await flush();
    assert.equal(calls,1);assert.equal(nodes.get('native-error').hidden,false);
    now=3000;tick();await flush();assert.equal(calls,2,'retry failed initial runtime admission');
    now=6000;tick();await flush();assert.equal(calls,2,'only one connection may be pending');
    release();await flush();assert.equal(nodes.get('native-frame').hidden,false);assert.equal(nodes.get('native-frame').src,info.url);
    assert.equal(nodes.get('native-error').hidden,true);assert.equal(reloads,0,'reconnection does not reload or replace the conversation');
  }
});

test('native shell releases foreground speech when companion toggles voice',async()=>{
  const source=(await readFile(new URL('../public/native.js',import.meta.url),'utf8')).replace(/^import .*;\r?$/gm,'');
  const nodes=new Map(),listeners=new Map(),events=[];let command,stops=0,voiceOptions;
  const voice={active:true,async stop(){stops++;this.active=false;}};
  const window={addEventListener:(name,fn)=>listeners.set(name,fn),atbDesktop:{hasModule:()=>true,invokeModule:async(_id,_action,value)=>{events.push(value.event);},onCompanionCommand:fn=>{command=fn;return ()=>{command=null;};}}};
  runInNewContext(source,{window,document:{getElementById:id=>{if(!nodes.has(id))nodes.set(id,{addEventListener(){},removeAttribute(){}});return nodes.get(id);}},
    createAssistantVoice:options=>{voiceOptions=options;return voice;},assistantDesktop:()=>null,activate:async()=>null,fetch:async()=>({ok:true,json:async()=>({user:null})}),AbortSignal,URL,URLSearchParams,location:{search:""},setInterval:()=>1,clearInterval(){},console});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(typeof command,'function','native shell must subscribe to companion commands');
  voiceOptions.onState({active:true,phase:'speaking'});assert.equal(events.at(-1).nativeForeground,true,'HTTP speech registers only the trusted foreground arbitration signal');
  await command({action:'toggleVoice'});assert.equal(stops,1);assert.equal(voice.active,false);
  await command({action:'toggleVoice'});assert.equal(stops,1,'read-only shell must not start microphone without the voice conversation controller');
  listeners.get('pagehide')();assert.equal(command,null,'unsubscribe when shell closes');
});


test('native settings broker validates exact frame origin, paths and bounded payloads',async()=>{
  const source=(await readFile(new URL('../public/native.js',import.meta.url),'utf8')).replace(/^import .*;\r?$/gm,'');
  const nodes=new Map(),listeners=new Map(),responses=[],requests=[],reads=[],outputs=[];let stops=0,interrupts=0,voiceOptions;
  const child={postMessage:(value,origin)=>responses.push({value,origin})};
  const info={enabled:true,origin:'https://127.0.0.1:4433',url:'https://127.0.0.1:4433/',sessionId:'test',cursor:0};let identityOrigin=info.origin,rotateOnSettings=false;
  const window={addEventListener:(name,fn)=>listeners.set(name,fn)};
  const document={documentElement:{classList:{toggle(){}}},getElementById:id=>{if(!nodes.has(id))nodes.set(id,{addEventListener(){},removeAttribute(){},contentWindow:child});return nodes.get(id);}};
  const fetch=async(url,options)=>{
    requests.push({url,options});
    if(url==='/api/auth/session')return {ok:true,json:async()=>({user:{username:'isolated-test'}})};
    if(url==='/api/assistant/native/info')return {ok:true,json:async()=>({...info,origin:identityOrigin})};
    if(url==='/api/assistant/presence')throw Error('secret credential must never be reflected');
    if(url==='/api/assistant/settings'&&rotateOnSettings)identityOrigin='https://127.0.0.1:4444';
    return {ok:true,json:async()=>({name:'test fixture'})};
  };
  runInNewContext(source,{window,document,createAssistantVoice:options=>{voiceOptions=options;assert.equal(options.native,null,'shell voice uses origin-bound HTTP instead of desktop IPC');return {active:true,setOutputDevice:id=>outputs.push(id),stop:async()=>{stops++;},interrupt:async()=>{interrupts++;},read:async text=>{reads.push(text);}};},cleanModelText:text=>({content:text,removed:false}),assistantDesktop:()=>null,activate:async()=>null,fetch,AbortSignal,URL,URLSearchParams,location:{search:""},TextEncoder,setInterval:()=>1,clearInterval(){},sessionStorage:{setItem(){}},console});
  await new Promise(resolve=>setImmediate(resolve));
  const receive=listeners.get('message');
  const send=(payload,override={})=>receive({source:child,origin:info.origin,data:{channel:'atb-native',type:'api',requestId:'atb-ui-1',...payload},...override});
  const before=requests.length;
  send({path:'/api/assistant/settings'},{origin:'https://example.com'});
  send({path:'/api/assistant/settings'},{source:{}});
  assert.equal(requests.length,before,'foreign source and origin are ignored');
  send({path:'/api/assistant/settings'});await new Promise(resolve=>setImmediate(resolve));
  assert.equal(requests.findLast(item=>item.url==='/api/assistant/settings').options.headers['X-ATB-Native-Origin'],info.origin);
  assert.equal(requests.at(-1).options.headers['X-ATB-Native-Origin'],undefined,'identity probe is unbound');
  assert.equal(responses.at(-1).origin,info.origin);
  assert.equal(responses.at(-1).value.value.name,'test fixture');
  send({path:'/api/assistant/settings?account=other'});
  assert.equal(responses.at(-1).value.error,'Settings request is not allowed');
  send({path:'https://example.com/'});
  assert.equal(responses.at(-1).value.error,'Settings request is not allowed');
  send({path:'/api/assistant/settings',body:{name:'x'.repeat(65536)}});
  assert.equal(responses.at(-1).value.error,'Settings request is too large');
  send({path:'/api/assistant/presence'});await new Promise(resolve=>setImmediate(resolve));
  assert.equal(responses.at(-1).value.error,'Unable to complete settings request');
  assert.ok(!JSON.stringify(responses).includes('secret credential'));
  send({path:'/api/assistant/native/preview',body:{text:'隔离语音试听',outputId:'synthetic-speaker'}});await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(reads,['隔离语音试听']);
  assert.deepEqual(outputs,['synthetic-speaker',''],'preview routes to the selected device and restores normal output');
  send({path:'/api/assistant/native/preview',body:{text:'x'.repeat(601)}});await new Promise(resolve=>setImmediate(resolve));
  assert.equal(reads.length,1,'overlong preview does not synthesize');
  send({path:'/api/assistant/native/preview-stop',body:{}});await new Promise(resolve=>setImmediate(resolve));
  assert.equal(stops,1,'preview stop releases current playback');
  for(const path of ['/api/assistant/balance','/api/assistant/balance?refresh=1','/api/assistant/opportunity','/api/assistant/native/model-state']){
    send({path});await new Promise(resolve=>setImmediate(resolve));
    assert.equal(responses.at(-1).value.error,undefined,path+' is available to native modules');
  }
  send({path:'/api/assistant/native/speak',body:{text:'安全朗读'}});await new Promise(resolve=>setImmediate(resolve));
  assert.equal(reads.at(-1),'安全朗读');
  send({path:'/api/assistant/native/voice-interrupt',body:{}});await new Promise(resolve=>setImmediate(resolve));
  assert.equal(interrupts,1,'interrupt retains microphone via shared voice controller');
  voiceOptions.onLevel(.42);assert.equal(responses.at(-1).value.event.level,.42);
  identityOrigin='https://127.0.0.1:4444';
  send({path:'/api/assistant/native/preview',body:{text:'旧账户不能试听'}});await new Promise(resolve=>setImmediate(resolve));
  assert.equal(reads.length,2,'old runtime cannot initiate voice after cookie identity changes');
  assert.equal(responses.at(-1).value.error,'Settings connection has changed');
  identityOrigin=info.origin;rotateOnSettings=true;const delivered=responses.length;
  send({path:'/api/assistant/settings'});await new Promise(resolve=>setImmediate(resolve));
  assert.equal(responses.length,delivered,'a response completed across cookie rotation is not delivered to the old frame');
});

test('native shell releases embedded account changes before reconnecting',async()=>{
  const source=(await readFile(new URL('../public/native.js',import.meta.url),'utf8')).replace(/^import .*;\r?$/gm,'');
  for(const change of ['logout','rename','rotation']){
    const nodes=new Map();let tick,now=0,stops=0,closes=0,reloads=0;
    let user={username:'first'},origin='https://127.0.0.1:4433';
    const document={documentElement:{classList:{toggle(){}}},getElementById:id=>{if(!nodes.has(id))nodes.set(id,{addEventListener(){},removeAttribute(name){delete this[name];},contentWindow:{postMessage(){}}});return nodes.get(id);}};
    const fetch=async url=>({ok:true,json:async()=>url==='/api/auth/session'?{user}:url==='/api/assistant/native/info'?{enabled:true,origin,url:origin+'/',sessionId:'one',cursor:0}:{events:[],cursor:0}});
    runInNewContext(source,{window:{addEventListener(){}},document,createAssistantVoice:()=>({stop:async()=>{stops++;}}),assistantDesktop:()=>null,activate:async()=>({close(){closes++;}}),fetch,AbortSignal,URL,URLSearchParams,TextEncoder,Date:{now:()=>now},setInterval:fn=>{tick=fn;return 1;},clearInterval(){},sessionStorage:{setItem(){}},location:{search:'',reload(){reloads++;}},console});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(nodes.get('native-frame').hidden,false);
    if(change==='logout')user=null;
    if(change==='rename')user={username:'second'};
    if(change==='rotation')origin='https://127.0.0.1:4444';
    now=3000;tick();await new Promise(resolve=>setImmediate(resolve));
    assert.equal(stops,1,change+' stops old audio');assert.equal(closes,1,change+' closes old presence provider');
    assert.equal(nodes.get('native-frame').hidden,true);assert.equal(nodes.get('native-frame').src,undefined,change+' removes old authenticated frame');
    assert.equal(reloads,change==='logout'?0:1,change+' requests a fresh CSP for the new runtime');
    if(change==='logout')assert.equal(nodes.get('native-auth').hidden,false);
  }
});


test('native HTTP voice waits for desktop foreground arbitration and cancels stale opens',async()=>{
  const source=(await readFile(new URL('../public/native.js',import.meta.url),'utf8')).replace(/^import .*;\r?$/gm,'');
  const nodes=new Map(),requests=[];let options,release;
  const info={enabled:true,origin:'https://127.0.0.1:4433',url:'https://127.0.0.1:4433/',sessionId:'test',cursor:0};
  const document={documentElement:{classList:{toggle(){}}},getElementById:id=>{if(!nodes.has(id))nodes.set(id,{addEventListener(){},removeAttribute(){},contentWindow:{postMessage(){}}});return nodes.get(id);}};
  const window={addEventListener(){},atbDesktop:{hasModule:()=>true,invokeModule:()=>new Promise(resolve=>{release=resolve;})}};
  const fetch=async(url,init)=>{requests.push({url,init});return {ok:true,json:async()=>url==='/api/auth/session'?{user:{username:'fixture'}}:url==='/api/assistant/native/info'?info:{}};};
  runInNewContext(source,{window,document,createAssistantVoice:value=>{options=value;return {stop:async()=>{}};},activate:async()=>null,fetch,AbortSignal,DOMException,URL,URLSearchParams,TextEncoder,setInterval:()=>1,clearInterval(){},sessionStorage:{setItem(){}},location:{search:''},console});
  await new Promise(resolve=>setImmediate(resolve));
  options.onState({active:true,phase:'loading'});
  const controller=new AbortController();
  const opening=options.api('/api/assistant/voice/open',{leaseId:'first'},controller.signal);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(requests.filter(item=>item.url.endsWith('/voice/open')).length,0,'HTTP lease must wait until background wake/presence yields');
  release();await opening;
  assert.equal(requests.at(-1).url,'/api/assistant/voice/open');
  options.onState({active:true,phase:'loading'});
  const cancelled=new AbortController();
  const stale=options.api('/api/assistant/voice/open',{leaseId:'stale'},cancelled.signal);
  cancelled.abort();release();await assert.rejects(stale,{name:'AbortError'});
  assert.equal(requests.filter(item=>item.url.endsWith('/voice/open')).length,1,'cancelled arbitration never opens a lease');
  options.onState({active:true,phase:'loading'});
  const stopped=options.api('/api/assistant/voice/open',{leaseId:'stopped'});
  const oldRelease=release;options.onState({active:false,phase:'off'});const idleRelease=release;
  options.onState({active:true,phase:'loading'});
  oldRelease();idleRelease();release();await assert.rejects(stopped,{name:'AbortError'});
  assert.equal(requests.filter(item=>item.url.endsWith('/voice/open')).length,1,'a stopped foreground generation cannot reopen during the next playback');
});

test('native chat never starts delayed speech after stopping, changing session or signing out',async()=>{
  const source=(await readFile(new URL('../public/native.js',import.meta.url),'utf8')).replace(/^import .*;\r?$/gm,'');
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  for(const action of ['chat-stop','voice-stop','selection','logout']){
    const nodes=new Map(),listeners=new Map(),reads=[],responses=[];
    let tick,releaseStatus,statusStarted,statusCalls=0,now=0,stops=0;
    let account={username:'synthetic-owner'},queued=[];
    const started=new Promise(resolve=>{statusStarted=resolve;});
    const info={enabled:true,origin:'https://127.0.0.1:4444',url:'https://127.0.0.1:4444/',sessionId:'first',cursor:0};
    const child={postMessage:value=>responses.push(value)};
    const document={documentElement:{classList:{toggle(){}}},getElementById:id=>{
      if(!nodes.has(id))nodes.set(id,{addEventListener(){},removeAttribute(){},contentWindow:child});return nodes.get(id);
    }};
    const voice={active:false,stop:async()=>{stops++;},read:async text=>{reads.push(text);},status:()=>{
      if(++statusCalls>1)return Promise.resolve({settings:{enabled:true}});
      statusStarted();return new Promise(resolve=>{releaseStatus=resolve;});
    }};
    const fetch=async url=>({ok:true,json:async()=>{
      if(url==='/api/auth/session')return {user:account};
      if(url==='/api/assistant/native/info')return info;
      if(url.startsWith('/api/assistant/native/events')){const events=queued;queued=[];return {cursor:1,events};}
      return {};
    }});
    runInNewContext(source,{window:{addEventListener:(name,fn)=>listeners.set(name,fn)},document,createAssistantVoice:()=>voice,activate:async()=>null,fetch,
      readChatReply:async()=> 'synthetic reply',AbortController,AbortSignal,DOMException,URL,URLSearchParams,TextEncoder,
      Date:{now:()=>now},location:{search:'',reload(){}},setInterval:fn=>{tick=fn;return 1;},clearInterval(){},sessionStorage:{setItem(){}},console});
    await flush();
    let sequence=0;const send=(path,body)=>listeners.get('message')({source:child,origin:info.origin,data:{channel:'atb-native',type:'api',requestId:'atb-ui-'+(++sequence),path,body}});
    send('/api/assistant/native/chat',{text:'synthetic question'});await started;
    if(action==='selection'){queued=[{type:'selection',source:'native',sessionId:'second'}];tick();}
    else if(action==='logout'){account=null;now=3000;tick();}
    else send('/api/assistant/native/'+action,{});
    await flush();await flush();assert.ok(stops>0,action+' must finish its stop before the old status returns');
    releaseStatus({settings:{enabled:true}});await flush();await flush();
    assert.deepEqual(reads,[],action+' cannot restart an old reply after cancellation');
    if(action!=='logout'){
      send('/api/assistant/native/chat',{text:'new synthetic question'});await flush();await flush();
      assert.deepEqual(reads,['synthetic reply'],action+' must still permit exactly one new reply');
    }
    listeners.get('pagehide')();
  }
});

test('native session selection aborts an in-flight chat before speech preparation',async()=>{
  const source=(await readFile(new URL('../public/native.js',import.meta.url),'utf8')).replace(/^import .*;\r?$/gm,'');
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  const nodes=new Map(),listeners=new Map();let tick,releaseReply,replyStarted,signal,statusCalls=0,queued=[];
  const started=new Promise(resolve=>{replyStarted=resolve;}),child={postMessage(){}};
  const info={enabled:true,origin:'https://127.0.0.1:4444',url:'https://127.0.0.1:4444/',sessionId:'first',cursor:0};
  const document={documentElement:{classList:{toggle(){}}},getElementById:id=>{if(!nodes.has(id))nodes.set(id,{addEventListener(){},removeAttribute(){},contentWindow:child});return nodes.get(id);}};
  const fetch=async url=>({ok:true,json:async()=>{
    if(url==='/api/auth/session')return {user:{username:'synthetic-owner'}};
    if(url==='/api/assistant/native/info')return info;
    if(url.startsWith('/api/assistant/native/events')){const events=queued;queued=[];return {cursor:1,events};}
    return {};
  }});
  runInNewContext(source,{window:{addEventListener:(name,fn)=>listeners.set(name,fn)},document,
    createAssistantVoice:()=>({stop:async()=>{},status:async()=>{statusCalls++;return {settings:{enabled:true}};},read:async()=>assert.fail('old session must not speak')}),
    activate:async()=>null,fetch,readChatReply:async(_response,options)=>{signal=options.signal;replyStarted();return new Promise(resolve=>{releaseReply=resolve;});},
    AbortController,AbortSignal,DOMException,URL,URLSearchParams,TextEncoder,Date:{now:()=>0},location:{search:'',reload(){}},
    setInterval:fn=>{tick=fn;return 1;},clearInterval(){},sessionStorage:{setItem(){}},console});
  await flush();
  listeners.get('message')({source:child,origin:info.origin,data:{channel:'atb-native',type:'api',requestId:'atb-ui-1',path:'/api/assistant/native/chat',body:{text:'synthetic question'}}});
  await started;queued=[{type:'selection',source:'native',sessionId:'second'}];tick();await flush();await flush();
  assert.equal(signal.aborted,true,'selection must abort the old HTTP stream');
  releaseReply('late synthetic reply');await flush();await flush();assert.equal(statusCalls,0,'late old-session reply never enters speech preparation');
  listeners.get('pagehide')();
});
