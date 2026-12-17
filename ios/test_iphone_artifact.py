"""Regression tests for private IPA verification. No Apple account or devices required."""
import datetime as dt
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

sys.path.insert(0, str(Path(__file__).resolve().parent))
import iphone_artifact as artifact


class ArtifactTests(unittest.TestCase):
    def test_bundle_id_is_read_from_release_app_target(self):
        target = {"target": "LotusPay", "buildSettings": {"CONFIGURATION": "Release",
                  "PLATFORM_NAME": "iphoneos", "PRODUCT_BUNDLE_IDENTIFIER": "org.example.lotuspay",
                  "MARKETING_VERSION": "1.1.0", "CURRENT_PROJECT_VERSION": "7"}}
        self.assertEqual(artifact.release_settings([{"target": "LotusPayUITests"}, target]),
                         {"bundle_identifier": "org.example.lotuspay", "version": "1.1.0", "build": "7"})
        for bad in ("$(UNRESOLVED)", "single", ""):
            target["buildSettings"]["PRODUCT_BUNDLE_IDENTIFIER"] = bad
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                artifact.release_settings([target])

    def test_xcresult_identities_and_counts_both_have_to_match(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "Cases.swift"
            path.write_text("final class Cases: XCTestCase {\n func testFirst() {}\n func testSecond() throws {}\n}\n")
            data = {"passedTests": 2, "failedTests": 0, "skippedTests": 0}
            first = {"nodeType": "Test Case", "nodeIdentifier": "Cases/testFirst()", "result": "Passed"}
            second = {"nodeType": "Test Case", "nodeIdentifier": "Cases/testSecond()", "result": "Passed"}
            def tree(*cases):
                return {"testNodes": [{"nodeType": "Test Plan", "children": [{"nodeType": "Test Suite", "children": cases}]}]}
            self.assertEqual(artifact.test_summary(data, tree(first, second), path, 2)["methods"],
                             ["Cases/testFirst", "Cases/testSecond"])
            for changed in ({"passedTests": 1}, {"failedTests": 1}, {"skippedTests": 1}):
                with self.subTest(changed=changed), self.assertRaises(ValueError):
                    artifact.test_summary({**data, **changed}, tree(first, second), path, 2)
            for changed in (tree(first), tree(first, first), tree(first, {**second, "result": "Skipped"}),
                            tree(first, {**second, "nodeIdentifier": "Other/testSubstitute()"}),
                            tree(first, {**second, "nodeIdentifier": "unrecognized"})):
                with self.subTest(tree=changed), self.assertRaises(ValueError):
                    artifact.test_summary(data, changed, path, 2)
            with self.assertRaises(ValueError):
                artifact.test_summary({"passedTests": 2, "failedTests": 0}, tree(first, second), path, 2)
            with self.assertRaises(ValueError):
                artifact.test_summary(data, tree(first, second), path, 3)

    def test_xcresult_handles_mainactor_async_throws_and_block_comments(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "Swift6Cases.swift"
            path.write_text(
                "final class Swift6Cases: XCTestCase {\n"
                "    /*\n"
                "    func testCommentedOutBlock() {}\n"
                "    /* nested comment func testNestedComment() {} */\n"
                "    */\n"
                "    // func testLineCommented() {}\n"
                "    @MainActor func testOnMain() async throws {}\n"
                "    @MainActor override func testOverrideAsync() async {}\n"
                "    /* inline */ public func testPublicNormal() throws {}\n"
                "}\n",
                encoding="utf-8",
            )
            data = {"passedTests": 3, "failedTests": 0, "skippedTests": 0}
            tree = {"testNodes": [{"nodeType": "Test Suite", "children": [
                {"nodeType": "Test Case", "nodeIdentifier": "Swift6Cases/testOnMain()", "result": "Passed"},
                {"nodeType": "Test Case", "nodeIdentifier": "Swift6Cases/testOverrideAsync()", "result": "Passed"},
                {"nodeType": "Test Case", "nodeIdentifier": "Swift6Cases/testPublicNormal()", "result": "Passed"},
            ]}]}
            summary = artifact.test_summary(data, tree, path, 3)
            self.assertEqual(
                summary["methods"],
                ["Swift6Cases/testOnMain", "Swift6Cases/testOverrideAsync", "Swift6Cases/testPublicNormal"],
            )

    def test_simulator_architecture_is_insufficient(self):
        artifact.verify_platform("      platform IOS\n")
        for output in ("platform IOSSIMULATOR", "platform MACCATALYST", ""):
            with self.subTest(output=output), self.assertRaises(ValueError):
                artifact.verify_platform(output)
        uuid = "00000000-1111-2222-3333-444444444444"
        self.assertEqual(artifact.uuids(f"UUID: {uuid} (arm64) app"), {"arm64": uuid})
        with self.assertRaises(ValueError):
            artifact.uuids(f"UUID: {uuid} (x86_64) app")

    def test_ad_hoc_profile_matches_app_leaf_and_device_without_disclosing_identifiers(self):
        now = dt.datetime(2026, 12, 11)
        ent = {"application-identifier": "PREFIX.org.example", "com.apple.developer.team-identifier": "TEAM"}
        profile = {"CreationDate": now - dt.timedelta(days=1), "ExpirationDate": now + dt.timedelta(days=1),
                   "Entitlements": ent, "ApplicationIdentifierPrefix": ["PREFIX"], "TeamIdentifier": ["TEAM"],
                   "Platform": ["iOS"], "ProvisionedDevices": ["aabb"], "DeveloperCertificates": [b"leaf"]}
        def check(override=None, signed=ent, bundle="org.example", cert=b"leaf", device="AABB"):
            return artifact.profile_receipt({**profile, **(override or {})}, signed, bundle, cert, now, device)
        receipt = check()
        self.assertTrue(receipt["requested_phone_matched"])
        self.assertNotIn("aabb", str(receipt).lower())
        self.assertNotIn("PREFIX.", str(receipt))
        self.assertNotIn("TEAM", str(receipt))
        for team, prefix in (("OTHER", "PREFIX"), ("TEAM", "PREFIX2")):
            changed = {"com.apple.developer.team-identifier": team, "application-identifier": prefix + ".org.example"}
            updated = check({"Entitlements": changed, "TeamIdentifier": [team],
                             "ApplicationIdentifierPrefix": [prefix]}, signed=changed)
            self.assertNotEqual(receipt["signing_identity_sha256"], updated["signing_identity_sha256"])
        renewed = check({"DeveloperCertificates": [b"renewed"]}, cert=b"renewed")
        self.assertEqual(receipt["signing_identity_sha256"], renewed["signing_identity_sha256"])
        self.assertEqual(check(device=None)["requested_phone_matched"], None)
        for args in ({"override": {"ProvisionedDevices": []}}, {"override": {"ProvisionsAllDevices": True}},
                     {"override": {"ExpirationDate": now}}, {"override": {"Platform": ["macOS"]}},
                     {"override": {"TeamIdentifier": ["OTHER"]}}, {"signed": {**ent, "get-task-allow": True}},
                     {"override": {"Entitlements": {**ent, "get-task-allow": True}}}, {"bundle": "org.other"},
                     {"device": "other"}, {"cert": b"other"},
                     {"override": {"Entitlements": {**ent, "application-identifier": "PREFIX.org.[e]xample"}}},
                     {"override": {"Entitlements": {**ent, "application-identifier": "PREFIX.org.?xample"}}},
                     {"override": {"Entitlements": {**ent, "application-identifier": "PREFIX.org.ex*ple"}}}):
            with self.subTest(args=args), self.assertRaises(ValueError):
                check(**args)
        wildcard = check({"Entitlements": {**ent, "application-identifier": "PREFIX.*"}})
        self.assertEqual(wildcard["type"], "ad-hoc")

    def test_app_model_and_icon_checks_and_dsym_mismatch(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            app = root / "LotusPay.app"
            models = app / "LotusData.bundle/LotusPay.momd"
            models.mkdir(parents=True)
            for name in ("LotusPay1.mom", "LotusPay2.mom"):
                (models / name).write_bytes(b"compiled fixture")
            (app / "LotusPay").write_bytes(b"binary fixture")
            (app / "LotusPay").chmod(0o755)
            (app / "PrivacyInfo.xcprivacy").write_bytes(plistlib.dumps({}))
            info = {"CFBundleIdentifier": "org.example", "CFBundleExecutable": "LotusPay",
                    "CFBundleShortVersionString": "1.1.0", "CFBundleVersion": "5",
                    "CFBundleSupportedPlatforms": ["iPhoneOS"], "CFBundleIcons": {"CFBundlePrimaryIcon":
                    {"CFBundleIconName": "AppIcon", "CFBundleIconFiles": ["AppIcon60x60"]}}}
            (app / "Info.plist").write_bytes(plistlib.dumps(info))
            (app / "Assets.car").write_bytes(b"catalog fixture")
            png = app / "AppIcon60x60@2x.png"
            png.write_bytes(b"icon")
            symbol = root / "LotusPay.app.dSYM"
            dwarf = symbol / "Contents/Resources/DWARF/LotusPay"
            dwarf.parent.mkdir(parents=True)
            dwarf.write_bytes(b"symbol fixture")
            ids = [b"UUID: 00000000-1111-2222-3333-444444444444 (arm64) path"] * 2
            def tool(*args):
                if args[1] == "dwarfdump":
                    return ids[1 if "DWARF" in args[-1] else 0]
                if args[1] == "vtool":
                    return b"platform IOS"
                if args[1] == "assetutil":
                    return b"[]"
                return b""
            def inspect():
                release = {"bundle_identifier": "org.example", "version": "1.1.0", "build": "5"}
                return artifact.inspect_app(app, symbol, release, "personal")
            with patch.object(artifact, "read_tool", side_effect=tool):
                self.assertEqual(inspect()["primary_icon"], "AppIcon")
                for key in ("CFBundleVersion", "CFBundleShortVersionString"):
                    (app / "Info.plist").write_bytes(plistlib.dumps({**info, key: "999"}))
                    with self.subTest(key=key), self.assertRaisesRegex(ValueError, "version or build"):
                        inspect()
                    (app / "Info.plist").write_bytes(plistlib.dumps(info))
                with self.subTest("mismatched symbols"):
                    ids[1] = ids[1].replace(b"444444444444", b"555555555555")
                    with self.assertRaisesRegex(ValueError, "dSYM"):
                        inspect()
                    ids[1] = ids[0]
                png.unlink()
                with self.assertRaisesRegex(ValueError, "icon"):
                    inspect()
                png.write_bytes(b"icon")
                (models / "LotusPay1.mom").unlink()
                with self.assertRaisesRegex(ValueError, "LotusPay1"):
                    inspect()

    def test_export_uses_real_profile_and_preserves_build_number(self):
        options = artifact.export_options("org.example", {"UUID": "fixture-profile"},
                                          {"com.apple.developer.team-identifier": "FIXTURE"}, b"leaf")
        self.assertEqual(options["method"], "release-testing")
        self.assertEqual(options["provisioningProfiles"], {"org.example": "fixture-profile"})
        self.assertEqual(options["teamID"], "FIXTURE")
        self.assertEqual(len(options["signingCertificate"]), 40)
        self.assertFalse(options["manageAppVersionAndBuildNumber"])

    def test_export_allows_new_signature_but_needs_its_own_archive_symbols(self):
        base = {"signature": {"type": "ad-hoc", "signing_identity_sha256": "a" * 64}, "bundle_identifier": "org.example", "version": "1",
                "build": "7", "platform": "iOS device", "uuids": {"arm64": "signed-link"},
                "primary_icon": "AppIcon", "dsym_binary_sha256": "symbols",
                "resources_sha256": {"LotusPay1.mom": "one", "LotusPay2.mom": "two"},
                "binary_sha256": "archive-signature"}
        artifact.match_receipts(base, {**base, "binary_sha256": "export-signature"})
        for signing in ({"type": "ad-hoc"}, {"type": "ad-hoc", "signing_identity_sha256": "b" * 64}):
            with self.assertRaisesRegex(ValueError, "signing identities"):
                artifact.match_receipts(base, {**base, "signature": signing})
        for changed in ({"uuids": {"arm64": "another-link"}}, {"build": "8"}, {"version": "2"},
                        {"dsym_binary_sha256": "other-symbols"}):
            with self.subTest(changed=changed), self.assertRaises(ValueError):
                artifact.match_receipts(base, {**base, **changed})
        personal = {**base, "signature": {"type": "requires-personal-signing"}}
        with self.assertRaisesRegex(ValueError, "Unprovisioned"):
            artifact.match_receipts(personal, {**personal, "binary_sha256": "changed"})

    def test_signing_hints_report_only_fixed_categories(self):
        examples = [("No signing certificate", "private key"), ("No profiles for", "ad hoc profile"),
                    ("doesn't include the currently selected device", "Register this iPhone"),
                    ("unknown internal condition", "Record the build ID")]
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "private.log"
            for failure, expected in examples:
                log.write_text(f"error: {failure} SENSITIVE-FIXTURE-OWNER\n", encoding="utf-8")
                hint = artifact.signing_hint(log)
                self.assertIn(expected, hint)
                self.assertNotIn("SENSITIVE", hint)

    def test_bash_entrypoints_propagate_xcode_failure_and_withhold_artifacts(self):
        bash = Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "Git/bin/bash.exe" if os.name == "nt" else shutil.which("bash")
        if not bash or not Path(bash).is_file():
            self.skipTest("Bash is unavailable")
        src = Path(__file__).resolve().parent
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ios = root / "ios"
            ios.mkdir()
            for script in ("verify-mac.sh", "package-iphone.sh"):
                shutil.copyfile(src / script, ios / script)
            fixture = root / "fixture.sh"
            fixture.write_text("""uname() { echo Darwin; }
xcodebuild() {
    if [[ "$1" == -version ]]; then return 37; fi
    if [[ "$1" == -exportArchive ]]; then return 47; fi
    echo '{}'
}
xcrun() { return 0; }
ditto() { cp -R "$1" "$2"; }
function /usr/bin/python3 {
    if [[ "$2" == release ]]; then cat "$FIXTURE_RELEASE"; else echo '{}'; fi
}
""", encoding="utf-8")
            env = {**os.environ, "BASH_ENV": fixture.as_posix(), "TMPDIR": root.as_posix()}
            verify = subprocess.run([str(bash), str(ios / "verify-mac.sh")], cwd=root, env=env, capture_output=True)
            self.assertEqual(verify.returncode, 37, verify.stderr)
            pointer = root / "build/.lotuspay-verification"
            run_dir = root / "successful-fixture"
            evidence = run_dir / "evidence"
            evidence.mkdir(parents=True)
            (run_dir / "verification-passed").write_text("fixture\n")
            settings = evidence / "release.json"
            settings.write_text("{}\n")
            pointer.write_bytes((run_dir.as_posix() + "\n").encode())
            env["FIXTURE_RELEASE"] = settings.as_posix()
            export = subprocess.run([str(bash), str(ios / "package-iphone.sh"), "signed"], cwd=root, env=env, capture_output=True)
            self.assertEqual(export.returncode, 47, export.stderr)
            self.assertIn(b"exit 47", export.stderr)
            self.assertFalse((root / "build/LotusPay.ipa").exists())
            self.assertFalse((root / "build/evidence").exists())

    def test_hosted_simulator_fallback_creates_only_an_available_iphone(self):
        runtime = {"version": "18.5", "identifier": "SimRuntime.iOS-18-5", "isAvailable": True,
                   "supportedDeviceTypes": [{"identifier": "com.apple.CoreSimulator.SimDeviceType.iPhone-16"}]}
        empty = json.dumps({"runtimes": [], "devices": {}}).encode()
        available = json.dumps({"runtimes": [runtime], "devices": {}}).encode()
        with patch.dict(artifact.os.environ, {"EAS_BUILD": "true"}), \
                patch.object(artifact, "read_tool", side_effect=[empty, available]), \
                patch.object(artifact.subprocess, "run", side_effect=[subprocess.CompletedProcess([], 0),
                             subprocess.CompletedProcess([], 0, "synthetic-udid\n", "")]) as invoked:
            self.assertEqual(artifact.sim_destination(), "created synthetic-udid")
        self.assertEqual(invoked.call_args_list[0].args[0], ["xcodebuild", "-downloadPlatform", "iOS"])
        self.assertEqual(invoked.call_args_list[1].args[0][-1], "SimRuntime.iOS-18-5")
        with patch.dict(artifact.os.environ, {"EAS_BUILD": "true"}), \
                patch.object(artifact, "read_tool", return_value=empty), \
                patch.object(artifact.subprocess, "run", return_value=subprocess.CompletedProcess([], 9)):
            with self.assertRaisesRegex(ValueError, "download failed"):
                artifact.sim_destination()

    def test_existing_simulator_is_preferred(self):
        inventory = {"runtimes": [{"version": "18.5", "identifier": "SimRuntime.iOS-18-5", "isAvailable": True}],
                     "devices": {"SimRuntime.iOS-18-5": [{"isAvailable": True, "name": "iPhone",
                                                          "state": "Booted", "udid": "existing-id"}]}}
        with patch.object(artifact, "read_tool", return_value=json.dumps(inventory).encode()):
            self.assertEqual(artifact.sim_destination(), "existing existing-id")


if __name__ == "__main__":
    unittest.main()
