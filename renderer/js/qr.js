// Pure JavaScript QR Code Generator (Model 2, Byte Mode, ECC Level M, Versions 1-4)
// Zero external dependencies — renders scannable QR codes onto HTML5 <canvas>.

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  return (a === 0 || b === 0) ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecLen) {
  const gen = rsGeneratorPoly(ecLen);
  const res = new Uint8Array(data.length + ecLen);
  res.set(data);
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

// Version specs for ECC Level M: [totalDataBytes, ecBytesPerBlock, numBlocks, alignmentCenters]
const QR_VERSIONS_M = {
  1: { size: 21, dataBytes: 16, ecBytes: 10, blocks: 1, align: [] },
  2: { size: 25, dataBytes: 28, ecBytes: 16, blocks: 1, align: [6, 18] },
  3: { size: 29, dataBytes: 44, ecBytes: 26, blocks: 1, align: [6, 22] },
  4: { size: 33, dataBytes: 64, ecBytes: 18, blocks: 2, align: [6, 26] },
};

function encodeBytes(text) {
  const bytes = new TextEncoder().encode(String(text || ''));
  let ver = 1;
  while (ver <= 4 && bytes.length + 2 > QR_VERSIONS_M[ver].dataBytes) ver++;
  if (ver > 4) ver = 4;

  const spec = QR_VERSIONS_M[ver];
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  // Mode: Byte (0100), Count: 8 bits
  pushBits(0b0100, 4);
  const maxPayload = Math.min(bytes.length, spec.dataBytes - 2);
  pushBits(maxPayload, 8);
  for (let i = 0; i < maxPayload; i++) pushBits(bytes[i], 8);

  // Terminator + byte padding
  const totalBits = spec.dataBytes * 8;
  for (let i = 0; i < 4 && bits.length < totalBits; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    codewords.push(b);
  }
  const padBytes = [0xec, 0x11];
  let pIdx = 0;
  while (codewords.length < spec.dataBytes) {
    codewords.push(padBytes[pIdx % 2]);
    pIdx++;
  }

  // Split into blocks & compute Reed-Solomon EC
  const blockLen = Math.floor(spec.dataBytes / spec.blocks);
  const dataBlocks = [];
  const ecBlocks = [];
  for (let b = 0; b < spec.blocks; b++) {
    const slice = new Uint8Array(codewords.slice(b * blockLen, (b + 1) * blockLen));
    dataBlocks.push(slice);
    ecBlocks.push(rsRemainder(slice, spec.ecBytes));
  }

  const finalBytes = [];
  for (let i = 0; i < blockLen; i++) {
    for (let b = 0; b < spec.blocks; b++) finalBytes.push(dataBlocks[b][i]);
  }
  for (let i = 0; i < spec.ecBytes; i++) {
    for (let b = 0; b < spec.blocks; b++) finalBytes.push(ecBlocks[b][i]);
  }
  return { ver, spec, finalBytes };
}

function buildMatrix(text) {
  const { spec, finalBytes } = encodeBytes(text);
  const n = spec.size;
  const mat = Array.from({ length: n }, () => new Int8Array(n).fill(-1));
  const reserved = Array.from({ length: n }, () => new Uint8Array(n));

  const setFixed = (r, c, v) => {
    if (r >= 0 && r < n && c >= 0 && c < n) {
      mat[r][c] = v;
      reserved[r][c] = 1;
    }
  };

  const drawFinder = (top, left) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        if (top + r < 0 || top + r >= n || left + c < 0 || left + c >= n) continue;
        const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const isBorder = r === 0 || r === 6 || c === 0 || c === 6;
        const isCenter = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        setFixed(top + r, left + c, inOuter && (isBorder || isCenter) ? 1 : 0);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    setFixed(6, i, i % 2 === 0 ? 1 : 0);
    setFixed(i, 6, i % 2 === 0 ? 1 : 0);
  }

  // Alignment patterns
  if (spec.align.length >= 2) {
    const c = spec.align[1];
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        const isDark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
        setFixed(c + dr, c + dc, isDark ? 1 : 0);
      }
    }
  }

  // Dark module & reserve format info areas
  setFixed(n - 8, 8, 1);
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      reserved[8][i] = 1;
      reserved[i][8] = 1;
    }
  }
  for (let i = n - 8; i < n; i++) {
    reserved[8][i] = 1;
    reserved[i][8] = 1;
  }

  // Place data bits (mask 0: (r + c) % 2 === 0)
  const bitStream = [];
  for (const byte of finalBytes) {
    for (let b = 7; b >= 0; b--) bitStream.push((byte >> b) & 1);
  }

  let bitIdx = 0;
  let up = true;
  for (let col = n - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let i = 0; i < n; i++) {
      const r = up ? n - 1 - i : i;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (!reserved[r][c]) {
          const bit = bitIdx < bitStream.length ? bitStream[bitIdx++] : 0;
          const masked = ((r + c) % 2 === 0) ? (bit ^ 1) : bit;
          mat[r][c] = masked;
        }
      }
    }
    up = !up;
  }

  // Format info for ECC Level M (00) + Mask 0 (000) -> 15-bit BCH(15,5) masked with 101010000010010 = 0x5412 -> 0x5412 ^ 0x0000...
  // Precomputed exact 15-bit format string for ECC M (00) + Mask 0 (000): 101010000010010
  const fmtBits = [1, 0, 1, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0];
  const fCoords1 = [[8,0],[8,1],[8,2],[8,3],[8,4],[8,5],[8,7],[8,8],[7,8],[5,8],[4,8],[3,8],[2,8],[1,8],[0,8]];
  const fCoords2 = [[n-1,8],[n-2,8],[n-3,8],[n-4,8],[n-5,8],[n-6,8],[n-7,8],[8,n-8],[8,n-7],[8,n-6],[8,n-5],[8,n-4],[8,n-3],[8,n-2],[8,n-1]];
  for (let i = 0; i < 15; i++) {
    mat[fCoords1[i][0]][fCoords1[i][1]] = fmtBits[i];
    mat[fCoords2[i][0]][fCoords2[i][1]] = fmtBits[i];
  }

  return mat;
}

export function renderQrToCanvas(canvas, text, options = {}) {
  if (!canvas) return;
  const sizePx = options.size || 180;
  const fg = options.fg || '#111215';
  const bg = options.bg || '#FFFFFF';
  const quiet = options.quiet ?? 3;

  const mat = buildMatrix(text);
  const n = mat.length;
  const total = n + quiet * 2;
  const scale = Math.floor(sizePx / total) || 4;
  const actualPx = total * scale;

  canvas.width = actualPx;
  canvas.height = actualPx;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, actualPx, actualPx);

  ctx.fillStyle = fg;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (mat[r][c] === 1) {
        ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
      }
    }
  }
}
