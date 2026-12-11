// FRIDAY's own settings: a JSON file in her data folder, never under ~/.claude.
// Secrets (an optional Anthropic API key) are encrypted with Electron safeStorage
// (macOS Keychain) and never written in plain text, logged or sent to a renderer.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const DEFAULTS = {
  // Who and where
  projectDir: os.homedir(), // choose your project in Settings › Claude › Project
  // Claude
  model: 'claude-opus-5-5', // typed questions, meeting help, standups
  voiceModel: 'claude-haiku-5-5', // spoken questions: answers start sooner
  effort: 'low', // voice wants short latency; raise it in Settings for deeper answers
  sessionId: null, // the Agent SDK session FRIDAY resumes, so the conversation survives a restart
  excludeMcpServers: [], // user-level MCP servers from ~/.claude.json NOT to start
  adoAuth: 'azcli', // how FRIDAY's copy of the Azure DevOps server signs in: azcli | inherit
  allowWeb: true, // WebSearch/WebFetch without asking
  actionMode: 'ask', // ask: every action waits for your yes | readonly: she only reads and advises
  readFolders: ['~/Documents', '~/Desktop', '~/Downloads', '~/projects'], // read without asking, besides the project
  // Voice
  wakeWord: 'friday',
  wakeWordEnabled: true,
  micMuted: false,
  micDeviceId: 'default',
  micSensitivity: 'max', // normal | high | max | ultra: how quiet your voice may be (measured: max hears a soft voice, never starts on a quiet room)
  voice: 'kokoro:af_heart', // 'kokoro:<id>' is a neural voice; any other value is a macOS voice name
  rate: 190, // words per minute for `say`
  speakReplies: true,
  followUp: true, // after a spoken answer, listen a few seconds more without the wake word
  followUpSeconds: 6,
  showCaptions: false, // transcripts under her; notices show anyway
  // Meeting voice (Stage 5)
  meetingOutputDeviceId: '', // e.g. a virtual device (BlackHole) chosen as the mic in Teams
  // First run: the Welcome page shows until it is finished
  setupDone: false,
  // Desktop
  avatar: 'pet', // pet (the fox) | orb
  openAtLogin: false,
  orbPosition: null,
  hotkeys: {
    activate: 'CommandOrControl+Shift+Space', // push-to-talk / wake
    panel: 'CommandOrControl+Shift+F',
    stop: 'CommandOrControl+Shift+.',
    helpAnswer: 'CommandOrControl+Shift+H',
  },
  // Proactive (all off by default: she never interrupts unless you ask her to)
  proactive: {
    morningBrief: false,
    morningBriefTime: '09:00',
    learningTopic: false,
  },
};

export class Settings {
  constructor(dir, safeStorage) {
    this.dir = dir;
    this.file = path.join(dir, 'settings.json');
    this.secretsFile = path.join(dir, 'secrets.bin');
    this.safeStorage = safeStorage;
    this.listeners = new Set();
    fs.mkdirSync(dir, { recursive: true });
    this.data = this.#load();
  }

  #load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return deepMerge(structuredClone(DEFAULTS), raw);
    } catch {
      return structuredClone(DEFAULTS);
    }
  }

  get(key) {
    return key ? this.data[key] : this.data;
  }

  update(patch) {
    this.data = deepMerge(this.data, patch);
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
    for (const fn of this.listeners) fn(this.data, patch);
    return this.data;
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // --- secrets ---------------------------------------------------------------
  #readSecrets() {
    try {
      if (!this.safeStorage?.isEncryptionAvailable()) return {};
      const buf = fs.readFileSync(this.secretsFile);
      return JSON.parse(this.safeStorage.decryptString(buf));
    } catch {
      return {};
    }
  }

  getSecret(name) {
    return this.#readSecrets()[name] || null;
  }

  hasSecret(name) {
    return Boolean(this.getSecret(name));
  }

  setSecret(name, value) {
    if (!this.safeStorage?.isEncryptionAvailable()) throw new Error('Secure storage is not available on this machine.');
    const all = this.#readSecrets();
    if (value) all[name] = value;
    else delete all[name];
    fs.writeFileSync(this.secretsFile, this.safeStorage.encryptString(JSON.stringify(all)), { mode: 0o600 });
  }
}

function deepMerge(target, src) {
  for (const [k, v] of Object.entries(src || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) {
      target[k] = deepMerge(target[k], v);
    } else {
      target[k] = v;
    }
  }
  return target;
}
