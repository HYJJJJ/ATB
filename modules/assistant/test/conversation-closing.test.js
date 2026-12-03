import test from 'node:test';
import assert from 'node:assert/strict';
import { endsVoiceConversation } from '../public/presence-state.js';
import { closeVoiceTurn } from '../server/native/conversation-closing.js';

test('whole closing requests include requests for silence and repeated farewells', () => {
  for (const text of ['别吵', '闭嘴', '闭嘴吧', '你先别吵了', '不要吵我了', '安静点', '下去吧', '晚安晚安', '好了好了，别说了']) {
    assert.equal(endsVoiceConversation(text), true, text);
  }
});

test('closing tool rejects old requests, foreign sessions, finished turns and invalid arguments', () => {
  const currentState = { requestId: 'current', ended: false };
  const currentCommand = { requestId: 'current', source: 'voice' };
  for (const requestId of ['old', undefined]) {
    assert.equal(closeVoiceTurn({ sessionId: 'session', requestId, arguments: '{}' }, currentState, currentCommand, 'session').ok, false);
    assert.equal(currentState.endConversation, undefined, 'a late tool call cannot borrow the new command identity');
  }
  for (const override of [{ requestId: 'old' }, { source: 'pet' }, { source: 'chat' }]) {
    const state = { requestId: 'current', ended: false };
    assert.equal(closeVoiceTurn({ sessionId: 'session', arguments: '{}' }, state, { requestId: 'current', source: 'voice', ...override }, 'session').ok, false);
    assert.equal(state.endConversation, undefined);
  }
  const command = { requestId: 'current', source: 'voice' };
  for (const args of ['null', '[]', '{"end":true}', 'bad json']) {
    const state = { requestId: 'current', ended: false };
    assert.equal(closeVoiceTurn({ sessionId: 'session', arguments: args }, state, command, 'session').ok, false);
    assert.equal(state.endConversation, undefined);
  }
  const state = { requestId: 'current', ended: false };
  assert.equal(closeVoiceTurn({ sessionId: 'session', arguments: '{}' }, state, command, 'other').ok, false);
  assert.equal(state.endConversation, undefined);
  state.ended = true;
  assert.equal(closeVoiceTurn({ sessionId: 'session', arguments: '{}' }, state, command, 'session').ok, false);
  assert.equal(state.endConversation, undefined);
});

test('declining a task, quoting silence and asking another question keep the conversation open', () => {
  for (const text of ['不用放歌了，帮我查天气', '不用了，不过明天天气怎么样', '闭嘴是什么意思？', '他说“别吵”', '别吵醒孩子，给我讲个故事', '不要结束对话', '不用了，不用了']) {
    assert.equal(endsVoiceConversation(text), false, text);
  }
});
