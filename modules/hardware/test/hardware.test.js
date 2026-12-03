import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocketServer } from 'ws';
import { IMenuClient } from '../server/imenu.js';
import { HardwareController } from '../server/controller.js';

const main='0-AOC2702_Q27G2G3R4B',secondary='1-AOCB607_GQ27B36H';
function profile(id,value=15){return {DisplayName:id,ModuleSetup:{InputSource:{Value:value,err_code:0,ValueList:(id===main?[15,17,18]:[15,17]).map(Value=>({Value,Name:({15:'DP1',17:'HDMI1',18:'HDMI2'})[Value]}))}}};}
async function fixture(t,{rejectSet=false,hang=false,switchDelay=0,timeoutMs=300}={}){
  const server=new WebSocketServer({port:0,host:'127.0.0.1'});await new Promise(resolve=>server.once('listening',resolve));
  t.after(async()=>{for(const ws of server.clients)ws.terminate();await new Promise(resolve=>server.close(resolve));});
  let selected=main;const values={[main]:15,[secondary]:15},calls=[];
  server.on('connection',ws=>ws.on('message',raw=>{for(const row of raw.toString().split('\x1e').filter(Boolean)){
    const message=JSON.parse(row);if(message.protocol){ws.send('{}\x1e');continue;}
    const req=JSON.parse(message.arguments[0]);calls.push([req.functionName,...req.parms||[]]);if(hang)continue;
    const send=data=>ws.send(JSON.stringify({type:1,target:'Notification',arguments:[JSON.stringify(data)]})+'\x1e');
    let Tag=null,err_code=0;
    if(req.functionName==='GetCurrentPicSupAndConfig')send({FunctionName:'SendDisplayData',Tag:{DisplayNameList:[secondary,main],ProfileData:profile(selected,values[selected])}});
    if(req.functionName==='SwitchDisplay'){selected=req.parms[0];Tag=profile(selected,values[selected]);}
    if(req.functionName==='SetInputSource'){if(rejectSet)err_code=1;else values[selected]=Number(req.parms[0]);Tag=profile(selected,values[selected]);}
    const response={RequestId:req.requestId,FunctionName:req.functionName,err_code,IsSucc:err_code===0,Tag};
    if(req.functionName==='SwitchDisplay'&&switchDelay)setTimeout(()=>{if(ws.readyState===1)send(response);},switchDelay);else send(response);
  }}));
  const endpoint=`ws://127.0.0.1:${server.address().port}/Hubs/DevicesHub`;
  const controller=new HardwareController({connect:signal=>IMenuClient.connect({endpoint,signal,timeoutMs})});
  return {controller,calls,selected:()=>selected,endpoint};
}
test('reads both monitors and maps main/secondary by model, preserving selected display',async t=>{
  const f=await fixture(t),result=await f.controller.status();
  assert.equal(result.monitors.find(m=>m.role==='main').id,main);
  assert.equal(result.monitors.find(m=>m.role==='secondary').id,secondary);
  assert.deepEqual(result.monitors.find(m=>m.role==='main').inputs.map(i=>i.code),[15,17,18]);
  assert.equal(f.selected(),main);assert.equal(result.cableDetectionAvailable,false);
});
test('Xbox selects only main HDMI2 and PC selects main DP',async t=>{
  const f=await fixture(t);const xbox=await f.controller.switchInput({target:'xbox'});
  assert.equal(xbox.monitorId,main);assert.equal(xbox.accepted,true);assert.equal(xbox.requestedInput,18);assert.equal(xbox.pictureVerified,false);
  const pc=await f.controller.switchInput({target:'pc'});assert.equal(pc.requestedInput,15);
  assert.equal(f.calls.filter(([m])=>m==='SetInputSource').length,2);assert.equal(f.selected(),main);
});
test('rejects unsupported secondary HDMI2 and malformed or ambiguous requests without writes',async t=>{
  const f=await fixture(t);
  for(const args of [{monitor:'secondary',input:'HDMI2'},{target:'xbox',monitor:'secondary'},{target:'pc',input:'HDMI1'},{input:'DP1'},{monitor:'all',input:'DP1'},{monitor:['main'],input:'DP1'},{monitor:'main',input:['DP1']},{target:'standby'},{target:'pc',method:'Reset'}])await assert.rejects(f.controller.switchInput(args));
  assert.equal(f.calls.some(([m])=>m==='SetInputSource'),false);
});
test('concurrent selection/write transactions cannot cross screens',async t=>{
  const f=await fixture(t);
  const [a,b]=await Promise.all([f.controller.switchInput({monitor:'secondary',input:'HDMI1'}),f.controller.switchInput({target:'xbox'})]);
  assert.equal(a.monitorId,secondary);assert.equal(b.monitorId,main);
  const writes=f.calls.flatMap(([m,value],index)=>m==='SetInputSource'?[[f.calls[index-1],value]]:[]);
  assert.deepEqual(writes,[[['SwitchDisplay',secondary],'17'],[['SwitchDisplay',main],'18']]);
});
test('I-Menu rejection is not reported as success or retried',async t=>{
  const f=await fixture(t,{rejectSet:true});await assert.rejects(f.controller.switchInput({target:'xbox'}));
  assert.equal(f.calls.filter(([m])=>m==='SetInputSource').length,1);assert.equal(f.selected(),main);
});
test('bounded timeout and abort close pending requests without writes',async t=>{
  const f=await fixture(t,{hang:true});await assert.rejects(f.controller.status(),/超时/);
  const abort=new AbortController();abort.abort();await assert.rejects(f.controller.switchInput({target:'xbox'},{signal:abort.signal}));
  assert.equal(f.calls.some(([m])=>m==='SetInputSource'),false);
});
test('realistic I-Menu selection latency above six seconds still reaches the single write',async t=>{
  const f=await fixture(t,{switchDelay:6100,timeoutMs:undefined});
  // Explicit undefined falls back to the production protocol deadline.
  f.controller.connect=signal=>IMenuClient.connect({endpoint:f.endpoint,signal});
  const result=await f.controller.switchInput({target:'pc'});assert.equal(result.accepted,true);
  assert.equal(f.calls.filter(([method])=>method==='SetInputSource').length,1);
});
