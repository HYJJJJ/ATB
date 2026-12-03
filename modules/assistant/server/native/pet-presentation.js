import {replyMedia} from '../../public/companion-policy.js';

// Presentation only: conversation text and voice continue to use the shared DSH
// session. Model markup is never HTML; remote images use the authenticated host.
export function installPetPresentation(PetSprite,{S,base,areas,view}){
  const originalRender=PetSprite.prototype.renderBubble,originalFit=PetSprite.prototype.fitWindow;
  const restoreStatusMargin=pet=>{if(pet.atbVoiceMarginBase){pet.margin=pet.atbVoiceMarginBase;pet.atbVoiceMarginBase=undefined;}};
  const originalHold=PetSprite.prototype.applyWhisperHold;
  const labels={loading:'正在准备',listening:'我在听',transcribing:'正在识别',thinking:'正在思考',synthesizing:'正在生成语音',speaking:'正在说话'};
  // The shared voice controller owns the lifetime. Upstream Edge utterance
  // callbacks do not run for ATB playback, so its fixed timeout cannot own it.
  PetSprite.prototype.applyWhisperHold=function(event){
    if(this.atbVoiceHold&&['show','hide','hold','release'].includes(event.kind)){
      if(this.whisperTimer!==null)clearTimeout(this.whisperTimer);
      this.whisperTimer=null;
      if(event.kind==='show')this.whisperHold={on:true,holdSeq:null,delayMs:null};
      this.whisperOn=Boolean(this.whisperHold?.on);this.renderBubble();return;
    }
    return originalHold.call(this,event);
  };
  PetSprite.prototype.applyAtbVoiceState=function(value={}){
    const matches=!value.petId||value.petId===this.pet.id;
    const phase=matches?value.phase||'off':'off',hold=matches&&value.hold===true;
    if(this.atbVoicePhase===phase&&this.atbVoiceHold===hold)return;
    if(phase==='thinking'&&this.atbVoicePhase!=='thinking')clearLocalImages(this);
    this.atbVoicePhase=phase;
    if(!this.atbVoiceStatus){
      const status=document.createElement('div');status.className='atb-pet-voice-status';status.setAttribute('role','status');status.setAttribute('aria-live','polite');
      const icon=document.createElement('span');icon.className='atb-pet-mic';icon.textContent='🎙';icon.setAttribute('aria-hidden','true');
      const text=document.createElement('span');status.append(icon,text);this.el.append(status);
      this.atbVoiceStatus=status;this.atbVoiceLabel=text;
    }
    this.atbVoiceStatus.hidden=!labels[phase];this.atbVoiceStatus.dataset.phase=phase;this.atbVoiceLabel.textContent=labels[phase]||'';
    this.el.dataset.voicePhase=phase;
    const wasHeld=this.atbVoiceHold;this.atbVoiceHold=hold;
    if(hold){
      if(this.whisperTimer!==null)clearTimeout(this.whisperTimer);this.whisperTimer=null;
    }else if(wasHeld&&this.whisperOn){
      // Also used after stop/error/interruption: retain the last words without
      // letting a later listening indication replace the reply itself.
      originalHold.call(this,{kind:'show',durationMs:5000});
    }
    this.sendBounds(this.pos.x,this.pos.y);
  };
  const imageCache=new Map();
  function clearLocalImages(pet){
    const prefix=pet.pet.id+'\n';
    for(const key of imageCache.keys())if(key.startsWith(prefix)&&!/^https:/i.test(key.slice(prefix.length)))imageCache.delete(key);
    if(pet.atbLocalImages)pet.atbMediaKey=undefined;
  }
  const originalShow=PetSprite.prototype.showWhisper;
  PetSprite.prototype.showWhisper=function(text,...args){
    // Reuse bytes during a streamed reply; a later reply may overwrite the file.
    if(!this.atbVoiceHold||!String(text||'').startsWith(this.whisperText||''))clearLocalImages(this);
    return originalShow.call(this,text,...args);
  };
  async function imageData(pet,url){
    const key=pet.pet.id+'\n'+url;
    if(!imageCache.has(key)){
      if(imageCache.size>=8)imageCache.delete(imageCache.keys().next().value);
      const task=fetch(base+'/atb/image',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pet:pet.pet.id,url}),signal:pet.ac?.signal})
        .then(async res=>{if(!res.ok)throw Error();const value=await res.json();if(!/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(value.dataUrl)||value.dataUrl.length>2800000)throw Error();return value.dataUrl;});
      imageCache.set(key,task);task.catch(()=>{if(imageCache.get(key)===task)imageCache.delete(key);});
    }
    return imageCache.get(key);
  }
  function layout(pet){
    if(!pet.atbContent?.isConnected||pet.bubbleSlot!=='whisper')return;
    const area=S.resolveRect(areas(),pet.pos.x+pet.halfW,pet.pos.y+pet.halfH)||{x:0,y:0,width:view().w,height:view().h};
    const pad=12,head=pet.pos.y+pet.hitRect.y,foot=head+pet.hitRect.h;
    if(!pet.atbBubbleSide)pet.atbBubbleSide=head-area.y>=Math.min(200,area.height/3)?'above':'below';
    const above=pet.atbBubbleSide==='above';
    const anchor=Math.max(area.y+100,Math.min(area.y+area.height-100,above?head-10:foot+10));
    const maxHeight=Math.max(80,above?anchor-area.y-pad:area.y+area.height-pad-anchor);
    const width=Math.max(60,Math.min(pet.atbImageExpanded?620:360,area.width-pad*2));
    pet.bubble.style.width=width+'px';pet.bubble.style.maxWidth=width+'px';
    const style=getComputedStyle(pet.bubble),padding=parseFloat(style.paddingTop)+parseFloat(style.paddingBottom);
    pet.atbContent.style.maxHeight=Math.max(40,maxHeight-padding)+'px';
    const height=pet.bubble.getBoundingClientRect().height;
    const x=Math.max(area.x+pad,Math.min(area.x+area.width-width-pad,pet.pos.x+pet.halfW-width/2));
    const y=above?anchor-height:anchor;
    const left=x-pet.pos.x,top=y-pet.pos.y;
    Object.assign(pet.bubble.style,{left:left+'px',top:top+'px',bottom:'auto',transform:'none'});
    pet.atbBaseMargin??={...pet.margin};const previous=pet.atbBaseMargin;
    pet.margin={l:Math.max(previous.l,-left+pad),r:Math.max(previous.r,left+width-pet.size+pad),t:Math.max(previous.t,-top+pad),b:Math.max(previous.b,top+height-pet.winH+pad)};
  }
  function reflow(pet){
    if(pet.ac?.signal.aborted||!pet.atbContent?.isConnected)return;
    pet.sendBounds(pet.pos.x,pet.pos.y);pet.syncInputBusy();
  }
  function mount(pet){
    const content=document.createElement('div');content.className='atb-pet-content';
    const text=document.createElement('div');text.className='atb-pet-text';
    const media=document.createElement('div');media.className='atb-pet-media';content.append(text,media);pet.bubble.replaceChildren(content);
    Object.assign(pet,{atbContent:content,atbText:text,atbMedia:media,atbMediaKey:undefined});
    // Keep scrolling/selection and image clicks inside the bubble, away from
    // upstream's click-to-pop listener and the body voice toggle.
    content.addEventListener('click',event=>event.stopPropagation());
    content.addEventListener('wheel',event=>event.stopPropagation(),{passive:true});
  }
  PetSprite.prototype.renderBubble=function(){
    restoreStatusMargin(this);
    const whisper=!this.todoOpen&&!(this.workOn&&this.workText&&['success','error'].includes(this.workState))&&this.whisperOn&&this.whisperView;
    if(!whisper){
      clearLocalImages(this);
      this.bubble.classList.remove('atb-pet-reply','atb-image-expanded');
      if(this.atbBaseMargin){this.margin=this.atbBaseMargin;this.atbBaseMargin=undefined;}
      if(this.atbContent){this.atbContent=undefined;this.atbBubbleSide=undefined;this.atbImageExpanded=false;this.bubble.removeAttribute('style');}
      const result=originalRender.call(this);this.sendBounds(this.pos.x,this.pos.y);return result;
    }
    const raw=this.whisperText||this.whisperView[0]?.text||'',parsed=replyMedia(raw,{localImages:true});
    this.bubbleSlot='whisper';this.bubble.classList.remove('is-expanded',S.MEME_BUBBLE_CLASS);
    this.bubble.classList.add('is-on','is-whisper','is-clickable','atb-pet-reply');
    if(!this.atbContent?.isConnected)mount(this);
    this.atbText.textContent=parsed.text;
    // Upstream named meme assets and explicit image URLs still use their
    // original source, alongside any Markdown images in the model's reply.
    const media=[...parsed.images];
    if(this.whisperUrl)try{const url=new URL(this.whisperUrl);if(url.protocol==='https:'&&!url.username&&!url.password)media.unshift({url:url.href,alt:'表情'});}catch{}
    if(this.whisperImage&&!this.whisperUrl)media.unshift({name:this.whisperImage,alt:this.whisperImage});
    const key=JSON.stringify(media);
    this.atbLocalImages=media.some(item=>item.url&&!/^https:/i.test(item.url));
    if(key!==this.atbMediaKey){
      this.atbMediaKey=key;this.atbMedia.replaceChildren();this.atbImageExpanded=false;this.bubble.classList.remove('atb-image-expanded');
      for(const item of media.slice(0,3)){
        const image=item.name?S.createMemeImage(item.name,base,this.assetRoot):document.createElement('img');
        if(!image)continue;
        const button=document.createElement('button'),error=document.createElement('span');
        button.type='button';button.title='点击放大／缩小';button.setAttribute('aria-label','放大图片：'+item.alt);
        image.alt=item.alt;error.textContent='图片加载中';button.append(image,error);this.atbMedia.append(button);
        button.addEventListener('click',()=>{this.atbImageExpanded=!this.atbImageExpanded;this.bubble.classList.toggle('atb-image-expanded',this.atbImageExpanded);reflow(this);});
        image.onload=()=>{error.hidden=true;reflow(this);};image.onerror=()=>{error.textContent='图片无法加载';image.hidden=true;reflow(this);};
        if(!item.name)void imageData(this,item.url).then(data=>{if(button.isConnected&&this.atbMediaKey===key)image.src=data;}).catch(()=>{if(button.isConnected){error.textContent='图片无法加载';image.hidden=true;reflow(this);}});
      }
    }
    reflow(this);
  };
  PetSprite.prototype.fitWindow=function(){
    restoreStatusMargin(this);
    layout(this);
    if(this.atbVoiceStatus&&!this.atbVoiceStatus.hidden){
      const area=S.resolveRect(areas(),this.pos.x+this.halfW,this.pos.y+this.halfH)||{x:0,y:0,width:view().w,height:view().h};
      const width=this.atbVoiceStatus.offsetWidth,height=this.atbVoiceStatus.offsetHeight;
      const x=Math.max(area.x+4,Math.min(area.x+area.width-width-4,this.pos.x+this.hitRect.x+this.hitRect.w-4));
      const y=Math.max(area.y+4,Math.min(area.y+area.height-height-4,this.pos.y+this.hitRect.y+8));
      this.atbVoiceStatus.style.left=x-this.pos.x+'px';this.atbVoiceStatus.style.top=y-this.pos.y+'px';
      const left=x-this.pos.x,top=y-this.pos.y;
      this.atbVoiceMarginBase={...this.margin};
      this.margin={l:Math.max(this.margin.l,-left+4),r:Math.max(this.margin.r,left+width-this.size+4),t:Math.max(this.margin.t,-top+4),b:Math.max(this.margin.b,top+height-this.winH+4)};
    }
    return originalFit.call(this);
  };
}
