// One bounded event lane and one command consumer for the hidden voice controller.
export function createPetRelay({api,onCommand,onSpeech,onError=()=>{},onAvailability=()=>{}}){
  let enabled=false,epoch=0,polling=false,writing=false,pending=new Map(),speech,available;
  async function flush(){
    if(writing||!enabled)return;writing=true;const version=epoch;
    try{while(enabled&&version===epoch&&pending.size){const [type,event]=pending.entries().next().value;pending.delete(type);await api('/api/assistant/native/pet/event',event);}}
    catch{/* A disconnected runtime must not replay old output. */if(version===epoch)pending.clear();}
    finally{writing=false;if(enabled&&pending.size)void flush();}
  }
  return {
    setEnabled(value){if(enabled===value)return;enabled=value;epoch++;available=undefined;pending.clear();speech?.abort();},
    event(value){
      if(!enabled)return;
      // A reset separates turns. Drop obsolete pending text/phase, so their
      // earlier Map positions cannot put a newer reply before its clear.
      if(value.type==='reset'){pending.delete('text');pending.delete('state');pending.delete('reset');}
      const key=['delta','reply','proactive','notice'].includes(value.type)?'text':value.type;pending.set(key,{...value});void flush();
    },
    async poll(){
      if(!enabled||polling)return;polling=true;const version=epoch;
      try{
        const value=await api('/api/assistant/native/pet/poll');if(!enabled||version!==epoch)return;
        if(typeof value.installed==='boolean'){
          const next=Boolean(value.installed&&value.visible&&value.desktopRunning);
          if(!next)speech?.abort();
          if(available!==next){available=next;await onAvailability(next);}
          if(!enabled||version!==epoch||!next)return;
        }
        let toggled=false;
        for(const event of value.events||[]){
          if(!enabled||version!==epoch)return;
          if(event.label==='开启／停止语音对话'){
            toggled=true;speech?.abort();
            // Preparing ASR/TTS can take seconds. Keep polling so another click
            // can stop that preparation, capture or playback immediately.
            void Promise.resolve().then(()=>{if(enabled&&version===epoch)return onCommand(event.label);}).catch(error=>{if(enabled&&version===epoch)onError(error);});
          }else await onCommand(event.label);
        }
        if(enabled&&version===epoch&&!speech&&!toggled){
          const item=value.speech?.at(-1);
          if(item){
            const current=new AbortController();speech=current;
            // Playback has its own lifetime so menu polling can stop it.
            void Promise.resolve().then(()=>{if(!current.signal.aborted)return onSpeech(item.text,current.signal);}).catch(error=>{if(!current.signal.aborted)onError(error);}).finally(()=>{if(speech===current)speech=undefined;});
          }
        }
      }finally{polling=false;}
    },
  };
}
