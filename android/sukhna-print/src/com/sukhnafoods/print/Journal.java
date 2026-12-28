package com.sukhnafoods.print;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Properties;
import java.util.TreeMap;

/** 1.2.0: the app's own record of every print job it was given, kept in its private storage and written to the disk
 *  (synced) BEFORE anything is sent to a printer. After a refresh, a crash, a force stop, an update or a restart of
 *  the screen the app reads it back and knows, for each job: its id, where it got to (stickers confirmed by the
 *  printer), whether a sticker was being sent at the moment it stopped, and whether the dashboard has been told the
 *  result. Pure Java (java.io only): tested without Android. */
final class Journal {
    static final String NEW = "new", READY = "ready", PRINTING = "printing", WAIT = "wait_printer",
            RESET = "printer_reset", UNSURE = "unsure", DONE = "done";
    static final int KEEP_DONE = 300;

    static final class Job {
        long id;
        String ref = "", kind = "", size = "", printer = "", url = "";
        String state = NEW;
        boolean split;        // cut into stickers (named label printer) or sent whole
        int units, next;      // units in the plan, units confirmed by the printer
        int done, total;      // stickers confirmed, stickers in the job
        boolean inflight;     // a unit was being sent; written before sending, cleared after the answer
        boolean resume;       // put SIZE / GAP in front of the next unit
        boolean ok, reported; // final result, and whether the dashboard took it
        String note = "";
        long created, changed, waitSince, lastTry;

        boolean open() { return !DONE.equals(state); }
        String label() { return ref.length() > 0 ? ref : "job " + id; }
    }

    private final File dir, file, tmp;
    private final TreeMap<Long, Job> jobs = new TreeMap<Long, Job>();

    Journal(File dir) {
        this.dir = dir;
        dir.mkdirs();
        file = new File(dir, "jobs.properties");
        tmp = new File(dir, "jobs.properties.tmp");
        load();
    }

    private void load() {
        Properties p = new Properties();
        File src = file.exists() ? file : tmp.exists() ? tmp : null;   // tmp only if the swap itself was cut off
        if (src != null) {
            FileInputStream in = null;
            try { in = new FileInputStream(src); p.load(in); }
            catch (IOException e) { /* unreadable: start empty (nothing here is ever printed without its record) */ }
            finally { try { if (in != null) in.close(); } catch (IOException ignored) { } }
        }
        for (String s : p.getProperty("ids", "").split(",")) {
            if (s.length() == 0) continue;
            try {
                long id = Long.parseLong(s);
                String k = "j." + id + ".";
                Job j = new Job();
                j.id = id;
                j.ref = p.getProperty(k + "ref", "");
                j.kind = p.getProperty(k + "kind", "");
                j.size = p.getProperty(k + "size", "");
                j.printer = p.getProperty(k + "printer", "");
                j.url = p.getProperty(k + "url", "");
                j.state = p.getProperty(k + "state", NEW);
                j.split = "1".equals(p.getProperty(k + "split"));
                j.units = num(p, k + "units");
                j.next = num(p, k + "next");
                j.done = num(p, k + "done");
                j.total = num(p, k + "total");
                j.inflight = "1".equals(p.getProperty(k + "inflight"));
                j.resume = "1".equals(p.getProperty(k + "resume"));
                j.ok = "1".equals(p.getProperty(k + "ok"));
                j.reported = "1".equals(p.getProperty(k + "reported"));
                j.note = p.getProperty(k + "note", "");
                j.created = lnum(p, k + "created");
                j.changed = lnum(p, k + "changed");
                j.waitSince = lnum(p, k + "waitSince");
                j.lastTry = lnum(p, k + "lastTry");
                jobs.put(id, j);
            } catch (Exception e) { /* one bad record: skipped */ }
        }
    }

    private static int num(Properties p, String k) { try { return Integer.parseInt(p.getProperty(k, "0")); } catch (Exception e) { return 0; } }
    private static long lnum(Properties p, String k) { try { return Long.parseLong(p.getProperty(k, "0")); } catch (Exception e) { return 0; } }

    /** Written to a new file, synced to the disk, then put in place of the old one in one step. */
    synchronized void save() {
        prune();
        Properties p = new Properties();
        StringBuilder ids = new StringBuilder();
        for (Job j : jobs.values()) {
            if (ids.length() > 0) ids.append(',');
            ids.append(j.id);
            String k = "j." + j.id + ".";
            p.setProperty(k + "ref", j.ref);
            p.setProperty(k + "kind", j.kind);
            p.setProperty(k + "size", j.size);
            p.setProperty(k + "printer", j.printer);
            p.setProperty(k + "url", j.url);
            p.setProperty(k + "state", j.state);
            p.setProperty(k + "split", j.split ? "1" : "0");
            p.setProperty(k + "units", String.valueOf(j.units));
            p.setProperty(k + "next", String.valueOf(j.next));
            p.setProperty(k + "done", String.valueOf(j.done));
            p.setProperty(k + "total", String.valueOf(j.total));
            p.setProperty(k + "inflight", j.inflight ? "1" : "0");
            p.setProperty(k + "resume", j.resume ? "1" : "0");
            p.setProperty(k + "ok", j.ok ? "1" : "0");
            p.setProperty(k + "reported", j.reported ? "1" : "0");
            p.setProperty(k + "note", j.note == null ? "" : j.note);
            p.setProperty(k + "created", String.valueOf(j.created));
            p.setProperty(k + "changed", String.valueOf(j.changed));
            p.setProperty(k + "waitSince", String.valueOf(j.waitSince));
            p.setProperty(k + "lastTry", String.valueOf(j.lastTry));
        }
        p.setProperty("ids", ids.toString());
        try {
            FileOutputStream o = new FileOutputStream(tmp);
            try { p.store(o, "Sukhna Print jobs"); o.flush(); o.getFD().sync(); } finally { o.close(); }
            if (!tmp.renameTo(file)) {                 // Android: replaces in one step; Windows test runs: not allowed
                if (!file.delete() || !tmp.renameTo(file)) throw new IOException("could not replace " + file);
            }
        } catch (IOException e) {
            throw new RuntimeException("job record not saved: " + e.getMessage(), e);
        }
    }

    /** Finished jobs whose result the dashboard has: the oldest are forgotten beyond KEEP_DONE. */
    private void prune() {
        int doneCount = 0;
        for (Job j : jobs.values()) if (!j.open() && j.reported) doneCount++;
        List<Long> drop = new ArrayList<Long>();
        for (Job j : jobs.values()) {
            if (doneCount <= KEEP_DONE) break;
            if (!j.open() && j.reported) { drop.add(j.id); doneCount--; }
        }
        for (Long id : drop) jobs.remove(id);
    }

    synchronized Job get(long id) { return jobs.get(id); }
    synchronized void add(Job j) { jobs.put(j.id, j); }
    synchronized List<Job> all() { return new ArrayList<Job>(jobs.values()); }

    /** The job being worked on: the lowest id that is not finished. */
    synchronized Job active() {
        for (Job j : jobs.values()) if (j.open()) return j;
        return null;
    }

    synchronized int openCount() { int n = 0; for (Job j : jobs.values()) if (j.open()) n++; return n; }

    File fileOf(Job j) { return new File(dir, "job-" + j.id + ".prn"); }

    void writeFile(Job j, byte[] data) throws IOException {
        File t = new File(dir, "job-" + j.id + ".prn.tmp"), f = fileOf(j);
        FileOutputStream o = new FileOutputStream(t);
        try { o.write(data); o.flush(); o.getFD().sync(); } finally { o.close(); }
        if (!t.renameTo(f)) { f.delete(); if (!t.renameTo(f)) throw new IOException("job file not saved"); }
    }

    byte[] readFile(Job j) {
        File f = fileOf(j);
        if (!f.exists()) return null;
        try {
            FileInputStream in = new FileInputStream(f);
            try { return Api0.readAll(in); } finally { in.close(); }
        } catch (IOException e) {
            return null;
        }
    }

    void deleteFile(Job j) { fileOf(j).delete(); }

    /** Tiny helper kept here so this class needs nothing from Android. */
    static final class Api0 {
        static byte[] readAll(java.io.InputStream in) throws IOException {
            java.io.ByteArrayOutputStream b = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) b.write(buf, 0, n);
            return b.toByteArray();
        }
    }
}
