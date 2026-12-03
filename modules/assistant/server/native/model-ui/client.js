window.__ModuleLoader__.load({id:'@atb/dsh-model-ui',factory:require=>{
 const React=require('react'),{createPortal}=require('react-dom'),h=React.createElement;
 return {inject:['slots','remote','remote.llm'],apply(ctx){
  let snapshot={groups:[]},disposed=false,task;
  const listeners=new Set(),registered=new Set();
  const publish=value=>{snapshot=value;for(const listener of listeners)listener();};
  const request=async body=>{
   const response=await fetch('/atb-native/models/default',body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
   const value=await response.json();if(!response.ok)throw Error(value.error||'模型设置读取失败');return value;
  };
  const refresh=()=>task??=(async()=>{try{const value=await request();if(!disposed)publish(value);}finally{task=null;}})();
  function DefaultAction({provider}){
   const anchor=React.useRef(null),[target,setTarget]=React.useState(null),[choice,setChoice]=React.useState(''),[busy,setBusy]=React.useState(false),[error,setError]=React.useState('');
   const value=React.useSyncExternalStore(fn=>{listeners.add(fn);return()=>listeners.delete(fn);},()=>snapshot);
   const models=value.groups.find(group=>group.id===provider.provider)?.models||[];
   const selected=choice&&models.some(model=>model.id===choice)?choice:(value.default?.provider===provider.provider?value.default.model:models[0]?.id)||'';
   const active=value.default?.provider===provider.provider&&value.default.model===selected;
   React.useLayoutEffect(()=>{
    // The upstream provider-card slot owns identity. Portal its action into
    // that same card's action row, before Edit, preserving the native editor.
    const actions=anchor.current?.closest('li')?.querySelector('[class*="rowActions"]');
    if(!actions)return;
    const head=actions.parentElement;
    head.classList.add('atb-model-row-head');actions.classList.add('atb-model-row-actions');
    const host=document.createElement('span');host.className='atb-default-action';actions.prepend(host);setTarget(host);
    return()=>{host.remove();head.classList.remove('atb-model-row-head');actions.classList.remove('atb-model-row-actions');};
   },[]);
   React.useEffect(()=>{void refresh().catch(e=>setError(e.message));},[]);
   const save=async()=>{setBusy(true);setError('');try{await request({provider:provider.provider,model:selected});await refresh();}catch(e){setError(e.message);}finally{setBusy(false);}};
   return h(React.Fragment,null,h('span',{ref:anchor,hidden:true}),target&&createPortal(h(React.Fragment,null,
    models.length>1&&h('select',{'aria-label':provider.displayName+'的默认模型',value:selected,disabled:busy,onChange:e=>setChoice(e.target.value)},models.map(model=>h('option',{key:model.id,value:model.id},model.name||model.id))),
    h('button',{type:'button',disabled:busy||active||!selected,title:active?'当前全局默认模型：'+selected:'未单独选择模型的对话将使用此模型',onClick:save},busy?'保存中…':active?'已是默认模型':'设为默认模型'),error&&h('span',{role:'alert',className:'atb-default-error'},error)),target));
  }
  const register=async()=>{
   const result=await ctx.remote.llm.listConfigurableProviders();if(!result.ok)throw Error(result.error.message);const providers=result.value;if(disposed)return;
   for(const key of new Set(providers.map(provider=>provider.settingsNs)))if(!registered.has(key)){
    registered.add(key);ctx.slots.inject('settings.models.provider-card',()=>ctx.slots.register({name:'settings.models.provider-card',key},DefaultAction));
   }
  };
  const style=document.createElement('style');style.textContent=`
   .atb-model-row-head{flex-wrap:wrap;row-gap:10px}
   .atb-model-row-head> :first-child{flex:1 1 200px}
   .atb-model-row-head>.atb-model-row-actions{flex:0 1 auto;flex-wrap:wrap;max-width:100%;gap:6px}
   .atb-default-action{display:contents}
   .atb-model-row-actions button{flex-shrink:0;white-space:nowrap}
   .atb-default-action button,.atb-default-action select{box-sizing:border-box;height:28px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;padding:0 10px}
   .atb-default-action select{flex:1 1 100px;min-width:0;max-width:155px}
   .atb-default-action button:not(:disabled){cursor:pointer}
   .atb-default-action button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-solid)}
   .atb-default-action button:focus-visible,.atb-default-action select:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
   .atb-default-action button:disabled{opacity:.4;cursor:default}
   .atb-default-error{flex-basis:100%;color:var(--dsw-alias-state-error-primary);font-size:12px}
  `;document.head.append(style);
  void register().catch(error=>console.error('无法加载默认模型设置',error));
  const off=ctx.remote.$on('llm/adapters-updated',()=>{void register().catch(()=>{});void refresh().catch(()=>{});});
  const changes=ctx.remote.$on('settings/document-updated',()=>{void refresh().catch(()=>{});});
  ctx.effect(()=>()=>{disposed=true;off();changes();listeners.clear();style.remove();});
 }};
}});
