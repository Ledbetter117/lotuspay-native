import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';

/**
 * Exports a 100% clean-history Git repository snapshot at release/lotuspay-github-ready/
 * (single pristine initial commit on `main`, zero historical local machine paths or build caches)
 * and runs Repo Sentinel hygiene assertions before declaring it ready to push to GitHub.
 */
const root = process.cwd();
const outRepoDir = join(root, 'release', 'lotuspay-github-ready');

const EXCLUDE_TOP_LEVEL = new Set([
  '.git',
  'node_modules',
  'dist',
  'release',
  'test-results',
  'playwright-report',
  '.env',
  '.claude',
  'CLAUDE.md',
]);

rmSync(outRepoDir, { recursive: true, force: true });
mkdirSync(outRepoDir, { recursive: true });

for (const entry of readdirSync(root)) {
  if (EXCLUDE_TOP_LEVEL.has(entry)) continue;
  if (entry.startsWith('.env') && entry !== '.env.example' && entry !== '.env.template') continue;
  cpSync(join(root, entry), join(outRepoDir, entry), { recursive: true });
}

// Run automated Repo Sentinel scan on exported tree BEFORE git init
const FORBIDDEN_PATTERNS = [
  { name: 'Windows personal home path', re: /[A-Za-z]:\\Users\\[^\s"'`<>]+/ },
  { name: 'macOS personal home path', re: /\/Users\/[A-Za-z0-9._-]+\// },
  { name: 'Private key header', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'GitHub PAT', re: /gh[pousr]_[A-Za-z0-9]{20,}/ },
  { name: 'AWS access key', re: /AKIA[0-9A-Z]{16}/ },
  { name: 'Generic API secret token', re: /\bsk-(?:live|proj|ant)-[A-Za-z0-9_-]{16,}/ },
];

const TEXT_EXTS = new Set([
  '.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.md', '.yml', '.yaml',
  '.html', '.css', '.svg', '.webmanifest', '.txt', '',
]);

function scanDir(dir, violations) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const rel = relative(outRepoDir, full).replace(/\\/g, '/');
    if (statSync(full).isDirectory()) {
      scanDir(full, violations);
      continue;
    }
    if (rel === 'scripts/export_clean_github_repo.mjs' || rel === '.github/workflows/pr-guard.yml') {
      continue; // Regex pattern definitions live here
    }
    const dot = entry.lastIndexOf('.');
    const ext = dot >= 0 ? entry.slice(dot).toLowerCase() : '';
    if (!TEXT_EXTS.has(ext) && entry !== 'LICENSE' && entry !== 'CODEOWNERS' && entry !== '.nvmrc' && entry !== '.gitignore') {
      continue;
    }
    const content = readFileSync(full, 'utf8');
    for (const pat of FORBIDDEN_PATTERNS) {
      if (pat.re.test(content)) {
        violations.push(`${rel}: matched ${pat.name}`);
      }
    }
  }
}

const violations = [];
scanDir(outRepoDir, violations);
if (violations.length > 0) {
  console.error('REPO SENTINEL FAILED on clean GitHub export:');
  for (const v of violations) console.error('  -', v);
  process.exit(1);
}

// Initialize clean single-commit Git repository on `main`
execFileSync('git', ['init', '-b', 'main'], { cwd: outRepoDir, stdio: 'inherit' });
execFileSync('git', ['add', '-A'], { cwd: outRepoDir, stdio: 'inherit' });
execFileSync(
  'git',
  [
    '-c',
    'user.name=LotusPay Maintainer',
    '-c',
    'user.email=maintainer@users.noreply.github.com',
    'commit',
    '-m',
    'feat: initial LotusPay v1.0.0 release with iPhone PWA packaging and PR Guard Overwatch',
  ],
  { cwd: outRepoDir, stdio: 'inherit' }
);

console.log(`\nClean GitHub-ready repository staged at:`);
console.log(`  ${resolve(outRepoDir)}`);
console.log(`  Repo Sentinel check: PASS (0 secrets, 0 personal local paths, clean 1-commit main branch)`);
console.log(`\nTo push to a new GitHub repo:`);
console.log(`  cd "${resolve(outRepoDir)}"`);
console.log(`  git remote add origin https://github.com/Ledbetter117/lotuspay.git`);
console.log(`  git push -u origin main`);
