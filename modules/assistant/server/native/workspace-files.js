import path from 'node:path';
import {realpath} from 'node:fs/promises';
import {RemoteError} from '@deepseek-ai/dsh-typert-protocol';

// Browser file RPCs have no agent permission prompt. Keep them within this
// account's workspace even when model tools have full filesystem access.
export function confineWorkspaceFiles(service,workspace=process.cwd(),{registeredRoots=()=>[workspace]}={}){
  const check=async(scope,file,signal)=>{
    signal?.throwIfAborted();
    const requestedRoot=path.resolve(scope.workspaceRoot);
    const allowed=await Promise.all(registeredRoots().map(root=>realpath(root).catch(()=>null)));
    const base=await realpath(requestedRoot);
    if(!allowed.some(root=>root&&path.relative(root,base)===''))throw new RemoteError('workspace-file/outside-workspace','File preview is outside a registered account workspace',{});
    const requested=path.resolve(base,file);
    const inside=target=>{const relative=path.relative(base,target);return relative!=='..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative);};
    if(!inside(requested))throw new RemoteError('workspace-file/outside-workspace','File preview is outside this account workspace',{});
    const target=await realpath(requested);
    if(!inside(target))throw new RemoteError('workspace-file/outside-workspace','File preview is outside this account workspace',{});
    signal?.throwIfAborted();return target;
  };
  for(const name of ['read','readBytes','stat','list','search']){
    const original=service[name].bind(service);
    service[name]=async(scope,file,...args)=>{
      const signal=args.at(-1);
      if(name==='search')await check(scope,'.',signal);
      else{
        const options=name==='readBytes'?args[0]:null;
        if(options?.baseFile){
          const baseFile=await check(scope,options.baseFile,signal);
          const target=await check(scope,path.resolve(path.dirname(baseFile),file),signal);
          // The upstream reader resolves the base file before its relative
          // destination. Pass that same canonical destination through once.
          const {baseFile:_,...readOptions}=options;
          return original(scope,target,readOptions,signal);
        }else await check(scope,file,signal);
      }
      return original(scope,file,...args);
    };
  }
  const changes=service.changes.bind(service);
  service.changes=async function*(scope,file,signal){
    await check(scope,file,signal);
    yield* changes(scope,file,signal);
  };
}

export const imagePresentationInstructions='图片展示能力：本客户端支持在聊天正文和桌面小鲸鱼回复气泡中直接显示本地图片，也支持文件卡片和侧栏图片预览。用户说“给我看看/发图片/展示照片”时，应使用可用工具获取真实图片，保存到当前工作目录，再用 ![简短说明](<图片绝对路径>) 展示；需要单独文件时还可调用 present。普通照片不需要表情包工具。不要因为没有专门的“发图”工具就声称不能显示图片。找不到图片或下载失败时说明实际原因；展示已有照片与生成新图是不同能力，不要冒充生成了图片。';
