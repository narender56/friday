// The development journal: FRIDAY's own notes about your growth, kept in her own folder.
// One JSON line per note, so it is easy to read, back up or delete.
import fs from 'node:fs';
import path from 'node:path';

export const KINDS = ['strength', 'gap', 'topic', 'feedback', 'goal', 'win'];

export class Mentor {
  constructor(dir) {
    this.file = path.join(dir, 'mentor', 'journal.jsonl');
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
  }

  add({ kind, text, evidence = '' }) {
    if (!KINDS.includes(kind)) throw new Error(`kind must be one of ${KINDS.join(', ')}`);
    const note = { at: new Date().toISOString(), kind, text: String(text).slice(0, 1000), evidence: String(evidence).slice(0, 500) };
    fs.appendFileSync(this.file, `${JSON.stringify(note)}\n`);
    return note;
  }

  list(days = 90) {
    if (!fs.existsSync(this.file)) return [];
    const since = Date.now() - days * 864e5;
    return fs
      .readFileSync(this.file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter((n) => n && Date.parse(n.at) >= since);
  }

  asText(days = 90) {
    const notes = this.list(days);
    if (!notes.length) return 'The journal is empty so far.';
    return notes.map((n) => `${n.at.slice(0, 10)} [${n.kind}] ${n.text}${n.evidence ? ` (evidence: ${n.evidence})` : ''}`).join('\n');
  }

  remove(at) {
    const keep = this.list(100000).filter((n) => n.at !== at);
    fs.writeFileSync(this.file, keep.map((n) => JSON.stringify(n)).join('\n') + (keep.length ? '\n' : ''));
  }
}
