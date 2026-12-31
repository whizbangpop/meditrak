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
2. Build the APK (below) and install it: `adb install app-release.apk`, or copy it to the scanner and open it.
3. In Meditrak: **Profile → API keys**, name it, choose **Scanner app**, **Create key**.
4. Open the app and scan the QR code.

The app creates its own DataWedge profile ("Meditrak Scanner"), so there's nothing to set up there.

Scan the barcode printed on the **medicine box**. The barcode on a prescription form is different every
time, so it can't be recognised again.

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
