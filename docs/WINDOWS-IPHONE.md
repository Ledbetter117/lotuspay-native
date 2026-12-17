# Install LotusPay on an iPhone from Windows

LotusPay is a native SwiftUI app for iOS 16 and later. Start its build on Windows. Expo runs Xcode on hosted Apple hardware. Your iPhone stores the ledger locally. You need internet for the initial build, download, and applicable signing checks. The app itself uses no backend.

## Start here

1. On Windows, extract the whole **LotusPay-Windows-iPhone.zip** into a new folder. Open **Start-LotusPay.cmd**. It uses Node.js 22 or later and the pinned Expo CLI. If Windows asks which app to use for sign-in, continue in your browser.
2. Sign in directly with Expo. Create or link your own **lotuspay-iphone** project. In its settings, turn off **Unauthenticated access to internal builds** before continuing. This limits access to authorized Expo accounts. Check the account’s available build quota. [Expo internal access](https://docs.expo.dev/build/internal-distribution/) · [Expo build plan limits](https://docs.expo.dev/billing/plans/)
3. Choose the route that matches your Apple account. Keep the extracted kit, Expo project and producer evidence. Record the original source bundle ID, signing tool, Apple team and installed bundle ID separately for updates.

### 1. Apple Developer Program member — install through a private link

1. Choose **1** in the launcher. For a new iPhone, choose **N** when asked about registration. In Expo’s device registration, choose **Website** and open its URL or QR code in Safari on the iPhone. Follow the registration profile prompts in iPhone Settings, then return to Safari and finish registration. This step records the phone for signing.
2. In the Windows terminal, select your Apple team and registered phone during credential setup. Let Expo create or refresh the ad hoc profile to include this iPhone. The launcher then starts **preview** and checks the returned build and downloads. Keep the IPA private because its profile contains registered device identifiers. [Register and include devices](https://docs.expo.dev/build/internal-distribution/)
3. When the build succeeds, open **the build’s install link** on the registered iPhone. Sign in to the authorized Expo account if prompted and tap **Install**. The LotusPay icon should appear on the Home Screen. Save the build evidence download alongside the IPA. [Expo internal testing walkthrough](https://docs.expo.dev/tutorial/eas/internal-distribution-builds/)

### 2. Free Apple account — personal signing with AltStore Classic

1. Choose **2**. On success, open the build page printed by the launcher and download **Build artifacts** on Windows. If Expo wraps the download in `.tar.gz`, open a terminal in its folder and run `tar -xf "PATH-TO-DOWNLOADED-FILE.tar.gz"`. Extract **LotusPay-personal.zip**. It contains **LotusPay-for-signing.ipa** and its matching symbols and checksums. Compare `Get-FileHash .\LotusPay-for-signing.ipa` with the IPA entry in `evidence\SHA256SUMS.txt` before signing.
2. Install and open **AltServer** on Windows using its Windows guide. Connect and unlock the iPhone, trust the computer, then hold **Shift** while clicking the AltServer tray icon. Choose **Sideload .ipa…**, select the iPhone and the extracted IPA, and sign with your Apple account. [AltServer Windows setup](https://faq.altstore.io/altstore-classic/how-to-install-altstore-windows) · [Direct IPA installation](https://faq.altstore.io/release-notes/altserver)
3. Complete developer trust prompts on the iPhone. Leave LotusPay closed until the offline test below. Free signing lasts seven days. Repeat the AltServer install before expiry. If you already use AltStore Classic on iPhone, **My Apps → +** installs the IPA from Files and **Refresh** renews it while AltServer is reachable. [AltStore Classic](https://altstore.io/)

## Prove local operation

If iOS requests Developer Mode, open **Settings → Privacy & Security → Developer Mode**, enable it, restart and confirm on the phone. Do this before the offline test. [Expo iPhone instructions](https://docs.expo.dev/guides/ios-developer-mode/)

Use synthetic pay records for the first test. After installation, turn on Airplane Mode and turn Wi-Fi off before first launch. If iOS requires Apple provisioning verification, perform that step online, then force quit, disconnect again and relaunch. Record which launch needed internet. Ordinary ad hoc and development profiles can require verification on first launch. [Apple profile rules](https://developer.apple.com/help/account/provisioning-profiles/provisioning-profile-updates/)

In **Jobs**, add a test job at $40/hour. Enter a 07:00–15:00 shift with no break and check the $320 estimate. Choose **Check My Pay → Add paycheck**, select the same job and pay period, choose **Gross**, enter **300** in **Actual amount**, then tap **Save paycheck**. Force quit and reopen offline. Verify the shift and paycheck. Choose **Profile → Export full backup → On My iPhone**. More device checks are in `ios/DEVICE-CHECK.md`.

## Retrieve an issue

Open **Profile → Support report**, or **Support report** on the startup recovery screen. The preview shows app version, build, iOS version, the last handled failure code, and—when multiple failures have occurred on the same build—a **Recent codes** trail holding up to 10 recent codes in a local ring buffer. Recorded codes survive a relaunch of the same build when diagnostic storage is available. If the screen says the code is temporary, capture it before closing the app. Capture the report before installing a patch. **Share report** opens the iOS share sheet. You choose the recipient. The **Installed bundle ID** row is visible locally and stays outside the shared text.

For a workflow or visual problem, include the screen, exact steps, expected behavior and actual result in your message. A full backup contains personal pay records. Use a synthetic ledger for reproductions.

If the app closes before you can open the report, look in **Settings → Privacy & Security → Analytics & Improvements → Analytics Data** for a **LotusPay** report around the time of the crash. When a matching report exists, inspect it and share the `.ips` privately. Crash reports contain system metadata. The maintainer can match the binary UUID to the saved dSYM for this build and identify the failing code. [Apple crash reports](https://developer.apple.com/documentation/xcode/acquiring-crash-reports-and-diagnostic-logs) · [Apple symbol matching](https://developer.apple.com/documentation/xcode/adding-identifiable-symbol-names-to-a-crash-report)

If Windows stops during a build, save the first failed step, error text and build ID. If the iPhone refuses installation, record the iOS version, signing route, exact on-screen message and expected build. Send these privately. If Analytics Data has no matching crash log, report the time, last screen and steps that triggered the problem.

## Install a patch without losing records

The maintainer reproduces the issue with synthetic input, fixes it and runs a regression check. Increment `CURRENT_PROJECT_VERSION` in both app configurations, rebuild from the updated source on the same signing route and keep the matching symbols. For ad hoc updates compare `signature.signing_identity_sha256` in the old and new `evidence/ipa.json` before delivery. A changed fingerprint requires correcting the team or app identifier first. Give each tester the new build number and replacement private link or personal-signing IPA.

Before updating, export a full backup under **On My iPhone**. For a registered-device build, open the replacement install link and tap **Install**. For a personal build, repeat **AltServer → Shift-click → Sideload .ipa…** with the replacement IPA and the same Apple account. Keep the original app installed. Confirm the expected new build in **Support report**, then verify the original job, shift and $300 actual paycheck in Airplane Mode. If signing fails, retain the existing copy and correct the identity or profile before retrying. Record the result in `ios/DEVICE-CHECK.md`.

On the replacement build, repeat the exact steps that produced the reported problem. Compare what happens with the expected outcome and report whether the symptom recurs, together with the build number.

The packaged source bundle ID is `io.github.ledbetter117.lotuspay`. When a custom ID is needed, build a new kit from the native repository using `python scripts/package_iphone_kit.py updated-kit.zip --bundle-id YOUR.ORIGINAL.SOURCE.ID`. Get that source ID from the prior producer’s `evidence/ipa.json` field `bundle_identifier`. If registering a first ad hoc install requires a different ID, choose one under your team’s control and save it.

For **ad hoc**, the source bundle ID matches the installed bundle ID. For **personal signing**, Windows AltServer can append your team ID during signing. Use the same original source ID, Apple account and signing tool for each update. Feeding the rewritten installed ID back into the kit can create a second app with an empty ledger. After installing, compare the **Installed bundle ID** on the old and new reports and check your saved data. [Windows AltServer signing implementation](https://github.com/rileytestut/AltServer-Windows/blob/41fb42bc78056f59e64566f7561ba405ef59b5d9/AltServer/AltServerApp.cpp#L967-L996) · [Apple update identity](https://developer.apple.com/library/archive/technotes/tn2319/_index.html)

## Windows USB option for a signed build

Download **LotusPay.ipa** and the matching producer **SHA256SUMS.txt**. Connect the registered, paired iPhone by USB. Run `ios\windows\install.ps1 -Prepare` once to cache the pinned transport. Run the same script with the signed IPA, producer SHA-256, expected bundle ID, registered device ID, and `-Install`. It reports the installed bundle and build. The script contains the full PowerShell example. Apple USB services must be running. This option uses an IPA already signed for that phone.

> **Open-source license boundary (`pymobiledevice3`):** `ios\windows\install.ps1 -Prepare` invokes `ios/windows/usb_install.py` to download `pymobiledevice3` (`GPL-3.0-or-later`) directly from PyPI into a local user cache at runtime. LotusPay's MIT repository and release ZIP archives never bundle `pymobiledevice3` wheels or GPL-3.0 binaries offline.
