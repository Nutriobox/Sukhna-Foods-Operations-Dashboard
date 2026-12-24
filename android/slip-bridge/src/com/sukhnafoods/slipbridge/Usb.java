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
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** Sends a print job to the right printer on this screen's USB, chosen by the printer's MAKE, never by order:
 *  label data (TSPL)   -> the TSC label printer (stickers)
 *  slip data (ESC/POS) -> the receipt printer (TVS RP 3230)
 *  A job is never sent to the other kind of printer: when its printer is missing the job fails.
 *
 *  4.0 (owner 2026-12-24, several identical TSC printers on one screen): every label printer is also known by its
 *  OWN serial number, which the printer tells when asked (its USB serial is "000001" on every TSC). A job sent
 *  "to serial X" (control door, see SlipService) goes to that printer only, or fails. Jobs on the older doors are
 *  handled exactly as before. */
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

    // ---- 4.0: label printers by their own serial number ----

    /** One label printer on this screen's USB. serial / model = "" until the printer has answered. */
    static final class Label {
        final UsbDevice d; final UsbInterface f; final UsbEndpoint out, in;
        String serial = "", model = "";
        Label(UsbDevice d, UsbInterface f, UsbEndpoint out, UsbEndpoint in) { this.d = d; this.f = f; this.out = out; this.in = in; }
        String usb() { return String.format(Locale.US, "%04x:%04x", d.getVendorId(), d.getProductId()); }
    }

    private static final Map<String, String[]> known = new HashMap<String, String[]>();   // USB place -> {serial, model}
    private static final Map<String, Integer> quiet = new HashMap<String, Integer>();     // USB place -> times it did not answer
    private static final Map<String, Long> askedOne = new HashMap<String, Long>();

    private static UsbEndpoint bulkIn(UsbInterface f) {
        for (int e = 0; e < f.getEndpointCount(); e++) {
            UsbEndpoint p = f.getEndpoint(e);
            if (p.getType() == UsbConstants.USB_ENDPOINT_XFER_BULK && p.getDirection() == UsbConstants.USB_DIR_IN) return p;
        }
        return null;
    }

    /** Every TSC label printer on USB, in a steady order, with the serial / model it told us before (if any). */
    static List<Label> labels(UsbManager m) {
        List<Label> all = new ArrayList<Label>();
        for (UsbDevice d : m.getDeviceList().values()) {
            if (d.getVendorId() != TSC) continue;
            for (int i = 0; i < d.getInterfaceCount(); i++) {
                UsbInterface f = d.getInterface(i);
                UsbEndpoint out = bulkOut(f);
                if (out == null || f.getInterfaceClass() != UsbConstants.USB_CLASS_PRINTER) continue;
                all.add(new Label(d, f, out, bulkIn(f)));
                break;
            }
        }
        Collections.sort(all, new Comparator<Label>() {
            public int compare(Label a, Label b) { return a.d.getDeviceName().compareTo(b.d.getDeviceName()); }
        });
        synchronized (known) {
            List<String> here = new ArrayList<String>();
            for (Label p : all) {
                here.add(p.d.getDeviceName());
                String[] id = known.get(p.d.getDeviceName());
                if (id != null) { p.serial = id[0]; p.model = id[1]; }
            }
            known.keySet().retainAll(here);   // unplugged: forgotten, asked again when plugged in
        }
        return all;
    }

    /** Sends one question (TSPL "OUT ...") and returns what the printer answers within ~2 s, "" = nothing. */
    private static String question(UsbDeviceConnection k, Label p, String tspl) {
        byte[] buf = new byte[512];
        for (int i = 0; i < 4 && k.bulkTransfer(p.in, buf, buf.length, 80) > 0; i++) { /* an old answer: dropped */ }
        byte[] q = ("\r\n" + tspl + "\r\n").getBytes(java.nio.charset.StandardCharsets.US_ASCII);
        if (k.bulkTransfer(p.out, q, q.length, 3000) != q.length) return "";
        StringBuilder got = new StringBuilder();
        long end = System.currentTimeMillis() + 2000;
        while (System.currentTimeMillis() < end) {
            int n = k.bulkTransfer(p.in, buf, buf.length, 300);
            if (n > 0) got.append(new String(buf, 0, n, java.nio.charset.StandardCharsets.US_ASCII));
            else if (got.length() > 0) break;
        }
        return Ctl.clean(got.toString());
    }

    private static void askFor(Context c, UsbManager m, UsbDevice d) {
        synchronized (askedOne) {
            Long t = askedOne.get(d.getDeviceName());
            long now = System.currentTimeMillis();
            if (t != null && now - t < 10000) return;
            askedOne.put(d.getDeviceName(), now);
        }
        Intent i = new Intent(ACTION_PERMISSION).setPackage(c.getPackageName());
        int flags = Build.VERSION.SDK_INT >= 31 ? 0x02000000 : 0;   // FLAG_MUTABLE
        m.requestPermission(d, PendingIntent.getBroadcast(c, 100 + d.getDeviceId(), i, flags));
        Log.i(TAG, "Asked for USB permission: label printer " + d.getDeviceName());
    }

    /** Label printers with their serial numbers; a printer that has not told its serial yet is asked now (only
     *  questions are sent: nothing prints, no setting changes). One at a time with label jobs. */
    static List<Label> labelsWithSerial(Context c) { return labelsWithSerial(c, true); }

    /** eager = false (the service's own look every 15 s): a printer that stayed silent 3 times is left alone until
     *  someone asks for the list or sends it a job, so a printer with a problem is not flooded with questions. */
    static List<Label> labelsWithSerial(Context c, boolean eager) {
        UsbManager m = (UsbManager) c.getSystemService(Context.USB_SERVICE);
        synchronized (LOCK[LABEL]) {
            List<Label> all = labels(m);
            for (Label p : all) {
                if (p.serial.length() > 0 || p.in == null) continue;
                if (!m.hasPermission(p.d)) { askFor(c, m, p.d); continue; }
                Integer silent = quiet.get(p.d.getDeviceName());
                if (!eager && silent != null && silent >= 3) continue;
                UsbDeviceConnection k = m.openDevice(p.d);
                if (k == null) continue;
                try {
                    if (!k.claimInterface(p.f, true)) continue;
                    try {
                        p.serial = question(k, p, "OUT GETSETTING$(\"SYSTEM\",\"INFORMATION\",\"SERIAL\")");
                        if (p.serial.length() > 0) p.model = question(k, p, "OUT GETSETTING$(\"SYSTEM\",\"INFORMATION\",\"MODEL\")");
                    } finally { k.releaseInterface(p.f); }
                } catch (Exception e) {
                    Log.i(TAG, "serial not read from " + p.d.getDeviceName() + ": " + e);
                } finally { k.close(); }
                if (p.serial.length() == 0) quiet.put(p.d.getDeviceName(), silent == null ? 1 : silent + 1);
                else quiet.remove(p.d.getDeviceName());
                if (p.serial.length() > 0) {
                    synchronized (known) { known.put(p.d.getDeviceName(), new String[]{p.serial, p.model}); }
                    log("Label printer " + p.usb() + " at " + p.d.getDeviceName() + " is " + p.model + " serial " + p.serial);
                }
            }
            return all;
        }
    }

    /** Sends a label job to the printer with this serial number ONLY. Returns "ok" or the reason nothing was sent. */
    static String sendLabel(Context c, String serial, byte[] data) {
        UsbManager m = (UsbManager) c.getSystemService(Context.USB_SERVICE);
        synchronized (LOCK[LABEL]) {
            List<Label> all = labelsWithSerial(c);
            String why = Ctl.pick(serials(all), serial);
            if (why.length() > 1) {
                log("FAIL label printer " + serial + ": " + why + " (" + data.length + " bytes not printed)");
                return why;
            }
            Label p = all.get(why.charAt(0) - '0');
            if (!m.hasPermission(p.d)) { askFor(c, m, p.d); return "no USB permission for printer " + serial + " (tap OK on the screen)"; }
            UsbDeviceConnection k = m.openDevice(p.d);
            if (k == null) { log("FAIL could not open label printer " + serial); return "could not open printer " + serial; }
            if (!k.claimInterface(p.f, true)) { k.close(); log("FAIL could not claim label printer " + serial); return "could not claim printer " + serial; }
            try {
                int off = 0, idle = 0;
                while (off < data.length) {
                    int n = k.bulkTransfer(p.out, data, off, Math.min(4096, data.length - off), 5000);
                    if (n < 0 || (n == 0 && ++idle > 3)) {
                        log("FAIL label printer " + serial + " stopped accepting data at byte " + off + " of " + data.length);
                        return "printer " + serial + " stopped accepting data at byte " + off;
                    }
                    if (n > 0) { off += n; idle = 0; }
                }
            } finally {
                k.releaseInterface(p.f);
                k.close();
            }
            log("OK sent " + data.length + " bytes to label printer " + p.model + " serial " + serial);
            return "ok";
        }
    }

    static List<String> serials(List<Label> all) {
        List<String> out = new ArrayList<String>();
        for (Label p : all) out.add(p.serial);
        return out;
    }

    /** Answer of the control door to "SUKHNA LIST": one JSON line. */
    static String listJson(Context c) {
        UsbManager m = (UsbManager) c.getSystemService(Context.USB_SERVICE);
        List<String[]> rows = new ArrayList<String[]>();
        for (Label p : labelsWithSerial(c)) rows.add(new String[]{p.serial, p.model, p.usb(), m.hasPermission(p.d) ? "1" : "0"});
        return Ctl.listJson(VERSION, rows);
    }
    static final String VERSION = "4.0";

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
        for (Label p : labels(m)) {   // 4.0: each label printer with its own serial (asked by the service, shown here)
            s.append("Label printer ").append(p.usb()).append("  serial ").append(p.serial.length() > 0 ? p.serial + "  " + p.model : "not read yet")
                    .append(m.hasPermission(p.d) ? "" : "  (NOT allowed yet: tap OK on the box)").append('\n');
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
