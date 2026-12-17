import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function lotusPwaOfflinePlugin(): Plugin {
  let outDir = 'dist';
  let publicDir = resolve(process.cwd(), 'public');
  let buildHash = 'dev';

  return {
    name: 'lotus-pwa-offline',
    apply: 'build',
    configResolved(cfg) {
      outDir = cfg.build.outDir;
      publicDir = cfg.publicDir;
    },
    generateBundle(_options, bundle) {
      // Relative URLs make the precache manifest work seamlessly at '/' AND GitHub Pages sub-paths ('/lotuspay/')!
      const urls = new Set<string>([
        './',
        'index.html',
        'manifest.webmanifest',
        'lotus-icon.svg',
        'apple-touch-icon.png',
        'icon-192.png',
        'icon-512.png',
        'OFL-1.1.txt',
        'THIRD-PARTY-NOTICES.txt',
        'PRIVACY.txt',
      ]);

      // Hash the ACTUAL byte contents of all emitted bundles + static precached public assets (B-07)
      const hasher = createHash('sha256');
      const hashedBundleFiles = new Set<string>();

      for (const fileName of Object.keys(bundle).sort()) {
        if (fileName.endsWith('.map')) continue;
        const entry = bundle[fileName]!;
        hasher.update(`bundle:${fileName}\0`);
        if (entry.type === 'chunk') {
          hasher.update(entry.code);
        } else {
          hasher.update(entry.source);
        }
        hasher.update('\0');
        hashedBundleFiles.add(fileName.replace(/^\/+/, ''));

        // Precache all JS/CSS bundles + Latin woff2 fonts (avoid 70+ unused non-Latin/legacy woff stampede!)
        const isCoreBundle = fileName.endsWith('.js') || fileName.endsWith('.css');
        const isLatinWoff2 = fileName.includes('-latin-') && fileName.endsWith('.woff2');
        if (isCoreBundle || isLatinWoff2) {
          urls.add(fileName.replace(/^\/+/, ''));
        }
      }

      // Hash static precached public assets + pre-stamped sw.js so manifest/icon/license/SW updates rotate CACHE_NAME
      const publicCandidates = [...urls, 'sw.js'].sort();
      for (const relPath of publicCandidates) {
        if (relPath === './' || hashedBundleFiles.has(relPath)) continue;
        const absPath = resolve(publicDir, relPath);
        if (existsSync(absPath)) {
          hasher.update(`public:${relPath}\0`);
          hasher.update(readFileSync(absPath));
          hasher.update('\0');
        }
      }

      buildHash = hasher.digest('hex').slice(0, 10);
      this.emitFile({
        type: 'asset',
        fileName: 'precache-manifest.json',
        source: JSON.stringify(
          { version: `lotuspay-cache-${buildHash}`, urls: [...urls].sort() },
          null,
          2
        ),
      });
    },
    closeBundle() {
      // Stamp content-hashed CACHE_NAME into dist/sw.js so every deploy rotates & cleans old caches cleanly
      try {
        const swPath = resolve(process.cwd(), outDir, 'sw.js');
        const raw = readFileSync(swPath, 'utf8');
        const stamped = raw.replace('__LOTUS_CACHE_NAME__', `lotuspay-cache-${buildHash}`);
        writeFileSync(swPath, stamped, 'utf8');
      } catch {
        // Ignore if sw.js absent
      }
    },
  };
}

export default defineConfig({
  base: process.env.VITE_BASE_PATH || './',
  plugins: [react(), tailwindcss(), lotusPwaOfflinePlugin()],
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    globals: false,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-zod': ['zod'],
        },
      },
    },
  },
});
