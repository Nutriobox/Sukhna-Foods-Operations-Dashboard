package com.sukhnafoods.print;

import java.io.File;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedList;
import java.util.List;
import java.util.Map;
import java.util.Random;

/** Every stop / restart case of the print engine, without Android: a stand-in dashboard (same rules as
 *  /api/print-devices: queued -> sending -> printed | failed, a job not reported in 600 s is handed out again,
 *  file links last 600 s) and the pretend printer of Sim. A "restart" throws the engine away mid-job and builds a
 *  new one from the record on the disk, exactly as a killed app starts again.
 *  Run: see test/run-tests.ps1 */
public class RunnerTest {
    static int bad = 0, good = 0;
    static void ok(String name, boolean c) { if (c) good++; else bad++; if (!c || VERBOSE) System.out.println((c ? "ok   " : "FAIL ") + name); }
    static boolean VERBOSE = true;

    /** Thrown by the pretend printer to stop the "app" dead (not caught by the engine, like a killed process). */
    static final class Crash extends Error { Crash() { super("killed"); } }

    static final class Clock implements Runner.Clock { long t = 1_800_000_000_000L; public long now() { return t; } }

    static final class SJob { long id; String ref, size, printer, status = "queued", note; byte[] file; int attempts; long handed; }

    /** The stand-in dashboard. */
    static final class Server implements Runner.Server {
        final Clock clock; boolean online = true, reportBroken = false;
        final Map<Long, SJob> jobs = new HashMap<Long, SJob>();
        int reports = 0;
        Server(Clock c) { clock = c; }
        SJob add(long id, String size, String printer, byte[] file) {
            SJob j = new SJob(); j.id = id; j.ref = "TEST-" + id; j.size = size; j.printer = printer; j.file = file; jobs.put(id, j); return j;
        }
        public List<Runner.Incoming> fetch() throws Exception {
            if (!online) throw new Exception("no network");
            List<Runner.Incoming> out = new ArrayList<Runner.Incoming>();
            for (long id = 1; id < 1000; id++) {
                SJob j = jobs.get(id);
                if (j == null) continue;
                boolean give = "queued".equals(j.status) || ("sending".equals(j.status) && clock.now() - j.handed > 600_000);
                if (!give) continue;
                j.status = "sending"; j.attempts++; j.handed = clock.now();
                Runner.Incoming in = new Runner.Incoming();
                in.id = j.id; in.ref = j.ref; in.size = j.size; in.printer = j.printer; in.kind = "fg";
                in.url = "u:" + j.id + ":" + clock.now();
                out.add(in);
            }
            return out;
        }
        public byte[] download(String url) throws Exception {
            if (!online) throw new Exception("no network");
            String[] p = url.split(":");
            if (clock.now() - Long.parseLong(p[2]) > 600_000) throw new Exception("file not downloaded (HTTP 400)");
            return jobs.get(Long.parseLong(p[1])).file.clone();
        }
        public boolean report(long id, boolean ok, String why) throws Exception {
            if (!online) throw new Exception("no network");
            if (reportBroken) return false;
            reports++;
            SJob j = jobs.get(id);
            if (j == null || !("queued".equals(j.status) || "sending".equals(j.status))) return true;
            j.status = ok ? "printed" : "failed"; j.note = why;
            return true;
        }
    }

    enum B { OK, NOT_SENT, PARTIAL, LOST_REPLY, CRASH_BEFORE, CRASH_AFTER, CRASH_MID }

    /** The pretend printer behind the bridge: label jobs on a TSC (via Sim.Printer), slips on a TVS. */
    static final class Printer implements Runner.Printer {
        final Sim.Printer tsc = new Sim.Printer();
        final List<String> slips = new ArrayList<String>();
        final LinkedList<B> script = new LinkedList<B>();
        Random rnd; double pFault;                      // random faults for the fuzz test
        int sends = 0;
        /** Truth for the operator: did the last piece in doubt print? */
        boolean lastPrinted;
        final Bridge rules = new Bridge(null);

        public boolean splits(Journal.Job j, byte[] whole) { return rules.splits(j, whole); }
        public Runner.Outcome send(Journal.Job j, byte[] unit) {
            sends++;
            B b = script.isEmpty() ? B.OK : script.removeFirst();
            if (rnd != null && script.isEmpty() && rnd.nextDouble() < pFault) b = B.values()[1 + rnd.nextInt(B.values().length - 1)];
            boolean slip = Rules.isSlip(unit);
            int before = tsc.paper.size() + slips.size();
            switch (b) {
                case OK: feed(slip, unit, unit.length); break;
                case NOT_SENT: break;
                case PARTIAL: if (slip) b = B.NOT_SENT; else feed(false, unit, Math.max(1, unit.length / 2)); break;
                case LOST_REPLY: feed(slip, unit, unit.length); break;
                case CRASH_BEFORE: break;
                case CRASH_AFTER: feed(slip, unit, unit.length); break;
                case CRASH_MID: if (!slip) feed(false, unit, Math.max(1, unit.length / 2)); break;
            }
            lastPrinted = tsc.paper.size() + slips.size() > before;
            switch (b) {
                case OK: return Runner.Outcome.ok();
                case NOT_SENT: return new Runner.Outcome(Runner.Res.NOT_SENT, "printer TEST stopped accepting data at byte 0");
                case PARTIAL: return new Runner.Outcome(Runner.Res.PARTIAL, "printer TEST stopped accepting data at byte " + (unit.length / 2));
                case LOST_REPLY: return new Runner.Outcome(Runner.Res.UNKNOWN, "the bridge gave no answer");
                default: throw new Crash();
            }
        }
        void feed(boolean slip, byte[] d, int n) {
            if (slip) { if (n == d.length) slips.add(Sim.slipText(d)); }
            else tsc.feed(d, n);
        }
    }

    /** One pretend screen: its record folder, and the engine (thrown away on a "restart"). */
    static final class Screen {
        final File dir; final Server server; final Printer printer; final Clock clock;
        Runner r; int restarts = 0;
        Screen(String name, Server s, Printer p, Clock c) {
            dir = new File(System.getProperty("java.io.tmpdir"), "sukhna-runner-test-" + name + "-" + System.nanoTime());
            server = s; printer = p; clock = c;
            start();
        }
        void start() { r = new Runner(new Journal(dir), server, printer, clock); }
        void restart() { restarts++; start(); }
        /** Runs until nothing is open or the engine waits for the operator; a Crash restarts it. */
        String run(int maxSteps) {
            for (int i = 0; i < maxSteps; i++) {
                long w;
                try { w = r.step(); }
                catch (Crash c) { restart(); continue; }
                clock.t += Math.max(w, 1);
                Runner.View v = r.view();
                if (v == null && allDone()) return "idle";
                if (v != null && (Journal.UNSURE.equals(v.state) || Journal.RESET.equals(v.state))) return v.state;
            }
            return "steps";
        }
        boolean allDone() {
            for (SJob j : server.jobs.values()) if ("queued".equals(j.status) || "sending".equals(j.status)) return false;
            return true;
        }
    }

    static List<String> want(long job, int n) { List<String> l = new ArrayList<String>(); for (int k = 1; k <= n; k++) l.add("J" + job + "L" + k); return l; }
    static final String P = "TEAT26160179";

    public static void main(String[] a) {
        // S1 normal job
        { Clock c = new Clock(); Server s = new Server(c); Printer p = new Printer(); s.add(1, "big", P, Sim.stickers(1, 5, 1));
          Screen sc = new Screen("s1", s, p, c);
          ok("S1 normal job: runs to the end", "idle".equals(sc.run(200)));
          ok("S1 every sticker exactly once, in order", p.tsc.paper.equals(want(1, 5)) && p.tsc.faults.isEmpty());
          ok("S1 cut into 5 pieces", p.sends == 5);
          ok("S1 dashboard told printed", "printed".equals(s.jobs.get(1L).status));
          ok("S1 screen unlocked at the end", sc.r.view() == null); }

        // S2 the app is killed after "sticker 3 being sent" was saved, before any byte went out
        { Clock c = new Clock(); Server s = new Server(c); Printer p = new Printer(); s.add(1, "big", P, Sim.stickers(1, 6, 2));
          p.script.add(B.OK); p.script.add(B.OK); p.script.add(B.CRASH_BEFORE);
          Screen sc = new Screen("s2", s, p, c);
          String st = sc.run(200);
          ok("S2 killed while sending: after the restart the screen asks (never a guess)", Journal.UNSURE.equals(st) && sc.restarts == 1);
          Runner.View v = sc.r.view();
          ok("S2 the screen shows the job, 2 of 6 printed, sticker 3 in doubt", v != null && v.done == 2 && v.total == 6 && v.unitsDone == 2);
          ok("S2 operator: it did not come out (true)", !p.lastPrinted);
          sc.r.answer(v.id, Runner.NOT_PRINTED);
          ok("S2 finishes", "idle".equals(sc.run(200)));
          ok("S2 every sticker exactly once", p.tsc.paper.equals(want(1, 6)) && p.tsc.faults.isEmpty());
          ok("S2 printed", "printed".equals(s.jobs.get(1L).status)); }

        // S3 the app is killed just after sticker 3 went out, before the answer was saved
        { Clock c = new Clock(); Server s = new Server(c); Printer p = new Printer(); s.add(1, "big", P, Sim.stickers(1, 6, 3));
          p.script.add(B.OK); p.script.add(B.OK); p.script.add(B.CRASH_AFTER);
          Screen sc = new Screen("s3", s, p, c);
          ok("S3 killed after sending: the screen asks", Journal.UNSURE.equals(sc.run(200)));
          ok("S3 truth: it came out", p.lastPrinted);
          sc.r.answer(sc.r.view().id, Runner.PRINTED);
          ok("S3 finishes", "idle".equals(sc.run(200)));
          ok("S3 every sticker exactly once (sticker 3 not repeated)", p.tsc.paper.equals(want(1, 6)) && p.tsc.faults.isEmpty()); }

        // S4 the app is killed / refreshed / reopened between stickers, many times
        { Clock c = new Clock(); Server s = new Server(c); Printer p = new Printer(); s.add(1, "big", P, Sim.stickers(1, 20, 4));
          Screen sc = new Screen("s4", s, p, c);
          for (int i = 0; i < 300 && !sc.allDone(); i++) { sc.r.step(); c.t += 10; if (i % 3 == 0) sc.restart(); }
          ok("S4 restarted " + sc.restarts + " times between stickers: no question asked, finished", sc.allDone());
          ok("S4 every sticker exactly once, size sent again after each restart", p.tsc.paper.equals(want(1, 20)) && p.tsc.faults.isEmpty()); }

        // S5 printer unplugged (nothing sent) then plugged back
        { Clock c = new Clock(); Server s = new Server(c); Printer p = new Printer(); s.add(1, "big", P, Sim.stickers(1, 4, 5));
          p.script.add(B.OK); p.script.add(B.NOT_SENT); p.script.add(B.NOT_SENT); p.script.add(B.NOT_SENT);
          Screen sc = new Screen("s5", s, p, c);
          ok("S5 waits for the printer and goes on by itself", "idle".equals(sc.run(500)));
          ok("S5 every sticker exactly once", p.tsc.paper.equals(want(1, 4)) && p.tsc.faults.isEmpty() && "printed".equals(s.jobs.get(1L).status)); }

        // S6 printer away for more than 15 minutes
        { Clock c = new Clock(); Server s = new Server(c); Printer p = new Printer(); s.add(1, "big", P, Sim.stickers(1, 4, 6));
          p.script.add(B.OK); for (int i = 0; i < 200; i++) p.script.add(B.NOT_SENT);
          Screen sc = new Screen("s6", s, p, c);
          ok("S6 printer away 15 min: job ends", "idle".equals(sc.run(5000)));
          SJob j = s.jobs.get(1L);
          ok("S6 dashboard told failed with what printed: " + j.note, "failed".equals(j.status) && j.note.startsWith("1 of 4 stickers printed, 3 not printed"));
          ok("S6 screen unlocked", sc.r.view() == null && p.tsc.paper.equals(want(1, 1))); }

        // S7 printer stopped part way through a sticker (paper out / switched off)
        { Clock c = new Clock(); Server s = new Server(c); Printer p = new Printer(); s.add(1, "big", P, Sim.stickers(1, 5, 7));
          p.script.add(B.OK); p.script.add(B.PARTIAL);
          Screen sc = new Screen("s7", s, p, c);
          ok("S7 cut off part way: the screen asks to switch the printer off and on", Journal.RESET.equals(sc.run(200)));
          p.tsc.powerCycle();
          sc.r.answer(sc.r.view().id, Runner.CONTINUE);
          ok("S7 finishes", "idle".equals(sc.run(200)));
          ok("S7 every sticker exactly once, the size was sent again (no fault)", p.tsc.paper.equals(want(1, 5)) && p.tsc.faults.isEmpty()); }

        // S8 the bridge gave no answer (it did print)
        { Clock c = new Clock(); Server s = new Server(c); Printer p = new Printer(); s.add(1, "big", P, Sim.stickers(1, 5, 8));
          p.script.add(B.OK); p.script.add(B.OK); p.script.add(B.OK); p.script.add(B.LOST_REPLY);
          Screen sc = new Screen("s8", s, p, c);
          ok("S8 no answer: asks", Journal.UNSURE.equals(sc.run(200)) && p.lastPrinted);
          sc.r.answer(sc.r.view().id, Runner.PRINTED);
          ok("S8 every sticker exactly once", "idle".equals(sc.run(200)) && p.tsc.paper.equals(want(1, 5))); }

        // S9 network down during the job, and the dashboard hands the job out again later
        { Clock c = new Clock(); Server s = new Server(c); Printer p = new Printer(); s.add(1, "big", P, Sim.stickers(1, 5, 9));
          Screen sc = new Screen("s9", s, p, c);
          sc.r.step();                                   // job taken and its file saved
          s.online = false;
          for (int i = 0; i < 50; i++) { sc.r.step(); c.t += 1000; }
          ok("S9 printing goes on with no network", p.tsc.paper.equals(want(1, 5)));
          ok("S9 screen unlocked though the result is not sent yet", sc.r.view() == null && "sending".equals(s.jobs.get(1L).status));
          c.t += 700_000;                                // the dashboard would hand it out again now
          s.online = true;
          sc.restart();
          ok("S9 network back: result sent, nothing printed again", "idle".equals(sc.run(200)) && "printed".equals(s.jobs.get(1L).status) && p.tsc.paper.equals(want(1, 5))); }

        // S10 the dashboard hands out the same job again while the screen waits for the operator
        { Clock c = new Clock(); Server s = new Server(c); Printer p = new Printer(); s.add(1, "big", P, Sim.stickers(1, 4, 10)); s.add(2, "big", P, Sim.stickers(2, 2, 11));
          p.script.add(B.OK); p.script.add(B.LOST_REPLY);
          Screen sc = new Screen("s10", s, p, c);
          ok("S10 waiting for the operator", Journal.UNSURE.equals(sc.run(200)));
          for (int i = 0; i < 20; i++) { sc.r.step(); c.t += 60_000; }     // 20 minutes, job 1 handed out again on the dashboard side
          ok("S10 nothing more printed while it waits (second job held back)", p.tsc.paper.size() == 2);
          sc.r.answer(1, Runner.PRINTED);
          ok("S10 both jobs finish", "idle".equals(sc.run(400)));
          List<String> all = want(1, 4); all.addAll(want(2, 2));
          ok("S10 each sticker exactly once, job 1 before job 2", p.tsc.paper.equals(all)); }

        // S11 two jobs: the second waits and the screen says so
        { Clock c = new Clock(); Server s = new Server(c); Printer p = new Printer(); s.add(1, "big", P, Sim.stickers(1, 3, 12)); s.add(2, "small", P, Sim.stickers(2, 3, 13));
          Screen sc = new Screen("s11", s, p, c);
          sc.r.step();
          Runner.View v = sc.r.view();
          ok("S11 screen shows job 1 and '1 more job waits'", v != null && v.id == 1 && v.waiting == 1);
          ok("S11 both printed once, in order", "idle".equals(sc.run(400)) && p.tsc.paper.size() == 6 && p.tsc.paper.get(0).equals("J1L1") && p.tsc.paper.get(5).equals("J2L3")); }

        // S12 the file link ran out before it was downloaded (network down): the dashboard hands out a new link
        { Clock c = new Clock(); Server s = new Server(c); Printer p = new Printer(); s.add(1, "big", P, Sim.stickers(1, 3, 14));
          Screen sc = new Screen("s12", s, p, c);
          final Server real = s;
          Runner.Server flaky = new Runner.Server() {
              int n = 0;
              public List<Runner.Incoming> fetch() throws Exception { return real.fetch(); }
              public byte[] download(String url) throws Exception { if (n++ < 2) throw new Exception("no network"); return real.download(url); }
              public boolean report(long id, boolean ok, String why) throws Exception { return real.report(id, ok, why); }
          };
          sc.r = new Runner(new Journal(sc.dir), flaky, p, c);
          sc.r.step();
          c.t += 650_000;                                 // the first link is now too old
          ok("S12 printed once with the new link", "idle".equals(sc.run(2000)) && p.tsc.paper.equals(want(1, 3)) && s.jobs.get(1L).attempts == 2); }

        // S13 a WIP / FG slip (sent whole, as before) and the app killed after it went out
        { Clock c = new Clock(); Server s = new Server(c); Printer p = new Printer(); s.add(1, "slip", "", Sim.slip(1));
          p.script.add(B.CRASH_AFTER);
          Screen sc = new Screen("s13", s, p, c);
          String st = sc.run(200);
          ok("S13 slip: after the restart the screen asks", Journal.UNSURE.equals(st) && p.lastPrinted);
          sc.r.answer(1, Runner.PRINTED);
          ok("S13 one slip only, reported printed", "idle".equals(sc.run(200)) && p.slips.size() == 1 && "printed".equals(s.jobs.get(1L).status)); }

        // S14 stop pressed on the screen while waiting for the printer
        { Clock c = new Clock(); Server s = new Server(c); Printer p = new Printer(); s.add(1, "big", P, Sim.stickers(1, 4, 15));
          p.script.add(B.OK); p.script.add(B.OK); for (int i = 0; i < 20; i++) p.script.add(B.NOT_SENT);
          Screen sc = new Screen("s14", s, p, c);
          for (int i = 0; i < 6; i++) { sc.r.step(); c.t += 11_000; }
          ok("S14 waiting for the printer", sc.r.view() != null && Journal.WAIT.equals(sc.r.view().state));
          sc.r.answer(1, Runner.STOP);
          sc.r.step();
          SJob j = s.jobs.get(1L);
          ok("S14 stopped: failed with '2 of 4 stickers printed, 2 not printed'", "failed".equals(j.status) && j.note.contains("2 of 4 stickers printed, 2 not printed"));
          ok("S14 screen unlocked", sc.r.view() == null); }

        // S15 several label printers and no printer named: refused at once, as in 1.1.1 (nothing waits)
        { Clock c = new Clock(); Server s = new Server(c);
          Printer p = new Printer();
          s.add(1, "big", "", Sim.stickers(1, 2, 16));
          Runner.Printer real = new Bridge(new Bridge.Usb() { public int labelCount() { return 2; } public boolean hasMaker(int v) { return true; } });
          Screen sc = new Screen("s15", s, p, c);
          sc.r = new Runner(new Journal(sc.dir), s, real, c);
          ok("S15 refused at once with the same reason as before", "idle".equals(sc.run(50)) && "failed".equals(s.jobs.get(1L).status)
                  && s.jobs.get(1L).note.startsWith("this screen has 2 label printers")); }

        // S16 the dashboard did not take the result: asked again until it does; nothing printed again
        { Clock c = new Clock(); Server s = new Server(c); Printer p = new Printer(); s.add(1, "big", P, Sim.stickers(1, 2, 17));
          s.reportBroken = true;
          Screen sc = new Screen("s16", s, p, c);
          for (int i = 0; i < 30; i++) { sc.r.step(); c.t += 5000; }
          s.reportBroken = false;
          ok("S16 result taken later, printed once", "idle".equals(sc.run(100)) && "printed".equals(s.jobs.get(1L).status) && p.tsc.paper.equals(want(1, 2))); }

        // S17 killed while the job file was being saved / right after the job was taken
        { Clock c = new Clock(); Server s = new Server(c); Printer p = new Printer(); s.add(1, "big", P, Sim.stickers(1, 3, 18));
          Screen sc = new Screen("s17", s, p, c);
          final Server real = s;
          Runner.Server dies = new Runner.Server() {
              public List<Runner.Incoming> fetch() throws Exception { return real.fetch(); }
              public byte[] download(String url) throws Exception { throw new Crash(); }
              public boolean report(long id, boolean ok, String why) throws Exception { return real.report(id, ok, why); }
          };
          sc.r = new Runner(new Journal(sc.dir), dies, p, c);
          try { sc.r.step(); } catch (Crash e) { /* killed */ }
          sc.restart();
          ok("S17 the job was kept and prints once after the restart", "idle".equals(sc.run(200)) && p.tsc.paper.equals(want(1, 3))); }

        // S18 a record that was being swapped in when the power went
        { File d = new File(System.getProperty("java.io.tmpdir"), "sukhna-journal-" + System.nanoTime());
          Journal j1 = new Journal(d);
          Journal.Job j = new Journal.Job(); j.id = 7; j.state = Journal.PRINTING; j.next = 3; j.inflight = true; j1.add(j); j1.save();
          new File(d, "jobs.properties").renameTo(new File(d, "jobs.properties.tmp"));
          Journal j2 = new Journal(d);
          ok("S18 record read back from the half-swapped file", j2.get(7) != null && j2.get(7).next == 3 && j2.get(7).inflight); }

        // S19 fuzz: random faults and random kills at any moment, truthful operator; thousands of stickers
        VERBOSE = false;
        int runs = 0, stickers = 0, asked = 0, kills = 0, exactRuns = 0;
        for (long seed = 1; seed <= 400; seed++) {
            Random r = new Random(seed);
            Clock c = new Clock(); Server s = new Server(c); Printer p = new Printer();
            p.rnd = r; p.pFault = 0.08 + r.nextDouble() * 0.2;
            int nJobs = 1 + r.nextInt(4);
            List<String> expect = new ArrayList<String>();
            for (int k = 1; k <= nJobs; k++) {
                boolean slip = r.nextInt(5) == 0;
                int n = 1 + r.nextInt(25);
                s.add(k, slip ? "slip" : "big", slip ? "" : P, slip ? Sim.slip(k) : Sim.stickers(k, n, seed * 10 + k));
                if (slip) expect.add("S" + k); else expect.addAll(want(k, n));
            }
            Screen sc = new Screen("fuzz", s, p, c);
            boolean stuck = false;
            for (int i = 0; i < 20000 && !(sc.allDone() && sc.r.view() == null); i++) {
                if (r.nextInt(40) == 0) { sc.restart(); kills++; }
                long w;
                try { w = sc.r.step(); } catch (Crash e) { sc.restart(); kills++; continue; }
                c.t += Math.max(1, Math.min(w, 2000));
                if (r.nextInt(200) == 0) s.online = !s.online;
                if (!s.online && r.nextInt(20) == 0) s.online = true;
                Runner.View v = sc.r.view();
                if (v != null && Journal.UNSURE.equals(v.state)) { asked++; p.tsc.powerCycle(); sc.r.answer(v.id, p.lastPrinted ? Runner.PRINTED : Runner.NOT_PRINTED); }
                if (v != null && Journal.WAIT.equals(v.state) && r.nextBoolean()) p.tsc.powerCycle();   // replugged / switched off and on
                if (v != null && Journal.RESET.equals(v.state)) { asked++; p.tsc.powerCycle(); sc.r.answer(v.id, Runner.CONTINUE); }
                if (i == 19999) stuck = true;
            }
            List<String> got = new ArrayList<String>();
            int ti = 0, si = 0;
            for (String e : expect) {                      // merge the two printers' output in job order
                if (e.startsWith("S")) got.add(si < p.slips.size() ? "S" + p.slips.get(si++).substring(1).replaceAll("L1$", "") : "?");
                else got.add(ti < p.tsc.paper.size() ? p.tsc.paper.get(ti++) : "?");
            }
            boolean exact = !stuck && got.equals(expect) && ti == p.tsc.paper.size() && si == p.slips.size() && p.tsc.faults.isEmpty();
            boolean allReported = true;
            for (SJob j : s.jobs.values()) if (!"printed".equals(j.status) && !"failed".equals(j.status)) allReported = false;
            // a job may end "failed" only when its printer stayed away 15 minutes; then its stickers are not all there
            boolean anyFailed = false;
            for (SJob j : s.jobs.values()) if ("failed".equals(j.status)) anyFailed = true;
            boolean pass = allReported && (exact || (anyFailed && noDuplicates(p) && p.tsc.faults.isEmpty()));
            if (exact) exactRuns++;
            if (!pass) { System.out.println("FAIL fuzz seed " + seed + " stuck=" + stuck + " expect=" + expect + " got tsc=" + p.tsc.paper + " slips=" + p.slips + " faults=" + p.tsc.faults); bad++; }
            else good++;
            runs++; stickers += expect.size();
        }
        System.out.println("fuzz: " + runs + " runs (" + exactRuns + " with every sticker exactly once), " + stickers + " stickers/slips, " + kills + " app kills, " + asked + " operator questions");
        System.out.println(bad == 0 ? "runner checks: all " + good + " passed" : bad + " FAILED, " + good + " passed");
        System.exit(bad == 0 ? 0 : 1);
    }

    static boolean noDuplicates(Printer p) {
        java.util.HashSet<String> seen = new java.util.HashSet<String>();
        for (String s : p.tsc.paper) if (!seen.add(s)) return false;
        for (String s : p.slips) if (!seen.add("S" + s)) return false;
        return true;
    }
}
