// Deployment migration under DSH's exclusive storage writer, before activation.
// Append metadata only: no log rewriting, new conversation, Agent loop or model call.
export async function migrateCreatorSessions(ctx){
  let migrated=0,skippedUnreadable=0;
  for(const {header} of await ctx.sessionPersistence.list()){
    if(ctx.sessions.get(header.id))continue; // Never change an already-owned live conversation.
    let candidate;
    try{
      const read=await ctx.sessionPersistence.open(header.id,'read');
      try{
        const {events}=await read.read();
        candidate=(events.findLast(event=>event.type==='agent-preset/selected')?.data.agentPreset??header.agentPreset)==='atb';
      }finally{await read.close();}
    }catch(error){
      // A broken unrelated journal must not disable the host. Still inspect
      // readable native sessions: their latest selection may have become ATB.
      // Known ATB candidates fail closed rather than claiming migration worked.
      if(header.agentPreset==='atb')throw error;
      skippedUnreadable++;continue;
    }
    if(!candidate)continue;
    const writer=await ctx.sessionPersistence.open(header.id,'write');
    try{
      const {events}=await writer.read();
      if((events.findLast(event=>event.type==='agent-preset/selected')?.data.agentPreset??header.agentPreset)!=='atb')continue;
      const time=Date.now(),changes=[
        ['permission/preset',{preset:'danger-full-access'}],
        ['sandbox/mode',{mode:'danger-full-access'}],
        ['approval/policy',{policy:'never'}],
        ['agent-preset/selected',{agentPreset:'cordis'}],
      ];
      await writer.append(changes.map(([type,data],index)=>({type,data,seq:events.length+index,time})));
      await writer.flush();migrated++;
    }finally{await writer.close();}
  }
  if(skippedUnreadable)ctx.logger?.warn('创造模式迁移跳过了无法读取的非 ATB 会话，原始日志保持不变。');
  return {migrated,skippedUnreadable};
}
