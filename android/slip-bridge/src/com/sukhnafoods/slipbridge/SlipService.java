package com.sukhnafoods.slipbridge;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.BindException;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;

/** Two doors for print jobs. Each job goes to the label printer or the slip printer by its data (see Usb.kind).
 *  9101: always open.
 *  9100: the main door the office print programs use. Opened ONLY when the switch is on, because the older
 *        "USB Print Bridge" app owns that port while it is installed and enabled. */
public class SlipService extends Service {
    static final int SIDE_PORT = 9101, MAIN_PORT = 9100;
    static final String PREFS = "bridge", KEY_MAIN = "main9100";
    private static final int MAX_CHUNK = 4 << 20;
    private static volatile String sideState = "starting", mainState = "off";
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

    static String doors() {
        return "Door " + SIDE_PORT + ": " + sideState + "\nDoor " + MAIN_PORT + " (main): " + mainState + "\n";
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public void onCreate() {
        super.onCreate();
        startForeground(1, notification());
        running = true;
        new Thread(new Door(SIDE_PORT, true), "bridge-door-" + SIDE_PORT).start();
        new Thread(new Door(MAIN_PORT, false), "bridge-door-" + MAIN_PORT).start();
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
        if (port == SIDE_PORT) sideState = s; else mainState = s;
    }

    private void pause(long ms) {
        try { Thread.sleep(ms); } catch (InterruptedException ignored) { }
    }

    private final class Door implements Runnable {
        final int port;
        final boolean always;

        Door(int port, boolean always) { this.port = port; this.always = always; }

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
                        new Thread(new Runnable() { public void run() { handle(client); } }, "bridge-job").start();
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
    private void handle(Socket client) {
        ByteArrayOutputStream job = new ByteArrayOutputStream();
        int kind = -1;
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
        if (job.size() > 0) {
            byte[] part = job.toByteArray();
            Usb.send(this, kind < 0 ? Usb.kind(part) : kind, part);
        }
    }
}
