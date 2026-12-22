/**
 * Zero-dependency deterministic offline QR Code encoder (ISO/IEC 18004 Byte-mode, ECC Level M).
 *
 * Generates crisp vector `<svg>` path data 100% locally on-device with zero network calls,
 * preserving LotusPay's strict Content-Security-Policy and Airplane-Mode privacy guarantee.
 */

export const LOTUSPAY_INSTALL_URL = 'https://ledbetter117.github.io/lotuspay-native/?install=1';
export const LOTUSPAY_PUBLIC_URL = 'https://ledbetter117.github.io/lotuspay-native/';

interface VersionSpecM {
  readonly version: number;
  readonly dataCodewords: number;
  readonly ecPerBlock: number;
  readonly numBlocks: number;
  readonly alignCenters: readonly number[];
}

// ISO/IEC 18004 Table 9 & Annex E — Error Correction Level M (~15% recovery), Versions 1..6 (up to 106 UTF-8 bytes)
const VERSION_SPECS_M: readonly VersionSpecM[] = [
  { version: 1, dataCodewords: 16, ecPerBlock: 10, numBlocks: 1, alignCenters: [] },
  { version: 2, dataCodewords: 28, ecPerBlock: 16, numBlocks: 1, alignCenters: [6, 18] },
  { version: 3, dataCodewords: 44, ecPerBlock: 26, numBlocks: 1, alignCenters: [6, 22] },
  { version: 4, dataCodewords: 64, ecPerBlock: 18, numBlocks: 2, alignCenters: [6, 26] },
  { version: 5, dataCodewords: 86, ecPerBlock: 24, numBlocks: 2, alignCenters: [6, 30] },
  { version: 6, dataCodewords: 108, ecPerBlock: 16, numBlocks: 4, alignCenters: [6, 34] },
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_EXP[i + 255] = x;
    GF_LOG[x] = i;
    x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
  }
  GF_EXP[510] = GF_EXP[255]!;
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function reedSolomonRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  let gen = new Uint8Array([1]);
  for (let i = 0; i < ecLen; i++) {
    const next = new Uint8Array(gen.length + 1);
    const root = GF_EXP[i]!;
    for (let j = 0; j < gen.length; j++) {
      next[j]! ^= gen[j]!;
      next[j + 1]! ^= gfMul(gen[j]!, root);
    }
    gen = next;
  }
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i]! ^ rem[0]!;
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) {
        rem[j]! ^= gfMul(gen[j + 1]!, factor);
      }
    }
  }
  return rem;
}

function computeFormatBitsM(mask: number): number {
  // ECC Level M indicator = 00 -> 5-bit format payload = (0b00 << 3) | mask
  const data5 = mask & 0x07;
  let rem = data5 << 10;
  for (let bit = 14; bit >= 10; bit--) {
    if ((rem >> bit) & 1) {
      rem ^= 0x537 << (bit - 10);
    }
  }
  return ((data5 << 10) | rem) ^ 0x5412;
}

function maskPredicate(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function writeFormatBits(grid: Uint8Array[], isFunc: Uint8Array[], size: number, mask: number): void {
  const fmt = computeFormatBitsM(mask);
  const bit = (i: number) => (fmt >> i) & 1;

  // Copy 1: around top-left finder pattern (skipping timing row/col 6)
  const topCoords: readonly [number, number][] = [
    [0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8],
    [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0],
  ];
  for (let i = 0; i < 15; i++) {
    const [r, c] = topCoords[i]!;
    grid[r]![c] = bit(i);
    isFunc[r]![c] = 1;
  }

  // Copy 2: top-right horizontal (bits 0..7) + bottom-left vertical (bits 8..14)
  for (let i = 0; i < 8; i++) {
    grid[8]![size - 1 - i] = bit(i);
    isFunc[8]![size - 1 - i] = 1;
  }
  for (let i = 8; i < 15; i++) {
    grid[size - 15 + i]![8] = bit(i);
    isFunc[size - 15 + i]![8] = 1;
  }
}

function computePenalty(grid: Uint8Array[], size: number): number {
  let score = 0;

  const linePenalty = (getCell: (idx: number) => number) => {
    let runColor = getCell(0);
    let runLen = 1;
    for (let i = 1; i < size; i++) {
      const v = getCell(i);
      if (v === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5);
        runColor = v;
        runLen = 1;
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5);

    // ISO/IEC 18004:2015 §7.8.3.1 N3 includes the 4-module light quiet zone on both ends
    let history = 0;
    for (let i = 0; i < size + 4; i++) {
      const v = i < size ? getCell(i) : 0;
      history = ((history << 1) & 0x7ff) | v;
      if (i >= 6 && (history === 0b10111010000 || history === 0b00001011101)) {
        score += 40;
      }
    }
  };

  for (let r = 0; r < size; r++) linePenalty((c) => grid[r]![c]!);
  for (let c = 0; c < size; c++) linePenalty((r) => grid[r]![c]!);

  let dark = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const v = grid[r]![c]!;
      dark += v;
      if (r + 1 < size && c + 1 < size) {
        if (v === grid[r]![c + 1] && v === grid[r + 1]![c] && v === grid[r + 1]![c + 1]) {
          score += 3;
        }
      }
    }
  }

  const total = size * size;
  const k = Math.floor(Math.abs(dark * 20 - total * 10) / total);
  return score + k * 10;
}

export interface QrMatrix {
  readonly version: number;
  readonly size: number;
  readonly mask: number;
  readonly modules: readonly (readonly boolean[])[];
}

export function encodeQrMatrix(text: string): QrMatrix {
  const utf8 = new TextEncoder().encode(text);
  if (utf8.length === 0) {
    throw new RangeError('QR payload cannot be empty.');
  }
  const spec = VERSION_SPECS_M.find((s) => Math.floor((s.dataCodewords * 8 - 12) / 8) >= utf8.length);
  if (!spec) {
    throw new RangeError(`QR payload exceeds Version 6-M capacity (106 bytes): got ${utf8.length} bytes.`);
  }

  // 1. Pack Byte-mode (0100) + 8-bit length + payload + terminator + 0xEC/0x11 pad bytes
  const bitCapacity = spec.dataCodewords * 8;
  const bits: number[] = [0, 1, 0, 0];
  for (let b = 7; b >= 0; b--) bits.push((utf8.length >> b) & 1);
  for (const byte of utf8) {
    for (let b = 7; b >= 0; b--) bits.push((byte >> b) & 1);
  }
  const term = Math.min(4, bitCapacity - bits.length);
  for (let i = 0; i < term; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataBytes = new Uint8Array(spec.dataCodewords);
  for (let i = 0; i < bits.length / 8; i++) {
    let val = 0;
    for (let b = 0; b < 8; b++) val = (val << 1) | bits[i * 8 + b]!;
    dataBytes[i] = val;
  }
  for (let i = bits.length / 8, padIdx = 0; i < spec.dataCodewords; i++, padIdx++) {
    dataBytes[i] = padIdx % 2 === 0 ? 0xec : 0x11;
  }

  // 2. Split into equal blocks, compute Reed-Solomon EC codewords, and interleave
  const blockLen = spec.dataCodewords / spec.numBlocks;
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  for (let b = 0; b < spec.numBlocks; b++) {
    const slice = dataBytes.subarray(b * blockLen, (b + 1) * blockLen);
    dataBlocks.push(slice);
    ecBlocks.push(reedSolomonRemainder(slice, spec.ecPerBlock));
  }
  const stream: number[] = [];
  for (let i = 0; i < blockLen; i++) {
    for (let b = 0; b < spec.numBlocks; b++) stream.push(dataBlocks[b]![i]!);
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (let b = 0; b < spec.numBlocks; b++) stream.push(ecBlocks[b]![i]!);
  }

  // 3. Lay out function patterns on (17 + 4 * version) grid
  const size = 17 + 4 * spec.version;
  const baseGrid = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

  const placeFinder = (topR: number, leftC: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = topR + dr;
        const c = leftC + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        baseGrid[r]![c] = inOuter && (onBorder || inCore) ? 1 : 0;
        isFunc[r]![c] = 1;
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  for (const ar of spec.alignCenters) {
    for (const ac of spec.alignCenters) {
      if (isFunc[ar]![ac]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          baseGrid[ar + dr]![ac + dc] = dark ? 1 : 0;
          isFunc[ar + dr]![ac + dc] = 1;
        }
      }
    }
  }

  for (let i = 8; i < size - 8; i++) {
    const dark = i % 2 === 0 ? 1 : 0;
    if (!isFunc[6]![i]) {
      baseGrid[6]![i] = dark;
      isFunc[6]![i] = 1;
    }
    if (!isFunc[i]![6]) {
      baseGrid[i]![6] = dark;
      isFunc[i]![6] = 1;
    }
  }

  // Always-dark module at (4 * V + 9, 8) = (size - 8, 8) and reserve format slots
  baseGrid[size - 8]![8] = 1;
  isFunc[size - 8]![8] = 1;
  writeFormatBits(baseGrid, isFunc, size, 0);

  // 4. Zigzag data + EC bit placement (with trailing 0 remainder bits)
  let bitIdx = 0;
  const totalStreamBits = stream.length * 8;
  let upward = true;
  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = rightCol - dc;
        if (isFunc[r]![c]) continue;
        let bit = 0;
        if (bitIdx < totalStreamBits) {
          bit = (stream[bitIdx >> 3]! >> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        baseGrid[r]![c] = bit;
      }
    }
    upward = !upward;
  }

  // 5. Evaluate all 8 masks under ISO/IEC 18004 penalty rules and pick lowest penalty
  let bestMask = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestGrid: Uint8Array[] = baseGrid;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = baseGrid.map((row) => new Uint8Array(row));
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFunc[r]![c] && maskPredicate(mask, r, c)) {
          candidate[r]![c]! ^= 1;
        }
      }
    }
    writeFormatBits(candidate, isFunc, size, mask);
    const penalty = computePenalty(candidate, size);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMask = mask;
      bestGrid = candidate;
    }
  }

  return {
    version: spec.version,
    size,
    mask: bestMask,
    modules: bestGrid.map((row) => Array.from(row, (v) => v === 1)),
  };
}

export function buildQrSvgPath(qr: QrMatrix, quietZoneModules = 4): { viewBoxSize: number; pathData: string } {
  const viewBoxSize = qr.size + quietZoneModules * 2;
  const parts: string[] = [];
  for (let r = 0; r < qr.size; r++) {
    const row = qr.modules[r]!;
    for (let c = 0; c < qr.size; c++) {
      if (row[c]) {
        parts.push(`M${c + quietZoneModules} ${r + quietZoneModules}h1v1h-1z`);
      }
    }
  }
  return { viewBoxSize, pathData: parts.join('') };
}
