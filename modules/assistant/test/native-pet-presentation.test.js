import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium} from 'playwright';

const helper=path.resolve('native-preview/native-packages/node_modules/dsh-pet/runtime/atb-electron-helper');
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jNn8AAAAASUVORK5CYII=';
const fixture=`
window.makePet=()=>{
  const pet=Object.create(PetSprite.prototype);
  Object.assign(pet,{pet:{id:'main'},size:240,height:135,winH:150,halfW:120,halfH:67.5,bottomPad:15,margin:{l:120,r:120,t:140,b:120},winOffset:{x:120,y:140},pos:{x:180,y:410},hitRect:{x:70,y:20,w:100,h:110},workOn:false,todoOpen:false,bubbleOn:false,envOn:false,whisperOn:true,whisperHold:S.BUBBLE_HOLD_IDLE,whisperTimer:null,whisperText:'',whisperView:[],bubbleSlot:'none',syncInputBusy(){},reportWindow(){},markPoseDirty(){}});
  pet.el=document.createElement('div');pet.el.className='pet';pet.el.style.cssText='position:absolute;width:240px;height:150px;left:180px;top:410px;--pet-size:240px;--dsh-pet-font-bubble:24px';
  pet.bubble=document.createElement('div');pet.bubble.className='pet-bubble';pet.el.append(pet.bubble);document.querySelector('#root').append(pet.el);
  window.pet=pet;return pet;
};
window.present=text=>{const p=window.pet||window.makePet();p.whisperText=text;p.whisperView=S.whisperBubbleView({ok:true,text});p.renderBubble();};
`;

test('listening has a persistent visible badge, survives interruption and clears on stop',{timeout:30000},async t=>{
  const {page}=await setup(t);await page.clock.install();await page.clock.pauseAt(new Date(Date.now()+1000));
  await page.evaluate(()=>{makePet().applyAtbVoiceState({phase:'listening',hold:false});});
  const status=page.locator('.atb-pet-voice-status');
  assert.equal(await status.isVisible(),true);assert.match(await status.innerText(),/我在听/);
  await page.clock.fastForward(65000);assert.equal(await status.isVisible(),true,'listening remains visible for the entire capture');
  await page.evaluate(()=>pet.applyAtbVoiceState({phase:'thinking',hold:true}));assert.match(await status.innerText(),/思考/);
  await page.evaluate(()=>pet.applyAtbVoiceState({phase:'speaking',hold:true}));assert.match(await status.innerText(),/说话/);
  await page.evaluate(()=>pet.applyAtbVoiceState({phase:'listening',hold:false}));assert.match(await status.innerText(),/我在听/);
  await page.evaluate(()=>pet.applyAtbVoiceState({phase:'off',hold:false}));assert.equal(await status.isVisible(),false);
});

test('a small pet reserves transparent window space for its full status label without moving its body',{timeout:30000},async t=>{
  const {page}=await setup(t);
  await page.evaluate(()=>{const p=makePet();p.size=100;p.height=56.25;p.winH=65;p.halfW=50;p.halfH=28;p.margin={l:50,r:50,t:60,b:50};p.el.style.width='100px';p.el.style.height='65px';p.hitRect={x:S.HIT_BOX.x0/640*100,y:10+S.HIT_BOX.y0/360*56.25,w:(S.HIT_BOX.x1-S.HIT_BOX.x0)/640*100,h:(S.HIT_BOX.y1-S.HIT_BOX.y0)/360*56.25};p.whisperOn=false;p.whisperView=null;p.applyAtbVoiceState({phase:'synthesizing',hold:true});});
  const metrics=await page.evaluate(()=>({left:parseFloat(pet.atbVoiceStatus.style.left),right:parseFloat(pet.atbVoiceStatus.style.left)+pet.atbVoiceStatus.offsetWidth,margin:pet.margin,size:pet.size,pos:pet.pos}));
  assert.ok(metrics.left>=-metrics.margin.l&&metrics.right<=metrics.size+metrics.margin.r,'entire label must fit inside the helper canvas');
  assert.deepEqual(metrics.pos,{x:180,y:410},'reserving label space preserves body position');
});

test('reply stays throughout slow preparation and long playback, then fades five seconds after speech ends',{timeout:30000},async t=>{
  const {page}=await setup(t);await page.clock.install();await page.clock.pauseAt(new Date(Date.now()+1000));
  await page.evaluate(()=>{const p=makePet();p.applyAtbVoiceState({phase:'thinking',hold:true});p.showWhisper('完整回复，最后一句也要留到读完',undefined,undefined,5000,false);});
  const visible=()=>page.locator('.pet-bubble').evaluate(el=>el.classList.contains('is-on'));
  await page.clock.fastForward(65000);assert.equal(await visible(),true,'preparation must not use a fixed five-second text timeout');
  await page.evaluate(()=>{pet.applyAtbVoiceState({phase:'synthesizing',hold:true});pet.showWhisper('完整回复，最后一句也要留到读完。',undefined,undefined,5000,false);pet.applyAtbVoiceState({phase:'speaking',hold:true});});
  await page.clock.fastForward(90000);assert.equal(await visible(),true,'long playback may exceed the upstream 50-second hold');
  await page.evaluate(()=>pet.applyAtbVoiceState({phase:'listening',hold:false}));
  assert.match(await page.locator('.atb-pet-text').innerText(),/最后一句也要留到读完/,'resuming listening must not replace the reply');
  await page.clock.fastForward(4999);assert.equal(await visible(),true);
  await page.clock.fastForward(1);assert.equal(await visible(),false);
});

test('text-only replies still expire and an interrupted or failed turn releases its hold',{timeout:30000},async t=>{
  const {page}=await setup(t);await page.clock.install();await page.clock.pauseAt(new Date(Date.now()+1000));
  await page.evaluate(()=>{const p=makePet();p.applyAtbVoiceState({phase:'off',hold:false});p.showWhisper('不朗读的文字',undefined,undefined,5000,false);});
  await page.clock.fastForward(5000);assert.equal(await page.locator('.pet-bubble').evaluate(el=>el.classList.contains('is-on')),false);
  await page.evaluate(()=>{pet.applyAtbVoiceState({phase:'off',hold:true});pet.showWhisper('流式文字还没结束',undefined,undefined,5000,false);});
  await page.clock.fastForward(60000);assert.equal(await page.locator('.pet-bubble').evaluate(el=>el.classList.contains('is-on')),true);
  await page.evaluate(()=>pet.applyAtbVoiceState({phase:'off',hold:false}));
  await page.clock.fastForward(5000);assert.equal(await page.locator('.pet-bubble').evaluate(el=>el.classList.contains('is-on')),false);
  await page.evaluate(()=>{pet.applyAtbVoiceState({phase:'synthesizing',hold:true});pet.showWhisper('中断的回复',undefined,undefined,5000,false);pet.applyAtbVoiceState({phase:'off',hold:false});});
  await page.clock.fastForward(5000);assert.equal(await page.locator('.pet-bubble').evaluate(el=>el.classList.contains('is-on')),false);
});

test('desktop reply wraps long tokens, grows with content and keeps every line inside its bubble',{timeout:30000},async t=>{
  const {page}=await setup(t);await page.evaluate(()=>present('短句😊'));
  const short=await page.locator('.pet-bubble').boundingBox();
  const text='这是完整的段落，需要保留最前面的文字。\n'.repeat(14)+'https://example.com/'+'a'.repeat(300)+'\n最后一句也必须可读';
  await page.evaluate(text=>present(text),text);
  const bounds=await page.locator('.pet-bubble').boundingBox();assert.ok(bounds.height>short.height);
  const metrics=await page.locator('.pet-bubble').evaluate(el=>({width:el.clientWidth,scrollWidth:el.scrollWidth,top:el.getBoundingClientRect().top,bottom:el.getBoundingClientRect().bottom,text:el.textContent,scrollable:el.querySelector('.atb-pet-content')?.scrollHeight>el.querySelector('.atb-pet-content')?.clientHeight}));
  assert.ok(metrics.scrollWidth<=metrics.width+1,'long links must wrap instead of escaping the bubble');
  assert.ok(metrics.top>=0&&metrics.bottom<=640,'long replies must fit the visible display');
  assert.ok(metrics.text.includes('最前面的文字')&&metrics.text.includes('最后一句也必须可读'),'all reply text stays available');
  assert.ok(metrics.scrollable,'screen-sized replies retain access to all text');
});

test('desktop reply renders safe images and emoji, supports zoom, and keeps model HTML inert',{timeout:30000},async t=>{
  const {page,images}=await setup(t);
  await page.evaluate(()=>present('你好😊 ![表情](https://images.example.com/happy.gif)\n<script>window.unsafe=true</script>'));
  await page.waitForFunction(()=>document.querySelector('.atb-pet-media img')?.naturalWidth>0,null,{timeout:5000});
  assert.match(await page.locator('.atb-pet-text').textContent(),/你好😊\s*\n<script>window.unsafe=true<\/script>/);
  assert.equal(await page.evaluate(()=>window.unsafe),undefined);
  assert.equal(images.length,1);assert.equal(images[0].url,'https://images.example.com/happy.gif');
  await page.locator('.atb-pet-media button').click();assert.equal(await page.locator('.pet-bubble').evaluate(el=>el.classList.contains('atb-image-expanded')),true);
  await page.locator('.atb-pet-media button').click();assert.equal(await page.locator('.pet-bubble').evaluate(el=>el.classList.contains('atb-image-expanded')),false);
  await page.evaluate(()=>present('更新😊 ![表情](https://images.example.com/happy.gif)'));assert.equal(images.length,1,'stream updates reuse the current image');
  await page.evaluate(()=>present('![坏图](file:///secret.png) ![坏图](https://user:pass@example.com/a.png)'));
  assert.equal(await page.locator('.atb-pet-media img').count(),0,'unsafe image schemes and credentials never load');
});

test('consecutive named expressions replace the old image and clear it for a text-only reply',{timeout:30000},async t=>{
  const {page}=await setup(t);
  await page.evaluate(()=>{makePet().whisperImage='first';present('第一个表情');});
  assert.match(await page.locator('.atb-pet-media img').getAttribute('src'),/\/first\.png$/);
  await page.evaluate(()=>{pet.whisperImage='second';present('第二个表情');});
  assert.match(await page.locator('.atb-pet-media img').getAttribute('src'),/\/second\.png$/);
  await page.evaluate(()=>{pet.whisperImage='';present('现在只说话');});
  assert.equal(await page.locator('.atb-pet-media img').count(),0);
});

test('pet bubble displays local image markdown, image links and bare paths instead of their addresses',{timeout:30000},async t=>{
  const {page,images}=await setup(t);
  for(const text of ['看看这张 ![照片](<E:/fixture/photos/night view.jpg>)','[照片](<E:/fixture/photos/night view.jpg>)','E:\\fixture\\photos\\night.jpg']){
    await page.evaluate(text=>present(text),text);
    await page.waitForFunction(()=>document.querySelector('.atb-pet-media img')?.naturalWidth>0,null,{timeout:3000});
    assert.doesNotMatch(await page.locator('.atb-pet-text').innerText(),/E:|night/);
    await page.locator('.atb-pet-media button').click();
    assert.equal(await page.locator('.pet-bubble').evaluate(el=>el.classList.contains('atb-image-expanded')),true);
    await page.locator('.atb-pet-media button').click();
    assert.equal(await page.locator('.pet-bubble').evaluate(el=>el.classList.contains('atb-image-expanded')),false);
  }
  assert.equal(images.length,2,'the same local image is cached across markdown formats');
});

test('a later reply rereads an overwritten local image at the same path',{timeout:30000},async t=>{
  const {page,images}=await setup(t);
  const show=()=>page.evaluate(()=>{const p=window.pet||makePet();p.showWhisper('![照片](<E:/fixture/latest.png>)',undefined,undefined,30000,false);});
  await show();await page.waitForFunction(()=>document.querySelector('.atb-pet-media img')?.naturalWidth>0);
  await page.evaluate(()=>pet.showWhisper('完成',undefined,undefined,30000,false));
  await show();await page.waitForFunction(()=>document.querySelector('.atb-pet-media img')?.naturalWidth>0);
  assert.equal(images.length,2,'new replies must read fresh local bytes');
  await show();await page.waitForFunction(()=>document.querySelector('.atb-pet-media img')?.naturalWidth>0);
  assert.equal(images.length,3,'even identical later replies may refer to an overwritten file');
});

test('a named expression loading near the bottom refits the bubble and supports image zoom',{timeout:30000},async t=>{
  const {page}=await setup(t);let release;
  const pending=new Promise(resolve=>{release=resolve;});
  const data=await page.evaluate(()=>{const canvas=document.createElement('canvas');canvas.width=300;canvas.height=300;const ctx=canvas.getContext('2d');ctx.fillStyle='#358ce4';ctx.fillRect(0,0,300,300);return canvas.toDataURL().split(',')[1];});
  await page.route('**/pic/memes/slow.png',async route=>{await pending;await route.fulfill({contentType:'image/png',body:Buffer.from(data,'base64')});});
  t.after(()=>release());
  await page.evaluate(()=>{const p=makePet();p.pos.y=596;p.whisperImage='slow';present('表情加载');});
  release();await page.waitForFunction(()=>document.querySelector('.atb-pet-media img')?.naturalWidth===300,null,{timeout:5000});
  const box=await page.evaluate(()=>({top:pet.pos.y+parseFloat(pet.bubble.style.top),height:pet.bubble.getBoundingClientRect().height}));
  assert.ok(box.top>=0&&box.top+box.height<=640,'asynchronous named images must remain inside the display');
  await page.locator('.atb-pet-media button').click();
  assert.equal(await page.locator('.pet-bubble').evaluate(el=>el.classList.contains('atb-image-expanded')),true);
});

async function setup(t){
  const images=[];
  const server=http.createServer(async(req,res)=>{
    const pathname=new URL(req.url,'http://local').pathname;
    if(pathname==='/fixture.js'){res.setHeader('Content-Type','text/javascript');res.end(fixture);return;}
    if(pathname.endsWith('/atb/image')){let raw='';for await(const part of req)raw+=part;images.push(JSON.parse(raw));res.setHeader('Content-Type','application/json');res.end(JSON.stringify({dataUrl:'data:image/png;base64,'+png}));return;}
    try{const file=path.resolve(helper,'.'+pathname);if(!file.startsWith(helper+path.sep))throw Error();let source=await readFile(file);if(pathname.endsWith('index.html'))source=Buffer.from(source.toString().replace('<script src="./renderer.js"></script>','<script src="/fixture.js"></script>'));res.setHeader('Content-Type',pathname.endsWith('.html')?'text/html':pathname.endsWith('.css')?'text/css':'text/javascript');res.end(source);}catch{res.writeHead(404).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const browser=await chromium.launch();
  t.after(async()=>{await browser.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  const page=await browser.newPage({viewport:{width:800,height:640}}),origin='http://127.0.0.1:'+server.address().port;
  await page.goto(origin+'/index.html?workAreaW=800&workAreaH=640&configUrl='+encodeURIComponent(origin+'/dsh-pet-7340/config'));
  return {page,images};
}
