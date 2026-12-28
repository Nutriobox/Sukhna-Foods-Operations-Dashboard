package com.sukhnafoods.print;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Real processes, real sockets, real disk: the print engine runs in a CHILD Java process (Runner + Journal +
 *  the real Bridge code) against a stand-in dashboard (HTTP, same rules as /api/print-devices) and a stand-in
 *  Sukhna Print Bridge (doors on this PC, same answers as bridge 4.0, a half-arrived job passed on like the real
 *  one), with the pretend printer of Sim behind it. This parent kills the child dead (like Android killing the app)
 *  at random moments, starts it again, plays the operator truthfully, and at the end checks that every sticker and
 *  slip came out exactly once and every job was reported.
 *  Run: java -cp <classes> com.sukhnafoods.print.KillTest [kills] [seed] */
public class KillTest {
    // ---------------- child ----------------
    static final class HttpDash implements Runner.Server {
        final String base;
        HttpDash(String b) { base = b; }
        static String get(String u, String method, String body) throws Exception {
            HttpURLConnection h = (HttpURLConnection) new URL(u).openConnection();
            h.setConnectTimeout(3000); h.setReadTimeout(5000); h.setRequestMethod(method);
            if (body != null) { h.setDoOutput(true); OutputStream o = h.getOutputStream(); o.write(body.getBytes("UTF-8")); o.close(); }
            int code = h.getResponseCode();
            InputStream in = code < 400 ? h.getInputStream() : h.getErrorStream();
            String s = in == null ? "" : new String(Journal.Api0.readAll(in), "UTF-8");
            h.disconnect();
            if (code >= 500) throw new Exception("HTTP " + code);
            return s;
        }
        public List<Runner.Incoming> fetch() throws Exception {
            String s = get(base + "/api/print-devices?jobs=1", "GET", null);
            List<Runner.Incoming> out = new ArrayList<Runner.Incoming>();
            Matcher m = Pattern.compile("\\{\"id\":(\\d+),\"ref\":\"([^\"]*)\",\"size\":\"([^\"]*)\",\"printer\":\"([^\"]*)\",\"url\":\"([^\"]*)\"\\}").matcher(s);
            while (m.find()) {
                Runner.Incoming in = new Runner.Incoming();
                in.id = Long.parseLong(m.group(1)); in.ref = m.group(2); in.size = m.group(3); in.printer = m.group(4); in.url = m.group(5);
                out.add(in);
            }
            return out;
        }
        public byte[] download(String url) throws Exception {
            HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
            h.setConnectTimeout(3000); h.setReadTimeout(5000);
            if (h.getResponseCode() != 200) throw new Exception("file not downloaded (HTTP " + h.getResponseCode() + ")");
            byte[] d = Journal.Api0.readAll(h.getInputStream());
            h.disconnect();
            return d;
        }
        public boolean report(long id, boolean ok, String why) throws Exception {
            return get(base + "/api/print-devices", "POST", "{\"action\":\"result\",\"id\":" + id + ",\"ok\":" + ok + "}").contains("\"ok\":true");
        }
    }

    static void child(String base, File dir, int ctl, int door) throws Exception {
        Bridge.host = "127.0.0.1"; Bridge.ctlPort = ctl; Bridge.doors = new int[]{door}; Bridge.oldDoorPauseMs = 50;
        Runner r = new Runner(new Journal(dir), new HttpDash(base),
                new Bridge(new Bridge.Usb() { public int labelCount() { return 1; } public boolean hasMaker(int v) { return true; } }),
                new Runner.Clock() { public long now() { return System.currentTimeMillis(); } });
        File status = new File(dir, "status.txt"), ans = new File(dir, "answer.txt");
        while (true) {
            if (ans.exists()) {
                try {
                    String[] a = new String(Files.readAllBytes(ans.toPath())).trim().split(" ");
                    Runner.View v = r.view();
                    if (a.length == 5 && v != null && v.id == Long.parseLong(a[0]) && v.state.equals(a[2]) && v.unitsDone == Integer.parseInt(a[3]) && v.since == Long.parseLong(a[4]))
                        r.answer(v.id, a[1]);
                } catch (Exception ignored) { }
            }
            long w = r.step();
            Runner.View v = r.view();
            String st = v == null ? "idle" : v.id + " " + v.state + " " + v.unitsDone + " " + v.units + " " + v.since;
            File t = new File(dir, "status.tmp");
            Files.write(t.toPath(), st.getBytes());
            t.renameTo(status); if (t.exists()) { status.delete(); t.renameTo(status); }
            if (w > 0) Thread.sleep(Math.min(w, 300));
        }
    }

    // ---------------- parent: stand-in dashboard + bridge ----------------
    static final class SJob { long id; String ref, size, printer, status = "queued"; byte[] file; int attempts; long handed; boolean slip; int n; }
    static final Map<Long, SJob> jobs = new HashMap<Long, SJob>();
    static volatile boolean down = false;
    static final Sim.Printer tsc = new Sim.Printer();
    static final List<String> slips = new ArrayList<String>();
    static Random rnd;
    static volatile double pFault = 0.06;
    static int unitsSeen = 0, partialEof = 0, faults = 0;

    static void reply(HttpExchange x, int code, byte[] b) throws java.io.IOException {
        x.sendResponseHeaders(code, b.length); OutputStream o = x.getResponseBody(); o.write(b); o.close();
    }

    static void dashboard(HttpServer hs, final int port) {
        hs.createContext("/", x -> {
            try {
                if (down) { reply(x, 503, "{}".getBytes()); return; }
                String path = x.getRequestURI().getPath(), q = x.getRequestURI().getQuery();
                long now = System.currentTimeMillis();
                synchronized (jobs) {
                    if (path.startsWith("/file/")) {
                        String[] p = path.substring(6).split("-");
                        SJob j = jobs.get(Long.parseLong(p[0]));
                        if (j == null || now - Long.parseLong(p[1]) > 6000) { reply(x, 400, "expired".getBytes()); return; }
                        reply(x, 200, j.file); return;
                    }
                    if ("GET".equals(x.getRequestMethod()) && q != null && q.contains("jobs=1")) {
                        StringBuilder s = new StringBuilder("{\"ok\":true,\"jobs\":[");
                        int k = 0;
                        for (long id = 1; id < 100; id++) {
                            SJob j = jobs.get(id);
                            if (j == null) continue;
                            boolean give = "queued".equals(j.status) || ("sending".equals(j.status) && now - j.handed > 8000);
                            if (!give || k >= 20) continue;
                            j.status = "sending"; j.attempts++; j.handed = now;
                            s.append(k++ > 0 ? "," : "").append("{\"id\":").append(id).append(",\"ref\":\"").append(j.ref).append("\",\"size\":\"")
                                    .append(j.size).append("\",\"printer\":\"").append(j.printer).append("\",\"url\":\"http://127.0.0.1:")
                                    .append(port).append("/file/").append(id).append("-").append(now).append("\"}");
                        }
                        reply(x, 200, s.append("]}").toString().getBytes()); return;
                    }
                    String body = new String(Journal.Api0.readAll(x.getRequestBody()));
                    Matcher m = Pattern.compile("\"id\":(\\d+),\"ok\":(true|false)").matcher(body);
                    if (m.find()) {
                        SJob j = jobs.get(Long.parseLong(m.group(1)));
                        if (j != null && ("queued".equals(j.status) || "sending".equals(j.status))) j.status = "true".equals(m.group(2)) ? "printed" : "failed";
                        reply(x, 200, "{\"ok\":true}".getBytes()); return;
                    }
                    reply(x, 400, "{\"ok\":false}".getBytes());
                }
            } catch (Exception e) { try { reply(x, 500, "{}".getBytes()); } catch (Exception ignored) { } }
        });
    }

    /** Bridge 4.0 control door: "SUKHNA TO <serial>\n" + job; the job is read to its end, given to the printer, answered. */
    static void controlDoor(final ServerSocket ss) {
        new Thread(() -> {
            while (true) {
                try {
                    final Socket c = ss.accept();
                    new Thread(() -> control(c)).start();
                } catch (Exception e) { return; }
            }
        }).start();
    }

    static void control(Socket c) {
        try {
            c.setSoTimeout(8000);
            InputStream in = c.getInputStream();
            StringBuilder line = new StringBuilder();
            int ch;
            while ((ch = in.read()) >= 0 && ch != '\n') line.append((char) ch);
            ByteArrayOutputStream job = new ByteArrayOutputStream();
            byte[] b = new byte[8192];
            int n;
            boolean cut = false;
            try { while ((n = in.read(b)) >= 0) job.write(b, 0, n); } catch (Exception e) { cut = true; }
            byte[] d = job.toByteArray();
            double f;
            synchronized (tsc) { unitsSeen++; f = rnd.nextDouble(); }
            if (cut) { synchronized (tsc) { partialEof++; } tsc.feed(d); c.close(); return; }   // like the real bridge: passed on
            Thread.sleep(rnd.nextInt(120));                                               // the printer taking it
            String reply;
            if (f < pFault * 0.3) { reply = "{\"ok\":false,\"error\":\"printer X stopped accepting data at byte 0\"}"; synchronized (tsc) { faults++; } }
            else if (f < pFault * 0.6) { int k = Math.max(1, d.length / 2); tsc.feed(d, k); reply = "{\"ok\":false,\"error\":\"printer X stopped accepting data at byte " + k + "\"}"; synchronized (tsc) { faults++; } }
            else if (f < pFault) { tsc.feed(d); c.close(); synchronized (tsc) { faults++; } return; }                       // printed, no answer
            else { tsc.feed(d); reply = "{\"ok\":true,\"bytes\":" + d.length + "}"; }
            OutputStream o = c.getOutputStream(); o.write((reply + "\n").getBytes()); o.flush(); c.close();
        } catch (Exception e) { try { c.close(); } catch (Exception ignored) { } }
    }

    /** Main door: the printer chosen by the job's bytes, no answer (a slip -> the slip printer). */
    static void mainDoor(final ServerSocket ss) {
        new Thread(() -> {
            while (true) {
                try {
                    final Socket c = ss.accept();
                    new Thread(() -> {
                        try {
                            c.setSoTimeout(3000);
                            ByteArrayOutputStream job = new ByteArrayOutputStream();
                            byte[] b = new byte[8192]; int n;
                            try { while ((n = c.getInputStream().read(b)) >= 0) job.write(b, 0, n); } catch (Exception ignored) { }
                            byte[] d = job.toByteArray();
                            if (Rules.isSlip(d)) { String s = Sim.slipText(d); synchronized (slips) { if (s != null) slips.add(s); } }
                            else tsc.feed(d);
                            c.close();
                        } catch (Exception ignored) { }
                    }).start();
                } catch (Exception e) { return; }
            }
        }).start();
    }

    static String read(File f) { try { return new String(Files.readAllBytes(f.toPath())).trim(); } catch (Exception e) { return ""; } }

    static int printedFor(long id) {
        int n = 0;
        synchronized (tsc) { for (String s : tsc.paper) if (s.startsWith("J" + id + "L")) n++; }
        synchronized (slips) { for (String s : slips) if (s.startsWith("J" + id + "L")) n++; }
        return n;
    }

    public static void main(String[] a) throws Exception {
        if (a.length > 0 && a[0].equals("child")) { child(a[1], new File(a[2]), Integer.parseInt(a[3]), Integer.parseInt(a[4])); return; }
        int kills = a.length > 0 ? Integer.parseInt(a[0]) : 40;
        long seed = a.length > 1 ? Long.parseLong(a[1]) : 7;
        rnd = new Random(seed);
        ServerSocket ctl = new ServerSocket(0, 50, java.net.InetAddress.getByName("127.0.0.1"));
        ServerSocket door = new ServerSocket(0, 50, java.net.InetAddress.getByName("127.0.0.1"));
        HttpServer hs = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 50);
        int port = hs.getAddress().getPort();
        dashboard(hs, port);
        hs.setExecutor(java.util.concurrent.Executors.newFixedThreadPool(4));
        hs.start();
        controlDoor(ctl);
        mainDoor(door);
        List<String> expect = new ArrayList<String>();
        long id = 1;
        for (int k = 0; k < 12; k++, id++) {
            SJob j = new SJob(); j.id = id; j.ref = "KILL-" + id;
            int kind = k % 6;
            if (kind == 4) { j.size = "slip"; j.printer = ""; j.slip = true; j.file = Sim.slip(id); j.n = 1; }
            else if (kind == 5) { j.size = "big"; j.printer = ""; j.n = 3; j.file = Sim.stickers(id, 3, seed + id, true); }   // one printer, no name: sent whole
            else { j.size = k % 2 == 0 ? "big" : "small"; j.printer = "TEAT2616017" + k % 3; j.n = 5 + rnd.nextInt(30); j.file = Sim.stickers(id, j.n, seed + id, true); }
            jobs.put(id, j);
            for (int s = 1; s <= j.n; s++) expect.add("J" + id + "L" + s);
        }
        File dir = new File(System.getProperty("java.io.tmpdir"), "sukhna-kill-test-" + System.nanoTime());
        dir.mkdirs();
        String java = System.getProperty("java.home") + File.separator + "bin" + File.separator + "java";
        String cp = System.getProperty("java.class.path");
        int killed = 0, asked = 0, starts = 0, outages = 0;
        long deadline = System.currentTimeMillis() + 15 * 60_000;
        Process p = null;
        String lastAnswered = "";
        while (System.currentTimeMillis() < deadline) {
            if (p == null || !p.isAlive()) {
                p = new ProcessBuilder(java, "-cp", cp, "com.sukhnafoods.print.KillTest", "child", "http://127.0.0.1:" + port, dir.getPath(),
                        String.valueOf(ctl.getLocalPort()), String.valueOf(door.getLocalPort()))
                        .redirectErrorStream(true).redirectOutput(ProcessBuilder.Redirect.appendTo(new File(dir, "child.log"))).start();
                starts++;
            }
            Thread.sleep(killed < kills ? 100 + rnd.nextInt(1400) : 500);
            if (killed < kills && rnd.nextInt(3) > 0) {
                p.destroyForcibly(); p.waitFor(); killed++;                        // dead, like a killed app or a power cut
                continue;
            }
            if (rnd.nextInt(15) == 0) { down = !down; if (down) outages++; }
            if (down && rnd.nextInt(4) == 0) down = false;
            if (killed >= kills) { down = false; pFault = 0; }
            String st = read(new File(dir, "status.txt"));
            String[] s = st.split(" ");
            if (s.length == 5 && (s[1].equals(Journal.UNSURE) || s[1].equals(Journal.RESET)) && !st.equals(lastAnswered)) {
                long jid = Long.parseLong(s[0]);
                int doneUnits = Integer.parseInt(s[2]);
                String answer;
                if (s[1].equals(Journal.RESET)) answer = Runner.CONTINUE;
                else {
                    SJob j = jobs.get(jid);
                    boolean split = !j.slip && j.printer.length() > 0;
                    int out = printedFor(jid);
                    answer = split ? (out > doneUnits ? Runner.PRINTED : Runner.NOT_PRINTED) : (out > 0 ? Runner.PRINTED : Runner.NOT_PRINTED);
                }
                tsc.powerCycle();                                                  // the operator switches the printer off and on
                Files.write(new File(dir, "answer.txt").toPath(), (jid + " " + answer + " " + s[1] + " " + doneUnits + " " + s[4]).getBytes());
                lastAnswered = st;
                asked++;
            }
            boolean all = true;
            synchronized (jobs) { for (SJob j : jobs.values()) if (!"printed".equals(j.status) && !"failed".equals(j.status)) all = false; }
            if (all && killed >= kills && "idle".equals(st)) break;
        }
        if (p != null) { p.destroyForcibly(); p.waitFor(); }
        hs.stop(0);
        List<String> got = new ArrayList<String>();
        synchronized (tsc) { got.addAll(tsc.paper); }
        List<String> gotSlips = new ArrayList<String>(slips);
        // merge: slips are separate paper; compare as sorted multisets per printer, plus order on the label printer
        List<String> expectTsc = new ArrayList<String>(), expectSlip = new ArrayList<String>();
        for (String e : expect) { long jid = Long.parseLong(e.substring(1, e.indexOf('L'))); if (jobs.get(jid).slip) expectSlip.add(e); else expectTsc.add(e); }
        int bad = 0;
        StringBuilder why = new StringBuilder();
        if (!got.equals(expectTsc)) { bad++; why.append("\n  label paper differs: expected ").append(expectTsc.size()).append(", got ").append(got.size()).append(" ").append(got); }
        if (!gotSlips.equals(expectSlip)) { bad++; why.append("\n  slips differ: ").append(gotSlips); }
        if (!tsc.faults.isEmpty()) { bad++; why.append("\n  printer read garbage: ").append(tsc.faults); }
        for (SJob j : jobs.values()) if (!"printed".equals(j.status)) { bad++; why.append("\n  job ").append(j.id).append(" is ").append(j.status); }
        int maxAttempts = 0;
        for (SJob j : jobs.values()) maxAttempts = Math.max(maxAttempts, j.attempts);
        System.out.println("kill test seed " + seed + ": " + jobs.size() + " jobs, " + expect.size() + " stickers/slips; app started " + starts
                + " times, killed " + killed + " times; " + outages + " dashboard outages; " + faults + " printer faults; "
                + partialEof + " half-sent pieces passed to the printer; " + asked + " operator answers; a job handed out up to "
                + maxAttempts + " times");
        System.out.println(bad == 0 ? "kill test: PASSED (every sticker and slip exactly once, all reported printed)" : "kill test: FAILED" + why);
        System.exit(bad == 0 ? 0 : 1);
    }
}
