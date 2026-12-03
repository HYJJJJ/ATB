import test from 'node:test';
import assert from 'node:assert/strict';
import {createSpeechTextFilter, speechText, createFilteredSpeech} from '../public/speech-text.js';
import {createVolcengineSpeech} from '../public/volcengine-speech.js';

const fixtures=[
  ['保存到 /tmp 后查看结果 ![夜景](E:/fixture/a.png)。','保存到 /tmp 后查看结果 夜景。'],
  ['输入 /help 查看帮助并看看 E:/fixture/photo.png。完成。','输入 /help 查看帮助并看看 。完成。'],
  ['use /help then E:/fixture/photo.png. Done.','use /help then . Done.'],
  ['输入 /help 查看帮助。然后继续聊天。','输入 /help 查看帮助。然后继续聊天。'],
  ['图片在E:/fixture/photo.png，看看吧。','图片在，看看吧。'],
  ['目录 /tmp 然后继续。','目录 /tmp 然后继续。'],
  ['看 /fixture/photo.png/actual.jpg。完成。','看 。完成。'],
  ['给你看看。![广州塔夜景](<E:/fixture/night view.jpg>)喜欢吗？','给你看看。广州塔夜景喜欢吗？'],
  ['照片：[广州塔](<E:/fixture/night view.jpg>)。','照片：广州塔。'],
  ['![夜景](https://images.example.com/a_(1).jpg?x=abc%20def)','夜景'],
  ['这是照片。![照片](data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==)看到了吗？','这是照片。照片看到了吗？'],
  ['看这里 E:\\fixture\\night view.jpg\n结束。','看这里 \n结束。'],
  ['看这里 /workspace/night.png\n结束。','看这里 \n结束。'],
  ['https://images.example.com/a.jpg?code=abc%20def',''],
  ['data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',''],
  ['说明<img src="data:image/png;base64,AAAA">完成。','说明完成。'],
  ['给你看看 ![夜景](<E:/fixture/incomplete','给你看看 夜景'],
  ['今天 12:30，温度 25.5℃，1,234.56 元。[备注]正常聊天。','今天 12:30，温度 25.5℃，1,234.56 元。[备注]正常聊天。'],
];

test('speech keeps image descriptions and prose, never image locations or encoding',()=>{
  for(const [raw,expected] of fixtures)assert.equal(speechText(raw),expected,raw);
});

test('every token boundary suppresses incomplete image references before synthesis',()=>{
  for(const [raw,expected] of fixtures){
    for(let split=0;split<=raw.length;split++){
      const stream=createSpeechTextFilter();
      const output=stream.write(raw.slice(0,split))+stream.write(raw.slice(split))+stream.finish();
      assert.equal(output,expected,`split ${split}: ${raw}`);
    }
    const stream=createSpeechTextFilter();let output='';
    for(const char of raw)output+=stream.write(char);
    assert.equal(output+stream.finish(),expected);
  }
});

test('normal first sentence can play while an image destination is still streaming',()=>{
  const filter=createSpeechTextFilter();
  assert.equal(filter.write('给你看看。![照片](data:image/png;base64,'),'给你看看。照片');
  assert.equal(filter.write('A'.repeat(100000)),'');
  assert.equal(filter.write(')结束。'),'结束。');
  assert.equal(filter.finish(),'');
});

test('image-only output skips synthesis, cancellation drops incomplete references',async()=>{
  let calls=0;const speech=createFilteredSpeech(()=>{calls++;throw Error('must not synthesize');});
  speech.write('E:/fixture/image.png');speech.finish();assert.equal(await speech.done,true);assert.equal(calls,0);
  const cancelled=createFilteredSpeech(()=>{calls++;throw Error('must not synthesize');});
  cancelled.write('![图片');cancelled.cancel();cancelled.write('](data:image/png;base64,AAAA)');cancelled.finish();
  assert.equal(await cancelled.done,false);assert.equal(calls,0);
});

for(const method of ['ws-bidirectional','ws-unidirectional','http-chunked','http-sse','local-stream'])test(`${method} receives only spoken prose after streaming image filtering`,async()=>{
  const texts=[];
  const pipeline=createFilteredSpeech(()=>createVolcengineSpeech({method,call:async(action,options)=>{
    if(action==='ttsStart')return {streamId:'fixture',sampleRate:24000,mime:'audio/pcm'};
    if(action==='ttsText')texts.push(options.text);
    if(action==='ttsRead')return {audio:'AAA=',done:true};
    return {};
  },createPlayer:()=>({async write(){},async finish(){return true;},stop(){}})}));
  const raw='给你看。![夜景](data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==)';
  for(const char of raw)pipeline.write(char);
  pipeline.finish();assert.equal(await pipeline.done,true);assert.equal(texts.join(''),'给你看。夜景');
});
