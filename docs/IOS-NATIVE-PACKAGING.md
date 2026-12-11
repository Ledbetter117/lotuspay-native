# Package LotusPay for a local iPhone

The standalone iPhone edition uses SwiftUI, local Swift packages and a protected Core Data store. In the native repository, run `python scripts/package_iphone_kit.py LotusPay-Windows-iPhone.zip` to package the current committed revision. To reproduce an earlier build kit, add `--revision` followed by the commit recorded with that kit. The script prints its SHA-256. Extract the ZIP and open **Start-LotusPay.cmd**.

Windows starts the hosted build and the registered phone installs over the air. A personal Apple account can instead sign the device IPA using AltStore Classic on Windows. Existing Xcode users also have a local build script. [Windows install and patch guide](WINDOWS-IPHONE.md) · [Device acceptance](../ios/DEVICE-CHECK.md)

## Existing browser data

In the existing browser app, open Profile, export a JSON backup and save it in Files. In the installed native app, use Profile → Import backup from Files. Review the records before confirming replacement. Retain the original export until the native records and actual paycheck amounts have been verified.

The historical `lotuspay-v1.0.0-iphone-pwa.zip` contains the browser edition. Use the separate native Windows kit for iPhone.
