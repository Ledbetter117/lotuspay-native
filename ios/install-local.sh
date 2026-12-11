#!/bin/bash
# Install a development-signed build on a paired iPhone without launching it.
set -euo pipefail
cd "$(dirname "$0")"
[[ "$(uname -s)" == Darwin ]] || { echo "Use the Mac paired with the iPhone." >&2; exit 2; }
if [[ $# -lt 3 || $# -gt 4 ]]; then
    echo "Usage: bash install-local.sh XCODE_DEVICE_UDID TEAM_ID OWNED_BUNDLE_ID [CORE_DEVICE_ID]" >&2
    exit 2
fi
udid="$1"
team="$2"
bundle="$3"
device="${4:-$udid}"
out="$(mktemp -d "${TMPDIR:-/tmp}/lotuspay-phone.XXXXXX")"
echo "Local build and installation receipt: $out"
signing=("DEVELOPMENT_TEAM=$team" "LOTUSPAY_BUNDLE_ID=$bundle")
if [[ -n "${LOTUSPAY_OFFLINE_PROFILE:-}" ]]; then
    signing+=("CODE_SIGN_STYLE=Manual" "CODE_SIGN_IDENTITY=Apple Development" "PROVISIONING_PROFILE_SPECIFIER=$LOTUSPAY_OFFLINE_PROFILE")
fi
xcodebuild -project LotusPay.xcodeproj -scheme LotusPay -configuration Debug -destination "id=$udid" \
    -derivedDataPath "$out/DerivedData" "${signing[@]}" build 2>&1 | tee "$out/build.log"
app="$out/DerivedData/Build/Products/Debug-iphoneos/LotusPay.app"
test -f "$app/embedded.mobileprovision"
codesign --verify --deep --strict "$app"
test "$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$app/Info.plist")" = "$bundle"
security cms -D -i "$app/embedded.mobileprovision" | /usr/bin/python3 -c '
import json, os, plistlib, sys
p = plistlib.loads(sys.stdin.buffer.read())
requested = os.environ.get("LOTUSPAY_OFFLINE_PROFILE")
if requested and requested not in (p.get("Name"), p.get("UUID")):
    raise SystemExit("Built app contains a different profile; installation stopped.")
print(json.dumps({"name":p.get("Name"), "uuid":p.get("UUID"), "expires_utc":p["ExpirationDate"].isoformat()+"Z",
                  "offline_profile_selected_by_owner":bool(requested)}))' > "$out/profile.json"
mkdir -p "$out/transfer/Payload"
ditto "$app" "$out/transfer/Payload/LotusPay.app"
codesign --verify --deep --strict "$out/transfer/Payload/LotusPay.app"
(cd "$out/transfer" && /usr/bin/ditto -c -k --keepParent Payload "$out/LotusPay-development.ipa")
echo "Development-signed IPA: $out/LotusPay-development.ipa"
if [[ "${LOTUSPAY_INSTALL_METHOD:-device}" == "ipa" ]]; then
    echo "Install the IPA on the registered phone through Xcode Devices and Simulators → Installed Apps (+). Device installation is pending."
    exit 0
fi
if ! xcrun devicectl device install app --device "$device" "$app" --json-output "$out/install.json"; then
    echo "Device install failed. Use Installed Apps (+) with the signed IPA above; keep the app closed for the first-launch test." >&2
    exit 1
fi
echo "Installed without launching. Follow DEVICE-CHECK.md for the first-launch test; some development profiles require online Apple verification."
