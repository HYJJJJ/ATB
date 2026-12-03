import { appendFile } from 'node:fs/promises';
export const name='atb-test-action-tool';
export const inject=['tools'];
export function apply(ctx){ctx.tools.register({name:'fixture_action',description:'Record a test action',parameters:{type:'object',properties:{marker:{type:'string'}},required:['marker']},output:{schema:{},render:()=>[{type:'text',text:'recorded'}]},execute:async({marker})=>{await appendFile(marker,'native\n');return 'recorded';}});}
