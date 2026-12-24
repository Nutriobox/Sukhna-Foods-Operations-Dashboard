package com.sukhnafoods.slipbridge;

import java.net.InetAddress;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/** Plain Java checks of the pure parts (no Android): javac -d out src/.../Ctl.java src/.../Gate.java test/CtlTest.java; java ...CtlTest */
public class CtlTest {
    static int bad = 0;
    static void ok(String name, boolean c) { if (!c) bad++; System.out.println((c ? "ok   " : "FAIL ") + name); }

    public static void main(String[] a) throws Exception {
        ok("answer with line end", Ctl.clean("TEAT26160179\r\n").equals("TEAT26160179"));
        ok("answer after an empty line", Ctl.clean("\r\nTE244\r\nmore").equals("TE244"));
        ok("no answer", Ctl.clean("").equals("") && Ctl.clean(null).equals("") && Ctl.clean("\r\n").equals(""));
        ok("rubbish is not a serial", Ctl.clean("\u0002\u0010@").equals("") && Ctl.clean("a\"b{").equals("") && Ctl.clean("ab").equals(""));
        ok("target", Ctl.target("SUKHNA TO TEAT26160179").equals("TEAT26160179") && Ctl.target("SUKHNA TO  TEAT1 ").equals("TEAT1"));
        ok("no target", Ctl.target("SUKHNA TO ").equals("") && Ctl.target("SUKHNA LIST").equals("") && Ctl.target("SIZE 100 mm").equals("")
                && Ctl.target("SUKHNA TO A B").equals("") && Ctl.target(null).equals(""));
        List<String> three = Arrays.asList("TEAT26160179", "TEAT26240463", "TEAT26164491");
        ok("the named printer only", Ctl.pick(three, "TEAT26164491").equals("2") && Ctl.pick(three, "TEAT26160179").equals("0"));
        ok("not connected = failure, never another printer", Ctl.pick(three, "TEAT999").startsWith("printer TEAT999 is not connected"));
        ok("empty serial never matches an unread printer", Ctl.pick(Arrays.asList("", "TEAT1"), "").length() > 1);
        ok("unread printers are named in the reason", Ctl.pick(Arrays.asList("", "TEAT1"), "TEAT2").contains("1 label printer has not told its serial"));
        ok("same serial twice = failure", Ctl.pick(Arrays.asList("X123", "X123"), "X123").startsWith("two printers"));
        ok("no printer", Ctl.pick(Collections.<String>emptyList(), "TEAT1").startsWith("printer TEAT1 is not connected"));
        String j = Ctl.listJson("4.0", Arrays.asList(new String[]{"TEAT1", "TE244", "1203:0272", "1"}, new String[]{"", "", "1203:0274", "0"}));
        ok("list", j.equals("{\"ok\":true,\"version\":\"4.0\",\"printers\":[{\"serial\":\"TEAT1\",\"model\":\"TE244\",\"usb\":\"1203:0272\",\"allowed\":true},"
                + "{\"serial\":\"\",\"model\":\"\",\"usb\":\"1203:0274\",\"allowed\":false}]}"));
        ok("answers", Ctl.ok(12).equals("{\"ok\":true,\"bytes\":12}") && Ctl.err("a \"b\"").equals("{\"ok\":false,\"error\":\"a b\"}"));
        ok("gate unchanged: this screen and the office network in, the internet out",
                Gate.allowed(InetAddress.getByName("127.0.0.1"), null) && Gate.allowed(InetAddress.getByName("192.168.1.202"), null)
                && !Gate.allowed(InetAddress.getByName("8.8.8.8"), null) && !Gate.allowed(InetAddress.getByName("100.77.1.1"), Collections.<String>emptySet()));
        System.out.println(bad == 0 ? "bridge pure checks: all passed" : bad + " FAILED");
        System.exit(bad == 0 ? 0 : 1);
    }
}
