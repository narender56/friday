// Text-to-speech with the macOS voices (`say`), rendered sentence by sentence to WAV so
// FRIDAY starts talking after the first sentence. Playback happens in the orb window,
// which can route it to any output device (setSinkId) and stop it instantly.
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import { Worker } from 'node:worker_threads';

const run = promisify(execFile);

// Natural female voices, best first. Premium/Enhanced ones are downloaded in
// System Settings > Accessibility > Spoken Content > System voice > Manage voices.
const PREFERRED = ['Zoe (Premium)', 'Ava (Premium)', 'Allison (Premium)', 'Samantha (Premium)', 'Zoe (Enhanced)', 'Ava (Enhanced)', 'Allison (Enhanced)', 'Samantha (Enhanced)', 'Serena (Premium)', 'Kate (Enhanced)', 'Karen (Enhanced)', 'Samantha', 'Karen', 'Moira', 'Tessa'];

export async function listVoices() {
  try {
    const { stdout } = await run('say', ['-v', '?']);
    return stdout
      .split('\n')
      .map((l) => l.match(/^(.+?)\s{2,}([a-z]{2,3}[_-][A-Za-z0-9_-]+)\s+#/))
      .filter(Boolean)
      .map((m) => ({ name: m[1].trim(), locale: m[2] }))
      .filter((v) => v.locale.startsWith('en'));
  } catch {
    return [];
  }
}

export async function pickVoice(preferred) {
  const voices = await listVoices();
  const names = new Set(voices.map((v) => v.name));
  if (preferred && names.has(preferred)) return preferred;
  return PREFERRED.find((n) => names.has(n)) || voices[0]?.name || 'Samantha';
}

// Markdown and symbols read badly aloud.
export function speakable(text) {
  return text
    .replace(/```[\s\S]*?```/g, ' (code on screen) ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'the link on screen')
    .replace(/\b(?:work item\s+)?AB#(\d+)/gi, 'work item $1')
    .replace(/(?:\bwork item\s+)?#(\d{4,})/gi, 'work item $1')
    .replace(/^#+\s*/gm, '')
    .replace(/[*_>#|]/g, '')
    .replace(/^\s*[-•]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Splits streamed text into speakable sentences as they complete.
export class SentenceSplitter {
  constructor() {
    this.buf = '';
    this.first = true;
  }
  push(text) {
    this.buf += text;
    const out = [];
    let m;
    // The opening clause goes ahead on its own ("Yesterday was all billing work," ...) so the
    // first sound comes as soon as possible; after that, whole sentences sound more natural.
    if (this.first && (m = this.buf.match(/^([\s\S]{24,}?[,;—–])(\s+)(?=\S)/))) {
      out.push(m[1].trim());
      this.buf = this.buf.slice(m[0].length);
      this.first = false;
    }
    // a sentence end followed by space, or a paragraph break
    while ((m = this.buf.match(/^([\s\S]{12,}?[.!?:])(\s+)(?=\S)|^([\s\S]+?)\n\n/))) {
      out.push((m[1] || m[3]).trim());
      this.buf = this.buf.slice(m[0].length);
    }
    if (out.length) this.first = false;
    return out.filter(Boolean);
  }
  flush() {
    const rest = this.buf.trim();
    this.buf = '';
    this.first = true;
    return rest ? [rest] : [];
  }
}

export const DEFAULT_VOICE = 'kokoro:af_heart';
// The neural voices offered in Settings, best first (Kokoro's own grades).
export const NEURAL_VOICES = [
  { id: 'af_heart', label: 'Heart · warm, American' },
  { id: 'af_bella', label: 'Bella · bright, American' },
  { id: 'af_nicole', label: 'Nicole · soft, close' },
  { id: 'af_aoede', label: 'Aoede · American' },
  { id: 'af_kore', label: 'Kore · American' },
  { id: 'af_sarah', label: 'Sarah · American' },
  { id: 'af_nova', label: 'Nova · American' },
  { id: 'bf_emma', label: 'Emma · British' },
  { id: 'bf_isabella', label: 'Isabella · British' },
];

// Two engines: Kokoro (neural, natural; the default) and the macOS voices (`say`), which also
// stand in automatically while Kokoro loads or if it cannot run.
export class Speaker extends EventEmitter {
  constructor({ tmpBase = os.tmpdir(), modelsDir } = {}) {
    super();
    this.dir = fs.mkdtempSync(path.join(tmpBase, 'friday-tts-'));
    this.generation = 0;
    this.chain = Promise.resolve();
    this.seq = 0;
    this.voice = DEFAULT_VOICE;
    this.systemVoice = 'Samantha';
    this.rate = 190;
    this.cache = new Map(); // short phrases rendered ahead (the acknowledgements)
    this.neural = { ready: false, failed: null, waiting: new Map() };
    if (modelsDir) this.#startNeural(modelsDir);
  }

  #startNeural(modelsDir) {
    const w = new Worker(new URL('./tts-worker.js', import.meta.url), { workerData: { cacheDir: modelsDir } });
    this.neural.worker = w;
    w.on('message', (m) => {
      if (m.type === 'ready') {
        this.neural.ready = true;
        this.emit('neural-ready');
      } else if (m.type === 'failed') {
        this.neural.failed = m.error;
        this.emit('error', new Error(`neural voice unavailable, using macOS voices: ${m.error}`));
      } else if (m.type === 'progress') this.emit('progress', m);
      else if (m.type === 'audio') {
        const done = this.neural.waiting.get(m.id);
        this.neural.waiting.delete(m.id);
        done?.(m);
      }
    });
    w.on('error', (e) => {
      this.neural.failed = String(e?.message || e);
      this.emit('error', e);
    });
    w.on('exit', () => {
      for (const done of this.neural.waiting.values()) done({ error: 'voice worker stopped' });
      this.neural.waiting.clear();
      this.neural.ready = false;
    });
  }

  get engine() {
    return this.voice.startsWith('kokoro:') && this.neural.ready && !this.neural.failed ? 'kokoro' : 'system';
  }

  async prerender(phrases) {
    this.cache.clear();
    const key = () => `${this.engine}|${this.voice}|${this.rate}`;
    const k = key();
    for (const p of phrases) {
      const buf = await this.#render(speakable(p)).catch(() => null);
      if (buf && k === key()) this.cache.set(speakable(p), buf);
    }
  }

  configure({ voice, systemVoice, rate }) {
    if (voice !== undefined) this.voice = voice || DEFAULT_VOICE;
    if (systemVoice) this.systemVoice = systemVoice;
    if (rate) this.rate = rate;
    // The first render of a macOS voice loads it (about a second); do that now, not on the first answer.
    this.#renderSystem('.').catch(() => {});
  }

  #render(text) {
    return this.engine === 'kokoro' ? this.#renderNeural(text).catch(() => this.#renderSystem(text)) : this.#renderSystem(text);
  }

  #renderNeural(text) {
    const id = ++this.seq;
    const speed = Math.max(0.7, Math.min(1.4, this.rate / 190));
    return new Promise((resolve, reject) => {
      this.neural.waiting.set(id, (m) => (m.error ? reject(new Error(m.error)) : resolve(Buffer.from(m.wav))));
      this.neural.worker.postMessage({ type: 'render', id, text, voice: this.voice.slice('kokoro:'.length), speed });
    });
  }

  async #renderSystem(text) {
    const id = ++this.seq;
    const txt = path.join(this.dir, `${id}.txt`);
    const wav = path.join(this.dir, `${id}.wav`);
    fs.writeFileSync(txt, text); // via a file: no text is ever parsed as a `say` option
    const voice = this.voice.startsWith('kokoro:') ? this.systemVoice : this.voice;
    await new Promise((resolve, reject) => {
      const p = spawn('say', ['-v', voice, '-r', String(this.rate), '--file-format=WAVE', '--data-format=LEI16@22050', '-o', wav, '-f', txt]);
      p.on('error', reject);
      p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`say exited ${code}`))));
    });
    const buf = fs.readFileSync(wav);
    fs.rmSync(txt, { force: true });
    fs.rmSync(wav, { force: true });
    return buf;
  }

  // Renders in the background (so the next sentence is ready) but emits clips in order.
  say(text, { target = 'default' } = {}) {
    const clean = speakable(text);
    if (!clean) return;
    const gen = this.generation;
    const rendered = this.cache.has(clean)
      ? Promise.resolve(this.cache.get(clean))
      : this.#render(clean).catch((e) => {
          this.emit('error', e);
          return null;
        });
    this.chain = this.chain.then(async () => {
      const buf = await rendered;
      if (buf && gen === this.generation) this.emit('clip', { wav: buf, text: clean, target, gen });
    });
  }

  stop() {
    this.generation++;
    this.emit('stop');
  }

  cleanup() {
    this.neural.worker?.terminate();
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
}
