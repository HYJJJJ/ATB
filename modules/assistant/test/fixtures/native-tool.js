export const name='atb-test-native-tool';
export const inject=['tools'];
export function apply(ctx){ctx.tools.register({name:'fixture_add',description:'Add two numbers in a native plugin',parameters:{type:'object',properties:{a:{type:'number'},b:{type:'number'}},required:['a','b']},output:{schema:{},render:(_args,value)=>[{type:'text',text:String(value)}]},execute:async({a,b})=>a+b});}
