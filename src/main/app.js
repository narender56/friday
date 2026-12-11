// FRIDAY: the Electron entry point. Windows, tray, global shortcuts, permissions, IPC.
import { app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, nativeImage, screen, session, safeStorage, systemPreferences, desktopCapturer, Notification, shell, dialog } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Settings } from './settings.js';
import { Brain } from './brain.js';
import { Asr } from './asr.js';
import { Speaker, listVoices, pickVoice, NEURAL_VOICES, DEFAULT_VOICE } from './tts.js';
import { Mentor } from './mentor.js';
import { Meeting } from './meeting.js';
import { Companion, ACKS } from './companion.js';
import { Proactive } from './proactive.js';
import { readMemory, userMcpServers } from './context.js';
import * as mac from './mac.js';

const run = promisify(execFile);

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const rendererDir = path.join(root, 'src', 'renderer');

app.setName('FRIDAY');
// --snapshot <dir>: start with a throwaway data folder and the mic off, save PNGs of both
// windows, quit. Used to check the UI without touching the real setup or the screen.
const snapIdx = process.argv.indexOf('--snapshot');
const SNAPSHOT = snapIdx > -1 ? process.argv[snapIdx + 1] : null;
if (SNAPSHOT) {
  const tmp = fs.mkdtempSync(path.join(app.getPath('temp'), 'friday-snap-'));
  fs.writeFileSync(path.join(tmp, 'settings.json'), JSON.stringify({ micMuted: true }));
  app.setPath('userData', tmp);
} else if (!app.requestSingleInstanceLock()) app.quit();

// An app started from Finder or at login gets a bare PATH; the MCP servers (npx) and git
// need the user's own. Read it once from their login shell.
function adoptLoginShellPath() {
  try {
    const shellBin = process.env.SHELL || '/bin/zsh';
    const out = execFileSync(shellBin, ['-ilc', 'printf "__P__%s__P__" "$PATH"'], { timeout: 5000, encoding: 'utf8' });
    const m = out.match(/__P__(.*)__P__/);
    if (m?.[1]) process.env.PATH = m[1];
  } catch {}
}

let settings, brain, asr, speaker, mentor, meeting, companion, proactive, orb, panel, tray;
const dataDir = () => app.getPath('userData');
const logDir = () => path.join(dataDir(), 'logs');

function log(line) {
  try {
    fs.appendFileSync(path.join(logDir(), 'friday.log'), `${new Date().toISOString()} ${line}\n`);
  } catch {}
}

// --- windows -------------------------------------------------------------------------
const ORB_W = 240;
const ORB_H = 230;

function createOrb() {
  const { workArea } = screen.getPrimaryDisplay();
  const pos = settings.get('orbPosition') || { x: workArea.x + workArea.width - ORB_W - 24, y: workArea.y + workArea.height - ORB_H - 24 };
  orb = new BrowserWindow({
    width: ORB_W,
    height: ORB_H,
    x: pos.x,
    y: pos.y,
    frame: false,
    transparent: true,
    resizable: false,
    hasShadow: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    fullscreenable: false,
    focusable: true,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: { preload: path.join(root, 'src', 'preload', 'preload.cjs'), contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  orb.setAlwaysOnTop(true, 'floating');
  orb.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  orb.loadFile(path.join(rendererDir, 'orb.html'));
  // The pet's eyes follow the mouse: the cursor position, relative to her, ten times a second.
  const gazeTimer = setInterval(() => {
    if (!orb || orb.isDestroyed() || !orb.isVisible() || settings.get('avatar') === 'orb') return;
    const p = screen.getCursorScreenPoint();
    const b = orb.getBounds();
    const dx = (p.x - (b.x + b.width / 2)) / 400;
    const dy = (p.y - (b.y + 80)) / 400;
    orb.webContents.send('cursor', { x: Math.max(-1, Math.min(1, dx)), y: Math.max(-1, Math.min(1, dy)) });
  }, 100);
  orb.on('closed', () => clearInterval(gazeTimer));
  orb.once('ready-to-show', () => {
    orb.setIgnoreMouseEvents(true, { forward: true }); // until the pointer is over the orb
    orb.showInactive();
  });
  orb.on('moved', () => {
    const [x, y] = orb.getPosition();
    settings.update({ orbPosition: { x, y } });
  });
  orb.on('closed', () => (orb = null));
}

function createPanel() {
  panel = new BrowserWindow({
    width: 460,
    height: 680,
    minWidth: 380,
    minHeight: 480,
    show: false,
    frame: false,
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 14, y: 14 },
    transparent: true,
    vibrancy: 'under-window',
    visualEffectState: 'active',
    backgroundColor: '#00000000',
    webPreferences: { preload: path.join(root, 'src', 'preload', 'preload.cjs'), contextIsolation: true, sandbox: true },
  });
  panel.loadFile(path.join(rendererDir, 'panel.html'));
  panel.on('close', (e) => {
    if (!app.quitting) {
      e.preventDefault();
      panel.hide();
    }
  });
}

function showPanel(tab) {
  if (!panel) createPanel();
  const place = () => {
    if (orb && !panel.isVisible()) {
      const b = orb.getBounds();
      const { workArea } = screen.getDisplayMatching(b);
      const [w, h] = panel.getSize();
      const x = Math.min(Math.max(workArea.x, b.x + b.width / 2 - w / 2), workArea.x + workArea.width - w);
      const y = Math.min(Math.max(workArea.y, b.y - h - 8), workArea.y + workArea.height - h);
      panel.setPosition(Math.round(x), Math.round(y));
    }
    panel.show();
    panel.focus();
    if (tab) panel.webContents.send('panel:tab', tab);
  };
  if (panel.webContents.isLoading()) panel.webContents.once('did-finish-load', place);
  else place();
}

function toggleOrb() {
  if (!orb) return createOrb();
  if (orb.isVisible()) orb.hide();
  else orb.showInactive();
  buildTray();
}

const toWindows = (ch, ...a) => {
  for (const w of [orb, panel]) if (w && !w.isDestroyed()) w.webContents.send(ch, ...a);
};

// --- tray & shortcuts ---------------------------------------------------------------------
function buildTray() {
  if (!tray) {
    const img = nativeImage.createFromPath(path.join(root, 'assets', 'trayTemplate.png'));
    img.setTemplateImage(true);
    tray = new Tray(img);
    tray.setToolTip('FRIDAY');
  }
  const muted = settings.get('micMuted');
  const hk = settings.get('hotkeys');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `FRIDAY: ${companion?.state || 'starting'}`, enabled: false },
      { type: 'separator' },
      { label: 'Talk to FRIDAY', accelerator: hk.activate, click: () => companion.listen() },
      { label: 'Open panel', accelerator: hk.panel, click: () => showPanel('chat') },
      { label: orb?.isVisible() ? 'Hide orb' : 'Show orb', click: toggleOrb },
      { label: muted ? 'Unmute microphone' : 'Mute microphone', click: () => companion.setMuted(!muted) },
      { type: 'separator' },
      { label: meeting.active ? 'Meeting mode (on)' : 'Meeting mode...', click: () => showPanel('meeting') },
      { label: 'Daily standup update', click: () => (showPanel('meeting'), companion.standup()) },
      { label: 'Development journal', click: () => showPanel('journal') },
      { label: 'Settings', click: () => showPanel('settings') },
      { type: 'separator' },
      { label: 'Quit FRIDAY', role: 'quit' },
    ]),
  );
}

function registerShortcuts() {
  globalShortcut.unregisterAll();
  const hk = settings.get('hotkeys');
  const reg = (acc, fn) => {
    try {
      if (acc && !globalShortcut.register(acc, fn)) log(`shortcut taken by another app: ${acc}`);
    } catch (e) {
      log(`bad shortcut ${acc}: ${e.message}`);
    }
  };
  reg(hk.activate, () => {
    if (orb && !orb.isVisible()) orb.showInactive();
    if (companion.state === 'listening') companion.listenTimeout();
    else companion.listen();
  });
  reg(hk.panel, () => (panel?.isVisible() && panel.isFocused() ? panel.hide() : showPanel()));
  reg(hk.stop, () => companion.stop());
  reg(hk.helpAnswer, () => {
    showPanel(meeting.active ? 'meeting' : 'chat');
    companion.helpAnswer();
  });
}

// --- permissions -------------------------------------------------------------------------------
function setupPermissions() {
  const ours = (wc) => wc && [orb?.webContents, panel?.webContents].includes(wc);
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(ours(wc) && ['media', 'display-capture'].includes(permission)));
  session.defaultSession.setPermissionCheckHandler((wc, permission) => ours(wc) && ['media', 'display-capture'].includes(permission));
  // Meeting mode's system audio: the whole system's sound through ScreenCaptureKit (macOS asks once).
  session.defaultSession.setDisplayMediaRequestHandler(async (_req, cb) => {
    try {
      const [screenSource] = await desktopCapturer.getSources({ types: ['screen'] });
      cb({ video: screenSource, audio: 'loopback' });
    } catch (e) {
      log(`system audio refused: ${e.message}`);
      cb({});
    }
  });
}

// --- voice ----------------------------------------------------------------------------------------------
async function configureVoice(s) {
  const v = s.voice || DEFAULT_VOICE;
  speaker.configure({ voice: v.startsWith('kokoro:') ? v : await pickVoice(v), systemVoice: await pickVoice(''), rate: s.rate });
  speaker.prerender(ACKS);
}

// --- start at login ---------------------------------------------------------------------------------
// A packaged app is a login item. Run from source (npm start) it is Electron plus this folder,
// which a login item cannot express, so it gets a per-user LaunchAgent instead (removed when off).
function setOpenAtLogin(on) {
  if (app.isPackaged) return app.setLoginItemSettings({ openAtLogin: on });
  const plist = path.join(app.getPath('home'), 'Library', 'LaunchAgents', 'com.friday.companion.plist');
  if (!on) return fs.rmSync(plist, { force: true });
  const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  fs.mkdirSync(path.dirname(plist), { recursive: true });
  fs.writeFileSync(
    plist,
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.friday.companion</string>
  <key>ProgramArguments</key><array><string>${xml(process.execPath)}</string><string>${xml(root)}</string></array>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Interactive</string>
</dict></plist>
`,
  );
}

// --- sign-in -------------------------------------------------------------------------------------
function claudeBinary() {
  return path.join(root, 'node_modules', '@anthropic-ai', `claude-agent-sdk-${process.platform}-${process.arch}`, 'claude');
}

function openLoginTerminal() {
  const script = path.join(dataDir(), 'sign-in.command');
  fs.writeFileSync(
    script,
    `#!/bin/zsh\necho "FRIDAY uses Claude Code's sign-in. Choose your Claude account in the browser that opens."\n"${claudeBinary()}" auth login\necho\n"${claudeBinary()}" auth status\necho "\\nDone. You can close this window; FRIDAY picks it up on your next question."\n`,
    { mode: 0o700 },
  );
  shell.openPath(script);
}

// --- first-run setup ------------------------------------------------------------------------------
// Everything the Welcome page shows, checked live (it is asked again every few seconds while open).
async function setupStatus() {
  const s = settings.get();
  const out = { setupDone: s.setupDone };
  try {
    const { stdout } = await run(claudeBinary(), ['auth', 'status'], { timeout: 10000 });
    const j = JSON.parse(stdout);
    out.claude = { loggedIn: Boolean(j.loggedIn), method: j.authMethod, hasApiKey: settings.hasSecret('anthropicApiKey') };
  } catch {
    out.claude = { loggedIn: false, method: 'unknown', hasApiKey: settings.hasSecret('anthropicApiKey') };
  }
  const dir = s.projectDir;
  out.project = {
    dir,
    isHome: path.resolve(dir) === app.getPath('home'),
    exists: fs.existsSync(dir),
    hasClaudeMd: fs.existsSync(path.join(dir, 'CLAUDE.md')) || fs.existsSync(path.join(dir, '.claude', 'CLAUDE.md')),
    isGit: fs.existsSync(path.join(dir, '.git')),
    memoryFiles: readMemory(dir).files.length,
  };
  const servers = userMcpServers(s.excludeMcpServers, { adoAuth: s.adoAuth });
  out.tools = { servers: Object.keys(servers), connected: (brain.status.mcp || []).filter((m) => m.name !== 'friday').map((m) => ({ name: m.name, status: m.status })) };
  const hasAdo = Object.values(servers).some((c) => (c.args || []).some((a) => String(a).startsWith('@azure-devops/mcp')));
  if (hasAdo && s.adoAuth === 'azcli') {
    try {
      const { stdout } = await run('az', ['account', 'show', '--query', 'user.name', '-o', 'tsv'], { timeout: 8000 });
      out.tools.azure = { signedIn: Boolean(stdout.trim()), user: stdout.trim() };
    } catch {
      out.tools.azure = { signedIn: false };
    }
  }
  out.voice = {
    mic: process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('microphone') : 'granted',
    ears: asr.ready,
    neural: speaker.neural.ready,
    neuralFailed: speaker.neural.failed,
  };
  return out;
}

// --- IPC -------------------------------------------------------------------------------------------
function setupIpc() {
  ipcMain.handle('settings:get', () => ({ ...settings.get(), hasApiKey: settings.hasSecret('anthropicApiKey') }));
  ipcMain.handle('settings:update', async (_e, patch) => {
    const before = settings.get();
    const s = settings.update(patch);
    if (patch.hotkeys) registerShortcuts();
    if ('openAtLogin' in patch) setOpenAtLogin(Boolean(patch.openAtLogin));
    if (patch.voice !== undefined || patch.rate) await configureVoice(s);
    if (['model', 'effort', 'projectDir', 'allowWeb', 'excludeMcpServers', 'actionMode', 'readFolders'].some((k) => k in patch && JSON.stringify(patch[k]) !== JSON.stringify(before[k]))) {
      if ('projectDir' in patch) settings.update({ sessionId: null });
      await brain.restart();
    }
    toWindows('settings', s);
    buildTray();
    return s;
  });
  ipcMain.handle('voices:list', async () => ({
    neural: NEURAL_VOICES,
    neuralReady: speaker.neural.ready,
    neuralFailed: speaker.neural.failed,
    system: await listVoices(),
    current: settings.get('voice') || DEFAULT_VOICE,
  }));
  ipcMain.handle('status:get', () => ({ ...brain.status, asrReady: asr.ready, meeting: meeting.state(), hasApiKey: settings.hasSecret('anthropicApiKey'), state: companion.state }));
  ipcMain.handle('auth:set-key', async (_e, key) => {
    if (typeof key !== 'string' || !/^sk-ant-[\w-]{20,}$/.test(key.trim())) throw new Error('That does not look like an Anthropic API key (sk-ant-...).');
    settings.setSecret('anthropicApiKey', key.trim());
    await brain.restart();
    return true;
  });
  ipcMain.handle('auth:clear-key', async () => {
    settings.setSecret('anthropicApiKey', null);
    await brain.restart();
    return true;
  });
  ipcMain.handle('auth:open-login', () => openLoginTerminal());
  ipcMain.handle('setup:status', () => setupStatus());
  ipcMain.on('approval:answer', (_e, { id, answer }) => companion.answerApproval(id, ['allow', 'allow-session', 'deny'].includes(answer) ? answer : 'deny'));
  ipcMain.handle('perm:status', () => mac.access());
  ipcMain.handle('perm:open', async (_e, which) => {
    if (which === 'accessibility') await mac.askAccessibility();
    if (mac.PANES[which]) await shell.openExternal(mac.PANES[which]);
  });
  ipcMain.handle('setup:choose-project', async () => {
    const r = await dialog.showOpenDialog(panel, { title: 'Your project', message: 'The folder FRIDAY reads: its CLAUDE.md, git history and Claude Code memory.', properties: ['openDirectory'], defaultPath: settings.get('projectDir') });
    if (r.canceled || !r.filePaths[0]) return setupStatus();
    settings.update({ projectDir: r.filePaths[0], sessionId: null });
    await brain.restart();
    toWindows('settings', settings.get());
    return setupStatus();
  });
  ipcMain.handle('setup:done', () => {
    settings.update({ setupDone: true });
    brain.start().catch((e) => log(`brain start: ${e.message}`));
    return true;
  });
  const TYPED_CHANNELS = new Set(['text', 'meeting-suggest', 'meeting-summary', 'meeting-explain', 'standup']);
  ipcMain.handle('chat:send', (_e, text, channel = 'text') => companion.typed(String(text).slice(0, 40000), TYPED_CHANNELS.has(channel) ? channel : 'text'));
  ipcMain.handle('chat:reset', () => brain.reset());
  ipcMain.handle('meeting:start', (_e, opts) => {
    meeting.start(opts);
    if (opts.systemAudio) orb?.webContents.send('system-audio', true);
    return meeting.state();
  });
  ipcMain.handle('meeting:stop', () => {
    meeting.stop();
    orb?.webContents.send('system-audio', false);
    return meeting.state();
  });
  ipcMain.handle('meeting:save', (_e, extra) => meeting.save(extra));
  ipcMain.handle('meeting:transcript', () => meeting.lines);
  ipcMain.handle('journal:list', () => mentor.list(3650));
  ipcMain.handle('journal:remove', (_e, at) => mentor.remove(at));
  ipcMain.handle('app:open-path', (_e, which) => shell.openPath(which === 'data' ? dataDir() : which === 'logs' ? logDir() : path.join(dataDir(), 'meetings')));

  ipcMain.on('audio:segment', (_e, seg) => {
    if (!(seg?.pcm instanceof Float32Array)) return;
    companion.segment(seg).catch((err) => log(`segment: ${err.stack || err}`));
  });
  ipcMain.on('audio:idle', () => companion.audioIdle());
  ipcMain.on('audio:speech', (_e, on) => companion.speech(Boolean(on)));
  ipcMain.handle('voice:log', () => companion.voiceLog || []);
  ipcMain.on('audio:error', (_e, msg) => {
    log(`audio: ${msg}`);
    toWindows('ui', 'caption', { who: 'friday', text: msg });
  });
  ipcMain.on('capture:timeout', () => companion.listenTimeout());
  ipcMain.on('orb:move', (_e, { dx, dy }) => {
    if (!orb) return;
    const [x, y] = orb.getPosition();
    orb.setPosition(Math.round(x + dx), Math.round(y + dy));
  });
  ipcMain.on('orb:hit', (_e, inside) => orb?.setIgnoreMouseEvents(!inside, { forward: true }));
  ipcMain.on('orb:click', () => (companion.state === 'speaking' || companion.state === 'thinking' ? companion.stop() : companion.listen()));
  ipcMain.on('orb:dblclick', () => showPanel('chat'));
  ipcMain.on('orb:menu', () => tray && orb && Menu.buildFromTemplate([
    { label: 'Open panel', click: () => showPanel('chat') },
    { label: settings.get('micMuted') ? 'Unmute microphone' : 'Mute microphone', click: () => companion.setMuted(!settings.get('micMuted')) },
    { label: 'Minimize to menu bar', click: toggleOrb },
    { label: 'Settings', click: () => showPanel('settings') },
  ]).popup({ window: orb }));
  ipcMain.on('companion:listen', () => companion.listen());
  ipcMain.on('companion:stop', () => companion.stop());
  ipcMain.on('companion:mute', (_e, m) => companion.setMuted(Boolean(m)));
  ipcMain.on('companion:help-answer', () => companion.helpAnswer());
  ipcMain.on('companion:standup', () => companion.standup());
  ipcMain.on('companion:summary', () => companion.meetingSummary());
  ipcMain.on('companion:speak-meeting', (_e, text) => companion.speakInMeeting(String(text).slice(0, 4000)));
  ipcMain.on('panel:show', (_e, tab) => showPanel(tab));
  ipcMain.on('voice:test', () => speaker.say("Hi, I'm FRIDAY. This is how I sound. Say my name whenever you need me."));
}

// --- start ------------------------------------------------------------------------------------------
app.whenReady().then(async () => {
  adoptLoginShellPath();
  fs.mkdirSync(logDir(), { recursive: true });
  if (process.platform === 'darwin') app.dock?.hide();

  settings = new Settings(dataDir(), safeStorage);
  mentor = new Mentor(dataDir());
  meeting = new Meeting(dataDir());
  brain = new Brain({ settings, mentor, meeting, logDir: logDir() });
  // The models are large and the same for every run: always FRIDAY's real folder (also in --snapshot).
  asr = new Asr(path.join(app.getPath('appData'), 'FRIDAY', 'models'));
  speaker = new Speaker({ modelsDir: path.join(app.getPath('appData'), 'FRIDAY', 'models') });
  await configureVoice(settings.get());
  // The neural voice loads in a few seconds; until then the macOS voice stands in.
  speaker.on('neural-ready', () => {
    log('neural voice ready');
    speaker.prerender(ACKS);
  });
  companion = new Companion({ settings, brain, asr, speaker, meeting });
  if (settings.get('openAtLogin') && !SNAPSHOT) setOpenAtLogin(true);

  setupPermissions();
  setupIpc();
  if (!SNAPSHOT && process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('microphone') !== 'granted') {
    await systemPreferences.askForMediaAccess('microphone');
  }
  createOrb();
  createPanel();
  buildTray();
  registerShortcuts();

  companion.on('state', (s) => (toWindows('state', s), buildTray()));
  companion.on('capture', (mode) => orb?.webContents.send('capture', mode));
  companion.on('duck', (on) => orb?.webContents.send('audio:duck', on));
  companion.on('mic', (on) => toWindows('mic', on));
  companion.on('ui', (kind, payload) => {
    toWindows('ui', kind, payload);
    if (kind === 'approval' && (['shell', 'files', 'script'].includes(payload.category) || payload.category.startsWith('tool:') || companion.lastChannel !== 'voice')) showPanel('chat');
  });
  companion.on('timing', (line) => log(line));
  brain.on('status', (s) => toWindows('status', s));
  meeting.on('line', (l) => toWindows('meeting:line', l));
  meeting.on('state', (s) => (toWindows('meeting:state', s), buildTray()));
  speaker.on('clip', ({ wav, target, gen }) => {
    const deviceId = target === 'meeting' ? settings.get('meetingOutputDeviceId') || 'default' : 'default';
    orb?.webContents.send('play', { wav, deviceId, gen });
  });
  speaker.on('stop', () => orb?.webContents.send('audio:stop'));
  speaker.on('error', (e) => log(`tts: ${e.message}`));
  asr.on('progress', (p) => toWindows('asr:progress', p));
  asr.on('ready', () => toWindows('asr:progress', { done: true }));
  asr.on('error', (e) => log(`asr: ${e.message}`));
  asr.warm();

  proactive = new Proactive({
    settings,
    notify: ({ title, body, onClick }) => {
      const n = new Notification({ title, body, silent: true });
      n.on('click', onClick);
      n.show();
    },
    run: (kind) => {
      showPanel(kind === 'standup' ? 'meeting' : 'chat');
      if (kind === 'standup') companion.standup();
      else companion.typed('Pick one learning topic for me today. Base it on my development journal (journal_read) and my recent work (recent_activity), explain in three sentences why it matters for my work now, and give me one 20-minute exercise.');
    },
  });

  if (SNAPSHOT) return snapshot(SNAPSHOT);
  // Someone who already uses FRIDAY (she has a conversation) never sees the Welcome page.
  if (!settings.get('setupDone') && settings.get('sessionId')) settings.update({ setupDone: true });
  // FRIDAY as an agent (asks before acting): the web becomes free to read, once, for existing settings.
  if (!settings.get('agentUpgrade')) settings.update({ allowWeb: true, agentUpgrade: true });
  if (!settings.get('quietOrbUpgrade')) settings.update({ showCaptions: false, micSensitivity: 'max', quietOrbUpgrade: true });
  if (!settings.get('setupDone')) showPanel('setup');
  // Start the Claude session in the background so the first question is quick.
  brain.start().catch((e) => log(`brain start: ${e.message}`));
  log('FRIDAY started');
});

async function snapshot(dir) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  fs.mkdirSync(dir, { recursive: true });
  const errors = [];
  for (const w of [orb, panel]) w.webContents.on('console-message', (e) => e.level === 'error' && errors.push(e.message));
  await wait(2500);
  // each state of the avatar; the mouth is given a fixed loudness (no sound is played)
  await orb.webContents.executeJavaScript('window.__snapLevel = 0.65');
  for (const st of ['standby', 'listening', 'thinking', 'speaking', 'muted']) {
    toWindows('state', st);
    await wait(900);
    fs.writeFileSync(path.join(dir, `avatar-${st}.png`), (await orb.webContents.capturePage()).toPNG());
  }
  // a permission card, as it looks when she asks
  companion.emit('ui', 'approval', { id: 'snap', category: 'shell', summary: 'Run a command: Rename the screenshots on the Desktop by date', detail: 'cd ~/Desktop && for f in Screenshot*.png; do mv "$f" "$(stat -f %Sm -t %Y-%m-%d_%H%M%S "$f").png"; done' });
  for (const tab of ['setup', 'chat', 'meeting', 'settings']) {
    showPanel(tab);
    await wait(1200);
    fs.writeFileSync(path.join(dir, `panel-${tab}.png`), (await panel.webContents.capturePage()).toPNG());
  }
  fs.writeFileSync(path.join(dir, 'console-errors.txt'), errors.join('\n'));
  console.log(`snapshot written to ${dir} (${errors.length} console errors)`);
  app.quitting = true;
  app.exit(0);
}

app.on('second-instance', () => showPanel());
app.on('before-quit', () => {
  app.quitting = true;
  globalShortcut.unregisterAll();
  proactive?.stop();
  speaker?.cleanup();
  asr?.close();
  brain?.restart();
});
app.on('window-all-closed', (e) => e.preventDefault?.());

process.on('uncaughtException', (e) => log(`uncaught: ${e.stack || e}`));
process.on('unhandledRejection', (e) => log(`unhandled: ${e?.stack || e}`));
