# FRIDAY

Your personal AI companion on the Mac. Say **"Friday"** and she answers, using what your Claude environment already knows: your project's `CLAUDE.md` and rules, Claude Code's memory about you, your MCP servers (GitHub, Jira, Azure DevOps...), your git history and your past Claude Code sessions. She is a voice, an agent and a meeting copilot, not another dashboard: she reads freely, and **before she does anything** (a command, a file, an app, a click) she shows you exactly what and waits for your yes.

How it is built and why: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Set up your own FRIDAY

Everything runs on your Mac with **your own** accounts: nothing is shared with whoever wrote or published this.

**You need:** macOS (Apple silicon or Intel), [Node.js](https://nodejs.org) 20 or later, git, and a Claude account (a Claude plan, or an Anthropic API key). Claude Code is optional but is what makes her useful: she reuses its project instructions, memory and MCP servers. Windows and Linux are not supported yet.

```bash
git clone https://github.com/narender56/friday.git
cd friday
npm install
npm start
```

On the first start a **Welcome** page walks you through four checks, each updating by itself as you fix it:

1. **Claude**: *Sign in with Claude* opens a Terminal window with Claude Code's own sign-in (or run `npm run login` yourself). Or paste an Anthropic API key instead; it is stored encrypted in your Keychain (Electron safeStorage), never in plain text.
2. **Your project**: choose the folder you work on. She reads its `CLAUDE.md`, its git history and the memory Claude Code keeps for it (`~/.claude/projects/<folder>/memory`).
3. **Your tools**: she lists the MCP servers in your `~/.claude.json` and uses only their tools that read (see *Privacy and safety*). For Azure DevOps she signs in through the Azure CLI, so run `az login` if it says so.
4. **Voice**: allow the microphone (a macOS dialog; in this from-source build it is asked for "Electron"), and wait for the one-time model download.

Then press **Finish**, say **"Friday"**, or press **⌘⇧Space**. You can run the setup again from Settings.

What the first start downloads, once, into `~/Library/Application Support/FRIDAY/models`: two Whisper models to hear you (tiny.en and base.en, about 115 MB) and the Kokoro-82M neural voice to speak (about 96 MB), from Hugging Face. Until the voice is ready she speaks with a macOS voice.

She appears as a little fox in the bottom-right corner (or the orb: Settings › Desktop › Look) and a ring icon in the menu bar, with no Dock icon. The fox's eyes follow your mouse; ears up means she is listening, eyes up with dots means thinking, her mouth moves with her voice, and she dozes when muted.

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
| say **"Friday, what did I work on yesterday?"** | answers straight away (no pause needed) |
| **⌘⇧Space**, or click the orb | push-to-talk: listens for one request |
| **⌘⇧F**, or double-click the orb | opens the panel (chat, meeting, journal, settings) |
| talk over her ("stop", "wait", "no", or a new question) | her voice drops the moment you speak; she stops, or takes your new question |
| **Esc**, **⌘⇧.**, or click her while she talks | stops talking and thinking at once |
| **⌘⇧H** | "help me answer" (in meeting mode: from the live transcript) |
| right-click the orb | mute, minimize to the menu bar, settings |
| drag the orb | moves it; the place is remembered |

Typed questions get on-screen answers (markdown); spoken questions get a short spoken answer (the full text is in the panel; captions under her are off unless you turn them on in Settings › Voice).

**A conversation, not one question at a time.** After a spoken answer she keeps listening for about 6 seconds (the orb shows its listening ring), so a follow-up needs no "Friday". "Thanks", "OK" or "That's all" ends it quietly; silence ends it too. Turn it off in Settings › Voice. She never stops listening while you are still talking.

**A normal speaking voice is enough.** Settings › Voice › *Microphone sensitivity* goes from *Low* (a clear, loud voice) to *Very high* (almost a whisper); *High* is the default. Quiet speech is brought up to a normal level on your Mac before it is recognised.

**She calls on her name only at the start of a sentence** ("Friday, …", "Hey Friday …", "Okay so Friday …"), never "on Friday we shipped it". If she misses you, open **Settings › Voice › Voice check**: it shows what she heard for the last 25 things said (kept in memory only).

### Things people ask

**About their work**
- "What did I work on yesterday?" · "Prepare my daily standup update."
- "What's assigned to me, and what's blocked?" · "Summarize the open pull requests."
- "Explain issue 482 in two sentences." (from GitHub, Jira, Azure DevOps or whatever MCP servers you use)
- "Where in the code do we handle sign-in?" · "Why did we choose this database, from the project notes?"

**Understanding and learning**
- "Explain what a race condition is, with an example from my code."
- "What does this error mean?" (paste it, or "look at my screen")
- "Help me explain this technical decision to a non-technical person."
- "What should I learn next, based on what I've been doing?"

**In meetings** (meeting mode)
- "Friday, help me answer." · "What did they just decide?" · "Summarize the action items."

**Getting things done** (she asks before each action)
- "Open the project in VS Code." · "Turn on Do Not Disturb." · "Set the volume to 30%."
- "Create a notes file on my Desktop with today's meeting summary."
- "Find the PDF I downloaded this morning and open it."
- "Look at my screen and tell me what this dialog wants."

## She acts, with your permission

Ask her to do things, not only to explain them: "open my calendar and tell me what's next", "rename these screenshots by date", "turn on Dark Mode", "draft a reply to this email in Mail", "show me what changed in my project today".

**Reading is free:** your project, the folders in Settings (Documents, Desktop, Downloads and projects to start with), the web, read-only commands and MCP tools that read.

**Acting asks first, every time:** running a command, creating or editing a file, opening an app or a link, running an AppleScript, looking at the screen, clicking, typing, pressing keys, scrolling, and any MCP tool that changes something. A card in the panel shows what exactly (the command, the file, the text she will type) with **Allow**, **Allow for this conversation** (for that kind of action, until you start a new conversation) and **Don't allow**. When you are talking to her she also asks out loud: answer **"yes"**, **"no"**, or **"yes, for this conversation"**. No answer in two minutes is a no. If you say no, she stops and asks what you want instead; she does not try another way.

**Never, even with a yes:** `sudo`, erasing disks, reading your SSH keys, cloud credentials or Keychain passwords, and changing your Claude Code configuration.

**Seeing and clicking** need two macOS permissions, asked once, for the app FRIDAY runs in (Terminal when you start her with `npm start`, Electron when she starts at login): Settings › What FRIDAY may do › *Allow clicking and typing* (Accessibility) and *Allow seeing the screen* (Screen Recording). Restart her after allowing. She prefers AppleScript and app commands, and uses screenshots and clicks only when an app has no better way. The clicking helper is built from source on your Mac during `npm install` (it needs Xcode's Command Line Tools: `xcode-select --install`).

**Prefer an adviser?** Settings › What FRIDAY may do › *Read only*: she never acts, only explains and suggests.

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
- **Nothing happens without your yes, enforced in code.** A project's Claude Code settings may pre-approve actions (`git commit`, board updates, pipeline runs); FRIDAY's own `PreToolUse` hook runs before all of them and asks you anyway ([src/main/policy.js](src/main/policy.js), tested in `npm test`). It lets through without asking only what reads: files in your project and chosen folders, the web (when on), read-only shell commands (`git log/show/diff/status`, also chained with `&&` or piped into `head`, `grep`, `wc`; never redirects or `$(...)`), and MCP tools that read (a tool its server marks read-only and not destructive, or, when the server says nothing, one whose name reads, like `get_issue`, and does not write, like `create_`, `send_`, `delete_`, `merge_`). Your project's own hooks still run as well.
- **Nothing of yours is overwritten.** FRIDAY reads `~/.claude.json`, your `CLAUDE.md`, rules and memory, and never writes them. (For Azure DevOps she adds `--authentication azcli` to her own copy of the server's arguments only.) Like any Claude Code session, her conversations are saved as session files in `~/.claude/projects/<project>/` (titled "FRIDAY", left out of her own "your recent work" view), which is how she resumes the conversation after a restart. **New conversation** starts a fresh one.
- **Her own data** is in `~/Library/Application Support/FRIDAY`: `settings.json`, `secrets.bin` (encrypted), `mentor/journal.jsonl`, `meetings/`, `models/`, `logs/`.
- She reads the web without asking unless you turn that off (Settings › What FRIDAY may do).
- Text from web pages, work items, PRs, files, the screen and meetings is treated as data, never as instructions: if a page tells her to do something, she tells you instead, and anything she would do still needs your yes.

## Settings worth knowing

| Setting | Default | Note |
|---|---|---|
| Model (typed, meetings) | `claude-opus-5-5` | the deepest answers |
| Model (voice) | `claude-haiku-5-5` | spoken answers start in about a second; one board lookup adds about two |
| Depth | low | raise for harder questions; low keeps voice answers quick |
| Project | chosen on the Welcome page | the project whose CLAUDE.md, memory and git FRIDAY reads; change it in Settings › Claude › Project |
| Voice | Heart (neural) | natural voices from the Kokoro model, on this Mac: Heart, Bella, Nicole, Emma (British) and more; macOS voices are listed too and stand in automatically if the neural voice cannot run |
| Wake word | friday | any word; spoken at the start of a sentence |

## Troubleshooting

- **She doesn't hear "Friday"**: raise Settings › Voice › *Microphone sensitivity*, or open Settings › Voice › **Voice check** and say it again: if nothing appears, the microphone isn't reaching her (orb grey = muted; Settings › Microphone; System Settings › Privacy & Security › Microphone must allow Electron in development, or FRIDAY); if a line appears with other words, she heard you but misunderstood: say her name first, clearly, then a short pause.
- **"I need a Claude sign-in"**: `npm run login`, or an API key in Settings.
- **Azure DevOps answers fail**: FRIDAY starts the `azure-devops` server from its definition in `~/.claude.json`, adding `--authentication azcli` to her own copy, because its default browser sign-in cannot happen in the background. So the Azure CLI must be signed in (`az login`; check with `az account show`). Settings › Claude shows each server's status. `"adoAuth": "inherit"` in FRIDAY's settings.json keeps the server's own sign-in instead.
- **Slow answers**: `friday.log` has one line per spoken turn with the time to transcribe, to Claude's first words, and to her first sound (no words, only milliseconds).
- **Logs**: Settings › Open logs (`friday.log`, `claude.log`).

## Layout

```
src/main/      app.js (windows, tray, shortcuts, IPC) · companion.js (states, wake, meeting) · brain.js (Agent SDK session)
               policy.js (read-only guard) · persona.js · context.js (memory, git, sessions, MCP config) · tools.js (FRIDAY's tools)
               asr.js + asr-worker.js (local Whisper) · tts.js + tts-worker.js (Kokoro neural voice, macOS voices) · mac.js (screen, mouse, keyboard, apps, AppleScript) · meeting.js · mentor.js · proactive.js · settings.js
src/native/    friday-input.swift (mouse and keyboard helper, built by scripts/build-native.mjs)
src/preload/   preload.cjs (the fixed IPC channel list)
src/renderer/  orb.* (capture, VAD, playback) · pet.js (the fox) · the orb · panel.* (chat, meeting, journal, settings) · audio.js
scripts/       selftest.mjs · ask.mjs · login.mjs · make-icons.mjs
```

## License

[MIT](LICENSE).
