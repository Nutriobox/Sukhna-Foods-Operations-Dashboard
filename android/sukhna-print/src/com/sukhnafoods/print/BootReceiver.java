package com.sukhnafoods.print;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** After the screen restarts: start printing in the background again (the bridge starts itself the same way). */
public class BootReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        if (Intent.ACTION_BOOT_COMPLETED.equals(i.getAction())) PrintService.start(c);
    }
}
