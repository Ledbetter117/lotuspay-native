import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';

/**
 * Exports a 100% clean-history Git repository snapshot at release/lotuspay-github-ready/
 * (single pristine initial commit on `main`, zero historical local machine paths or build caches)
 * and runs Repo Sentinel hygiene assertions before declaring it ready to push to GitHub.
 */
function parseArgs(argv) {
  let source = process.env.LOTUSPAY_EXPORT_SOURCE || process.cwd();
  let out = process.env.LOTUSPAY_EXPORT_OUT || '';
  let slug = process.env.LOTUSPAY_REPO_SLUG || 'lotuspay-native';
  let authorName = process.env.LOTUSPAY_GIT_AUTHOR_NAME || 'Galen Coulter-Ledbetter';
  let authorEmail = process.env.LOTUSPAY_GIT_AUTHOR_EMAIL || 'Ledbetter117@users.noreply.github.com';
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--source' && argv[i + 1]) {
      source = argv[++i];
    } else if (argv[i] === '--out' && argv[i + 1]) {
      out = argv[++i];
    } else if (argv[i] === '--slug' && argv[i + 1]) {
      slug = argv[++i];
    } else if (argv[i] === '--author-name' && argv[i + 1]) {
      authorName = argv[++i];
    } else if (argv[i] === '--author-email' && argv[i + 1]) {
      authorEmail = argv[++i];
    } else {
      throw new Error(`Unknown argument: ${argv[i]}`);
    }
  }
  if (!/^[A-Za-z0-9._-]+$/.test(slug)) {
    throw new Error(`Invalid repository slug: ${slug}`);
  }
  if (!/^[^\s@]+@users\.noreply\.github\.com$/i.test(authorEmail) || /<id>/i.test(authorEmail)) {
    throw new Error(
      `Author email must be a valid GitHub noreply address (not personal email or placeholder): ${authorEmail}`
    );
  }
  const root = resolve(source);
  const outRepoDir = out ? resolve(out) : join(root, 'release', `${slug}-github-ready`);
  return { root, outRepoDir, slug, authorName, authorEmail };
}

const { root, outRepoDir, slug, authorName, authorEmail } = parseArgs(process.argv.slice(2));

const EXCLUDE_TOP_LEVEL = new Set([
  '.git',
  'node_modules',
  'dist',
  'release',
  'test-results',
  'playwright-report',
  'build',
  '.env',
  '.claude',
  'CLAUDE.md',
]);

const EXCLUDE_NESTED_PATTERNS = [
  /^ios\/Packages\/[^/]+\/\.build(?:\/|$)/,
  /^ios\/Packages\/[^/]+\/Info\.plist$/,
  /^ios\/DerivedData(?:\/|$)/,
  /^ios\/build(?:\/|$)/,
  /(?:^|\/)node_modules(?:\/|$)/,
  /(?:^|\/)test-results(?:\/|$)/,
  /(?:^|\/)__pycache__(?:\/|$)/,
  /(?:^|\/)xcuserdata(?:\/|$)/,
  /(?:^|\/)[^/]+\.xcresult(?:\/|$)/i,
  /(?:^|\/)\.DS_Store$/,
  /\.pyc$/i,
];

function shouldCopyPath(srcPath) {
  if (resolve(srcPath) === outRepoDir) return false;
  const rel = relative(root, srcPath).replace(/\\/g, '/');
  if (!rel) return true;
  const top = rel.split('/')[0];
  if (EXCLUDE_TOP_LEVEL.has(top)) return false;
  const lowerTop = top.toLowerCase();
  if (
    rel === top &&
    (lowerTop === '.env' || lowerTop.startsWith('.env.')) &&
    lowerTop !== '.env.example' &&
    lowerTop !== '.env.template'
  ) {
    return false;
  }
  return !EXCLUDE_NESTED_PATTERNS.some((re) => re.test(rel));
}

// Run automated Repo Sentinel scan on exported tree BEFORE git init
const FORBIDDEN_PATTERNS = [
  { name: 'Windows personal home path', re: /[A-Za-z]:[\\/]Users[\\/][^\s"'`<>]+/ },
  { name: 'macOS personal home path', re: /\/Users\/[A-Za-z0-9._-]+\// },
  { name: 'Personal Gmail address', re: /[A-Za-z0-9._%+-]+@gmail\.com\b/i },
  { name: 'Real hospital identifier (Mercy)', re: /\bMercy\s*(?:General|Regional|ICU|Medical|Hospital)/i },
  { name: 'Private key header', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { name: 'PGP private key block', re: /-----BEGIN PGP PRIVATE KEY BLOCK-----/ },
  { name: 'GitHub PAT', re: /gh[pousr]_[A-Za-z0-9]{20,}/ },
  { name: 'AWS access key', re: /AKIA[0-9A-Z]{16}/ },
  { name: 'Generic API secret token', re: /\bsk-(?:live|proj|ant)-[A-Za-z0-9_-]{16,}/ },
];

const REQUIRED_APP_COMPLIANCE_FILES = [
  'LICENSE',
  'PRIVACY.md',
  'SECURITY.md',
  'CONTRIBUTING.md',
  'CODE_OF_CONDUCT.md',
  'public/OFL-1.1.txt',
  'public/THIRD-PARTY-NOTICES.txt',
  'public/PRIVACY.txt',
];

const FORBIDDEN_ARTIFACT_EXTS = new Set([
  '.pem', '.p12', '.pfx', '.key', '.mobileprovision', '.cer', '.der',
  '.ipa', '.sqlite', '.sqlite3', '.db', '.keystore', '.jks', '.tfstate', '.credentials',
  '.p8', '.crt', '.csr', '.asc', '.gpg', '.kdbx', '.ovpn', '.zip', '.tar', '.gz',
  '.xcarchive', '.dsym',
]);

const FORBIDDEN_FILENAMES = new Set([
  '.envrc', '.netrc', '_netrc', '.pypirc',
]);

const MAX_SCAN_BYTES = 2 * 1024 * 1024;
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

function readTextIfNonBinary(fullPath, size) {
  if (size === 0) return '';
  if (size > MAX_SCAN_BYTES) return null;
  const buf = readFileSync(fullPath);
  if (buf.includes(0)) return null;
  try {
    return utf8Decoder.decode(buf);
  } catch {
    return null;
  }
}

function copyTree(srcDir, dstDir, violations) {
  for (const entry of readdirSync(srcDir)) {
    const srcPath = join(srcDir, entry);
    if (!shouldCopyPath(srcPath)) continue;
    const rel = relative(root, srcPath).replace(/\\/g, '/');
    const st = lstatSync(srcPath);
    if (st.isSymbolicLink()) {
      violations.push(`${rel}: symbolic link is forbidden in clean export`);
      continue;
    }
    const lowerName = entry.toLowerCase();
    const dot = entry.lastIndexOf('.');
    const ext = dot >= 0 ? entry.slice(dot).toLowerCase() : '';
    if (st.isDirectory()) {
      if (lowerName === '.claude') {
        violations.push(`${rel}: forbidden internal AI workspace directory`);
        continue;
      }
      if (FORBIDDEN_ARTIFACT_EXTS.has(ext)) {
        violations.push(`${rel}: forbidden binary/secret artifact (${ext})`);
        continue;
      }
      const dstPath = join(dstDir, entry);
      mkdirSync(dstPath, { recursive: true });
      copyTree(srcPath, dstPath, violations);
    } else if (st.isFile()) {
      copyFileSync(srcPath, join(dstDir, entry));
    } else {
      violations.push(`${rel}: unsupported non-regular filesystem entry`);
    }
  }
}

function scanDir(dir, violations) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const rel = relative(outRepoDir, full).replace(/\\/g, '/');
    const st = lstatSync(full);
    if (st.isSymbolicLink()) {
      violations.push(`${rel}: symbolic link is forbidden in clean export`);
      continue;
    }
    const lowerName = entry.toLowerCase();
    if (lowerName === '.claude' || lowerName === 'claude.md') {
      violations.push(`${rel}: forbidden internal AI workspace file`);
      continue;
    }
    const dot = entry.lastIndexOf('.');
    const ext = dot >= 0 ? entry.slice(dot).toLowerCase() : '';
    if (st.isDirectory()) {
      if (FORBIDDEN_ARTIFACT_EXTS.has(ext)) {
        violations.push(`${rel}: forbidden binary/secret artifact (${ext})`);
        continue;
      }
      scanDir(full, violations);
      continue;
    }
    if (
      (lowerName === '.env' || lowerName.startsWith('.env.')) &&
      lowerName !== '.env.example' &&
      lowerName !== '.env.template'
    ) {
      violations.push(`${rel}: forbidden environment file`);
      continue;
    }
    if (FORBIDDEN_FILENAMES.has(lowerName)) {
      violations.push(`${rel}: forbidden credential/config file (${lowerName})`);
      continue;
    }
    if (FORBIDDEN_ARTIFACT_EXTS.has(ext)) {
      violations.push(`${rel}: forbidden binary/secret artifact (${ext})`);
      continue;
    }
    if (rel === 'scripts/export_clean_github_repo.mjs' || rel === '.github/workflows/pr-guard.yml') {
      continue; // Regex pattern definitions live here
    }
    const content = readTextIfNonBinary(full, st.size);
    if (content === null) {
      continue;
    }
    for (const pat of FORBIDDEN_PATTERNS) {
      if (pat.re.test(content)) {
        violations.push(`${rel}: matched ${pat.name}`);
      }
    }
  }
}

rmSync(outRepoDir, { recursive: true, force: true });
mkdirSync(outRepoDir, { recursive: true });

const violations = [];
copyTree(root, outRepoDir, violations);
scanDir(outRepoDir, violations);
if (existsSync(join(outRepoDir, 'package.json'))) {
  for (const reqFile of REQUIRED_APP_COMPLIANCE_FILES) {
    if (!existsSync(join(outRepoDir, reqFile))) {
      violations.push(`${reqFile}: missing required public compliance artifact`);
    }
  }
}
if (violations.length > 0) {
  rmSync(outRepoDir, { recursive: true, force: true });
  console.error('REPO SENTINEL FAILED on clean GitHub export:');
  for (const v of violations) console.error('  -', v);
  process.exit(1);
}

// Initialize clean single-commit Git repository on `main` with strict noreply identity
const cleanGitEnv = { ...process.env };
delete cleanGitEnv.GIT_AUTHOR_NAME;
delete cleanGitEnv.GIT_AUTHOR_EMAIL;
delete cleanGitEnv.GIT_COMMITTER_NAME;
delete cleanGitEnv.GIT_COMMITTER_EMAIL;
delete cleanGitEnv.EMAIL;

execFileSync('git', ['init', '-b', 'main'], { cwd: outRepoDir, stdio: 'inherit', env: cleanGitEnv });
execFileSync('git', ['config', 'user.name', authorName], { cwd: outRepoDir, stdio: 'inherit', env: cleanGitEnv });
execFileSync('git', ['config', 'user.email', authorEmail], { cwd: outRepoDir, stdio: 'inherit', env: cleanGitEnv });
execFileSync('git', ['-c', 'core.longpaths=true', 'add', '-A'], { cwd: outRepoDir, stdio: 'inherit', env: cleanGitEnv });
execFileSync(
  'git',
  [
    '-c',
    'core.longpaths=true',
    '-c',
    `user.name=${authorName}`,
    '-c',
    `user.email=${authorEmail}`,
    'commit',
    '-m',
    'feat: initial LotusPay release snapshot (Web PWA, native iOS, and PR Guard)',
  ],
  { cwd: outRepoDir, stdio: 'inherit', env: cleanGitEnv }
);

console.log(`\nClean GitHub-ready repository staged at:`);
console.log(`  ${resolve(outRepoDir)}`);
console.log(`  Commit identity   : ${authorName} <${authorEmail}>`);
console.log(`  Repo Sentinel check: PASS (0 secrets, 0 personal local paths/emails, 0 forbidden artifacts, clean 1-commit main branch)`);
console.log(`\nTo push to a new private-first GitHub repo:`);
console.log(`  cd "${resolve(outRepoDir)}"`);
console.log(`  git remote add origin https://github.com/Ledbetter117/${slug}.git`);
console.log(`  git push -u origin main`);
