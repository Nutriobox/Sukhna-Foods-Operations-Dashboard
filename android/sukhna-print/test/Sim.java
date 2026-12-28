package com.sukhnafoods.print;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Random;

/** Test helpers: sticker files shaped like the PACT driver's files, and a pretend TSC printer that really reads
 *  the bytes it is given (BITMAP data skipped by its length, SIZE needed before PRINT, state lost when switched off),
 *  so a sticker printed twice, a missing one or a garbled one is seen. */
final class Sim {
    private Sim() {}

    /** A driver-like file: SIZE / GAP once, then per sticker DIRECTION.. CLS, TEXT "J<job>L<k>", a BITMAP whose data
     *  holds the bytes of a PRINT line and line breaks (it must never be cut there), then PRINT 1,1. */
    static byte[] stickers(long job, int n, long seed) { return stickers(job, n, seed, false); }

    /** big = BITMAP data the size of a real PACT sticker (about 55 KB each). */
    static byte[] stickers(long job, int n, long seed, boolean big) {
        Random r = new Random(seed);
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        w(o, "SIZE 101.6 mm,100 mm\r\nGAP 3 mm,0 mm\r\n");
        for (int k = 1; k <= n; k++) {
            w(o, "DIRECTION 0,0\r\nREFERENCE 0,0\r\nOFFSET 0 mm\r\nSET TEAR ON\r\nCLS\r\n");
            int wb = big ? 92 : 4 + r.nextInt(20), h = big ? 500 + r.nextInt(100) : 3 + r.nextInt(30);
            w(o, "BITMAP 10,20," + wb + "," + h + ",1,");
            byte[] bits = new byte[wb * h];
            r.nextBytes(bits);
            byte[] trap = "\r\nPRINT 1,1\r\nCLS\r\n".getBytes();
            if (bits.length > trap.length + 2) System.arraycopy(trap, 0, bits, 1, trap.length);
            o.write(bits, 0, bits.length);
            w(o, "\r\nTEXT 30,30,\"3\",0,1,1,\"J" + job + "L" + k + "\"\r\n");
            w(o, "PRINT 1,1\r\n");
        }
        return o.toByteArray();
    }

    /** An ESC/POS slip (as the WIP / FG slips start). */
    static byte[] slip(long job) {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        o.write(0x1b); o.write('@');
        w(o, "SLIP J" + job + "L1\n");
        o.write(0x1d); o.write('V'); o.write(0);
        return o.toByteArray();
    }

    static void w(ByteArrayOutputStream o, String s) { byte[] b = s.getBytes(); o.write(b, 0, b.length); }

    /** The pretend label printer. */
    static final class Printer {
        final List<String> paper = new ArrayList<String>();   // what came out, in order
        final List<String> faults = new ArrayList<String>();
        private final ByteArrayOutputStream buf = new ByteArrayOutputStream();
        private boolean sizeKnown;
        private String text = "";
        private long bitmapLeft;                              // BITMAP data still expected

        synchronized void feed(byte[] d, int len) {
            for (int i = 0; i < len; i++) {
                byte b = d[i];
                if (bitmapLeft > 0) { bitmapLeft--; continue; }
                if (b == '\n') { line(buf.toString().replace("\r", "").trim()); buf.reset(); continue; }
                buf.write(b);
                String s = buf.toString();
                if (s.startsWith("BITMAP")) {
                    int commas = 0;
                    for (int k = 0; k < s.length(); k++) if (s.charAt(k) == ',') commas++;
                    if (commas == 5) {
                        String[] p = s.substring(6).trim().split(",");
                        try { bitmapLeft = Long.parseLong(p[2].trim()) * Long.parseLong(p[3].trim()); }
                        catch (Exception e) { faults.add("bad BITMAP " + s); }
                        buf.reset();
                    }
                }
            }
        }
        synchronized void feed(byte[] d) { feed(d, d.length); }

        private void line(String s) {
            if (s.length() == 0) return;
            if (s.startsWith("SIZE")) sizeKnown = true;
            else if (s.startsWith("CLS")) text = "";
            else if (s.startsWith("TEXT")) { int q = s.lastIndexOf('"', s.length() - 2); text = q >= 0 ? s.substring(q + 1, s.length() - 1) : "?"; }
            else if (s.startsWith("PRINT")) {
                if (!sizeKnown) faults.add("PRINT without SIZE (" + text + ")");
                int n = Units.printCount(s);
                for (int k = 0; k < n; k++) paper.add(text.length() == 0 ? "BLANK" : text);
            } else if (!(s.startsWith("GAP") || s.startsWith("DIRECTION") || s.startsWith("REFERENCE") || s.startsWith("OFFSET")
                    || s.startsWith("SET") || s.startsWith("BLINE"))) {
                faults.add("garbage line: " + (s.length() > 40 ? s.substring(0, 40) : s));
            }
        }

        /** Switched off and on: the half-read command and the sticker size are gone. */
        synchronized void powerCycle() { buf.reset(); bitmapLeft = 0; sizeKnown = false; text = ""; }
    }

    /** The pretend slip printer: one slip per whole slip job. */
    static String slipText(byte[] d) {
        String s = new String(d);
        int i = s.indexOf("SLIP ");
        if (i < 0) return null;
        int e = s.indexOf('\n', i);
        return e < 0 ? null : s.substring(i + 5, e);
    }
}
