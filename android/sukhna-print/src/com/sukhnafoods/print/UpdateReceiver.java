package com.sukhnafoods.print;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;

/** 1.3.0: Android's answer to the app's own update. Success never arrives here (the app is restarted by then).
 *  "Needs a tap" is kept for the screen to show; anything else is a failure, counted so it is not tried in a loop. */
public class UpdateReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        int st = i.getIntExtra(PackageInstaller.EXTRA_STATUS, -999);
        String msg = i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
        if (st == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Updater.confirm = (Intent) i.getParcelableExtra(Intent.EXTRA_INTENT);
            PrintService.say("App update is ready: it needs one tap on this screen");
        } else if (st == PackageInstaller.STATUS_SUCCESS) {
            PrintService.say("App updated");
        } else {
            Updater.failed(c, "Android did not install it (" + st + (msg == null ? "" : " " + msg) + ")");
        }
    }
}
