import { Worker } from 'node:worker_threads';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

// Phrases Whisper drifts to on silence or noise: never treat them as a command.
const HALLUCINATIONS = /^(thank you\.?|thanks for watching!?|you|\.|bye\.?|\[.*\]|\(.*\)|♪.*)$/i;

export class Asr extends EventEmitter {
  constructor(cacheDir) {
    super();
    this.cacheDir = cacheDir;
    this.seq = 0;
    this.waiting = new Map();
    this.ready = false;
    this.#spawn();
  }

  #spawn() {
    this.worker = new Worker(path.join(here, 'asr-worker.js'), { workerData: { cacheDir: this.cacheDir } });
    this.worker.on('message', (m) => {
      if (m.type === 'result') {
        const w = this.waiting.get(m.id);
        this.waiting.delete(m.id);
        w?.(m);
      } else if (m.type === 'ready') {
        this.ready = true;
        this.emit('ready');
      } else if (m.type === 'progress') this.emit('progress', m);
      else if (m.type === 'error') this.emit('error', new Error(m.error));
    });
    this.worker.on('error', (e) => this.emit('error', e));
    // Recover from a crash: answer what was waiting, start a new worker.
    this.worker.on('exit', (code) => {
      for (const w of this.waiting.values()) w({ text: '', error: `speech worker exited (${code})` });
      this.waiting.clear();
      if (!this.closing) setTimeout(() => this.#spawn(), 1000);
    });
  }

  warm() {
    this.worker.postMessage({ type: 'warm' });
  }

  // pcm: Float32Array, 16 kHz mono. kind: 'wake' (tiny, fast) | 'full' (base)
  transcribe(pcm, kind = 'full') {
    pcm = louder(pcm);
    const id = ++this.seq;
    return new Promise((resolve) => {
      this.waiting.set(id, (m) => resolve({ text: HALLUCINATIONS.test(m.text || '') ? '' : m.text || '', ms: m.ms, error: m.error }));
      this.worker.postMessage({ type: 'transcribe', id, pcm, kind });
    });
  }

  close() {
    this.closing = true;
    return this.worker.terminate();
  }
}

// Quiet speech is brought up to a normal level before Whisper hears it (a soft "Friday" from
// across the room otherwise reads as noise). Loud clips are left as they are.
export function louder(pcm, target = 0.08, maxGain = 12) {
  let sum = 0;
  let peak = 0;
  for (let i = 0; i < pcm.length; i++) {
    sum += pcm[i] * pcm[i];
    const a = Math.abs(pcm[i]);
    if (a > peak) peak = a;
  }
  const rms = Math.sqrt(sum / Math.max(1, pcm.length));
  if (!rms || rms >= target) return pcm;
  const gain = Math.min(maxGain, target / rms, 0.95 / Math.max(peak, 1e-6));
  if (gain <= 1.05) return pcm;
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] * gain;
  return out;
}

// --- wake word --------------------------------------------------------------------
export function normalize(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9' ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function lev(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

// Words that may come before the wake word: "hey Friday", "okay so Friday". Anything else
// ("on Friday we shipped it") is a sentence about Friday, not a call.
const LEAD_INS = new Set(['hey', 'hi', 'hello', 'ok', 'okay', 'yo', 'so', 'um', 'uh', 'umm', 'oh', 'and', 'alright', 'right', 'well', 'please', 'excuse', 'me', 'hm', 'hmm', 'ah']);

// Returns { woke, remainder }: the words spoken after the wake word, if any.
export function detectWake(text, wakeWord = 'friday') {
  const w = normalize(wakeWord).replace(/ /g, '');
  const words = normalize(text).split(' ').filter(Boolean);
  // One letter off ("Fryday", "Fraday"), not two: tiny writes "Freddie" as "Freddy", two letters
  // from "Friday", and at two it woke on "Freddy is joining later" (measured, 4 of 96 traps).
  const tol = 1;
  for (let i = 0; i < words.length; i++) {
    const one = words[i].replace(/'s$|s$/, '');
    const two = i + 1 < words.length ? words[i] + words[i + 1] : '';
    let used = 0;
    if (lev(one, w) <= tol && one[0] === w[0]) used = 1;
    else if (two && lev(two, w) <= tol && two[0] === w[0]) used = 2;
    if (used) {
      // Only at the start, after lead-ins at most: "Friday, ...", "hey Friday ...", not "on Friday we deployed".
      if (!words.slice(0, i).every((x) => LEAD_INS.has(x))) return { woke: false, remainder: '' };
      return { woke: true, remainder: words.slice(i + used).join(' ') };
    }
  }
  return { woke: false, remainder: '' };
}
