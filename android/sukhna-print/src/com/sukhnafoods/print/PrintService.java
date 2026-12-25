package com.sukhnafoods.print;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbManager;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.ArrayList;
import java.util.List;

/** Runs in the background (also after a restart): every 60 s tells the dashboard which printers are on this
 *  screen's USB; every 5 s fetches ONLY this device's print jobs and hands each one to Sukhna Print Bridge on this
 *  same screen (127.0.0.1:9100), which sends it to the TSC (stickers) or TVS (slips) by the printer's make.
 *  Reports printed / failed. Never posts anything in PACT.
 *
 *  1.1.0 (owner 2026-12-24, several identical TSC printers on one screen): with Sukhna Print Bridge 4.0 on the
 *  screen, each label printer is reported with its own serial number, and a job that names a printer goes to that
 *  printer only (bridge door 9104). With several label printers and no printer named, nothing is printed: a
 *  sticker is never sent to a printer that was not chosen. One label printer, or an older bridge: as before. */
public class PrintService extends Service {
    static final String TAG = "SUKHNAPRINT";
    static final int TSC = 0x1203, TVS = 0x2AAF;
    static volatile String last = "Starting";
    private volatile boolean running;
    private final List<Long> printed = new ArrayList<Long>();

    static void start(Context c) {
        Intent i = new Intent(c, PrintService.class);
        if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i); else c.startService(i);
    }

    @Override public IBinder onBind(Intent i) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            nm.createNotificationChannel(new NotificationChannel("print", "Sukhna Print", NotificationManager.IMPORTANCE_LOW));
            startForeground(1, new Notification.Builder(this, "print").setContentTitle("Sukhna Print")
                    .setContentText("Prints this screen's stickers").setSmallIcon(android.R.drawable.ic_menu_upload).build());
        }
        if (!running) {
            running = true;
            new Thread(new Runnable() { public void run() { loop(); } }, "sukhna-print").start();
        }
        return START_STICKY;
    }

    @Override public void onDestroy() { running = false; super.onDestroy(); }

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

    /** Sends the job to the label printer with this serial only (bridge 4.0); null = sent, else the reason. */
    static String sendTo(String serial, byte[] data) {
        try {
            Socket s = new Socket();
            s.connect(new InetSocketAddress("127.0.0.1", Rules.CTL_PORT), 3000);
            s.setSoTimeout(180000);
            OutputStream o = s.getOutputStream();
            o.write((Rules.TO + serial + "\n").getBytes("US-ASCII"));
            o.write(data);
            o.flush();
            s.shutdownOutput();
            String line = new String(Api.read(s.getInputStream()), "US-ASCII").trim();
            s.close();
            JSONObject r = new JSONObject(line);
            return r.optBoolean("ok") ? null : r.optString("error", "the bridge did not print it");
        } catch (java.net.ConnectException e) {
            return "this screen's Sukhna Print Bridge cannot choose a printer (it needs version 4.0): nothing printed";
        } catch (Exception e) {
            return "the bridge gave no answer for printer " + serial + " (" + e.getMessage() + "): look at the printer before trying again";
        }
    }

    /** Printers on this screen's USB + whether the bridge answers. */
    JSONArray printers() {
        JSONArray a = new JSONArray();
        try {
            UsbManager m = (UsbManager) getSystemService(Context.USB_SERVICE);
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

    /** Opens the first bridge door that answers. Only a door that does not answer at all is passed over, and nothing
     *  has been sent by then, so a job can never print twice. */
    static Socket openBridge() throws java.io.IOException {
        java.io.IOException first = null;
        for (int port : Rules.DOORS) {
            Socket s = new Socket();
            try { s.connect(new InetSocketAddress("127.0.0.1", port), 3000); return s; }
            catch (java.io.IOException e) { if (first == null) first = e; try { s.close(); } catch (Exception ignored) { } }
        }
        throw first;
    }

    boolean hasMaker(int vendor) {
        UsbManager m = (UsbManager) getSystemService(Context.USB_SERVICE);
        for (UsbDevice d : m.getDeviceList().values()) if (d.getVendorId() == vendor) return true;
        return false;
    }

    int labelCount() {
        int n = 0;
        UsbManager m = (UsbManager) getSystemService(Context.USB_SERVICE);
        for (UsbDevice d : m.getDeviceList().values()) if (d.getVendorId() == TSC) n++;
        return n;
    }

    /** Sends the job's bytes to the bridge on this screen; null = sent, else the reason.
     *  printer = the serial of the label printer the job is for ("" = not said). */
    String send(String size, byte[] data, String printer) {
        int want = "slip".equals(size) ? TVS : TSC;
        String route = Rules.route(want == TSC && !Rules.isSlip(data), printer, labelCount());
        if (route != null && route.length() > 0) return route;
        if (route != null) return sendTo(printer, data);
        if (!hasMaker(want)) return "no " + (want == TSC ? "TSC label" : "TVS slip") + " printer is plugged into this screen";
        try {
            Socket s = openBridge();
            OutputStream o = s.getOutputStream();
            o.write(data);
            o.flush();
            s.shutdownOutput();
            Thread.sleep(1500);
            s.close();
            return null;
        } catch (Exception e) {
            return "Sukhna Print Bridge did not take the job (" + e.getMessage() + "): open the bridge app once";
        }
    }

    void loop() {
        long beat = 0;
        while (running) {
            try {
                if (!Api.paired(this)) { say("Not paired yet"); Thread.sleep(5000); continue; }
                if (System.currentTimeMillis() - beat > 60000) {
                    beat = System.currentTimeMillis();
                    JSONObject r = Api.call(this, "POST", null, new JSONObject().put("action", "heartbeat")
                            .put("printers", printers()).put("app_version", Api.VERSION));
                    if ("not_paired".equals(r.optString("error"))) {
                        Api.prefs(this).edit().remove("token").apply();
                        say("This screen was removed on the dashboard: pair it again");
                        continue;
                    }
                    say(r.optBoolean("ok") ? "Online as " + Api.name(this) : "Server not reached");
                }
                JSONObject d = Api.call(this, "GET", "?jobs=1", null);
                JSONArray jobs = Api.emptyIfNull(d.optJSONArray("jobs"));
                for (int i = 0; i < jobs.length(); i++) {
                    JSONObject j = jobs.getJSONObject(i);
                    long id = j.getLong("id");
                    String err = null;
                    if (!printed.contains(id)) {
                        try { err = send(j.optString("size", "big"), Api.download(j.getString("url")), j.optString("printer", "")); }
                        catch (Exception e) { err = e.getMessage(); }
                    }
                    if (err == null) { printed.add(id); if (printed.size() > 500) printed.remove(0); }
                    say(j.optString("ref", "job " + id) + ": " + (err == null ? "printed" : "NOT printed: " + err));
                    Api.call(this, "POST", null, new JSONObject().put("action", "result").put("id", id)
                            .put("ok", err == null).put("error", err == null ? JSONObject.NULL : err));
                }
                Thread.sleep(5000);
            } catch (Exception e) {
                say("error: " + e.getMessage());
                try { Thread.sleep(10000); } catch (InterruptedException ignored) { }
            }
        }
    }
}
