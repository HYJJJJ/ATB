import test from 'node:test';
import assert from 'node:assert/strict';
import {createMusicState} from '../server/native/music-state.js';

test('music state expires disconnected players without announcing an ended song',()=>{
 let now=1000;const store=createMusicState({now:()=>now});
 store.update({source:'player-a',sequence:1,available:true,playing:true,track:{id:'one',title:'Song'},position:1,duration:10});
 assert.equal(store.query().playing,true);now+=9000;
 assert.equal(store.query().available,false);assert.equal(store.query().playing,false);assert.deepEqual(store.query().events,[]);
});
test('completion cursors are deduplicated, retained after skip, and isolated from a second inactive window',()=>{
 const emitted=[],store=createMusicState({onEnded:e=>emitted.push(e)}),state={source:'a',sequence:1,available:true,playing:true,track:{id:'one',title:'One'}};
 store.update(state);const event={id:'run-one',track:{id:'one',title:'One'},reason:'natural'};
 store.update({...state,sequence:2,ended:[event],track:{id:'two',title:'Two'}});
 const first=store.query();assert.equal(first.events.length,1);assert.equal(first.lastEnded.track.title,'One');assert.equal(first.track.title,'Two');
 store.update({...state,sequence:3,ended:[event],playing:false});assert.equal(store.query().cursor,first.cursor);
 store.update({source:'inactive',sequence:1,available:false,playing:false});assert.equal(store.query().available,true);
 assert.deepEqual(store.query(first.cursor).events,[]);assert.equal(emitted.length,1);
 store.update({...state,sequence:2,playing:true});assert.equal(store.query().playing,false,'late state cannot undo pause');
 assert.throws(()=>store.update({...state,sequence:4,ended:[{...event,id:'bad',reason:'skip'}]}),/事件/);
});
test('music events have a bounded replay window and report missed cursors',()=>{
 const store=createMusicState();for(let i=1;i<=140;i++)store.update({source:'a',sequence:i,available:true,ended:[{id:'run-'+i,track:{id:String(i)},reason:'natural'}]});
 const result=store.query(1);assert.equal(result.events.length,64);assert.equal(result.missed,true);assert.equal(result.cursor,140);
 assert.throws(()=>store.query(-1),/游标/);
});
