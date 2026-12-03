import { mkdir,writeFile,readFile,lstat,symlink,unlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {buildNativePet} from './build-native-pet.js';

const require=createRequire(import.meta.url),root=fileURLToPath(new URL('../../../',import.meta.url));
export async function detachNativePeers(peers){
  try{const entry=await lstat(peers);if(!entry.isSymbolicLink())throw Error('插件依赖目录必须是可安全重建的链接');await unlink(peers);}catch(error){if(error.code!=='ENOENT')throw error;}
}
export async function setupNativeMarket(dataRoot){
  const directory=path.join(path.resolve(dataRoot),'native-packages');await mkdir(directory,{recursive:true});
  const manifest={name:'atb-native-packages',private:true,type:'module',dependencies:{dshmarket:'1.73.19',pnpm:'10.33.1','dsh-pet':'0.4.9',esbuild:'0.25.12'}};
  await writeFile(path.join(directory,'package.json'),JSON.stringify(manifest,null,2));
  const node=path.join(path.dirname(require.resolve('node/package.json')),'bin',process.platform==='win32'?'node.exe':'node');
  const npm=path.join(path.dirname(require.resolve('npm/package.json')),'bin','npm-cli.js');
  const installed=await Promise.all(Object.entries(manifest.dependencies).map(async([name,version])=>{
    try{return JSON.parse(await readFile(path.join(directory,'node_modules',name,'package.json'),'utf8')).version===version;}catch{return false;}
  }));
  const peers=path.join(directory,'node_modules','@deepseek-ai');
  if(!installed.every(Boolean)){
    // npm prune follows an existing scope junction. Detach the link before any
    // package-manager write, otherwise it can remove the host's shared packages.
    await detachNativePeers(peers);
    await new Promise((resolve,reject)=>{const child=spawn(node,[npm,'install','--ignore-scripts','--legacy-peer-deps','--no-audit','--no-fund','--fetch-timeout=30000','--fetch-retries=1'],{cwd:directory,windowsHide:true,stdio:'inherit',timeout:180000});child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(Error('插件市场依赖安装失败，请检查网络后重试')));});
  }
  // Peer services resolve to the already pinned DSH installation. This link is read-only;
  // all package-manager writes remain inside this independent directory.
  try{await lstat(peers);}catch(error){if(error.code!=='ENOENT')throw error;await symlink(path.dirname(path.dirname(require.resolve('@deepseek-ai/cordis/package.json'))),peers,process.platform==='win32'?'junction':'dir');}
  const pkg=JSON.parse(await readFile(path.join(directory,'node_modules','dshmarket','package.json'),'utf8'));
  if(pkg.version!=='1.73.19')throw Error('插件市场版本校验失败');
  await buildNativePet(directory);
  return path.join(directory,'node_modules','dshmarket');
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{await setupNativeMarket(process.env.ATB_DATA_DIR||path.join(root,'native-preview'));console.log('ATB 原生插件市场已准备好。');}catch(error){console.error(error.message);process.exitCode=1;}
}
