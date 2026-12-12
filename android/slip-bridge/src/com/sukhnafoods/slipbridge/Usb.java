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

/** Sends print data to the SLIP printer (receipt printer, e.g. TVS RP 3230) on this screen's USB.
 *  It never sends to the TSC label printer: stickers stay with the "USB Print Bridge" app on port 9100. */
final class Usb {
    static final String TAG = "SLIPBRIDGE";
    static final String ACTION_PERMISSION = "com.sukhnafoods.slipbridge.USB_PERMISSION";
    static final int TSC = 0x1203;   // label printer maker: never chosen here
    static final int TVS = 0x2AAF;   // TVS-E (RP 3230): chosen first
    static volatile String last = "No job yet";
    private static long asked;

    private Usb() {}

    static void log(String s) {
        last = new SimpleDateFormat("HH:mm:ss", Locale.US).format(new Date()) + "  " + s;
        Log.i(TAG, s);
    }

    /** {device, interface, bulk OUT endpoint} of the slip printer, or null. */
    static Object[] findSlipPrinter(UsbManager m) {
        Object[] other = null;
        for (UsbDevice d : m.getDeviceList().values()) {
            if (d.getVendorId() == TSC) continue;
            for (int i = 0; i < d.getInterfaceCount(); i++) {
                UsbInterface f = d.getInterface(i);
                if (f.getInterfaceClass() != UsbConstants.USB_CLASS_PRINTER) continue;
                UsbEndpoint out = null;
                for (int e = 0; e < f.getEndpointCount(); e++) {
                    UsbEndpoint p = f.getEndpoint(e);
                    if (p.getType() == UsbConstants.USB_ENDPOINT_XFER_BULK && p.getDirection() == UsbConstants.USB_DIR_OUT) {
                        out = p;
                        break;
                    }
                }
                if (out == null) continue;
                Object[] hit = {d, f, out};
                if (d.getVendorId() == TVS) return hit;
                if (other == null) other = hit;
            }
        }
        return other;
    }

    /** Shows Android's "allow this app to use the USB printer" box when it is needed (at most once in 10 s). */
    static synchronized void askIfNeeded(Context c) {
        UsbManager m = (UsbManager) c.getSystemService(Context.USB_SERVICE);
        Object[] p = findSlipPrinter(m);
        if (p == null || m.hasPermission((UsbDevice) p[0])) return;
        long now = System.currentTimeMillis();
        if (now - asked < 10000) return;
        asked = now;
        Intent i = new Intent(ACTION_PERMISSION).setPackage(c.getPackageName());
        int flags = Build.VERSION.SDK_INT >= 31 ? 0x02000000 : 0;   // FLAG_MUTABLE
        m.requestPermission((UsbDevice) p[0], PendingIntent.getBroadcast(c, 0, i, flags));
        Log.i(TAG, "Asked for USB permission");
    }

    /** One job at a time. Returns "ok" or the reason it was not sent. */
    static synchronized String send(Context c, byte[] data) {
        UsbManager m = (UsbManager) c.getSystemService(Context.USB_SERVICE);
        Object[] p = findSlipPrinter(m);
        if (p == null) {
            log("FAIL slip printer not found on USB");
            return "slip printer not found";
        }
        UsbDevice d = (UsbDevice) p[0];
        if (!m.hasPermission(d)) {
            askIfNeeded(c);
            for (int i = 0; i < 60 && !m.hasPermission(d); i++) {   // up to 30 s for a tap on OK
                try { Thread.sleep(500); } catch (InterruptedException e) { break; }
            }
            if (!m.hasPermission(d)) {
                log("FAIL no USB permission for the slip printer (tap OK on the screen)");
                return "no USB permission";
            }
        }
        UsbDeviceConnection k = m.openDevice(d);
        if (k == null) {
            log("FAIL could not open the slip printer");
            return "could not open printer";
        }
        UsbInterface f = (UsbInterface) p[1];
        UsbEndpoint out = (UsbEndpoint) p[2];
        if (!k.claimInterface(f, true)) {
            k.close();
            log("FAIL could not claim the slip printer");
            return "could not claim interface";
        }
        try {
            int off = 0, idle = 0;
            while (off < data.length) {
                int n = k.bulkTransfer(out, data, off, Math.min(4096, data.length - off), 5000);
                if (n < 0 || (n == 0 && ++idle > 3)) {
                    log("FAIL slip printer stopped accepting data at byte " + off + " of " + data.length);
                    return "write failed at byte " + off;
                }
                if (n > 0) { off += n; idle = 0; }
            }
        } finally {
            k.releaseInterface(f);
            k.close();
        }
        log("OK sent " + data.length + " bytes to slip printer " + String.format(Locale.US, "%04x:%04x", d.getVendorId(), d.getProductId()));
        return "ok";
    }

    static String describe(Context c) {
        UsbManager m = (UsbManager) c.getSystemService(Context.USB_SERVICE);
        StringBuilder s = new StringBuilder();
        for (UsbDevice d : m.getDeviceList().values()) {
            s.append(String.format(Locale.US, "USB %04x:%04x %s%s\n", d.getVendorId(), d.getProductId(), d.getDeviceName(),
                    d.getVendorId() == TSC ? "  (label printer: not used by this app)" : ""));
        }
        Object[] p = findSlipPrinter(m);
        if (p == null) s.append("Slip printer: NOT FOUND\n");
        else s.append("Slip printer: ").append(((UsbDevice) p[0]).getDeviceName())
                .append(m.hasPermission((UsbDevice) p[0]) ? "  (allowed)" : "  (NOT allowed yet: tap OK on the box)").append('\n');
        return s.append("\nLast: ").append(last).toString();
    }

    /** A short ESC/POS test slip (80 mm receipt printers), cut at the end. */
    static byte[] testSlip() {
        String when = new SimpleDateFormat("dd/MM/yyyy HH:mm:ss", Locale.US).format(new Date());
        String text = "TEST SLIP\nSukhna Slip Bridge\n" + when + "\nNothing was posted in PACT.\n";
        byte[] t = text.getBytes(java.nio.charset.StandardCharsets.US_ASCII);
        byte[] head = {0x1b, 0x40, 0x1b, 0x61, 1};
        byte[] tail = {0x1b, 0x61, 0, 0x1b, 0x64, 4, 0x1d, 0x56, 66, 0};
        byte[] all = new byte[head.length + t.length + tail.length];
        System.arraycopy(head, 0, all, 0, head.length);
        System.arraycopy(t, 0, all, head.length, t.length);
        System.arraycopy(tail, 0, all, head.length + t.length, tail.length);
        return all;
    }
}
