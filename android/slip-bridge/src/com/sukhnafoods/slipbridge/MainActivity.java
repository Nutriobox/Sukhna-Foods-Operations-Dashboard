package com.sukhnafoods.slipbridge;

import android.app.Activity;
import android.os.Bundle;
import android.os.Handler;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

public class MainActivity extends Activity {
    private final Handler handler = new Handler();
    private TextView status;
    private final Runnable refresher = new Runnable() {
        public void run() {
            status.setText(Usb.describe(MainActivity.this));
            handler.postDelayed(this, 1000);
        }
    };

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        SlipService.start(this);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(40, 40, 40, 40);
        TextView title = new TextView(this);
        title.setTextSize(22);
        title.setText("Sukhna Slip Bridge\nSlip printer door: port " + SlipService.PORT + "\n(stickers stay on USB Print Bridge, port 9100)");
        Button test = new Button(this);
        test.setText("Print test slip");
        test.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) {
                new Thread(new Runnable() {
                    public void run() { Usb.send(getApplicationContext(), Usb.testSlip()); }
                }, "slip-test").start();
            }
        });
        status = new TextView(this);
        status.setTextSize(16);
        root.addView(title);
        root.addView(test);
        root.addView(status);
        setContentView(root);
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
