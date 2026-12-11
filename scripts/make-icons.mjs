// Draws FRIDAY's tray icon (a ring with a dot) as PNG, with no image dependency.
// macOS template images: black + alpha, named *Template.png, tinted by the menu bar.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets');
fs.mkdirSync(out, { recursive: true });

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};

function png(size, pixel) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x + 0.5, y + 0.5, size);
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
      raw[o + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const smooth = (d) => Math.max(0, Math.min(1, 0.5 - d)); // 1px anti-aliasing
function ring(x, y, s, color) {
  const c = s / 2;
  const d = Math.hypot(x - c, y - c);
  const ringA = smooth(Math.abs(d - s * 0.36) - s * 0.07);
  const dotA = smooth(d - s * 0.15);
  const a = Math.max(ringA, dotA);
  return [...color, Math.round(a * 255)];
}

fs.writeFileSync(path.join(out, 'trayTemplate.png'), png(16, (x, y, s) => ring(x, y, s, [0, 0, 0])));
fs.writeFileSync(path.join(out, 'trayTemplate@2x.png'), png(32, (x, y, s) => ring(x, y, s, [0, 0, 0])));
fs.writeFileSync(path.join(out, 'icon.png'), png(512, (x, y, s) => ring(x, y, s, [90, 200, 255])));
console.log('icons written to', out);
