// FRIDAY's neural voice: Kokoro-82M (kokoro-js on onnxruntime), on this Mac, in a worker
// thread so rendering never blocks the main process. Text in, WAV out; nothing leaves the machine.
import { parentPort, workerData } from 'node:worker_threads';
import { env } from '@huggingface/transformers';
import { KokoroTTS } from 'kokoro-js';

env.cacheDir = workerData.cacheDir;
const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';

// 16-bit mono PCM WAV (transformers.js 4 no longer offers toWav()).
function wav(samples, rate) {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + samples.length * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2);
  return b;
}

let tts = null;
const loading = KokoroTTS.from_pretrained(MODEL, {
  dtype: 'q8',
  device: 'cpu',
  progress_callback: (p) => {
    if (p.status === 'progress') parentPort.postMessage({ type: 'progress', file: p.file, progress: p.progress });
  },
})
  .then((t) => {
    tts = t;
    parentPort.postMessage({ type: 'ready', voices: Object.entries(t.voices).map(([id, v]) => ({ id, ...v })) });
  })
  .catch((e) => parentPort.postMessage({ type: 'failed', error: String(e?.message || e) }));

parentPort.on('message', async (m) => {
  if (m.type !== 'render') return;
  try {
    await loading;
    if (!tts) throw new Error('neural voice not loaded');
    const a = await tts.generate(m.text, { voice: m.voice, speed: m.speed });
    const buf = wav(a.audio, a.sampling_rate);
    parentPort.postMessage({ type: 'audio', id: m.id, wav: buf }, [buf.buffer]);
  } catch (e) {
    parentPort.postMessage({ type: 'audio', id: m.id, error: String(e?.message || e) });
  }
});
