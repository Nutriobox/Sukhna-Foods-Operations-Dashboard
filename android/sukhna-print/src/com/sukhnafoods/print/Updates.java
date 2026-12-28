package com.sukhnafoods.print;

import java.security.MessageDigest;

/** 1.3.0 (owner 2026-12-28, "one APK, updated from one place"): the rules of the app's own update. Pure: tested
 *  without Android (test/UpdatesTest.java).
 *
 *  The dashboard site carries one small file (MANIFEST) that names the newest app version, its file, size and
 *  SHA-256. Every screen's app reads it; a newer version is downloaded, checked against that size and SHA-256, and
 *  installed over the running one when the screen is quiet. Android itself refuses any file not signed with this
 *  app's own key. Nothing is ever installed while a print job is open. */
final class Updates {
    private Updates() {}
    static final String MANIFEST = "/apps/sukhna-print/latest.json";
    static final long CHECK_MS = 30 * 60000L, QUIET_MS = 10 * 60000L, RETRY_MS = 10 * 60000L, SLOW_RETRY_MS = 24 * 3600000L;
    static final int FAST_TRIES = 3;

    static boolean newer(int own, int offered) { return offered > own; }

    /** The file must sit in the app's own folder on the dashboard site: never another site or path. */
    static boolean pathOk(String apk) { return apk != null && apk.matches("/apps/sukhna-print/[A-Za-z0-9._-]{1,80}\\.apk"); }

    static String sha256(byte[] d) {
        try {
            byte[] h = MessageDigest.getInstance("SHA-256").digest(d);
            StringBuilder s = new StringBuilder();
            for (byte b : h) s.append(String.format("%02x", b & 0xff));
            return s.toString();
        } catch (Exception e) {
            return "";
        }
    }

    /** The downloaded file is exactly the one the manifest names. */
    static boolean fits(byte[] apk, long size, String sha) {
        return apk != null && sha != null && sha.matches("[0-9a-fA-F]{64}") && apk.length == size && sha256(apk).equalsIgnoreCase(sha);
    }

    /** "only": a list of screen ids that get this version first; empty / missing = every screen. */
    static boolean forMe(String deviceId, String[] only) {
        if (only == null || only.length == 0) return true;
        for (String s : only) if (s != null && deviceId != null && deviceId.length() > 0 && s.trim().equalsIgnoreCase(deviceId)) return true;
        return false;
    }

    /** No job open and nobody touched the screen for 10 minutes. */
    static boolean quiet(boolean jobOpen, long lastTouch, long now) { return !jobOpen && now - lastTouch >= QUIET_MS; }

    /** A version that did not install is tried 3 times (10 minutes apart), then once a day. */
    static boolean mayTry(int tries, long lastTry, long now) {
        if (tries <= 0) return true;
        return now - lastTry >= (tries < FAST_TRIES ? RETRY_MS : SLOW_RETRY_MS);
    }

    /** The dashboard page is loaded again by itself when it changed, nobody touched the screen for 5 minutes and
     *  no job is open (a half-typed entry is never thrown away). */
    static final long PAGE_CHECK_MS = 2 * 60000L, PAGE_QUIET_MS = 5 * 60000L;
    static boolean reloadPage(String loadedTag, String nowTag, boolean jobOpen, long lastTouch, long now) {
        return loadedTag != null && loadedTag.length() > 0 && nowTag != null && nowTag.length() > 0 && !nowTag.equals(loadedTag)
                && !jobOpen && now - lastTouch >= PAGE_QUIET_MS;
    }
}
