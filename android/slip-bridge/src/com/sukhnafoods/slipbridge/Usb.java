package com.sukhnafoods.slipbridge;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.hardware.usb.UsbConstants;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbEndpoint;
import android.hardware.usb.UsbInterface;
import android.hardware.usb.UsbManager;
import android.os.Build;
import android.util.Log;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/** Sends a print job to the right printer on this screen's USB, chosen by the printer's MAKE, never by order:
 *  label data (TSPL)   -> the TSC label printer (stickers)
 *  slip data (ESC/POS) -> the receipt printer (TVS RP 3230)
 *  A job is never sent to the other kind of printer: when its printer is missing the job fails. */
final class Usb {
    static final String TAG = "SLIPBRIDGE";
    static final String ACTION_PERMISSION = "com.sukhnafoods.slipbridge.USB_PERMISSION";
    static final int TSC = 0x1203;   // label printer maker
    static final int TVS = 0x2AAF;   // TVS-E (RP 3230), preferred slip printer
    static final int LABEL = 0, SLIP = 1;
    static final String[] NAME = {"label printer", "slip printer"};
    private static final Object[] LOCK = {new Object(), new Object()};   // one job at a time per printer
    private static final long[] asked = {0, 0};
    static volatile String last = "No job yet";
    private static final java.util.LinkedList<String> recent = new java.util.LinkedList<String>();

    private Usb() {}

    static void log(String s) {
        last = new SimpleDateFormat("HH:mm:ss", Locale.US).format(new Date()) + "  " + s;
        synchronized (recent) {
            recent.addFirst(last);
            while (recent.size() > 12) recent.removeLast();
        }
        Log.i(TAG, s);
    }

    /** Null when the printer for this kind of job is on USB and this app may use it, else the reason. */
    static String notReady(Context c, int kind) {
        UsbManager m = (UsbManager) c.getSystemService(Context.USB_SERVICE);
        Object[] p = find(m, kind);
        if (p == null) return NAME[kind] + " not found on USB";
        if (!m.hasPermission((UsbDevice) p[0])) { askIfNeeded(c); return "no USB permission for the " + NAME[kind]; }
        return null;
    }

    /** ESC/POS jobs start with a control byte (ESC, GS, FS, DLE); TSPL label jobs start with text such as SIZE or CLS. */
    static int kind(byte[] d) {
        for (byte b : d) {
            if (b == '\r' || b == '\n' || b == ' ' || b == '\t' || b == 0) continue;
            return (b == 0x1b || b == 0x1d || b == 0x1c || b == 0x10) ? SLIP : LABEL;
        }
        return LABEL;
    }

    private static UsbEndpoint bulkOut(UsbInterface f) {
        for (int e = 0; e < f.getEndpointCount(); e++) {
            UsbEndpoint p = f.getEndpoint(e);
            if (p.getType() == UsbConstants.USB_ENDPOINT_XFER_BULK && p.getDirection() == UsbConstants.USB_DIR_OUT) return p;
        }
        return null;
    }

    /** {device, interface, bulk OUT endpoint} of the printer for this kind of job, or null. */
    static Object[] find(UsbManager m, int kind) {
        Object[] other = null;
        for (UsbDevice d : m.getDeviceList().values()) {
            boolean tsc = d.getVendorId() == TSC;
            if ((kind == LABEL) != tsc) continue;
            for (int i = 0; i < d.getInterfaceCount(); i++) {
                UsbInterface f = d.getInterface(i);
                UsbEndpoint out = bulkOut(f);
                if (out == null) continue;
                boolean printer = f.getInterfaceClass() == UsbConstants.USB_CLASS_PRINTER;
                if (kind == SLIP && !printer) continue;
                Object[] hit = {d, f, out};
                if (kind == LABEL ? printer : d.getVendorId() == TVS) return hit;
                if (other == null) other = hit;
            }
        }
        return other;
    }

    /** Shows Android's "allow this app to use the USB printer" box when it is needed (at most once in 10 s per printer). */
    static void askIfNeeded(Context c) {
        UsbManager m = (UsbManager) c.getSystemService(Context.USB_SERVICE);
        for (int kind = LABEL; kind <= SLIP; kind++) {
            Object[] p = find(m, kind);
            if (p == null || m.hasPermission((UsbDevice) p[0])) continue;
            synchronized (asked) {
                long now = System.currentTimeMillis();
                if (now - asked[kind] < 10000) continue;
                asked[kind] = now;
            }
            Intent i = new Intent(ACTION_PERMISSION).setPackage(c.getPackageName());
            int flags = Build.VERSION.SDK_INT >= 31 ? 0x02000000 : 0;   // FLAG_MUTABLE
            m.requestPermission((UsbDevice) p[0], PendingIntent.getBroadcast(c, kind, i, flags));
            Log.i(TAG, "Asked for USB permission: " + NAME[kind]);
        }
    }

    /** Returns "ok" or the reason it was not sent. */
    static String send(Context c, int kind, byte[] data) {
        synchronized (LOCK[kind]) {
            String who = NAME[kind];
            UsbManager m = (UsbManager) c.getSystemService(Context.USB_SERVICE);
            Object[] p = find(m, kind);
            if (p == null) {
                log("FAIL " + who + " not found on USB (" + data.length + " bytes not printed)");
                return who + " not found";
            }
            UsbDevice d = (UsbDevice) p[0];
            if (!m.hasPermission(d)) {
                askIfNeeded(c);
                for (int i = 0; i < 60 && !m.hasPermission(d); i++) {   // up to 30 s for a tap on OK
                    try { Thread.sleep(500); } catch (InterruptedException e) { break; }
                }
                if (!m.hasPermission(d)) {
                    log("FAIL no USB permission for the " + who + " (tap OK on the screen)");
                    return "no USB permission";
                }
            }
            UsbDeviceConnection k = m.openDevice(d);
            if (k == null) {
                log("FAIL could not open the " + who);
                return "could not open printer";
            }
            UsbInterface f = (UsbInterface) p[1];
            UsbEndpoint out = (UsbEndpoint) p[2];
            if (!k.claimInterface(f, true)) {
                k.close();
                log("FAIL could not claim the " + who);
                return "could not claim interface";
            }
            try {
                int off = 0, idle = 0;
                while (off < data.length) {
                    int n = k.bulkTransfer(out, data, off, Math.min(4096, data.length - off), 5000);
                    if (n < 0 || (n == 0 && ++idle > 3)) {
                        log("FAIL " + who + " stopped accepting data at byte " + off + " of " + data.length);
                        return "write failed at byte " + off;
                    }
                    if (n > 0) { off += n; idle = 0; }
                }
            } finally {
                k.releaseInterface(f);
                k.close();
            }
            log("OK sent " + data.length + " bytes to " + who + " " + String.format(Locale.US, "%04x:%04x", d.getVendorId(), d.getProductId()));
            return "ok";
        }
    }

    static String describe(Context c) {
        UsbManager m = (UsbManager) c.getSystemService(Context.USB_SERVICE);
        StringBuilder s = new StringBuilder();
        for (UsbDevice d : m.getDeviceList().values()) {
            s.append(String.format(Locale.US, "USB %04x:%04x %s\n", d.getVendorId(), d.getProductId(), d.getDeviceName()));
        }
        String[] title = {"Label printer (stickers)", "Slip printer"};
        for (int kind = LABEL; kind <= SLIP; kind++) {
            Object[] p = find(m, kind);
            s.append(title[kind]).append(": ");
            if (p == null) s.append("NOT FOUND\n");
            else s.append(((UsbDevice) p[0]).getDeviceName())
                    .append(m.hasPermission((UsbDevice) p[0]) ? "  (allowed)" : "  (NOT allowed yet: tap OK on the box)").append('\n');
        }
        s.append(SlipService.doors()).append("Robot box allowed (Tailscale): ").append(SlipService.allowList(c)).append("\n\nLast jobs:\n");
        synchronized (recent) { for (String r : recent) s.append(r).append('\n'); }
        if (recent.isEmpty()) s.append(last).append('\n');
        return s.toString();
    }

    /** A short ESC/POS test slip (80 mm receipt printers), cut at the end. */
    static byte[] testSlip() {
        String when = new SimpleDateFormat("dd/MM/yyyy HH:mm:ss", Locale.US).format(new Date());
        String text = "TEST SLIP\nSukhna Print Bridge\n" + when + "\nNothing was posted in PACT.\n";
        byte[] t = text.getBytes(java.nio.charset.StandardCharsets.US_ASCII);
        byte[] head = {0x1b, 0x40, 0x1b, 0x61, 1};
        byte[] tail = {0x1b, 0x61, 0, 0x1b, 0x64, 4, 0x1d, 0x56, 66, 0};
        byte[] all = new byte[head.length + t.length + tail.length];
        System.arraycopy(head, 0, all, 0, head.length);
        System.arraycopy(t, 0, all, head.length, t.length);
        System.arraycopy(tail, 0, all, head.length + t.length, tail.length);
        return all;
    }

    /** A short TSPL test label. No SIZE / GAP line: the printer keeps the label size it is set to. */
    static byte[] testLabel() {
        String when = new SimpleDateFormat("dd/MM/yyyy HH:mm:ss", Locale.US).format(new Date());
        String t = "\r\nCLS\r\nTEXT 20,20,\"3\",0,1,1,\"TEST LABEL - Sukhna Print Bridge\"\r\nTEXT 20,60,\"3\",0,1,1,\"" + when + "\"\r\nPRINT 1,1\r\n";
        return t.getBytes(java.nio.charset.StandardCharsets.US_ASCII);
    }
}
