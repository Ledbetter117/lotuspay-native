import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { deflateRawSync } from 'node:zlib';

const root = process.env.LOTUSPAY_ROOT ? resolve(process.env.LOTUSPAY_ROOT) : process.cwd();
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const version = pkg.version || '1.0.0';
const distDir = process.env.LOTUSPAY_DIST_DIR ? resolve(process.env.LOTUSPAY_DIST_DIR) : join(root, 'dist');
const releaseDir = process.env.LOTUSPAY_RELEASE_DIR ? resolve(process.env.LOTUSPAY_RELEASE_DIR) : join(root, 'release');
const bundleName = `lotuspay-v${version}-iphone-pwa`;
const stageDir = join(releaseDir, bundleName);
const appStageDir = join(stageDir, 'app');
const zipPath = join(releaseDir, `${bundleName}.zip`);

const DEFAULT_FALLBACK_EPOCH = 1765843200; // 2025-12-16T00:00:00Z fallback when outside Git

function resolveSourceDateEpoch(repoRoot) {
  const rawEnv = process.env.SOURCE_DATE_EPOCH;
  if (rawEnv !== undefined && rawEnv !== '') {
    if (!/^\d+$/.test(rawEnv.trim())) {
      throw new Error(`Invalid SOURCE_DATE_EPOCH (expected integer Unix seconds): ${rawEnv}`);
    }
    const parsed = Number(rawEnv.trim());
    if (!Number.isSafeInteger(parsed) || parsed < 315532800) {
      throw new Error(`SOURCE_DATE_EPOCH must be >= 315532800 (1980-01-01 UTC): ${rawEnv}`);
    }
    return parsed;
  }
  try {
    const out = execFileSync('git', ['log', '-1', '--format=%ct'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const parsed = Number(out);
    if (Number.isSafeInteger(parsed) && parsed >= 315532800) {
      return parsed;
    }
  } catch {
    // Non-git tarball/fixture fallback
  }
  return DEFAULT_FALLBACK_EPOCH;
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function cmpAscii(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function listFilesRecursive(dir) {
  const out = [];
  for (const entry of readdirSync(dir).sort(cmpAscii)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...listFilesRecursive(full));
    } else {
      out.push(full);
    }
  }
  return out.sort((a, b) => cmpAscii(relative(dir, a).replace(/\\/g, '/'), relative(dir, b).replace(/\\/g, '/')));
}

// Pure Node stdlib IEEE 802.3 CRC-32 + deterministic PKWARE ZIP writer
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = (CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosDateTime(epochSec) {
  const dt = new Date(epochSec * 1000);
  const year = Math.min(2107, Math.max(1980, dt.getUTCFullYear()));
  const month = dt.getUTCMonth() + 1;
  const day = dt.getUTCDate();
  const hours = dt.getUTCHours();
  const minutes = dt.getUTCMinutes();
  const seconds = Math.floor(dt.getUTCSeconds() / 2);
  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

function writeDeterministicZip(sourceDir, destinationZip, epochSec) {
  const { dosTime, dosDate } = toDosDateTime(epochSec);
  const files = listFilesRecursive(sourceDir);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const fullPath of files) {
    const posixRel = relative(sourceDir, fullPath).replace(/\\/g, '/');
    const nameBuf = Buffer.from(posixRel, 'utf8');
    const rawData = readFileSync(fullPath);
    const checksum = crc32(rawData);
    const deflated = deflateRawSync(rawData, { level: 9 });
    const useDeflate = deflated.length < rawData.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflated : rawData;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed: 2.0
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x0314, 4); // version made by: UNIX 2.0
    centralHeader.writeUInt16LE(20, 6); // version needed: 2.0
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal file attrs
    centralHeader.writeUInt32LE(0x81a40000 >>> 0, 38); // regular file rw-r--r--
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  writeFileSync(destinationZip, Buffer.concat([...localParts, centralDirBuf, eocd]));
}

const sourceDateEpoch = resolveSourceDateEpoch(root);

// 1. Validate dist/ artifacts exist and Service Worker hash is stamped
if (!existsSync(distDir)) {
  throw new Error('dist/ not found. Run "npm run build" before packaging a release.');
}

const requiredDistFiles = [
  'index.html',
  'manifest.webmanifest',
  'sw.js',
  'precache-manifest.json',
  'lotus-icon.svg',
  'apple-touch-icon.png',
  'icon-192.png',
  'icon-512.png',
  'THIRD-PARTY-NOTICES.txt',
  'PRIVACY.txt',
];

for (const f of requiredDistFiles) {
  if (!existsSync(join(distDir, f))) {
    throw new Error(`Missing required PWA build artifact: dist/${f}`);
  }
}

const distFiles = listFilesRecursive(distDir);
const hasBundledFonts = distFiles.some((f) => /\.(woff2?)$/i.test(f));
const oflDistPath = join(distDir, 'OFL-1.1.txt');
if (hasBundledFonts && !existsSync(oflDistPath)) {
  throw new Error(
    'Missing required SIL Open Font License text: dist/OFL-1.1.txt (dist/ contains bundled .woff/.woff2 fonts).'
  );
}

const swText = readFileSync(join(distDir, 'sw.js'), 'utf8');
if (swText.includes('__LOTUS_CACHE_NAME__')) {
  throw new Error('dist/sw.js still contains unstamped __LOTUS_CACHE_NAME__ placeholder!');
}

const precacheManifest = JSON.parse(readFileSync(join(distDir, 'precache-manifest.json'), 'utf8'));

// 2. Assemble clean isolated standalone bundle
mkdirSync(releaseDir, { recursive: true });
rmSync(stageDir, { recursive: true, force: true });
rmSync(zipPath, { force: true });
mkdirSync(appStageDir, { recursive: true });

cpSync(distDir, appStageDir, { recursive: true });

const extraDocs = [
  { src: join(root, 'docs', 'IPHONE-INSTALL-GUIDE.md'), dst: join(stageDir, 'IPHONE-INSTALL-GUIDE.md') },
  { src: join(root, 'docs', 'IOS-NATIVE-PACKAGING.md'), dst: join(stageDir, 'IOS-NATIVE-PACKAGING.md') },
  { src: join(root, 'LICENSE'), dst: join(stageDir, 'LICENSE') },
  { src: join(root, 'PRIVACY.md'), dst: join(stageDir, 'PRIVACY.md') },
  { src: oflDistPath, dst: join(stageDir, 'OFL-1.1.txt') },
  { src: join(distDir, 'THIRD-PARTY-NOTICES.txt'), dst: join(stageDir, 'THIRD-PARTY-NOTICES.txt') },
  { src: join(distDir, 'PRIVACY.txt'), dst: join(stageDir, 'PRIVACY.txt') },
];

for (const d of extraDocs) {
  if (existsSync(d.src)) {
    cpSync(d.src, d.dst);
  }
}

// Write deterministic release metadata
const appFiles = listFilesRecursive(appStageDir);
const manifest = {
  name: 'LotusPay',
  version,
  cacheVersion: precacheManifest.version,
  sourceDateEpoch,
  packagedAt: new Date(sourceDateEpoch * 1000).toISOString(),
  architecture: '100% static client-side offline-first PWA (zero backend, zero tracking)',
  iosReady: {
    appleTouchIcon: 'app/apple-touch-icon.png (180x180 PNG)',
    manifest: 'app/manifest.webmanifest (standalone, scope-relative)',
    serviceWorker: 'app/sw.js (scope-relative precache + offline fallback)',
    basePathPortable: true,
  },
  licenses: {
    application: 'LICENSE',
    thirdPartyNotices: 'THIRD-PARTY-NOTICES.txt',
    privacy: 'PRIVACY.txt',
    ...(existsSync(join(stageDir, 'OFL-1.1.txt')) ? { fonts: 'OFL-1.1.txt' } : {}),
  },
  fileCount: appFiles.length,
  totalBytes: appFiles.reduce((acc, f) => acc + statSync(f).size, 0),
};
writeFileSync(join(stageDir, 'RELEASE-MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

// Write per-file checksums inside the bundle so extracted archives verify cleanly anywhere
const bundleChecksumLines = listFilesRecursive(stageDir).map(
  (f) => `${sha256File(f)}  ${relative(stageDir, f).replace(/\\/g, '/')}`
);
writeFileSync(join(stageDir, 'BUNDLE-SHA256SUMS.txt'), bundleChecksumLines.join('\n') + '\n', 'utf8');

// 3. Create byte-for-byte deterministic ZIP archive using SOURCE_DATE_EPOCH
writeDeterministicZip(stageDir, zipPath, sourceDateEpoch);

// 4. Write release/SHA256SUMS.txt covering the uploaded release archive (relative path for `sha256sum -c`)
const zipSha = sha256File(zipPath);
const checksumLines = [`${zipSha}  ${bundleName}.zip`];
writeFileSync(join(releaseDir, 'SHA256SUMS.txt'), checksumLines.join('\n') + '\n', 'utf8');

const zipKb = (statSync(zipPath).size / 1024).toFixed(1);
console.log(`\nPackaged deterministic isolated LotusPay iPhone PWA release:`);
console.log(`  Bundle dir : ${resolve(stageDir)}`);
console.log(`  Zip archive: ${resolve(zipPath)} (${zipKb} KB)`);
console.log(`  ZIP SHA256 : ${zipSha} (SOURCE_DATE_EPOCH=${sourceDateEpoch})`);
console.log(`  Checksums  : ${resolve(releaseDir, 'SHA256SUMS.txt')} (archive) & ${resolve(stageDir, 'BUNDLE-SHA256SUMS.txt')} (contents)`);
console.log(`  SW Cache   : ${precacheManifest.version} (${precacheManifest.urls.length} precached URLs)`);
