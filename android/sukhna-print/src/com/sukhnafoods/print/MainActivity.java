package com.sukhnafoods.print;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.DialogInterface;
import android.content.Intent;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

/** First start: "Pair this screen" (6-digit code from the dashboard's FG receipts > Devices). Then: the FG page
 *  inside the app (no Chrome needed), told which screen it is, so FG stickers submitted here print HERE.
 *
 *  1.2.0 (owner 2026-12-28): while this screen's app has a print job under way, a panel covers the page: the job,
 *  stickers printed and left, and what it is doing. The page underneath cannot be touched until the job is finished
 *  or stopped, so no second print can be started here. The panel is drawn from the background worker's record each
 *  half second, so after a refresh, reopening the app or a restart it shows the job again at once. Buttons appear
 *  only when the operator must decide something. The page itself is not changed. */
@SuppressWarnings("deprecation")
public class MainActivity extends Activity {
    private WebView web;
    private final Handler tick = new Handler(android.os.Looper.getMainLooper());
    private FrameLayout root;
    private LinearLayout panel, buttons;
    private TextView pTitle, pCount, pNote;
    private ProgressBar pBar;
    private String shownButtons = "";
    /** 1.3.0: when this screen was last touched (the app start counts as a touch). */
    static volatile long lastTouch = System.currentTimeMillis();
    private boolean resumed;
    private String pageTag, newTag;            // the page's version when it was loaded, and now
    private long tagAsked;
    private static final String TAG_JS = "(function(){try{var x=window.__sp||(window.__sp={});if(!x.busy){x.busy=1;"
            + "fetch(location.pathname,{method:'HEAD',cache:'no-store'}).then(function(r){x.tag=r.ok?(r.headers.get('etag')||r.headers.get('last-modified')||''):'';x.busy=0})"
            + ".catch(function(){x.busy=0})}return x.tag||''}catch(e){return ''}})()";

    @Override public boolean dispatchTouchEvent(android.view.MotionEvent e) { lastTouch = System.currentTimeMillis(); return super.dispatchTouchEvent(e); }
    private final Runnable poll = new Runnable() { public void run() { refresh(); tick.postDelayed(this, 500); } };

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        PrintService.start(this);
        if (Api.paired(this)) showPage(); else showPair();
    }

    private void showPair() {
        LinearLayout l = new LinearLayout(this);
        l.setOrientation(LinearLayout.VERTICAL);
        l.setPadding(60, 60, 60, 60);
        l.setGravity(Gravity.CENTER_HORIZONTAL);
        TextView t = new TextView(this);
        t.setText("Pair this screen");
        t.setTextSize(28);
        t.setTextColor(Color.rgb(11, 122, 59));
        TextView h = new TextView(this);
        h.setText("On the dashboard: FG receipts > open a job > Devices > type this screen's name > Make pairing code. Type the 6 digits here (works once, 15 minutes).");
        h.setTextSize(16);
        h.setPadding(0, 20, 0, 30);
        final EditText code = new EditText(this);
        code.setInputType(InputType.TYPE_CLASS_NUMBER);
        code.setTextSize(32);
        code.setHint("000000");
        code.setGravity(Gravity.CENTER);
        Button go = new Button(this);
        go.setText("Pair");
        go.setTextSize(20);
        final TextView msg = new TextView(this);
        msg.setTextSize(16);
        msg.setPadding(0, 30, 0, 0);
        go.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                final String c = code.getText().toString().trim();
                if (!c.matches("\\d{6}")) { msg.setText("Type the 6 digits."); return; }
                msg.setText("Pairing...");
                new Thread(new Runnable() {
                    public void run() {
                        final String why = Api.pair(MainActivity.this, c);
                        runOnUiThread(new Runnable() {
                            public void run() {
                                if (why != null) { msg.setTextColor(Color.RED); msg.setText(why); }
                                else { PrintService.start(MainActivity.this); showPage(); }
                            }
                        });
                    }
                }).start();
            }
        });
        l.addView(t); l.addView(h); l.addView(code); l.addView(go); l.addView(msg);
        setContentView(l);
    }

    private void showPage() {
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        web.setWebViewClient(new WebViewClient() {   // links stay inside the app
            @Override public void onPageFinished(WebView v, String url) { pageTag = null; newTag = null; tagAsked = 0; }
            /** 1.3.0: the page did not load (no network): tried again by itself every 10 s. */
            @Override public void onReceivedError(final WebView v, android.webkit.WebResourceRequest rq, android.webkit.WebResourceError er) {
                if (rq == null || !rq.isForMainFrame()) return;
                tick.postDelayed(new Runnable() { public void run() {
                    try { v.loadUrl(Api.pageUrl(MainActivity.this)); } catch (Exception ignored) { }
                } }, 10000);
            }
        });
        try { web.loadUrl(Api.pageUrl(this)); } catch (Exception e) { web.loadData("Page not opened: " + e.getMessage(), "text/plain", "UTF-8"); }
        root = new FrameLayout(this);
        root.addView(web);
        root.addView(makePanel(), new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
        setTitle("Sukhna Print - " + Api.name(this));
        refresh();
    }

    @Override protected void onResume() { super.onResume(); resumed = true; tick.removeCallbacks(poll); tick.post(poll); }
    @Override protected void onPause() { resumed = false; tick.removeCallbacks(poll); super.onPause(); }

    /** 1.3.0: a changed dashboard page is loaded again by itself (rules: Updates.reloadPage); and Android's own
     *  "update the app?" box, when it needs a tap, is shown once the app is on the screen and no job is open. */
    private void housekeeping(boolean jobOpen) {
        if (web == null || !resumed) return;
        long now = System.currentTimeMillis();
        Intent box = Updater.confirm;
        if (box != null && !jobOpen) {
            Updater.confirm = null;
            try { startActivity(box.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); } catch (Exception e) { PrintService.say("update box not shown: " + e.getMessage()); }
        }
        if (Updates.reloadPage(pageTag, newTag, jobOpen, lastTouch, now)) {
            PrintService.say("Dashboard page changed: loading it again");
            pageTag = null; newTag = null;
            web.reload();
            return;
        }
        if (now - tagAsked < (pageTag == null ? 5000 : Updates.PAGE_CHECK_MS)) return;
        tagAsked = now;
        try {
            web.evaluateJavascript(TAG_JS, new android.webkit.ValueCallback<String>() {
                public void onReceiveValue(String v) {
                    if (v == null) return;
                    String t = v.replace("\\\"", "").replace("\"", "").trim();
                    if (t.length() == 0 || "null".equals(t)) return;
                    if (pageTag == null) pageTag = t; else newTag = t;
                }
            });
        } catch (Exception ignored) { }
    }

    private View makePanel() {
        panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setGravity(Gravity.CENTER);
        panel.setBackgroundColor(Color.argb(225, 20, 20, 20));
        panel.setClickable(true);                     // the page underneath takes no touch while a job runs
        panel.setFocusable(true);
        panel.setPadding(60, 60, 60, 60);
        panel.setVisibility(View.GONE);
        pTitle = text(26, Color.WHITE);
        pCount = text(22, Color.rgb(140, 230, 160));
        pBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        pBar.setMax(100);
        pNote = text(18, Color.rgb(255, 220, 120));
        buttons = new LinearLayout(this);
        buttons.setOrientation(LinearLayout.HORIZONTAL);
        buttons.setGravity(Gravity.CENTER);
        buttons.setPadding(0, 30, 0, 0);
        panel.addView(pTitle);
        panel.addView(pCount);
        panel.addView(pBar, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        panel.addView(pNote);
        panel.addView(buttons);
        return panel;
    }

    private TextView text(int size, int color) {
        TextView t = new TextView(this);
        t.setTextSize(size);
        t.setTextColor(color);
        t.setGravity(Gravity.CENTER);
        t.setPadding(0, 12, 0, 12);
        return t;
    }

    /** Shows the job under way (or hides the panel when there is none). */
    private void refresh() {
        if (panel == null) return;
        Runner.View v = PrintService.view();
        housekeeping(v != null);
        if (v == null) { panel.setVisibility(View.GONE); shownButtons = ""; buttons.removeAllViews(); return; }
        if (panel.getVisibility() != View.VISIBLE) {
            panel.setVisibility(View.VISIBLE);
            panel.setFocusableInTouchMode(true);
            panel.requestFocus();                       // typing does not reach the page either
            try {
                ((android.view.inputmethod.InputMethodManager) getSystemService(INPUT_METHOD_SERVICE)).hideSoftInputFromWindow(panel.getWindowToken(), 0);
            } catch (Exception ignored) { }
        }
        pTitle.setText("Printing " + v.ref + " - please wait");
        if (v.total > 0) {
            pCount.setText(v.done + " of " + v.total + " printed, " + (v.total - v.done) + " left");
            pBar.setIndeterminate(false);
            pBar.setProgress(v.total == 0 ? 0 : v.done * 100 / v.total);
        } else {
            pCount.setText(Journal.NEW.equals(v.state) ? "Getting the job" : "Sending to the printer");
            pBar.setIndeterminate(true);
        }
        String what;
        if (Journal.NEW.equals(v.state)) what = v.note.length() > 0 ? v.note : "Getting the job from the dashboard";
        else if (Journal.WAIT.equals(v.state)) what = "Waiting for the printer: " + v.note + ". It tries again by itself.";
        else if (Journal.RESET.equals(v.state)) what = "The printer stopped in the middle of a sticker (" + v.note + "). Switch the printer OFF and ON, check the paper, then press Continue.";
        else if (Journal.UNSURE.equals(v.state)) what = (v.note.length() > 0 ? v.note + " " : "") + "Look at the printer: did "
                + (v.units > 1 ? "sticker " + (v.unitsDone + 1) : "it") + " come out? Then switch the printer OFF and ON, and answer.";
        else what = "The app keeps printing even if it is closed or the screen goes off.";
        if (v.waiting > 0) what += "\n" + v.waiting + (v.waiting == 1 ? " more job waits" : " more jobs wait") + " after this one.";
        pNote.setText(what);
        String want = v.id + ":" + v.state + (Journal.NEW.equals(v.state) && v.note.length() > 0 ? ":late" : "");
        if (want.equals(shownButtons)) return;
        shownButtons = want;
        buttons.removeAllViews();
        final long id = v.id;
        final int left = v.total - v.done;
        if (Journal.UNSURE.equals(v.state)) {
            button("It came out", id, Runner.PRINTED, null);
            button("It did not come out", id, Runner.NOT_PRINTED, null);
        } else if (Journal.RESET.equals(v.state)) {
            button("Continue", id, Runner.CONTINUE, null);
        }
        if (Journal.UNSURE.equals(v.state) || Journal.RESET.equals(v.state) || Journal.WAIT.equals(v.state)
                || (Journal.NEW.equals(v.state) && v.note.length() > 0)) {
            button("Stop this job", id, Runner.STOP, "Stop " + v.ref + "?" + (v.total > 0 ? " " + left + (left == 1 ? " sticker" : " stickers") + " will not be printed." : ""));
        }
    }

    private void button(String label, final long id, final String what, final String confirm) {
        Button b = new Button(this);
        b.setText(label);
        b.setTextSize(20);
        b.setOnClickListener(new View.OnClickListener() {
            public void onClick(View x) {
                if (confirm == null) { PrintService.answer(id, what); shownButtons = ""; return; }
                new AlertDialog.Builder(MainActivity.this).setMessage(confirm)
                        .setPositiveButton("Yes, stop", new DialogInterface.OnClickListener() {
                            public void onClick(DialogInterface d, int w) { PrintService.answer(id, what); shownButtons = ""; }
                        })
                        .setNegativeButton("No", null).show();
            }
        });
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.setMargins(16, 0, 16, 0);
        buttons.addView(b, lp);
    }

    @Override public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack(); else super.onBackPressed();
    }
}
