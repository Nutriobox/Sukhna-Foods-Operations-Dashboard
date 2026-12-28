package com.sukhnafoods.print;

import java.util.List;
import java.util.concurrent.ConcurrentLinkedQueue;

/** 1.2.0 (owner 2026-12-28): the print-job engine. Pure Java: the dashboard and the printer are passed in, so every
 *  stop / restart case is tested without Android (test/RunnerTest.java, test/KillTest).
 *
 *  Rules it keeps:
 *  - A job's record is saved before anything is sent; "a sticker is being sent" is saved before each sticker and
 *    cleared only after the printer's answer. So after any stop the app knows exactly where it was.
 *  - A sticker the printer confirmed is never sent again. A sticker whose fate is not known (the app stopped while
 *    sending it, or the bridge gave no answer) is never sent again on a guess: the operator is asked on the screen.
 *  - One job at a time; no new jobs are taken from the dashboard while a job is printing or waiting.
 *  - The job is finished (and the screen unlocked) only when every sticker is confirmed, or it was stopped for a
 *    clear reason; then the dashboard is told, again and again until it has taken the result.
 *  - Asking the dashboard again, a refresh, or a restart never starts, cancels or repeats a job. */
final class Runner {
    interface Server {
        List<Incoming> fetch() throws Exception;
        byte[] download(String url) throws Exception;
        /** true = the dashboard took the result. */
        boolean report(long id, boolean ok, String why) throws Exception;
    }
    interface Printer {
        /** Is this job cut into stickers (a named label printer, through the bridge's control door)? */
        boolean splits(Journal.Job j, byte[] whole);
        Outcome send(Journal.Job j, byte[] unit);
    }
    interface Clock { long now(); }

    static final class Incoming {
        long id; String ref = "", kind = "", size = "", printer = "", url = "";
    }

    enum Res { OK, NOT_SENT, PARTIAL, UNKNOWN, REFUSED }
    static final class Outcome {
        final Res res; final String why;
        Outcome(Res r, String w) { res = r; why = w == null ? "" : w; }
        static Outcome ok() { return new Outcome(Res.OK, ""); }
    }

    /** What the screen shows (null job = nothing running, screen unlocked). */
    static final class View {
        long id; String ref = "", state = "", note = "";
        int done, total, unitsDone, units, waiting;
        long since;
    }

    static final long RETRY_MS = 10000, PRINTER_WAIT_MS = 15 * 60000L, FILE_WAIT_MS = 30 * 60000L;
    static final String PRINTED = "printed", NOT_PRINTED = "not_printed", CONTINUE = "continue", STOP = "stop";

    private final Journal jr;
    private final Server server;
    private final Printer printer;
    private final Clock clock;
    private final ConcurrentLinkedQueue<String[]> answers = new ConcurrentLinkedQueue<String[]>();
    private volatile View view;
    volatile String lastError = "";

    Runner(Journal jr, Server server, Printer printer, Clock clock) {
        this.jr = jr; this.server = server; this.printer = printer; this.clock = clock;
        recover();
        publish();
    }

    /** After a start of the app: a sticker that was being sent when it stopped is "not sure"; any other job carries on
     *  from its last confirmed sticker, with the sticker size sent again first. */
    private void recover() {
        boolean changed = false;
        for (Journal.Job j : jr.all()) {
            if (!j.open()) continue;
            if (j.inflight) {
                j.inflight = false;
                j.state = Journal.UNSURE;
                j.note = "The app was stopped while " + which(j) + " was being sent.";
                touch(j);
                changed = true;
            } else if (j.next > 0 && !j.resume && (Journal.PRINTING.equals(j.state) || Journal.READY.equals(j.state))) {
                j.resume = true;
                changed = true;
            }
        }
        if (changed) jr.save();
    }

    View view() { return view; }

    /** From the screen (any thread): the operator's answer for the job shown. Applied by the worker. */
    void answer(long id, String what) { answers.add(new String[]{String.valueOf(id), what}); }

    /** One pass of the worker; returns how long to wait before the next pass (ms). */
    synchronized long step() {
        try {
            applyAnswers();
            reportPending();
            Journal.Job a = jr.active();
            if (a == null || Journal.NEW.equals(a.state)) { fetchNew(); a = jr.active(); }
            if (a == null) return 5000;
            long now = clock.now();
            if (Journal.NEW.equals(a.state)) return fetchFile(a) ? 0 : 5000;
            if (Journal.READY.equals(a.state) || Journal.PRINTING.equals(a.state)) { printNext(a); return 0; }
            if (Journal.WAIT.equals(a.state)) {
                long left = a.lastTry + RETRY_MS - now;
                if (left > 0) return Math.min(left, 1000);
                printNext(a);
                return 0;
            }
            return 1000;                                     // waiting for the operator (unsure / printer reset)
        } catch (RuntimeException e) {
            lastError = String.valueOf(e.getMessage());
            return 5000;
        } finally {
            publish();
        }
    }

    private void applyAnswers() {
        String[] a;
        while ((a = answers.poll()) != null) {
            Journal.Job j = jr.get(Long.parseLong(a[0]));
            if (j == null || !j.open()) continue;
            String what = a[1];
            if (STOP.equals(what)) {
                if (j.inflight) continue;                    // never while a sticker is on its way
                finish(j, false, "Stopped on the screen: " + progress(j) + ".");
            } else if (Journal.UNSURE.equals(j.state) && PRINTED.equals(what)) {
                int[][] plan = planOf(j);
                if (plan != null && j.next < plan.length) { j.done += plan[j.next][1]; j.next++; }
                j.state = Journal.READY; j.resume = true; j.note = ""; touch(j);
                if (plan != null && j.next >= plan.length) finish(j, true, null); else jr.save();
            } else if (Journal.UNSURE.equals(j.state) && NOT_PRINTED.equals(what)) {
                j.state = Journal.READY; j.resume = true; j.note = ""; touch(j); jr.save();
            } else if (Journal.RESET.equals(j.state) && CONTINUE.equals(what)) {
                j.state = Journal.READY; j.resume = true; j.note = ""; j.waitSince = 0; touch(j); jr.save();
            }
        }
    }

    private void reportPending() {
        for (Journal.Job j : jr.all()) {
            if (j.open() || j.reported) continue;
            boolean took;
            try { took = server.report(j.id, j.ok, j.ok ? null : j.note); }
            catch (Exception e) { lastError = "result not sent yet (" + e.getMessage() + ")"; return; }
            if (!took) return;                               // asked again on the next pass
            j.reported = true;
            jr.save();
        }
    }

    private void fetchNew() {
        List<Incoming> list;
        try { list = server.fetch(); } catch (Exception e) { lastError = "dashboard not reached (" + e.getMessage() + ")"; return; }
        boolean changed = false;
        for (Incoming in : list) {
            Journal.Job j = jr.get(in.id);
            if (j == null) {
                j = new Journal.Job();
                j.id = in.id; j.ref = in.ref; j.kind = in.kind; j.size = in.size; j.printer = in.printer; j.url = in.url;
                j.created = clock.now();
                touch(j);
                jr.add(j);
                changed = true;
            } else if (Journal.NEW.equals(j.state)) {
                if (!in.url.equals(j.url)) { j.url = in.url; changed = true; }   // a fresh link for the same job
            } else if (!j.open() && j.reported) {
                j.reported = false;                          // handed out again: the dashboard missed our result
                changed = true;
            }                                                // a job already under way: nothing (never twice)
        }
        if (changed) jr.save();
        for (Journal.Job j : jr.all()) if (Journal.NEW.equals(j.state)) fetchFile(j);   // before the links run out
    }

    /** Downloads and keeps the job's file; true when the job is ready to print. */
    private boolean fetchFile(Journal.Job j) {
        byte[] data;
        try { data = server.download(j.url); }
        catch (Exception e) {
            if (j.waitSince == 0) { j.waitSince = clock.now(); jr.save(); }
            j.note = "Waiting for the job file: " + e.getMessage();
            if (clock.now() - j.waitSince > FILE_WAIT_MS) finish(j, false, "The job file could not be downloaded for 30 minutes: nothing printed.");
            return false;
        }
        try { jr.writeFile(j, data); } catch (java.io.IOException e) { j.note = "Job file not saved: " + e.getMessage(); return false; }
        j.split = printer.splits(j, data);
        int[][] plan = j.split ? Units.split(data) : Units.single(data);
        j.units = plan.length; j.total = Units.total(plan); j.next = 0; j.done = 0;
        j.state = Journal.READY; j.note = ""; j.waitSince = 0;
        touch(j);
        jr.save();
        return true;
    }

    private int[][] planOf(Journal.Job j) {
        byte[] data = jr.readFile(j);
        if (data == null) return null;
        return j.split ? Units.split(data) : Units.single(data);
    }

    private void printNext(Journal.Job j) {
        byte[] data = jr.readFile(j);
        if (data == null) {
            if (j.next == 0) { j.state = Journal.NEW; j.waitSince = 0; jr.save(); }     // nothing sent yet: get it again
            else finish(j, false, "The job file was lost after a restart: " + progress(j) + ".");
            return;
        }
        int[][] plan = j.split ? Units.split(data) : Units.single(data);
        if (j.next >= plan.length) { finish(j, true, null); return; }
        byte[] unit = Units.unit(data, plan, j.next);
        if (j.resume && j.split) {
            byte[] pre = Units.resumePrefix(data), both = new byte[pre.length + unit.length];
            System.arraycopy(pre, 0, both, 0, pre.length);
            System.arraycopy(unit, 0, both, pre.length, unit.length);
            unit = both;
        }
        j.inflight = true;
        j.state = Journal.PRINTING;
        j.lastTry = clock.now();
        touch(j);
        jr.save();                                           // "being sent" is on the disk before a byte goes out
        Outcome o;
        try { o = printer.send(j, unit); }
        catch (RuntimeException e) { o = new Outcome(Res.UNKNOWN, "print error: " + e.getMessage()); }
        j.inflight = false;
        switch (o.res) {
            case OK:
                j.done += plan[j.next][1];
                j.next++;
                j.resume = false; j.waitSince = 0; j.note = "";
                touch(j);
                if (j.next >= plan.length) finish(j, true, null); else jr.save();
                break;
            case NOT_SENT:
                if (j.waitSince == 0) j.waitSince = clock.now();
                if (clock.now() - j.waitSince > PRINTER_WAIT_MS) {
                    finish(j, false, progress(j) + "; the printer was not ready for 15 minutes: " + o.why);
                } else {
                    j.state = Journal.WAIT; j.note = o.why; j.resume = true; touch(j); jr.save();   // it may come back switched off and on
                }
                break;
            case PARTIAL:
                j.state = Journal.RESET; j.resume = true; j.note = o.why; touch(j); jr.save();
                break;
            case UNKNOWN:
                j.state = Journal.UNSURE; j.note = o.why; touch(j); jr.save();
                break;
            default:
                finish(j, false, (j.done > 0 ? progress(j) + "; " : "") + o.why);
        }
    }

    private void finish(Journal.Job j, boolean ok, String why) {
        j.state = Journal.DONE; j.ok = ok; j.note = ok ? "" : why; j.reported = false; j.inflight = false;
        touch(j);
        jr.save();
        jr.deleteFile(j);
        reportPending();
    }

    private void touch(Journal.Job j) { j.changed = clock.now(); }

    static String which(Journal.Job j) {
        return j.split ? "sticker " + (j.next + 1) + " of " + j.units : "the job";
    }

    static String progress(Journal.Job j) {
        if (j.total <= 0) return j.next >= j.units && j.units > 0 ? "sent" : "not sent";
        return j.done + " of " + j.total + (j.total == 1 ? " sticker" : " stickers") + " printed, " + (j.total - j.done) + " not printed";
    }

    private void publish() {
        Journal.Job a = jr.active();
        if (a == null) { view = null; return; }
        View v = new View();
        v.id = a.id; v.ref = a.label(); v.state = a.state; v.note = a.note == null ? "" : a.note;
        v.done = a.done; v.total = a.total; v.unitsDone = a.next; v.units = a.units; v.since = a.changed;
        v.waiting = jr.openCount() - 1;
        view = v;
    }
}
