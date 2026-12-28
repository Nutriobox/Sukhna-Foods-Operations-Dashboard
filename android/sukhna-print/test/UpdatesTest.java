package com.sukhnafoods.print;

/** The rules of the app's own update and of loading a changed dashboard page again. */
public class UpdatesTest {
    static int bad = 0;
    static void ok(String name, boolean c) { if (!c) bad++; System.out.println((c ? "ok   " : "FAIL ") + name); }

    public static void main(String[] a) {
        long min = 60000L, now = 1_800_000_000_000L;
        ok("only a higher version number is an update (never the same, never older)", Updates.newer(7, 8) && !Updates.newer(7, 7) && !Updates.newer(7, 6));
        ok("the file must be in the app's own folder on the dashboard site", Updates.pathOk("/apps/sukhna-print/SukhnaPrint-1.3.1.apk")
                && !Updates.pathOk("https://evil.example/x.apk") && !Updates.pathOk("/apps/sukhna-print/../x.apk") && !Updates.pathOk("/apps/other/x.apk")
                && !Updates.pathOk("/apps/sukhna-print/x.exe") && !Updates.pathOk(null));
        byte[] apk = "pretend apk".getBytes();
        String sha = Updates.sha256(apk);
        ok("sha256 is 64 hex", sha.matches("[0-9a-f]{64}"));
        ok("a file that matches size and SHA-256 is accepted", Updates.fits(apk, apk.length, sha) && Updates.fits(apk, apk.length, sha.toUpperCase()));
        ok("wrong size, wrong SHA-256, changed bytes or no SHA-256: not installed", !Updates.fits(apk, apk.length + 1, sha)
                && !Updates.fits(apk, apk.length, sha.replace(sha.charAt(0), sha.charAt(0) == 'a' ? 'b' : 'a')) && !Updates.fits("pretend apK".getBytes(), apk.length, sha)
                && !Updates.fits(apk, apk.length, "") && !Updates.fits(null, 0, sha));
        ok("no list = every screen", Updates.forMe("0c5f83de", null) && Updates.forMe("0c5f83de", new String[0]));
        ok("a list = only the screens in it (one screen first)", Updates.forMe("0C5F83DE", new String[]{"911d2096", "0c5f83de"}) && !Updates.forMe("d0abeb26", new String[]{"0c5f83de"})
                && !Updates.forMe("", new String[]{""}));
        ok("never while a job is open", !Updates.quiet(true, now - 60 * min, now));
        ok("not within 10 minutes of a touch", !Updates.quiet(false, now - 9 * min, now) && Updates.quiet(false, now - 10 * min, now));
        ok("a failed install: 3 tries 10 minutes apart, then once a day", Updates.mayTry(0, 0, now) && !Updates.mayTry(1, now - 5 * min, now) && Updates.mayTry(2, now - 10 * min, now)
                && !Updates.mayTry(3, now - 60 * min, now) && Updates.mayTry(3, now - 24 * 60 * min, now));
        ok("page: loaded again only when it changed", !Updates.reloadPage("A", "A", false, now - 60 * min, now) && Updates.reloadPage("A", "B", false, now - 60 * min, now));
        ok("page: never while a job is open or within 5 minutes of a touch", !Updates.reloadPage("A", "B", true, now - 60 * min, now) && !Updates.reloadPage("A", "B", false, now - 4 * min, now));
        ok("page: no version read (no network) = left as it is", !Updates.reloadPage("A", "", false, now - 60 * min, now) && !Updates.reloadPage(null, "B", false, now - 60 * min, now)
                && !Updates.reloadPage("A", null, false, now - 60 * min, now));
        System.out.println(bad == 0 ? "update checks: all passed" : bad + " FAILED");
        System.exit(bad == 0 ? 0 : 1);
    }
}
