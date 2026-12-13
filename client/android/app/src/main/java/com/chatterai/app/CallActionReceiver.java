package com.chatterai.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.PowerManager;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;

/**
 * Handles background notification actions such as declining an incoming DM call directly from the
 * Android notification shade while the app UI is closed.
 */
public class CallActionReceiver extends BroadcastReceiver {

    public static final String ACTION_DECLINE_CALL = "com.chatterai.app.ACTION_DECLINE_CALL";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        if (!ACTION_DECLINE_CALL.equals(intent.getAction())) return;

        String rawCallId = intent.getStringExtra(MainActivity.EXTRA_CALL_ID);
        String activeRingingCallId = CallAlertManager.getActiveRingingCallId();
        String cleanCallId = rawCallId != null ? rawCallId.trim() : "";
        String effectiveCallId = !cleanCallId.isEmpty() ? cleanCallId : activeRingingCallId;

        CallAlertManager.stopIncomingCallAlert(context, effectiveCallId, true);
        if (!effectiveCallId.isEmpty()) {
            NativeNotificationsPlugin.notifyCallDeclined(effectiveCallId);
        }

        if (effectiveCallId.isEmpty()) return;
        String authToken = ChatterSessionStore.getAuthToken(context);
        String apiBaseUrl = ChatterSessionStore.getApiBaseUrl(context);
        if (authToken.isEmpty() || apiBaseUrl.isEmpty()) return;

        PowerManager.WakeLock wakeLock = null;
        try {
            PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "chatterai:DeclineCallWake");
                wakeLock.acquire(12000L);
            }
        } catch (Throwable ignored) {
            wakeLock = null;
        }
        final PowerManager.WakeLock declineWakeLock = wakeLock;
        final String targetCallId = effectiveCallId;

        final PendingResult pendingResult = goAsync();
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                String encodedCallId = URLEncoder.encode(targetCallId, "UTF-8");
                URL url = new URL(apiBaseUrl + "/calls/" + encodedCallId + "/decline");
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setRequestProperty("Authorization", "Bearer " + authToken);
                conn.setRequestProperty("Content-Type", "application/json");
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(10000);
                conn.setDoOutput(true);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write("{}".getBytes(StandardCharsets.UTF_8));
                }
                conn.getResponseCode();
            } catch (Exception ignored) {
                // Ignore background HTTP decline network errors
            } finally {
                if (conn != null) {
                    try {
                        conn.disconnect();
                    } catch (Exception ignored) {
                        // Ignore disconnect error
                    }
                }
                if (declineWakeLock != null) {
                    try {
                        if (declineWakeLock.isHeld()) {
                            declineWakeLock.release();
                        }
                    } catch (Throwable ignored) {
                        // Ignore wake lock release errors
                    }
                }
                pendingResult.finish();
            }
        }).start();
    }
}
