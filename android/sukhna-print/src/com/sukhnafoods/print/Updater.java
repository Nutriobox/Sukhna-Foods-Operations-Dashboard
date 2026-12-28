package com.sukhnafoods.print;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInstaller;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** 1.3.0 (owner 2026-12-28): the app updates itself from the dashboard site, so a new app version is put in ONE
 *  place and every screen takes it by itself (rules: Updates). Called from the print worker, so a job can never
 *  start between "the screen is quiet" and the install. Every step is inside try / catch: an update problem never
 *  stops printing. On Android 12 and newer the update of the app by itself needs no tap once "install unknown apps"
 *  was allowed for Sukhna Print on that screen; otherwise Android shows its own Update box (one tap). */
final class Updater {
    private Updater() {}
    static volatile Intent confirm;            // Android's "update?" box, waiting for the app to be on the screen
    static volatile String state = "";
    private static long nextCheck = System.currentTimeMillis() + 2 * 60000L;
    private static boolean downloading;

    @SuppressWarnings("deprecation")
    static int ownCode(Context c) {
        try { return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionCode; } catch (Exception e) { return Integer.MAX_VALUE; }
    }

    private static File dir(Context c) { File d = new File(c.getFilesDir(), "update"); d.mkdirs(); return d; }
    private static File ready(Context c, int code) { return new File(dir(c), "v" + code + ".apk"); }

    /** One pass (print worker, every few seconds): look for a newer version now and then; install a downloaded one
     *  when the screen is quiet. Returns true when an install was handed to Android (the app is about to restart). */
    static boolean pass(final Context c, boolean jobOpen, long lastTouch) {
        long now = System.currentTimeMillis();
        try {
            SharedPreferences p = Api.prefs(c);
            int own = ownCode(c), want = p.getInt("upd_code", 0);
            if (want > 0 && !Updates.newer(own, want)) {             // that version is running now: tidy up
                p.edit().remove("upd_code").remove("upd_tries").remove("upd_last").apply();
                File[] old = dir(c).listFiles();
                if (old != null) for (File f : old) f.delete();
                want = 0;
            }
            if (now >= nextCheck && !downloading) {
                nextCheck = now + Updates.CHECK_MS;
                downloading = true;
                new Thread(new Runnable() { public void run() {
                    try { look(c); } catch (Throwable e) { state = "update not checked: " + e.getMessage(); } finally { downloading = false; }
                } }, "sukhna-update").start();
            }
            if (want == 0 || confirm != null || !ready(c, want).exists()) return false;
            if (!Updates.quiet(jobOpen, lastTouch, now)) return false;
            if (!Updates.mayTry(p.getInt("upd_tries", 0), p.getLong("upd_last", 0), now)) return false;
            p.edit().putInt("upd_tries", p.getInt("upd_tries", 0) + 1).putLong("upd_last", now).commit();
            install(c, ready(c, want));
            state = "update " + want + " handed to Android";
            PrintService.say("App update " + want + ": installing");
            return true;
        } catch (Throwable e) {
            failed(c, String.valueOf(e.getMessage()));
            return false;
        }
    }

    static void failed(Context c, String why) {
        state = "update not installed: " + why;
        PrintService.say("App update not installed: " + why);
    }

    /** Reads the manifest; a newer version meant for this screen is downloaded and checked. */
    private static void look(Context c) throws Exception {
        HttpURLConnection h = (HttpURLConnection) new URL(Api.BASE + Updates.MANIFEST + "?t=" + System.currentTimeMillis()).openConnection();
        h.setConnectTimeout(15000);
        h.setReadTimeout(30000);
        if (h.getResponseCode() != 200) { h.disconnect(); state = "no update published"; return; }
        JSONObject m = new JSONObject(new String(Api.read(h.getInputStream()), "UTF-8"));
        h.disconnect();
        int code = m.optInt("versionCode", 0);
        String apk = m.optString("apk", ""), sha = m.optString("sha256", "");
        long size = m.optLong("size", -1);
        JSONArray o = m.optJSONArray("only");
        String[] only = new String[o == null ? 0 : o.length()];
        for (int i = 0; i < only.length; i++) only[i] = o.optString(i, "");
        if (!Updates.newer(ownCode(c), code)) { state = "up to date"; return; }
        if (!Updates.forMe(Api.deviceId(c), only)) { state = "version " + code + " is not for this screen yet"; return; }
        if (!Updates.pathOk(apk)) { state = "update file name not accepted"; return; }
        File f = ready(c, code);
        if (!f.exists() || !Updates.fits(readFile(f), size, sha)) {
            byte[] d = Api.download(Api.BASE + apk + "?t=" + System.currentTimeMillis());
            if (!Updates.fits(d, size, sha)) { state = "update file does not match its SHA-256: not installed"; return; }
            File t = new File(dir(c), "v" + code + ".tmp");
            FileOutputStream w = new FileOutputStream(t);
            try { w.write(d); w.flush(); w.getFD().sync(); } finally { w.close(); }
            f.delete();
            if (!t.renameTo(f)) throw new Exception("update file not saved");
        }
        SharedPreferences p = Api.prefs(c);
        if (p.getInt("upd_code", 0) != code) p.edit().putInt("upd_code", code).putInt("upd_tries", 0).putLong("upd_last", 0).apply();
        state = "version " + m.optString("versionName", String.valueOf(code)) + " is ready: installs when the screen is quiet";
        PrintService.say("App " + state);
    }

    private static byte[] readFile(File f) throws Exception {
        FileInputStream in = new FileInputStream(f);
        try { return Api.read(in); } finally { in.close(); }
    }

    private static void install(Context c, File apk) throws Exception {
        PackageInstaller pi = c.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams sp = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        sp.setAppPackageName(c.getPackageName());
        if (Build.VERSION.SDK_INT >= 31) sp.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        int id = pi.createSession(sp);
        PackageInstaller.Session s = pi.openSession(id);
        try {
            byte[] d = readFile(apk);
            OutputStream o = s.openWrite("base.apk", 0, d.length);
            try { o.write(d); s.fsync(o); } finally { o.close(); }
            Intent i = new Intent(c, UpdateReceiver.class).setAction("com.sukhnafoods.print.UPDATE_STATUS");
            int fl = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            s.commit(PendingIntent.getBroadcast(c, id, i, fl).getIntentSender());
        } finally {
            s.close();
        }
    }
}
