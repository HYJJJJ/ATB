export const name='fixture-speech-provider';
export const inject=['speechToText'];
export async function apply(ctx){
  let busy=false;
  const unregister=ctx.speechToText.register({info:{id:'fixture-speech',name:'Fixture Speech',location:'host-local',languages:['zh']},
    async transcribe({audio},signal){signal.throwIfAborted();if(Buffer.from(audio).toString('ascii',0,4)!=='RIFF')throw Error('WAV required');
      if(busy)throw Error('Previous inference is still active');
      if(audio[44]===1){busy=true;try{await new Promise((resolve,reject)=>{const timer=setTimeout(resolve,5000);const abort=()=>{clearTimeout(timer);reject(signal.reason);};signal.addEventListener('abort',abort,{once:true});});}finally{busy=false;}}
      return {text:'小金鱼，今天24度吗？',audioSeconds:(audio.length-44)/32000,inferenceSeconds:.001};}});
  ctx.effect(()=>unregister);
}
