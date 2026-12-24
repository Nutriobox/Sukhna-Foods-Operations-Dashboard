package com.sukhnafoods.print;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;

/** Sukhna Print for Android (owner 2026-12-18, phase 3 of "our own app on every screen"): the device's pairing
 *  and its calls to the dashboard (/api/print-devices). The token is kept in this app's private storage only. */
final class Api {
    static final String BASE = "https://opsdashboard.sukhnafoods.com";
    static final String API = BASE + "/api/print-devices";
    static final String VERSION = "android 1.0.1";
    private static final String PREFS = "sukhna_print";

    private Api() {}

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }
    static boolean paired(Context c) { return prefs(c).getString("token", null) != null; }
    static String name(Context c) { return prefs(c).getString("name", ""); }
    static String deviceId(Context c) { return prefs(c).getString("device_id", ""); }

    static String pageUrl(Context c) throws Exception {
        return BASE + "/wip/index.html?device=" + URLEncoder.encode(deviceId(c), "UTF-8")
                + "&device_name=" + URLEncoder.encode(name(c), "UTF-8") + "#fg";
    }

    static byte[] read(InputStream in) throws Exception {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) b.write(buf, 0, n);
        return b.toByteArray();
    }

    static JSONObject call(Context c, String method, String query, JSONObject body) throws Exception {
        HttpURLConnection h = (HttpURLConnection) new URL(API + (query == null ? "" : query)).openConnection();
        h.setConnectTimeout(15000);
        h.setReadTimeout(30000);
        h.setRequestMethod(method);
        h.setRequestProperty("content-type", "application/json");
        String t = prefs(c).getString("token", null);
        if (t != null) h.setRequestProperty("x-device-token", t);
        if (body != null) {
            h.setDoOutput(true);
            OutputStream o = h.getOutputStream();
            o.write(body.toString().getBytes("UTF-8"));
            o.close();
        }
        int code = h.getResponseCode();
        InputStream in = code < 400 ? h.getInputStream() : h.getErrorStream();
        String s = in == null ? "" : new String(read(in), "UTF-8");
        h.disconnect();
        try { return new JSONObject(s); } catch (Exception e) { return new JSONObject().put("ok", false).put("error", "HTTP " + code); }
    }

    /** Pairs with a 6-digit code made on the dashboard (FG receipts > Devices). Returns null, or the reason. */
    static String pair(Context c, String code) {
        try {
            JSONObject r = call(c, "POST", null, new JSONObject().put("action", "pair").put("code", code)
                    .put("kind", "android").put("app_version", VERSION));
            if (!r.optBoolean("ok")) {
                return "code_not_valid".equals(r.optString("error")) ? "This code is wrong, used or older than 15 minutes."
                        : "Not paired: " + r.optString("error", "no answer");
            }
            prefs(c).edit().putString("token", r.getString("token")).putString("device_id", r.getString("device_id"))
                    .putString("name", r.getString("name")).apply();
            return null;
        } catch (Exception e) {
            return "Not paired: " + e.getMessage();
        }
    }

    static byte[] download(String url) throws Exception {
        HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
        h.setConnectTimeout(15000);
        h.setReadTimeout(60000);
        if (h.getResponseCode() != 200) throw new Exception("file not downloaded (HTTP " + h.getResponseCode() + ")");
        byte[] d = read(h.getInputStream());
        h.disconnect();
        return d;
    }

    static JSONArray emptyIfNull(JSONArray a) { return a == null ? new JSONArray() : a; }
}
