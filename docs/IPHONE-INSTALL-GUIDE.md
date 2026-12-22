# Install LotusPay on Your iPhone (15 Seconds, No App Store)

LotusPay runs locally on your iPhone with no account, no login, no ads, and no cloud server. Once saved to your Home Screen from Safari, it opens full-screen like a regular app and works offline anywhere in the hospital, including basement units and Airplane Mode.

*(Want to compile and sign the optional standalone SwiftUI `.ipa` from Windows instead? See the [Windows-to-iPhone build guide](WINDOWS-IPHONE.md).)*

---

## 1. Save LotusPay to Your Home Screen

<div align="center">
  <a href="https://ledbetter117.github.io/lotuspay-native/?install=1">
    <img src="../assets/install-qr.png" alt="Scan with iPhone Camera to open LotusPay in Safari" width="210" height="210" />
  </a>
</div>

> **Tip:** Open the link in **Safari** on your iPhone. Apple only lets Safari add full-screen offline apps to the iPhone Home Screen (in-app browsers inside Instagram, Messages previews, or Chrome cannot create standalone offline Home Screen apps).

1. Scan the QR code above with your **iPhone Camera**, or tap **[Open LotusPay (`ledbetter117.github.io/lotuspay-native`)](https://ledbetter117.github.io/lotuspay-native/?install=1)** in **Safari**.
2. Tap the **Share** button in Safari's bar (the square with an arrow pointing up).
3. Scroll down and tap **Add to Home Screen**.
4. Tap **Add** in the top-right corner.

Tap the pink **LotusPay** blossom icon on your Home Screen anytime to log shifts or check a pay stub.

---

## 2. Share With Another Nurse on Shift

You do not need to send coworkers hunting for a GitHub page:

1. Tap **Share** (the QR code button) in the top bar of LotusPay, or open **Profile** at the top.
2. Have your coworker point their **iPhone Camera** at the QR code on your screen, or tap **Send Link (AirDrop / Text)**.

The QR code is generated offline on your phone and shares only the blank LotusPay link, never your shifts, hospitals, or hourly rates.

---

## 3. Local Privacy & Monthly 2-Tap Backup

- **Stays on your iPhone:** Every job, hourly rate, shift note, and paycheck comparison lives inside your phone's local storage (IndexedDB).
- **Works in Airplane Mode:** After the first load, LotusPay never needs a signal or talks to a server.
- **2-tap backup habit:** Because there is no cloud account, wiping Safari website data or losing your phone would clear unsaved records unless you keep a backup file.
  1. Open **Profile** and scroll to **On-Device Privacy & Backups**.
  2. Tap **Export JSON Backup** and choose **Save to Files** (for example, *On My iPhone* or your own iCloud Drive).
  3. On a new phone, tap **Restore JSON Backup** and pick that file.

---

## 4. Pick Your Theme (Including Night-Shift Dark Mode)

- Open **Profile** -> **Lotus Look & Theme** to switch between **Lotus Dawn**, **Lavender Lotus**, **Jade Pond**, and **Moonlit Lotus** (dark mode).
- Tap the **Moon / Sun** button in the top-right header anytime to flip between your light theme and **Moonlit Lotus** on night shift.

---

## 5. Reporting a Bug Without Sharing Pay Numbers

If a pay rule looks off or something feels confusing on your screen:

1. Open **Profile** and scroll to **Need help or spotted a bug?**.
2. Tap **Copy Support Diagnostics (No Pay Data)** (or tap **Preview what is shared** first to read every line).
3. Paste that short summary into a text or [GitHub issue](https://github.com/Ledbetter117/lotuspay-native/issues). It includes only app version, theme, screen size, and shift/job counts, never employer names, hourly rates, notes, or dollar amounts.
