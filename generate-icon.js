const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SIZE = 512;

const SVG_CONTENT = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="lsGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#2d22a6"/>
      <stop offset="100%" stop-color="#1b78ff"/>
    </linearGradient>
  </defs>
  <rect x="24" y="24" width="464" height="464" rx="108" fill="url(#lsGrad)"/>
  <g fill="none" stroke="#ffffff" stroke-width="40" stroke-linecap="round" stroke-linejoin="round">
    <path d="M148 192 H356 M304 140 L360 192 L304 244"/>
    <path d="M364 320 H156 M208 268 L152 320 L208 372"/>
  </g>
</svg>
`;

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function sdRoundedBox(px, py, cx, cy, halfW, halfH, r) {
  const qx = Math.abs(px - cx) - (halfW - r);
  const qy = Math.abs(py - cy) - (halfH - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const len2 = vx * vx + vy * vy;
  const t = len2 === 0 ? 0 : clamp((wx * vx + wy * vy) / len2, 0, 1);
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

function arrowDistance(px, py) {
  const segments = [
    [148, 192, 356, 192],
    [304, 140, 360, 192],
    [304, 244, 360, 192],
    [156, 320, 364, 320],
    [208, 268, 152, 320],
    [208, 372, 152, 320]
  ];

  let minDist = Infinity;
  for (const [ax, ay, bx, by] of segments) {
    const d = distToSegment(px, py, ax, ay, bx, by);
    if (d < minDist) minDist = d;
  }
  return minDist - 20;
}

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);

  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);

  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function generatePngBuffer() {
  const stride = 1 + SIZE * 4;
  const raw = Buffer.alloc(SIZE * stride);

  for (let y = 0; y < SIZE; y++) {
    const rowOffset = y * stride;
    raw[rowOffset] = 0;

    for (let x = 0; x < SIZE; x++) {
      const px = x + 0.5;
      const py = y + 0.5;

      const boxDist = sdRoundedBox(px, py, 256, 256, 232, 232, 108);
      const bgAlpha = clamp(0.5 - boxDist, 0, 1);

      if (bgAlpha <= 0) continue;

      const gradT = clamp(((px - 24) + (py - 24)) / 928, 0, 1);
      const glow = clamp(1 - Math.hypot(px - 148, py - 128) / 340, 0, 1) * 0.25;

      let r = lerp(45, 27, gradT) + glow * 65;
      let g = lerp(34, 120, gradT) + glow * 85;
      let b = lerp(166, 255, gradT) + glow * 40;

      const shadowAlpha = clamp(0.5 - arrowDistance(px, py - 8), 0, 1) * 0.22;
      r *= 1 - shadowAlpha;
      g *= 1 - shadowAlpha;
      b *= 1 - shadowAlpha;

      const fgAlpha = clamp(0.5 - arrowDistance(px, py), 0, 1);
      r = lerp(r, 255, fgAlpha);
      g = lerp(g, 255, fgAlpha);
      b = lerp(b, 255, fgAlpha);

      const idx = rowOffset + 1 + x * 4;
      raw[idx] = Math.round(clamp(r, 0, 255));
      raw[idx + 1] = Math.round(clamp(g, 0, 255));
      raw[idx + 2] = Math.round(clamp(b, 0, 255));
      raw[idx + 3] = Math.round(bgAlpha * 255);
    }
  }

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(SIZE, 0);
  ihdr.writeUInt32BE(SIZE, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0))
  ]);
}

const pngPath = path.join(__dirname, 'icon.png');
fs.writeFileSync(pngPath, generatePngBuffer());

const publicDir = path.join(__dirname, 'public');
fs.mkdirSync(publicDir, { recursive: true });
const svgPath = path.join(publicDir, 'icon.svg');
fs.writeFileSync(svgPath, SVG_CONTENT, 'utf8');

console.log(`Icones gerados com sucesso:\n- ${pngPath}\n- ${svgPath}`);