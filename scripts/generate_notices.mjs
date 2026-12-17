#!/usr/bin/env node
/**
 * Deterministic generator & CI drift verifier for bundled third-party notices
 * and offline-precached privacy text (pure Node stdlib — zero extra deps).
 *
 * Usage:
 *   node scripts/generate_notices.mjs          # write public/THIRD-PARTY-NOTICES.txt & public/PRIVACY.txt
 *   node scripts/generate_notices.mjs --check  # verify allowlist & zero drift (exit 1 on mismatch)
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ALLOWED_RUNTIME_LICENSES = new Set([
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'OFL-1.1',
]);

const FEATHER_MIT_LICENSE = `The MIT License (MIT)

Copyright (c) 2013-2017 Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

function normalizeLf(text) {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trimEnd() + '\n';
}

function readPackageLicenseText(root, pkgKey, pkgName, spdx) {
  const pkgDir = join(root, pkgKey);
  const candidates = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENSE-MIT', 'LICENSE.MIT'];
  for (const fname of candidates) {
    const abs = join(pkgDir, fname);
    if (existsSync(abs)) {
      return normalizeLf(readFileSync(abs, 'utf8')).trimEnd();
    }
  }
  throw new Error(
    `Missing upstream license text for ${pkgName} (${spdx}) inside ${pkgKey}. Run npm ci or check package integrity.`
  );
}

function buildNotices(root) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  const packages = lock.packages || {};

  const runtimeEntries = [];
  const disallowed = [];

  for (const [pkgKey, meta] of Object.entries(packages)) {
    if (!pkgKey || !pkgKey.startsWith('node_modules/')) continue;
    if (meta.dev) continue;
    const pkgName = pkgKey.replace(/^node_modules\//, '');
    const version = String(meta.version || '').trim();
    const spdx = String(meta.license || '').trim();
    if (!spdx || !ALLOWED_RUNTIME_LICENSES.has(spdx)) {
      disallowed.push(`${pkgName}@${version} (${spdx || 'UNKNOWN'})`);
      continue;
    }
    runtimeEntries.push({ pkgKey, pkgName, version, spdx, role: 'Runtime dependency' });
  }

  // Compiled CSS runtime emission: Tailwind CSS v4 compiles utility CSS into dist/assets/*.css
  const twKey = 'node_modules/tailwindcss';
  const twMeta = packages[twKey];
  if (!twMeta) {
    throw new Error('Expected compiled CSS dependency node_modules/tailwindcss in package-lock.json.');
  }
  const twSpdx = String(twMeta.license || '').trim();
  if (!ALLOWED_RUNTIME_LICENSES.has(twSpdx)) {
    disallowed.push(`tailwindcss@${twMeta.version || ''} (${twSpdx || 'UNKNOWN'})`);
  }
  runtimeEntries.push({
    pkgKey: twKey,
    pkgName: 'tailwindcss',
    version: String(twMeta.version || '').trim(),
    spdx: twSpdx,
    role: 'Compiled CSS emitted into dist/assets/*.css',
  });

  if (disallowed.length > 0) {
    throw new Error(
      `Disallowed or unknown runtime dependency license(s) in package-lock.json: ${disallowed.join(', ')}`
    );
  }

  runtimeEntries.sort((a, b) => a.pkgName.localeCompare(b.pkgName));

  const sections = [
    `LotusPay v${pkg.version || '1.1.0'} — Third-Party Software & Font Notices`,
    '====================================================================',
    '',
    'LotusPay application source code is licensed under the MIT License (see LICENSE).',
    'The Web PWA bundle redistributes or compiles portions of the open-source packages',
    'listed below. Generated deterministically from package-lock.json via',
    'scripts/generate_notices.mjs (verified by CI --check).',
    '',
    'Font License & Reserved Font Name (OFL-1.1) Notice:',
    '- Bundled fonts (@fontsource/inter by The Inter Project Authors / rsms/inter, and',
    '  @fontsource/plus-jakarta-sans by The Plus Jakarta Sans Project Authors) are',
    '  redistributed unmodified under the SIL Open Font License, Version 1.1.',
    '- Reserved Font Names (including "Inter" and "Plus Jakarta Sans" where declared by',
    '  the copyright holders) are respected: LotusPay does not modify or rename these',
    '  fonts. The verbatim OFL-1.1 license text is bundled separately at ./OFL-1.1.txt.',
    '',
    'Windows USB Installer Cross-Language Boundary Notice:',
    '- Optional Windows USB side-loading helper ios/windows/usb_install.py downloads',
    '  pymobiledevice3 (GPL-3.0-or-later) at user runtime when invoking -Prepare.',
    '  pymobiledevice3 is NEVER bundled as offline wheels or binaries inside the',
    '  LotusPay MIT source repository or standalone PWA release archives.',
    '',
    'Included Runtime & Compiled-Output Packages:',
    ...runtimeEntries.map((e) => `- ${e.pkgName} @ ${e.version} (${e.spdx}) — ${e.role}`),
    '- feather-icons (portions bundled in lucide-react) (MIT) — Upstream icon attribution',
    '',
  ];

  for (const entry of runtimeEntries) {
    const licText = readPackageLicenseText(root, entry.pkgKey, entry.pkgName, entry.spdx);
    sections.push(
      '--------------------------------------------------------------------',
      `Package: ${entry.pkgName} @ ${entry.version}`,
      `License: ${entry.spdx}`,
      `Scope  : ${entry.role}`,
      '--------------------------------------------------------------------',
      '',
      licText,
      ''
    );
  }

  sections.push(
    '--------------------------------------------------------------------',
    'Component: Feather Icons (portions included in lucide-react)',
    'License  : MIT',
    'Scope    : Upstream MIT license text required by lucide-react ISC notice',
    '--------------------------------------------------------------------',
    '',
    FEATHER_MIT_LICENSE,
    ''
  );

  return normalizeLf(sections.join('\n'));
}

function buildPrivacyTxt(root) {
  const privacyMdPath = join(root, 'PRIVACY.md');
  if (!existsSync(privacyMdPath)) {
    throw new Error('Missing canonical PRIVACY.md at repository root.');
  }
  return normalizeLf(readFileSync(privacyMdPath, 'utf8'));
}

function main(argv) {
  const checkOnly = argv.includes('--check');
  const unknown = argv.filter((a) => a !== '--check' && a !== '--write');
  if (unknown.length > 0) {
    throw new Error(`Unknown argument(s): ${unknown.join(', ')}`);
  }

  const root = process.env.LOTUSPAY_ROOT ? resolve(process.env.LOTUSPAY_ROOT) : process.cwd();
  const expectedNotices = buildNotices(root);
  const expectedPrivacy = buildPrivacyTxt(root);

  const noticesOut = join(root, 'public', 'THIRD-PARTY-NOTICES.txt');
  const privacyOut = join(root, 'public', 'PRIVACY.txt');

  if (checkOnly) {
    const mismatches = [];
    for (const [label, targetPath, expected] of [
      ['public/THIRD-PARTY-NOTICES.txt', noticesOut, expectedNotices],
      ['public/PRIVACY.txt', privacyOut, expectedPrivacy],
    ]) {
      if (!existsSync(targetPath)) {
        mismatches.push(`${label} is missing (run: node scripts/generate_notices.mjs)`);
        continue;
      }
      const actual = normalizeLf(readFileSync(targetPath, 'utf8'));
      if (actual !== expected) {
        mismatches.push(`${label} is out of date with package-lock.json / PRIVACY.md (run: node scripts/generate_notices.mjs)`);
      }
    }
    if (mismatches.length > 0) {
      console.error('NOTICES CHECK FAILED:');
      for (const m of mismatches) console.error('  -', m);
      process.exit(1);
    }
    console.log('Notices & runtime license allowlist check PASS (public/THIRD-PARTY-NOTICES.txt + public/PRIVACY.txt up to date).');
    return;
  }

  writeFileSync(noticesOut, expectedNotices, 'utf8');
  writeFileSync(privacyOut, expectedPrivacy, 'utf8');
  console.log(`Generated ${noticesOut} (${Buffer.byteLength(expectedNotices, 'utf8')} B)`);
  console.log(`Generated ${privacyOut} (${Buffer.byteLength(expectedPrivacy, 'utf8')} B)`);
}

main(process.argv.slice(2));
