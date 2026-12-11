// FRIDAY as a pet: a small fox drawn in code (no image files). One function draws a frame.
// st: { state, level (0..1 mouth/voice), mic (0..1), gaze {x,y} in -1..1, t (seconds) }

const C = {
  fur: '#F28B3D',
  furDark: '#DD6A27',
  cream: '#FFF4E4',
  ink: '#2B2230',
  inner: '#F7BBA9',
  blush: 'rgba(255,120,130,0.35)',
};
const HALO = {
  standby: [90, 200, 255],
  listening: [80, 255, 220],
  thinking: [170, 120, 255],
  speaking: [255, 190, 90],
  muted: [140, 150, 165],
};

// Blinks at irregular moments, like a living thing.
let nextBlink = 2;
let blinkStart = -1;
function eyeOpen(t, state) {
  if (state === 'muted') return 0;
  if (blinkStart < 0 && t > nextBlink) blinkStart = t;
  if (blinkStart >= 0) {
    const p = (t - blinkStart) / 0.16;
    if (p >= 1) {
      blinkStart = -1;
      nextBlink = t + 2.2 + Math.random() * 3.5;
      return 1;
    }
    return Math.abs(1 - 2 * p);
  }
  return 1;
}

let gx = 0;
let gy = 0;
let ear = 0.1;

export function drawPet(g, W, st) {
  const { state, level = 0, mic = 0, t } = st;
  const s = W / 320;
  g.clearRect(0, 0, W, W);
  g.save();
  g.scale(s, s);

  // gaze eases toward the cursor (or up and away while thinking)
  const want = state === 'thinking' ? { x: 0.7, y: -0.8 } : state === 'muted' ? { x: 0, y: 0.3 } : st.gaze || { x: 0, y: 0 };
  gx += (want.x - gx) * 0.12;
  gy += (want.y - gy) * 0.12;
  // ears: up when listening, relaxed in standby, down when asleep
  const earWant = state === 'listening' ? -0.12 : state === 'muted' ? 0.55 : state === 'thinking' ? 0.05 : 0.12;
  ear += (earWant - ear) * 0.1;
  const twitch = state === 'listening' ? Math.sin(t * 18) * mic * 0.12 : Math.max(0, Math.sin(t * 0.9) ** 40) * 0.25;

  const breathe = Math.sin(t * (state === 'muted' ? 1.1 : 1.8)) * (state === 'muted' ? 2.2 : 1.3);
  const bob = state === 'speaking' ? -level * 5 : 0;

  // halo
  const [r, gg, b] = HALO[state] || HALO.standby;
  const strength = state === 'listening' ? 0.35 + mic * 0.4 : state === 'speaking' ? 0.3 + level * 0.3 : state === 'muted' ? 0.1 : 0.22;
  const halo = g.createRadialGradient(160, 165, 40, 160, 165, 155);
  halo.addColorStop(0, `rgba(${r},${gg},${b},${strength})`);
  halo.addColorStop(1, `rgba(${r},${gg},${b},0)`);
  g.fillStyle = halo;
  g.fillRect(0, 0, 320, 320);

  // shadow
  g.fillStyle = 'rgba(20,20,40,0.18)';
  g.beginPath();
  g.ellipse(160, 298, 70, 9, 0, 0, Math.PI * 2);
  g.fill();

  // tail, behind the body
  const swish = Math.sin(t * (state === 'speaking' ? 3.2 : 1.5)) * (state === 'muted' ? 0.05 : 0.16);
  g.save();
  g.translate(205, 262);
  g.rotate(swish);
  g.fillStyle = C.fur;
  g.beginPath();
  g.moveTo(-10, 10);
  g.bezierCurveTo(40, 20, 85, -10, 78, -78);
  g.bezierCurveTo(70, -110, 40, -100, 46, -72);
  g.bezierCurveTo(52, -40, 20, -15, -18, -12);
  g.closePath();
  g.fill();
  g.fillStyle = C.cream;
  g.beginPath();
  g.moveTo(66, -96);
  g.bezierCurveTo(78, -104, 86, -88, 79, -70);
  g.bezierCurveTo(74, -64, 60, -66, 56, -74);
  g.bezierCurveTo(54, -84, 58, -92, 66, -96);
  g.fill();
  g.restore();

  // body
  g.save();
  g.translate(0, breathe * 0.4);
  const body = g.createLinearGradient(0, 200, 0, 300);
  body.addColorStop(0, C.fur);
  body.addColorStop(1, C.furDark);
  g.fillStyle = body;
  g.beginPath();
  g.ellipse(160, 252, 60, 46, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = C.cream;
  g.beginPath();
  g.ellipse(160, 258, 32, 34, 0, 0, Math.PI * 2);
  g.fill();
  // paws
  g.fillStyle = C.furDark;
  for (const x of [134, 186]) {
    g.beginPath();
    g.ellipse(x, 292, 17, 9, 0, 0, Math.PI * 2);
    g.fill();
  }
  g.restore();

  // head
  g.save();
  g.translate(0, bob + breathe * 0.8);
  // tilt the head a little toward where she looks
  g.translate(160, 160);
  g.rotate(gx * 0.06 + (state === 'thinking' ? 0.06 : 0));
  g.translate(-160, -160);

  // ears: one shape, mirrored for the left side
  for (const side of [-1, 1]) {
    g.save();
    g.translate(160 + side * 50, 106);
    g.scale(side, 1);
    g.rotate(ear + (side === 1 ? twitch : 0));
    g.fillStyle = C.fur;
    g.beginPath();
    g.moveTo(-28, 14);
    g.quadraticCurveTo(-12, -38, 10, -68);
    g.quadraticCurveTo(26, -32, 28, 12);
    g.closePath();
    g.fill();
    g.fillStyle = C.inner;
    g.beginPath();
    g.moveTo(-15, 8);
    g.quadraticCurveTo(-5, -24, 9, -46);
    g.quadraticCurveTo(18, -20, 17, 8);
    g.closePath();
    g.fill();
    g.restore();
  }

  // head shape with cheek fluff
  const head = g.createRadialGradient(150, 120, 20, 160, 160, 100);
  head.addColorStop(0, '#F9A35B');
  head.addColorStop(1, C.fur);
  g.fillStyle = head;
  g.beginPath();
  g.moveTo(160, 86);
  g.bezierCurveTo(215, 86, 246, 122, 246, 160);
  g.lineTo(262, 182);
  g.lineTo(236, 188);
  g.bezierCurveTo(222, 214, 194, 228, 160, 228);
  g.bezierCurveTo(126, 228, 98, 214, 84, 188);
  g.lineTo(58, 182);
  g.lineTo(74, 160);
  g.bezierCurveTo(74, 122, 105, 86, 160, 86);
  g.closePath();
  g.fill();

  // cream mask
  g.fillStyle = C.cream;
  g.beginPath();
  g.moveTo(80, 172);
  g.quadraticCurveTo(118, 146, 160, 178);
  g.quadraticCurveTo(202, 146, 240, 172);
  g.quadraticCurveTo(226, 226, 160, 226);
  g.quadraticCurveTo(94, 226, 80, 172);
  g.fill();

  // blush
  g.fillStyle = C.blush;
  for (const x of [108, 212]) {
    g.beginPath();
    g.ellipse(x, 190, 13, 7, 0, 0, Math.PI * 2);
    g.fill();
  }

  // eyes
  const open = eyeOpen(t, state);
  const big = state === 'listening' ? 1.15 : 1;
  for (const x of [126, 194]) {
    const ex = x + gx * 5;
    const ey = 158 + gy * 4;
    if (open < 0.15) {
      g.strokeStyle = C.ink;
      g.lineWidth = 3.5;
      g.lineCap = 'round';
      g.beginPath();
      g.arc(ex, ey - 2, 10, 0.15 * Math.PI, 0.85 * Math.PI);
      g.stroke();
      continue;
    }
    g.fillStyle = C.ink;
    g.beginPath();
    g.ellipse(ex, ey, 11 * big, 13 * big * open, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = 'rgba(255,255,255,0.95)';
    g.beginPath();
    g.arc(ex - 3.5 + gx * 1.5, ey - 5 * open, 3.6 * big, 0, Math.PI * 2);
    g.fill();
    g.beginPath();
    g.arc(ex + 3.5, ey + 4 * open, 1.6, 0, Math.PI * 2);
    g.fill();
  }

  // nose
  g.fillStyle = C.ink;
  g.beginPath();
  g.moveTo(151, 189);
  g.quadraticCurveTo(160, 184, 169, 189);
  g.quadraticCurveTo(166, 197, 160, 199);
  g.quadraticCurveTo(154, 197, 151, 189);
  g.fill();

  // mouth: a small "w" at rest, open with her voice when she speaks
  if (state === 'speaking' && level > 0.04) {
    const h = 3 + level * 13;
    g.fillStyle = '#5A2A35';
    g.beginPath();
    g.ellipse(160, 206 + h / 2, 8 + level * 3, h / 2 + 1, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#F27C8E';
    g.beginPath();
    g.ellipse(160, 207 + h * 0.75, 5, Math.max(1, h / 4), 0, 0, Math.PI * 2);
    g.fill();
  } else {
    g.strokeStyle = C.ink;
    g.lineWidth = 2.6;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(149, 203);
    g.quadraticCurveTo(154.5, 209, 160, 203);
    g.quadraticCurveTo(165.5, 209, 171, 203);
    g.stroke();
  }
  g.restore();

  // thinking: three dots circling above her
  if (state === 'thinking') {
    for (let i = 0; i < 3; i++) {
      const a = t * 3 + i * 2.1;
      g.fillStyle = `rgba(${r},${gg},${b},${0.55 + 0.45 * Math.sin(t * 4 + i)})`;
      g.beginPath();
      g.arc(258 + Math.cos(a) * 12, 104 + Math.sin(a) * 5, 5, 0, Math.PI * 2);
      g.fill();
    }
  }

  // asleep (muted): little z's floating up
  if (state === 'muted') {
    g.fillStyle = 'rgba(120,130,150,0.8)';
    g.font = 'bold 22px -apple-system, sans-serif';
    for (let i = 0; i < 2; i++) {
      const p = (t * 0.35 + i * 0.5) % 1;
      g.globalAlpha = 1 - p;
      g.fillText('z', 228 + p * 22 + i * 6, 96 - p * 50);
    }
    g.globalAlpha = 1;
  }

  // listening: sound waves beside her ear
  if (state === 'listening') {
    g.strokeStyle = `rgba(${r},${gg},${b},0.75)`;
    g.lineWidth = 3;
    g.lineCap = 'round';
    for (let i = 1; i <= 2; i++) {
      const k = (Math.sin(t * 6 - i) + 1) / 2;
      g.globalAlpha = 0.3 + 0.7 * k * Math.max(0.3, mic);
      g.beginPath();
      g.arc(232, 78, 10 + i * 10, -0.9, 0.2);
      g.stroke();
    }
    g.globalAlpha = 1;
  }
  g.restore();
}
