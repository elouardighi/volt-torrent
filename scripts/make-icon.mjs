/**
 * Generates build/icon.png (512x512) with a gradient tile + lightning bolt.
 * Pure Node, no image dependencies. electron-builder converts PNG -> ICO.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SIZE = 512;
const SS = 2; // supersampling factor

// ---- geometry -------------------------------------------------------------
const bolt = [
  [0.600, 0.075], [0.285, 0.560], [0.462, 0.560], [0.372, 0.950],
  [0.720, 0.395], [0.525, 0.395], [0.632, 0.075]
];

function inPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function roundedRectAlpha(x, y, inset, radius) {
  const min = inset, max = 1 - inset;
  if (x < min || x > max || y < min || y > max) return 0;
  const cx = Math.min(Math.max(x, min + radius), max - radius);
  const cy = Math.min(Math.max(y, min + radius), max - radius);
  const dx = x - cx, dy = y - cy;
  const d = Math.hypot(dx, dy);
  return Math.max(0, Math.min(1, (radius - d) / 0.006 + 1));
}

const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (v) => Math.max(0, Math.min(1, v));

// gradient stops: violet -> cyan
const C1 = [0x7c, 0x5c, 0xff];
const C2 = [0x22, 0xd3, 0xee];

const W = SIZE * SS;
const rgba = new Float32Array(W * W * 4);

for (let py = 0; py < W; py++) {
  for (let px = 0; px < W; px++) {
    const x = (px + 0.5) / W;
    const y = (py + 0.5) / W;
    const bgA = roundedRectAlpha(x, y, 0.0, 0.22);
    const t = clamp01((x + y) / 2);
    let r = lerp(C1[0], C2[0], t);
    let g = lerp(C1[1], C2[1], t);
    let b = lerp(C1[2], C2[2], t);
    // subtle top highlight
    const shine = Math.pow(1 - y, 3) * 0.18;
    r = lerp(r, 255, shine); g = lerp(g, 255, shine); b = lerp(b, 255, shine);

    // bolt
    const onBolt = inPoly(x, y, bolt);
    if (onBolt) { r = 255; g = 255; b = 255; }

    const i = (py * W + px) * 4;
    rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b;
    rgba[i + 3] = bgA * 255;
  }
}

// downsample
const out = Buffer.alloc(SIZE * SIZE * 4);
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < SS; sy++) {
      for (let sx = 0; sx < SS; sx++) {
        const i = (((y * SS + sy) * W) + (x * SS + sx)) * 4;
        const al = rgba[i + 3] / 255;
        r += rgba[i] * al; g += rgba[i + 1] * al; b += rgba[i + 2] * al; a += al;
      }
    }
    const n = SS * SS;
    const o = (y * SIZE + x) * 4;
    out[o] = a ? Math.round(r / a) : 0;
    out[o + 1] = a ? Math.round(g / a) : 0;
    out[o + 2] = a ? Math.round(b / a) : 0;
    out[o + 3] = Math.round((a / n) * 255);
  }
}

// ---- PNG encoding ---------------------------------------------------------
const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
for (let y = 0; y < SIZE; y++) {
  raw[y * (SIZE * 4 + 1)] = 0; // filter: none
  out.copy(raw, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4);
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0); ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0))
]);

mkdirSync(join(ROOT, 'build'), { recursive: true });
writeFileSync(join(ROOT, 'build', 'icon.png'), png);
console.log('[icon] wrote build/icon.png', png.length, 'bytes');
