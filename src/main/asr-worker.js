// Local speech-to-text: Whisper via transformers.js (onnxruntime-node), in a worker thread.
// Audio never leaves the machine. Models are fetched once into FRIDAY's data folder.
import { parentPort, workerData } from 'node:worker_threads';
import { pipeline, env } from '@huggingface/transformers';

env.cacheDir = workerData.cacheDir;
env.allowLocalModels = true;

const MODELS = {
  wake: 'Xenova/whisper-tiny.en', // short clips, only to spot the wake word
  full: 'Xenova/whisper-base.en', // commands and meeting transcript
};

const loading = {};
function load(kind) {
  loading[kind] ??= pipeline('automatic-speech-recognition', MODELS[kind], {
    dtype: 'q8',
    device: 'cpu',
    progress_callback: (p) => {
      if (p.status === 'progress' || p.status === 'done') parentPort.postMessage({ type: 'progress', kind, file: p.file, progress: p.progress ?? 100 });
    },
  }).catch((e) => {
    delete loading[kind];
    throw e;
  });
  return loading[kind];
}

parentPort.on('message', async (msg) => {
  if (msg.type === 'warm') {
    try {
      await load('wake');
      await load('full');
      parentPort.postMessage({ type: 'ready' });
    } catch (e) {
      parentPort.postMessage({ type: 'error', error: String(e?.message || e) });
    }
    return;
  }
  if (msg.type === 'transcribe') {
    const t0 = Date.now();
    try {
      const asr = await load(msg.kind);
      const out = await asr(msg.pcm, { chunk_length_s: 30, stride_length_s: 5 });
      parentPort.postMessage({ type: 'result', id: msg.id, text: (out?.text || '').trim(), ms: Date.now() - t0 });
    } catch (e) {
      parentPort.postMessage({ type: 'result', id: msg.id, text: '', error: String(e?.message || e) });
    }
  }
});
