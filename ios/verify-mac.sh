#!/bin/bash
# Validate the native app and leave the verified archive on this builder for packaging.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
[[ "$(uname -s)" == Darwin ]] || { echo "Full Xcode on macOS is required for this check." >&2; exit 2; }
here="$PWD"
helper="$here/iphone_artifact.py"
build="$here/../build"
mkdir -p "$build"
out="$(mktemp -d "${TMPDIR:-/tmp}/lotuspay-check.XXXXXX")"
mkdir "$out/evidence"
pointer="$(mktemp "$build/.lotuspay-pointer.XXXXXX")"
printf '%s\n' "$out" > "$pointer"
mv -f "$pointer" "$build/.lotuspay-verification"
# Each attempt immediately invalidates the previous pointer. Only a successful run gets a receipt.
echo "Local build and test evidence: $out"
{
    xcodebuild -version
    xcrun --sdk iphoneos --show-sdk-version
    xcrun swift --version
} > "$out/evidence/tool-versions.txt"
cat "$out/evidence/tool-versions.txt"

check_tests() {
    local result="$1" source="$2" floor="$3"
    xcrun xcresulttool get test-results summary --path "$out/$result.xcresult" > "$out/$result-summary.json"
    xcrun xcresulttool get test-results tests --path "$out/$result.xcresult" > "$out/$result-cases.json"
    /usr/bin/python3 "$helper" tests "$out/$result-summary.json" "$out/$result-cases.json" "$source" "$floor" > "$out/evidence/tests-$result.json"
}
package_test() (
    local package="$1" destination="$2" result="$3" testable="$4"
    local source="$here/Packages/$package/Tests/$testable"
    cd "Packages/$package"
    if [[ ! -d "$source" ]]; then source="$source.swift"; fi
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
    check_tests "$result" "$source" "${5:-1}"
)
package_test PayCore 'platform=macOS' PayCore PayCoreTests 22
package_test LotusData 'platform=macOS' LotusData LotusDataTests 20
package_test LotusReports 'platform=macOS' LotusReports LotusReportsTests 31

release=(-project LotusPay.xcodeproj -scheme LotusPay -configuration Release -destination 'generic/platform=iOS')
xcodebuild "${release[@]}" -showBuildSettings -json | /usr/bin/python3 "$helper" release > "$out/evidence/release.json"
archive="$out/LotusPay.xcarchive"
xcodebuild "${release[@]}" -derivedDataPath "$out/DerivedData" -archivePath "$archive" \
    CODE_SIGNING_ALLOWED=NO archive 2>&1 | tee "$out/archive.log"
/usr/bin/python3 "$helper" app "$archive/Products/Applications/LotusPay.app" "$archive/dSYMs/LotusPay.app.dSYM" \
    "$out/evidence/release.json" personal > "$out/evidence/unsigned-archive.json"

sim="${LOTUSPAY_SIMULATOR_UDID:-}"
if [[ -z "$sim" ]]; then
    selection="$(/usr/bin/python3 "$helper" sim)"
    sim="${selection#* }"
    if [[ "$selection" == created\ * ]]; then
        trap 'xcrun simctl shutdown "$sim" >/dev/null 2>&1 || true; xcrun simctl delete "$sim" >/dev/null 2>&1 || true' EXIT
    fi
fi
package_test LotusData "platform=iOS Simulator,id=$sim" CoreData-iPhone LotusDataTests/LocalLedgerStoreTests 7
xcodebuild -project LotusPay.xcodeproj -scheme LotusPay -configuration Debug \
    -destination "platform=iOS Simulator,id=$sim" -derivedDataPath "$out/DerivedData" \
    -parallel-testing-enabled NO -resultBundlePath "$out/Simulator.xcresult" test 2>&1 | tee "$out/simulator.log"
# Require all ten UI tests in LotusPayUITests to execute and pass.
check_tests Simulator "$here/LotusPayUITests" 10
printf '%s\n' passed > "$out/verification-passed"
echo "The unsigned device archive, store tests, and ten UI tests passed. The physical iPhone checks remain open."
