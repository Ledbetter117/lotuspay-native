import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';

function resolveLocalChromium() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) return undefined;
  const cacheDir = join(localAppData, 'ms-playwright');
  if (!existsSync(cacheDir)) return undefined;
  const entries = readdirSync(cacheDir)
    .filter((d) => d.startsWith('chromium-'))
    .sort()
    .reverse();
  for (const dir of entries) {
    const winExe = join(cacheDir, dir, 'chrome-win64', 'chrome.exe');
    if (existsSync(winExe)) return winExe;
    const winLegacy = join(cacheDir, dir, 'chrome-win', 'chrome.exe');
    if (existsSync(winLegacy)) return winLegacy;
  }
  return undefined;
}

const publicDir = resolve(process.cwd(), 'public');
const rawSvg = readFileSync(join(publicDir, 'lotus-icon.svg'), 'utf8');
// iOS apple-touch-icon & maskable PWA icons MUST be full-bleed opaque squares (no rx corners -> avoids black corners on iOS!)
const fullBleedSvg = rawSvg.replace('rx="30"', 'rx="0"');

const targets = [
  { file: 'apple-touch-icon.png', size: 180 },
  { file: 'icon-192.png', size: 192 },
  { file: 'icon-512.png', size: 512 },
];

const executablePath = resolveLocalChromium();
const browser = await chromium.launch(executablePath ? { executablePath } : undefined);

try {
  for (const t of targets) {
    const page = await browser.newPage({
      viewport: { width: t.size, height: t.size },
      deviceScaleFactor: 1,
    });
    await page.setContent(
      `<!doctype html><html><body style="margin:0;padding:0;width:${t.size}px;height:${t.size}px;overflow:hidden;background:#FDF7FA;">${fullBleedSvg.replace(
        '<svg ',
        `<svg width="${t.size}" height="${t.size}" `
      )}</body></html>`
    );
    const outPath = join(publicDir, t.file);
    await page.screenshot({ path: outPath, type: 'png' });
    await page.close();
    console.log(`Generated ${t.file} (${t.size}x${t.size})`);
  }
} finally {
  await browser.close();
}
