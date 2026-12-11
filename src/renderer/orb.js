import { Segmenter, openCapture, micStream, systemStream } from './audio.js';
import { drawPet } from './pet.js';

const api = window.friday;
const stage = document.getElementById('stage');
const canvas = document.getElementById('orb');
const caption = document.getElementById('caption');
const badge = document.getElementById('badge');
const g = canvas.getContext('2d');

let state = 'standby';
let settings = await api.invoke('settings:get');
let micLevel = 0;
let meetingOn = false;

// --- captions -------------------------------------------------------------------------------
let captionTimer;
let reply = '';
// Transcripts (what you said, what she says, "Listening…") show only with Settings › Show captions;
// notices (a permission question, a microphone problem, the sign-in, the first download) always do.
function showCaption(who, text, ms = 6000, { notice = false } = {}) {
  if ((!settings.showCaptions && !notice) || !text) return;
  listeningCaption = false;
  caption.innerHTML = '';
  if (who) {
    const w = document.createElement('span');
    w.className = 'who';
    w.textContent = who;
    caption.append(w);
  }
  caption.append(document.createTextNode(text));
  caption.classList.add('show');
  clearTimeout(captionTimer);
  if (ms) captionTimer = setTimeout(() => caption.classList.remove('show'), ms);
}

api.on('ui', (kind, p) => {
  if (kind === 'chat:user' && p.channel === 'voice') {
    reply = '';
    showCaption('You', p.text, 0);
  } else if (kind === 'chat:delta' && p.channel === 'voice') {
    reply += p.text;
    const sentences = reply.trim().split(/(?<=[.!?])\s+/);
    showCaption('FRIDAY', sentences[sentences.length - 1], 0);
  } else if (kind === 'chat:tool') showCaption('', `${p.name}…`, 0);
  else if (kind === 'chat:done' && p.channel === 'voice') showCaption('FRIDAY', reply.trim().split(/(?<=[.!?])\s+/).pop() || (p.ok ? '' : 'Something went wrong.'), 7000);
  else if (kind === 'caption') showCaption('FRIDAY', p.text, 5000, { notice: /microphone|output device|meeting audio|Screen Recording/i.test(p.text) });
  else if (kind === 'auth:needed') showCaption('FRIDAY', 'I need a Claude sign-in. Right-click me, then Settings.', 10000, { notice: true });
  else if (kind === 'approval') showCaption('May I?', `${p.summary}?`, 0, { notice: true });
  else if (kind === 'approval:closed') caption.classList.remove('show');
});

let downloading = false; // the "ready" notice only after a first-start download, never on a normal start
api.on('asr:progress', (p) => {
  if (p.done && !downloading) return;
  if (p.done) showCaption('FRIDAY', settings.micMuted ? 'Ready. Unmute me to talk.' : 'Ready. Say “Friday”.', 4000, { notice: true });
  else if (p.file?.endsWith('.onnx') && p.progress < 100 && (downloading = true)) showCaption('', `Getting ready (first start)… ${Math.round(p.progress)}%`, 0, { notice: true });
});

// --- state ------------------------------------------------------------------------------------
let listeningCaption = false;
function setState(s) {
  state = s;
  stage.dataset.state = s;
  if (s === 'listening') {
    showCaption('', 'Listening…', 0);
    listeningCaption = true;
  } else if (listeningCaption) {
    // "Listening…" goes away the moment she stops listening
    listeningCaption = false;
    if (caption.textContent === 'Listening…') caption.classList.remove('show');
  }
}
api.on('state', setState);
api.on('settings', (s) => {
  const micChanged = s.micDeviceId !== settings.micDeviceId;
  settings = s;
  mic.seg?.setSensitivity(settings.micSensitivity);
  if (micChanged && !settings.micMuted) restartMic();
});
api.on('meeting:state', (m) => {
  meetingOn = m.active;
  badge.hidden = !m.active;
  mic.seg?.setMode(m.active ? 'meeting' : 'standby');
});

// --- capture ----------------------------------------------------------------------------------
const mic = { cap: null, seg: null };
const sys = { cap: null, seg: null };
const onSegment = (seg) => api.send('audio:segment', seg);

async function startMic() {
  if (mic.cap || settings.micMuted) return;
  try {
    mic.seg = new Segmenter('mic', onSegment, (rms) => (micLevel = micLevel * 0.8 + Math.min(1, rms * 12) * 0.2), (on) => api.send('audio:speech', on));
    mic.seg.setMode(meetingOn ? 'meeting' : 'standby');
    mic.seg.setSensitivity(settings.micSensitivity);
    mic.cap = await openCapture(await micStream(settings.micDeviceId), mic.seg);
  } catch (e) {
    mic.cap = null;
    api.send('audio:error', `I can't use the microphone: ${e.message}. Check System Settings › Privacy & Security › Microphone.`);
  }
}
async function stopMic() {
  await mic.cap?.close();
  mic.cap = null;
  micLevel = 0;
}
async function restartMic() {
  await stopMic();
  await startMic();
}

api.on('mic', (on) => (on ? startMic() : stopMic()));
api.on('capture', (mode) => mic.seg?.setMode(meetingOn ? 'meeting' : mode));

api.on('system-audio', async (on) => {
  if (!on) {
    await sys.cap?.close();
    sys.cap = null;
    return;
  }
  try {
    sys.seg = new Segmenter('system', onSegment);
    sys.seg.setMode('meeting');
    sys.cap = await openCapture(await systemStream(), sys.seg);
  } catch (e) {
    api.send('audio:error', `No meeting audio (${e.message}). Allow FRIDAY in Screen Recording, or paste the transcript.`);
  }
});

// --- playback ---------------------------------------------------------------------------------
const queue = [];
let current = null;
let currentEnv = null;
let smoothOut = 0;

// Loudness per 20 ms of a 16-bit mono WAV: her mouth follows her real voice.
function envelope(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const rate = v.getUint32(24, true) || 24000;
  let off = 12;
  while (off + 8 < b.length && String.fromCharCode(b[off], b[off + 1], b[off + 2], b[off + 3]) !== 'data') off += 8 + v.getUint32(off + 4, true);
  off += 8;
  const step = Math.round(rate * 0.02);
  const n = Math.floor((b.length - off) / 2);
  const env = new Float32Array(Math.ceil(n / step));
  for (let k = 0; k < env.length; k++) {
    let sum = 0;
    let c = 0;
    for (let i = k * step; i < Math.min(n, (k + 1) * step); i++, c++) {
      const x = v.getInt16(off + i * 2, true) / 32768;
      sum += x * x;
    }
    env[k] = Math.min(1, Math.sqrt(sum / Math.max(1, c)) * 5);
  }
  return env;
}

function outLevel() {
  let target = 0;
  if (current && currentEnv && !current.paused) target = currentEnv[Math.floor(current.currentTime / 0.02)] || 0;
  smoothOut += (target - smoothOut) * 0.45;
  return smoothOut;
}

async function next() {
  const item = queue.shift();
  if (!item) {
    current = null;
    api.send('audio:idle');
    return;
  }
  const url = URL.createObjectURL(new Blob([item.wav], { type: 'audio/wav' }));
  const a = new Audio(url);
  a.volume = duck;
  current = a;
  try {
    currentEnv = envelope(item.wav);
  } catch {
    currentEnv = null;
  }
  try {
    if (item.deviceId && item.deviceId !== 'default' && a.setSinkId) await a.setSinkId(item.deviceId);
  } catch (e) {
    api.send('audio:error', `Couldn't use that output device (${e.message}); playing on the speakers.`);
  }
  const done = () => {
    URL.revokeObjectURL(url);
    if (current === a) next();
  };
  a.onended = done;
  a.onerror = done;
  a.play().catch(done);
}

api.on('play', (item) => {
  queue.push(item);
  if (!current) next();
});
// You talk over her: her voice drops to a murmur until FRIDAY knows whether to stop.
let duck = 1;
api.on('audio:duck', (on) => {
  duck = on ? 0.18 : 1;
  if (current) current.volume = duck;
});

api.on('audio:stop', () => {
  queue.length = 0;
  if (current) {
    current.pause();
    current = null;
  }
  api.send('audio:idle');
});

let gaze = { x: 0, y: 0 };
api.on('cursor', (p) => (gaze = p));

// --- pointer: click to talk, drag to move, double-click for the panel, right-click menu --------
let down = null;
let clickTimer;
canvas.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  down = { x: e.screenX, y: e.screenY, moved: false };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  if (!down) return;
  const dx = e.screenX - down.x;
  const dy = e.screenY - down.y;
  if (!down.moved && Math.hypot(dx, dy) < 4) return;
  down.moved = true;
  api.send('orb:move', { dx, dy });
  down.x = e.screenX;
  down.y = e.screenY;
});
canvas.addEventListener('pointerup', () => {
  if (down && !down.moved) {
    clearTimeout(clickTimer);
    clickTimer = setTimeout(() => api.send('orb:click'), 230);
  }
  down = null;
});
canvas.addEventListener('dblclick', () => {
  clearTimeout(clickTimer);
  api.send('orb:dblclick');
});
canvas.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  api.send('orb:menu');
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') api.send('companion:stop');
});

// Click-through: only the orb itself takes the mouse; the transparent rest of the window
// lets clicks reach whatever is behind it.
let hit = null;
window.addEventListener('mousemove', (e) => {
  const r = canvas.getBoundingClientRect();
  const inside = Boolean(down) || Math.hypot(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2)) < r.width * (settings.avatar === 'orb' ? 0.36 : 0.47);
  if (inside !== hit) {
    hit = inside;
    api.send('orb:hit', inside);
  }
});

// --- the orb ------------------------------------------------------------------------------------
const PALETTE = {
  standby: [90, 200, 255],
  listening: [80, 255, 220],
  thinking: [170, 120, 255],
  speaking: [255, 190, 90],
  muted: [120, 130, 145],
};

let t0 = performance.now();
let color = [...PALETTE.standby];
function frame(now) {
  const t = (now - t0) / 1000;
  if (settings.avatar !== 'orb') {
    drawPet(g, canvas.width, { state, level: state === 'speaking' ? (window.__snapLevel ?? outLevel()) : 0, mic: micLevel, gaze, t });
    requestAnimationFrame(frame);
    return;
  }
  const target = PALETTE[state] || PALETTE.standby;
  color = color.map((c, i) => c + (target[i] - c) * 0.08);
  const [r, gg, b] = color.map(Math.round);
  const W = canvas.width;
  const c = W / 2;
  // Only while she really listens does the orb follow your voice; waiting for "Friday" it stays calm.
  const energy = state === 'listening' ? micLevel : state === 'speaking' ? outLevel() : 0;
  const breathe = state === 'muted' ? 0 : 0.5 + 0.5 * Math.sin(t * (state === 'thinking' ? 3 : 1.4));
  const R = W * 0.22 * (1 + energy * 0.18 + breathe * 0.03);

  g.clearRect(0, 0, W, W);

  // glow
  const glow = g.createRadialGradient(c, c, R * 0.4, c, c, R * 2.1);
  glow.addColorStop(0, `rgba(${r},${gg},${b},${0.35 + energy * 0.3})`);
  glow.addColorStop(1, `rgba(${r},${gg},${b},0)`);
  g.fillStyle = glow;
  g.beginPath();
  g.arc(c, c, R * 2.1, 0, Math.PI * 2);
  g.fill();

  // core
  const core = g.createRadialGradient(c - R * 0.3, c - R * 0.35, R * 0.1, c, c, R);
  core.addColorStop(0, 'rgba(255,255,255,0.95)');
  core.addColorStop(0.25, `rgba(${r},${gg},${b},0.95)`);
  core.addColorStop(1, `rgba(${Math.round(r * 0.25)},${Math.round(gg * 0.3)},${Math.round(b * 0.45)},0.95)`);
  g.fillStyle = core;
  g.beginPath();
  g.arc(c, c, R, 0, Math.PI * 2);
  g.fill();

  // rings
  g.lineCap = 'round';
  const rings = state === 'thinking' ? 3 : 2;
  for (let k = 0; k < rings; k++) {
    const rr = R * (1.35 + k * 0.28);
    const speed = (state === 'thinking' ? 2.4 : 0.5) * (k % 2 ? -1 : 1);
    const start = t * speed + k * 1.7;
    const len = state === 'thinking' ? 1.1 : 2.2 + Math.sin(t + k) * 0.6;
    g.strokeStyle = `rgba(${r},${gg},${b},${0.55 - k * 0.14})`;
    g.lineWidth = W * (0.012 - k * 0.002);
    g.beginPath();
    g.arc(c, c, rr, start, start + len);
    g.stroke();
    g.beginPath();
    g.arc(c, c, rr, start + Math.PI, start + Math.PI + len * 0.5);
    g.stroke();
  }

  // listening: a ring of bars driven by the microphone
  if (state === 'listening' || state === 'speaking') {
    const bars = 48;
    for (let i = 0; i < bars; i++) {
      const a = (i / bars) * Math.PI * 2;
      const wobble = 0.5 + 0.5 * Math.sin(t * 9 + i * 0.9);
      const h = W * 0.02 + W * 0.07 * energy * wobble;
      g.strokeStyle = `rgba(${r},${gg},${b},0.8)`;
      g.lineWidth = W * 0.008;
      g.beginPath();
      g.moveTo(c + Math.cos(a) * R * 1.12, c + Math.sin(a) * R * 1.12);
      g.lineTo(c + Math.cos(a) * (R * 1.12 + h), c + Math.sin(a) * (R * 1.12 + h));
      g.stroke();
    }
  }

  // muted: a slash
  if (state === 'muted') {
    g.strokeStyle = 'rgba(255,255,255,0.75)';
    g.lineWidth = W * 0.018;
    g.beginPath();
    g.moveTo(c - R * 0.5, c + R * 0.5);
    g.lineTo(c + R * 0.5, c - R * 0.5);
    g.stroke();
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

setState(settings.micMuted ? 'muted' : 'standby');
startMic();
