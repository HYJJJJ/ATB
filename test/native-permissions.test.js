import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { nativeAudioPermission } = createRequire(import.meta.url)('../desktop/native-permissions.cjs');
test('native camera talkback permits only audio from the current DSH runtime in the trusted shell', () => {
  const shell='https://127.0.0.1:8443/modules/assistant/native.html';
  const args={owner:{getURL:()=>shell},shell,nativeOrigins:new Set(['https://127.0.0.1:19444']),requestingUrl:'https://127.0.0.1:19444/',permission:'media',mediaTypes:['audio']};
  assert.equal(nativeAudioPermission(args),true);
  for(const change of [{requestingUrl:'https://example.com/'},{requestingUrl:'https://127.0.0.1:19445/'},{mediaTypes:['video']},{mediaTypes:['audio','video']},{mediaTypes:[]},{permission:'fullscreen'},{owner:{getURL:()=>shell+'/other'}},{owner:null}])assert.equal(nativeAudioPermission({...args,...change}),false);
  assert.equal(nativeAudioPermission({...args,owner:{getURL:()=>shell+'?open=freecamera'}}),true);
  assert.equal(nativeAudioPermission({...args,mediaTypes:undefined,mediaType:'audio'}),true);
  args.nativeOrigins.clear();assert.equal(nativeAudioPermission(args),false);
});
