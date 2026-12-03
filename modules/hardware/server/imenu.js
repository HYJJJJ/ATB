import { randomUUID } from 'node:crypto';

const methods=new Set(['GetCurrentPicSupAndConfig','SwitchDisplay','SetInputSource']);
// I-Menu's SignalR notifications carry display data before the matching reply.
export class IMenuClient {
  constructor({endpoint='ws://127.0.0.1:17777/Hubs/DevicesHub',signal,timeoutMs=20000}={}){
    this.timeoutMs=timeoutMs;this.signal=signal;this.pending=new Map();this.buffer='';
    this.ws=new WebSocket(endpoint);
    this.ready=new Promise((resolve,reject)=>{this.resolveReady=resolve;this.rejectReady=reject;});
    this.ready.catch(()=>{});
    this.timer=setTimeout(()=>this.close(Error('连接 I-Menu 超时，请确认 I-Menu 已运行。')),timeoutMs);
    this.abort=()=>this.close(signal.reason);signal?.addEventListener('abort',this.abort,{once:true});
    this.ws.addEventListener('open',()=>this.ws.send('{"protocol":"json","version":1}\x1e'));
    this.ws.addEventListener('message',event=>{
      try{
        this.buffer+=event.data;if(this.buffer.length>2*1024*1024)throw Error('I-Menu 响应过大');
        let index;while((index=this.buffer.indexOf('\x1e'))>=0){const row=this.buffer.slice(0,index);this.buffer=this.buffer.slice(index+1);if(!row)continue;this.receive(JSON.parse(row));}
      }catch{this.close(Error('I-Menu 返回了无法识别的数据'));}
    });
    this.ws.addEventListener('error',()=>this.close(Error('无法连接 I-Menu，请先在本机运行 I-Menu。')));
    this.ws.addEventListener('close',()=>this.close(Error('I-Menu 连接已断开；切换结果可能未确认，请刷新后检查。')));
    if(signal?.aborted)this.abort();
  }
  static async connect(options){options?.signal?.throwIfAborted();const client=new IMenuClient(options);await client.ready;return client;}
  receive(message){
    if(!this.handshaken){if(message.error)throw Error();this.handshaken=true;clearTimeout(this.timer);this.resolveReady();return;}
    if(message.type===7){this.close(Error('I-Menu 已关闭连接'));return;}
    if(message.type===3&&message.error){const pending=this.pending.get(message.invocationId);pending?.reject(Error('I-Menu 调用失败'));return;}
    if(message.type!==1)return;
    for(let data of message.arguments||[]){if(typeof data==='string')data=JSON.parse(data);
      if(data?.FunctionName==='SendDisplayData'&&data.Tag){for(const pending of this.pending.values())if(pending.method==='GetCurrentPicSupAndConfig')pending.snapshot=data.Tag;}
      const pending=this.pending.get(data?.RequestId);if(!pending)continue;
      if(data.err_code!==0||data.IsSucc===false){pending.reject(Error('I-Menu 拒绝了操作，请检查显示器的 DDC/CI 设置及当前连接。'));continue;}
      if(pending.method==='GetCurrentPicSupAndConfig'&&!pending.snapshot){pending.reject(Error('I-Menu 未返回屏幕信息，请刷新重试。'));continue;}
      pending.resolve(pending.method==='GetCurrentPicSupAndConfig'?pending.snapshot:data.Tag);
    }
  }
  async call(method,parms=null){
    if(!methods.has(method))throw Error('不支持此硬件操作');
    this.signal?.throwIfAborted();await this.ready;if(this.closed)throw Error('I-Menu 连接已关闭');
    const id=randomUUID();
    return new Promise((resolve,reject)=>{
      const finish=(fn,value)=>{clearTimeout(timer);this.pending.delete(id);fn(value);};
      const timer=setTimeout(()=>finish(reject,Error('I-Menu 响应超时；操作结果未确认，请刷新后检查，勿重复切换。')),this.timeoutMs);
      this.pending.set(id,{method,resolve:value=>finish(resolve,value),reject:error=>finish(reject,error)});
      try{this.ws.send(JSON.stringify({type:1,invocationId:id,target:'GetTaskAsync',arguments:[JSON.stringify({functionName:method,requestId:id,parms})]})+'\x1e');}catch{finish(reject,Error('I-Menu 连接不可用'));}
    });
  }
  close(reason=Error('I-Menu 连接已关闭')){
    if(this.closed)return;this.closed=true;clearTimeout(this.timer);this.signal?.removeEventListener('abort',this.abort);
    this.rejectReady(reason);for(const pending of this.pending.values())pending.reject(reason);
    this.pending.clear();try{this.ws.close();}catch{}
  }
}
