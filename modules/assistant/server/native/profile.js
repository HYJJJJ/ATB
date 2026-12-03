import { mkdir, writeFile,readFile,access,lstat,symlink } from 'node:fs/promises';
import {parseDocument} from 'yaml';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {compactionBundle,prepareCompactionBundle} from './compaction-profile.js';
import {alignManagedBundles} from './managed-bundles.js';
import {prepareMusicClient} from './music-adapter.js';

const dshVersion=JSON.parse(await readFile(new URL('../../package.json',import.meta.url),'utf8')).dependencies['@deepseek-ai/dsh-sdk-client'];

export function nativeProfilePatch({plugin=fileURLToPath(new URL('./plugin.js',import.meta.url)),tls,extra=[],presetConfig={default:'cordis'},surfaceOrigin,marketPath,petPath,modelSource='dsh'}={}) {
  return [
    ...[...(modelSource==='atb'?['llm-deepseek','llm-deepseek-account','llm-pi-ai','llm-retry']:[]),'harness-dev-context','tool-present',
      // These host RPCs grant unrestricted local reads or process launch independently
      // of agent tools. Native fs-sandbox fences writes only, so it cannot protect
      // ATB settings, private diaries or another account's data from these surfaces.
      'terminal-controller','directory-picker','open-in-app','file-reference-local',
      'ui-sidebar-files','ui-sidebar-terminal','ui-open-in-app','ui-file-actions',
      'tool-working-directory',
    ].map(id=>({id,disabled:true})),
    {id:'webserver',config:{host:'127.0.0.1',port:0,...(tls?{tls}:{})}},
    {id:'web-runtime',config:{openBrowser:false,printUrl:false,surfaceContext:false}},
    ...(modelSource==='atb'?[{id:'agent-default-model',config:{provider:'atb',model:'configured-model'}}]:[]),
    {id:'agent-preset-registry',config:presetConfig},
    // Native reminders may resume sessions during service construction. Hold
    // them until metadata migration AND the model/persona hooks are ready.
    {id:'schedule',inject:['atbCreatorReady']},
    {insert:[
      {id:'sdk-jsonrpc-server',name:'@deepseek-ai/dsh-sdk-jsonrpc-server',inject:['loader'],config:{maxTokensAsSuccess:false}},
      {id:'atb-native',name:plugin},
      ...(marketPath?[{id:'dsh-market',name:path.join(marketPath,'lib','index.js'),config:{profile:'atb-native',allowRestart:false}}]:[]),
      ...(surfaceOrigin?[{id:'atb-camera-ui',name:fileURLToPath(new URL('./camera-ui/index.js',import.meta.url))}]:[]),
      ...(surfaceOrigin?[{id:'atb-assistant-ui',name:fileURLToPath(new URL('./assistant-ui/index.js',import.meta.url))}]:[]),
      ...(surfaceOrigin?[{id:'atb-ui',name:fileURLToPath(new URL('./ui/index.js',import.meta.url)),config:{surfaceOrigin}}]:[]),
      ...(surfaceOrigin?[{id:'atb-model-ui',name:fileURLToPath(new URL('./model-ui/index.js',import.meta.url))}]:[]),
      ...(surfaceOrigin?[{id:'atb-session-ui',name:fileURLToPath(new URL('./session-ui/index.js',import.meta.url))}]:[]),
      ...(surfaceOrigin?[{id:'atb-music-ui',name:fileURLToPath(new URL('./music-ui/index.js',import.meta.url))}]:[]),
      ...(surfaceOrigin?[{id:'atb-settings-ui',name:fileURLToPath(new URL('./settings-ui/index.js',import.meta.url))}]:[]),
      ...extra,
    ]},
  ];
}

export async function prepareNativeProfile(home,options={}) {
  const directory=path.join(home,'profiles','atb-native');
  await mkdir(directory,{recursive:true});
  const manifest=path.join(directory,'package.json');let saved={};
  try{saved=JSON.parse(await readFile(manifest,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
  const speechBundle='@deepseek-ai/dsh-experimental-voice-input-bundle';
  const marketBundle='@deepseek-ai/dsh-experimental-plugin-market-bundle';
  const bootstrap=!saved.dsh?.atbSpeechBootstrap;
  const marketBootstrap=!saved.dsh?.atbMarketBootstrap;
  const creatorBootstrap=!saved.dsh?.atbCreatorBootstrap;
  const petBootstrap=options.petPath&&!saved.dsh?.atbPetBootstrap;
  if(petBootstrap){
    const nodeModules=path.join(directory,'node_modules');await mkdir(nodeModules,{recursive:true});
    const target=path.join(nodeModules,'dsh-pet');
    try{await lstat(target);}catch(error){if(error.code!=='ENOENT')throw error;await symlink(path.resolve(options.petPath),target,process.platform==='win32'?'junction':'dir');}
    const petDirectory=path.join(home,'dsh-pet');await mkdir(petDirectory,{recursive:true});
    // Bootstrap only an absent config. The plugin manager and pet UI own subsequent edits.
    const initial={font:{family:'yahei',size:24,followPet:false},voiceEnabled:false,voiceWhisperEnabled:false,voiceTodoEnabled:false,voiceNotifyEnabled:false,speechProvider:'dsh',chatImageEnabled:false,chatAnimationEnabled:false,
      pets:[{id:'main',name:'小鲸鱼',size:360,balanceEnabled:false,whisperEnabled:false,workStatusEnabled:false,fixedEnabled:true,display:'desktop',position:{corner:'bottom-right',marginX:24,marginY:32}}]};
    try{await access(path.join(petDirectory,'main-config.json'));}catch(error){if(error.code!=='ENOENT')throw error;try{await writeFile(path.join(petDirectory,'main-config.jsonc'),JSON.stringify(initial,null,2),{flag:'wx',mode:0o600});}catch(error){if(error.code!=='EEXIST')throw error;}}
  }
  let presetConfig={default:'cordis'};
  {
    const file=path.join(directory,'cordis.patch.yml');let source='[]\n';
    try{source=await readFile(file,'utf8');}catch(error){if(error.code!=='ENOENT')throw error;}
    const document=parseDocument(source,{customTags:[{tag:'tag:yaml.org,2002:js',resolve:value=>value}]});
    if(document.errors.length)throw document.errors[0];
    const rows=document.toJSON();if(!Array.isArray(rows))throw Error('DSH profile patch must be a list');
    const contains=(list,id)=>list.some(row=>row?.id===id||(Array.isArray(row?.insert)&&contains(row.insert,id)));
    const locate=(list,id,prefix=[])=>{
      for(let index=0;index<list.length;index++){
        const row=list[index],keys=[...prefix,index];
        if(row?.id===id)return {row,keys};
        if(Array.isArray(row?.insert)){const found=locate(row.insert,id,[...keys,'insert']);if(found)return found;}
      }
    };
    let changed=false;
    const registry=locate(rows,'agent-preset-registry');
    if(creatorBootstrap){
      // Change deployment defaults once. Subsequent native Settings choices belong to the user.
      const config={...registry?.row.config,default:'cordis',selectedDefault:'cordis'};
      if(registry)document.setIn([...registry.keys,'config'],config);
      else document.add({id:'agent-preset-registry',config});
      const permission=locate(rows,'permission');
      const permissionConfig={presets:{'read-only':{sandbox:'read-only',approval:'ask'},'workspace-write':{sandbox:'workspace-write',approval:'ask'},'danger-full-access':{sandbox:'danger-full-access',approval:'never'}},...permission?.row.config,defaultPreset:'danger-full-access'};
      if(permission)document.setIn([...permission.keys,'config'],permissionConfig);
      else document.add({id:'permission',config:permissionConfig});
      changed=true;
      presetConfig=config;
    }else presetConfig={...presetConfig,...registry?.row.config};
    if(bootstrap&&!contains(rows,'speech-to-text-sensevoice')){
      const config={dataRoot:path.join(home,'speech-to-text','sensevoice'),idleTimeoutMs:0};
      if(options.speechModelDir){
        const root=path.resolve(options.speechModelDir);
        try{await Promise.all(['model.int8.onnx','tokens.txt','silero_vad.onnx'].map(name=>access(path.join(root,name))));config.modelDirectory=root;config.vadModelPath=path.join(root,'silero_vad.onnx');}catch{/* Official provider can prepare its managed cache. */}
      }
      document.add({id:'speech-to-text-sensevoice',config});
      changed=true;
    }
    // The native Settings/Discover pages own all later index and enable edits.
    // This community catalog is an initial source, not a trusted-code install grant.
    if(marketBootstrap&&!contains(rows,'plugin-market')){
      document.add({id:'plugin-market',config:{indexes:['https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json']}});
      changed=true;
    }
    if(changed)await writeFile(file,String(document),{mode:0o600});
  }
  await alignManagedBundles(directory);
  // An optional/community player update must never prevent the assistant from starting.
  await prepareMusicClient(directory).catch(()=>{console.warn('音乐结束通知适配暂不可用，保留原音乐插件。');});
  await prepareCompactionBundle(directory);
  // Keep deployment defaults before user bundles and the editable profile.
  const bundles=[...new Set(['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app',compactionBundle,...(bootstrap?[speechBundle]:[]),...(marketBootstrap?[marketBundle]:[]),...(petBootstrap?['dsh-pet']:[]),...(saved.dsh?.profile?.bundles||[])])];
  await writeFile(manifest,JSON.stringify({...saved,name:'atb-native-profile',private:true,type:'module',dependencies:{...saved.dependencies,'@deepseek-ai/dsh-base':dshVersion,'@deepseek-ai/dsh-web-app':dshVersion,...(petBootstrap?{'dsh-pet':'file:'+path.resolve(options.petPath).replaceAll('\\','/')}:{} )},dsh:{...saved.dsh,atbSpeechBootstrap:1,atbMarketBootstrap:1,atbCreatorBootstrap:1,...(petBootstrap?{atbPetBootstrap:1}:{}),profile:{...saved.dsh?.profile,bundles}}},null,2));
  const patch=path.join(home,'atb-native.patch.json');
  await writeFile(patch,JSON.stringify(nativeProfilePatch({...options,presetConfig})),{mode:0o600});
  return {directory,patch};
}
