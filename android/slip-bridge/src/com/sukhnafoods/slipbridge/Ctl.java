package com.sukhnafoods.slipbridge;

import java.util.List;

/** Control door (4.0): the words spoken on it. Pure: tested without Android (test/CtlTest.java).
 *    "SUKHNA LIST"            -> {"ok":true,"version":"4.0","printers":[{"serial","model","usb","allowed"}]}
 *    "SUKHNA TO <serial>" + the label job, then the sender closes its side
 *                             -> {"ok":true,"bytes":n}  or  {"ok":false,"error":"..."}   */
final class Ctl {
    private Ctl() {}
    static final String LIST = "SUKHNA LIST", TO = "SUKHNA TO ";

    /** What a printer answered: letters, digits, dash and space only, at most 40; "" when it is not a plain word. */
    static String clean(String raw) {
        if (raw == null) return "";
        StringBuilder s = new StringBuilder();
        for (char ch : raw.toCharArray()) {
            if (ch == '\r' || ch == '\n' || ch == 0) { if (s.length() > 0) break; else continue; }
            if (ch < 0x20 || ch > 0x7e) return "";
            s.append(ch);
        }
        String t = s.toString().trim();
        if (t.length() < 3 || t.length() > 40) return "";
        for (char ch : t.toCharArray()) if (!(Character.isLetterOrDigit(ch) || ch == '-' || ch == ' ' || ch == '_')) return "";
        return t;
    }

    /** The serial named after "SUKHNA TO ", or "" when the line is not such a command. */
    static String target(String line) {
        if (line == null || !line.startsWith(TO)) return "";
        String t = line.substring(TO.length()).trim();
        return clean(t).equals(t) && t.indexOf(' ') < 0 ? t : "";
    }

    /** Which printer gets a job for `serial`: its index as one digit, else the reason (longer than one character).
     *  Never another printer: not connected, or two printers that say the same serial, is a failure. */
    static String pick(List<String> serials, String serial) {
        int hit = -1, n = 0;
        for (int i = 0; i < serials.size(); i++) if (serial != null && serial.length() > 0 && serial.equals(serials.get(i))) { hit = i; n++; }
        if (n == 1 && hit <= 9) return String.valueOf(hit);
        if (n > 1) return "two printers answer with serial " + serial + ": nothing sent";
        int unread = 0;
        for (String s : serials) if (s.length() == 0) unread++;
        return "printer " + serial + " is not connected to this screen"
                + (unread > 0 ? " (" + unread + " label printer" + (unread > 1 ? "s have" : " has") + " not told its serial: is it switched on?)" : "");
    }

    private static String q(String s) { return "\"" + s.replace("\\", "").replace("\"", "") + "\""; }

    /** rows = {serial, model, usb, "1" when this app may use it}. */
    static String listJson(String version, List<String[]> rows) {
        StringBuilder s = new StringBuilder("{\"ok\":true,\"version\":" + q(version) + ",\"printers\":[");
        for (int i = 0; i < rows.size(); i++) {
            String[] r = rows.get(i);
            s.append(i > 0 ? "," : "").append("{\"serial\":").append(q(r[0])).append(",\"model\":").append(q(r[1]))
                    .append(",\"usb\":").append(q(r[2])).append(",\"allowed\":").append("1".equals(r[3])).append('}');
        }
        return s.append("]}").toString();
    }

    static String ok(int bytes) { return "{\"ok\":true,\"bytes\":" + bytes + "}"; }
    static String err(String why) { return "{\"ok\":false,\"error\":" + q(why) + "}"; }
}
