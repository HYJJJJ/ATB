// Keep presentation references out of TTS, including references split across
// model deltas. Destinations are discarded incrementally, never buffered whole.
export function createSpeechTextFilter(){
  let pending='',mode='text',label='',image=false,depth=0,angle=false,escaped=false,previous='',pathText='',quote='';
  const schemes=['https://','http://','file://','data:image/'];
  const readableLabel=()=>/(?:https?:|file:|data:image|base64|[a-z]:[\\/])/i.test(label)?'':label.replace(/[`*_]/g,'');
  const literalLabel=()=>image?readableLabel():'['+label+']';
  function drain(final){
    let output='';
    const consume=count=>{previous=pending[count-1]||previous;pending=pending.slice(count);};
    while(pending){
      const char=pending[0];
      if(mode==='destination'){
        consume(1);
        if(escaped){escaped=false;continue;}
        if(char==='\\'){escaped=true;continue;}
        if(char==='<')angle=true;else if(char==='>')angle=false;
        else if(!angle&&char==='(')depth++;
        else if(!angle&&char===')'&&!--depth)mode='text';
        continue;
      }
      if(mode==='url'){
        if(/[\s<>`\])，。；！？]/.test(char)){mode='text';continue;}
        consume(1);continue;
      }
      if(mode==='path'){
        if(/\.(?:png|jpe?g|webp|gif)$/i.test(pathText)&&!/[a-z0-9_\\/-]/i.test(char)){pathText='';mode='text';continue;}
        if(/\s$/.test(pathText)){
          if(!final&&/^[a-z](?::)?$/i.test(pending))break;
          if(/^[a-z]:[\\/]/i.test(pending)||/[\u3000-\uffff!\[\\/]/.test(char)){output+=pathText;pathText='';mode='text';continue;}
        }
        if(char==='!'||char==='['){output+=pathText;pathText='';mode='text';continue;}
        if(/[\r\n<>`，。；！？]/.test(char)||pathText.length>=2048){output+=pathText;pathText='';mode='text';continue;}
        pathText+=char;consume(1);continue;
      }
      if(mode==='tag'){
        consume(1);
        if(quote){if(char===quote)quote='';}
        else if(char==='"'||char==="'")quote=char;
        else if(char==='>')mode='text';
        continue;
      }
      if(mode==='label'){
        consume(1);
        if(escaped){if(label.length<1000)label+=char;escaped=false;continue;}
        if(char==='\\'){escaped=true;continue;}
        if(char==='[')depth++;
        if(char===']'&&!--depth){mode='afterLabel';continue;}
        if(label.length<1000)label+=char;
        continue;
      }
      if(mode==='afterLabel'){
        if(char==='('){output+=readableLabel();consume(1);mode='destination';depth=1;angle=false;escaped=false;}
        else {output+=literalLabel();mode='text';}
        continue;
      }
      if(char==='!'){
        if(pending.length===1&&!final)break;
        if(pending[1]==='['){consume(2);mode='label';label='';image=true;depth=1;escaped=false;continue;}
      }
      if(char==='['){consume(1);mode='label';label='';image=false;depth=1;escaped=false;continue;}
      const lower=pending.toLowerCase();
      if(/^<img(?:\s|\/|>)/i.test(pending)){consume(4);mode='tag';quote='';continue;}
      if(!final&&'<img'.startsWith(lower))break;
      const scheme=schemes.find(prefix=>lower.startsWith(prefix));
      if(scheme){consume(scheme.length);mode='url';continue;}
      if(!final&&schemes.some(prefix=>prefix.startsWith(lower)))break;
      const boundary=!previous||/[\s`(<（：:，,。；;！!?？]/.test(previous);
      if(/^[a-z]:[\\/]/i.test(pending)){pathText=pending.slice(0,3);consume(3);mode='path';continue;}
      if(!final&&/^[a-z](?::)?$/i.test(pending))break;
      if(boundary&&(char==='/'||char==='\\')){
        if(pending.length===1&&!final)break;
        if(pending.length>1&&!/\s/.test(pending[1])){pathText=char;consume(1);mode='path';continue;}
      }
      if(char!=='`')output+=char;
      consume(1);
    }
    if(final){
      if(mode==='path'&&!/\.(?:png|jpe?g|webp|gif)$/i.test(pathText))output+=pathText;
      pathText='';
      if(mode==='label'||mode==='afterLabel')output+=literalLabel();
      pending='';mode='text';
    }
    return output;
  }
  return {write(text){pending+=text;return drain(false);},finish(){return drain(true);}};
}

export function speechText(text){const filter=createSpeechTextFilter();return filter.write(String(text||''))+filter.finish();}

// Do not open a provider stream for a reply containing only an image location.
export function createFilteredSpeech(create){
  const filter=createSpeechTextFilter();let child,ended=false,cancelled=false,padding='',resolve,reject;
  const done=new Promise((yes,no)=>{resolve=yes;reject=no;});done.catch(()=>{});
  const emit=text=>{
    if(!text)return;
    if(!child&&!text.trim()){padding=(padding+text).slice(-1000);return;}
    if(!child){child=create();child.done.then(resolve,reject);}
    child.write(padding+text);padding='';
  };
  return {done,
    write(text){if(cancelled||ended)return;if(typeof text!=='string')throw Error('朗读文字无效');emit(filter.write(text));},
    finish(){if(cancelled||ended)return;ended=true;emit(filter.finish());if(child)child.finish();else resolve(true);},
    cancel(){cancelled=true;child?.cancel();resolve(false);},
  };
}
