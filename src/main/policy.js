// FRIDAY is advisory: she reads, she never changes anything.
// This policy runs as an Agent SDK PreToolUse hook, which overrides any "allow"
// rule the loaded Claude Code settings carry (the project pre-approves git commit,
// az boards writes, pipeline runs...). Deny by default; allow what is provably a read.

const READ_BUILTINS = new Set(['Read', 'Grep', 'Glob', 'ToolSearch', 'LS']);
const WEB_TOOLS = new Set(['WebSearch', 'WebFetch']);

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

// --- the decision -----------------------------------------------------------
export function decide(toolName, input, { allowWeb = false, mcpTools = new Map() } = {}) {
  if (READ_BUILTINS.has(toolName)) return allow();
  if (WEB_TOOLS.has(toolName)) return allowWeb ? allow() : deny('Web access is off in FRIDAY settings.');
  if (toolName === 'Bash') {
    return isReadOnlyBash(input?.command)
      ? allow()
      : deny('FRIDAY only runs read-only commands: git log/show/diff/status/rev-parse/branch (also with -C, && and pipes into head, grep, wc), the status tools, az ... show/list/query. No redirects or command substitution. For anything else, name the Claude Code command the user should run.');
  }
  if (toolName.startsWith('mcp__friday__')) return allow();
  if (toolName.startsWith('mcp__azure-devops__')) {
    const name = toolName.slice('mcp__azure-devops__'.length);
    return isReadOnlyAdoTool(name)
      ? allow()
      : deny('FRIDAY never writes to Azure DevOps. Board changes happen in Claude Code, through the command the project defines for them.');
  }
  const m = toolName.match(/^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/);
  if (m) {
    return isReadOnlyMcpTool(m[2], mcpTools.get(toolName))
      ? allow()
      : deny(`FRIDAY only uses tools that read. ${m[2]} (from ${m[1]}) can change something, so it is done in Claude Code, not by FRIDAY.`);
  }
  return deny(`FRIDAY does not use ${toolName}: she is read-only and advisory.`);
}

const allow = () => ({ behavior: 'allow' });
const deny = (message) => ({ behavior: 'deny', message });

// The Agent SDK hook shape: deny overrides any allow rule from loaded settings.
export function preToolUseHook(getOpts) {
  return async (input) => {
    if (input?.hook_event_name !== 'PreToolUse') return {};
    const d = decide(input.tool_name, input.tool_input, getOpts());
    if (d.behavior === 'allow') return {};
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: d.message,
      },
    };
  };
}
