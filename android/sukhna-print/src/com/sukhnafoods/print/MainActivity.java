package com.sukhnafoods.print;

import android.app.Activity;
import android.graphics.Color;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

/** First start: "Pair this screen" (6-digit code from the dashboard's FG receipts > Devices). Then: the FG page
 *  inside the app (no Chrome needed), told which screen it is, so FG stickers submitted here print HERE. */
public class MainActivity extends Activity {
    private WebView web;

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
        web.setWebViewClient(new WebViewClient());   // links stay inside the app
        try { web.loadUrl(Api.pageUrl(this)); } catch (Exception e) { web.loadData("Page not opened: " + e.getMessage(), "text/plain", "UTF-8"); }
        setContentView(web);
        setTitle("Sukhna Print - " + Api.name(this));
    }

    @Override public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack(); else super.onBackPressed();
    }
}
