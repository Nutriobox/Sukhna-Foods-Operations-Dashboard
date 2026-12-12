package com.sukhnafoods.slipbridge;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;

/** Listens on port 9101 and passes each print job to the slip printer on USB. */
public class SlipService extends Service {
    static final int PORT = 9101;
    private static final int MAX_JOB = 4 << 20;
    private volatile boolean running;
    private volatile ServerSocket server;

    static void start(Context c) {
        Intent i = new Intent(c, SlipService.class);
        if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i);
        else c.startService(i);
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public void onCreate() {
        super.onCreate();
        startForeground(1, notification());
        running = true;
        new Thread(new Runnable() { public void run() { serve(); } }, "slip-bridge-server").start();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) { return START_STICKY; }

    @Override public void onDestroy() {
        running = false;
        try { if (server != null) server.close(); } catch (Exception ignored) { }
        super.onDestroy();
    }

    private Notification notification() {
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            nm.createNotificationChannel(new NotificationChannel("slip", "Slip bridge", NotificationManager.IMPORTANCE_LOW));
            b = new Notification.Builder(this, "slip");
        } else {
            b = new Notification.Builder(this);
        }
        return b.setContentTitle("Sukhna Slip Bridge").setContentText("Slip printer door: port " + PORT)
                .setSmallIcon(android.R.drawable.stat_sys_download_done).setOngoing(true).build();
    }

    private void serve() {
        while (running) {
            try {
                ServerSocket s = new ServerSocket();
                s.setReuseAddress(true);
                s.bind(new InetSocketAddress(PORT));
                server = s;
                Usb.log("Listening on port " + PORT);
                while (running) {
                    final Socket client = s.accept();
                    new Thread(new Runnable() { public void run() { handle(client); } }, "slip-job").start();
                }
            } catch (Exception e) {
                if (running) Usb.log("Server error: " + e);
            } finally {
                try { if (server != null) server.close(); } catch (Exception ignored) { }
            }
            if (running) {
                try { Thread.sleep(2000); } catch (InterruptedException e) { return; }
            }
        }
    }

    /** One connection = one print job: read it all (until the sender closes or pauses 1.5 s), then print. */
    private void handle(Socket client) {
        ByteArrayOutputStream job = new ByteArrayOutputStream();
        try {
            client.setSoTimeout(1500);
            InputStream in = client.getInputStream();
            byte[] b = new byte[8192];
            while (job.size() < MAX_JOB) {
                int n;
                try { n = in.read(b); } catch (SocketTimeoutException t) { break; }
                if (n < 0) break;
                job.write(b, 0, n);
            }
        } catch (Exception e) {
            Usb.log("Client error: " + e);
        } finally {
            try { client.close(); } catch (Exception ignored) { }
        }
        if (job.size() > 0) Usb.send(this, job.toByteArray());
    }
}
