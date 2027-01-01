# Meditrak Scanner

An Android app for Zebra scanners (Android 7 or later, with DataWedge) that works with your Meditrak server.

- **Receive**: scan a box. A known barcode fills in the medicine and pack size, then asks for expiry
  and LOT (read from the code when it's a GS1 DataMatrix). A new barcode asks which medicine it is,
  or adds a new one to Meditrak.
- **Refill tray**: scan a box, choose the days and how many go in AM and PM. Amounts start from the
  schedule in Meditrak.
- **Tray**: what's in each compartment, and what was recorded. Tap a dose to mark it taken or not
  taken, or to take it out of the tray.

The app needs to reach Meditrak to save; it has no offline mode. The tray is recorded by the server,
so that carries on with the scanner switched off.

## Install

1. Update the Meditrak server to a version that includes `/api/v1/scanner`.
2. Install the app with Obtainium (below) so it keeps itself up to date, or copy an APK from the
   repository's Releases page to the scanner and open it.
3. In Meditrak: **Profile → API keys**, name it, choose **Scanner app**, **Create key**.
4. Open the app and scan the QR code.

The app creates its own DataWedge profile ("Meditrak Scanner"), so there's nothing to set up there.

Scan the barcode printed on the **medicine box**. The barcode on a prescription form is different every
time, so it can't be recognised again.

## Automatic updates

`.github/workflows/scanner-app.yml` tests the app, and when a new version reaches `main` it signs the
APK and publishes it under Releases. [Obtainium](https://github.com/ImranR98/Obtainium) on the scanner
installs it from there.

**Once, for the repository**

1. Run `./make-signing-key.sh` on your own computer or server. It creates the permanent signing key
   and explains how to add it to GitHub as two secrets. Keep a backup.
2. On GitHub, open **Actions → Scanner app → Run workflow** to publish the first release.

**Once, on each scanner**

1. Uninstall any copy signed with another key (you'll pair again with a new QR code).
2. Install Obtainium from its GitHub Releases page.
3. In Obtainium, add `https://github.com/whizbangpop/meditrak`. Set *Filter release titles by regular
   expression* to `^Meditrak Scanner`.
4. Install Meditrak Scanner from Obtainium, and turn on background updates in its settings. Android 12
   and later can update without asking; older versions ask each time.

**To release a version**, raise `versionCode` and `versionName` in `app/build.gradle.kts` and merge to
`main`. Without a new version number nothing is published.

## Build

Needs JDK 17+ and the Android SDK (platform 35).

```bash
./gradlew :app:assembleRelease      # app/build/outputs/apk/release/app-release.apk
./gradlew :app:testDebugUnitTest    # also needs Node, and npm install in the repo root
```

Android only installs an update signed with the same key. Builds use your computer's debug key unless
`keystore.properties` (not committed) names your own:

```
storeFile=release.jks
storePassword=...
keyAlias=...
keyPassword=...
```
