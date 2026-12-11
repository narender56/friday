// The conversation layer: one persistent Claude Agent SDK session (streaming input),
// running Claude Code's harness with the user's own CLAUDE.md, rules, hooks, skills and
// MCP servers, under FRIDAY's read-only policy. Resumed across restarts by session id.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { preToolUseHook, decide } from './policy.js';
import { persona } from './persona.js';
import { readMemory, userMcpServers, gitIdentity } from './context.js';
import { fridayTools } from './tools.js';

const BUILTIN_TOOLS = ['Read', 'Grep', 'Glob', 'Bash', 'Write', 'Edit', 'WebSearch', 'WebFetch'];
const APPROVAL_TIMEOUT_MS = 120000;

export class Brain extends EventEmitter {
  constructor({ settings, mentor, meeting, logDir }) {
    super();
    this.settings = settings;
    this.mentor = mentor;
    this.meeting = meeting;
    this.logFile = path.join(logDir, 'claude.log');
    this.q = null;
    this.pending = []; // SDK user messages waiting to be pulled
    this.wake = null; // resolves the input stream's wait
    this.turns = []; // channels of sent, unanswered messages, oldest first
    this.busy = false;
    this.status = { ready: false, auth: 'unknown', mcp: [] };
    this.mcpTools = new Map(); // mcp__server__tool -> the annotations its server declares
    this.grants = new Set(); // kinds of action allowed "for this conversation"
    this.approver = null; // (request) => Promise<'allow' | 'allow-session' | 'deny'>, set by the app
  }

  #log(line) {
    try {
      fs.appendFileSync(this.logFile, `${new Date().toISOString()} ${line}\n`);
    } catch {}
  }

  async *#input() {
    while (true) {
      while (this.pending.length) yield this.pending.shift();
      await new Promise((r) => (this.wake = r));
      this.wake = null;
    }
  }

  async #options() {
    const s = this.settings.get();
    const { name } = await gitIdentity(s.projectDir);
    const memory = readMemory(s.projectDir);
    const env = { ...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: 'friday/0.1.0' };
    const key = this.settings.getSecret('anthropicApiKey');
    if (key) env.ANTHROPIC_API_KEY = key;
    const tools = BUILTIN_TOOLS; // the policy decides what each call may do
    const policyOpts = () => {
      const c = this.settings.get();
      return { allowWeb: c.allowWeb, mcpTools: this.mcpTools, actionMode: c.actionMode, readFolders: c.readFolders || [], projectDir: c.projectDir };
    };
    const approve = (req) => this.#approve(req);
    return {
      cwd: s.projectDir,
      model: s.model,
      effort: s.effort,
      // The same instructions, rules, hooks and skills Claude Code uses in this project.
      settingSources: ['user', 'project', 'local'],
      systemPrompt: { type: 'preset', preset: 'claude_code', append: persona({ userName: name, projectDir: s.projectDir, memoryText: memory.text, actionMode: s.actionMode }) },
      tools,
      // Only these MCP servers: the user's own (read live from ~/.claude.json) and FRIDAY's tools.
      // strictMcpConfig keeps the project's Playwright server from starting for a voice question.
      mcpServers: { ...userMcpServers(s.excludeMcpServers, { adoAuth: s.adoAuth }), friday: fridayTools({ settings: this.settings, mentor: this.mentor, meeting: this.meeting }) },
      strictMcpConfig: true,
      permissionMode: 'default',
      // Deny overrides the project's pre-approved writes (git commit, az boards, pipeline runs).
      // Folders she reads without asking (the project is the working folder).
      additionalDirectories: (s.readFolders || []).map((f) => f.replace(/^~(?=$|\/)/, process.env.HOME)).filter((f) => fs.existsSync(f)),
      // Every tool call passes here first: reads go on, actions wait for the user's yes, the never
      // list is refused. A long timeout, because the hook waits for a person.
      hooks: { PreToolUse: [{ hooks: [preToolUseHook(policyOpts, approve)], timeout: Math.ceil(APPROVAL_TIMEOUT_MS / 1000) + 30 }] },
      canUseTool: async (toolName, input, { toolUseID } = {}) => {
        const d = decide(toolName, input, policyOpts());
        if (d.behavior !== 'ask') return d;
        const answer = await approve({ id: toolUseID || `${Date.now()}`, tool: toolName, category: d.category, summary: d.summary, detail: d.detail || '' });
        return answer === 'allow' ? { behavior: 'allow' } : { behavior: 'deny', message: 'The user said no.' };
      },
      includePartialMessages: true,
      resume: s.sessionId || undefined,
      title: 'FRIDAY',
      env,
      stderr: (d) => this.#log(`stderr ${d.trim()}`),
    };
  }

  async start() {
    if (this.q) return;
    const options = await this.#options();
    this.#log(`start model=${options.model} cwd=${options.cwd} resume=${options.resume || '-'} mcp=${Object.keys(options.mcpServers).join(',')}`);
    this.q = query({ prompt: this.#input(), options });
    this.currentModel = options.model;
    this.#consume(this.q).catch((e) => this.#fail(e));
  }

  async #consume(q) {
    let replyText = '';
    for await (const m of q) {
      if (m.type === 'system' && m.subtype === 'init') {
        this.status = { ready: true, auth: m.apiKeySource, mcp: m.mcp_servers || [], model: m.model, version: m.claude_code_version };
        if (m.session_id && m.session_id !== this.settings.get('sessionId')) this.settings.update({ sessionId: m.session_id });
        this.emit('status', this.status);
        this.#log(`init session=${m.session_id} mcp=${JSON.stringify(m.mcp_servers)}`);
        this.#learnTools(q);
      } else if (m.type === 'stream_event' && !m.parent_tool_use_id) {
        const ev = m.event;
        if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
          replyText += ev.delta.text;
          this.emit('delta', { text: ev.delta.text, channel: this.turns[0] || 'text' });
        } else if (ev.type === 'content_block_start' && ev.content_block?.type === 'text' && replyText) {
          // a new text block after a tool call: separate it from the previous one
          replyText += '\n\n';
          this.emit('delta', { text: '\n\n', channel: this.turns[0] || 'text' });
        }
      } else if (m.type === 'assistant' && !m.parent_tool_use_id) {
        if (m.error) this.#handleError(m.error);
        for (const b of m.message?.content || []) {
          if (b.type === 'tool_use') {
            this.emit('tool', { name: prettyTool(b.name), raw: b.name });
            this.#log(`tool ${b.name} ${JSON.stringify(b.input).slice(0, 300)}`);
          }
        }
      } else if (m.type === 'user' && !m.parent_tool_use_id) {
        // Failed tool calls: what was refused and why (local log only).
        for (const b of Array.isArray(m.message?.content) ? m.message.content : []) {
          if (b.type === 'tool_result' && b.is_error) {
            const t = typeof b.content === 'string' ? b.content : (b.content || []).map((c) => c.text || '').join(' ');
            this.#log(`tool error ${t.replace(/\s+/g, ' ').slice(0, 400)}`);
          }
        }
      } else if (m.type === 'result') {
        const channel = this.turns.shift() || 'text';
        this.busy = this.turns.length > 0;
        const ok = m.subtype === 'success' && !m.is_error;
        this.#log(`result ${m.subtype} ${m.duration_ms}ms channel=${channel}`);
        this.emit('done', { ok, channel, text: replyText.trim() || (ok ? m.result : ''), error: ok ? null : m.subtype, durationMs: m.duration_ms });
        replyText = '';
      }
    }
    this.#log('session stream ended');
    this.q = null;
    this.status.ready = false;
    this.emit('status', this.status);
  }

  // What each MCP server says about its own tools (read-only or not), for the guard.
  async #learnTools(q) {
    if (this.mcpTools.size) return;
    try {
      for (const server of await q.mcpServerStatus()) {
        for (const t of server.tools || []) if (t.annotations) this.mcpTools.set(`mcp__${server.name}__${t.name}`, t.annotations);
      }
      this.#log(`tool annotations known for ${this.mcpTools.size} MCP tools`);
    } catch (e) {
      this.#log(`mcpServerStatus failed: ${e.message}`);
    }
  }

  // One question to the user per action, unless they already said "for this conversation".
  async #approve(req) {
    if (this.grants.has(req.category)) {
      this.#log(`approved (conversation) ${req.category}: ${req.summary}`);
      return 'allow';
    }
    if (!this.approver) return 'deny';
    let timer;
    const answer = await Promise.race([this.approver(req), new Promise((r) => (timer = setTimeout(() => r('timeout'), APPROVAL_TIMEOUT_MS)))]);
    clearTimeout(timer);
    this.emit('approval-closed', { id: req.id, answer });
    this.#log(`approval ${answer} ${req.category}: ${req.summary}`);
    if (answer === 'allow-session') {
      this.grants.add(req.category);
      return 'allow';
    }
    return answer;
  }

  #handleError(err) {
    this.#log(`assistant error ${err}`);
    if (String(err).includes('auth')) {
      this.status.auth = 'none';
      this.emit('auth-needed');
    }
  }

  #fail(e) {
    const msg = String(e?.message || e);
    this.#log(`session failed: ${msg}`);
    this.q = null;
    this.status.ready = false;
    // A stale resume id (session file removed) should not keep FRIDAY from starting.
    if (/session|resume|No conversation found/i.test(msg) && this.settings.get('sessionId')) this.settings.update({ sessionId: null });
    if (/auth|login|api key|401/i.test(msg)) this.emit('auth-needed');
    while (this.turns.length) this.emit('done', { ok: false, channel: this.turns.shift(), text: '', error: msg });
    this.busy = false;
    this.emit('status', this.status);
  }

  // Send one message. channel: voice | text | meeting-suggest | meeting-explain | standup | meeting-summary
  async send(text, channel = 'text') {
    await this.start();
    // Spoken questions use the quicker voice model; typed and meeting work keep the main one.
    const s = this.settings.get();
    const want = channel === 'voice' ? s.voiceModel || s.model : s.model;
    if (want !== this.currentModel) {
      try {
        await this.q.setModel(want);
        this.currentModel = want;
        this.#log(`model -> ${want} for ${channel}`);
      } catch (e) {
        this.#log(`setModel failed: ${e.message}`);
      }
    }
    this.turns.push(channel);
    this.busy = true;
    const now = new Date().toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    this.pending.push({ type: 'user', message: { role: 'user', content: `[${channel}] (${now})\n${text}` }, parent_tool_use_id: null });
    this.wake?.();
  }

  async interrupt() {
    if (!this.q || !this.busy) return;
    try {
      await this.q.interrupt();
    } catch (e) {
      this.#log(`interrupt failed: ${e.message}`);
    }
  }

  // Start a fresh conversation (the old one stays in Claude Code's history).
  async reset() {
    this.grants.clear();
    const q = this.q;
    this.q = null;
    this.turns = [];
    this.busy = false;
    this.settings.update({ sessionId: null });
    try {
      await q?.return?.();
    } catch {}
  }

  // Settings that shape the session (model, project, web access) need a new process.
  async restart() {
    this.grants.clear();
    const q = this.q;
    this.q = null;
    try {
      await q?.return?.();
    } catch {}
    this.turns = [];
    this.busy = false;
  }
}

function prettyTool(name) {
  if (name.startsWith('mcp__azure-devops__')) return 'Checking Azure DevOps';
  if (name === 'mcp__friday__recent_activity') return 'Looking at your recent work';
  if (name === 'mcp__friday__meeting_transcript') return 'Reading the meeting';
  if (name.startsWith('mcp__friday__journal')) return 'Updating your journal';
  if (name === 'Bash') return 'Checking git';
  if (name === 'Read' || name === 'Grep' || name === 'Glob') return 'Reading the code';
  if (name === 'WebSearch' || name === 'WebFetch') return 'Searching the web';
  return 'Working';
}
