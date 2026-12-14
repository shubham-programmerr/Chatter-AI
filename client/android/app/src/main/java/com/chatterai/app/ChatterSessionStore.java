package com.chatterai.app;

import android.content.Context;
import android.content.SharedPreferences;

/**
 * Persists lightweight auth session details and UI lifecycle flags for closed-app notifications and calls.
 */
public final class ChatterSessionStore {

    private static final String PREFS_NAME = "chatterai_bg_session";
    private static final String KEY_AUTH_TOKEN = "auth_token";
    private static final String KEY_API_BASE_URL = "api_base_url";
    private static final String KEY_USER_ID = "user_id";
    private static final String KEY_FCM_TOKEN = "fcm_token";

    private static volatile boolean appForeground = false;
    private static volatile boolean uiSocketConnected = false;

    private ChatterSessionStore() {}

    public static String sanitizeApiBaseUrl(String raw) {
        if (raw == null) return "";
        String trimmed = raw.trim();
        while (trimmed.endsWith("/")) {
            trimmed = trimmed.substring(0, trimmed.length() - 1);
        }
        return trimmed;
    }

    public static void saveSession(Context ctx, String token, String apiBaseUrl, String userId) {
        if (ctx == null) return;
        SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs
            .edit()
            .putString(KEY_AUTH_TOKEN, token != null ? token.trim() : "")
            .putString(KEY_API_BASE_URL, sanitizeApiBaseUrl(apiBaseUrl))
            .putString(KEY_USER_ID, userId != null ? userId.trim() : "")
            .apply();
    }

    public static void clearSession(Context ctx) {
        if (ctx != null) {
            SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit().clear().apply();
        }
        uiSocketConnected = false;
    }

    public static String getAuthToken(Context ctx) {
        if (ctx == null) return "";
        SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        return prefs.getString(KEY_AUTH_TOKEN, "");
    }

    public static String getApiBaseUrl(Context ctx) {
        if (ctx == null) return "";
        SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        return sanitizeApiBaseUrl(prefs.getString(KEY_API_BASE_URL, ""));
    }

    public static String getUserId(Context ctx) {
        if (ctx == null) return "";
        SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        return prefs.getString(KEY_USER_ID, "");
    }

    public static void saveFcmToken(Context ctx, String token) {
        if (ctx == null) return;
        String clean = token != null ? token.trim() : "";
        SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().putString(KEY_FCM_TOKEN, clean).apply();
    }

    public static String getFcmToken(Context ctx) {
        if (ctx == null) return "";
        SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        return prefs.getString(KEY_FCM_TOKEN, "");
    }

    public static boolean hasValidSession(Context ctx) {
        String token = getAuthToken(ctx);
        String apiUrl = getApiBaseUrl(ctx);
        return !token.isEmpty() && (apiUrl.startsWith("http://") || apiUrl.startsWith("https://"));
    }

    public static boolean isAppForeground() {
        return appForeground;
    }

    public static void setAppForeground(boolean foreground) {
        appForeground = foreground;
    }

    public static boolean isUiSocketConnected() {
        return uiSocketConnected;
    }

    public static void setUiSocketConnected(boolean connected) {
        uiSocketConnected = connected;
    }
}
