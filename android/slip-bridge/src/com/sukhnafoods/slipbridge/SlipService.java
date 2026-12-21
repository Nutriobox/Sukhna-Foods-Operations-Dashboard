package com.sukhnafoods.slipbridge;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.BindException;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;

import java.util.HashSet;
import java.util.Set;

/** Doors for print jobs.
 *  9100 / 9101: each job goes to the label printer or the slip printer by its data (see Usb.kind), as before.
 *  9100 is opened ONLY when the switch is on (the older "USB Print Bridge" app may own it).
 *  9102: label printer (TSC) ONLY, 9103: slip printer (TVS) ONLY (2026-12-21): for Windows printers on the PACT robot
 *        box over Tailscale, whose driver output is passed on byte for byte and never guessed. A job on these doors is
 *        refused at once (connection reset) when the printer is not on USB / not allowed, so Windows shows an error
 *        and retries instead of losing it.
 *  Every door accepts only this screen, the local network and the Tailscale addresses in the allow list (Gate). */
public class SlipService extends Service {
    static final int SIDE_PORT = 9101, MAIN_PORT = 9100, LABEL_PORT = 9102, SLIP_PORT = 9103;
    static final String PREFS = "bridge", KEY_MAIN = "main9100", KEY_ALLOW = "tsallow";
    static final String DEFAULT_ALLOW = "100.91.209.73";   // PACT FG robot box (sukhna-dev-1-ls) on Tailscale
    private static final int MAX_CHUNK = 4 << 20;
    private static volatile String sideState = "starting", mainState = "off", labelState = "starting", slipState = "starting";
    private volatile boolean running;

    static void start(Context c) {
        Intent i = new Intent(c, SlipService.class);
        if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i);
        else c.startService(i);
    }

    static boolean mainOn(Context c) {
        return c.getSharedPreferences(PREFS, MODE_PRIVATE).getBoolean(KEY_MAIN, false);
    }

    static void setMain(Context c, boolean on) {
        c.getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean(KEY_MAIN, on).apply();
        Log.i(Usb.TAG, "Main door 9100 switched " + (on ? "ON" : "OFF"));
    }

    static Set<String> allowList(Context c) {
        String v = c.getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_ALLOW, DEFAULT_ALLOW);
        Set<String> out = new HashSet<String>();
        for (String x : v.split(",")) if (x.trim().length() > 0) out.add(x.trim());
        return out;
    }

    static void setAllow(Context c, String csv) {
        c.getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(KEY_ALLOW, csv).apply();
        Log.i(Usb.TAG, "Tailscale allow list: " + csv);
    }

    static String doors() {
        return "Door " + SIDE_PORT + ": " + sideState + "\nDoor " + MAIN_PORT + " (main): " + mainState
                + "\nDoor " + LABEL_PORT + " (label printer only): " + labelState
                + "\nDoor " + SLIP_PORT + " (slip printer only): " + slipState + "\n";
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public void onCreate() {
        super.onCreate();
        startForeground(1, notification());
        running = true;
        new Thread(new Door(SIDE_PORT, true, -1), "bridge-door-" + SIDE_PORT).start();
        new Thread(new Door(MAIN_PORT, false, -1), "bridge-door-" + MAIN_PORT).start();
        new Thread(new Door(LABEL_PORT, true, Usb.LABEL), "bridge-door-" + LABEL_PORT).start();
        new Thread(new Door(SLIP_PORT, true, Usb.SLIP), "bridge-door-" + SLIP_PORT).start();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) { return START_STICKY; }

    @Override public void onDestroy() {
        running = false;
        super.onDestroy();
    }

    private Notification notification() {
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            nm.createNotificationChannel(new NotificationChannel("slip", "Print bridge", NotificationManager.IMPORTANCE_LOW));
            b = new Notification.Builder(this, "slip");
        } else {
            b = new Notification.Builder(this);
        }
        return b.setContentTitle("Sukhna Print Bridge").setContentText("Stickers and slips to the USB printers")
                .setSmallIcon(android.R.drawable.stat_sys_download_done).setOngoing(true).build();
    }

    private void state(int port, String s) {
        if (port == SIDE_PORT) sideState = s;
        else if (port == MAIN_PORT) mainState = s;
        else if (port == LABEL_PORT) labelState = s;
        else slipState = s;
    }

    private static void reset(Socket c) {
        try { c.setSoLinger(true, 0); } catch (Exception ignored) { }
        try { c.close(); } catch (Exception ignored) { }
    }

    private void pause(long ms) {
        try { Thread.sleep(ms); } catch (InterruptedException ignored) { }
    }

    private final class Door implements Runnable {
        final int port;
        final boolean always;
        final int fixed;   // -1 = printer chosen by the job's data; else Usb.LABEL / Usb.SLIP only

        Door(int port, boolean always, int fixed) { this.port = port; this.always = always; this.fixed = fixed; }

        boolean wanted() { return running && (always || mainOn(SlipService.this)); }

        public void run() {
            boolean told = false;
            while (running) {
                if (!wanted()) { state(port, "off"); told = false; pause(1000); continue; }
                ServerSocket s = null;
                try {
                    s = new ServerSocket();
                    s.setReuseAddress(true);
                    s.bind(new InetSocketAddress(port));
                    s.setSoTimeout(1000);                      // so the loop sees the switch being turned off
                    state(port, "open");
                    Log.i(Usb.TAG, "Listening on port " + port);
                    told = false;
                    while (wanted()) {
                        final Socket client;
                        try { client = s.accept(); } catch (SocketTimeoutException t) { continue; }
                        final String from = String.valueOf(client.getInetAddress()).replace("/", "");
                        if (!Gate.allowed(client.getInetAddress(), allowList(SlipService.this))) {
                            Usb.log("REFUSED job on door " + port + " from " + from + " (not this screen, the local network or the robot box)");
                            reset(client);
                            continue;
                        }
                        if (fixed >= 0) {
                            String why = Usb.notReady(SlipService.this, fixed);
                            if (why != null) {
                                Usb.log("REFUSED job on door " + port + " from " + from + ": " + why + " (sender will retry)");
                                reset(client);
                                continue;
                            }
                        }
                        new Thread(new Runnable() { public void run() { handle(client, fixed, port, from); } }, "bridge-job").start();
                    }
                } catch (BindException e) {
                    state(port, "WAITING: the port is used by another app (USB Print Bridge still on?)");
                    if (!told) { Log.i(Usb.TAG, "Port " + port + " is used by another app: waiting"); told = true; }
                } catch (Exception e) {
                    state(port, "error: " + e);
                    if (running) Log.i(Usb.TAG, "Server error on port " + port + ": " + e);
                } finally {
                    try { if (s != null) s.close(); } catch (Exception ignored) { }
                }
                if (running && wanted()) pause(2000);
            }
        }
    }

    /** One connection = one print job for one printer, picked from its first bytes. Data is passed on when the
     *  sender closes, pauses for 3 s, or 4 MB has arrived. */
    private void handle(Socket client, int fixed, int port, String from) {
        ByteArrayOutputStream job = new ByteArrayOutputStream();
        int kind = fixed;
        long total = 0;
        PowerManager.WakeLock wl = null;
        try {
            wl = ((PowerManager) getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "bridge:job");
            wl.acquire(10 * 60 * 1000L);   // the screen may sleep; the job still prints
        } catch (Exception ignored) { }
        try {
            client.setSoTimeout(3000);
            InputStream in = client.getInputStream();
            byte[] b = new byte[8192];
            while (true) {
                int n;
                try {
                    n = in.read(b);
                } catch (SocketTimeoutException t) {
                    if (job.size() == 0) break;
                    n = 0;
                }
                if (n < 0) break;
                job.write(b, 0, n);
                total += n;
                if (n == 0 || job.size() >= MAX_CHUNK) {
                    byte[] part = job.toByteArray();
                    job.reset();
                    if (kind < 0) kind = Usb.kind(part);
                    Usb.send(this, kind, part);
                }
            }
        } catch (Exception e) {
            Usb.log("Client error: " + e);
        } finally {
            try { client.close(); } catch (Exception ignored) { }
        }
        try {
            if (job.size() > 0) {
                byte[] part = job.toByteArray();
                Usb.send(this, kind < 0 ? Usb.kind(part) : kind, part);
            }
            Usb.log("Job from " + from + " on door " + port + ": " + total + " bytes");
        } finally {
            try { if (wl != null && wl.isHeld()) wl.release(); } catch (Exception ignored) { }
        }
    }
}
