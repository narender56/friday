// Ask FRIDAY's brain one question from the terminal, through the very same Agent SDK
// session setup the app uses (persona, memory, MCP servers, read-only policy).
//   npm run ask -- "What did I implement yesterday?"
//   npm run ask -- --voice "Explain work item 12345"
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Settings } from '../src/main/settings.js';
import { Brain } from '../src/main/brain.js';
import { Mentor } from '../src/main/mentor.js';
import { Meeting } from '../src/main/meeting.js';

const args = process.argv.slice(2);
const channel = args[0] === '--voice' ? (args.shift(), 'voice') : 'text';
const question = args.join(' ') || 'In two sentences: who am I, what project am I on, and what did I work on most recently? Name your sources.';

// The app's own settings when they exist (read-only here: copied to a temp folder).
const real = path.join(os.homedir(), 'Library', 'Application Support', 'FRIDAY');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'friday-ask-'));
if (fs.existsSync(path.join(real, 'settings.json'))) fs.copyFileSync(path.join(real, 'settings.json'), path.join(dir, 'settings.json'));
const settings = new Settings(dir, null);
settings.update({ sessionId: null });

const brain = new Brain({ settings, mentor: new Mentor(dir), meeting: new Meeting(dir), logDir: dir });
const t0 = Date.now();
let first = 0;
brain.on('status', (s) => s.ready && console.error(`[connected: ${s.model}, Claude Code ${s.version}, credential ${s.auth}; MCP ${s.mcp.map((m) => `${m.name}=${m.status}`).join(', ')}]`));
brain.on('tool', (t) => console.error(`[tool: ${t.raw}]`));
brain.on('delta', ({ text }) => {
  if (!first) first = Date.now();
  process.stdout.write(text);
});
brain.on('auth-needed', () => console.error('\n[sign-in needed: run  npm run login]'));
brain.on('done', async (d) => {
  for (const l of fs.readFileSync(path.join(dir, 'claude.log'), 'utf8').split('\n')) if (/ tool | model ->|annotations|mcpServerStatus/.test(l)) console.error(`  ${l.slice(25, 330)}`);
  console.error(`\n[${d.ok ? 'done' : `failed: ${d.error}`} in ${((Date.now() - t0) / 1000).toFixed(1)}s, first words after ${first ? ((first - t0) / 1000).toFixed(1) : '-'}s]`);
  await brain.restart();
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(d.ok ? 0 : 1);
});
await brain.send(question, channel);
