"""Regression tests for Windows iPhone kit packaging and Repo Sentinel clean GitHub export."""
import hashlib
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

SCRIPTS_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPTS_DIR.parent
EXPORT_SCRIPT = SCRIPTS_DIR / "export_clean_github_repo.mjs"
NOTICES_SCRIPT = SCRIPTS_DIR / "generate_notices.mjs"
PACKAGE_RELEASE_SCRIPT = SCRIPTS_DIR / "package_release.mjs"

sys.path.insert(0, str(SCRIPTS_DIR))
import package_iphone_kit as kit


def _node_executable():
    node = shutil.which("node")
    if not node:
        raise RuntimeError("Node.js is required to test scripts/export_clean_github_repo.mjs")
    return node


def _run_export(source_dir, out_dir):
    return subprocess.run(
        [_node_executable(), str(EXPORT_SCRIPT), "--source", str(source_dir), "--out", str(out_dir)],
        capture_output=True,
        text=True,
    )


def _seed_clean_repo(root):
    root.mkdir(parents=True, exist_ok=True)
    (root / "README.md").write_text("# Fixture Repo\n", encoding="utf-8")
    (root / "ios").mkdir(parents=True, exist_ok=True)
    (root / "ios" / "App.swift").write_text("struct AppFixture {}\n", encoding="utf-8")
    (root / "scripts").mkdir(parents=True, exist_ok=True)
    (root / "scripts" / "helper.py").write_text("VALUE = 42\n", encoding="utf-8")


def _create_link(link_path, target_path, target_is_dir):
    try:
        os.symlink(target_path, link_path, target_is_directory=target_is_dir)
        return
    except OSError:
        if os.name != "nt" or not target_is_dir:
            raise
    result = subprocess.run(
        ["cmd", "/c", "mklink", "/J", str(link_path), str(target_path)],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        raise RuntimeError(f"Failed to create NTFS junction: {result.stdout} {result.stderr}")


class PackageIphoneKitTests(unittest.TestCase):
    def test_allowlist_and_launcher_lockfile_guards(self):
        self.assertIn("conformance/vectors.json", kit.CLOUD_FILES)
        self.assertIn("tests/te-stress/ed_2month_fixture.json", kit.CLOUD_FILES)
        self.assertIn("package-lock.json", kit.CLOUD_FILES)

        self.assertIn("conformance/vectors.json", kit.SOURCE_SCOPES)
        self.assertIn("tests/te-stress/ed_2month_fixture.json", kit.SOURCE_SCOPES)
        self.assertIn("distribution/iphone", kit.SOURCE_SCOPES)

        self.assertTrue((REPO_ROOT / "distribution/iphone/package-lock.json").is_file())
        self.assertTrue((REPO_ROOT / "conformance/vectors.json").is_file())
        self.assertTrue((REPO_ROOT / "tests/te-stress/ed_2month_fixture.json").is_file())

        launcher = (REPO_ROOT / "distribution/iphone/Start-LotusPay.cmd").read_text(encoding="utf-8")
        self.assertIn("EAS_BUILD_SKIP_LOCKFILE_CHECK=1", launcher)

        builder = (REPO_ROOT / "distribution/iphone/build-iphone.cjs").read_text(encoding="utf-8")
        self.assertIn("EAS_BUILD_SKIP_LOCKFILE_CHECK", builder)

    def test_working_tree_kit_zip_and_easignore_contents(self):
        with tempfile.TemporaryDirectory() as tmp:
            out_zip = Path(tmp) / "kit-check.zip"
            kit.package(out_zip, "HEAD", None, include_working_tree=True)
            self.assertTrue(out_zip.is_file())
            with zipfile.ZipFile(out_zip) as archive:
                self.assertIsNone(archive.testzip())
                names = set(archive.namelist())
                for required in (
                    "conformance/vectors.json",
                    "tests/te-stress/ed_2month_fixture.json",
                    "package-lock.json",
                    "Start-LotusPay.cmd",
                    "build-iphone.cjs",
                    ".easignore",
                ):
                    self.assertIn(required, names)

                easignore = archive.read(".easignore").decode("utf-8").splitlines()
                self.assertEqual(easignore[0], "*")
                for rule in (
                    "!/conformance",
                    "!/conformance/vectors.json",
                    "!/tests",
                    "!/tests/te-stress",
                    "!/tests/te-stress/ed_2month_fixture.json",
                    "!/package-lock.json",
                ):
                    self.assertIn(rule, easignore)

                cmd_bytes = archive.read("Start-LotusPay.cmd")
                self.assertIn(b"EAS_BUILD_SKIP_LOCKFILE_CHECK=1", cmd_bytes)
                self.assertIn(b"\r\n", cmd_bytes)

                cjs_text = archive.read("build-iphone.cjs").decode("utf-8")
                self.assertIn("EAS_BUILD_SKIP_LOCKFILE_CHECK", cjs_text)

    def test_dirty_working_tree_refused_unless_include_working_tree(self):
        with tempfile.TemporaryDirectory() as tmp:
            out_zip = Path(tmp) / "refused.zip"
            with patch.object(kit, "_dirty_working_tree_entries", return_value=[" M README.md"]):
                with self.assertRaisesRegex(RuntimeError, "dirty Git working tree"):
                    kit.package(out_zip, "HEAD", None, include_working_tree=False)
            self.assertFalse(out_zip.exists())

            with self.assertRaisesRegex(ValueError, "--include-working-tree"):
                kit.package(out_zip, "v1.0", None, include_working_tree=True)

            # Real CLI subprocess check against an isolated dirty Git repository.
            repo = Path(tmp) / "dirty-repo"
            (repo / "scripts").mkdir(parents=True)
            shutil.copyfile(SCRIPTS_DIR / "package_iphone_kit.py", repo / "scripts" / "package_iphone_kit.py")
            (repo / "README.md").write_text("clean\n", encoding="utf-8")
            subprocess.run(["git", "init", "-b", "main"], cwd=repo, check=True, capture_output=True)
            subprocess.run(["git", "add", "-A"], cwd=repo, check=True, capture_output=True)
            subprocess.run(
                [
                    "git",
                    "-c", "user.name=Fixture",
                    "-c", "user.email=fixture@users.noreply.github.com",
                    "commit", "-m", "init",
                ],
                cwd=repo,
                check=True,
                capture_output=True,
            )
            (repo / "README.md").write_text("uncommitted edit\n", encoding="utf-8")
            cli_out = Path(tmp) / "cli-refused.zip"
            proc = subprocess.run(
                [sys.executable, "-B", str(repo / "scripts" / "package_iphone_kit.py"), str(cli_out)],
                cwd=repo,
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(proc.returncode, 0)
            self.assertIn("dirty Git working tree", proc.stderr)
            self.assertFalse(cli_out.exists())


class RepoSentinelExportTests(unittest.TestCase):
    def test_clean_fixture_exports_single_commit_and_excludes_build_caches(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / "src"
            out = root / "out"
            _seed_clean_repo(src)

            # Transient build/OS caches and root local workspace files should be excluded cleanly.
            for rel in (
                "ios/DerivedData/ModuleCache/entry.pcm",
                "ios/build/LotusPay.o",
                "ios/Run.xcresult/Info.plist",
                "ios/LotusPay.xcodeproj/xcuserdata/dev.xcuserdatad/scheme.plist",
                "ios/.DS_Store",
                ".env",
                ".claude/local.json",
                "CLAUDE.md",
            ):
                p = src / rel
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text("transient\n", encoding="utf-8")

            proc = _run_export(src, out)
            self.assertEqual(proc.returncode, 0, proc.stderr + proc.stdout)
            self.assertTrue((out / "README.md").is_file())
            self.assertTrue((out / "ios" / "App.swift").is_file())
            self.assertFalse((out / "ios" / "DerivedData").exists())
            self.assertFalse((out / "ios" / "build").exists())
            self.assertFalse((out / "ios" / "Run.xcresult").exists())
            self.assertFalse((out / "ios" / "LotusPay.xcodeproj" / "xcuserdata").exists())
            self.assertFalse((out / "ios" / ".DS_Store").exists())
            self.assertFalse((out / ".env").exists())
            self.assertFalse((out / ".claude").exists())
            self.assertFalse((out / "CLAUDE.md").exists())

            log = subprocess.check_output(["git", "rev-list", "--count", "HEAD"], cwd=out, text=True).strip()
            self.assertEqual(log, "1")
            meta = subprocess.check_output(["git", "log", "-1", "--format=%ae|%ce"], cwd=out, text=True).strip()
            self.assertEqual(meta, "Ledbetter117@users.noreply.github.com|Ledbetter117@users.noreply.github.com")
            self.assertIn("https://github.com/Ledbetter117/lotuspay-native.git", proc.stdout)

    def test_negative_controls_fail_nonzero_with_sentinel_errors(self):
        # Construct forbidden patterns dynamically so this test file contains zero literal secrets or home paths.
        win_home = "C:\\" + "Users\\" + "fixture\\dev\\project"
        mac_home = "/Use" + "rs/fixture/workspace/app"
        aws_key = "AK" + "IA" + "0123456789ABCDEF"
        gh_pat = "gh" + "p_" + "A1b2C3d4E5f6G7h8I9j0K1l2"
        api_tok = "sk-" + "live-" + "0123456789abcdef1234"
        pgp_key = "-----BEGIN " + "PGP PRIVATE KEY BLOCK-----\nfixture\n-----END " + "PGP PRIVATE KEY BLOCK-----\n"
        gmail_addr = "fixture.user" + "@" + "gmail" + ".com"
        real_hosp = "Mer" + "cy General ICU"

        cases = [
            ("swift_windows_path", "ios/Leak.swift", f'let path = "{win_home}"\n', "Windows personal home path"),
            ("py_macos_path", "scripts/leak.py", f'HOME = "{mac_home}"\n', "macOS personal home path"),
            ("personal_gmail", "docs/contact.md", f"Contact: {gmail_addr}\n", "Personal Gmail address"),
            ("real_hospital_name", "tests/sample.ts", f'const unit = "{real_hosp}";\n', "Real hospital identifier"),
            ("py_aws_key", "scripts/aws.py", f'KEY = "{aws_key}"\n', "AWS access key"),
            ("log_github_pat", "logs/debug.log", f"token={gh_pat}\n", "GitHub PAT"),
            ("ini_api_token", "config/local.ini", f"api_key={api_tok}\n", "Generic API secret token"),
            ("pgp_private_key", "docs/backup.txt", pgp_key, "PGP private key block"),
            ("artifact_p8", "certs/AuthKey.p8", "dummy\n", ".p8"),
            ("artifact_ipa", "dist-ios/LotusPay.ipa", "PK\x03\x04", ".ipa"),
            ("artifact_mobileprovision", "ios/adhoc.mobileprovision", "profile\n", ".mobileprovision"),
            ("artifact_crt", "certs/server.crt", "cert\n", ".crt"),
            ("artifact_kdbx", "vault/secrets.kdbx", "db\n", ".kdbx"),
            ("artifact_zip", "archives/kit.zip", "PK\x03\x04", ".zip"),
            ("artifact_envrc", ".envrc", "export FOO=1\n", ".envrc"),
            ("artifact_netrc", ".netrc", "machine example.com\n", ".netrc"),
            ("artifact_pypirc", ".pypirc", "[pypi]\n", ".pypirc"),
            ("artifact_xcarchive_dir", "ios/LotusPay.xcarchive/Info.plist", "<plist/>\n", ".xcarchive"),
            ("artifact_dsym_dir", "ios/LotusPay.app.dSYM/Contents/Info.plist", "<plist/>\n", ".dsym"),
            ("nested_env", "sub/.env", "SECRET=1\n", "forbidden environment file"),
            ("nested_claude_md", "sub/CLAUDE.md", "# internal\n", "forbidden internal AI workspace"),
            ("nested_claude_dir", "sub/.claude/settings.json", "{}\n", "forbidden internal AI workspace"),
        ]

        for label, rel_path, content, expected_msg in cases:
            with self.subTest(case=label):
                with tempfile.TemporaryDirectory() as tmp:
                    root = Path(tmp)
                    src = root / "src"
                    out = root / "out"
                    _seed_clean_repo(src)
                    bad = src / rel_path
                    bad.parent.mkdir(parents=True, exist_ok=True)
                    bad.write_text(content, encoding="utf-8")

                    proc = _run_export(src, out)
                    self.assertNotEqual(proc.returncode, 0, f"{label} unexpectedly passed: {proc.stdout}")
                    self.assertIn("REPO SENTINEL FAILED", proc.stderr)
                    self.assertIn(expected_msg, proc.stderr)
                    self.assertFalse(out.exists(), f"{label} left contaminated output directory behind")

    def test_symlink_rejected_without_following_outside_repo(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            outside = root / "outside-secret-dir"
            outside.mkdir()
            secret_file = outside / "notes.txt"
            secret_file.write_text("outside data\n", encoding="utf-8")

            src = root / "src"
            out = root / "out"
            _seed_clean_repo(src)

            link = src / "ios" / "escape-link"
            _create_link(link, outside, target_is_dir=True)

            proc = _run_export(src, out)
            self.assertNotEqual(proc.returncode, 0, f"symlink unexpectedly passed: {proc.stdout}")
            self.assertIn("REPO SENTINEL FAILED", proc.stderr)
            self.assertIn("symbolic link", proc.stderr)
            self.assertFalse(out.exists())
            self.assertEqual(secret_file.read_text(encoding="utf-8"), "outside data\n")

    def test_app_repo_requires_public_compliance_files_and_rejects_personal_author_email(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / "src"
            out = root / "out"
            _seed_clean_repo(src)
            (src / "package.json").write_text('{"name":"lotuspay","version":"1.1.0"}\n', encoding="utf-8")

            proc = _run_export(src, out)
            self.assertNotEqual(proc.returncode, 0)
            self.assertIn("PRIVACY.md: missing required public compliance artifact", proc.stderr)
            self.assertIn("public/THIRD-PARTY-NOTICES.txt: missing required public compliance artifact", proc.stderr)
            self.assertFalse(out.exists())

            bad_email = "someone" + "@" + "gmail" + ".com"
            bad_proc = subprocess.run(
                [_node_executable(), str(EXPORT_SCRIPT), "--source", str(src), "--out", str(out), "--author-email", bad_email],
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(bad_proc.returncode, 0)
            self.assertIn("GitHub noreply address", bad_proc.stderr)


class ComplianceAndDeterminismTests(unittest.TestCase):
    def test_ios_info_plist_declares_non_exempt_encryption_false(self):
        plist_path = REPO_ROOT / "ios" / "LotusPayApp" / "Info.plist"
        with plist_path.open("rb") as fh:
            data = plistlib.load(fh)
        self.assertIs(data.get("ITSAppUsesNonExemptEncryption"), False)

    def test_generate_notices_allowlist_and_check_mode(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "public").mkdir(parents=True)
            (root / "PRIVACY.md").write_text("# Privacy\nZero tracking.\n", encoding="utf-8")
            (root / "package.json").write_text('{"name":"fixture","version":"1.1.0"}\n', encoding="utf-8")
            (root / "node_modules" / "react").mkdir(parents=True)
            (root / "node_modules" / "react" / "LICENSE").write_text("MIT License\nCopyright React\n", encoding="utf-8")
            (root / "node_modules" / "tailwindcss").mkdir(parents=True)
            (root / "node_modules" / "tailwindcss" / "LICENSE").write_text("MIT License\nCopyright Tailwind\n", encoding="utf-8")
            lock = {
                "packages": {
                    "": {"name": "fixture", "version": "1.1.0"},
                    "node_modules/react": {"version": "19.3.1", "license": "MIT"},
                    "node_modules/tailwindcss": {"version": "4.3.5", "license": "MIT", "dev": True},
                }
            }
            (root / "package-lock.json").write_text(json.dumps(lock), encoding="utf-8")
            env = {**os.environ, "LOTUSPAY_ROOT": str(root)}

            write_proc = subprocess.run([_node_executable(), str(NOTICES_SCRIPT)], env=env, capture_output=True, text=True)
            self.assertEqual(write_proc.returncode, 0, write_proc.stderr + write_proc.stdout)
            check_proc = subprocess.run([_node_executable(), str(NOTICES_SCRIPT), "--check"], env=env, capture_output=True, text=True)
            self.assertEqual(check_proc.returncode, 0, check_proc.stderr + check_proc.stdout)

            # Mutating PRIVACY.txt causes --check drift failure
            (root / "public" / "PRIVACY.txt").write_text("drifted\n", encoding="utf-8")
            drift_proc = subprocess.run([_node_executable(), str(NOTICES_SCRIPT), "--check"], env=env, capture_output=True, text=True)
            self.assertNotEqual(drift_proc.returncode, 0)
            self.assertIn("NOTICES CHECK FAILED", drift_proc.stderr)

            # Disallowed runtime license (GPL-3.0) causes failure
            lock["packages"]["node_modules/react"]["license"] = "GPL-3.0"
            (root / "package-lock.json").write_text(json.dumps(lock), encoding="utf-8")
            gpl_proc = subprocess.run([_node_executable(), str(NOTICES_SCRIPT), "--check"], env=env, capture_output=True, text=True)
            self.assertNotEqual(gpl_proc.returncode, 0)
            self.assertIn("Disallowed", gpl_proc.stderr)

        if (REPO_ROOT / "node_modules").is_dir():
            live_check = subprocess.run(
                [_node_executable(), str(NOTICES_SCRIPT), "--check"],
                cwd=REPO_ROOT,
                capture_output=True,
                text=True,
            )
            self.assertEqual(live_check.returncode, 0, live_check.stderr + live_check.stdout)

    def test_package_release_produces_deterministic_zip_for_source_date_epoch(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            dist = root / "dist"
            dist.mkdir(parents=True)
            (root / "docs").mkdir(parents=True)
            (root / "package.json").write_text('{"name":"lotuspay","version":"1.1.0"}\n', encoding="utf-8")
            (root / "LICENSE").write_text("MIT License\n", encoding="utf-8")
            (root / "PRIVACY.md").write_text("# Privacy\n", encoding="utf-8")
            (root / "docs" / "IPHONE-INSTALL-GUIDE.md").write_text("# Install\n", encoding="utf-8")
            (root / "docs" / "IOS-NATIVE-PACKAGING.md").write_text("# Native\n", encoding="utf-8")
            for fname, body in (
                ("index.html", "<!doctype html><title>LotusPay</title>\n"),
                ("manifest.webmanifest", '{"name":"LotusPay"}\n'),
                ("sw.js", "const CACHE = 'lotuspay-v1.1.0-deadbeef';\n"),
                ("precache-manifest.json", '{"version":"lotuspay-v1.1.0-deadbeef","urls":["./index.html"]}\n'),
                ("lotus-icon.svg", "<svg/>\n"),
                ("apple-touch-icon.png", "PNG"),
                ("icon-192.png", "PNG"),
                ("icon-512.png", "PNG"),
                ("OFL-1.1.txt", "SIL OFL 1.1\n"),
                ("THIRD-PARTY-NOTICES.txt", "Notices\n"),
                ("PRIVACY.txt", "Privacy\n"),
            ):
                (dist / fname).write_text(body, encoding="utf-8")

            rel1 = root / "rel1"
            rel2 = root / "rel2"
            for rel_dir in (rel1, rel2):
                env = {
                    **os.environ,
                    "LOTUSPAY_ROOT": str(root),
                    "LOTUSPAY_DIST_DIR": str(dist),
                    "LOTUSPAY_RELEASE_DIR": str(rel_dir),
                    "SOURCE_DATE_EPOCH": "1765843200",
                }
                proc = subprocess.run([_node_executable(), str(PACKAGE_RELEASE_SCRIPT)], env=env, capture_output=True, text=True)
                self.assertEqual(proc.returncode, 0, proc.stderr + proc.stdout)

            zip1 = rel1 / "lotuspay-v1.1.0-iphone-pwa.zip"
            zip2 = rel2 / "lotuspay-v1.1.0-iphone-pwa.zip"
            sha1 = hashlib.sha256(zip1.read_bytes()).hexdigest()
            sha2 = hashlib.sha256(zip2.read_bytes()).hexdigest()
            self.assertEqual(sha1, sha2)
            with zipfile.ZipFile(zip1) as zf:
                self.assertIsNone(zf.testzip())
                names = set(zf.namelist())
                for req in (
                    "THIRD-PARTY-NOTICES.txt",
                    "PRIVACY.txt",
                    "PRIVACY.md",
                    "OFL-1.1.txt",
                    "app/THIRD-PARTY-NOTICES.txt",
                    "app/PRIVACY.txt",
                ):
                    self.assertIn(req, names)


if __name__ == "__main__":
    unittest.main()
