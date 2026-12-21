package com.sukhnafoods.slipbridge;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.view.View;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.CompoundButton;
import android.widget.LinearLayout;
import android.widget.TextView;

public class MainActivity extends Activity {
    private final Handler handler = new Handler();
    private TextView status;
    private CheckBox main;
    private final Runnable refresher = new Runnable() {
        public void run() {
            status.setText(Usb.describe(MainActivity.this));
            handler.postDelayed(this, 1000);
        }
    };

    private Button button(String text, final boolean slip) {
        Button b = new Button(this);
        b.setText(text);
        b.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                new Thread(new Runnable() {
                    public void run() {
                        if (slip) Usb.send(getApplicationContext(), Usb.SLIP, Usb.testSlip());
                        else Usb.send(getApplicationContext(), Usb.LABEL, Usb.testLabel());
                    }
                }, "bridge-test").start();
            }
        });
        return b;
    }

    /** adb shell am start -n com.sukhnafoods.slipbridge/.MainActivity --ez main9100 true|false */
    private void readSwitch(Intent i) {
        if (i != null && i.hasExtra(SlipService.KEY_ALLOW)) {   // adb ... --es tsallow "100.91.209.73,100.x.y.z"
            SlipService.setAllow(this, String.valueOf(i.getStringExtra(SlipService.KEY_ALLOW)));
        }
        if (i != null && i.hasExtra(SlipService.KEY_MAIN)) {
            SlipService.setMain(this, i.getBooleanExtra(SlipService.KEY_MAIN, false));
            if (main != null) main.setChecked(SlipService.mainOn(this));
        }
    }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        readSwitch(getIntent());
        SlipService.start(this);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(40, 40, 40, 40);
        TextView title = new TextView(this);
        title.setTextSize(22);
        title.setText("Sukhna Print Bridge\nStickers go to the label printer, slips to the slip printer");
        main = new CheckBox(this);
        main.setTextSize(16);
        main.setText("Main door 9100 (turn on only when the old USB Print Bridge app is switched off)");
        main.setChecked(SlipService.mainOn(this));
        main.setOnCheckedChangeListener(new CompoundButton.OnCheckedChangeListener() {
            public void onCheckedChanged(CompoundButton b, boolean on) {
                if (on != SlipService.mainOn(MainActivity.this)) SlipService.setMain(MainActivity.this, on);
            }
        });
        status = new TextView(this);
        status.setTextSize(16);
        root.addView(title);
        root.addView(button("Print test label", false));
        root.addView(button("Print test slip", true));
        root.addView(main);
        root.addView(status);
        setContentView(root);
    }

    @Override protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        readSwitch(i);
    }

    @Override protected void onResume() {
        super.onResume();
        Usb.askIfNeeded(this);
        handler.post(refresher);
    }

    @Override protected void onPause() {
        handler.removeCallbacks(refresher);
        super.onPause();
    }
}
