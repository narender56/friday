# FRIDAY - architecture

FRIDAY is a small desktop companion. She keeps no knowledge of her own about your work: everything she knows comes from the Claude environment you already have, read live, through the supported Claude Agent SDK.

## What FRIDAY reuses from a Claude Code setup

| Source | Where | How FRIDAY uses it |
|---|---|---|
| Project instructions | `<project>/CLAUDE.md`, `.claude/rules/*` | loaded by the Agent SDK (`settingSources: ['user','project','local']`, `cwd` = the project) |
| Hooks (sandbox guards) | `.claude/settings.json` → `PreToolUse` | loaded the same way: they still guard every tool call FRIDAY's agent makes |
| Auto-memory | `~/.claude/projects/<project-slug>/memory/*.md` | read (never written) and given to the agent as context on each session start |
| Past Claude Code sessions | `~/.claude/projects/<project-slug>/*.jsonl` | the `recent_activity` tool lists recent sessions (first prompt, time) |
| Azure DevOps | MCP server `azure-devops` in `~/.claude.json` (stdio, `npx @azure-devops/mcp <organization>`) | its definition is read from `~/.claude.json` at start-up and passed to the SDK: one definition, never copied into FRIDAY's config |
| Playwright MCP | project `.mcp.json` | deliberately not started (slow, not needed for a voice companion) |
| Git history | the project repo | `recent_activity` tool (`git log` by your git user) and read-only `git` via Bash |

Claude Code's interactive terminal session is **not** reused as an API. The Agent SDK is Claude Code packaged as a library: it is the supported way to run the same harness, with the same instructions, hooks, skills and MCP servers, from another program.

## Shape

```
┌──────────────── Electron main process (Node) ────────────────┐
│  app.js        windows, tray, global shortcuts, login item    │
│  settings.js   JSON settings + safeStorage-encrypted secrets  │
│  brain.js      Agent SDK session: persona, read-only policy,  │
│                streaming, interrupt, conversation resume      │
│  context.js    memory files, recent activity (git, sessions)  │
│  tools.js      FRIDAY's own in-process MCP tools              │
│  asr.js        local Whisper (transformers.js, onnxruntime)   │
│  tts.js        macOS voices (`say`) → WAV, sentence by sentence│
│  mentor.js     local development journal                       │
│  proactive.js  opt-in morning brief (off by default)          │
└───────────────▲───────────────────────────────▲──────────────┘
                │ IPC (contextBridge, no node in renderer)       │
┌───────────────┴──────────┐       ┌────────────┴──────────────┐
│ Orb window (renderer)    │       │ Panel window (renderer)   │
│ mic capture, VAD,        │       │ chat, meeting mode,       │
│ wake word gate, playback │       │ suggestions, settings,    │
│ (AEC on), orb states     │       │ mentor journal            │
└──────────────────────────┘       └───────────────────────────┘
```

## Decisions

1. **Electron, not Tauri.** The Agent SDK, transformers.js and the Azure DevOps MCP are Node; Electron keeps one language and one runtime. Its renderer gives microphone capture with Chromium's echo cancellation (so FRIDAY does not hear herself) and `setSinkId` to send her voice to a chosen output device (meeting mode).
2. **Speech stays on the machine.** The microphone never streams anywhere. A simple voice-activity detector in the renderer cuts speech segments; each short segment is transcribed by Whisper *tiny* locally to check for the wake word; only after the wake word is the command transcribed (Whisper *base*). The model files are downloaded once from Hugging Face into FRIDAY's own data folder. Only the **text** of a request goes to Claude.
3. **A neural voice on the machine.** Kokoro-82M (kokoro-js, q8, in a worker thread) renders each sentence to a WAV as soon as Claude has streamed it, at about 2.5x real time, so she starts speaking about a second after the first sentence and later sentences are ready before the previous one ends. The macOS voices (`say`) stand in while it loads or if it cannot run. kokoro-js is pointed at FRIDAY's own transformers.js 4 (an npm override), which drops the old copy it bundles and that copy's vulnerable `sharp` and `tar`. Playback stops on the hotkey, Escape, the orb, or the wake word.
4. **One persistent Agent SDK session** (streaming input), resumed by id across restarts, so a follow-up question needs no process start-up and keeps the conversation.
5. **FRIDAY acts only with a yes.** Every tool call passes her `PreToolUse` hook first (it runs before, and overrides, any allow rule in the loaded Claude Code settings). Reads go on; anything that acts (commands, files, apps, AppleScript, screen, mouse, keyboard, MCP tools that change something) waits for the user's answer on a panel card or by voice, with "allow for this conversation" per kind of action; a short never list (sudo, erasing disks, keys and passwords, Claude Code's configuration) is refused outright. Screen, mouse and keyboard go through a small Swift helper built on the user's Mac, under macOS's own Accessibility and Screen Recording permissions. A read-only mode keeps her a pure adviser.
6. **Evidence or nothing.** The persona requires her to say where a claim comes from (work item, commit, file, memory) and to say "I don't know" instead of guessing; meeting suggestions follow the same rule.
7. **Meeting mode is opt-in per meeting.** Starting it asks you to confirm that the participants know and that recording or transcription is allowed. Audio is transcribed locally; the transcript stays in memory and is saved only if you click Save. Suggestions are private (on your screen). Her voice reaches a meeting only when you press *Speak* on a suggestion, through the output device you chose (for example a virtual device such as BlackHole selected as the microphone in Teams); Escape stops her at once.
8. **Her own data stays in her own folder** (`~/Library/Application Support/FRIDAY`): settings, the encrypted API key if you use one, the mentor journal, saved meeting notes, the Whisper models. Nothing under `~/.claude` is written.

## Stages

| Stage | State |
|---|---|
| 1 Inspect | this document |
| 2 Desktop companion | orb, tray, shortcuts, wake word, voice, text input, settings |
| 3 Claude integration | Agent SDK session with your project context, memory, Azure DevOps |
| 4 Meeting copilot | local transcript (mic and, with permission, system audio), "help me answer", standup, summary |
| 5 Approved voice | *Speak* on a suggestion, to a chosen output device, interruptible |
| 6 Mentor | journal tool, feedback, learning topic, review of your progress |
