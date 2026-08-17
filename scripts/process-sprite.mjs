#!/usr/bin/env node
/**
 * process-sprite.mjs — decode the composited 3-frame sprite sheet, knock out
 * the flat background via border flood-fill, then crop each frame to its
 * tight content bounding box and write three RGBA PNGs:
 *   assets/frame-idle.png      (等待)
 *   assets/frame-transform.png (变身)
 *   assets/frame-run.png       (奔跑)
 *
 * Zero dependencies: node:zlib only (PNG decode + encode inline).
 *
 * Usage: node scripts/process-sprite.mjs <input.png> <out-dir> [tolerance]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync, deflateSync } from 'node:zlib';

// ── PNG decode ────────────────────────────────────────────────────────────────
function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let pos = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const body = buf.slice(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      bitDepth = body[8];
      colorType = body[9];
    } else if (type === 'IDAT') {
      idat.push(body);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  if (bitDepth !== 8) throw new Error(`unsupported bit depth ${bitDepth}`);
  const bpp = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!bpp) throw new Error(`unsupported color type ${colorType}`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  let inPos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[inPos++];
    const row = out.slice(y * stride, (y + 1) * stride);
    const prev = y > 0 ? out.slice((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? row[x - bpp] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x >= bpp ? prev[x - bpp] : 0;
      let v = raw[inPos++];
      switch (filter) {
        case 0: break;
        case 1: v = (v + a) & 0xff; break;
        case 2: v = (v + b) & 0xff; break;
        case 3: v = (v + ((a + b) >> 1)) & 0xff; break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
          const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          v = (v + pr) & 0xff;
          break;
        }
        default: throw new Error(`bad filter ${filter}`);
      }
      row[x] = v;
    }
  }
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const src = i * bpp, dst = i * 4;
    if (colorType === 2) {
      rgba[dst] = out[src]; rgba[dst + 1] = out[src + 1]; rgba[dst + 2] = out[src + 2]; rgba[dst + 3] = 255;
    } else if (colorType === 6) {
      rgba[dst] = out[src]; rgba[dst + 1] = out[src + 1]; rgba[dst + 2] = out[src + 2]; rgba[dst + 3] = out[src + 3];
    } else if (colorType === 0) {
      rgba[dst] = rgba[dst + 1] = rgba[dst + 2] = out[src]; rgba[dst + 3] = 255;
    } else if (colorType === 4) {
      rgba[dst] = rgba[dst + 1] = rgba[dst + 2] = out[src]; rgba[dst + 3] = out[src + 1];
    } else {
      throw new Error('palette PNG unsupported');
    }
  }
  return { width, height, rgba };
}

// ── PNG encode (RGBA, 8-bit, adaptive per-row filter) ─────────────────────────
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, body) {
  const out = Buffer.alloc(12 + body.length);
  out.writeUInt32BE(body.length, 0);
  out.write(type, 4, 'ascii');
  body.copy(out, 8);
  out.writeUInt32BE(crc32(out.slice(4, 8 + body.length)), 8 + body.length);
  return out;
}
function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  const prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const row = rgba.slice(y * stride, (y + 1) * stride);
    // try all five filters, keep the one with the smallest sum of abs diffs
    const candidates = [row, Buffer.alloc(stride), Buffer.alloc(stride), Buffer.alloc(stride), Buffer.alloc(stride)];
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? row[x - 4] : 0;
      const b = prev[x];
      const c = x >= 4 ? prev[x - 4] : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      candidates[1][x] = (row[x] - a) & 0xff;
      candidates[2][x] = (row[x] - b) & 0xff;
      candidates[3][x] = (row[x] - ((a + b) >> 1)) & 0xff;
      candidates[4][x] = (row[x] - pr) & 0xff;
    }
    let best = 0, bestScore = Infinity;
    for (let f = 0; f < 5; f++) {
      let s = 0;
      for (let x = 0; x < stride; x++) s += Math.abs((candidates[f][x] << 24) >> 24); // signed abs diff
      if (s < bestScore) { bestScore = s; best = f; }
    }
    raw[y * (stride + 1)] = best;
    candidates[best].copy(raw, y * (stride + 1) + 1);
    row.copy(prev);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ── main ──────────────────────────────────────────────────────────────────────
const [input, outDir, tolArg] = process.argv.slice(2);
if (!input || !outDir) {
  console.error('usage: node process-sprite.mjs <input.png> <out-dir> [tolerance]');
  process.exit(1);
}
const tol = Number(tolArg ?? 40);
mkdirSync(outDir, { recursive: true });

const { width, height, rgba } = decodePng(readFileSync(input));
const px = (x, y) => {
  const i = (y * width + x) * 4;
  return [rgba[i], rgba[i + 1], rgba[i + 2]];
};
const bg = px(2, 2);
console.log(`background sample (top-left): rgb(${bg.join(',')})`);

// border flood fill → transparent
const visited = new Uint8Array(width * height);
const out = Buffer.from(rgba);
const tol2 = tol * tol;
const nearBg = (i) => {
  const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
  const dr = r - bg[0], dg = g - bg[1], db = b - bg[2];
  return dr * dr + dg * dg + db * db <= tol2;
};
const stack = [];
for (let x = 0; x < width; x++) {
  for (const y of [0, height - 1]) if (!visited[y * width + x] && nearBg((y * width + x) * 4)) { visited[y * width + x] = 1; stack.push(y * width + x); }
}
for (let y = 0; y < height; y++) {
  for (const x of [0, width - 1]) if (!visited[y * width + x] && nearBg((y * width + x) * 4)) { visited[y * width + x] = 1; stack.push(y * width + x); }
}
let cleared = 0;
while (stack.length) {
  const i = stack.pop();
  cleared++;
  out[i * 4 + 3] = 0;
  const x = i % width, y = (i / width) | 0;
  const nb = [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, y > 0 ? i - width : -1, y < height - 1 ? i + width : -1];
  for (const j of nb) if (j >= 0 && !visited[j] && nearBg(j * 4)) { visited[j] = 1; stack.push(j); }
}
console.log(`cleared background pixels: ${cleared} (${(cleared / (width * height) * 100).toFixed(1)}%)`);

// ── remove the corner watermark ("元宝 AI生成", bottom-right of the sheet) ────
// Geo-mask: nothing of the characters, their shadows, or the speed lines
// reaches below y=1300 at x>1350 in the 1536px sheet — only the watermark
// text does (x≈1370-1530, y≈1340-1500).
for (let y = 1320; y < height; y++) {
  for (let x = 1350; x < width; x++) {
    const i = (y * width + x) * 4;
    if (out[i + 3] > 0) { out[i + 3] = 0; cleared++; }
  }
}
console.log(`watermark region cleared; total cleared ${cleared}`);

// ── soft-key the boundary fringe ──────────────────────────────────────────────
// Pixels that survive the flood fill but sit next to the cleared region are
// blends of sprite color and background. Convert their alpha from the color
// distance so edges anti-alias cleanly against any page background, while
// interior dark pixels (helmet, limbs) keep full opacity.
const FEATHER = 90; // color-distance range over which alpha ramps 0→255
const featherTol2 = (tol + FEATHER) * (tol + FEATHER);
const feathered = new Uint8Array(width * height);
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const i = y * width + x;
    if (out[i * 4 + 3] === 0) continue;
    const adjacent = [
      x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1,
      y > 0 ? i - width : -1, y < height - 1 ? i + width : -1,
    ].some((j) => j >= 0 && out[j * 4 + 3] === 0);
    if (!adjacent) continue;
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    const dr = r - bg[0], dg = g - bg[1], db = b - bg[2];
    const d2 = dr * dr + dg * dg + db * db;
    if (d2 > featherTol2) continue;
    const d = Math.sqrt(d2);
    const a = Math.max(0, Math.min(255, Math.round(((d - tol) / FEATHER) * 255)));
    out[i * 4 + 3] = a;
    feathered[i] = 1;
  }
}
let featheredCount = 0;
for (const v of feathered) if (v) featheredCount++;
console.log(`feathered boundary pixels: ${featheredCount}`);

// ── crop the three frames (equal 512px columns) to tight content boxes ────────
const frameW = Math.round(width / 3);
const frames = [
  { name: 'frame-idle', x0: 0, x1: frameW },
  { name: 'frame-transform', x0: frameW, x1: frameW * 2 },
  { name: 'frame-run', x0: frameW * 2, x1: width },
];

// ── drop cross-cell bleed ─────────────────────────────────────────────────────
// Cells abut at 512px columns, and a neighbour's effect can bleed a few columns
// into the cell (the transform aura reaches x≈503-511, i.e. inside the idle
// cell) where the tight crop then picks it up as a detached white edge. Find
// the widest fully-transparent column run inside each cell; when it is wide
// enough and one side holds the overwhelming majority of the pixels, clear the
// smaller side before cropping.
const GAP_MIN = 40;
for (const f of frames) {
  const transparent = new Uint8Array(width);
  for (let x = f.x0; x < f.x1; x++) {
    let empty = true;
    for (let y = 0; y < height; y++) {
      if (out[(y * width + x) * 4 + 3] > 8) { empty = false; break; }
    }
    transparent[x] = empty ? 1 : 0;
  }
  let bestStart = -1, bestLen = 0, runStart = -1, runLen = 0;
  for (let x = f.x0; x <= f.x1; x++) {
    if (x < f.x1 && transparent[x]) {
      if (runStart < 0) runStart = x;
      runLen++;
    } else {
      if (runLen > bestLen) { bestLen = runLen; bestStart = runStart; }
      runStart = -1; runLen = 0;
    }
  }
  if (bestLen < GAP_MIN || bestStart < 0) continue;
  const mid = bestStart + (bestLen >> 1);
  let leftPx = 0, rightPx = 0;
  for (let y = 0; y < height; y++) {
    for (let x = f.x0; x < mid; x++) if (out[(y * width + x) * 4 + 3] > 8) leftPx++;
    for (let x = mid; x < f.x1; x++) if (out[(y * width + x) * 4 + 3] > 8) rightPx++;
  }
  const total = leftPx + rightPx;
  if (total === 0) continue;
  if (leftPx * 4 < total) {
    for (let y = 0; y < height; y++) for (let x = f.x0; x < mid; x++) out[(y * width + x) * 4 + 3] = 0;
    console.log(`${f.name}: cleared left bleed (${leftPx}px, gap x=${bestStart}-${bestStart + bestLen - 1})`);
  } else if (rightPx * 4 < total) {
    for (let y = 0; y < height; y++) for (let x = mid; x < f.x1; x++) out[(y * width + x) * 4 + 3] = 0;
    console.log(`${f.name}: cleared right bleed (${rightPx}px, gap x=${bestStart}-${bestStart + bestLen - 1})`);
  }
}

for (const f of frames) {
  let minX = f.x1, maxX = f.x0, minY = height, maxY = 0;
  for (let y = 0; y < height; y++) {
    for (let x = f.x0; x < f.x1; x++) {
      if (out[(y * width + x) * 4 + 3] > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) {
    console.warn(`${f.name}: empty frame, skipped`);
    continue;
  }
  const w = maxX - minX + 1, h = maxY - minY + 1;
  const crop = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    out.copy(crop, y * w * 4, ((minY + y) * width + minX) * 4, ((minY + y) * width + minX + w) * 4);
  }
  // previews: composite over white and over black for visual QA
  const comp = (bgc) => {
    const p = Buffer.from(crop);
    for (let i = 0; i < w * h; i++) {
      const a = p[i * 4 + 3] / 255;
      p[i * 4] = Math.round(p[i * 4] * a + bgc[0] * (1 - a));
      p[i * 4 + 1] = Math.round(p[i * 4 + 1] * a + bgc[1] * (1 - a));
      p[i * 4 + 2] = Math.round(p[i * 4 + 2] * a + bgc[2] * (1 - a));
      p[i * 4 + 3] = 255;
    }
    return encodePng(w, h, p);
  };
  writeFileSync(join(outDir, `${f.name}.preview-white.png`), comp([250, 250, 250]));
  writeFileSync(join(outDir, `${f.name}.preview-black.png`), comp([20, 20, 20]));
  const png = encodePng(w, h, crop);
  const path = join(outDir, `${f.name}.png`);
  writeFileSync(path, png);
  console.log(`wrote ${path}: ${w}x${h}, ${(png.length / 1024).toFixed(0)} KiB (frame cell ${f.x0}-${f.x1})`);
}

console.log('done.');
