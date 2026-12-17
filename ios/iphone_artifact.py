"""Inspect LotusPay's Apple-built artifacts and emit shareable, credential-free receipts."""
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import sys
import tempfile


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_tool(*args):
    result = subprocess.run(args, capture_output=True)
    if result.returncode:
        raise ValueError(f"{Path(args[0]).name} {args[1]} exited {result.returncode}")
    return result.stdout


def digest(path):
    with path.open("rb") as stream:
        hasher = hashlib.sha256()
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            hasher.update(block)
    return hasher.hexdigest()


def release_settings(settings):
    targets = [row["buildSettings"] for row in settings if row.get("target") == "LotusPay"]
    require(len(targets) == 1, "Expected one LotusPay Release target")
    target = targets[0]
    require(target["CONFIGURATION"] == "Release" and target["PLATFORM_NAME"] == "iphoneos",
            "Expected Release device settings")
    value = target["PRODUCT_BUNDLE_IDENTIFIER"]
    require(re.fullmatch(r"[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+", value), "Unresolved Release bundle identifier")
    version = target["MARKETING_VERSION"]
    build = target["CURRENT_PROJECT_VERSION"]
    require(all(isinstance(v, str) and v and "$" not in v for v in (version, build)),
            "Version and build number must resolve in Release settings")
    return {"bundle_identifier": value, "version": version, "build": build}


def _strip_swift_comments(text):
    out = []
    i = 0
    n = len(text)
    depth = 0
    in_string = False
    while i < n:
        ch = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if depth > 0:
            if ch == "/" and nxt == "*":
                depth += 1
                i += 2
            elif ch == "*" and nxt == "/":
                depth -= 1
                out.append(" ")
                i += 2
            else:
                out.append("\n" if ch == "\n" else " ")
                i += 1
            continue
        if in_string:
            out.append(ch)
            if ch == "\\" and i + 1 < n:
                out.append(nxt)
                i += 2
                continue
            if ch == '"':
                in_string = False
            i += 1
            continue
        if ch == '"':
            in_string = True
            out.append(ch)
            i += 1
        elif ch == "/" and nxt == "/":
            i += 2
            while i < n and text[i] != "\n":
                i += 1
        elif ch == "/" and nxt == "*":
            depth = 1
            out.append(" ")
            i += 2
        else:
            out.append(ch)
            i += 1
    return "".join(out)


def _matches_app_id(app_id, pattern):
    if not isinstance(pattern, str) or not pattern:
        return False
    if any(ch in pattern for ch in "[]?"):
        return False
    if pattern == app_id:
        return True
    if pattern.endswith(".*") and "*" not in pattern[:-1]:
        return app_id.startswith(pattern[:-1])
    return False


def test_summary(summary, tree, source, minimum):
    files = [source] if source.is_file() else list(source.rglob("*.swift"))
    expected = set()
    method_re = re.compile(
        r"\s*(?:(?:@\w+(?:\([^)]*\))?|(?:public|internal|open|override|final|nonisolated|dynamic))\s+)*func\s+(test\w+)\s*\("
    )
    for path in files:
        suite = None
        cleaned = _strip_swift_comments(path.read_text(encoding="utf-8"))
        for line in cleaned.splitlines():
            cls = re.search(r"\bclass\s+(\w+)\s*:\s*(?:XCTest\.)?XCTestCase\b", line)
            if cls:
                suite = cls[1]
            method = method_re.match(line)
            if method:
                require(suite, f"Test method outside a recognized XCTest case in {path.name}")
                identifier = f"{suite}/{method[1]}"
                require(identifier not in expected, f"Duplicate source test {identifier}")
                expected.add(identifier)
    require(len(expected) >= minimum, f"Expected at least {minimum} test methods, located {len(expected)}")
    nodes = list(tree["testNodes"])
    passed = set()
    while nodes:
        node = nodes.pop()
        nodes.extend(node.get("children", []))
        if node.get("nodeType") == "Test Case":
            require(node.get("result") == "Passed", f"Test did not pass: {node.get('nodeIdentifier', 'unknown')}")
            identifier = node.get("nodeIdentifier", "")
            match = re.search(r"(?:^|[/.])(\w+)/(test\w+)(?:\(\))?$", identifier)
            require(match, f"Unrecognized XCTest identifier: {identifier}")
            case = f"{match[1]}/{match[2]}"
            require(case not in passed, f"Multiple executions of {case}")
            passed.add(case)
    require(expected == passed, f"Executed cases differ: missing {sorted(expected-passed)}, extra {sorted(passed-expected)}")
    counts = {"passedTests": len(passed), "failedTests": 0, "skippedTests": 0}
    require(all(type(summary.get(k)) is int and summary[k] == v for k, v in counts.items()),
            "Xcode summary lacks complete, all-passing test counts")
    return {"passed": len(passed), "failed": summary["failedTests"], "skipped": summary["skippedTests"],
            "methods": sorted(passed)}


def uuids(output):
    pairs = re.findall(r"^UUID:\s+([0-9a-fA-F-]{36})\s+\(([^)]+)\)", output, re.M)
    result = {arch: uuid.upper() for uuid, arch in pairs}
    require("arm64" in result and set(result) <= {"arm64", "arm64e"} and len(pairs) == len(result),
            "Expected device arm64 UUIDs")
    return result


def verify_platform(output):
    platforms = re.findall(r"^\s*platform\s+(\S+)", output, re.M | re.I)
    require(platforms and all(p.upper() in {"IOS", "2"} for p in platforms),
            "Mach-O platform is not iOS device")


def profile_receipt(profile, signed, expected, leaf, now, device=None):
    ent = profile["Entitlements"]
    prefix = profile["ApplicationIdentifierPrefix"]
    app_id = signed.get("application-identifier", "")
    require(any(app_id == f"{p}.{expected}" for p in prefix) and
            _matches_app_id(app_id, ent.get("application-identifier", "")), "Profile bundle ID mismatch")
    team = signed.get("com.apple.developer.team-identifier")
    require(team and team in profile["TeamIdentifier"] and team == ent.get("com.apple.developer.team-identifier"),
            "Profile team mismatch")
    require(profile["CreationDate"] <= now < profile["ExpirationDate"], "Provisioning profile is outside its validity period")
    require("iOS" in profile.get("Platform", []) and not profile.get("ProvisionsAllDevices") and
            not ent.get("get-task-allow") and not signed.get("get-task-allow"), "Expected iOS ad hoc distribution")
    devices = profile.get("ProvisionedDevices", [])
    require(isinstance(devices, list) and devices and all(isinstance(d, str) and d.strip() for d in devices),
            "Profile has no registered devices")
    require(not device or device.replace("-", "").casefold() in {d.replace("-", "").casefold() for d in devices},
            "Requested iPhone is absent from the profile")
    require(leaf and leaf in profile["DeveloperCertificates"], "Profile does not authorize the signing certificate")
    identity = hashlib.sha256(f"{team}\n{app_id}".encode()).hexdigest()
    return {"signing_identity_sha256": identity, "registered_device_count": len(set(devices)),
            "requested_phone_matched": True if device else None,
            "expires_utc": profile["ExpirationDate"].isoformat() + "Z", "type": "ad-hoc"}


def signed_profile(app, expected):
    read_tool("codesign", "--verify", "--deep", "--strict", str(app))
    profile = plistlib.loads(read_tool("security", "cms", "-D", "-i", str(app / "embedded.mobileprovision")))
    signed = plistlib.loads(read_tool("codesign", "-d", "--entitlements", "-", "--xml", str(app)))
    with tempfile.TemporaryDirectory() as tmp:
        prefix = str(Path(tmp) / "cert")
        read_tool("codesign", "-d", "--extract-certificates=" + prefix, str(app))
        leaf = Path(prefix + "0").read_bytes()
    now = dt.datetime.now(dt.timezone.utc).replace(tzinfo=None)
    receipt = profile_receipt(profile, signed, expected, leaf, now, os.environ.get("LOTUSPAY_DEVICE_UDID"))
    return receipt, profile, signed, leaf


def export_options(expected, profile, signed, leaf):
    return {"method": "release-testing", "destination": "export", "signingStyle": "manual",
            "teamID": signed["com.apple.developer.team-identifier"],
            "provisioningProfiles": {expected: profile["UUID"]},
            "signingCertificate": hashlib.sha1(leaf).hexdigest().upper(),  # Xcode's identity selector.
            "manageAppVersionAndBuildNumber": False, "stripSwiftSymbols": False, "thinning": "<none>"}


def validate_signature(app, mode, expected):
    if mode == "personal":
        require(not (app / "embedded.mobileprovision").exists() and not (app / "_CodeSignature/CodeResources").exists(),
                "Personal-signing input already contains provisioning or a bundle signature")
        return {"type": "requires-personal-signing"}
    return signed_profile(app, expected)[0]


def inspect_app(app, symbols, release, mode):
    info = plistlib.loads((app / "Info.plist").read_bytes())
    expected = release["bundle_identifier"]
    require(info["CFBundleIdentifier"] == expected and info["CFBundleExecutable"] == "LotusPay"
            and "iPhoneOS" in info["CFBundleSupportedPlatforms"], "Bundle identity or platform mismatch")
    require(info["CFBundleShortVersionString"] == release["version"] and info["CFBundleVersion"] == release["build"],
            "App version or build number differs from the Release project")
    binary = app / "LotusPay"
    require(os.access(binary, os.X_OK), "Main binary is not executable")
    binary_ids = uuids(read_tool("xcrun", "dwarfdump", "--uuid", str(binary)).decode())
    symbol_binary = symbols / "Contents/Resources/DWARF/LotusPay"
    require(binary_ids == uuids(read_tool("xcrun", "dwarfdump", "--uuid", str(symbol_binary)).decode()),
            "dSYM UUIDs do not match the executable")
    for arch in binary_ids:
        verify_platform(read_tool("xcrun", "vtool", "-arch", arch, "-show-build", str(binary)).decode())
    deps = read_tool("xcrun", "otool", "-L", str(binary)).decode()
    require(not re.search(r"WebKit\.framework|JavaScriptCore\.framework", deps), "Unexpected web framework")
    require(not any(p.suffix.lower() in {".js", ".html", ".css"} for p in app.rglob("*")), "Unexpected web resource")
    plistlib.loads((app / "PrivacyInfo.xcprivacy").read_bytes())
    catalogs = [p for p in app.rglob("LotusPay.momd") if p.is_dir()]
    require(len(catalogs) == 1, "Require one LotusPay compiled Core Data model directory")
    resources = {}
    for name in ("LotusPay1.mom", "LotusPay2.mom"):
        data = catalogs[0] / name
        require(data.is_file() and data.stat().st_size, f"Missing compiled {name}")
        resources[name] = digest(data)
    icon = info["CFBundleIcons"]["CFBundlePrimaryIcon"]
    require(icon.get("CFBundleIconName") == "AppIcon", "AppIcon is not the compiled primary icon")
    assets = app / "Assets.car"
    require(assets.is_file() and assets.stat().st_size, "Missing compiled asset catalog")
    png_names = [p.stem.split("@")[0].split("~")[0] for p in app.glob("*.png") if p.stat().st_size]
    if not set(png_names).intersection(icon.get("CFBundleIconFiles", [])):
        renditions = json.loads(read_tool("xcrun", "assetutil", "--info", str(assets)))
        require(any(str(item.get("Name", "")).startswith("AppIcon") for item in renditions),
                "No primary icon PNG or asset rendition")
    resources["Assets.car"] = digest(assets)
    # Preserve exact unprovisioned payload identity, including symlinks.
    tree = hashlib.sha256()
    for path in sorted(app.rglob("*")):
        if path.is_symlink():
            entry = "link:" + os.readlink(path)
        elif path.is_file():
            entry = digest(path)
        else:
            continue
        tree.update((path.relative_to(app).as_posix() + "\0" + entry + "\n").encode())
    return {**release, "platform": "iOS device", "uuids": binary_ids,
            "binary_sha256": digest(binary), "dsym_binary_sha256": digest(symbol_binary),
            "bundle_tree_sha256": tree.hexdigest(), "resources_sha256": resources, "primary_icon": "AppIcon",
            "signature": validate_signature(app, mode, expected)}


def sim_destination():
    inventory = json.loads(read_tool("xcrun", "simctl", "list", "-j"))

    def runtimes(data):
        return sorted((r for r in data["runtimes"] if r.get("isAvailable") and
                       "SimRuntime.iOS-" in r["identifier"] and int(r["version"].split(".")[0]) >= 16),
                      key=lambda r: tuple(map(int, r["version"].split("."))), reverse=True)

    available = runtimes(inventory)
    if not available and (os.environ.get("EAS_BUILD") or os.environ.get("EAS_BUILD_ID")):
        print("Hosted image has no iOS simulator runtime. Downloading Apple's runtime.", file=sys.stderr)
        result = subprocess.run(["xcodebuild", "-downloadPlatform", "iOS"], stdout=sys.stderr)
        require(result.returncode == 0, "Hosted runtime download failed. Retry on an EAS image with an installed iOS runtime")
        inventory = json.loads(read_tool("xcrun", "simctl", "list", "-j"))
        available = runtimes(inventory)
    require(available, "No iOS 16+ simulator runtime. Select an image with iOS, or install a runtime on this Mac")
    for runtime in available:
        phones = [d for d in inventory["devices"].get(runtime["identifier"], []) if d.get("isAvailable")
                  and "iPhone" in d.get("deviceTypeIdentifier", d.get("name", ""))]
        if phones:
            return "existing " + max(phones, key=lambda d: d.get("state") == "Booted")["udid"]
    for runtime in available:
        types = runtime.get("supportedDeviceTypes") or inventory["devicetypes"]
        for device in types:
            identifier = device["identifier"]
            if "SimDeviceType.iPhone-" in identifier:
                created = subprocess.run(["xcrun", "simctl", "create", f"LotusPay-{os.getpid()}",
                                          identifier, runtime["identifier"]], capture_output=True, text=True)
                if created.returncode == 0:
                    return "created " + created.stdout.strip()
    raise ValueError("The installed runtime could not create an iPhone. Select an EAS image with a compatible iPhone runtime")


def match_receipts(old, new):
    require(old["signature"]["type"] == new["signature"]["type"], "Signing mode changed")
    if old["signature"]["type"] == "ad-hoc":
        identity = old["signature"].get("signing_identity_sha256", "")
        require(re.fullmatch(r"[0-9a-f]{64}", identity) and identity == new["signature"].get("signing_identity_sha256"),
                "Archive and export signing identities differ or are missing")
    for key in ("bundle_identifier", "version", "build", "platform", "uuids", "primary_icon", "dsym_binary_sha256"):
        require(old[key] == new[key], f"Archive and exported payload differ in {key}")
    for model in ("LotusPay1.mom", "LotusPay2.mom"):
        require(old["resources_sha256"][model] == new["resources_sha256"][model], "Compiled Core Data model changed")
    if old["signature"]["type"] == "requires-personal-signing":
        require(old == new, "Unprovisioned payload differs from the verified archive")


def signing_hint(log):
    # Only fixed categories are public in CI. Xcode messages can name accounts and phones.
    hints = (
        (("doesn't include the currently selected device", "does not include the selected device"),
         "Register this iPhone with the Apple team and regenerate the ad hoc profile."),
        (("doesn't include signing certificate", "does not include signing certificate", "no signing certificate",
          "signing certificate is invalid", "errsecinternalcomponent"),
         "Check the distribution certificate and its private key in this project's Expo credentials."),
        (("requires a provisioning profile", "no profiles for", "no provisioning profiles", "provisioning profile"),
         "Check this app ID, Apple team and ad hoc profile in Expo credentials."),
    )
    with log.open(encoding="utf-8", errors="replace") as stream:
        for line in stream:
            if not any(mark in line.lower() for mark in ("error", "failed", "required", "requires", "expired")):
                continue
            for patterns, hint in hints:
                if any(p in line.lower() for p in patterns):
                    return hint
    return "Record the build ID and failed stage. Check the Apple team's credentials and retry from the same source."


def main(command, args):
    if command == "signing-hint":
        print(signing_hint(Path(args[0])))
        return
    if command == "sim":
        print(sim_destination())
        return
    if command == "release":
        value = release_settings(json.load(sys.stdin))
    elif command == "tests":
        summary, tree, source, floor = args
        value = test_summary(json.loads(Path(summary).read_text()), json.loads(Path(tree).read_text()), Path(source), int(floor))
    elif command == "app":
        app, symbols, release_file, mode = args
        require(mode in {"personal", "signed"}, "Unknown signing mode")
        value = inspect_app(Path(app), Path(symbols), json.loads(Path(release_file).read_text()), mode)
    elif command == "export-options":
        app, release_file, output = args
        expected = json.loads(Path(release_file).read_text())["bundle_identifier"]
        _, profile, signed, leaf = signed_profile(Path(app), expected)
        with Path(output).open("xb") as stream:
            plistlib.dump(export_options(expected, profile, signed, leaf), stream)
        return
    elif command == "compare":
        match_receipts(*(json.loads(Path(p).read_text()) for p in args))
        return
    else:
        raise ValueError(f"Unknown check {command}")
    print(json.dumps(value, indent=2, sort_keys=True))


if __name__ == "__main__":
    try:
        main(sys.argv[1], sys.argv[2:])
    except (ValueError, OSError, KeyError, IndexError, TypeError, plistlib.InvalidFileException) as exc:
        sys.exit(f"LotusPay artifact check failed: {exc}")
