package com.sukhnafoods.print;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** After the screen restarts: start printing in the background again (the bridge starts itself the same way).
 *  1.2.0: also right after this app is updated, so a job under way carries on without anyone opening the app. */
public class BootReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        String a = i.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(a) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(a)) PrintService.start(c);
    }
}
