// This controls one voice turn only; it never changes saved microphone settings.
export const closingTool = {
  name: 'end_voice_conversation',
  description: '用户希望结束当前语音交流时调用。结合完整话语和上下文判断：例如在“还需要什么”后说“不用了、不用了”，或说下去吧、晚安、别吵、闭嘴。仅拒绝一项建议但仍提出新问题、引用或解释这些词时不要调用。调用后简短收尾，不再追问。仅当前语音回合有效。',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
};

export const closingInstructions = '当前是语音对话。每轮结合上下文和用户整句话判断是否还想继续沟通。用户在你询问还需要什么后说“不用了、不用了”，或表达事情说完了、先聊到这里、下去吧、晚安等，调用 end_voice_conversation，然后仅用一句自然简短的话收尾，如“好的，需要时再叫我。”；晚安可仅回“晚安”。“别吵”“闭嘴”等要求安静时，调用工具并仅回“好”。不追问、不继续介绍功能、不劝说用户继续聊。不要仅凭关键词关闭：用户拒绝一项建议但仍有问题或操作请求（如“不用放歌了，帮我查天气”）、引用或询问词义、明确要求继续时，继续处理需求。工具信号只停止本轮回复后的自动续听，不停止音乐、不清空记忆、不更改长期设置。';

export function closeVoiceTurn(call, state, command, selected) {
  let args;
  try { args = JSON.parse(call.arguments); } catch { return { ok: false, error: 'invalid-arguments' }; }
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length) return { ok: false, error: 'invalid-arguments' };
  if (!state || state.ended || selected !== call.sessionId || command?.source !== 'voice' || !command.requestId || call.requestId !== command.requestId || command.requestId !== state.requestId) return { ok: false, error: 'not-current-voice-turn' };
  state.endConversation = true;
  return { ok: true, message: '本轮简短回应播完后将停止续听，等待再次唤醒。不要继续追问。' };
}
