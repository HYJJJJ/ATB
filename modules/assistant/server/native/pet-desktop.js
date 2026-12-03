// Loaded after upstream pointer handlers, before boot. Drag, right-click and
// Ctrl/Cmd+click retain upstream behavior; a normal body click toggles ATB voice.
(() => {
  const original=PetSprite.prototype.onClick;
  PetSprite.prototype.onClick=function(event){
    if(event.button!==0||this.dragState.active||this.dragState.dragging||this.justDragged)return;
    if(isOpenShortcut(event))return original.call(this,event);
    this.pressScoreFired=false;this.stopThrow();this.stopMove();
    if(this.sleeping)this.postSleepAction('wake');
    void S.postAction(BASE+'/atb/voice-toggle',{pet:this.pet.id}).catch(()=>{
      this.showWhisper('语音控制暂时未连接，请稍后再试',undefined,undefined,5000,false);
    });
  };
})();
