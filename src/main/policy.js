// What FRIDAY may do, decided before every tool call (an Agent SDK PreToolUse hook, which
// overrides any "allow" rule the loaded Claude Code settings carry).
//   allow  what only reads: your project and chosen folders, the web, read-only commands and tools
//   ask    everything that acts (commands, files, apps, AppleScript, clicks, keys, other tools):
//          the user sees exactly what will happen and says yes or no, every time
//   deny   the never list, whatever the answer would be: sudo, erasing disks, secrets, Claude's config
// actionMode 'readonly' turns every "ask" into "deny" (FRIDAY as a pure adviser).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';


// Azure DevOps MCP tools: a read names one of these verbs and none of the write verbs.
const ADO_READ = /(^|_)(get|list|search|query|show|my|backlog|backlogs|status|log|logs|iterations?|capacity|teams?|projects?|identity|ids|definitions?|builds?|repository|repo|branch|file|work_item|work_items|pull_request|pull_request_org|pull_request_thread|commits|wiki|alerts?|alert_details|artifact|testplan|work)(_|$)/;
const ADO_WRITE = /(create|update|add|delete|remove|run_|_run$|^pipelines_run$|vote|reply|link|write|upsert|set|merge|complete|abandon|move|assign|close|resolve|upload|edit|patch|post|trigger|queue|cancel|retry|approve)/;

export function isReadOnlyAdoTool(name) {
  return ADO_READ.test(name) && !ADO_WRITE.test(name);
}

// Any other MCP server (GitHub, Jira, Slack, ...): the server's own word first, then the name.
// annotations: what the server declares for the tool ({ readOnly, destructive }), when it does.
const READ_VERB = /(^|_)(get|list|search|query|read|fetch|find|show|view|describe|lookup|status|info|count|history|logs?|whoami|me)(_|$)/;
const WRITE_VERB = /(^|_)(create|update|add|delete|remove|set|post|send|reply|comment|react|publish|merge|close|reopen|assign|move|archive|edit|patch|put|write|upload|upsert|run|execute|exec|trigger|approve|dismiss|invite|kick|ban|lock|unlock|fork|star|transition|label|submit|push|cancel|retry|enable|disable|install|uninstall)(_|$)/;

function snake(name) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[-.\s]+/g, '_')
    .toLowerCase();
}

export function isReadOnlyMcpTool(name, annotations) {
  if (annotations && typeof annotations.readOnly === 'boolean') return annotations.readOnly && annotations.destructive !== true;
  const n = snake(name);
  return READ_VERB.test(n) && !WRITE_VERB.test(n);
}

// --- Bash -------------------------------------------------------------------
// Never: redirection, command substitution, variables, subshells, background jobs, line breaks.
const FORBIDDEN = /[<>`$\\\n\r(){}]|(^|[^&])&($|[^&])/;

const GIT_READ = new Set(['log', 'show', 'diff', 'status', 'rev-parse', 'blame', 'shortlog', 'describe', 'ls-files', 'branch', 'rev-list', 'merge-base', 'cat-file', 'ls-tree', 'name-rev', 'for-each-ref']);
const GIT_BRANCH_FLAGS = new Set(['-a', '-r', '-v', '-vv', '--list', '--all', '--remotes', '--show-current', '--contains', '--merged', '--no-merged', '--sort=-committerdate']);
// Read-only programs, also as the far end of a pipe (git log | head -5).
const SIMPLE_READ = new Set(['ls', 'pwd', 'date', 'wc', 'head', 'tail', 'cat', 'grep', 'sort', 'uniq', 'cut', 'tr', 'echo', 'basename', 'dirname']);
const NODE_READ_TOOLS = new Set(['.claude/tools/status.mjs', '.claude/tools/blocked-check.mjs']);

export function tokenize(cmd) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(cmd))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

// Splits on && || ; | outside quotes.
function pieces(cmd) {
  const out = [];
  let cur = '';
  let q = null;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (q) {
      if (c === q) q = null;
      cur += c;
    } else if (c === '"' || c === "'") {
      q = c;
      cur += c;
    } else if ((c === '&' && cmd[i + 1] === '&') || (c === '|' && cmd[i + 1] === '|')) {
      out.push(cur);
      cur = '';
      i++;
    } else if (c === '|' || c === ';') {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  if (q) return null; // an unclosed quote
  out.push(cur);
  return out.map((x) => x.trim());
}

function isReadOnlySimple(cmd) {
  let t = tokenize(cmd);
  if (!t.length) return false;
  if (t.some((x) => /^--output(=|$)|^--exec|^--upload-pack|^--ext-diff|^--textconv|^-o$/.test(x))) return false;
  const [bin] = t;
  if (bin === 'git') {
    // git -C <dir> <subcommand>: reading another folder is still reading
    while (t[1] === '-C' && t.length > 3) t = [t[0], ...t.slice(3)];
    const sub = t[1];
    if (!GIT_READ.has(sub)) return false; // also refuses `git -c ...` before the subcommand
    if (sub === 'branch') return t.slice(2).every((x) => GIT_BRANCH_FLAGS.has(x) || /^--format=/.test(x));
    return true;
  }
  if (SIMPLE_READ.has(bin)) return true;
  if (bin === 'node') return NODE_READ_TOOLS.has(t[1]) && t.slice(2).every((x) => /^--?[a-z-]+$|^\d+$/.test(x));
  if (bin === 'az') {
    // az boards work-item show / az boards query / az repos pr list|show / az pipelines runs list|show / az account show
    const verbs = t.slice(1, 5);
    if (verbs.some((v) => /^(create|update|delete|set|run|add|remove|invoke|login|logout|configure|reviewer|policy|vote|complete|abandon)$/.test(v))) return false;
    return verbs.some((v) => v === 'show' || v === 'list' || v === 'query');
  }
  return false;
}

// A command, or a chain or pipe of commands, every part of which only reads.
export function isReadOnlyBash(command) {
  if (typeof command !== 'string') return false;
  const cmd = command.trim();
  if (!cmd || FORBIDDEN.test(cmd)) return false;
  const parts = pieces(cmd);
  return Boolean(parts) && parts.every((x) => x && isReadOnlySimple(x));
}

// --- the never list ------------------------------------------------------------
const HOME = os.homedir();
const SECRET_PATHS = ['.ssh', '.aws', '.gnupg', '.netrc', '.docker/config.json', '.kube/config', '.config/gh', 'Library/Keychains', 'Library/Application Support/FRIDAY/secrets.bin'].map((p) => path.join(HOME, p));
const PROTECTED_WRITES = [path.join(HOME, '.claude'), path.join(HOME, '.claude.json')];
const NEVER_COMMANDS = [
  [/(^|[\s;&|(])sudo\s/, 'sudo'],
  [/\brm\s+(-[a-zA-Z]*\s+)*(\/|~|\$HOME)\/?(\s|$)/, 'deleting your home or the whole disk'],
  [/\bdiskutil\s+(erase|zero|secureErase|partition|apfs\s+delete)/i, 'erasing a disk'],
  [/\bmkfs\b|\bdd\s+.*of=\/dev\//, 'writing to a raw disk'],
  [/\bsecurity\s+(find-[a-z-]*password|dump-keychain|export)\b/, 'reading Keychain secrets'],
  [/\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(sh|bash|zsh)\b/, 'running a script straight from the internet'],
  [/\bcsrutil\b|\bspctl\s+--master-disable/, 'turning off macOS protections'],
  [/:\(\)\s*\{\s*:\|:&\s*\};:/, 'a fork bomb'],
  [/(\.ssh\/|Keychains|\.aws\/credentials|\.netrc|\.gnupg)/, 'touching your keys and credentials'],
];

const expand = (p) => path.resolve(String(p || '').replace(/^~(?=$|\/)/, HOME));
const inside = (p, dir) => {
  const rel = path.relative(dir, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

export function neverReason(toolName, input = {}) {
  if (toolName === 'Bash') {
    const c = String(input.command || '');
    for (const [re, what] of NEVER_COMMANDS) if (re.test(c)) return what;
  }
  const file = input.file_path || input.notebook_path || input.path;
  if (file) {
    const f = expand(file);
    if (SECRET_PATHS.some((d) => inside(f, d))) return 'touching your keys and credentials';
    if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(toolName) && PROTECTED_WRITES.some((d) => inside(f, d))) return "changing your Claude Code configuration";
  }
  if (toolName === 'mcp__friday__run_applescript' && /do shell script[^"]*"[^"]*sudo|with administrator privileges/i.test(String(input.script || ''))) return 'running as administrator';
  return null;
}

// --- what an action is, in words -------------------------------------------------
const short = (v, n = 160) => {
  const t = String(v ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

export function describe(toolName, input = {}) {
  const f = input.file_path || input.notebook_path || input.path;
  switch (toolName) {
    case 'Bash':
      return { category: 'shell', summary: input.description ? `Run a command: ${short(input.description, 80)}` : 'Run a command', detail: input.command };
    case 'Write':
      return { category: 'files', summary: `${fileExists(f) ? 'Overwrite' : 'Create'} ${tidy(f)}`, detail: short(input.content, 400) };
    case 'Edit':
    case 'MultiEdit':
      return { category: 'files', summary: `Edit ${tidy(f)}`, detail: input.old_string !== undefined ? `replace: ${short(input.old_string, 160)}\nwith: ${short(input.new_string, 160)}` : '' };
    case 'NotebookEdit':
      return { category: 'files', summary: `Edit notebook ${tidy(f)}`, detail: '' };
    case 'Read':
    case 'Grep':
    case 'Glob':
      return { category: 'read-outside', summary: `Read ${tidy(f || input.pattern)}`, detail: input.pattern ? `looking for: ${short(input.pattern, 80)}` : '' };
    case 'mcp__friday__screenshot':
      return { category: 'screen', summary: 'Look at your screen', detail: 'A screenshot is sent to Claude so she can see what is there.' };
    case 'mcp__friday__click':
      return { category: 'computer', summary: `${input.double ? 'Double-click' : input.button === 'right' ? 'Right-click' : 'Click'} ${input.what ? `“${short(input.what, 60)}”` : ''} at ${Math.round(input.x)}, ${Math.round(input.y)}`, detail: '' };
    case 'mcp__friday__type_text':
      return { category: 'computer', summary: `Type “${short(input.text, 80)}”`, detail: input.text.length > 80 ? input.text : '' };
    case 'mcp__friday__press_keys':
      return { category: 'computer', summary: `Press ${input.keys}`, detail: input.why || '' };
    case 'mcp__friday__scroll':
      return { category: 'computer', summary: `Scroll ${input.dy > 0 ? 'down' : 'up'}${input.dx ? ` and ${input.dx > 0 ? 'right' : 'left'}` : ''}`, detail: '' };
    case 'mcp__friday__open_app':
      return { category: 'apps', summary: `Open ${input.name}`, detail: '' };
    case 'mcp__friday__open_url':
      return { category: 'apps', summary: `Open ${short(input.url, 100)}`, detail: input.app ? `in ${input.app}` : '' };
    case 'mcp__friday__run_applescript':
      return { category: 'script', summary: input.purpose ? `Run an AppleScript: ${short(input.purpose, 80)}` : 'Run an AppleScript', detail: input.script };
    default: {
      const m = toolName.match(/^mcp__(.+?)__(.+)$/);
      if (m) return { category: `tool:${m[1]}`, summary: `${m[1]}: ${m[2].replace(/_/g, ' ')}`, detail: short(JSON.stringify(input), 400) };
      return { category: `tool:${toolName}`, summary: `Use ${toolName}`, detail: short(JSON.stringify(input), 400) };
    }
  }
}

function fileExists(f) {
  return Boolean(f) && fs.existsSync(expand(f));
}
const tidy = (p) => (p ? String(p).replace(HOME, '~') : 'files');

// --- the decision -----------------------------------------------------------
const FRIDAY_READS = new Set(['recent_activity', 'meeting_transcript', 'journal_read', 'journal_note', 'permissions']);
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS']);

export function decide(toolName, input = {}, { allowWeb = false, mcpTools = new Map(), actionMode = 'ask', readFolders = [], projectDir = '' } = {}) {
  const never = neverReason(toolName, input);
  if (never) return deny(`Never allowed, even with your permission: ${never}.`);

  const act = (msg) => (actionMode === 'readonly' ? deny(msg) : ask(describe(toolName, input)));

  if (toolName === 'ToolSearch' || toolName === 'TodoWrite') return allow();
  if (READ_TOOLS.has(toolName)) {
    const target = input.file_path || input.path;
    if (!target) return allow(); // searching from the project folder
    const f = expand(target);
    const folders = [projectDir, ...readFolders].filter(Boolean).map(expand);
    return folders.some((d) => inside(f, d)) ? allow() : act(`${tidy(target)} is outside the folders FRIDAY reads.`);
  }
  if (toolName === 'WebSearch' || toolName === 'WebFetch') return allowWeb ? allow() : act('Web access is off in FRIDAY settings.');
  if (toolName === 'Bash') return isReadOnlyBash(input.command) ? allow() : act('FRIDAY is set to read only: she runs only commands that read.');
  if (toolName.startsWith('mcp__friday__')) {
    return FRIDAY_READS.has(toolName.slice('mcp__friday__'.length)) ? allow() : act('FRIDAY is set to read only: she does not use the screen, apps or keyboard.');
  }
  if (toolName.startsWith('mcp__azure-devops__')) {
    return isReadOnlyAdoTool(toolName.slice('mcp__azure-devops__'.length)) ? allow() : act('FRIDAY is set to read only: board changes happen in Claude Code.');
  }
  const m = toolName.match(/^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/);
  if (m) return isReadOnlyMcpTool(m[2], mcpTools.get(toolName)) ? allow() : act(`FRIDAY is set to read only: ${m[2]} (from ${m[1]}) can change something.`);
  // Write, Edit, NotebookEdit and anything else: an action
  return act(`FRIDAY is set to read only: she does not use ${toolName}.`);
}

const allow = () => ({ behavior: 'allow' });
const deny = (message) => ({ behavior: 'deny', message });
const ask = (what) => ({ behavior: 'ask', ...what });

// The Agent SDK hook: allow, deny, or wait for the user's answer. Its "allow" also stands in for
// Claude Code's own prompts (FRIDAY has no terminal to show them in); its "deny" beats any allow rule.
// approve(request) resolves to 'allow' | 'deny' (and handles "allow for this conversation").
export function preToolUseHook(getOpts, approve) {
  return async (input) => {
    if (input?.hook_event_name !== 'PreToolUse') return {};
    const d = decide(input.tool_name, input.tool_input, getOpts());
    const out = (decision, reason) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason } });
    if (d.behavior === 'allow') return out('allow', 'FRIDAY: reading');
    if (d.behavior === 'deny') return out('deny', d.message);
    const answer = await approve({ id: input.tool_use_id, tool: input.tool_name, category: d.category, summary: d.summary, detail: d.detail || '' });
    if (answer === 'allow') return out('allow', 'The user allowed it.');
    return out('deny', answer === 'timeout' ? 'The user did not answer, so it was not done. Ask again if it is still needed.' : 'The user said no. Do not try another way to do the same thing; ask what they would like instead.');
  };
}
