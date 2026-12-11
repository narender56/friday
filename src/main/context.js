// Reads (never writes) what Claude Code already knows: auto-memory, past sessions,
// git history, and the user-level MCP server definitions in ~/.claude.json.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const CLAUDE_DIR = path.join(os.homedir(), '.claude');

// Claude Code names a project's folder after its path: every '/' and '.' becomes '-'.
export function projectSlug(dir) {
  return path.resolve(dir).replace(/[/.]/g, '-');
}

export function projectStateDir(projectDir) {
  return path.join(CLAUDE_DIR, 'projects', projectSlug(projectDir));
}

// --- memory -------------------------------------------------------------------
export function readMemory(projectDir, maxChars = 24000) {
  const dir = path.join(projectStateDir(projectDir), 'memory');
  if (!fs.existsSync(dir)) return { text: '', files: [] };
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort((a, b) => (a === 'MEMORY.md' ? -1 : b === 'MEMORY.md' ? 1 : a.localeCompare(b)));
  let text = '';
  for (const f of files) {
    const body = fs.readFileSync(path.join(dir, f), 'utf8').trim();
    const chunk = `\n--- ${f} ---\n${body}\n`;
    if (text.length + chunk.length > maxChars) break;
    text += chunk;
  }
  return { text, files };
}

// --- MCP servers --------------------------------------------------------------
// The user-level servers Claude Code is configured with, read live, so FRIDAY never keeps a copy.
// adoAuth 'azcli': the Azure DevOps server's default sign-in is an interactive browser login,
// which cannot happen when FRIDAY starts it in the background (it then reaches the board as an
// unknown identity: TF400813). With the Azure CLI signed in, 'azcli' uses that sign-in instead.
// Only FRIDAY's copy of the arguments changes; ~/.claude.json is never written.
export function userMcpServers(exclude = [], { adoAuth = 'azcli' } = {}) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude.json'), 'utf8'));
    const out = {};
    for (const [name, cfg] of Object.entries(j.mcpServers || {})) {
      if (exclude.includes(name)) continue;
      const args = cfg.args || [];
      const isAdo = args.some((a) => String(a).startsWith('@azure-devops/mcp'));
      const hasAuth = args.some((a) => a === '-a' || a === '--authentication' || String(a).startsWith('--authentication='));
      out[name] = isAdo && adoAuth !== 'inherit' && !hasAuth ? { ...cfg, args: [...args, '--authentication', adoAuth] } : cfg;
    }
    return out;
  } catch {
    return {};
  }
}

// --- git ------------------------------------------------------------------------
async function git(projectDir, args) {
  try {
    const { stdout } = await run('git', args, { cwd: projectDir, maxBuffer: 4 * 1024 * 1024, timeout: 15000 });
    return stdout.trim();
  } catch {
    return '';
  }
}

export async function gitIdentity(projectDir) {
  const [name, email] = await Promise.all([git(projectDir, ['config', 'user.name']), git(projectDir, ['config', 'user.email'])]);
  return { name, email };
}

// "yesterday", "today", "3 days", "last week" or an ISO date -> a git --since value and a Date
export function parseSince(since = 'yesterday') {
  const now = new Date();
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const s = String(since).trim().toLowerCase();
  let d;
  if (s === 'today') d = startOfDay(now);
  else if (s === 'yesterday') {
    d = startOfDay(now);
    d.setDate(d.getDate() - 1);
    // On a Monday, "yesterday" at work means Friday.
    if (now.getDay() === 1) d.setDate(d.getDate() - 2);
  } else if (/^(last )?week$/.test(s)) d = new Date(now.getTime() - 7 * 864e5);
  else if (/^\d+\s*(d|days?)$/.test(s)) d = new Date(now.getTime() - parseInt(s, 10) * 864e5);
  else if (!Number.isNaN(Date.parse(since))) d = new Date(since);
  else d = new Date(now.getTime() - 864e5);
  return d;
}

export async function recentCommits(projectDir, sinceDate, author) {
  const args = ['log', '--all', `--since=${sinceDate.toISOString()}`, '--no-merges', '--date=format:%a %d %b %H:%M', '--pretty=format:%h | %ad | %D | %s'];
  if (author) args.push(`--author=${author}`);
  return git(projectDir, args);
}

// --- past Claude Code sessions --------------------------------------------------
export function recentSessions(projectDir, sinceDate, limit = 15) {
  const dir = projectStateDir(projectDir);
  if (!fs.existsSync(dir)) return [];
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.jsonl'))
    .map((f) => ({ f, mtime: fs.statSync(path.join(dir, f)).mtime }))
    .filter((x) => x.mtime >= sinceDate)
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, limit);
  return files
    .map(({ f, mtime }) => ({ id: f.replace(/\.jsonl$/, ''), lastActive: mtime.toISOString(), ...summarizeSession(path.join(dir, f)) }))
    .filter((s) => s.title !== 'FRIDAY'); // her own conversations are not "your work"
}

function summarizeSession(file) {
  // Read only the head and tail: transcripts can be large.
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const head = Buffer.alloc(Math.min(size, 256 * 1024));
    fs.readSync(fd, head, 0, head.length, 0);
    let title = '';
    let firstPrompt = '';
    let branch = '';
    for (const line of head.toString('utf8').split('\n')) {
      if (!line.startsWith('{')) continue;
      let j;
      try {
        j = JSON.parse(line);
      } catch {
        continue;
      }
      if (j.type === 'custom-title' && j.customTitle) title = j.customTitle;
      if (j.type === 'summary' && j.summary && !title) title = j.summary;
      if (!branch && j.gitBranch) branch = j.gitBranch;
      if (!firstPrompt && j.type === 'user' && !j.isMeta) {
        const c = j.message?.content;
        const t = typeof c === 'string' ? c : Array.isArray(c) ? c.find((b) => b.type === 'text')?.text : '';
        const clean = (t || '').replace(/<\/?[a-z_-]+[^>]*>/gi, ' ').replace(/\s+/g, ' ').trim();
        if (clean && !clean.startsWith('[')) firstPrompt = clean.slice(0, 220);
      }
      if (firstPrompt && branch && title) break;
    }
    return { title, firstPrompt, branch };
  } finally {
    fs.closeSync(fd);
  }
}

export async function recentActivity(projectDir, since = 'yesterday') {
  const sinceDate = parseSince(since);
  const { email } = await gitIdentity(projectDir);
  const [mine, sessions, branch] = await Promise.all([
    recentCommits(projectDir, sinceDate, email),
    Promise.resolve(recentSessions(projectDir, sinceDate)),
    git(projectDir, ['rev-parse', '--abbrev-ref', 'HEAD']),
  ]);
  const lines = [`Since ${sinceDate.toDateString()} in ${projectDir} (current branch: ${branch || 'unknown'})`, '', 'Your commits (hash | date | refs | subject):', mine || '(none)', '', 'Claude Code sessions in this project (most recent first):'];
  if (!sessions.length) lines.push('(none)');
  for (const s of sessions) lines.push(`- ${s.lastActive.slice(0, 16).replace('T', ' ')} | branch ${s.branch || '?'} | ${s.title || s.firstPrompt || '(no prompt)'}`);
  return lines.join('\n');
}
