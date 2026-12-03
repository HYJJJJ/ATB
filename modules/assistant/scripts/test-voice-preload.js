import assert from 'node:assert/strict';
import { mkdir, mkdtemp, symlink, unlink, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { VoiceRuntime } from '../server/voice-runtime.js';

// Use installed weights read-only, isolated settings and no microphone or paid API.
const root = path.resolve(import.meta.dirname, '../../..');
const sourceRoot = process.env.ATB_TEST_VOICE_SOURCE ? path.resolve(process.env.ATB_TEST_VOICE_SOURCE) : root;
const evidence = path.join(root, 'test-results/companion-preload');
await mkdir(evidence, { recursive: true });
const directory = await mkdtemp(path.join(evidence, 'runtime-')), dataDir = path.join(directory, 'assistant');
await mkdir(dataDir);
const links = [], reports = [];
const runtime = new VoiceRuntime({ dataDir });
function recognitionPcm(wav) {
  let rate, channels, format, bits, audio;
  for (let offset = 12; offset + 8 <= wav.length;) {
    const name = wav.toString('ascii', offset, offset + 4), size = wav.readUInt32LE(offset + 4), start = offset + 8;
    if (name === 'fmt ') { format = wav.readUInt16LE(start); channels = wav.readUInt16LE(start + 2); rate = wav.readUInt32LE(start + 4); bits = wav.readUInt16LE(start + 14); }
    if (name === 'data') audio = wav.subarray(start, start + size);
    offset = start + size + size % 2;
  }
  assert.equal(format, 1); assert.equal(channels, 1); assert.equal(bits, 16); assert.ok(audio?.length); assert.ok(rate > 0);
  const count = Math.floor(audio.length / 2 * 16000 / rate), result = Buffer.alloc(count * 2);
  for (let i = 0; i < count; i++) {
    const position = i * rate / 16000, first = Math.floor(position), next = Math.min(first + 1, audio.length / 2 - 1), fraction = position - first;
    result.writeInt16LE(Math.round(audio.readInt16LE(first * 2) * (1 - fraction) + audio.readInt16LE(next * 2) * fraction), i * 2);
  }
  return result.toString('base64');
}
try {
  for (const name of ['voice-runtime', 'tts-runtime', 'qwen-tts-runtime', 'models']) {
    const link = path.join(dataDir, name);
    await symlink(path.join(sourceRoot, 'data/assistant', name), link, process.platform === 'win32' ? 'junction' : 'dir');
    links.push(link);
  }
  for (const provider of ['chattts', 'qwen3tts']) {
    await runtime.configure({ enabled: true, provider });
    const start = performance.now(), prepared = await runtime.prepare('widget');
    const preloadMs = Math.round(performance.now() - start);
    assert.equal(prepared.prepared, true); assert.equal(prepared.status, 'idle'); assert.equal(prepared.recognitionLoaded, true);
    const next = performance.now(), opened = await runtime.open('widget');
    const clickOpenMs = Math.round(performance.now() - next);
    assert.equal(opened.reused, true); assert.equal(opened.pid, prepared.pid);
    const heartbeat = setInterval(() => runtime.heartbeat('widget', opened), 3000);
    try {
      assert.equal((await runtime.transcribe('widget', { leaseId: opened.leaseId, pcm: Buffer.alloc(16000).toString('base64') })).text, '');
      const result = await runtime.speak('widget', { leaseId: opened.leaseId, text: '语音模型准备好了。' });
      const audio = Buffer.from(result.audio, 'base64');
      assert.equal(result.mime, 'audio/wav'); assert.equal(audio.toString('ascii', 0, 4), 'RIFF');
      assert.ok(audio.length > 1000);
      const recognized = await runtime.transcribe('widget', { leaseId: opened.leaseId, pcm: recognitionPcm(audio) });
      assert.match(recognized.text, /语音.*准备好/);
      console.log(JSON.stringify({ provider, generatedSpeechRecognition: recognized.text }));
      await runtime.close('widget', opened.leaseId, { keepWarm: true });
      assert.equal(runtime.state.pid, prepared.pid); assert.equal(runtime.state.recognitionLoaded, true);
    } finally { clearInterval(heartbeat); }
    await runtime.close('widget'); assert.equal(runtime.state.pid, null);
    reports.push({ provider, preloadMs, clickOpenMs, reused:true, recognition:true, synthesis:true, released:true });
    console.log(JSON.stringify(reports.at(-1)));
  }
  await writeFile(path.join(evidence, 'real-models.json'), JSON.stringify(reports, null, 2));
  console.log('VOICE_PRELOAD_REAL_PASS');
} finally {
  await runtime.dispose();
  for (const link of links) await unlink(link);
  await rm(directory, { recursive:true, force:true, maxRetries:8, retryDelay:200 });
}
