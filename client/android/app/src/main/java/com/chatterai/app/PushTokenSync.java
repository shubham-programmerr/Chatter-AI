package com.chatterai.app;

import android.content.Context;
import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessaging;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/**
 * Registers and removes Android FCM device tokens against the ChatterAI backend without crashing
 * when Firebase google-services.json is not yet bundled in the APK.
 */
public final class PushTokenSync {

    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();

    private PushTokenSync() {}

    private static boolean ensureFirebaseInitialized(Context ctx) {
        if (ctx == null) return false;
        Context appCtx = ctx.getApplicationContext();
        try {
            if (!FirebaseApp.getApps(appCtx).isEmpty()) {
                return true;
            }
            return FirebaseApp.initializeApp(appCtx) != null && !FirebaseApp.getApps(appCtx).isEmpty();
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static void postJsonAsync(final String endpointUrl, final String authToken, final JSONObject body) {
        if (endpointUrl == null || endpointUrl.isEmpty() || authToken == null || authToken.isEmpty() || body == null) {
            return;
        }
        EXECUTOR.execute(() -> {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(endpointUrl).openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(6000);
                conn.setReadTimeout(6000);
                conn.setDoOutput(true);
                conn.setRequestProperty("Authorization", "Bearer " + authToken);
                conn.setRequestProperty("Content-Type", "application/json; charset=UTF-8");
                byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bytes);
                }
                conn.getResponseCode();
            } catch (Exception ignored) {
                // Best-effort sync; retries automatically on next login or app resume
            } finally {
                if (conn != null) {
                    conn.disconnect();
                }
            }
        });
    }

    public static void sendTokenAsync(Context ctx, String fcmToken) {
        if (ctx == null || fcmToken == null || fcmToken.trim().isEmpty()) return;
        Context appCtx = ctx.getApplicationContext();
        String cleanToken = fcmToken.trim();
        ChatterSessionStore.saveFcmToken(appCtx, cleanToken);
        if (!ChatterSessionStore.hasValidSession(appCtx)) return;

        String authToken = ChatterSessionStore.getAuthToken(appCtx);
        String apiBaseUrl = ChatterSessionStore.getApiBaseUrl(appCtx);
        try {
            JSONObject body = new JSONObject();
            body.put("token", cleanToken);
            body.put("platform", "android");
            postJsonAsync(apiBaseUrl + "/push/token", authToken, body);
        } catch (Exception ignored) {
            // Ignore JSON build failure
        }
    }

    public static void syncCurrentTokenAsync(Context ctx) {
        if (ctx == null) return;
        final Context appCtx = ctx.getApplicationContext();
        if (!ChatterSessionStore.hasValidSession(appCtx)) return;

        String cachedToken = ChatterSessionStore.getFcmToken(appCtx);
        if (!cachedToken.isEmpty()) {
            sendTokenAsync(appCtx, cachedToken);
        }

        if (!ensureFirebaseInitialized(appCtx)) {
            return;
        }

        try {
            FirebaseMessaging.getInstance().getToken().addOnSuccessListener(token -> {
                if (token != null && !token.trim().isEmpty()) {
                    sendTokenAsync(appCtx, token);
                }
            });
        } catch (Throwable ignored) {
            // Firebase Messaging unavailable in this build configuration
        }
    }

    public static void unregisterTokenAsync(String fcmToken, String authToken, String apiBaseUrl) {
        String cleanFcm = fcmToken != null ? fcmToken.trim() : "";
        String cleanAuth = authToken != null ? authToken.trim() : "";
        String cleanUrl = ChatterSessionStore.sanitizeApiBaseUrl(apiBaseUrl);
        if (cleanFcm.isEmpty() || cleanAuth.isEmpty() || cleanUrl.isEmpty()) return;

        try {
            JSONObject body = new JSONObject();
            body.put("token", cleanFcm);
            postJsonAsync(cleanUrl + "/push/token/remove", cleanAuth, body);
        } catch (Exception ignored) {
            // Ignore JSON build failure
        }
    }
}
