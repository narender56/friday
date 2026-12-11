# FRIDAY

Your personal AI companion on the Mac. Say **"Friday"** and she answers, using what your Claude environment already knows: your project's `CLAUDE.md` and rules, Claude Code's memory about you, your Azure DevOps board, your git history and your past Claude Code sessions. She is a voice and a meeting copilot, not another dashboard, and she never changes anything: she reads, explains, suggests, and tells you which Claude Code command does the work.

How it is built and why: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Install

Requires macOS (Apple silicon or Intel), Node 20 or later, and git.

```bash
cd ~/projects/friday
npm install
npm run login        # once: Claude Code's own sign-in, a browser window opens
npm start
```

`npm run login` signs in the Claude runtime FRIDAY uses (the Claude Agent SDK, which is Claude Code as a library). Your Claude desktop app's sign-in is not shared with it. Instead of signing in you can paste an Anthropic API key in **Settings › Claude**; it is stored encrypted in your Keychain (Electron safeStorage), never in a file in plain text.

On the first start FRIDAY:

- asks for the **microphone** (macOS dialog),
- downloads her models once from Hugging Face into `~/Library/Application Support/FRIDAY/models`: two Whisper models to hear you (tiny.en and base.en, about 115 MB) and the Kokoro-82M neural voice to speak (about 96 MB). Until the voice is ready she speaks with a macOS voice,
- appears as a little fox in the bottom-right corner (or the orb: Settings › Desktop › Look) and a ring icon in the menu bar. She has no Dock icon. The fox's eyes follow your mouse; ears up means she is listening, eyes up with dots means thinking, her mouth moves with her voice, and she dozes when muted.

Check the setup any time:

```bash
npm test                                   # the logic checks (policy, wake word, speech text, stores)
npm run auth-status                        # is the Claude runtime signed in?
npm run ask -- "What did I work on yesterday?"   # one question through the same Claude session setup, in the terminal
```

## Use

| You | FRIDAY |
|---|---|
| say **"Friday"** | "Yes?" and listens for one request |
| say **"Friday, what did we implement yesterday?"** | answers straight away (no pause needed) |
| **⌘⇧Space**, or click the orb | push-to-talk: listens for one request |
| **⌘⇧F**, or double-click the orb | opens the panel (chat, meeting, journal, settings) |
| **Esc**, **⌘⇧.**, click the orb while she talks, or "Friday, stop" | stops talking and thinking at once |
| **⌘⇧H** | "help me answer" (in meeting mode: from the live transcript) |
| right-click the orb | mute, minimize to the menu bar, settings |
| drag the orb | moves it; the place is remembered |

Typed questions get on-screen answers (markdown); spoken questions get a short spoken answer and a caption under the orb.

**A conversation, not one question at a time.** After a spoken answer she keeps listening for about 6 seconds (the orb shows its listening ring), so a follow-up needs no "Friday". "Thanks", "OK" or "That's all" ends it quietly; silence ends it too. Turn it off in Settings › Voice. She never stops listening while you are still talking.

**She calls on her name only at the start of a sentence** ("Friday, …", "Hey Friday …", "Okay so Friday …"), never "on Friday we shipped it". If she misses you, open **Settings › Voice › Voice check**: it shows what she heard for the last 25 things said (kept in memory only).

Things to try: "Explain work item 12345", "What's blocking me?", "Prepare my daily update", "Help me answer the PO: why did we change the login flow?", "Explain what this developer means by optimistic updates", "Help me understand why we proxy the session endpoints".

## Meeting mode

Panel › **Meeting**. Name the meeting, tick that **the participants know FRIDAY is transcribing and that it is allowed** (required every time), and optionally **also transcribe the meeting audio**, which captures what others say through macOS screen and system audio recording (asked once). Then:

- the transcript appears live, labelled **Me** (your microphone) and **Others** (the meeting audio). It is transcribed on your Mac and kept in memory only; **Save transcript** writes it to `~/Library/Application Support/FRIDAY/meetings/`.
- **Help me answer** (or say quietly "Friday, help me answer", or ⌘⇧H): she finds the last question aimed at you, looks up the facts (work items, commits, code) and shows a suggested answer **only on your screen**, with the evidence under *Why*. You decide what to say.
- **Summarize** gives decisions, action items (yours marked) and open questions; **Standup** prepares Yesterday / Today / Blockers from your commits and board.
- No audio? Paste a transcript or notes under *No audio? Paste a transcript*.

**Approved voice (she speaks in the meeting).** Install a virtual audio device such as [BlackHole](https://existential.audio/blackhole/) (`brew install blackhole-2ch`), choose it in **Settings › Meeting voice**, and select it as the microphone in Teams or Zoom (a Multi-Output or aggregate device lets you keep your own mic too). Tick **Approved voice** in the meeting tab: each suggestion then has a **Speak in meeting** button. She speaks **only when you press it**, and Esc stops her instantly.

## Mentor

Panel › **Journal**. As you work together, FRIDAY notes strengths, gaps, topics to study, feedback and wins (she tells you when she adds one; you can delete any). **Review my progress** gives an honest review from the journal and your recent work; **Today's learning topic** picks one topic with a 20-minute exercise; **Feedback on my last meeting answer** reviews how you came across. She is told not to flatter you and to disagree when the evidence says so.

## Proactive (off by default)

Settings › Proactive: a weekday **morning brief** notification at a time you choose, and a **daily learning topic** after lunch. Each is one silent notification; she does the work only when you click it. She never speaks unprompted.

## Privacy and safety

- **The microphone never streams anywhere.** Speech is cut into segments on your Mac; Whisper checks short ones for the wake word locally. Her voice is rendered on your Mac too. Only the **text** of a request you make goes to Claude.
- **Read-only, enforced in code.** Your project's settings pre-approve writes (`git commit`, `az boards`, pipeline runs). FRIDAY adds a `PreToolUse` hook that refuses every write anyway: only Read, Grep, Glob, read-only `git`, the project's read-only status tools and read-only Azure DevOps tools pass ([src/main/policy.js](src/main/policy.js), tested in `npm test`). Your project's own hooks (the sandbox guards) still run as well.
- **Nothing of yours is overwritten.** FRIDAY reads `~/.claude.json`, your `CLAUDE.md`, rules and memory, and never writes them. Like any Claude Code session, her conversations are saved as session files in `~/.claude/projects/<project>/` (titled "FRIDAY", left out of her own "your recent work" view), which is how she resumes the conversation after a restart. **New conversation** starts a fresh one.
- **Her own data** is in `~/Library/Application Support/FRIDAY`: `settings.json`, `secrets.bin` (encrypted), `mentor/journal.jsonl`, `meetings/`, `models/`, `logs/`.
- Web search is off unless you turn it on.
- Text from work items, PRs, files and meetings is treated as data, never as instructions.

## Settings worth knowing

| Setting | Default | Note |
|---|---|---|
| Model (typed, meetings) | `claude-opus-5-5` | the deepest answers |
| Model (voice) | `claude-haiku-5-5` | spoken answers start in about a second; one board lookup adds about two |
| Depth | low | raise for harder questions; low keeps voice answers quick |
| Project | your home folder until you choose one | the project whose CLAUDE.md, memory and git FRIDAY reads: set it once in Settings › Claude › Project |
| Voice | Heart (neural) | natural voices from the Kokoro model, on this Mac: Heart, Bella, Nicole, Emma (British) and more; macOS voices are listed too and stand in automatically if the neural voice cannot run |
| Wake word | friday | any word; spoken at the start of a sentence |

## Troubleshooting

- **She doesn't hear "Friday"**: open Settings › Voice › **Voice check** and say it again: if nothing appears, the microphone isn't reaching her (orb grey = muted; Settings › Microphone; System Settings › Privacy & Security › Microphone must allow Electron in development, or FRIDAY); if a line appears with other words, she heard you but misunderstood: say her name first, clearly, then a short pause.
- **"I need a Claude sign-in"**: `npm run login`, or an API key in Settings.
- **Azure DevOps answers fail**: FRIDAY starts the `azure-devops` server from its definition in `~/.claude.json`, adding `--authentication azcli` to her own copy, because its default browser sign-in cannot happen in the background. So the Azure CLI must be signed in (`az login`; check with `az account show`). Settings › Claude shows each server's status. `"adoAuth": "inherit"` in FRIDAY's settings.json keeps the server's own sign-in instead.
- **Slow answers**: `friday.log` has one line per spoken turn with the time to transcribe, to Claude's first words, and to her first sound (no words, only milliseconds).
- **Logs**: Settings › Open logs (`friday.log`, `claude.log`).

## Layout

```
src/main/      app.js (windows, tray, shortcuts, IPC) · companion.js (states, wake, meeting) · brain.js (Agent SDK session)
               policy.js (read-only guard) · persona.js · context.js (memory, git, sessions, MCP config) · tools.js (FRIDAY's tools)
               asr.js + asr-worker.js (local Whisper) · tts.js + tts-worker.js (Kokoro neural voice, macOS voices) · meeting.js · mentor.js · proactive.js · settings.js
src/preload/   preload.cjs (the fixed IPC channel list)
src/renderer/  orb.* (capture, VAD, playback, the orb) · panel.* (chat, meeting, journal, settings) · audio.js
scripts/       selftest.mjs · ask.mjs · login.mjs · make-icons.mjs
```
