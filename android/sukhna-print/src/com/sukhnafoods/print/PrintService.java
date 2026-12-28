package com.sukhnafoods.print;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.ArrayList;
import java.util.List;

/** Runs in the background (also after a restart): every 60 s tells the dashboard which printers are on this
 *  screen's USB; fetches ONLY this device's print jobs and hands each one to Sukhna Print Bridge on this same
 *  screen, which sends it to the TSC (stickers) or TVS (slips). Reports printed / failed. Never posts anything in PACT.
 *
 *  1.1.0 (owner 2026-12-24, several identical TSC printers on one screen): with Sukhna Print Bridge 4.0 on the
 *  screen, each label printer is reported with its own serial number, and a job that names a printer goes to that
 *  printer only (bridge door 9104). With several label printers and no printer named, nothing is printed: a
 *  sticker is never sent to a printer that was not chosen. One label printer, or an older bridge: as before.
 *
 *  1.2.0 (owner 2026-12-28): the jobs are worked by Runner, which keeps its own record on the disk (Journal), so a
 *  job carries on after the app is refreshed, closed, killed or the screen restarts, and is never printed twice.
 *  ONE worker per app process (static), whatever Android does with this service. While a job is open the CPU is
 *  kept awake (the screen may go off). If the app is swiped away, the service is started again 2 s later.
 *
 *  1.3.0 (owner 2026-12-28): the app updates itself from the dashboard site (Updater), between jobs only. */
public class PrintService extends Service {
    static final String TAG = "SUKHNAPRINT";
    static final int TSC = 0x1203, TVS = 0x2AAF;
    static volatile String last = "Starting";
    private static Thread worker;
    private static volatile Runner runner;
    private static final Object WAKE = new Object();

    static void start(Context c) {
        Intent i = new Intent(c, PrintService.class);
        if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i); else c.startService(i);
    }

    /** What the screen shows: the job under way, or null. */
    static Runner.View view() { Runner r = runner; return r == null ? null : r.view(); }

    /** The operator's answer from the screen; the worker applies it at once. */
    static void answer(long id, String what) {
        Runner r = runner;
        if (r == null) return;
        r.answer(id, what);
        synchronized (WAKE) { WAKE.notifyAll(); }
    }

    @Override public IBinder onBind(Intent i) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            nm.createNotificationChannel(new NotificationChannel("print", "Sukhna Print", NotificationManager.IMPORTANCE_LOW));
            startForeground(1, note("Prints this screen's stickers"));
        }
        synchronized (PrintService.class) {
            if (worker == null || !worker.isAlive()) {
                final Context app = getApplicationContext();
                worker = new Thread(new Runnable() { public void run() { loop(app); } }, "sukhna-print");
                worker.start();
            }
        }
        return START_STICKY;
    }

    @SuppressWarnings("deprecation")
    static Notification note(Context c, String text) {
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(c, "print") : new Notification.Builder(c);
        int fl = Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0;      // a tap opens the app
        PendingIntent open = PendingIntent.getActivity(c, 2, new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), fl);
        return b.setContentTitle("Sukhna Print").setContentText(text).setSmallIcon(android.R.drawable.ic_menu_upload)
                .setContentIntent(open).setOngoing(true).build();
    }
    private Notification note(String text) { return note(this, text); }

    /** Swiped away from the recent apps: start again in 2 s (the record on the disk says where it was). */
    @Override public void onTaskRemoved(Intent rootIntent) {
        try {
            Intent i = new Intent(getApplicationContext(), PrintService.class);
            int fl = Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0;
            PendingIntent pi = Build.VERSION.SDK_INT >= 26 ? PendingIntent.getForegroundService(this, 1, i, fl)
                    : PendingIntent.getService(this, 1, i, fl);
            ((AlarmManager) getSystemService(ALARM_SERVICE)).set(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + 2000, pi);
        } catch (Exception e) { say("restart not planned: " + e.getMessage()); }
        super.onTaskRemoved(rootIntent);
    }

    static void say(String s) { last = s; Log.i(TAG, s); }

    /** Bridge 4.0's own list of this screen's label printers ({serial, model, usb, allowed}), null = older bridge. */
    static JSONArray labelPrinters() {
        try {
            Socket s = new Socket();
            s.connect(new InetSocketAddress("127.0.0.1", Rules.CTL_PORT), 1500);
            s.setSoTimeout(15000);
            OutputStream o = s.getOutputStream();
            o.write((Rules.LIST + "\n").getBytes("US-ASCII"));
            o.flush();
            s.shutdownOutput();
            String line = new String(Api.read(s.getInputStream()), "US-ASCII").trim();
            s.close();
            JSONObject r = new JSONObject(line);
            return r.optBoolean("ok") ? r.optJSONArray("printers") : null;
        } catch (Exception e) {
            return null;
        }
    }

    /** Printers on this screen's USB + whether the bridge answers. */
    static JSONArray printers(Context c) {
        JSONArray a = new JSONArray();
        try {
            UsbManager m = (UsbManager) c.getSystemService(Context.USB_SERVICE);
            JSONArray labels = labelPrinters();
            for (int i = 0; labels != null && i < labels.length(); i++) {
                JSONObject p = labels.getJSONObject(i);
                a.put(new JSONObject().put("name", Rules.name(p.optString("model"))).put("connected", true).put("maker", "TSC")
                        .put("detail", Rules.detail(p.optString("usb"), p.optString("serial"), p.optBoolean("allowed", true))));
            }
            for (UsbDevice d : m.getDeviceList().values()) {
                int v = d.getVendorId();
                if (v != TSC && v != TVS) continue;
                if (v == TSC && labels != null && labels.length() > 0) continue;   // listed above, with their serials
                String name = (v == TSC ? "TSC " : "TVS ") + (d.getProductName() != null ? d.getProductName() : "printer");
                a.put(new JSONObject().put("name", name).put("connected", true).put("maker", v == TSC ? "TSC" : "TVS")
                        .put("detail", "USB " + String.format("%04x:%04x", v, d.getProductId())));
            }
            int door = bridgeDoor();
            boolean bridge = door > 0;
            a.put(new JSONObject().put("name", "Sukhna Print Bridge").put("connected", bridge).put("maker", "")
                    .put("detail", bridge ? "running on this screen (127.0.0.1:" + door + ")" : "NOT running: open the Sukhna Print Bridge app once"));
        } catch (Exception e) {
            say("printers not read: " + e.getMessage());
        }
        return a;
    }

    /** The bridge door that answers on this screen (Rules.DOORS, in order), or 0 when none does. */
    static int bridgeDoor() {
        for (int port : Rules.DOORS) {
            try { Socket s = new Socket(); s.connect(new InetSocketAddress("127.0.0.1", port), 2000); s.close(); return port; }
            catch (Exception e) { /* the next door */ }
        }
        return 0;
    }

    /** This screen's USB, for Bridge. */
    static final class ScreenUsb implements Bridge.Usb {
        final Context c;
        ScreenUsb(Context c) { this.c = c; }
        public boolean hasMaker(int vendor) {
            UsbManager m = (UsbManager) c.getSystemService(Context.USB_SERVICE);
            for (UsbDevice d : m.getDeviceList().values()) if (d.getVendorId() == vendor) return true;
            return false;
        }
        public int labelCount() {
            int n = 0;
            UsbManager m = (UsbManager) c.getSystemService(Context.USB_SERVICE);
            for (UsbDevice d : m.getDeviceList().values()) if (d.getVendorId() == TSC) n++;
            return n;
        }
    }

    /** The dashboard, for Runner: this device's jobs, their files, and the result of each. */
    static final class Dashboard implements Runner.Server {
        final Context c;
        Dashboard(Context c) { this.c = c; }
        public List<Runner.Incoming> fetch() throws Exception {
            JSONObject d = Api.call(c, "GET", "?jobs=1", null);
            if (!d.optBoolean("ok")) throw new Exception(d.optString("error", "no answer"));
            JSONArray jobs = Api.emptyIfNull(d.optJSONArray("jobs"));
            List<Runner.Incoming> out = new ArrayList<Runner.Incoming>();
            for (int i = 0; i < jobs.length(); i++) {
                JSONObject j = jobs.getJSONObject(i);
                Runner.Incoming in = new Runner.Incoming();
                in.id = j.getLong("id");
                in.ref = j.isNull("ref") ? "" : j.optString("ref", "");
                in.kind = j.optString("kind", "");
                in.size = j.optString("size", "big");
                in.printer = j.optString("printer", "");
                in.url = j.optString("url", "");
                out.add(in);
            }
            return out;
        }
        public byte[] download(String url) throws Exception { return Api.download(url); }
        public boolean report(long id, boolean ok, String why) throws Exception {
            JSONObject r = Api.call(c, "POST", null, new JSONObject().put("action", "result").put("id", id)
                    .put("ok", ok).put("error", ok || why == null ? JSONObject.NULL : why));
            return r.optBoolean("ok");
        }
    }

    static void loop(Context c) {
        long beat = 0;
        String shown = "";
        PowerManager.WakeLock wl = null;
        try {
            wl = ((PowerManager) c.getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "sukhnaprint:job");
            wl.setReferenceCounted(false);
        } catch (Exception ignored) { }
        Runner r = null;
        while (true) {
            long wait = 5000;
            try {
                if (r == null) {
                    r = new Runner(new Journal(new java.io.File(c.getFilesDir(), "jobs")), new Dashboard(c), new Bridge(new ScreenUsb(c)),
                            new Runner.Clock() { public long now() { return System.currentTimeMillis(); } });
                    runner = r;
                }
                if (!Api.paired(c)) { say("Not paired yet"); sleep(5000); continue; }
                if (System.currentTimeMillis() - beat > 60000) {
                    beat = System.currentTimeMillis();
                    try {                                   // the dashboard not answering never stops printing
                        JSONObject h = Api.call(c, "POST", null, new JSONObject().put("action", "heartbeat")
                                .put("printers", printers(c)).put("app_version", Api.VERSION));
                        if ("not_paired".equals(h.optString("error"))) {
                            Api.prefs(c).edit().remove("token").apply();
                            say("This screen was removed on the dashboard: pair it again");
                            continue;
                        }
                        say(h.optBoolean("ok") ? "Online as " + Api.name(c) : "Server not reached");
                    } catch (Exception e) { say("Server not reached: " + e.getMessage()); }
                }
                // 1.3.0: the app's own update, only when no job is open and the screen is quiet (Updater)
                if (r.view() == null && Updater.pass(c, false, MainActivity.lastTouch)) { sleep(60000); continue; }
                wait = r.step();
                Runner.View v = r.view();
                if (wl != null) {
                    if (v != null) { if (!wl.isHeld()) wl.acquire(30 * 60 * 1000L); }
                    else if (wl.isHeld()) wl.release();
                }
                String text = v == null ? "Prints this screen's stickers"
                        : v.ref + ": " + (v.total > 0 ? v.done + " of " + v.total + " printed" : v.state);
                if (!text.equals(shown)) {
                    shown = text;
                    say(text + (v != null && v.note.length() > 0 ? " - " + v.note : ""));
                    try { ((NotificationManager) c.getSystemService(NOTIFICATION_SERVICE)).notify(1, note(c, text)); } catch (Exception ignored) { }
                }
            } catch (Throwable e) {
                say("error: " + e.getMessage());
                wait = 10000;
            }
            if (wait > 0) sleep(Math.min(wait, 5000));
        }
    }

    private static void sleep(long ms) {
        synchronized (WAKE) { try { WAKE.wait(ms); } catch (InterruptedException ignored) { } }
    }
}
