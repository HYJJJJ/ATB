import { randomUUID } from 'node:crypto';

export const actionInstructions = '用户让你实际操作、查询或运行命令时，在首个工具调用之前，先用一句简短自然的话回应并说明要做什么，例如“好，我现在去查一下天气。”然后再执行，完成后说明实际结果。不要默默调用工具，也不要把内部推理、命令、路径或工具参数念给用户；同一轮后续工具不重复打招呼。普通闲聊、结束对话无需行动说明。';

// A streamed frame is not proof of playback. Only the current account's
// one-shot receipt releases the pending tool; cancellation always fails closed.
export class ActionAcknowledgements {
  pending = new Map();
  async wait(owner, { signal, announce, timeoutMs = 30000 }) {
    signal.throwIfAborted();
    const token = randomUUID(); let resolve, reject, timer;
    const played = new Promise((yes, no) => { resolve = yes; reject = no; });
    played.catch(() => {});
    const abort = () => reject(signal.reason);
    this.pending.set(token, { owner, resolve });
    signal.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => reject(Error('行动回应未能播放完成，操作已停止，请重试。')), timeoutMs);
    try {
      await Promise.all([announce({ token }), played]); signal.throwIfAborted();
    } finally {
      clearTimeout(timer); signal.removeEventListener('abort', abort); this.pending.delete(token);
    }
  }
  acknowledge(owner, token) {
    const pending = this.pending.get(token);
    if (!pending || pending.owner !== owner) return false;
    this.pending.delete(token); pending.resolve(); return true;
  }
}

export function actionFallback(name) {
  if(name==='monitor_input')return '好，我现在切换屏幕输入源。';
  if(name==='monitor_status')return '好，我现在查看屏幕输入源。';
  if (/music|play|audio/i.test(name)) return '好，我现在去处理音乐。';
  if (/search|weather|news|browse|fetch/i.test(name)) return '好，我现在去查询一下。';
  if (/terminal|shell|command|exec/i.test(name)) return '好，我现在去运行命令。';
  if (/file|read|write|edit|patch/i.test(name)) return '好，我现在去处理文件。';
  return '好，我现在就去处理。';
}
