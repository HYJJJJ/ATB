window.__ModuleLoader__.load({id:'@atb/dsh-session-ui',factory:require=>{
  const React=require('react'),h=React.createElement,{Button}=require('@deepseek-ai/dsh-client-ui-primitives');
  return {inject:['slots','contextMenus','sessions','uiWorkspace','remoteAccess'],async apply(ctx){
    const response=await fetch('/atb-native/workspaces/policy');
    if(!response.ok)throw Error('无法读取默认工作区设置');
    const {protectedWorkspaceId}=await response.json();
    const access=ctx.remoteAccess,source=access.source;
    const denied={getSnapshot:()=>false,subscribe:()=>()=>{}};
    const guardedSource=function(kind,id,action){return kind==='workspace'&&id===protectedWorkspaceId&&action==='workspace/delete'?denied:source.call(this,kind,id,action);};
    access.source=guardedSource;
    ctx.effect(()=>()=>{if(access.source===guardedSource)access.source=source;});
    let snapshot=null;const listeners=new Set();
    const publish=value=>{snapshot=value;for(const listener of listeners)listener();};
    const request=async body=>{const response=await fetch('/atb-native/sessions/trash',body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});const value=await response.json();if(!response.ok)throw Error(value.error||'回收站操作失败');return value;};
    const showTrash=async()=>{publish({kind:'trash',items:[],loading:true});try{publish({kind:'trash',...await request()});}catch(error){publish({kind:'trash',items:[],error:error.message});}};
    const button=(label,click,disabled=false)=>h(Button,{type:'button',variant:'outline',onClick:click,disabled},label);
    function TrashDialog(){
      const value=React.useSyncExternalStore(listener=>{listeners.add(listener);return()=>listeners.delete(listener);},()=>snapshot);
      const ref=React.useRef(null),[busy,setBusy]=React.useState(false),[error,setError]=React.useState('');
      React.useEffect(()=>{setError('');if(value&&!ref.current?.open)ref.current?.showModal();if(!value&&ref.current?.open)ref.current.close();},[value]);
      const close=()=>{if(!busy)publish(null);};
      const mutate=async(action,sessionId)=>{
        setBusy(true);setError('');
        const current=Object.values(ctx.sessions.list.getSnapshot().byId).find(row=>(row.retainedBy.mainView||0)>0)?.id;
        try{
          const result=await request({action,sessionId});await ctx.sessions.refresh();
          if(action==='delete'){
            if(current===sessionId&&result.sessionId)ctx.uiWorkspace.openSession(result.sessionId);
            publish(null);
          }else publish({kind:'trash',items:result.items});
        }catch(reason){setError(reason.message);}finally{setBusy(false);}
      };
      return h('dialog',{ref,className:'atb-session-trash-dialog','aria-label':value?.kind==='delete'?'删除会话':'会话回收站',onCancel:event=>{event.preventDefault();close();}},value&&h(React.Fragment,null,
        h('h2',null,value.kind==='delete'?'删除会话':'会话回收站'),
        value.kind==='delete'?h('p',null,'将“'+value.title+'”移入回收站并停止正在进行的任务。会话记录与工作区文件会保留，可从侧栏“会话回收站”恢复。'):h(React.Fragment,null,
          h('p',null,'这里保留已删除的会话记录。恢复后可在原工作区继续使用；原本已归档的会话仍保持归档。'),
          value.loading?h('p',null,'加载中…'):value.items.length?h('ul',null,value.items.map(row=>h('li',{key:row.sessionId},h('span',null,row.title||'未命名会话'),button('恢复',()=>mutate('restore',row.sessionId),busy)))):h('p',null,'回收站为空。')),
        (error||value.error)&&h('p',{role:'alert'},error||value.error),
        h('div',{className:'atb-session-trash-actions'},button('关闭',close,busy),value.kind==='delete'&&button(busy?'正在删除…':'移入回收站',()=>mutate('delete',value.sessionId),busy))));
    }
    ctx.effect(()=>ctx.contextMenus.register({id:'atb.session.delete',target:'session',order:700,resolve:target=>[{id:'delete',label:'删除会话',danger:true,separatorBefore:true,afterContent:true,run:()=>publish({kind:'delete',sessionId:target.sessionId,title:target.displayTitle||'未命名会话'})}]}));
    function SessionActions(){
      const list=React.useSyncExternalStore(listener=>ctx.sessions.list.subscribe(listener),()=>ctx.sessions.list.getSnapshot());
      const current=Object.values(list.byId).find(row=>(row.retainedBy.mainView||0)>0);
      return h(React.Fragment,null,button('删除当前会话',()=>publish({kind:'delete',sessionId:current.id,title:current.title||'新会话'}),!current),button('会话回收站',showTrash));
    }
    ctx.slots.inject('sidebar.footer.action',()=>ctx.slots.register({name:'sidebar.footer.action',id:'atb-session-trash',order:80},SessionActions));
    ctx.slots.inject('shell.overlay',()=>ctx.slots.register({name:'shell.overlay',id:'atb-session-trash'},TrashDialog));
    const style=document.createElement('style');style.textContent='.atb-session-trash-dialog{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l3);border-radius:12px;padding:24px;width:min(480px,calc(100vw - 32px));max-height:80vh;overflow:auto;font:14px/1.6 system-ui}.atb-session-trash-dialog::backdrop{background:#0006}.atb-session-trash-dialog h2{font-size:18px;margin:0 0 12px}.atb-session-trash-dialog ul{padding:0;list-style:none}.atb-session-trash-dialog li{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:12px 0}.atb-session-trash-dialog li span{overflow-wrap:anywhere;min-width:0}.atb-session-trash-dialog button{flex-shrink:0}.atb-session-trash-actions{display:flex;gap:8px;justify-content:flex-end;margin-top:20px}.atb-session-trash-dialog [role=alert]{color:var(--dsw-alias-state-error-primary)}';document.head.append(style);
    ctx.effect(()=>()=>{style.remove();listeners.clear();});
  }};
}});
