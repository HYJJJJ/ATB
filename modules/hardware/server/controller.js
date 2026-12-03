import { IMenuClient } from './imenu.js';

const models={main:'Q27G2G3R4B',secondary:'GQ27B36H'};
const sources={DP1:15,HDMI1:17,HDMI2:18};
const roleOf=id=>Object.keys(models).find(role=>id.endsWith('_'+models[role]));
function monitorOf(profile,id=profile?.DisplayName){
  if(typeof id!=='string'||profile?.DisplayName!==id)throw Error('I-Menu 屏幕身份不一致，操作已停止');
  const source=profile?.ModuleSetup?.InputSource,role=roleOf(id);
  if(!source||source.err_code!==0||!Array.isArray(source.ValueList))throw Error('无法读取此屏幕的输入源，请检查 DDC/CI');
  return {id,model:id.slice(id.lastIndexOf('_')+1),role:role||null,label:role==='main'?'主屏幕':role==='secondary'?'副屏幕':id,
    currentInput:Number(source.Value),inputs:source.ValueList.filter(item=>Object.values(sources).includes(item.Value)).map(item=>({code:item.Value,name:Object.keys(sources).find(key=>sources[key]===item.Value),label:item.Value===15?'PC · DP':item.Value===18&&role==='main'?'Xbox · HDMI2':item.Name}))};
}
export function validateSwitch(args){
  if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(key=>!['target','monitor','input'].includes(key)))throw Error('输入源切换参数无效');
  if(args.target!==undefined){
    if(!['pc','xbox'].includes(args.target)||args.input!==undefined||args.target==='xbox'&&args.monitor&&args.monitor!=='main')throw Error('Xbox 仅连接主屏幕 HDMI2');
    args={monitor:args.monitor||'main',input:args.target==='xbox'?'HDMI2':'DP1'};
  }
  if(typeof args.monitor!=='string'||typeof args.input!=='string'||!Object.hasOwn(models,args.monitor)||!Object.hasOwn(sources,args.input))throw Error('请指定主屏幕或副屏幕，以及 DP1、HDMI1 或 HDMI2');
  return {monitor:args.monitor,input:args.input,code:sources[args.input]};
}
export class HardwareController {
  constructor({connect=signal=>IMenuClient.connect({signal})}={}){this.connect=connect;this.tail=Promise.resolve();this.shutdown=new AbortController();}
  transaction(task,{signal,check=()=>{}}={}){
    const combined=AbortSignal.any([this.shutdown.signal,AbortSignal.timeout(60000),...(signal?[signal]:[])]);
    const guard=()=>{combined.throwIfAborted();check();};
    const run=this.tail.catch(()=>{}).then(async()=>{
      guard();const client=await this.connect(combined);let original,selected;
      try{
        guard();const snapshot=await client.call('GetCurrentPicSupAndConfig');guard();
        original=snapshot.ProfileData?.DisplayName;selected=original;
        const ids=snapshot.DisplayNameList;
        if(!Array.isArray(ids)||!ids.length||ids.length>16||ids.some(id=>typeof id!=='string'||id.length>160)||!ids.includes(original))throw Error('I-Menu 没有返回有效的屏幕列表');
        const select=async id=>{guard();selected=id;const profile=await client.call('SwitchDisplay',[id]);guard();return monitorOf(profile,id);};
        return await task({client,ids,snapshot,select,guard});
      }finally{
        // Restoring the I-Menu selection must not turn an accepted hardware
        // command into a failure and provoke an unsafe duplicate write.
        if(original&&selected!==original&&!combined.aborted)try{await client.call('SwitchDisplay',[original]);}catch{}
        client.close();
      }
    });
    this.tail=run;return run;
  }
  status(context){return this.transaction(async({ids,snapshot,select,guard})=>{
    const monitors=[];
    for(const id of ids){try{monitors.push(id===snapshot.ProfileData.DisplayName?monitorOf(snapshot.ProfileData):await select(id));}catch(error){monitors.push({id,role:roleOf(id)||null,label:roleOf(id)==='main'?'主屏幕':roleOf(id)==='secondary'?'副屏幕':id,inputs:[],currentInput:null,error:error.message});}}
    guard();return {monitors,cableDetectionAvailable:false,checkedAt:new Date().toISOString()};
  },context);}
  switchInput(args,context){
    let request;try{request=validateSwitch(args);}catch(error){return Promise.reject(error);}
    return this.transaction(async({client,ids,select,guard})=>{
      const matches=ids.filter(id=>roleOf(id)===request.monitor);
      if(matches.length!==1)throw Error('没有找到唯一对应的'+(request.monitor==='main'?'主屏幕':'副屏幕')+'，未执行切换');
      const monitor=await select(matches[0]);
      if(!monitor.inputs.some(input=>input.code===request.code))throw Error('此屏幕不支持 '+request.input+'，未执行切换');
      guard();const result=await client.call('SetInputSource',[String(request.code)]);
      return {accepted:true,monitorId:monitor.id,monitorLabel:monitor.label,requestedInput:request.code,requestedName:request.input,
        reportedInput:result?.DisplayName===monitor.id&&result?.ModuleSetup?.InputSource?.err_code===0?result.ModuleSetup.InputSource.Value:null,
        pictureVerified:false,message:'I-Menu 已接受'+monitor.label+'切换到 '+(args.target==='xbox'?'Xbox · HDMI2':request.input==='DP1'?'PC · DP':request.input)+' 的指令；请以屏幕实际画面为准。'};
    },context);
  }
  async close(){this.shutdown.abort();await this.tail.catch(()=>{});}
}
