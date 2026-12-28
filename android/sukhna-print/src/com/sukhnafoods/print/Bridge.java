package com.sukhnafoods.print;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 1.2.0: talks to Sukhna Print Bridge on this same screen, and tells exactly what happened to each piece sent:
 *  confirmed, surely not sent (safe to send again later), cut off part way (the printer must be switched off and on),
 *  not known (the operator is asked), or refused for good. The doors, the printer chosen and the bytes are exactly
 *  as in 1.1.1. Pure Java (sockets only): tested without Android. USB questions come from the screen (Usb). */
final class Bridge implements Runner.Printer {
    interface Usb { int labelCount(); boolean hasMaker(int vendor); }

    static final int TSC = 0x1203, TVS = 0x2AAF;
    static String host = "127.0.0.1";                 // tests point these at a stand-in bridge
    static int[] doors = Rules.DOORS;
    static int ctlPort = Rules.CTL_PORT;
    static long oldDoorPauseMs = 1500;

    private final Usb usb;
    Bridge(Usb usb) { this.usb = usb; }

    /** Cut into stickers only for a label job to a named printer: there the bridge answers after each piece. */
    public boolean splits(Journal.Job j, byte[] whole) {
        return !"slip".equals(j.size) && !Rules.isSlip(whole) && "".equals(Rules.route(true, j.printer, 0));
    }

    public Runner.Outcome send(Journal.Job j, byte[] data) {
        int want = "slip".equals(j.size) ? TVS : TSC;
        String route = Rules.route(want == TSC && !Rules.isSlip(data), j.printer, usb.labelCount());
        if (route != null && route.length() > 0) return new Runner.Outcome(Runner.Res.REFUSED, route);
        if (route != null) return sendTo(j.printer, data);
        if (!usb.hasMaker(want)) return new Runner.Outcome(Runner.Res.NOT_SENT,
                "no " + (want == TSC ? "TSC label" : "TVS slip") + " printer is plugged into this screen");
        return sendOld(data);
    }

    /** Control door (bridge 4.0): to the printer with this serial only; the bridge answers once the printer took it. */
    static Runner.Outcome sendTo(String serial, byte[] data) {
        Socket s = new Socket();
        try {
            s.connect(new InetSocketAddress(host, ctlPort), 3000);
        } catch (IOException e) {
            close(s);
            return new Runner.Outcome(Runner.Res.NOT_SENT, "this screen's Sukhna Print Bridge does not answer (it needs version 4.0 and must be running): nothing sent");
        }
        String line;
        try {
            s.setSoTimeout(180000);
            OutputStream o = s.getOutputStream();
            o.write((Rules.TO + serial + "\n").getBytes("US-ASCII"));
            o.write(data);
            o.flush();
            s.shutdownOutput();
            line = new String(Journal.Api0.readAll(s.getInputStream()), "US-ASCII").trim();
        } catch (Exception e) {
            close(s);
            return new Runner.Outcome(Runner.Res.UNKNOWN, "the bridge gave no answer for printer " + serial + " (" + e.getMessage() + ")");
        }
        close(s);
        return answer(line, serial);
    }

    /** The bridge's one-line answer: {"ok":true,"bytes":n} or {"ok":false,"error":"..."}. */
    static Runner.Outcome answer(String line, String serial) {
        if (line == null || line.length() == 0) return new Runner.Outcome(Runner.Res.UNKNOWN, "the bridge gave no answer for printer " + serial);
        if (line.replace(" ", "").contains("\"ok\":true")) return Runner.Outcome.ok();
        String err = line;
        int i = line.indexOf("\"error\":\"");
        if (i >= 0) { err = line.substring(i + 9); int e = err.lastIndexOf('"'); if (e >= 0) err = err.substring(0, e); }
        return classify(err);
    }

    private static final Pattern AT_BYTE = Pattern.compile("stopped accepting data at byte (\\d+)");

    /** The bridge sends nothing for every error it reports, except "stopped accepting data at byte N" (N > 0). */
    static Runner.Outcome classify(String err) {
        Matcher m = AT_BYTE.matcher(err);
        if (m.find()) {
            long n = Long.parseLong(m.group(1));
            if (n == 0) return new Runner.Outcome(Runner.Res.NOT_SENT, err);
            return new Runner.Outcome(Runner.Res.PARTIAL, err);
        }
        if (err.startsWith("bridge error")) return new Runner.Outcome(Runner.Res.UNKNOWN, err);
        if (err.contains("job too large") || err.contains("unknown command")) return new Runner.Outcome(Runner.Res.REFUSED, err);
        return new Runner.Outcome(Runner.Res.NOT_SENT, err);
    }

    /** Main / side door (as before): the printer is picked by the job's own bytes; the bridge gives no answer. */
    static Runner.Outcome sendOld(byte[] data) {
        Socket s = null;
        IOException first = null;
        for (int port : doors) {
            Socket t = new Socket();
            try { t.connect(new InetSocketAddress(host, port), 3000); s = t; break; }
            catch (IOException e) { if (first == null) first = e; close(t); }
        }
        if (s == null) return new Runner.Outcome(Runner.Res.NOT_SENT,
                "Sukhna Print Bridge did not take the job (" + (first == null ? "no door" : first.getMessage()) + "): open the bridge app once");
        try {
            OutputStream o = s.getOutputStream();
            o.write(data);
            o.flush();
            s.shutdownOutput();
            Thread.sleep(oldDoorPauseMs);
        } catch (Exception e) {
            close(s);
            return new Runner.Outcome(Runner.Res.UNKNOWN, "the job was cut off while going to the bridge (" + e.getMessage() + ")");
        }
        close(s);
        return Runner.Outcome.ok();
    }

    private static void close(Socket s) { try { s.close(); } catch (Exception ignored) { } }
}
