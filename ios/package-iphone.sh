#!/bin/bash
# Package only after verify-mac.sh succeeded in this job.
set -euo pipefail
umask 077
[[ $# == 1 && ( "$1" == signed || "$1" == personal ) ]] || { echo "Usage: bash ios/package-iphone.sh signed|personal" >&2; exit 2; }
[[ "$(uname -s)" == Darwin ]] || { echo "Full Xcode on macOS is required for packaging." >&2; exit 2; }
mode="$1"
cd "$(dirname "$0")"
helper="$PWD/iphone_artifact.py"
build="$(cd .. && pwd)/build"
[[ -r "$build/.lotuspay-verification" ]] || { echo "Run verify-mac.sh successfully in this build first." >&2; exit 1; }
IFS= read -r out < "$build/.lotuspay-verification"
[[ -r "$out/verification-passed" ]] || { echo "The current verification attempt did not finish." >&2; exit 1; }
release=(-project LotusPay.xcodeproj -scheme LotusPay -configuration Release -destination 'generic/platform=iOS')
work="$(mktemp -d "$out/package-$mode.XXXXXX")"
expected="$out/evidence/release.json"
xcodebuild "${release[@]}" -showBuildSettings -json | /usr/bin/python3 "$helper" release > "$work/current-release.json"
cmp -s "$expected" "$work/current-release.json" || { echo "Release ID, version or build changed since verification." >&2; exit 1; }
stage="$work/publish"
mkdir "$stage"
ditto "$out/evidence" "$stage/evidence"
archive="$out/LotusPay.xcarchive"
app="Products/Applications/LotusPay.app"
symbols="dSYMs/LotusPay.app.dSYM"
receipt="$stage/evidence/unsigned-archive.json"
ipa=LotusPay-for-signing.ipa
if [[ "$mode" == signed ]]; then
    # Archive and export with Xcode using the credentials prepared by EAS.
    archive="$work/Distribution.xcarchive"
    xcodebuild "${release[@]}" -derivedDataPath "$out/DerivedData" -archivePath "$archive" \
        CODE_SIGNING_ALLOWED=YES CODE_SIGNING_REQUIRED=YES archive > "$work/private-signing.log" 2>&1 || {
        status=$?; echo "Xcode distribution signing failed (exit $status)." >&2
        /usr/bin/python3 "$helper" signing-hint "$work/private-signing.log" >&2 || true
        exit "$status"
    }
    receipt="$stage/evidence/signed-archive.json"
    /usr/bin/python3 "$helper" app "$archive/$app" "$archive/$symbols" "$expected" signed > "$receipt"
    /usr/bin/python3 "$helper" export-options "$archive/$app" "$expected" "$work/private-export-options.plist"
    xcodebuild -exportArchive -archivePath "$archive" -exportPath "$work/export" \
        -exportOptionsPlist "$work/private-export-options.plist" > "$work/private-export.log" 2>&1 || {
        status=$?; echo "Xcode ad hoc export failed (exit $status)." >&2
        /usr/bin/python3 "$helper" signing-hint "$work/private-export.log" >&2 || true
        exit "$status"
    }
    products=("$work/export"/*.ipa)
    [[ ${#products[@]} == 1 && -f "${products[0]}" ]] || { echo "Xcode did not export exactly one IPA." >&2; exit 1; }
    ipa=LotusPay.ipa
    mv "${products[0]}" "$stage/$ipa"
else
    mkdir "$work/Payload"
    ditto "$archive/$app" "$work/Payload/LotusPay.app"
    ditto -c -k --norsrc --keepParent "$work/Payload" "$stage/$ipa"
fi
ditto -x -k "$stage/$ipa" "$work/unpacked"
apps=("$work/unpacked/Payload"/*.app)
[[ ${#apps[@]} == 1 && -d "$work/unpacked/Payload/LotusPay.app" ]] || { echo "Unexpected IPA payload." >&2; exit 1; }
/usr/bin/python3 "$helper" app "$work/unpacked/Payload/LotusPay.app" "$archive/$symbols" "$expected" "$mode" > "$stage/evidence/ipa.json"
/usr/bin/python3 "$helper" compare "$receipt" "$stage/evidence/ipa.json"
ditto -c -k --norsrc --keepParent "$archive/$symbols" "$stage/evidence/LotusPay.app.dSYM.zip"
ditto -x -k "$stage/evidence/LotusPay.app.dSYM.zip" "$work/unpacked-symbols"
cmp "$archive/$symbols/Contents/Resources/DWARF/LotusPay" "$work/unpacked-symbols/LotusPay.app.dSYM/Contents/Resources/DWARF/LotusPay"
(cd "$stage" && shasum -a 256 "$ipa" evidence/*.json evidence/*.zip evidence/*.txt) > "$work/SHA256SUMS.txt"
mv "$work/SHA256SUMS.txt" "$stage/evidence/"
(cd "$stage" && shasum -a 256 -c evidence/SHA256SUMS.txt)

# Preserve earlier local receipts and packages. Publish the IPA last.
lock="$build/.lotuspay-publish-lock"
mkdir "$lock" || { echo "Another process is publishing this build directory." >&2; exit 1; }
trap 'rmdir "$lock"' EXIT
if [[ -e "$build/evidence" || -e "$build/LotusPay.ipa" || -e "$build/LotusPay-for-signing.ipa" ]]; then
    mkdir -p "$build/history"
    previous="$(mktemp -d "$build/history/package.XXXXXX")"
    for item in evidence LotusPay.ipa LotusPay-for-signing.ipa; do
        if [[ -e "$build/$item" ]]; then mv "$build/$item" "$previous/"; fi
    done
fi
mv "$stage/evidence" "$build/evidence"
mv "$stage/$ipa" "$build/$ipa"
echo "Package ready: build/$ipa. Private verification receipts and symbols: build/evidence."
