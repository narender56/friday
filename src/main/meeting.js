// Meeting mode: a live transcript held in memory only. Nothing is written to disk
// unless the person presses Save. Starting requires an explicit consent confirmation.
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';

export class Meeting extends EventEmitter {
  constructor(dir) {
    super();
    this.dir = path.join(dir, 'meetings');
    this.active = false;
    this.lines = [];
    this.title = '';
    this.startedAt = null;
    this.systemAudio = false;
  }

  start({ title = 'Meeting', consent, systemAudio = false }) {
    if (!consent) throw new Error('Meeting mode needs your confirmation that participants know and transcription is allowed.');
    this.active = true;
    this.lines = [];
    this.title = title;
    this.systemAudio = systemAudio;
    this.startedAt = new Date();
    this.emit('state', this.state());
  }

  stop() {
    this.active = false;
    this.emit('state', this.state());
  }

  add(speaker, text) {
    if (!this.active || !text?.trim()) return;
    const line = { at: new Date().toISOString(), speaker, text: text.trim() };
    this.lines.push(line);
    this.emit('line', line);
  }

  state() {
    return { active: this.active, title: this.title, startedAt: this.startedAt?.toISOString() || null, lines: this.lines.length, systemAudio: this.systemAudio };
  }

  transcript(minutes = 0) {
    const since = minutes ? Date.now() - minutes * 60000 : 0;
    const lines = this.lines.filter((l) => Date.parse(l.at) >= since);
    if (!lines.length) return '(no transcript yet)';
    return lines.map((l) => `[${l.at.slice(11, 19)}] ${l.speaker}: ${l.text}`).join('\n');
  }

  save(extra = '') {
    fs.mkdirSync(this.dir, { recursive: true });
    const stamp = (this.startedAt || new Date()).toISOString().slice(0, 16).replace(/[:T]/g, '-');
    const safe = this.title.replace(/[^\w -]/g, '').trim().replace(/\s+/g, '-').slice(0, 40) || 'meeting';
    const file = path.join(this.dir, `${stamp}-${safe}.md`);
    fs.writeFileSync(file, `# ${this.title}\n\nStarted ${this.startedAt?.toString()}\n\n${extra ? `${extra}\n\n` : ''}## Transcript\n\n${this.transcript()}\n`);
    return file;
  }
}
