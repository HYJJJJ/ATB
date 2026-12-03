import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,symlink} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {replyMedia} from '../public/companion-policy.js';

test('pet media recognizes local image references and angle-wrapped remote images',()=>{
  for(const text of ['![照片](<E:/fixture/night view.jpg>)','[照片](<E:/fixture/night view.jpg>)','E:/fixture/night view.jpg']){
    assert.deepEqual(replyMedia(text,{localImages:true}).images,[{url:'E:/fixture/night view.jpg',alt:'照片'}]);
    assert.equal(replyMedia(text,{localImages:true}).text,'');
  }
  assert.equal(replyMedia('![图片](<https://images.example.com/a.jpg>)',{localImages:true}).images.length,1);
  for(const text of ['https://images.example.com/a.jpg?size=large','[照片](https://images.example.com/a.jpg?size=large)']){
    assert.equal(replyMedia(text,{localImages:true}).images.length,1);
    assert.equal(replyMedia(text,{localImages:true}).text,'');
  }
  assert.equal(replyMedia('![图片](file:///private.jpg)',{localImages:true}).images.length,0);
  assert.equal(replyMedia('E:/fixture/photo.png/actual.jpg',{localImages:true}).images[0].url,'E:/fixture/photo.png/actual.jpg');
  assert.equal(replyMedia('![图片](<E:/fixture/a.jpg>)').images.length,0,'legacy web bubbles do not gain local file access');
});

test('pet local raster reads are bounded to account workspace and reject directory links and invalid images',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'atb-pet-image-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const workspace=path.join(root,'workspace'),outside=path.join(root,'private');await mkdir(workspace);await mkdir(outside);
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j8V8AAAAASUVORK5CYII=','base64');
  await writeFile(path.join(workspace,'fixture image.png'),png);await writeFile(path.join(outside,'private.png'),png);
  await symlink(outside,path.join(workspace,'escape'),process.platform==='win32'?'junction':'dir');
  await writeFile(path.join(workspace,'invalid.jpg'),'not an image');
  const {readPetLocalImage}=await import('../server/native/pet-image.js');const signal=new AbortController().signal;
  const result=await readPetLocalImage('fixture image.png',workspace,signal);assert.equal(result.mime,'image/png');assert.deepEqual(result.bytes,png);
  for(const file of ['../private/private.png',path.join(outside,'private.png'),'escape/private.png','invalid.jpg'])await assert.rejects(readPetLocalImage(file,workspace,signal));
  await writeFile(path.join(workspace,'large.png'),Buffer.concat([png,Buffer.alloc(2*1024*1024)]));
  await assert.rejects(readPetLocalImage('large.png',workspace,signal),/2MB/);
});
