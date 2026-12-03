// A deterministic user answerer for isolated manager approval tests.
export const name='fixture-market-approval';
export function apply(ctx){
  ctx.on('approval/request',()=>Promise.resolve('rejected'),{prepend:true});
}
