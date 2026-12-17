"""Build the Windows iPhone kit from a clean Git tree (or explicitly from the live working tree)."""

import argparse
import hashlib
import io
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import sys
import zipfile


CLOUD_FILES = {
    "LICENSE", "eas.json", "package.json", "package-lock.json", "app.json", ".eas/build/signed.yml", ".eas/build/personal.yml",
    "conformance/vectors.json", "tests/te-stress/ed_2month_fixture.json",
    "ios/package-iphone.sh", "ios/verify-mac.sh", "ios/iphone_artifact.py",
    "ios/LotusPay.xcodeproj/project.pbxproj", "ios/LotusPay.xcodeproj/xcshareddata/xcschemes/LotusPay.xcscheme",
    "ios/LotusPayApp/Info.plist", "ios/LotusPayApp/PrivacyInfo.xcprivacy",
    "ios/LotusPayApp/Assets.xcassets/Contents.json", "ios/LotusPayApp/Assets.xcassets/AppIcon.appiconset/Contents.json",
    "ios/LotusPayApp/Assets.xcassets/AppIcon.appiconset/LotusPay.png",
    "ios/Packages/PayCore/Tests/PayCoreTests/Fixtures/ed_2month_fixture.json",
    "ios/Packages/LotusData/Tests/LotusDataTests/Fixtures/legacy-workweek.json",
}
KIT_ONLY = {
    "Start-LotusPay.cmd", "build-iphone.cjs", "docs/WINDOWS-IPHONE.md", "ios/README.md", "ios/DEVICE-CHECK.md",
    "ios/install-local.sh", "ios/verify-windows.ps1", "ios/test_iphone_artifact.py",
    "ios/windows/install.ps1", "ios/windows/usb_install.py", "ios/windows/test_usb_install.py",
}
SOURCE_SCOPES = (
    "ios",
    "distribution/iphone",
    "docs/WINDOWS-IPHONE.md",
    "LICENSE",
    "conformance/vectors.json",
    "tests/te-stress/ed_2month_fixture.json",
)


def cloud_input(name):
    if name in CLOUD_FILES:
        return True
    p = PurePosixPath(name)
    if p.suffix == ".swift":
        return (p.parent.as_posix() in {"ios/LotusPayApp", "ios/LotusPayUITests"}
                or re.fullmatch(r"ios/Packages/[^/]+/(Package\.swift|(?:Sources|Tests)/.+\.swift)", name) is not None)
    model = "ios/Packages/LotusData/Sources/LotusData/Resources/LotusPay.xcdatamodeld/"
    return (name == model + ".xccurrentversion"
            or name in {model + version + ".xcdatamodel/contents" for version in ("LotusPay1", "LotusPay2")})


def _dirty_working_tree_entries(root):
    status = subprocess.check_output(
        ["git", "status", "--porcelain", "--untracked-files=all"],
        cwd=root,
        text=True,
    )
    return [line for line in status.splitlines() if line.strip()]


def _collect_from_git_archive(root, revision):
    source = subprocess.check_output(
        ["git", "archive", "--format=zip", revision, "--", *SOURCE_SCOPES], cwd=root
    )
    contents = {}
    with zipfile.ZipFile(io.BytesIO(source)) as archive:
        for item in archive.infolist():
            if item.is_dir():
                continue
            name = item.filename.removeprefix("distribution/iphone/")
            if not cloud_input(name) and name not in KIT_ONLY:
                continue
            if stat.S_ISLNK(item.external_attr >> 16) or name in contents:
                raise ValueError(f"Unexpected link or duplicate in native kit: {name}")
            if not re.fullmatch(r"[a-zA-Z0-9_./-]+", name) or ".." in PurePosixPath(name).parts:
                raise ValueError(f"Unexpected source path: {name}")
            data = archive.read(item)
            if name.endswith(".cmd"):
                data = data.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
            contents[name] = data
    return contents


def _collect_from_working_tree(root):
    contents = {}
    for scope in SOURCE_SCOPES:
        target = root / scope
        if not target.exists():
            continue
        candidates = [target] if target.is_file() or target.is_symlink() else sorted(target.rglob("*"))
        for path in candidates:
            rel_posix = path.relative_to(root).as_posix()
            if "/.build/" in f"/{rel_posix}/" or "/__pycache__/" in f"/{rel_posix}/":
                continue
            if path.is_dir() and not path.is_symlink():
                continue
            name = rel_posix.removeprefix("distribution/iphone/")
            if not cloud_input(name) and name not in KIT_ONLY:
                continue
            if path.is_symlink() or name in contents:
                raise ValueError(f"Unexpected link or duplicate in native kit: {name}")
            if not re.fullmatch(r"[a-zA-Z0-9_./-]+", name) or ".." in PurePosixPath(name).parts:
                raise ValueError(f"Unexpected source path: {name}")
            data = path.read_bytes()
            if name.endswith(".cmd"):
                data = data.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
            contents[name] = data
    return contents


def package(output, revision, bundle_id, include_working_tree=False):
    root = Path(__file__).resolve().parents[1]
    if include_working_tree and revision != "HEAD":
        raise ValueError("--include-working-tree cannot be combined with a non-HEAD --revision.")
    if not include_working_tree:
        dirty = _dirty_working_tree_entries(root)
        if dirty:
            listing = "\n".join(f"  {entry}" for entry in dirty)
            raise RuntimeError(
                "Refusing to package Windows iPhone kit from a dirty Git working tree.\n"
                "Default packaging archives committed Git HEAD and would silently omit uncommitted edits:\n"
                f"{listing}\n"
                "Commit your changes first, or pass --include-working-tree to package live working-tree files."
            )
        contents = _collect_from_git_archive(root, revision)
    else:
        contents = _collect_from_working_tree(root)

    project = "ios/LotusPay.xcodeproj/project.pbxproj"
    if bundle_id:
        if not re.fullmatch(r"[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+", bundle_id):
            raise ValueError("Use a reverse-domain iOS bundle identifier.")
        old_ids = re.findall(rb"LOTUSPAY_BUNDLE_ID = ([A-Za-z0-9.-]+);", contents[project])
        if len(old_ids) != 4 or len(set(old_ids)) != 1:
            raise ValueError("Review the app and test target identifiers before changing them.")
        contents[project] = contents[project].replace(
            b"LOTUSPAY_BUNDLE_ID = " + old_ids[0] + b";", f"LOTUSPAY_BUNDLE_ID = {bundle_id};".encode()
        )

    required = CLOUD_FILES | KIT_ONLY | {
        "ios/Packages/" + package + "/Package.swift" for package in ("PayCore", "LotusData", "LotusReports")
    }
    model = "ios/Packages/LotusData/Sources/LotusData/Resources/LotusPay.xcdatamodeld/"
    required.update(model + name for name in (".xccurrentversion", "LotusPay1.xcdatamodel/contents", "LotusPay2.xcdatamodel/contents"))
    if missing := required - contents.keys():
        raise ValueError(f"Incomplete source tree: {sorted(missing)}")

    # The build receives exact source filenames, even after testers save backups beside the kit.
    inputs = {p for p in contents if cloud_input(p)}
    parents = {str(d) for p in inputs for d in PurePosixPath(p).parents if str(d) != "."}
    # EAS checks directory paths without a trailing slash while copying on Windows.
    rules = ["*"] + ["!/" + d for d in sorted(parents)] + ["!/" + f for f in sorted(inputs | {".easignore"})]
    contents[".easignore"] = ("\n".join(rules) + "\n").encode()

    # Write a whole checked ZIP before making the named artifact visible.
    result = io.BytesIO()
    with zipfile.ZipFile(result, "w") as archive:
        for name, data in sorted(contents.items()):
            entry = zipfile.ZipInfo(name)
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.create_system = 3
            entry.external_attr = (0o100755 if name.endswith(".sh") else 0o100644) << 16
            archive.writestr(entry, data)
    payload = result.getvalue()
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        assert archive.testzip() is None and set(archive.namelist()) == set(contents)
    with output.open("xb") as handle:
        handle.write(payload)
    source_label = "working-tree" if include_working_tree else revision
    print(f"{output.name} ({source_label}): {len(contents)} files, {len(inputs)+1} cloud inputs, SHA-256 {hashlib.sha256(payload).hexdigest()}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="New ZIP path")
    parser.add_argument("--revision", default="HEAD")
    parser.add_argument("--bundle-id", help="Original source bundle identifier before signing. For ad hoc this matches the installed bundle identifier.")
    parser.add_argument("--include-working-tree", action="store_true",
                        help="Package live allowlisted files from the current working tree instead of requiring a clean Git commit.")
    args = parser.parse_args()
    try:
        package(args.output, args.revision, args.bundle_id, include_working_tree=args.include_working_tree)
    except (RuntimeError, ValueError) as exc:
        print(exc, file=sys.stderr)
        raise SystemExit(1)
