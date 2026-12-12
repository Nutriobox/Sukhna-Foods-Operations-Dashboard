Sukhna Slip Bridge (Android app for the Landi screen)

What it does: listens on port 9101 and passes each print job to the SLIP printer (receipt printer,
TVS RP 3230) plugged into the screen's USB. It never uses the TSC label printer: stickers keep going
through the "USB Print Bridge" app on port 9100. Nothing here talks to PACT or the dashboard.

Build     : powershell -ExecutionPolicy Bypass -File build.ps1     -> build\SukhnaSlipBridge.apk
Install   : adb install -r build\SukhnaSlipBridge.apk, open the app once, tap OK on the USB box
Remove    : adb uninstall com.sukhnafoods.slipbridge
Log       : adb logcat -s SLIPBRIDGE

After the slip printer is unplugged and plugged in again (or the screen restarts), Android asks once
more to allow the printer: open the app and tap OK.
