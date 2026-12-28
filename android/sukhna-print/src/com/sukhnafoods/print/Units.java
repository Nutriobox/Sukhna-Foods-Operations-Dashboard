package com.sukhnafoods.print;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;

/** 1.2.0 (owner 2026-12-28, "continue in the background, never print twice"): a TSPL sticker file cut into its
 *  stickers, so the app can remember after every sticker how far a job got. Pure: tested without Android
 *  (test/UnitsTest.java).
 *
 *  A unit ends with one PRINT command. Sent one after another, the units are EXACTLY the bytes of the file, in the
 *  same order (nothing added, nothing changed). Only when a job continues after a stop (app restart, printer switched
 *  off and on) is the file's own SIZE / GAP put in front of the next unit, so the printer knows the sticker size again.
 *
 *  A file this code cannot read for sure (a slip, a binary command it does not know, a broken BITMAP) stays ONE unit:
 *  it is sent whole, exactly as before 1.2.0. */
final class Units {
    private Units() {}

    /** {end offset, stickers} per unit; unit i is bytes [end of unit i-1, end of unit i). Never empty. */
    static int[][] split(byte[] d) {
        if (d == null || d.length == 0) return new int[][]{{0, 0}};
        List<int[]> out = new ArrayList<int[]>();
        int i = 0, n = d.length;
        while (i < n) {
            byte c = d[i];
            if (c == '\r' || c == '\n' || c == ' ' || c == '\t') { i++; continue; }
            if (c < 0x20 || c > 0x7e) return single(d);              // ESC / binary: not plain TSPL
            int eol = i;
            while (eol < n && d[eol] != '\n') eol++;
            String word = word(d, i, eol);
            if ("BITMAP".equals(word)) {
                int j = bitmapEnd(d, i, n);
                if (j < 0) return single(d);
                i = j;
                continue;
            }
            for (int k = i; k < eol; k++) {
                byte b = d[k];
                if ((b < 0x20 || b > 0x7e) && b != '\t' && b != '\r') return single(d);
            }
            if (word.equals("DOWNLOAD") || word.equals("PUTBMP") || word.equals("PUTPCX") || word.equals("RUN")
                    || word.equals("MOVE") || word.equals("EOP")) return single(d);
            if (word.equals("PRINT")) {
                int labels = printCount(new String(d, i, eol - i, java.nio.charset.Charset.forName("US-ASCII")));
                if (labels < 0) return single(d);
                out.add(new int[]{Math.min(n, eol + 1), labels});
            }
            i = eol + 1;
        }
        if (out.isEmpty()) return single(d);
        out.get(out.size() - 1)[0] = n;                              // whatever follows the last PRINT goes with it
        return out.toArray(new int[0][]);
    }

    /** The whole file as one unit (sent exactly as before 1.2.0). */
    static int[][] single(byte[] d) {
        int n = d == null ? 0 : d.length;
        return new int[][]{{n, roughCount(d)}};
    }

    static int total(int[][] plan) { int t = 0; for (int[] u : plan) t += u[1]; return t; }

    static byte[] unit(byte[] d, int[][] plan, int k) {
        int from = k == 0 ? 0 : plan[k - 1][0], to = plan[k][0];
        byte[] b = new byte[to - from];
        System.arraycopy(d, from, b, 0, b.length);
        return b;
    }

    /** SIZE / GAP / BLINE lines from the top of the file (before its first CLS, BITMAP or PRINT): settings only,
     *  nothing that feeds paper. Put in front of the next unit when a job continues after a stop. */
    static byte[] resumePrefix(byte[] d) {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        if (d == null) return o.toByteArray();
        int i = 0, n = d.length;
        while (i < n) {
            byte c = d[i];
            if (c == '\r' || c == '\n' || c == ' ' || c == '\t') { i++; continue; }
            if (c < 0x20 || c > 0x7e) break;
            int eol = i;
            while (eol < n && d[eol] != '\n') eol++;
            String w = word(d, i, eol);
            if (w.equals("CLS") || w.equals("BITMAP") || w.equals("PRINT")) break;
            if (w.equals("SIZE") || w.equals("GAP") || w.equals("BLINE")) {
                boolean plain = true;
                for (int k = i; k < eol; k++) { byte b = d[k]; if ((b < 0x20 || b > 0x7e) && b != '\r' && b != '\t') plain = false; }
                if (plain) {
                    int e = eol;
                    while (e > i && (d[e - 1] == '\r' || d[e - 1] == ' ')) e--;
                    o.write(d, i, e - i);
                    o.write('\r');
                    o.write('\n');
                }
            }
            i = eol + 1;
        }
        return o.toByteArray();
    }

    /** "PRINT m" / "PRINT m,n" -> m*n stickers; -1 when it is not such a command. */
    static int printCount(String line) {
        String s = line.trim();
        if (!s.startsWith("PRINT")) return -1;
        s = s.substring(5).trim();
        String[] p = s.split(",");
        if (p.length < 1 || p.length > 2) return -1;
        try {
            int m = Integer.parseInt(p[0].trim()), k = p.length == 2 ? Integer.parseInt(p[1].trim()) : 1;
            if (m < 0 || k < 0 || m > 100000 || k > 100000) return -1;
            return m * k;
        } catch (NumberFormatException e) {
            return -1;
        }
    }

    /** How many stickers a file prints, counted the way the office program counts them; at least 1. */
    static int roughCount(byte[] d) {
        if (d == null || d.length == 0) return 0;
        int n = 0;
        for (int i = 0; i + 6 <= d.length; i++) {
            if ((i == 0 || d[i - 1] == '\n') && d[i] == 'P' && d[i + 1] == 'R' && d[i + 2] == 'I' && d[i + 3] == 'N'
                    && d[i + 4] == 'T' && d[i + 5] == ' ') n++;
        }
        return Math.max(1, n);
    }

    /** The command word at the start of a line (letters only, as written). */
    private static String word(byte[] d, int i, int eol) {
        StringBuilder w = new StringBuilder();
        for (int k = i; k < eol && k < i + 12; k++) {
            byte b = d[k];
            if ((b >= 'A' && b <= 'Z') || (b >= 'a' && b <= 'z') || b == '_') w.append((char) b); else break;
        }
        return w.toString();
    }

    /** "BITMAP x,y,widthBytes,height,mode," + widthBytes*height bytes: the offset just after them, or -1. */
    private static int bitmapEnd(byte[] d, int i, int n) {
        int k = i + 6, commas = 0, idx = 0;
        long[] v = new long[5];
        boolean digit = false;
        while (k < n && k < i + 80) {
            byte b = d[k];
            if (b >= '0' && b <= '9') { v[idx] = v[idx] * 10 + (b - '0'); digit = true; if (v[idx] > 100000) return -1; }
            else if (b == ',') { if (!digit) return -1; commas++; digit = false; idx++; if (commas == 5) { k++; break; } }
            else if (b != ' ') return -1;
            k++;
        }
        if (commas != 5) return -1;
        long len = v[2] * v[3];
        if (len <= 0 || k + len > n) return -1;
        return (int) (k + len);
    }
}
