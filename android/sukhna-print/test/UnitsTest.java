package com.sukhnafoods.print;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.nio.file.Files;
import java.util.Arrays;

/** How a sticker file is cut into stickers. Optional arguments: real job files (.prn) to check as well. */
public class UnitsTest {
    static int bad = 0;
    static void ok(String name, boolean c) { if (!c) bad++; System.out.println((c ? "ok   " : "FAIL ") + name); }

    static byte[] join(byte[] d, int[][] plan) {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        for (int k = 0; k < plan.length; k++) { byte[] u = Units.unit(d, plan, k); o.write(u, 0, u.length); }
        return o.toByteArray();
    }

    public static void main(String[] a) throws Exception {
        byte[] f = Sim.stickers(9, 12, 42);
        int[][] p = Units.split(f);
        ok("12 stickers -> 12 pieces, 1 sticker each", p.length == 12 && Units.total(p) == 12);
        ok("the pieces joined are the file, byte for byte", Arrays.equals(join(f, p), f));
        Sim.Printer t = new Sim.Printer();
        for (int k = 0; k < p.length; k++) t.feed(Units.unit(f, p, k));
        ok("a PRINT inside BITMAP data is never a cut (each piece prints its own sticker)", t.paper.size() == 12 && t.paper.get(11).equals("J9L12") && t.faults.isEmpty());
        ok("resume: only SIZE and GAP are put in front", new String(Units.resumePrefix(f)).equals("SIZE 101.6 mm,100 mm\r\nGAP 3 mm,0 mm\r\n"));
        ok("PRINT 1,7 counts 7, PRINT 3 counts 3, PRINT 2,2 counts 4", Units.printCount("PRINT 1,7") == 7 && Units.printCount("PRINT 3") == 3 && Units.printCount("PRINT 2,2") == 4 && Units.printCount("PRINTX") == -1);
        byte[] copies = "SIZE 100 mm,100 mm\r\nCLS\r\nTEXT 1,1,\"3\",0,1,1,\"A\"\r\nPRINT 1,25\r\n".getBytes();
        int[][] pc = Units.split(copies);
        ok("one sticker with 25 copies stays one piece of 25 (not rewritten)", pc.length == 1 && pc[0][1] == 25 && Arrays.equals(join(copies, pc), copies));
        byte[] slip = Sim.slip(3);
        ok("a slip is one piece, sent whole", Units.split(slip).length == 1 && Arrays.equals(join(slip, Units.split(slip)), slip));
        byte[] gap = "\r\nGAPDETECT\r\n".getBytes();
        ok("a printer setting (GAPDETECT) is one piece", Units.split(gap).length == 1 && Arrays.equals(join(gap, Units.split(gap)), gap));
        int lastBitmap = new String(f, "ISO-8859-1").lastIndexOf("BITMAP ");
        byte[] cut = Arrays.copyOf(f, lastBitmap + 25);
        ok("a file cut short (broken BITMAP) is sent whole, as before", Units.split(cut).length == 1 && Units.split(cut)[0][0] == cut.length);
        byte[] dl = "DOWNLOAD \"A.BAS\",10,0123456789\r\nPRINT 1\r\n".getBytes();
        ok("a file with DOWNLOAD is sent whole", Units.split(dl).length == 1);
        byte[] tail = (new String(Sim.stickers(1, 2, 5), "ISO-8859-1") + "SET TEAR ON\r\n").getBytes("ISO-8859-1");
        int[][] pt = Units.split(tail);
        ok("what follows the last PRINT goes with the last piece", pt.length == 2 && pt[1][0] == tail.length && Arrays.equals(join(tail, pt), tail));
        ok("empty file", Units.split(new byte[0]).length == 1);

        for (String path : a) {                          // real files from the queue (read-only copies)
            byte[] d = Files.readAllBytes(new File(path).toPath());
            int[][] q = Units.split(d);
            boolean same = Arrays.equals(join(d, q), d);
            ok("real file " + new File(path).getName() + " (" + d.length + " bytes): " + q.length + " piece(s), " + Units.total(q)
                    + " sticker(s), joined = file " + same + ", office count " + Units.roughCount(d), same && (q.length == 1 || Units.total(q) == Units.roughCount(d)));
        }
        System.out.println(bad == 0 ? "units checks: all passed" : bad + " FAILED");
        System.exit(bad == 0 ? 0 : 1);
    }
}
