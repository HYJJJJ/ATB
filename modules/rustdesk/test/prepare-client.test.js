import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
const require=createRequire(import.meta.url),load=()=>require('../desktop/prepare-client.cjs');
const content=Buffer.from('test-only ATB client bytes');
const release={url:'https://github.com/HYJJJJ/ATB/releases/download/test/client.exe',tag:'test',asset:'client.exe',sha256:createHash('sha256').update(content).digest('hex')};
async function fixture(t){const root=await mkdtemp(path.join(tmpdir(),'atb client '));t.after(()=>rm(root,{recursive:true,force:true}));return {root,destination:path.join(root,'ATB-RustDesk.exe')};}

test('source client preparation downloads pinned bytes atomically and reuses verified cache',async t=>{
 const {destination,root}=await fixture(t);let requests=0;
 const bundledRelease={...release,sha256:createHash('sha256').update('local bundled build').digest('hex'),downloadSha256:release.sha256};
 const fetch=async(url,options)=>{requests++;assert.equal(url,release.url);assert.ok(options.signal);return new Response(content);};
 await load().ensureClient(destination,{fetch,release:bundledRelease});assert.deepEqual(await readFile(destination),content);
 await load().ensureClient(destination,{fetch,release:bundledRelease});assert.equal(requests,1);assert.deepEqual(await readdir(root),['ATB-RustDesk.exe']);
});
test('release website failure falls back to the same pinned GitHub API asset',async t=>{
 const {destination}=await fixture(t),urls=[];
 const fetch=async(url,options)=>{urls.push(url);if(url===release.url)throw Error('fetch failed');if(url.includes('/tags/'))return Response.json({assets:[{name:release.asset,url:'https://api.github.com/repos/HYJJJJ/ATB/releases/assets/123'}]});assert.equal(options.headers.Accept,'application/octet-stream');return new Response(content);};
 await load().ensureClient(destination,{fetch,release});assert.equal(urls.length,3);assert.deepEqual(await readFile(destination),content);
});
test('wrong hashes never become executable cache files, and next request can retry',async t=>{
 const {destination,root}=await fixture(t);
 await assert.rejects(load().ensureClient(destination,{release,fetch:async url=>url.includes('/tags/')?Response.json({assets:[{name:release.asset,url:'https://api.github.com/repos/HYJJJJ/ATB/releases/assets/123'}]}):new Response('bad bytes')}),/校验|checksum/i);
 assert.deepEqual(await readdir(root),[]);
 await load().ensureClient(destination,{release,fetch:async()=>new Response(content)});assert.deepEqual(await readFile(destination),content);
});
test('tampered existing client is rejected without replacing or executing it',async t=>{
 const {destination}=await fixture(t);await writeFile(destination,'tampered');let requests=0;
 await assert.rejects(load().ensureClient(destination,{release,fetch:async()=>{requests++;return new Response(content);}}),/校验|checksum/i);assert.equal(requests,0);assert.equal(await readFile(destination,'utf8'),'tampered');
});
test('module closure cancels preparation and no partial client is kept',async t=>{
 const {destination,root}=await fixture(t),controller=new AbortController();controller.abort();
 await assert.rejects(load().ensureClient(destination,{release,signal:controller.signal,fetch:async()=>{throw Error('must not download');}}));assert.deepEqual(await readdir(root),[]);
});
