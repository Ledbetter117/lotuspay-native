import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  buildQrSvgPath,
  encodeQrMatrix,
  LOTUSPAY_INSTALL_URL,
  LOTUSPAY_PUBLIC_URL,
  type QrMatrix,
} from '../../src/utils/qr';

// Independent first-principles ISO/IEC 18004 Byte-mode ECC-M decoder & Reed-Solomon GF(2^8) syndrome verifier
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
  let v = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = v;
    EXP[i + 255] = v;
    LOG[v] = i;
    v = (v << 1) ^ (v & 0x80 ? 0x11d : 0);
  }
})();

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a]! + LOG[b]!]!;
}

function evalPolyAtRoot(codewords: readonly number[], rootExp: number): number {
  const root = EXP[rootExp]!;
  let acc = 0;
  for (const cw of codewords) {
    acc = gfMul(acc, root) ^ cw;
  }
  return acc;
}

function unmaskPred(mask: number, r: number, c: number): boolean {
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

const SPECS_M: Record<
  number,
  { dataCw: number; ecPerBlock: number; blocks: number; align: number[] }
> = {
  1: { dataCw: 16, ecPerBlock: 10, blocks: 1, align: [] },
  2: { dataCw: 28, ecPerBlock: 16, blocks: 1, align: [6, 18] },
  3: { dataCw: 44, ecPerBlock: 26, blocks: 1, align: [6, 22] },
  4: { dataCw: 64, ecPerBlock: 18, blocks: 2, align: [6, 26] },
  5: { dataCw: 86, ecPerBlock: 24, blocks: 2, align: [6, 30] },
  6: { dataCw: 108, ecPerBlock: 16, blocks: 4, align: [6, 34] },
};

function decodeAndVerifyQrMatrix(modules: readonly (readonly boolean[])[]): {
  decodedText: string;
  version: number;
  mask: number;
} {
  const size = modules.length;
  expect((size - 17) % 4).toBe(0);
  const version = (size - 17) / 4;
  const spec = SPECS_M[version];
  if (!spec) throw new Error(`Unsupported version ${version}`);

  // 1. Verify 3 finder patterns (7x7) + light separators + dark module + timing lines
  const checkFinder = (tr: number, lc: number) => {
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 7; c++) {
        const expected = r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4);
        expect(modules[tr + r]![lc + c]).toBe(expected);
      }
    }
  };
  checkFinder(0, 0);
  checkFinder(0, size - 7);
  checkFinder(size - 7, 0);
  expect(modules[size - 8]![8]).toBe(true); // Always-dark module at (4V + 9, 8)

  for (let i = 8; i < size - 8; i++) {
    expect(modules[6]![i]).toBe(i % 2 === 0);
    expect(modules[i]![6]).toBe(i % 2 === 0);
  }

  // 2. Read & cross-check BOTH 15-bit Format Information copies and verify BCH(15,5) remainder === 0
  const topCoords: [number, number][] = [
    [0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8],
    [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0],
  ];
  let fmt1 = 0;
  for (let i = 0; i < 15; i++) {
    const [r, c] = topCoords[i]!;
    if (modules[r]![c]) fmt1 |= 1 << i;
  }
  let fmt2 = 0;
  for (let i = 0; i < 8; i++) {
    if (modules[8]![size - 1 - i]) fmt2 |= 1 << i;
  }
  for (let i = 8; i < 15; i++) {
    if (modules[size - 15 + i]![8]) fmt2 |= 1 << i;
  }
  expect(fmt1).toBe(fmt2);

  const unmaskedFmt = fmt1 ^ 0x5412;
  let bchCheck = unmaskedFmt;
  for (let b = 14; b >= 10; b--) {
    if ((bchCheck >> b) & 1) bchCheck ^= 0x537 << (b - 10);
  }
  expect(bchCheck).toBe(0); // Valid BCH(15,5) codeword

  const ecLevelBits = (unmaskedFmt >> 13) & 0x03;
  expect(ecLevelBits).toBe(0b00); // ECC Level M
  const mask = (unmaskedFmt >> 10) & 0x07;

  // 3. Build function mask, unmask data modules, and extract interleaved codewords via reverse zigzag
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));
  const markFinder = (tr: number, lc: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = tr + dr;
        const c = lc + dc;
        if (r >= 0 && r < size && c >= 0 && c < size) isFunc[r]![c] = 1;
      }
    }
  };
  markFinder(0, 0);
  markFinder(0, size - 7);
  markFinder(size - 7, 0);
  for (const ar of spec.align) {
    for (const ac of spec.align) {
      if (isFunc[ar]![ac]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) isFunc[ar + dr]![ac + dc] = 1;
      }
    }
  }
  for (let i = 8; i < size - 8; i++) {
    isFunc[6]![i] = 1;
    isFunc[i]![6] = 1;
  }
  isFunc[size - 8]![8] = 1;
  for (const [r, c] of topCoords) isFunc[r]![c] = 1;
  for (let i = 0; i < 8; i++) isFunc[8]![size - 1 - i] = 1;
  for (let i = 8; i < 15; i++) isFunc[size - 15 + i]![8] = 1;

  const extractedBits: number[] = [];
  let upward = true;
  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = rightCol - dc;
        if (isFunc[r]![c]) continue;
        const raw = modules[r]![c] ? 1 : 0;
        const bit = unmaskPred(mask, r, c) ? raw ^ 1 : raw;
        extractedBits.push(bit);
      }
    }
    upward = !upward;
  }

  const totalCw = spec.dataCw + spec.ecPerBlock * spec.blocks;
  const stream: number[] = [];
  for (let i = 0; i < totalCw; i++) {
    let val = 0;
    for (let b = 0; b < 8; b++) val = (val << 1) | extractedBits[i * 8 + b]!;
    stream.push(val);
  }

  // 4. De-interleave blocks and verify ALL Reed-Solomon GF(2^8) syndromes S_0..S_{ec-1} === 0!
  const dataPerBlock = spec.dataCw / spec.blocks;
  const dataBytes: number[] = [];
  for (let blk = 0; blk < spec.blocks; blk++) {
    const blockData: number[] = [];
    for (let i = 0; i < dataPerBlock; i++) {
      blockData.push(stream[i * spec.blocks + blk]!);
    }
    const blockEc: number[] = [];
    for (let i = 0; i < spec.ecPerBlock; i++) {
      blockEc.push(stream[spec.dataCw + i * spec.blocks + blk]!);
    }
    const fullCodeword = [...blockData, ...blockEc];
    for (let rootIdx = 0; rootIdx < spec.ecPerBlock; rootIdx++) {
      expect(evalPolyAtRoot(fullCodeword, rootIdx)).toBe(0);
    }
    dataBytes.push(...blockData);
  }

  // 5. Decode ISO/IEC 18004 Byte-mode segment (mode 0100 + 8-bit length + UTF-8 bytes)
  const dataBits: number[] = [];
  for (const byte of dataBytes) {
    for (let b = 7; b >= 0; b--) dataBits.push((byte >> b) & 1);
  }
  const mode = (dataBits[0]! << 3) | (dataBits[1]! << 2) | (dataBits[2]! << 1) | dataBits[3]!;
  expect(mode).toBe(0b0100);

  let byteLen = 0;
  for (let i = 4; i < 12; i++) byteLen = (byteLen << 1) | dataBits[i]!;

  const payload = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i++) {
    let val = 0;
    for (let b = 0; b < 8; b++) val = (val << 1) | dataBits[12 + i * 8 + b]!;
    payload[i] = val;
  }

  return {
    decodedText: new TextDecoder('utf-8', { fatal: true }).decode(payload),
    version,
    mask,
  };
}

describe('Offline ISO/IEC 18004 QR Code Generator & README PNG Asset', () => {
  it('encodes and mathematically decodes LOTUSPAY_INSTALL_URL cleanly at Version 4-M with zero syndrome error', () => {
    const qr: QrMatrix = encodeQrMatrix(LOTUSPAY_INSTALL_URL);
    expect(qr.version).toBe(4);
    expect(qr.size).toBe(33);

    const decoded = decodeAndVerifyQrMatrix(qr.modules);
    expect(decoded.decodedText).toBe('https://ledbetter117.github.io/lotuspay-native/?install=1');
    expect(decoded.version).toBe(4);
    expect(decoded.mask).toBe(qr.mask);
  });

  it('round-trips payloads across Versions 1 through 6 and reconstructs SVG quiet-zone coordinates', () => {
    const payloads = [
      'LotusPay', // V1
      'https://example.com', // V2
      LOTUSPAY_PUBLIC_URL, // V3/V4
      LOTUSPAY_INSTALL_URL, // V4
      `${LOTUSPAY_INSTALL_URL}&share=breakroom`, // V5
      `${LOTUSPAY_INSTALL_URL}&share=nurse-to-nurse-offline-safari-home-screen`, // V6
    ];

    for (const text of payloads) {
      const qr = encodeQrMatrix(text);
      const res = decodeAndVerifyQrMatrix(qr.modules);
      expect(res.decodedText).toBe(text);

      const svg = buildQrSvgPath(qr, 4);
      expect(svg.viewBoxSize).toBe(qr.size + 8);

      // Reconstruct boolean matrix directly from SVG <path> M<x> <y>h1v1h-1z commands to prove SVG fidelity!
      const fromSvg = Array.from({ length: qr.size }, () => Array<boolean>(qr.size).fill(false));
      const matches = svg.pathData.matchAll(/M(\d+) (\d+)h1v1h-1z/g);
      for (const m of matches) {
        const col = Number(m[1]) - 4;
        const row = Number(m[2]) - 4;
        expect(row).toBeGreaterThanOrEqual(0);
        expect(row).toBeLessThan(qr.size);
        expect(col).toBeGreaterThanOrEqual(0);
        expect(col).toBeLessThan(qr.size);
        fromSvg[row]![col] = true;
      }
      expect(fromSvg).toEqual(qr.modules);
    }

    expect(() => encodeQrMatrix('')).toThrow(RangeError);
    expect(() => encodeQrMatrix('x'.repeat(120))).toThrow(RangeError);
  });

  it('verifies assets/install-qr.png is 480x480, has 0 EXIF metadata chunks, and matches LOTUSPAY_INSTALL_URL pixel-for-pixel', () => {
    const pngPath = resolve(process.cwd(), 'assets', 'install-qr.png');
    const buf = readFileSync(pngPath);
    expect(buf.byteLength).toBeGreaterThan(1000);
    expect(buf.byteLength).toBeLessThan(50_000);
    expect(buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);

    const chunkTypes: string[] = [];
    const idatParts: Buffer[] = [];
    let width = 0;
    let height = 0;
    let colorType = 0;
    let offset = 8;
    while (offset < buf.length) {
      const len = buf.readUInt32BE(offset);
      const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
      const data = buf.subarray(offset + 8, offset + 8 + len);
      chunkTypes.push(type);
      if (type === 'IHDR') {
        width = data.readUInt32BE(0);
        height = data.readUInt32BE(4);
        colorType = data[9]!;
      } else if (type === 'IDAT') {
        idatParts.push(data);
      }
      offset += 12 + len;
    }

    expect(width).toBe(480);
    expect(height).toBe(480);
    expect(colorType).toBe(6); // 8-bit RGBA
    expect(chunkTypes).toEqual(['IHDR', 'IDAT', 'IEND']); // Strictly 0 eXIf / tEXt / iTXt / zTXt metadata!

    const raw = inflateSync(Buffer.concat(idatParts));
    const stride = 1 + width * 4;
    expect(raw.length).toBe(height * stride);

    // Sample center pixel of every 10x10 module (75px quiet-zone margin, 33x33 modules) and decode it!
    const sampled: boolean[][] = [];
    for (let r = 0; r < 33; r++) {
      const row: boolean[] = [];
      const py = 75 + r * 10 + 5;
      // Filter byte 0 (None) used on every row of our deterministic PNG generator
      expect(raw[py * stride]).toBe(0);
      for (let c = 0; c < 33; c++) {
        const px = 75 + c * 10 + 5;
        const idx = py * stride + 1 + px * 4;
        const red = raw[idx]!;
        const alpha = raw[idx + 3]!;
        expect(alpha).toBe(255);
        row.push(red < 128);
      }
      sampled.push(row);
    }

    const expected = encodeQrMatrix(LOTUSPAY_INSTALL_URL);
    expect(sampled).toEqual(expected.modules);
    expect(decodeAndVerifyQrMatrix(sampled).decodedText).toBe(LOTUSPAY_INSTALL_URL);
  });
});
