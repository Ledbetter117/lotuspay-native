#!/bin/bash
# Run with bash from the transferred iOS source. All build output stays on this Mac.
set -euo pipefail
cd "$(dirname "$0")"
[[ "$(uname -s)" == Darwin ]] || { echo "Full Xcode on macOS is required for this check." >&2; exit 2; }
xcodebuild -version
xcrun --sdk iphoneos --show-sdk-version
out="$(mktemp -d "${TMPDIR:-/tmp}/lotuspay-check.XXXXXX")"
echo "Local build and test evidence: $out"
xcrun swift --version
check_tests() {
    local bundle="$1" minimum="$2"
    xcrun xcresulttool get test-results summary --path "$bundle" > "$bundle-summary.json"
    /usr/bin/python3 -c 'import json, sys; r=json.load(open(sys.argv[1])); assert r["passedTests"] >= int(sys.argv[2]) and r["failedTests"] == 0 and r.get("skippedTests", 0) == 0, r' "$bundle-summary.json" "$minimum"
}
package_test() (
    local package="$1" destination="$2" result="$3" testable="$4" minimum="${5:-1}"
    cd "Packages/$package"
    xcodebuild -list -json > "$out/$package-schemes.json"
    local scheme
    scheme="$(/usr/bin/python3 - "$out/$package-schemes.json" "$package" <<'PY'
import json, sys
info = json.load(open(sys.argv[1]))
schemes = info.get("workspace", info.get("project", {})).get("schemes", [])
name = sys.argv[2]
match = next((s for s in (name+"-Package", name) if s in schemes), None)
if not match: raise SystemExit("No package test scheme for " + name + ": " + repr(schemes))
print(match)
PY
)"
    xcodebuild -scheme "$scheme" -destination "$destination" -derivedDataPath "$out/build-$result" \
        -only-testing:"$testable" -parallel-testing-enabled NO -resultBundlePath "$out/$result.xcresult" test 2>&1 | tee "$out/$result.log"
    check_tests "$out/$result.xcresult" "$minimum"
)
for package in PayCore LotusData LotusReports; do
    package_test "$package" 'platform=macOS' "$package" "${package}Tests"
done
xcodebuild -project LotusPay.xcodeproj -scheme LotusPay -configuration Release -destination 'generic/platform=iOS' \
    -derivedDataPath "$out/DerivedData" -archivePath "$out/LotusPay.xcarchive" CODE_SIGNING_ALLOWED=NO archive 2>&1 | tee "$out/archive.log"
app="$out/LotusPay.xcarchive/Products/Applications/LotusPay.app"
test -x "$app/LotusPay"
file "$app/LotusPay" | tee "$out/binary.txt"
grep -q 'Mach-O' "$out/binary.txt"
otool -L "$app/LotusPay" > "$out/dependencies.txt"
if grep -E 'WebKit.framework|JavaScriptCore.framework' "$out/dependencies.txt"; then exit 1; fi
if find "$app" -type f \( -iname '*.html' -o -iname '*.js' -o -iname '*.css' \) | grep -q .; then
    echo "Unexpected web asset in the native archive" >&2
    exit 1
fi
plutil -lint "$app/PrivacyInfo.xcprivacy"
for model in LotusPay1 LotusPay2; do
    test -n "$(find "$app" -path "*/LotusPay.momd/$model.mom" -print -quit)" || { echo "Archive missing compiled $model.mom" >&2; exit 1; }
done
xcrun simctl list devices available -j > "$out/devices.json"
sim="${LOTUSPAY_SIMULATOR_UDID:-$(/usr/bin/python3 - "$out/devices.json" <<'PY'
import json, sys
runtimes = json.load(open(sys.argv[1]))["devices"]
matches = []
for runtime, items in runtimes.items():
    if "SimRuntime.iOS-" not in runtime:
        continue
    version = tuple(int(n) for n in runtime.split("SimRuntime.iOS-")[-1].split("-") if n.isdigit())
    for device in items:
        if version >= (16,) and device.get("isAvailable") and "iPhone" in device.get("deviceTypeIdentifier", device["name"]):
            matches.append((device["state"] == "Booted", version, device["udid"]))
print(max(matches)[-1] if matches else "")
PY
)}"
[[ -n "$sim" ]] || { echo "Install an iPhone simulator runtime in Xcode Settings, then rerun." >&2; exit 2; }
package_test LotusData "platform=iOS Simulator,id=$sim" CoreData-iPhone LotusDataTests/LocalLedgerStoreTests 6
xcodebuild -project LotusPay.xcodeproj -scheme LotusPay -configuration Debug \
    -destination "platform=iOS Simulator,id=$sim" -derivedDataPath "$out/DerivedData" \
    -parallel-testing-enabled NO -resultBundlePath "$out/Simulator.xcresult" test 2>&1 | tee "$out/simulator.log"
check_tests "$out/Simulator.xcresult" 4
echo "Package tests, unsigned native archive and simulator passed. Physical iPhone acceptance still needs DEVICE-CHECK.md."
