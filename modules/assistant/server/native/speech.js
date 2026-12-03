// Only complete bounded recordings cross this bridge. No audio or transcript is persisted.
export function speechWave(pcm) {
  if(typeof pcm!=='string'||pcm.length<1600||pcm.length>1280000||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(pcm))throw Error('音频格式无效，最长30秒');
  const bytes=Buffer.from(pcm,'base64');
  if(bytes.length%2||bytes.length>960000||bytes.toString('base64')!==pcm)throw Error('音频格式无效，最长30秒');
  const wav=Buffer.alloc(44+bytes.length);
  wav.write('RIFF');wav.writeUInt32LE(36+bytes.length,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(bytes.length,40);bytes.copy(wav,44);
  return wav;
}

export async function nativeSpeech(ctx,action,params={},signal) {
  signal.throwIfAborted();
  const service=ctx.get('speechToText');
  if(!service)throw Error('DSH语音识别未启用，请在DSH插件中启用语音输入');
  if(action==='status')return service.snapshot();
  const snapshot=service.snapshot(),id=snapshot.selection.providerId;
  if(!snapshot.providers.some(provider=>provider.id===id))throw Error('所选DSH语音识别提供方不可用，请检查DSH语音输入设置');
  if(action==='prepare'){
    service.prepare(id);
    let resumedInspection=false;
    for await(const state of service.follow(signal)){
      if(state.selection.providerId!==id)throw Error('DSH语音识别设置已更改，请重试');
      const provider=state.providers.find(provider=>provider.id===id);
      if(!provider)throw Error('DSH语音识别提供方已停用');
      const phase=provider.preparation.phase;
      if(phase==='ready')return {prepared:true,providerId:id};
      if(['failed','cancelled'].includes(phase))throw Error('DSH语音识别准备失败，请在DSH语音输入设置中检查模型');
      if(['standby','unprepared'].includes(phase)){
        // SenseVoice activation inspection shares its preparation task. It publishes
        // standby/unprepared before clearing that task, so let its finally settle.
        await new Promise(resolve=>setImmediate(resolve));signal.throwIfAborted();
        const current=service.snapshot();
        if(current.selection.providerId!==id)throw Error('DSH语音识别设置已更改，请重试');
        const currentProvider=current.providers.find(provider=>provider.id===id);
        if(!currentProvider)throw Error('DSH语音识别提供方已停用');
        if(['standby','unprepared'].includes(currentProvider.preparation.phase)){
          if(resumedInspection)throw Error('DSH语音识别准备失败，请在DSH语音输入设置中检查模型');
          resumedInspection=true;service.prepare(id);
        }
      }
    }
    signal.throwIfAborted();
    throw Error('DSH语音识别准备已停止');
  }
  if(action!=='transcribe')throw Error('语音操作无效');
  const spec=service.resolve({audio:speechWave(params.pcm)});
  const result=await service.transcribe(spec,signal);signal.throwIfAborted();
  return {...result,text:typeof result.text==='string'?result.text.slice(0,4000).trim():''};
}
