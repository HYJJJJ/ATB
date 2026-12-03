// Reproducible, version-checked client adaptation. Upstream audio, UI and files
// stay intact; only completion observability is added to its existing player.
import {readFile,writeFile,rename} from 'node:fs/promises';
import path from 'node:path';

export function patchMusicClient(source){
 const replace=(anchor,replacement)=>{
  if(source.split(anchor).length!==2)throw Error('Unsupported music player seam');
  source=source.replace(anchor,replacement);
 };
 replace('var errorListeners = []',`var errorListeners = []
      var atbEndedListeners = [], atbRun = 0, atbEndedRuns = [], atbOutgoing = null
      function atbNotifyEnded(track, run, reason) {
        if (!leader || !track || atbEndedRuns.indexOf(run) >= 0) return
        atbEndedRuns.push(run); if (atbEndedRuns.length > 32) atbEndedRuns.shift()
        var value = { id: tabId + ':' + run, track: {id: track.onlineId || track.path, title: track.title || '', artist: track.artist || '', provider: track.onlineProvider || 'local'}, reason: reason }
        atbEndedListeners.slice().forEach(function(fn) { try { fn(value) } catch {} })
      }`);
 replace('function resetSession(item) {','function resetSession(item) {\n        atbRun += 1');
 replace('function onEnded(event) {\n        if (!isActiveEvent(event)) return',`function onEnded(event) {
        if (!isActiveEvent(event)) return
        if (audio && audio.ended) atbNotifyEnded(currentItem(), atbRun, 'natural')`);
 replace('        swapDecks()\n        var item = state.queue[nextAt]',`        atbOutgoing = {track: currentItem(), run: atbRun}
        swapDecks()
        var item = state.queue[nextAt]`);
 replace('if (!xfadeAdopted && xfadePrepared !== null) adoptIncoming(token)',`if (!xfadeAdopted && xfadePrepared !== null) adoptIncoming(token)
        if (atbOutgoing) { atbNotifyEnded(atbOutgoing.track, atbOutgoing.run, 'crossfade'); atbOutgoing = null }`);
 replace('function abortCrossfade() {',`function abortCrossfade() {
        atbOutgoing = null`);
 replace('      var api = {\n        subscribe: function (fn) {',`      var api = {
        atbActive: false,
        subscribeEnded: function(fn) { atbEndedListeners.push(fn); return function() { atbEndedListeners = atbEndedListeners.filter(function(item) { return item !== fn }) } },
        isLeader: function() { return leader },
        subscribe: function (fn) {`);
  const panelPolling=`      useEffect(function () {
        var timer = setInterval(function () {
          getJson(API + 'control/pending')
            .then(function (body) {
              ;(body.actions || []).forEach(applyControlAction)
            })
            .catch(function () {
              // The queue endpoint is optional.
            })
        }, 2000)
        return function () {
          clearInterval(timer)
        }
      }, [])`;
  replace(panelPolling,'      // ATB: control polling belongs to the plugin lifecycle, not this page.');
  replace('function apply(ctx) {',`function apply(ctx) {
      player.atbActive = true
      ctx.effect(function() { return function() { player.atbActive = false } })
      ctx.effect(function() {
        var disposed = false, busy = false, initialized = false
        function poll() {
          if (disposed || busy || !player.isLeader()) return
          busy = true
          var ready = initialized ? Promise.resolve() : Promise.all([loadLibrary(false), loadConfig(), loadProviders()])
          return ready.then(function() {
            initialized = true
            if (disposed || !player.isLeader()) return
            return getJson(API + 'control/pending').then(function(body) {
              if (!disposed && player.isLeader()) (body.actions || []).forEach(applyControlAction)
            })
          }).catch(function() {}).finally(function() { busy = false })
        }
        var timer = setInterval(poll, 2000)
        return function() { disposed = true; clearInterval(timer) }
      })`);
 return source;
}

export async function prepareMusicClient(profile){
 const directory=path.join(profile,'node_modules','dsh-music-panel'),manifest=path.join(directory,'package.json');
 let meta;try{meta=JSON.parse(await readFile(manifest,'utf8'));}catch(error){if(error.code==='ENOENT')return {installed:false,adapted:false};throw error;}
 if(meta.name!=='dsh-music-panel')return {installed:false,adapted:false};
 const original='./client.js',client=meta.exports?.['./client'];
 if(![original,'./atb-client.js'].includes(client))return {installed:true,adapted:false};
 let patched;try{patched=patchMusicClient(await readFile(path.join(directory,'client.js'),'utf8'));}catch{
  if(client==='./atb-client.js'){meta.exports['./client']=original;await writeFile(manifest,JSON.stringify(meta,null,2),{mode:0o600});}
  return {installed:true,adapted:false};
 }
 const target=path.join(directory,'atb-client.js');
 await writeFile(target+'.tmp',patched,{mode:0o600});await rename(target+'.tmp',target);
 if(client!=='./atb-client.js'){meta.exports['./client']='./atb-client.js';await writeFile(manifest,JSON.stringify(meta,null,2),{mode:0o600});}
 return {installed:true,adapted:true};
}
