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

const root = process.cwd();
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const version = pkg.version || '1.0.0';
const distDir = join(root, 'dist');
const releaseDir = join(root, 'release');
const bundleName = `lotuspay-v${version}-iphone-pwa`;
const stageDir = join(releaseDir, bundleName);
const appStageDir = join(stageDir, 'app');
const zipPath = join(releaseDir, `${bundleName}.zip`);

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function listFilesRecursive(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...listFilesRecursive(full));
    } else {
      out.push(full);
    }
  }
  return out.sort();
}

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
];

for (const f of requiredDistFiles) {
  if (!existsSync(join(distDir, f))) {
    throw new Error(`Missing required PWA build artifact: dist/${f}`);
  }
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
];

for (const d of extraDocs) {
  if (existsSync(d.src)) {
    cpSync(d.src, d.dst);
  }
}

// Write release metadata
const appFiles = listFilesRecursive(appStageDir);
const manifest = {
  name: 'LotusPay',
  version,
  cacheVersion: precacheManifest.version,
  packagedAt: new Date().toISOString(),
  architecture: '100% static client-side offline-first PWA (zero backend, zero tracking)',
  iosReady: {
    appleTouchIcon: 'app/apple-touch-icon.png (180x180 PNG)',
    manifest: 'app/manifest.webmanifest (standalone, scope-relative)',
    serviceWorker: 'app/sw.js (scope-relative precache + offline fallback)',
    basePathPortable: true,
  },
  fileCount: appFiles.length,
  totalBytes: appFiles.reduce((acc, f) => acc + statSync(f).size, 0),
};
writeFileSync(join(stageDir, 'RELEASE-MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

// 3. Create portable ZIP archive (Windows PowerShell or POSIX zip)
if (process.platform === 'win32') {
  execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path '${stageDir}\\*' -DestinationPath '${zipPath}' -Force`,
    ],
    { stdio: 'inherit' }
  );
} else {
  execFileSync('zip', ['-r', '-q', zipPath, '.'], { cwd: stageDir, stdio: 'inherit' });
}

// 4. Write SHA256SUMS.txt for tamper verification
const checksumLines = [
  `${sha256File(zipPath)}  ${bundleName}.zip`,
  ...listFilesRecursive(stageDir).map(
    (f) => `${sha256File(f)}  ${bundleName}/${relative(stageDir, f).replace(/\\/g, '/')}`
  ),
];
writeFileSync(join(releaseDir, 'SHA256SUMS.txt'), checksumLines.join('\n') + '\n', 'utf8');

const zipKb = (statSync(zipPath).size / 1024).toFixed(1);
console.log(`\nPackaged isolated LotusPay iPhone PWA release:`);
console.log(`  Bundle dir : ${resolve(stageDir)}`);
console.log(`  Zip archive: ${resolve(zipPath)} (${zipKb} KB)`);
console.log(`  Checksums  : ${resolve(releaseDir, 'SHA256SUMS.txt')}`);
console.log(`  SW Cache   : ${precacheManifest.version} (${precacheManifest.urls.length} precached URLs)`);
