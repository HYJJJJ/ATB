const $=id=>document.getElementById(id);
let busy=false,monitors=[];
const query=new URLSearchParams(location.search),embedded=window.parent!==window&&query.get('embed')==='dsh';
let nativeOrigin;
if(embedded){
  $('back').hidden=true;document.documentElement.dataset.theme=query.get('theme')==='dark'?'dark':'light';
  try{const value=query.get('nativeOrigin'),url=new URL(value);if(url.origin===value&&url.protocol==='https:'&&url.hostname==='127.0.0.1')nativeOrigin=value;}catch{}
  window.addEventListener('message',event=>{if(event.source===window.parent&&event.origin===nativeOrigin&&event.data?.type==='atb-module-theme')document.documentElement.dataset.theme=event.data.dark?'dark':'light';});
}
async function api(path,body){
  if(embedded&&!nativeOrigin)throw Error('助手会话已变化，请返回工作区重新打开模块。');
  const headers={...(nativeOrigin?{'X-ATB-Native-Origin':nativeOrigin}:{}),...(body?{'Content-Type':'application/json'}:{})};
  const response=await fetch(path,{headers,signal:AbortSignal.timeout(70000),...(body?{method:'POST',body:JSON.stringify(body)}:{})});
  const value=await response.json();if(!response.ok)throw Error(value.error||'操作失败');return value;
}
function setBusy(value){busy=value;for(const button of document.querySelectorAll('button'))button.disabled=value||button.dataset.available==='false';}
function node(tag,text,className){const result=document.createElement(tag);if(text)result.textContent=text;if(className)result.className=className;return result;}
function render(){
  $('monitors').replaceChildren();
  for(const monitor of [...monitors].sort((a,b)=>(a.role==='main'?-1:b.role==='main'?1:0))){
    const card=node('section',null,'monitor'),title=node('div',null,'monitor-title'),copy=node('div');
    title.append(node('span',null,'display-icon'));copy.append(node('h2',monitor.label),node('p',monitor.model||monitor.id,'model'));title.append(copy);card.append(title);
    const current=node('p','当前输入源：','current');current.append(node('strong',monitor.error?'读取失败':monitor.inputs.find(input=>input.code===monitor.currentInput)?.label||'未知'));card.append(current);
    if(monitor.error)card.append(node('p',monitor.error));
    const buttons=node('div',null,'input-buttons');
    if(monitor.role)for(const input of monitor.inputs){
      const button=node('button',input.label);button.type='button';button.setAttribute('aria-pressed',String(input.code===monitor.currentInput));
      button.addEventListener('click',()=>switchInput({monitor:monitor.role,input:input.name}));buttons.append(button);
    }
    card.append(buttons);$('monitors').append(card);
  }
  for(const button of document.querySelectorAll('[data-target]')){const main=monitors.find(m=>m.role==='main');button.dataset.available=String(Boolean(main?.inputs.some(i=>i.code===(button.dataset.target==='xbox'?18:15))));}
  setBusy(busy);
}
async function run(task){if(busy)return;setBusy(true);$('error').hidden=true;try{await task();}catch(error){$('error').textContent=error.name==='TimeoutError'?'等待 I-Menu 超时；结果未确认，请刷新后检查。':error.message;$('error').hidden=false;$('status').textContent='操作未能确认，请检查提示后刷新状态。';}finally{setBusy(false);}}
async function refresh(){await run(async()=>{const result=await api('/api/hardware/monitors');monitors=result.monitors;render();$('status').textContent=monitors.length?'刚刚更新 · 其他接口是否接线未知':'没有检测到屏幕，请检查 I-Menu。';});}
async function switchInput(args){await run(async()=>{
  $('status').textContent='正在切换输入源…';const result=await api('/api/hardware/input',args);
  // A write acknowledgement is not proof that the physical picture changed.
  const monitor=monitors.find(m=>m.id===result.monitorId);if(monitor)monitor.currentInput=null;
  render();$('status').textContent=result.message||'切换指令已发送，请以实际画面为准；可刷新查询当前输入源。';
});}
for(const button of document.querySelectorAll('[data-target]')){button.dataset.available='false';button.disabled=true;button.addEventListener('click',()=>switchInput({target:button.dataset.target}));}
$('refresh').addEventListener('click',refresh);
void refresh();
