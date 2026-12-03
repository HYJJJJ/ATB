import { createAssistantMessage,createSystemMessage,createToolResultMessage } from '@deepseek-ai/dsh-llm';

// Internal bounded one-shot history. It is never appended to the public session.
export function auxiliaryMessages(rows,selection){
  return rows.map(row=>{
    const content=typeof row.content==='string'?[{type:'text',text:row.content}]:[];
    if(row.role==='system')return createSystemMessage(row.content||'');
    if(row.role==='assistant')return createAssistantMessage({content:[...content,...(row.tool_calls||[]).map(call=>({type:'tool-call',id:call.id,name:call.function.name,arguments:call.function.arguments}))],source:selection});
    if(row.role==='tool')return createToolResultMessage({callId:row.tool_call_id,content,isError:false});
    return {role:'user',content};
  });
}
