package com.chatterai.app;

import android.app.Activity;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import android.Manifest;

/**
 * Native Android notification, ringtone, and closed-app background session bridge for ChatterAI.
 */
@CapacitorPlugin(
    name = "NativeNotifications",
    permissions = {
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class NativeNotificationsPlugin extends Plugin {

    private static final Object INSTANCE_LOCK = new Object();
    private static final Handler MAIN_HANDLER = new Handler(Looper.getMainLooper());
    private static NativeNotificationsPlugin activePluginInstance = null;

    @Override
    public void load() {
        super.load();
        synchronized (INSTANCE_LOCK) {
            activePluginInstance = this;
        }
    }

    public static void notifyCallDeclined(String callId) {
        String cleanCallId = callId != null ? callId.replaceAll("[^A-Za-z0-9_-]", "") : "";
        if (cleanCallId.isEmpty()) return;
        NativeNotificationsPlugin plugin;
        synchronized (INSTANCE_LOCK) {
            plugin = activePluginInstance;
        }
        if (plugin == null) return;
        Bridge bridge = plugin.getBridge();
        if (bridge == null) return;
        MAIN_HANDLER.post(() -> {
            Bridge currentBridge = plugin.getBridge();
            if (currentBridge != null) {
                currentBridge.triggerWindowJSEvent(
                    "chatteraiCallIntent",
                    "{\"callId\":\"" + cleanCallId + "\",\"action\":\"declined\"}"
                );
            }
        });
    }

    @PluginMethod
    public void getPermissionStatus(PluginCall call) {
        Context ctx = getContext();
        CallAlertManager.ensureChannels(ctx);
        boolean granted = CallAlertManager.isPostNotificationsGranted(ctx);
        JSObject res = new JSObject();
        res.put("granted", granted);
        res.put("state", granted ? "granted" : getPermissionState("notifications").toString());
        call.resolve(res);
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        Context ctx = getContext();
        CallAlertManager.ensureChannels(ctx);
        if (CallAlertManager.isPostNotificationsGranted(ctx)) {
            JSObject res = new JSObject();
            res.put("granted", true);
            res.put("state", "granted");
            call.resolve(res);
            return;
        }
        requestPermissionForAlias("notifications", call, "notificationsPermissionsCallback");
    }

    @PermissionCallback
    private void notificationsPermissionsCallback(PluginCall call) {
        boolean granted =
            CallAlertManager.isPostNotificationsGranted(getContext()) ||
            getPermissionState("notifications") == PermissionState.GRANTED;
        JSObject res = new JSObject();
        res.put("granted", granted);
        res.put("state", granted ? "granted" : getPermissionState("notifications").toString());
        call.resolve(res);
    }

    @PluginMethod
    public void showDmNotification(PluginCall call) {
        Context ctx = getContext();
        String dmRoomId = call.getString("dmRoomId", "");
        String senderUsername = call.getString("senderUsername", "Direct Message");
        String previewText = call.getString("previewText", "Sent a message");
        String dedupKey = call.getString("dedupKey", "");

        if (ctx == null || !CallAlertManager.isPostNotificationsGranted(ctx)) {
            call.resolve(new JSObject().put("ok", false).put("shown", false).put("reason", "permission_denied"));
            return;
        }
        boolean shown = CallAlertManager.showDmNotification(ctx, dmRoomId, senderUsername, previewText, dedupKey);
        call.resolve(new JSObject().put("ok", shown).put("shown", shown));
    }

    @PluginMethod
    public void clearDmNotifications(PluginCall call) {
        CallAlertManager.clearDmNotifications(getContext(), call.getString("dmRoomId", ""));
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void startIncomingCallRingtone(PluginCall call) {
        boolean soundEnabled = !Boolean.FALSE.equals(call.getBoolean("soundEnabled", true));
        boolean vibrateEnabled = !Boolean.FALSE.equals(call.getBoolean("vibrateEnabled", true));
        boolean showCallNotification = !Boolean.FALSE.equals(call.getBoolean("showCallNotification", true));
        boolean mutedNotifications = Boolean.TRUE.equals(call.getBoolean("mutedNotifications", false));
        String callId = call.getString("callId", "");
        String callerUsername = call.getString("callerUsername", "Friend");
        String dmRoomId = call.getString("dmRoomId", "");
        Integer rawTimeout = call.getInt("ringTimeoutMs", 30000);
        long timeoutMs = rawTimeout != null ? rawTimeout.longValue() : CallAlertManager.DEFAULT_RING_TIMEOUT_MS;

        CallAlertManager.showIncomingCallAlert(
            getContext(),
            callId,
            callerUsername,
            dmRoomId,
            soundEnabled,
            vibrateEnabled,
            showCallNotification && !mutedNotifications,
            timeoutMs,
            mutedNotifications
        );
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void stopIncomingCallRingtone(PluginCall call) {
        String callId = call.getString("callId", "");
        boolean forceStop = Boolean.TRUE.equals(call.getBoolean("forceStop", false));
        CallAlertManager.stopIncomingCallAlert(getContext(), callId, forceStop);
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void startOutgoingRingback(PluginCall call) {
        boolean soundEnabled = !Boolean.FALSE.equals(call.getBoolean("soundEnabled", true));
        boolean ok = CallAlertManager.startOutgoingRingback(getContext(), soundEnabled);
        call.resolve(new JSObject().put("ok", ok));
    }

    @PluginMethod
    public void stopOutgoingRingback(PluginCall call) {
        CallAlertManager.stopOutgoingRingback();
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void getPendingNotificationRoute(PluginCall call) {
        Activity activity = getActivity();
        String dmRoomId = "";
        if (activity instanceof MainActivity) {
            dmRoomId = ((MainActivity) activity).consumePendingDmRoomId();
        }
        JSObject res = new JSObject();
        res.put("dmRoomId", dmRoomId != null ? dmRoomId : "");
        call.resolve(res);
    }

    @PluginMethod
    public void getPendingCallIntent(PluginCall call) {
        Activity activity = getActivity();
        JSObject res = new JSObject();
        if (activity instanceof MainActivity) {
            MainActivity.PendingCallIntent pending = ((MainActivity) activity).consumePendingCallIntent();
            if (pending != null && !CallAlertManager.isCallEnded(pending.callId)) {
                res.put("callId", pending.callId);
                res.put("dmRoomId", pending.dmRoomId);
                res.put("action", pending.action);
                res.put("callerUsername", pending.callerUsername);
                call.resolve(res);
                return;
            }
        }
        res.put("callId", "");
        res.put("dmRoomId", "");
        res.put("action", "");
        res.put("callerUsername", "");
        call.resolve(res);
    }

    @PluginMethod
    public void syncBackgroundSession(PluginCall call) {
        Context ctx = getContext();
        String token = call.getString("token", "");
        String apiBaseUrl = call.getString("apiBaseUrl", "");
        String userId = call.getString("userId", "");
        if (ctx != null && !token.trim().isEmpty() && !apiBaseUrl.trim().isEmpty()) {
            ChatterSessionStore.saveSession(ctx, token, apiBaseUrl, userId);
            ChatterBackgroundService.stopService(ctx);
            CallAlertManager.clearBackgroundServiceNotification(ctx);
            PushTokenSync.syncCurrentTokenAsync(ctx);
            call.resolve(new JSObject().put("ok", true));
            return;
        }
        call.resolve(new JSObject().put("ok", false));
    }

    @PluginMethod
    public void setUiSocketState(PluginCall call) {
        boolean connected = Boolean.TRUE.equals(call.getBoolean("connected", false));
        ChatterSessionStore.setUiSocketConnected(connected);
        call.resolve(new JSObject().put("ok", true).put("connected", connected));
    }

    @PluginMethod
    public void clearBackgroundSession(PluginCall call) {
        Context ctx = getContext();
        String prevFcmToken = ChatterSessionStore.getFcmToken(ctx);
        String prevAuthToken = ChatterSessionStore.getAuthToken(ctx);
        String prevApiBaseUrl = ChatterSessionStore.getApiBaseUrl(ctx);
        ChatterSessionStore.clearSession(ctx);
        ChatterBackgroundService.stopService(ctx);
        CallAlertManager.clearBackgroundServiceNotification(ctx);
        PushTokenSync.unregisterTokenAsync(prevFcmToken, prevAuthToken, prevApiBaseUrl);
        call.resolve(new JSObject().put("ok", true));
    }

    @Override
    protected void handleOnDestroy() {
        synchronized (INSTANCE_LOCK) {
            if (activePluginInstance == this) {
                activePluginInstance = null;
            }
        }
        CallAlertManager.stopOutgoingRingback();
        super.handleOnDestroy();
    }
}
