# Package LotusPay for a local iPhone

The standalone iPhone edition uses SwiftUI, local Swift packages and a protected Core Data store. The transfer kit is `LotusPay-iPhone-source.zip`. The source kit and its checksum come together. ZIP contents start at `ios/`.

On a Mac with Xcode, extract the kit and run `bash verify-mac.sh` from `ios/`. After assigning the signing team and bundle ID, use `install-local.sh` to produce a signed IPA for the registered phone. The installation guide explains how to test first use with the phone disconnected and when Apple profile verification applies. [Native build and installation](../ios/README.md) · [Physical iPhone checks](../ios/DEVICE-CHECK.md)

## Existing browser data

In the existing browser app, open Profile, export a JSON backup and save it in Files. In the installed native app, use Profile → Import backup from Files. Review the records before confirming replacement. Retain the original export until the native records and actual paycheck amounts have been verified.

The historical `lotuspay-v1.0.0-iphone-pwa.zip` contains the browser edition. If this page came with that archive, obtain the separate native source kit for Xcode.
