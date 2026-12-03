import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {readFile,writeFile,cp,copyFile,realpath} from 'node:fs/promises';
import path from 'node:path';

// Compile host seams and a separate helper copy with one voice-click extension.
// Upstream source, client, helper files and animation assets stay intact.
export async function buildNativePet(directory){
  // esbuild resolves junctions before reporting importers to the adapter hooks.
  directory=await realpath(directory);
  const require=createRequire(path.join(directory,'package.json'));
  const {build}=require('esbuild'),petPath=path.join(directory,'node_modules','dsh-pet');
  const pkg=JSON.parse(await readFile(path.join(petPath,'package.json')));
  if(pkg.version!=='0.4.9')throw Error('桌宠适配版本不匹配');
  const upstream=path.join(petPath,'src','host'),adapter=fileURLToPath(new URL('../server/native/pet-bridge.js',import.meta.url));
  const helper=path.join(petPath,'runtime','atb-electron-helper');
  await cp(path.join(petPath,'runtime','electron-helper'),helper,{recursive:true});
  await copyFile(fileURLToPath(new URL('../server/native/pet-desktop.js',import.meta.url)),path.join(helper,'atb-voice.js'));
  await copyFile(fileURLToPath(new URL('../server/native/pet-helper-main.cjs',import.meta.url)),path.join(helper,'atb-main.cjs'));
  await copyFile(fileURLToPath(new URL('../server/native/pet-presentation.css',import.meta.url)),path.join(helper,'atb-presentation.css'));
  // Consume the extra phase snapshot on the existing authenticated long-poll,
  // including its first baseline. No extra timer or independent voice loop.
  const events=await readFile(path.join(helper,'events.js'),'utf8'),marker='if (!s) return false;';
  if(events.split(marker).length!==2)throw Error('桌宠状态轮询适配点不匹配');
  await writeFile(path.join(helper,'events.js'),events.replace(marker,marker+'\n    for (const pet of sprites) pet.applyAtbVoiceState(s.sections?.atbVoice?.data || {});'));
  await build({stdin:{contents:`import {installPetPresentation} from './pet-presentation.js';installPetPresentation(PetSprite,{S,base:BASE,areas:()=>WORK_AREAS,view:()=>VIEW});`,resolveDir:fileURLToPath(new URL('../server/native/',import.meta.url))},outfile:path.join(helper,'atb-presentation.js'),bundle:true,format:'iife',platform:'browser',target:'chrome140',logLevel:'silent'});
  const html=await readFile(path.join(helper,'index.html'),'utf8');
  await writeFile(path.join(helper,'index.html'),html.replace('</head>','<link rel="stylesheet" href="./atb-presentation.css">\n</head>').replace('<script src="./renderer.js"></script>','<script src="./atb-voice.js"></script>\n    <script src="./atb-presentation.js"></script>\n    <script src="./renderer.js"></script>'));
  const literal=value=>JSON.stringify(value.replaceAll('\\','/'));
  await build({entryPoints:[path.join(upstream,'index.ts')],outfile:path.join(petPath,'lib','atb-host.js'),bundle:true,platform:'node',format:'esm',target:'node24',packages:'external',logLevel:'silent',plugins:[{name:'atb-native-session',setup(builder){
    builder.onResolve({filter:/helper-process\.ts$/},args=>{
      if(path.resolve(args.importer)===path.join(upstream,'plugin','desktop','spawn.ts'))return {path:'desktop',namespace:'atb-pet-adapter'};
    });
    builder.onResolve({filter:/\.\/plugin\/(chat-memory|http-route|balance-poll|setup)\.ts$/},args=>{
      if(path.resolve(args.importer)!==path.join(upstream,'index.ts'))return;
      return {path:args.path.match(/([^/]+)\.ts$/)[1],namespace:'atb-pet-adapter'};
    });
    builder.onLoad({filter:/.*/,namespace:'atb-pet-adapter'},args=>({loader:'js',resolveDir:upstream,contents:args.path==='desktop'
      ?`export * from ${literal(path.join(upstream,'helper-process.ts'))}; import {HelperProcess as Original,defaultLaunch} from ${literal(path.join(upstream,'helper-process.ts'))}; import {nativePetHelper} from ${literal(adapter)}; export const HelperProcess=nativePetHelper(Original,defaultLaunch,${literal(path.join(helper,'atb-main.cjs'))});`
      :args.path==='setup'
      ?`export * from ${literal(path.join(upstream,'plugin','setup.ts'))}; import {createHostSetup as original} from ${literal(path.join(upstream,'plugin','setup.ts'))}; import {readUserConfig} from ${literal(path.join(upstream,'config.ts'))}; import {ensureReadablePetFont} from ${literal(adapter)}; export const createHostSetup=ctx=>{const result=original(ctx);ensureReadablePetFont(result,readUserConfig);return result;};`
      :args.path==='balance-poll'
      ?`import {createBalancePoll as original} from ${literal(path.join(upstream,'plugin','balance-poll.ts'))}; import {nativePetBalancePoll} from ${literal(adapter)}; export const createBalancePoll=deps=>nativePetBalancePoll(deps,original);`
      :args.path==='chat-memory'
      ?`import {createPetMemory} from ${literal(adapter)}; import {readAllConfig,findPetInstance} from ${literal(path.join(upstream,'config.ts'))}; export const createChatMemory=deps=>createPetMemory({...deps,config:()=>readAllConfig(deps.configPaths),findPet:findPetInstance});`
      :`import {createHttpRoute as original,registerHttpRoute as register} from ${literal(path.join(upstream,'plugin','http-route.ts'))}; import {readAllConfig} from ${literal(path.join(upstream,'config.ts'))}; import {createNativePetRoute,registerAuthenticatedPetRoute} from ${literal(adapter)}; export const registerHttpRoute=(ctx,handle)=>registerAuthenticatedPetRoute(ctx,register,handle); export const createHttpRoute=deps=>createNativePetRoute({...deps,config:()=>readAllConfig(deps.configPaths)},original);`
    }));
  }}]});
  // DSH patches validate module names; they cannot replace a bundle's entry.
  // Point this isolated installation at our compiled host, retaining its bundle
  // identity so the native manager can disable/uninstall it normally.
  pkg.main='lib/atb-host.js';pkg.exports['.'].default='./lib/atb-host.js';
  await writeFile(path.join(petPath,'package.json'),JSON.stringify(pkg,null,2));
  return petPath;
}
