package com.sukhnafoods.print;

/** Plain Java checks (no Android): javac -d out src/.../Rules.java test/RulesTest.java; java com.sukhnafoods.print.RulesTest */
public class RulesTest {
    static int bad = 0;
    static void ok(String name, boolean c) { if (!c) bad++; System.out.println((c ? "ok   " : "FAIL ") + name); }

    public static void main(String[] a) {
        ok("slips go the old way, whatever is plugged in", Rules.route(false, "", 3) == null && Rules.route(false, "TEAT1", 0) == null);
        ok("one label printer, no name: the old way", Rules.route(true, "", 1) == null && Rules.route(true, null, 1) == null);
        ok("no label printer, no name: the old way (its own clear reason follows)", Rules.route(true, "", 0) == null);
        ok("named printer: through the control door", "".equals(Rules.route(true, "TEAT26160179", 3)) && "".equals(Rules.route(true, "TEAT26160179", 1)));
        ok("several label printers and no name: nothing printed", Rules.route(true, "", 3).startsWith("this screen has 3 label printers"));
        ok("a name that is not a serial: nothing printed", Rules.route(true, "a b\n", 1).length() > 0);
        ok("names", Rules.name("TE244").equals("TSC TE244") && Rules.name("").equals("TSC printer") && Rules.name(null).equals("TSC printer"));
        ok("detail with serial", Rules.detail("1203:0272", "TEAT26160179", true).equals("USB 1203:0272 serial TEAT26160179"));
        ok("detail without serial", Rules.detail("1203:0274", "", true).startsWith("USB 1203:0274 serial not read")
                && Rules.detail("1203:0274", "", false).contains("not allowed yet"));
        ok("slip content is told from label content", Rules.isSlip(new byte[]{0x1b, 0x40, 65}) && Rules.isSlip(new byte[]{'\r', '\n', 0x1d, 1})
                && !Rules.isSlip("\r\nSIZE 100 mm".getBytes()) && !Rules.isSlip("\r\nGAPDETECT\r\n".getBytes()) && !Rules.isSlip(new byte[0]) && !Rules.isSlip(null));
        ok("bridge doors: main first, then the always-open one, nothing else", Rules.DOORS.length == 2 && Rules.DOORS[0] == 9100 && Rules.DOORS[1] == 9101);
        System.out.println(bad == 0 ? "app pure checks: all passed" : bad + " FAILED");
        System.exit(bad == 0 ? 0 : 1);
    }
}
