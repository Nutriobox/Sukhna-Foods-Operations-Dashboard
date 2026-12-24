Sukhna Print Bridge (Android app for the Landi screen; package com.sukhnafoods.slipbridge)

What it does: takes print jobs from the network and passes each one to the right printer on the screen's
USB, chosen by the printer's make (never by the order Android lists them):
  label data (TSPL)   -> TSC label printer (stickers)
  slip data (ESC/POS) -> receipt printer (TVS RP 3230)
A job is never sent to the other kind of printer. Nothing here talks to PACT or the dashboard.

Doors
  9101  always open (side door, for tests).
  9100  the main door the office print programs use. OFF by default: the older "USB Print Bridge" app
        (com.allsure.usbprintbridge) owns that port while it is installed and enabled. Turn it on only
        after that app is switched off (tick box in the app, or the adb line below).

  9104  4.0: control door for a screen with several label printers. "SUKHNA LIST" gives each label printer's own
        serial number; "SUKHNA TO <serial>" + a label job prints on that printer only (never on another one).

Build     : powershell -ExecutionPolicy Bypass -File build.ps1     -> build\SukhnaSlipBridge.apk
Install   : adb install -r build\SukhnaSlipBridge.apk, then open the app once
Remove    : adb uninstall com.sukhnafoods.slipbridge
Log       : adb logcat -s SLIPBRIDGE

Take over the main door (only with the owner's OK):
  adb shell pm disable-user --user 0 com.allsure.usbprintbridge
  adb shell am start -n com.sukhnafoods.slipbridge/.MainActivity --ez main9100 true
Go back to the old bridge:
  adb shell am start -n com.sukhnafoods.slipbridge/.MainActivity --ez main9100 false
  adb shell pm enable com.allsure.usbprintbridge       (then open "USB Print Bridge" once)

If Android asks to allow a USB printer, tap OK (open the app to see the box).
