# Run LotusPay locally on iPhone

LotusPay is a native SwiftUI shift and pay planner for iPhone, with protected, offline storage. The native source in this folder builds independently of the web project. Its deployment target is iOS 16 or later. All three Swift packages are included. The Apple verification script uses full Xcode 16 or later with a matching iOS SDK, an iPhone simulator runtime and Xcode command-line tools.

**Current delivery is native source.** From a checkout, start in this `ios` directory. For transfer, use the supplied **LotusPay-iPhone-source.zip** beside the delivery receipt and **SHA256SUMS.txt**. Compare its digest with `shasum -a 256 LotusPay-iPhone-source.zip` on the Mac. Extract it and enter `ios`. The Windows handoff includes no signed iPhone binary. A Mac is currently unavailable, so the owner’s first Apple build and physical install are outstanding.

## First install

Use a disposable, English-language iPhone simulator signed out of iCloud for the automated Files test. The test saves a uniquely named synthetic JSON backup locally, restores a recorded paycheck after deletion, verifies the estimate after relaunch and undoes the import. Set `LOTUSPAY_SIMULATOR_UDID` to that simulator’s identifier when several runtimes are installed.

1. On a Mac with full Xcode, unpack the entire source ZIP into a writable folder. Keep `Packages`, `LotusPayApp`, `LotusPayUITests` and `LotusPay.xcodeproj` together. From this folder run `bash verify-mac.sh`. The script compiles the Apple persistence code, runs the package tests, produces an unsigned iOS archive and runs the iPhone simulator tests. It prints the evidence directory. [Apple Xcode requirements](https://developer.apple.com/xcode/system-requirements/)
2. Open `LotusPay.xcodeproj`. In Xcode Settings → Accounts, use the Apple account that will own the development installation. Select the **LotusPay** target and your team under **Signing & Capabilities**. In the project’s **Build Settings**, set `LOTUSPAY_BUNDLE_ID` to the unique identifier you own. Keep that identifier and team for this app’s updates. If running UI tests on hardware, set the same signing team for **LotusPayUITests**. [Apple device and signing guide](https://developer.apple.com/documentation/xcode/running-your-app-on-simulated-or-physical-devices)
3. Connect and unlock the iPhone, trust the Mac, and enable Developer Mode if the phone requests it. Select the physical phone as the destination. Let Xcode prepare the development signing profile. For a genuine first offline launch, use **Product → Build** and run the command below in the source folder. The script installs the signed build and leaves the app closed. Disconnect the cable, turn on Airplane Mode, then tap LotusPay. Complete the [on-device check](DEVICE-CHECK.md). Local development signing can expire. Export the ledger before removing the app or changing signing teams. [Apple Developer Mode](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device)

```sh
xcrun xctrace list devices
bash install-local.sh "$IPHONE_UDID" "$APPLE_TEAM_ID" "$LOTUSPAY_BUNDLE_ID"
```

Use the connected phone's identifier from Devices and Simulators, the team ID shown in your signing account, and the bundle ID selected in step 2. Set these shell variables to those values, or pass the values directly. If Device Hub uses a separate CoreDevice identifier, supply it as the optional fourth argument. [Apple command-line tool reference](https://developer.apple.com/documentation/xcode/xcode-command-line-tool-reference)

**Offline before the first tap.** For Developer Program teams created after June 6, 2021, an ordinary development or ad hoc profile requires an Apple verification connection on first launch. Eligible teams can create and install Apple’s seven-day offline development profile for this app ID and iPhone. Set `LOTUSPAY_OFFLINE_PROFILE` to that profile’s exact name or UUID before running the install command. The script selects it manually, verifies the embedded profile identity, records its expiration and stops before installation on a mismatch. Only a disconnected launch on the actual phone proves first-use offline operation. If your account lacks this option and iOS asks to verify, complete verification online and record the next disconnected cold launch as an **offline relaunch**. The first-use offline check remains open in that case. [Apple provisioning profile updates](https://developer.apple.com/help/account/provisioning-profiles/provisioning-profile-updates/)

```sh
LOTUSPAY_OFFLINE_PROFILE='Your installed offline profile name' bash install-local.sh "$IPHONE_UDID" "$APPLE_TEAM_ID" "$LOTUSPAY_BUNDLE_ID"
```

**Install with a signed file.** The script also produces `LotusPay-development.ipa` on the Mac. For iOS 16 devices or phones unavailable to `devicectl`, prefix the install command with `LOTUSPAY_INSTALL_METHOD=ipa`. In Xcode **Window → Devices and Simulators → Devices**, select the phone. Click **+** under Installed Apps and select the IPA printed by the script. Apple Configurator also accepts this signed IPA. Both methods let you install without opening the app. [Apple’s IPA installation instructions](https://help.apple.com/xcode/mac/current/en.lproj/devade83d1d7.html)

The source ZIP opens in Xcode. A signed installation requires the developer’s own signing team, an eligible iPhone and a compatible Mac. TestFlight and App Store distribution are later, separately authorized options.

## Everyday use

Add an employer under **Jobs**, set the hourly rate and effective date, and confirm the workweek, pay calendar and premiums. Log a worked or scheduled shift in **Overview**. Tap a job to see its hours and pay components. An overnight shift stays one editable record. When a duration-only break could change earnings, enter its start in elapsed minutes after the shift began. The known subtotal is labelled until the missing information is supplied.

Use **Check My Pay** to enter the gross or take-home amount from a stub. The stub stays distinct from the estimate. Enable take-home estimates and enter withholding assumptions in **Profile**. Imported corrections show the period, old and new amounts and their origin. Select **Profile → Export full backup** and choose **On My iPhone** for an export that stays local.

Tap a saved paycheck to correct or delete the entered amount. The same recorded check retains its ID when edited. Under **Jobs**, configure a required shift tag for flat awards, the effective date of each premium and the overtime group. Joining an existing group uses its policy. Inconsistent imported group settings need correction before the app can give a complete overtime estimate.

## Migration and recovery

First export the existing web app’s JSON through its Profile screen. In the native app select **Profile → Import backup from Files**. Review incoming counts, corrections and warnings. Confirm replacement only after reviewing that preview. Version 2 retains timed breaks, native time information and calculation history. A compatible version-1 export is available when it can represent all records. **Undo last import** restores the pre-import dataset and replaces later edits. Take a fresh full backup if those edits matter.

An identical backup shows **This backup matches the current ledger**. Dismiss that preview with **Done**. The last import that actually replaced data remains the undo point.

The primary local store and automatic recovery snapshots use iOS file protection and are excluded from automatic cloud backup. A manually shared JSON file contains pay details. Choose its destination deliberately. If the store cannot open, unlock the phone and retry. The recovery screen exposes surviving protected snapshots for explicit export. An app reinstall can erase local files. Keep a separate full backup before reinstalling.

## Evidence boundary

The Windows verification covers the Swift payroll, migration and reporting packages, the Xcode project structure, and source parsing. A real Apple SDK build, simulator interaction, Core Data runtime tests, physical-device offline use and signed upgrade remain Mac/device checks until completed. Record actual results in the device check. The application privacy manifest declares local access to recovery-file metadata to list and order snapshots. [Apple’s required-reason API definitions](https://developer.apple.com/documentation/bundleresources/app-privacy-configuration/nsprivacyaccessedapitypes/nsprivacyaccessedapitypereasons)
